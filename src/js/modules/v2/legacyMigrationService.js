/**
 * V2 舊資料遷移服務（Phase 5）
 *
 * 背景：V1（master 穩定版）的調代課紀錄分別可能存在於兩處，V2 完全不讀不寫（見本目錄
 * README.md）：
 *   - Firestore  users/{uid}/data/substituteSystem（cloudSyncService.js 雲端同步寫入）
 *   - 瀏覽器 localStorage key 'substituteSystemData'（app.js saveDataToStorage 寫入）
 * 同一位主任若曾在此裝置用過雲端同步，兩處都可能有資料，一律取 lastModified 較新者為準。
 *
 * 遷移目標：schools/{schoolId}/substituteRecords（V2 全校共用紀錄集合），每筆加註
 * migratedFrom / isLegacy = true，供「調代課紀錄」頁籤的 legacy 篩選與灰底徽章使用。
 *
 * 冪等性（硬需求）：以 legacyKey = date|period|className|originalTeacher|(substituteTeacher
 * 或 swapTeacher) 為鍵。寫入前用現有 substituteRecords 建 key 集合（同時收「既有紀錄自身欄位
 * 算出的 key」與「先前遷移留下的 migratedFrom.legacyKey」兩者聯集），命中即 skip；同一批次內
 * 若舊資料本身有重複列，第一筆成立後也會即時併入 key 集合，避免同批自我重複。
 *
 * ⚠ 批次寫入策略（重要，勿改回 writeBatch）：
 * firestore.rules 的 substituteRecords create 規則靠 isApprover(schoolId) 判斷身份，逐行追
 * 該函式呼叫鏈（configExists/configDoc/mappingExists/myMapping/myTeacherId/myTeacherExists/
 * myTeacherDoc 皆各自含 get()/exists()）得到：
 *   - 最佳情況（email 在 config.initialAdminEmails 白名單，isInitialDirector 短路成立）：
 *     configExists 1 次 + configDoc 被文字呼叫 2 次（是否同一 path 的 get() 會被 Firestore
 *     快取尚無法 100% 確認，保守不假設快取）＝ 3 次 document access。
 *   - 最差情況（email 不在白名單，需落到 myTeacherExists()/myTeacherDoc() 分支——例如所有
 *     section_chief 帳號、或後補晉升的主任）：isInitialDirector 先花 3 次判定落空，
 *     myTeacherExists/myTeacherId/myTeacherDoc 之間又互相呼叫 mappingExists/myMapping 多次，
 *     若 Firestore 對同一 path 的重複 get()/exists() 有做請求內快取，約落在 6 次上下；
 *     若無快取、每次文字呼叫都各自計數，可達 10 次左右。
 * 無論實際落在哪個數字，結論不變：這個成本不是固定小常數，且 Firestore 對「單一 batch /
 * transaction」的 rules document access 上限（約 20 次）是整個 batch/transaction 內所有
 * 文件寫入共用同一額度、並非逐筆各自獨立計算。docs/PLAN_v2.0.0.md §7 原訂「每 400 筆一批」
 * 用 writeBatch 送出，即使用最樂觀的 3 次/筆估計，400×3 也遠超 20；就算大幅降到 10 筆一批，
 * 樂觀情境 10×3=30 已超額度，悲觀情境 10×6~10×10=60~100 更是遠超。也就是說只要用
 * writeBatch/runTransaction 把多筆 create 綁進同一批，批次大小必須小到個位數（甚至 2）才有
 * 安全餘裕，而且這個「安全個位數」還會隨遷移操作者是否在白名單內而變動，難以給出一個放諸
 * 四海皆準的批次大小。本模組因此乾脆不使用 writeBatch/runTransaction，改為逐筆呼叫既有的
 * dataSvc.createSubstituteRecord()（單一 setDoc，非任何 batch/transaction 成員）：每筆的
 * rules 判斷各自獨立起算配額，不會被同批其他筆數拖累超限，也就不必再猜一個「安全批次大小」。
 * onProgress 回呼的節流（預設每 10 筆一次）純粹是 UI 更新頻率考量，與上述限制無關。
 * 完整推導與模擬數字見 test/test-legacy-migration.mjs 最後一節。
 */

import * as dataSvc        from './schoolDataService.js';
import * as logger         from './operationLogger.js';
import * as roleSvc        from './roleService.js';
import { getV2Firestore }  from './firebaseV2.js';
import { LOG_ACTIONS, LOG_TARGET_TYPES } from './schemaConstants.js';
import { dateToSemesterId } from './semesterUtils.js';

// Stage 3（2026-07-31，§8 Stage 3）：這裡刻意維持讀「未加前綴」的舊 key，不要跟著改成
// `substituteSystemData:{schoolId}`——這支模組的用途本來就是偵測 V1 遺留在舊 key 底下的
// 資料。
// ⚠ opus 驗收 中1 訂正（原版這裡的結論寫反了）：Stage 3 之後 V2 的 saveDataToStorage 鏡像
// 已改寫新的 school-scoped key（見 v2-app.js applyV2LocalStorageKey()），不再持續覆寫這個
// 舊 key——但這**不是**「假警報情境變少」的好消息，而是風險變大：舊 key 從此變成一份
// 「永凍快照」，永遠停在 Stage 3 部署當下（一次性遷移複製過去）的內容，之後不論雲端資料
// 怎麼異動（含被 director 用「清除所有資料」整批刪除），舊 key 都不會跟著更新或清空。
// 一份長期存在、內容早已與雲端脫鉤、卻仍然「非空」的舊快照，正是本模組
// `resolveLegacySources()` 的「只認非空 substituteRecords」判斷會誤判成「偵測到 V1 舊資料」
// 的典型情境——且比 Stage 3 之前更容易誤判成功，因為 Stage 3 之前舊 key 至少會持續被
// V2 自己的操作覆寫、內容通常貼近雲端現況；現在它是靜止的、可能早已過期甚至包含已刪除
// 紀錄的快照。真正的修復是讓「清除所有資料」（v2-app.js patchClearLocalData()）把舊 key
// 與新 key 一起清掉，不留下這顆不會自己消失的地雷——已補上，見該函式定義處。這裡維持讀
// 舊 key 的決定本身不變（本模組的用途仍然只認舊 key），只是訂正對風險方向的描述。
const LEGACY_LOCALSTORAGE_KEY = 'substituteSystemData';

function legacyDocPath(uid) {
    return `users/${uid}/data/substituteSystem`;
}

/**
 * 測試替身掛鉤（僅供 Node 單元測試使用，見 test/test-legacy-migration.mjs），寫法與
 * teacherAccountManager.js 的 __testHooks 相同：覆寫此物件屬性即可在不啟動 Firebase /
 * 瀏覽器環境的情況下，對本模組的偵測/遷移純邏輯（衝突判斷、冪等性）做端對端驗證。
 * 瀏覽器正式執行路徑一律使用下方兩個真正實作（讀 Firestore / 讀 localStorage）。
 */
export const __testHooks = {
    dataSvc,
    logger,
    roleSvc,
    /** 讀伺服器失敗後的重試設定（測試可把 delayMs 設為 0）。 */
    serverRead: { attempts: 3, delayMs: 800 },
    async readFirestoreLegacy(uid) {
        if (!uid) return null;
        const fs   = await getV2Firestore();
        const ref  = fs.doc(fs.db, legacyDocPath(uid));
        const snap = await fs.getDoc(ref);
        return snap.exists() ? snap.data() : null;
    },
    /** 取得 Firestore 函式庫（測試可替換成記憶體替身）。 */
    getFirestore() { return getV2Firestore(); },
    /**
     * 訂閱單一舊資料文件（含 metadata 變更，才收得到「由快取轉為伺服器確認」的快照）。
     * 立即同步回傳退訂函式；getFirestore() 尚未完成即退訂時，完成後不建立訂閱；
     * 快照回呼若在 onSnapshot 返回前同步觸發，返回後補退訂。回呼收到原始快照，過濾由呼叫端負責。
     */
    subscribeFirestoreLegacy(uid, onSnap, onError) {
        if (!uid) return () => {};
        let cancelled = false;
        let unsub = null;
        const stop = () => {
            cancelled = true;
            if (unsub) { const fn = unsub; unsub = null; try { fn(); } catch (_) { /* 退訂失敗不可外洩 */ } }
        };
        Promise.resolve().then(() => __testHooks.getFirestore()).then(fs => {
            if (cancelled) return;
            const ref = fs.doc(fs.db, legacyDocPath(uid));
            unsub = fs.onSnapshot(ref, { includeMetadataChanges: true },
                snap => { if (!cancelled) onSnap(snap); },
                err => { if (!cancelled) onError?.(err); });
            if (cancelled && unsub) { const fn = unsub; unsub = null; fn(); }
        }).catch(err => { if (!cancelled) { stop(); onError?.(err); } });
        return stop;
    },
    readLocalStorageLegacy() {
        if (typeof localStorage === 'undefined' || !localStorage) return null;
        const raw = localStorage.getItem(LEGACY_LOCALSTORAGE_KEY);
        if (!raw) return null;
        try { return JSON.parse(raw); } catch (_) { return null; }
    },
};

function recordCountOf(raw) {
    return Array.isArray(raw?.substituteRecords) ? raw.substituteRecords.length : 0;
}

/**
 * 判定「暫時離線／服務暫不可用」：Firestore 以 unavailable 回報（含 firestore/ 前綴寫法）。
 * 只有這一類錯誤才值得稍後重試；權限不足等其他錯誤重試也不會改變結果。
 */
function isUnavailableError(err) {
    const code = String(err?.code || '').replace(/^firestore\//, '');
    return code === 'unavailable';
}

/**
 * 收集所有「確實含有調代課紀錄」的舊資料來源。
 *
 * ⚠ 兩個設計重點（2026-07-29 對抗式審查後修正，請勿改回）：
 *
 * 1. **只認 substituteRecords 非空的來源**。V2 自己會持續重寫 localStorage 的
 *    substituteSystemData（applyRemoteSchedule 與 saveAndProcessRecord 都會呼叫
 *    saveDataToStorage），因此「物件存在」完全不代表「有舊紀錄」——舊版只看物件
 *    存在就回報偵測到舊資料，導致任何開過 V2 的瀏覽器都永遠掛著「偵測到 V1 舊資料
 *    ｜0 筆」的假警報。
 *
 * 2. **不做「取較新者」的自動決勝**。localStorage 的 payload 出自
 *    dataManager.exportToStorage()，該物件根本沒有 lastModified 欄位，而 Firestore
 *    版有——舊版的時間比較會讓 localStorage 恆判為最舊、Firestore 永遠勝出。主任若
 *    長期離線使用本機，就會靜默遷到數月前的舊快照且無從察覺。改為回傳全部來源，由
 *    呼叫端一併遷移（遷移本身以 legacyKey 去重，重疊部分不會重複匯入），取聯集而非
 *    賭一個時間戳。
 *
 * 讀出所有來源。先讀本機（同步、不會失敗），再讀 Firestore；兩者獨立，雲端讀取失敗時
 * 不會連帶丟失本機來源。
 *
 * tolerateFirestoreError：
 *   - false（預設）：雲端讀取的任何錯誤立即拋出。遷移與備份一律用預設值，讀不到雲端就中止、不寫入任何資料。
 *   - true（僅 detectLegacyData 使用）：攔截雲端錯誤並回傳於 firestoreError，仍保留有紀錄的本機來源。
 * 回傳 { sources, firestoreError, uid, fsData, lsData }。
 */
function collectLegacySources(uid, fsData, lsData) {
    const sources = [];
    if (recordCountOf(fsData) > 0) {
        sources.push({ source: 'firestore', uid, raw: fsData, count: recordCountOf(fsData), lastModified: fsData.lastModified || null });
    }
    if (recordCountOf(lsData) > 0) {
        sources.push({ source: 'localStorage', uid, raw: lsData, count: recordCountOf(lsData), lastModified: lsData.lastModified || null });
    }
    return sources;
}

async function resolveLegacySources({ tolerateFirestoreError = false } = {}) {
    const identity = __testHooks.roleSvc.getCurrentIdentity();
    const uid = identity?.uid || null;

    const lsData = __testHooks.readLocalStorageLegacy();
    let fsData = null;
    let firestoreError = null;
    try {
        fsData = await __testHooks.readFirestoreLegacy(uid);
    } catch (err) {
        if (!tolerateFirestoreError) throw err;
        firestoreError = err;
    }

    return { sources: collectLegacySources(uid, fsData, lsData), firestoreError, uid, fsData, lsData };
}

/**
 * 偵測舊資料。
 * 回傳 { source, count, lastModified, sources, status, retryable, firestoreFailed }：
 *   - sources：所有含紀錄的來源明細（0、1 或 2 筆），UI 應據此顯示每個來源各有幾筆
 *   - source/count/lastModified：相容欄位，來源數為 1 時即該來源；為 2 時 source 為
 *     'both'、count 為兩者筆數合計（實際匯入會去重，故成立筆數可能少於此值）
 *   - status：'ready'（雲端讀取成功，結果確定）｜'unknown'（雲端暫時無法連線，無法確認是否有雲端舊資料，
 *     不代表沒有）｜'error'（雲端讀取因其他原因失敗，不建議自動重試）
 *   - retryable：僅 status 為 'unknown' 時為 true
 *   - firestoreFailed：雲端讀取是否失敗；失敗時仍照實列出可讀到的本機來源
 */
function buildLegacyDetectResult({ uid, fsData, lsData, firestoreError = null }) {
    const sources = collectLegacySources(uid, fsData, lsData);
    const unavailable = !!firestoreError && isUnavailableError(firestoreError);
    const meta = {
        status: !firestoreError ? 'ready' : (unavailable ? 'unknown' : 'error'),
        retryable: unavailable,
        firestoreFailed: !!firestoreError,
    };
    if (sources.length === 0) return { source: null, count: 0, lastModified: null, sources: [], ...meta };
    if (sources.length === 1) {
        const s = sources[0];
        return { source: s.source, count: s.count, lastModified: s.lastModified, sources, ...meta };
    }
    return {
        source: 'both',
        count: sources.reduce((n, s) => n + s.count, 0),
        lastModified: sources.map(s => s.lastModified).filter(Boolean).sort().pop() || null,
        sources,
        ...meta,
    };
}

export async function detectLegacyData() {
    const { firestoreError, uid, fsData, lsData } = await resolveLegacySources({ tolerateFirestoreError: true });
    return buildLegacyDetectResult({ uid, fsData, lsData, firestoreError });
}

/**
 * 連線恢復單次監聽：離線期間 detectLegacyData() 讀不到雲端時，改由本函式被動等候。
 * 只接受 metadata.fromCache === false 的快照（伺服器確認；缺 metadata 或來自快取一律忽略），
 * 收到第一筆即退訂，並以 status 'ready' 的結果（形狀與 detectLegacyData 相同）呼叫 onResolved。
 * 訂閱出錯則先退訂再呼叫 onError。同步回傳 stop()，可重複呼叫；無 uid 時不建立訂閱。
 */
export function subscribeLegacyRecovery(onResolved, onError) {
    const uid = __testHooks.roleSvc.getCurrentIdentity()?.uid || null;
    if (!uid) return () => {};
    let cancelled = false;
    let unsub = null;
    const stop = () => {
        cancelled = true;
        if (unsub) { const fn = unsub; unsub = null; try { fn(); } catch (_) { /* 退訂失敗不可外洩 */ } }
    };
    unsub = __testHooks.subscribeFirestoreLegacy(uid, snap => {
        if (cancelled || snap?.metadata?.fromCache !== false) return;
        stop();
        const fsData = snap.exists() ? snap.data() : null;
        onResolved?.(buildLegacyDetectResult({ uid, fsData, lsData: __testHooks.readLocalStorageLegacy() }));
    }, err => {
        if (cancelled) return;
        stop();
        onError?.(err);
    });
    if (cancelled && unsub) { const fn = unsub; unsub = null; fn(); }
    return stop;
}

/**
 * 供 UI 在遷移前下載完整備份 JSON（含原始資料全文，不只是 substituteRecords 陣列）。
 * 回傳 null 代表偵測不到任何舊資料（呼叫端應中止遷移流程）。
 */
export async function getLegacyBackupPayload() {
    const { sources } = await resolveLegacySources();
    if (sources.length === 0) return null;
    // 備份必須涵蓋「將被遷移的所有來源」，不能只備份其中一份——否則遷移後想還原時
    // 才發現另一來源的原始資料沒被保存下來。
    return {
        exportedAt: new Date().toISOString(),
        uid: sources[0].uid,
        sources: sources.map(s => ({
            source: s.source,
            count: s.count,
            lastModified: s.lastModified,
            raw: s.raw,
        })),
    };
}

/**
 * 讀伺服器資料，失敗重試（__testHooks.serverRead），仍失敗就丟含中文說明的錯誤。
 * 呼叫端必須在任何寫入之前呼叫，確保讀不到時什麼都不寫。
 */
async function readFromServerOrThrow(fn, label) {
    const { attempts, delayMs } = __testHooks.serverRead;
    let lastErr = null;
    for (let i = 0; i < attempts; i++) {
        try { return await fn(); }
        catch (err) {
            lastErr = err;
            if (i < attempts - 1 && delayMs > 0) await new Promise(r => setTimeout(r, delayMs * (i + 1)));
        }
    }
    const e = new Error(`無法從伺服器讀取${label}（網路不穩或離線），為避免重複寫入，遷移已中止、未寫入任何資料。請確認網路連線後再試。`);
    e.cause = lastErr;
    throw e;
}

/** 冪等鍵：date|period|className|originalTeacher|(substituteTeacher 或 swapTeacher) */
function legacyKeyOf(r) {
    return [
        r.date || '',
        r.period || '',
        r.className || '',
        r.originalTeacher || '',
        r.substituteTeacher || r.swapTeacher || '',
    ].join('|');
}

/**
 * 執行遷移：把偵測到（較新來源）的舊 substituteRecords 逐筆寫入 V2 substituteRecords 集合。
 * @param {{ onProgress?: (p: {done:number, total:number}) => void }} [options]
 * @returns {Promise<{ total:number, created:number, skipped:number, unmatchedNames:string[], errors:Array<{legacyKey:string,message:string}> }>}
 */
export async function migrateLegacyRecords({ onProgress } = {}) {
    const svc  = __testHooks.dataSvc;
    const log  = __testHooks.logger;
    const role = __testHooks.roleSvc;

    if (!role.isDirector()) {
        throw new Error('僅教務主任可執行資料遷移');
    }

    const result = { total: 0, created: 0, skipped: 0, unmatchedNames: [], errors: [], migratedSources: [] };
    const { sources } = await resolveLegacySources();
    if (sources.length === 0) return result;

    // 兩個來源都遷移（取聯集），不做「挑一個較新的」——見 resolveLegacySources 的註解。
    // 重疊的紀錄由下方 existingKeys 去重，不會重複匯入。
    const legacyRecords = [];
    for (const s of sources) {
        result.migratedSources.push({ source: s.source, count: s.count });
        for (const r of s.raw.substituteRecords) legacyRecords.push({ record: r, source: s.source, uid: s.uid });
    }
    result.total = legacyRecords.length;
    if (legacyRecords.length === 0) return result;

    // 現況快照：existingKeys 同時收「既有紀錄自身欄位算出的 key」與「先前遷移留下的
    // migratedFrom.legacyKey」，兩者聯集才能同時涵蓋「已由別的管道存在同一格」與「已遷移過」。
    //
    // ⚠ 既有紀錄與名冊一律只讀伺服器（2026-11-23）：舊版用 getDocs（listSubstituteRecords/listTeachers），
    // 連線不穩時會靜默回傳殘缺的本機快取，existingKeys 漏掉已遷移的紀錄就重複寫入（emulator 實測重跑
    // created 16、skipped 96），名冊殘缺則姓名對不到 teacherId。讀不到伺服器（重試後）就丟錯、
    // 在寫入任何紀錄之前中止。existingKeys 刻意包含已軟刪除（status 為 deleted 等）的紀錄：使用者刪掉的
    // 遷移紀錄不應因重跑而復活；它們仍在集合內，key 命中即 skip。
    const [existingRecords, teachers] = await Promise.all([
        readFromServerOrThrow(() => svc.listAllSubstituteRecordsForClear(), '既有調代課紀錄'),
        readFromServerOrThrow(() => svc.listTeachersFromServer(), '教師名冊'),
    ]);
    const existingKeys = new Set();
    for (const r of existingRecords) {
        existingKeys.add(legacyKeyOf(r));
        if (r.migratedFrom?.legacyKey) existingKeys.add(r.migratedFrom.legacyKey);
    }
    const teacherByName = new Map(teachers.map(t => [t.name, t.teacherId]));
    const unmatched = new Set();
    const migratedAt = new Date().toISOString();

    let done = 0;
    for (const entry of legacyRecords) {
        const legacy = entry.record;
        const key = legacyKeyOf(legacy);
        if (existingKeys.has(key)) {
            result.skipped++;
        } else {
            try {
                const subName = legacy.substituteTeacher || legacy.swapTeacher || '';
                const originalTeacherId   = teacherByName.get(legacy.originalTeacher) || null;
                const substituteTeacherId = teacherByName.get(subName) || null;
                // 姓名對不到帳號仍要匯入——舊紀錄的價值在歷史查詢，不能因為對不到 ID 就丟掉。
                if (legacy.originalTeacher && !originalTeacherId) unmatched.add(legacy.originalTeacher);
                if (subName && !substituteTeacherId) unmatched.add(subName);

                // 敏感欄位私有化（2026-07-29）：leaveType/leaveTypeName/reason 一律不落父文件，
                // 由 dataSvc.createSubstituteRecord() 內部依 originalTeacherId/substituteTeacherId
                // 自動拆到 private/detail 子文件、算出 allowedTeacherIds（上面兩行已算出的 id，
                // 查不到的那側已是 null，會被拆分邏輯的 .filter(Boolean) 排除；兩側都查不到時
                // ACL 降級為空陣列，只有 approver 可讀，屬合理降級）。本函式不需要自己處理
                // 拆分——單一入口收斂在 schoolDataService.js，避免自我調課快速路徑／adminCreate／
                // 本遷移三處各自重複一份拆分邏輯。這也不影響上方檔頭的 batch 配額推導：
                // 每筆現在是兩次「各自獨立」的 setDoc（private + 父文件），仍非任何
                // transaction/batch 成員，配額互不共用，逐筆呼叫的結論不變。
                // Stage 2（§6.1 學期唯讀鎖 vs. 歷史遷移的衝突）：substituteRecords 的建立規則
                // 鎖 `semesterId == config.currentSemester`，但這裡遷移的是舊資料，date 可能
                // 落在任何過去學期——若沿用 schoolDataService.createSubstituteRecord() 預設的
                // 「semesterId 未帶時蓋目前學期」邏輯，遷移進來的歷史紀錄會被錯誤標記成當前
                // 學期。改為在這裡明確依 legacy.date 反推 semesterId（歷史正確），並靠
                // isLegacy:true（下方已設）讓 firestore.rules 的建立規則豁免學期鎖——
                // 該豁免只看這筆寫入自帶的 isLegacy 欄位，不需要額外的 get()/exists() 查詢，
                // 計費成本為 0。⚠ dateToSemesterId 對格式不合法的 date 回傳 null；
                // schoolDataService.createSubstituteRecord() 對「未帶 semesterId」的判斷是
                // `record.semesterId || semesterState.getCurrentSemesterId()`——null 屬於
                // falsy，因此格式不合法的 date 不會讓寫入被規則擋下或拋錯，而是靜默 fallback
                // 蓋成「目前學期」（isLegacy 豁免本身用不到，因為 isCurrentSemester 這條件
                // 這時剛好也成立）。已知限制：極少數 date 欄位本身格式異常的舊資料，遷移後會
                // 被歸類到「目前學期」而非其歷史真實學期，跨學期統計/封存分批時可能被誤分類；
                // 不影響 date 欄位本身（仍是原始值，日期範圍查詢/月結算不受影響），只影響
                // semesterId 這個衍生欄位的準確度。這類異常資料應該極罕見（date 是既有 V1
                // 資料的核心欄位，本來就有其他既有邏輯依賴它是合法格式）。
                await svc.createSubstituteRecord({
                    ...legacy,
                    originalTeacherId,
                    substituteTeacherId,
                    status: legacy.status || 'approved',
                    isLegacy: true,
                    semesterId: dateToSemesterId(legacy.date),
                    migratedFrom: { source: entry.source, uid: entry.uid, legacyKey: key, migratedAt },
                });
                existingKeys.add(key); // 同批次內若舊資料本身重複，第二筆起視為已存在，避免自我重複匯入
                result.created++;
            } catch (err) {
                result.errors.push({ legacyKey: key, message: (err && err.message) || String(err) });
            }
        }
        done++;
        if (typeof onProgress === 'function' && (done % 10 === 0 || done === legacyRecords.length)) {
            try { onProgress({ done, total: legacyRecords.length }); } catch (_) { /* 進度回呼失敗不可中斷遷移 */ }
        }
    }

    result.unmatchedNames = Array.from(unmatched);

    if (result.created > 0 || result.errors.length > 0) {
        await log.log(LOG_ACTIONS.DATA_MIGRATE, LOG_TARGET_TYPES.SUBSTITUTE_RECORD, null, {
            source: result.migratedSources.map(s => s.source).join('+'),
            total: result.total,
            created: result.created,
            skipped: result.skipped,
            unmatchedNames: result.unmatchedNames,
            errorCount: result.errors.length,
        });
    }

    return result;
}
