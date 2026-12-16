/**
 * V2 舊資料遷移單元測試（Phase 5）
 * 執行：node test/test-legacy-migration.mjs
 *
 * 直接匯入真正的 legacyMigrationService.js（不複製一份邏輯），透過其匯出的 __testHooks
 * 把 schoolDataService / operationLogger / roleService，以及讀 Firestore 舊路徑
 * （users/{uid}/data/substituteSystem）與讀 localStorage 的兩個讀取器，全部換成記憶體 mock，
 * 藉此在不啟動 Firebase / 瀏覽器環境的情況下驗證：偵測兩種來源、取較新者、遷移冪等性、
 * 姓名對不到 ID 仍匯入、下載備份失敗中止遷移、以及 batch 大小的推導。
 * 全程不對 production Firestore（schools/inhu）做任何讀寫。
 *
 * 2026-07-29 敏感欄位私有化：mock 的 createSubstituteRecord 直接複用真正的
 * splitSensitive/deriveAllowedTeacherIds（從 schoolDataService.js 匯入，而非另寫一份邏輯），
 * 模擬「父文件 + private/detail」的拆分結果（存成 { ...publicPart, _private: privatePart }），
 * 讓第 0 節與第 5/7/7c 節的斷言驗證的是真正會上線的拆分規則本身。
 */

import * as legacyMigration from '../src/js/modules/v2/legacyMigrationService.js';
import { LOG_ACTIONS } from '../src/js/modules/v2/schemaConstants.js';
import { splitSensitive, deriveAllowedTeacherIds, SENSITIVE_RECORD_FIELDS } from '../src/js/modules/v2/schoolDataService.js';

let pass = 0, fail = 0;
function eq(actual, expected, label) {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    if (a === e) { pass++; }
    else { fail++; console.error(`✗ ${label}：預期 ${e}，實得 ${a}`); }
}
function ok(cond, label) {
    if (cond) { pass++; }
    else { fail++; console.error(`✗ ${label}`); }
}

/* ---------- 記憶體 mock：取代 schoolDataService 的教師 / 紀錄相關函式 ---------- */
function makeMockDataSvc(initialTeachers = [], initialRecords = []) {
    let seq = 1;
    const records = initialRecords.map(r => ({ ...r }));
    const calls = { createSubstituteRecord: 0 };
    // 模擬連線不穩：getDocs（listTeachers/listSubstituteRecords）靜默回傳殘缺的本機快取；
    // 只讀伺服器的函式（getDocsFromServer）回完整資料，或在 serverFail 時丟錯。
    const mode = { serverFail: false, serverReads: 0, cacheReads: 0 };
    return {
        _records: records,
        _calls: calls,
        _mode: mode,
        async listTeachers() { mode.cacheReads++; return []; },                       // 殘缺快取：名冊空
        async listSubstituteRecords() { mode.cacheReads++; return []; },              // 殘缺快取：看不到任何既有紀錄
        async listTeachersFromServer() {
            mode.serverReads++;
            if (mode.serverFail) throw new Error('offline: server unreachable');
            return initialTeachers.map(t => ({ ...t }));
        },
        async listAllSubstituteRecordsForClear() {
            mode.serverReads++;
            if (mode.serverFail) throw new Error('offline: server unreachable');
            return records.map(r => ({ ...r }));
        },
        async createSubstituteRecord(record) {
            calls.createSubstituteRecord++;
            const now = new Date().toISOString();
            const base = { recordId: `rec_mock_${seq++}`, ...record, createdAt: record.createdAt || now, approvedAt: record.approvedAt || now };
            // 模擬真正 schoolDataService.createSubstituteRecord 的拆分行為：直接呼叫真正的
            // deriveAllowedTeacherIds/splitSensitive（非 mock 自己重寫一份），確保這裡驗證的
            // 是真正會上線的拆分規則，不是 mock 腦補、與正式實作各說各話的假象。
            const allowedTeacherIds = deriveAllowedTeacherIds(base);
            const { publicPart, privatePart, hasSensitive } = splitSensitive(base, allowedTeacherIds);
            const stored = hasSensitive ? { ...publicPart, _private: privatePart } : { ...publicPart };
            records.push(stored);
            return { ...base }; // 呼叫端拿到的仍是完整（未拆分）物件，符合 createSubstituteRecord 的回傳約定
        },
    };
}

function makeMockLogger() {
    const entries = [];
    return { entries, async log(action, targetType, targetId, details) { entries.push({ action, targetType, targetId, details }); } };
}

function makeMockRoleSvc({ isDirector = true, uid = 'uid_director_1' } = {}) {
    return {
        isDirector: () => isDirector,
        getCurrentIdentity: () => ({ uid, name: '測試主任', role: isDirector ? 'director' : 'teacher' }),
    };
}

/** 換上一組全新的 mock，回傳各 mock 供測試斷言用。firestoreLegacy / localStorageLegacy 傳 null 代表該來源無資料。 */
function useMocks({ teachers = [], records = [], firestoreLegacy = null, localStorageLegacy = null, isDirector = true, uid = 'uid_director_1' } = {}) {
    const dataSvc = makeMockDataSvc(teachers, records);
    const logger  = makeMockLogger();
    const roleSvc = makeMockRoleSvc({ isDirector, uid });
    legacyMigration.__testHooks.dataSvc = dataSvc;
    legacyMigration.__testHooks.logger  = logger;
    legacyMigration.__testHooks.roleSvc = roleSvc;
    legacyMigration.__testHooks.serverRead = { attempts: 3, delayMs: 0 };
    legacyMigration.__testHooks.readFirestoreLegacy    = async () => firestoreLegacy;
    legacyMigration.__testHooks.readLocalStorageLegacy = () => localStorageLegacy;
    return { dataSvc, logger, roleSvc };
}

function legacyRecord(overrides = {}) {
    return {
        date: '2026-05-04', period: '第三節', className: '701', subject: '數學',
        originalTeacher: '甲師', substituteTeacher: '乙師', type: '代課', leaveType: '事假',
        ...overrides,
    };
}

/* ================= 0. 直接測試 schoolDataService 的敏感欄位拆分 =================
 * 遷移改動最核心的風險：dataSvc.createSubstituteRecord() 內部把 leaveType/leaveTypeName/
 * reason 拆到 private/detail、並依 originalTeacherId/substituteTeacherId 算出
 * allowedTeacherIds 的邏輯，對「遷移產生的紀錄形狀」（teacherId 可能為 null）是否正確運作。
 * 直接呼叫真正的 splitSensitive/deriveAllowedTeacherIds（非重寫一份邏輯），下面 makeMockDataSvc
 * 也呼叫同一組函式，兩者對得上才有意義。
 */
{
    const record = { ...legacyRecord(), originalTeacherId: 'tch_1', substituteTeacherId: 'tch_2' };
    const allowed = deriveAllowedTeacherIds(record);
    eq(allowed, ['tch_1', 'tch_2'], 'deriveAllowedTeacherIds：從 originalTeacherId/substituteTeacherId 取得當事人');

    const { publicPart, privatePart, hasSensitive } = splitSensitive(record, allowed);
    ok(hasSensitive, 'splitSensitive：含 leaveType 時 hasSensitive 為 true');
    ok(!('leaveType' in publicPart), 'splitSensitive：publicPart 不含 leaveType');
    ok(!SENSITIVE_RECORD_FIELDS.some(f => f in publicPart), 'splitSensitive：publicPart 不含任何敏感欄位');
    eq(privatePart.leaveType, '事假', 'splitSensitive：privatePart.leaveType 正確');
    eq(privatePart.allowedTeacherIds, ['tch_1', 'tch_2'], 'splitSensitive：privatePart.allowedTeacherIds 正確帶入');

    const bothNull = deriveAllowedTeacherIds({ ...legacyRecord(), originalTeacherId: null, substituteTeacherId: null });
    eq(bothNull, [], 'deriveAllowedTeacherIds：全部教師 id 皆為 null 時回傳空陣列（合理降級：僅 approver 可讀）');

    const { hasSensitive: noSensitive, privatePart: emptyPrivate } = splitSensitive({ date: '2026-01-01' }, ['tch_1']);
    ok(!noSensitive, 'splitSensitive：payload 完全沒有敏感欄位時 hasSensitive 為 false');
    eq(emptyPrivate, {}, 'splitSensitive：無敏感欄位時 privatePart 為空物件（呼叫端應略過 private 寫入）');

    // updateSubstituteRecord 的用法：allowedTeacherIds 傳 null，不應覆蓋既有 ACL。
    const { privatePart: updatePrivate } = splitSensitive({ reason: '補充說明' }, null);
    ok(!('allowedTeacherIds' in updatePrivate), 'splitSensitive：allowedTeacherIds 傳 null 時 privatePart 不帶 allowedTeacherIds（避免 merge 覆蓋既有 ACL）');
}

/* ================= 1. 偵測：兩來源皆有 → 不做自動決勝，兩者都列出 =================
 * 2026-07-29 對抗式審查後改版：舊版以 lastModified 決定「取較新者」，但 localStorage
 * 的 payload（dataManager.exportToStorage）根本沒有 lastModified 欄位 → localStorage
 * 恆判為最舊、Firestore 永遠勝出，主任長期離線使用本機時會靜默遷到舊快照。
 * 現在改為回傳所有來源，由遷移一併處理取聯集（重疊由冪等鍵去重）。
 */
{
    useMocks({
        firestoreLegacy:    { substituteRecords: [legacyRecord(), legacyRecord({ date: '2026-05-05' })], lastModified: '2026-06-01T00:00:00.000Z' },
        localStorageLegacy: { substituteRecords: [legacyRecord()], lastModified: '2026-05-01T00:00:00.000Z' },
    });
    const info = await legacyMigration.detectLegacyData();
    eq(info.source, 'both', '偵測-雙來源：兩者皆有紀錄時不自動決勝，source 為 both');
    eq(info.count, 3, '偵測-雙來源：count 為兩來源筆數合計（實際匯入會去重）');
    eq(info.sources.length, 2, '偵測-雙來源：sources 列出兩個來源');
    eq(info.sources[0].source, 'firestore', '偵測-雙來源：sources[0] 為 firestore');
    eq(info.sources[0].count, 2, '偵測-雙來源：firestore 筆數正確');
    eq(info.sources[1].source, 'localStorage', '偵測-雙來源：sources[1] 為 localStorage');
    eq(info.sources[1].count, 1, '偵測-雙來源：localStorage 筆數正確');
    eq(info.lastModified, '2026-06-01T00:00:00.000Z', '偵測-雙來源：lastModified 取兩者中較新者');
}

/* ================= 2. 偵測：localStorage 沒有 lastModified 欄位也不會被忽略 =================
 * 這正是舊版的致命情境——localStorage 實際上永遠沒有 lastModified。
 */
{
    useMocks({
        firestoreLegacy:    { substituteRecords: [legacyRecord()], lastModified: '2026-04-01T00:00:00.000Z' },
        localStorageLegacy: { substituteRecords: [legacyRecord(), legacyRecord(), legacyRecord()] }, // 無 lastModified，與實際情況一致
    });
    const info = await legacyMigration.detectLegacyData();
    eq(info.source, 'both', '偵測-無時間戳：localStorage 缺 lastModified 仍被納入');
    eq(info.count, 4, '偵測-無時間戳：兩來源筆數合計');
    eq(info.sources.find(s => s.source === 'localStorage').count, 3, '偵測-無時間戳：localStorage 的 3 筆沒有被丟掉');
}

/* ================= 2b. 偵測：筆數為 0 的來源不算「有舊資料」 =================
 * V2 自己會持續重寫 localStorage 的 substituteSystemData，物件存在不代表有舊紀錄。
 * 舊版只看物件存在 → 任何開過 V2 的瀏覽器都永遠掛著「偵測到舊資料｜0 筆」假警報。
 */
{
    useMocks({
        firestoreLegacy:    null,
        localStorageLegacy: { substituteRecords: [], teachers: [{ name: '甲師' }], schoolName: 'X 國中' },
    });
    const info = await legacyMigration.detectLegacyData();
    eq(info.source, null, '偵測-空陣列：substituteRecords 為空不算有舊資料');
    eq(info.count, 0, '偵測-空陣列：count 為 0');
    eq(info.sources.length, 0, '偵測-空陣列：sources 為空陣列');
}

/* ================= 2c. 偵測：兩來源皆為 0 筆 → 無舊資料 ================= */
{
    useMocks({
        firestoreLegacy:    { substituteRecords: [], lastModified: '2026-06-01T00:00:00.000Z' },
        localStorageLegacy: { substituteRecords: [] },
    });
    const info = await legacyMigration.detectLegacyData();
    eq(info.source, null, '偵測-雙空：兩來源都 0 筆時回報無舊資料');
    eq(info.sources.length, 0, '偵測-雙空：sources 為空');
}

/* ================= 2d. 遷移：兩來源都會被遷移（取聯集），重疊只匯入一次 ================= */
{
    const shared = legacyRecord({ date: '2026-03-03' });
    useMocks({
        firestoreLegacy:    { substituteRecords: [shared, legacyRecord({ date: '2026-03-04' })], lastModified: '2026-06-01T00:00:00.000Z' },
        localStorageLegacy: { substituteRecords: [shared, legacyRecord({ date: '2026-03-05' })] },
        isDirector: true,
    });
    const stats = await legacyMigration.migrateLegacyRecords();
    eq(stats.total, 4, '遷移-聯集：total 為兩來源筆數合計');
    eq(stats.created, 3, '遷移-聯集：重疊的那筆只匯入一次，共成立 3 筆');
    eq(stats.skipped, 1, '遷移-聯集：重疊的那筆被略過');
    eq(stats.migratedSources.length, 2, '遷移-聯集：migratedSources 記錄兩個來源');
}

/* ================= 3. 偵測：僅單一來源存在 ================= */
{
    useMocks({ firestoreLegacy: { substituteRecords: [legacyRecord()], lastModified: '2026-06-01T00:00:00.000Z' }, localStorageLegacy: null });
    const info = await legacyMigration.detectLegacyData();
    eq(info.source, 'firestore', '偵測-單來源：僅 Firestore 有資料');
    eq(info.count, 1, '偵測-單來源：筆數正確');
}
{
    useMocks({ firestoreLegacy: null, localStorageLegacy: { substituteRecords: [legacyRecord(), legacyRecord()], lastModified: '2026-06-01T00:00:00.000Z' } });
    const info = await legacyMigration.detectLegacyData();
    eq(info.source, 'localStorage', '偵測-單來源：僅 localStorage 有資料');
    eq(info.count, 2, '偵測-單來源：筆數正確');
}

/* ================= 4. 偵測：兩來源皆無 ================= */
{
    useMocks({ firestoreLegacy: null, localStorageLegacy: null });
    const info = await legacyMigration.detectLegacyData();
    eq(info.source, null, '偵測-皆無：source 為 null');
    eq(info.count, 0, '偵測-皆無：count 為 0');
    eq(info.lastModified, null, '偵測-皆無：lastModified 為 null');
}

/* ================= 5. 遷移：正常匯入（教師皆可對應） ================= */
{
    const { dataSvc, logger } = useMocks({
        teachers: [{ teacherId: 'tch_1', name: '甲師' }, { teacherId: 'tch_2', name: '乙師' }],
        firestoreLegacy: {
            substituteRecords: [
                legacyRecord({ date: '2026-05-04' }),
                legacyRecord({ date: '2026-05-05', period: '第五節' }),
            ],
            lastModified: '2026-06-01T00:00:00.000Z',
        },
    });
    const r = await legacyMigration.migrateLegacyRecords({});
    eq(r.total, 2, '正常匯入：total 正確');
    eq(r.created, 2, '正常匯入：新增 2 筆');
    eq(r.skipped, 0, '正常匯入：略過 0 筆');
    eq(r.unmatchedNames, [], '正常匯入：無姓名對不到帳號');
    eq(r.errors, [], '正常匯入：無錯誤');
    eq(dataSvc._calls.createSubstituteRecord, 2, '正常匯入：實際呼叫 createSubstituteRecord 2 次');
    const created = dataSvc._records;
    ok(created.every(x => x.isLegacy === true), '正常匯入：每筆皆標記 isLegacy=true');
    ok(created.every(x => x.migratedFrom && x.migratedFrom.source === 'firestore' && x.migratedFrom.legacyKey), '正常匯入：每筆皆帶 migratedFrom.source/legacyKey');
    ok(created.every(x => x.originalTeacherId === 'tch_1' && x.substituteTeacherId === 'tch_2'), '正常匯入：教師姓名正確反查 teacherId');
    ok(created.every(x => x.status === 'approved'), '正常匯入：預設 status 為 approved');
    ok(created.every(x => !SENSITIVE_RECORD_FIELDS.some(f => f in x)), '正常匯入：父文件（公開部分）不含任何敏感欄位');
    ok(created.every(x => x._private && x._private.leaveType === '事假'), '正常匯入：leaveType 被拆到 private/detail');
    ok(created.every(x => Array.isArray(x._private.allowedTeacherIds)
        && x._private.allowedTeacherIds.length === 2
        && x._private.allowedTeacherIds.includes('tch_1')
        && x._private.allowedTeacherIds.includes('tch_2')), '正常匯入：private/detail.allowedTeacherIds 為 [原任教師,代理教師]（去重）');
    eq(logger.entries.length, 1, '正常匯入：寫入 1 筆操作日誌');
    eq(logger.entries[0].action, LOG_ACTIONS.DATA_MIGRATE, '正常匯入：日誌 action 為 DATA_MIGRATE');
    eq(logger.entries[0].details.created, 2, '正常匯入：日誌 details.created 正確');
}

/* ================= 6. 冪等性：同一份舊資料連跑兩次，第二次必須 0 created ================= */
{
    const { dataSvc } = useMocks({
        teachers: [{ teacherId: 'tch_1', name: '甲師' }, { teacherId: 'tch_2', name: '乙師' }],
        firestoreLegacy: {
            substituteRecords: [
                legacyRecord({ date: '2026-05-04' }),
                legacyRecord({ date: '2026-05-05', period: '第五節' }),
                legacyRecord({ date: '2026-05-06', period: '第六節' }),
            ],
            lastModified: '2026-06-01T00:00:00.000Z',
        },
    });
    const run1 = await legacyMigration.migrateLegacyRecords({});
    eq(run1.created, 3, '冪等-第一次：新增 3 筆');
    eq(run1.skipped, 0, '冪等-第一次：略過 0 筆');
    const countAfterRun1 = dataSvc._records.length;

    // 第二次呼叫前，dataSvc.listSubstituteRecords() 現在會回傳第一次遷移建立的 3 筆紀錄，
    // 但 __testHooks.dataSvc 本身沒被重新指派（同一個 mock 實例持續累積），符合真實情境
    // （Firestore 集合是持續累積的）。firestoreLegacy 讀取器也維持同一份資料未變動。
    const run2 = await legacyMigration.migrateLegacyRecords({});
    eq(run2.created, 0, '冪等-第二次：新增 0 筆（硬性要求）');
    eq(run2.skipped, 3, '冪等-第二次：3 筆皆因 legacyKey 已存在而略過');
    eq(dataSvc._records.length, countAfterRun1, '冪等：兩次遷移後總筆數不變（未產生重複資料）');
}

/* ================= 6b. 防重複寫入：既有紀錄與名冊一律只讀伺服器（2026-11-23）=================
 * 實際事故：UI 遷移用 getDocs，連線不穩時回傳殘缺快取 → existingKeys 不完整 → 重跑重複寫入。
 * mock 的 listTeachers/listSubstituteRecords 一律回殘缺快取（空），只有 *FromServer / ForClear 回完整資料；
 * 若實作誤用 getDocs 版本，下面各斷言會失敗。
 */
{
    const legacy = [
        legacyRecord({ date: '2026-05-04' }),
        legacyRecord({ date: '2026-05-05', period: '第五節' }),
    ];
    const { dataSvc } = useMocks({
        teachers: [{ teacherId: 'tch_1', name: '甲師' }, { teacherId: 'tch_2', name: '乙師' }],
        firestoreLegacy: { substituteRecords: legacy, lastModified: '2026-06-01T00:00:00.000Z' },
    });
    const run1 = await legacyMigration.migrateLegacyRecords({});
    eq(run1.created, 2, '防重複-第一次：新增 2 筆');
    eq(run1.unmatchedNames, [], '防重複：名冊取自伺服器，姓名全數對得上（快取空名冊不影響）');
    ok(dataSvc._records.every(r => r.originalTeacherId === 'tch_1' && r.substituteTeacherId === 'tch_2'), '防重複：寫入的紀錄帶正確 teacherId');
    const run2 = await legacyMigration.migrateLegacyRecords({});
    eq(run2.created, 0, '防重複-重跑：殘缺快取情境下仍新增 0 筆');
    eq(run2.skipped, 2, '防重複-重跑：2 筆皆略過');
    eq(dataSvc._records.length, 2, '防重複：總筆數維持 2');
    eq(dataSvc._mode.cacheReads, 0, '防重複：完全沒有呼叫 getDocs 版（快取）讀取函式');
}

/* 軟刪除的遷移紀錄仍算「已存在」：使用者刪掉的紀錄不因重跑復活 */
{
    const lr = legacyRecord({ date: '2026-05-04' });
    const key = ['2026-05-04', '第三節', '701', '甲師', '乙師'].join('|');
    const { dataSvc } = useMocks({
        records: [{ recordId: 'rec_x', date: '2026-05-04', period: '第三節', className: '701', originalTeacher: '甲師', substituteTeacher: '乙師', status: 'deleted', migratedFrom: { legacyKey: key } }],
        firestoreLegacy: { substituteRecords: [lr] },
    });
    const r = await legacyMigration.migrateLegacyRecords({});
    eq(r.created, 0, '軟刪除-已刪除的遷移紀錄不被重新建立');
    eq(r.skipped, 1, '軟刪除-視為已存在而略過');
    eq(dataSvc._calls.createSubstituteRecord, 0, '軟刪除-未呼叫寫入');
}

/* 伺服器讀取失敗（含重試）→ 丟出中文錯誤、不寫任何紀錄、不寫日誌 */
for (const failing of ['records', 'teachers']) {
    const { dataSvc, logger } = useMocks({
        teachers: [{ teacherId: 'tch_1', name: '甲師' }],
        firestoreLegacy: { substituteRecords: [legacyRecord(), legacyRecord({ date: '2026-05-05' })] },
    });
    const origRec = dataSvc.listAllSubstituteRecordsForClear, origTch = dataSvc.listTeachersFromServer;
    let attempts = 0;
    if (failing === 'records') dataSvc.listAllSubstituteRecordsForClear = async () => { attempts++; throw new Error('offline'); };
    else dataSvc.listTeachersFromServer = async () => { attempts++; throw new Error('offline'); };
    let err = null;
    try { await legacyMigration.migrateLegacyRecords({}); } catch (e) { err = e; }
    ok(err !== null, `讀取失敗-${failing}：丟出錯誤`);
    ok(err && /無法從伺服器讀取/.test(err.message) && /未寫入任何資料/.test(err.message), `讀取失敗-${failing}：錯誤訊息為明確中文`);
    eq(attempts, 3, `讀取失敗-${failing}：重試共 3 次`);
    eq(dataSvc._calls.createSubstituteRecord, 0, `讀取失敗-${failing}：沒有寫入任何紀錄`);
    eq(logger.entries.length, 0, `讀取失敗-${failing}：沒有寫操作日誌`);
    dataSvc.listAllSubstituteRecordsForClear = origRec; dataSvc.listTeachersFromServer = origTch;
}

/* 暫時性失敗：第 1 次失敗、重試成功 → 正常遷移 */
{
    const { dataSvc } = useMocks({
        teachers: [{ teacherId: 'tch_1', name: '甲師' }],
        firestoreLegacy: { substituteRecords: [legacyRecord()] },
    });
    const orig = dataSvc.listAllSubstituteRecordsForClear;
    let n = 0;
    dataSvc.listAllSubstituteRecordsForClear = async () => { if (n++ === 0) throw new Error('flaky'); return orig(); };
    const r = await legacyMigration.migrateLegacyRecords({});
    eq(r.created, 1, '重試成功：遷移照常完成');
}

/* 寫入迴圈中途失敗 → 後續重跑仍冪等（已寫入的不重複、失敗的補上） */
{
    const { dataSvc } = useMocks({
        teachers: [],
        firestoreLegacy: { substituteRecords: [
            legacyRecord({ date: '2026-05-04' }), legacyRecord({ date: '2026-05-05' }), legacyRecord({ date: '2026-05-06' }),
        ] },
    });
    const origCreate = dataSvc.createSubstituteRecord;
    let calls = 0;
    dataSvc.createSubstituteRecord = async (r) => { if (++calls === 2) throw new Error('network dropped'); return origCreate(r); };
    const r1 = await legacyMigration.migrateLegacyRecords({});
    eq([r1.created, r1.errors.length], [2, 1], '中途失敗-第一次：成立 2、錯誤 1');
    dataSvc.createSubstituteRecord = origCreate;
    const r2 = await legacyMigration.migrateLegacyRecords({});
    eq([r2.created, r2.skipped, r2.errors.length], [1, 2, 0], '中途失敗-重跑：只補失敗那筆，其餘略過');
    const r3 = await legacyMigration.migrateLegacyRecords({});
    eq(r3.created, 0, '中途失敗-再重跑：0 筆新增');
    eq(dataSvc._records.length, 3, '中途失敗：最終恰 3 筆、無重複');
}

/* ================= 7. 姓名對不到帳號：仍要匯入，並收集 unmatchedNames ================= */
{
    const { dataSvc } = useMocks({
        teachers: [{ teacherId: 'tch_1', name: '甲師' }], // 乙師不存在於教師名單
        firestoreLegacy: { substituteRecords: [legacyRecord()], lastModified: '2026-06-01T00:00:00.000Z' },
    });
    const r = await legacyMigration.migrateLegacyRecords({});
    eq(r.created, 1, '姓名對不到帳號：仍然新增 1 筆（不因對不到 ID 而丟棄）');
    eq(r.unmatchedNames, ['乙師'], '姓名對不到帳號：unmatchedNames 收集到「乙師」');
    const rec = dataSvc._records[0];
    eq(rec.originalTeacherId, 'tch_1', '姓名對不到帳號：originalTeacherId 仍正確解析');
    eq(rec.substituteTeacherId, null, '姓名對不到帳號：substituteTeacherId 為 null（非拋錯或跳過）');
    ok(rec._private && rec._private.leaveType === '事假', '姓名對不到帳號：leaveType 仍正確拆到 private/detail（不因對不到 ID 而遺失假別）');
    eq(rec._private.allowedTeacherIds, ['tch_1'], '姓名對不到帳號：allowedTeacherIds 只保留查得到的 tch_1（null 已過濾）');
}

/* ================= 7c. 姓名兩邊都對不到帳號：allowedTeacherIds 降級為空陣列（僅 approver 可讀） ================= */
{
    const { dataSvc } = useMocks({
        teachers: [], // 甲師、乙師皆不存在於教師名單
        firestoreLegacy: { substituteRecords: [legacyRecord()], lastModified: '2026-06-01T00:00:00.000Z' },
    });
    const r = await legacyMigration.migrateLegacyRecords({});
    eq(r.created, 1, '兩邊皆對不到帳號：仍然新增 1 筆');
    const rec = dataSvc._records[0];
    eq(rec.originalTeacherId, null, '兩邊皆對不到帳號：originalTeacherId 為 null');
    eq(rec.substituteTeacherId, null, '兩邊皆對不到帳號：substituteTeacherId 為 null');
    ok(rec._private && rec._private.leaveType === '事假', '兩邊皆對不到帳號：leaveType 仍拆到 private/detail（假別資料不因對不到帳號而遺失）');
    eq(rec._private.allowedTeacherIds, [], '兩邊皆對不到帳號：allowedTeacherIds 降級為空陣列，僅 approver 可讀');
}

/* ================= 7b. 舊資料來源本身重複列：同批次內第二筆視為已存在，避免自我重複 ================= */
{
    const { dataSvc } = useMocks({
        teachers: [{ teacherId: 'tch_1', name: '甲師' }, { teacherId: 'tch_2', name: '乙師' }],
        firestoreLegacy: { substituteRecords: [legacyRecord(), legacyRecord()], lastModified: '2026-06-01T00:00:00.000Z' },
    });
    const r = await legacyMigration.migrateLegacyRecords({});
    eq(r.total, 2, '批次內重複列：total 仍為 2');
    eq(r.created, 1, '批次內重複列：只有第一筆真正新增');
    eq(r.skipped, 1, '批次內重複列：第二筆因 key 相同視為已存在而略過');
    eq(dataSvc._records.length, 1, '批次內重複列：實際只寫入 1 筆');
}

/* ================= 8. 未登入 director → 拒絕執行 ================= */
{
    useMocks({
        isDirector: false,
        firestoreLegacy: { substituteRecords: [legacyRecord()], lastModified: '2026-06-01T00:00:00.000Z' },
    });
    let threw = false, message = '';
    try { await legacyMigration.migrateLegacyRecords({}); }
    catch (e) { threw = true; message = e.message; }
    ok(threw, '非 director 呼叫 migrateLegacyRecords：應拋出例外');
    ok(message.includes('主任'), '非 director 呼叫：錯誤訊息提及僅主任可執行');
}

/* ================= 9. 無舊資料：回傳全零結果，不拋錯 ================= */
{
    useMocks({ firestoreLegacy: null, localStorageLegacy: null });
    const r = await legacyMigration.migrateLegacyRecords({});
    eq(r.total, 0, '無舊資料：total 為 0');
    eq(r.created, 0, '無舊資料：created 為 0');
    eq(r.skipped, 0, '無舊資料：skipped 為 0');
    eq(r.unmatchedNames, [], '無舊資料：unmatchedNames 為空陣列');
    eq(r.errors, [], '無舊資料：errors 為空陣列');
}

/* ================= 10. onProgress 節流：每 10 筆回報一次，且最後一筆一定回報 ================= */
{
    const teachers = [{ teacherId: 'tch_1', name: '甲師' }, { teacherId: 'tch_2', name: '乙師' }];
    const records = Array.from({ length: 25 }, (_, i) => legacyRecord({ date: `2026-05-${String(i + 1).padStart(2, '0')}` }));
    useMocks({ teachers, firestoreLegacy: { substituteRecords: records, lastModified: '2026-06-01T00:00:00.000Z' } });

    const progressCalls = [];
    const r = await legacyMigration.migrateLegacyRecords({ onProgress: (p) => progressCalls.push({ ...p }) });
    eq(r.created, 25, 'onProgress：25 筆全數新增');
    eq(progressCalls.length, 3, 'onProgress：25 筆應回報 3 次（第 10、20、25 筆）');
    eq(progressCalls.map(p => p.done), [10, 20, 25], 'onProgress：done 依序為 10/20/25');
    ok(progressCalls.every(p => p.total === 25), 'onProgress：total 每次皆為 25');
}

/* ================= 11. onProgress 拋錯不可中斷遷移 ================= */
{
    const teachers = [{ teacherId: 'tch_1', name: '甲師' }, { teacherId: 'tch_2', name: '乙師' }];
    useMocks({ teachers, firestoreLegacy: { substituteRecords: [legacyRecord()], lastModified: '2026-06-01T00:00:00.000Z' } });
    const r = await legacyMigration.migrateLegacyRecords({ onProgress: () => { throw new Error('UI 回呼故意壞掉'); } });
    eq(r.created, 1, 'onProgress 拋錯：遷移仍完成，不受回呼例外影響');
}

/* ================= 12. 模擬 v2-app.js 的「先下載備份、失敗即中止」流程 ================= */
/* legacyMigrationService.js 刻意不碰 DOM（無 Blob/URL.createObjectURL），實際下載由呼叫端
 * （v2-app.js 的 downloadLegacyBackupJson）注入的 downloadFn 執行；這裡直接呼叫真正的
 * getLegacyBackupPayload() / migrateLegacyRecords()，依 v2-app.js 綁定按鈕時完全相同的順序
 * 呼叫，驗證「downloadFn 拋錯 → 絕不呼叫 migrateLegacyRecords（createSubstituteRecord 呼叫數
 * 仍為 0）」；「downloadFn 成功 → 才會繼續遷移」。 */
async function simulateMigrateButtonFlow(downloadFn) {
    const backup = await legacyMigration.getLegacyBackupPayload();
    if (!backup) return { aborted: true, reason: 'no-data' };
    try {
        await downloadFn(backup);
    } catch (_) {
        return { aborted: true, reason: 'download-failed' };
    }
    const stats = await legacyMigration.migrateLegacyRecords({});
    return { aborted: false, stats };
}
{
    const { dataSvc } = useMocks({
        teachers: [{ teacherId: 'tch_1', name: '甲師' }, { teacherId: 'tch_2', name: '乙師' }],
        firestoreLegacy: { substituteRecords: [legacyRecord()], lastModified: '2026-06-01T00:00:00.000Z' },
    });
    const failingDownload = async () => { throw new Error('瀏覽器封鎖下載'); };
    const result = await simulateMigrateButtonFlow(failingDownload);
    ok(result.aborted === true && result.reason === 'download-failed', '下載備份失敗：流程回報 aborted/download-failed');
    eq(dataSvc._calls.createSubstituteRecord, 0, '下載備份失敗：完全未呼叫 createSubstituteRecord（遷移未執行）');
}
{
    const { dataSvc } = useMocks({
        teachers: [{ teacherId: 'tch_1', name: '甲師' }, { teacherId: 'tch_2', name: '乙師' }],
        firestoreLegacy: { substituteRecords: [legacyRecord()], lastModified: '2026-06-01T00:00:00.000Z' },
    });
    const okDownload = async () => { /* 模擬成功觸發瀏覽器下載 */ };
    const result = await simulateMigrateButtonFlow(okDownload);
    ok(result.aborted === false, '下載備份成功：流程未中止');
    eq(result.stats.created, 1, '下載備份成功：繼續完成遷移，新增 1 筆');
    eq(dataSvc._calls.createSubstituteRecord, 1, '下載備份成功：createSubstituteRecord 確實被呼叫');
}

/* ================= 12b. 離線：偵測標為「未知」並保留本機來源；遷移與備份嚴格中止 =================
 * 雲端讀取 unavailable 時，偵測不可誤報成「沒有舊資料」，也不可連帶丟失本機來源；
 * 但備份與遷移只要讀不到雲端就必須中止、0 寫入（偵測的容錯模式不可外溢）。
 */
{
    const lsLegacy = { substituteRecords: [legacyRecord(), legacyRecord({ date: '2026-05-05' })] };
    const fsLegacy = { substituteRecords: [legacyRecord({ date: '2026-05-06' })], lastModified: '2026-06-01T00:00:00.000Z' };
    const fail_ = (code) => async () => { const e = new Error('client is offline'); if (code) e.code = code; throw e; };

    // 正常：無資料 / 單來源 / 雙來源 → ready
    for (const [label, fsd, lsd, n] of [
        ['無資料', null, null, 0], ['僅雲端', fsLegacy, null, 1], ['僅本機', null, lsLegacy, 1], ['雙來源', fsLegacy, lsLegacy, 2],
    ]) {
        useMocks({ firestoreLegacy: fsd, localStorageLegacy: lsd });
        const info = await legacyMigration.detectLegacyData();
        eq([info.status, info.retryable, info.firestoreFailed, info.sources.length], ['ready', false, false, n], `離線-正常(${label})：status ready、可不重試、雲端未失敗`);
    }

    // unavailable（兩種寫法）+ 無本機資料
    for (const code of ['unavailable', 'firestore/unavailable']) {
        useMocks({ localStorageLegacy: null });
        legacyMigration.__testHooks.readFirestoreLegacy = fail_(code);
        const info = await legacyMigration.detectLegacyData();
        eq([info.status, info.retryable, info.firestoreFailed, info.source, info.count, info.sources], ['unknown', true, true, null, 0, []], `離線-${code}：標為 unknown 且可重試，不誤報為已確認無資料`);
    }

    // unavailable + 本機有資料：本機來源完整保留
    {
        useMocks({ localStorageLegacy: lsLegacy });
        legacyMigration.__testHooks.readFirestoreLegacy = fail_('unavailable');
        const info = await legacyMigration.detectLegacyData();
        eq([info.status, info.retryable, info.firestoreFailed], ['unknown', true, true], '離線-有本機：仍為 unknown');
        eq([info.source, info.count, info.sources.length, info.sources[0].source], ['localStorage', 2, 1, 'localStorage'], '離線-有本機：本機來源與筆數完整保留');
    }

    // permission-denied → error，不重試，保留本機來源；無 code 的錯誤也視為 error
    for (const code of ['permission-denied', undefined]) {
        useMocks({ localStorageLegacy: lsLegacy });
        legacyMigration.__testHooks.readFirestoreLegacy = fail_(code);
        const info = await legacyMigration.detectLegacyData();
        eq([info.status, info.retryable, info.firestoreFailed, info.source, info.count], ['error', false, true, 'localStorage', 2], `離線-${code || '無 code'}：標為 error、不重試、保留本機來源`);
    }

    // 嚴格中止不變式：即使本機有資料，備份與遷移都必須 reject、0 寫入、0 日誌
    {
        const { dataSvc, logger } = useMocks({ localStorageLegacy: lsLegacy, teachers: [{ teacherId: 't1', name: '甲師' }] });
        legacyMigration.__testHooks.readFirestoreLegacy = fail_('unavailable');
        let backupErr = null, migrateErr = null;
        try { await legacyMigration.getLegacyBackupPayload(); } catch (e) { backupErr = e; }
        try { await legacyMigration.migrateLegacyRecords(); } catch (e) { migrateErr = e; }
        ok(backupErr !== null, '離線嚴格中止：getLegacyBackupPayload 必須 reject（不可只備份本機來源）');
        ok(migrateErr !== null, '離線嚴格中止：migrateLegacyRecords 必須 reject');
        eq(dataSvc._calls.createSubstituteRecord, 0, '離線嚴格中止：0 筆寫入');
        eq(logger.entries.length, 0, '離線嚴格中止：0 筆日誌');
    }
}

/* ================= 12b. 連線恢復單次監聽 subscribeLegacyRecovery =================
 * 離線期間讀不到雲端時改由單文件監聽被動等候：只接受伺服器確認（fromCache === false）的快照，
 * 收到第一筆即自行退訂並給出與 detectLegacyData 相同形狀的 ready 結果。
 * 以記憶體替身取代 Firestore 函式庫（經 __testHooks.getFirestore），不連任何真實服務。
 */
{
    const tick = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); await new Promise(r => setTimeout(r, 0)); };
    const snapOf = (data, fromCache) => ({ metadata: { fromCache }, exists: () => data != null, data: () => data });
    function makeFakeFs() {
        const fsx = {
            db: {}, paths: [], opts: [], onSnapshotCalls: 0, unsubCalls: 0, listeners: [], syncPush: null,
            doc(_db, path) { fsx.paths.push(path); return { path }; },
            onSnapshot(_ref, opts, next, err) {
                fsx.onSnapshotCalls++; fsx.opts.push(opts);
                const l = { next, err, active: true };
                fsx.listeners.push(l);
                if (fsx.syncPush) next(fsx.syncPush);
                return () => { l.active = false; fsx.unsubCalls++; };
            },
            push(snap) { for (const l of fsx.listeners) if (l.active) l.next(snap); },
            pushForce(snap) { for (const l of fsx.listeners) l.next(snap); },       // 即使已退訂也硬推，驗證內部守門
            fail(e) { for (const l of fsx.listeners) if (l.active) l.err(e); },
        };
        return fsx;
    }
    const fsLegacy = { substituteRecords: [legacyRecord(), legacyRecord({ date: '2026-05-06' })], lastModified: '2026-06-01T00:00:00.000Z' };
    const lsLegacy = { substituteRecords: [legacyRecord({ date: '2026-05-07' })] };
    const setup = ({ fsData = null, lsData = null } = {}) => {
        useMocks({ firestoreLegacy: fsData, localStorageLegacy: lsData });
        const fsx = makeFakeFs();
        legacyMigration.__testHooks.getFirestore = async () => fsx;
        return fsx;
    };
    const collect = () => { const r = { resolved: [], errors: [] }; r.onResolved = i => r.resolved.push(i); r.onError = e => r.errors.push(e); return r; };

    // (a) 快取快照一律忽略：0 回呼、不退訂；缺 metadata 同樣忽略
    {
        const fsx = setup({ fsData: fsLegacy });
        const c = collect();
        const stop = legacyMigration.subscribeLegacyRecovery(c.onResolved, c.onError);
        ok(typeof stop === 'function', '恢復監聽：同步回傳 stop 函式');
        await tick();
        eq([fsx.onSnapshotCalls, fsx.paths, fsx.opts], [1, ['users/uid_director_1/data/substituteSystem'], [{ includeMetadataChanges: true }]], '恢復監聽：訂閱單一舊資料文件且帶 includeMetadataChanges');
        fsx.push(snapOf(fsLegacy, true));
        fsx.push({ exists: () => true, data: () => fsLegacy });
        fsx.push(snapOf(null, undefined));
        await tick();
        eq([c.resolved.length, c.errors.length, fsx.unsubCalls], [0, 0, 0], '恢復監聽：fromCache 為 true／缺 metadata 的快照被忽略（0 回呼、不退訂）');
        stop();
        eq(fsx.unsubCalls, 1, '恢復監聽：手動 stop 會退訂');
        stop();
        eq(fsx.unsubCalls, 1, '恢復監聽：stop 可重複呼叫、只退訂一次');
    }

    // (b) 首筆伺服器快照：有雲端資料／文件不存在／雲端＋本機雙來源，皆自動退訂且形狀與 detectLegacyData 一致
    for (const [label, fsData, lsData] of [['有雲端資料', fsLegacy, null], ['雲端文件不存在', null, null], ['雲端文件不存在但本機有資料', null, lsLegacy], ['雲端＋本機雙來源', fsLegacy, lsLegacy]]) {
        const fsx = setup({ fsData, lsData });
        const expected = await legacyMigration.detectLegacyData();
        const c = collect();
        legacyMigration.subscribeLegacyRecovery(c.onResolved, c.onError);
        await tick();
        fsx.push(snapOf(fsData, true));                       // 先來一筆快取，必須被忽略
        eq(c.resolved.length, 0, `恢復監聽-${label}：先到的快取快照不觸發`);
        fsx.push(snapOf(fsData, false));
        eq(c.resolved.length, 1, `恢復監聽-${label}：首筆伺服器確認快照觸發一次 onResolved`);
        eq(c.resolved[0], expected, `恢復監聽-${label}：輸出與 detectLegacyData() 完全一致`);
        eq([c.resolved[0].status, c.resolved[0].retryable, c.resolved[0].firestoreFailed], ['ready', false, false], `恢復監聽-${label}：status ready`);
        eq(fsx.unsubCalls, 1, `恢復監聽-${label}：收到後立即退訂`);
        fsx.pushForce(snapOf(fsData, false));
        fsx.pushForce(snapOf(fsData, false));
        eq(c.resolved.length, 1, `恢復監聽-${label}：退訂後再推送不再回呼`);
    }

    // (c) 非同步取消競態：getFirestore 尚未完成即 stop → 不建立任何訂閱
    {
        const fsx = makeFakeFs();
        useMocks({ firestoreLegacy: fsLegacy });
        let release;
        legacyMigration.__testHooks.getFirestore = () => new Promise(res => { release = () => res(fsx); });
        const c = collect();
        const stop = legacyMigration.subscribeLegacyRecovery(c.onResolved, c.onError);
        await tick();
        stop();
        release();
        await tick();
        eq([fsx.onSnapshotCalls, fsx.unsubCalls, c.resolved.length], [0, 0, 0], '恢復監聽-取消競態：函式庫載入完成前已 stop，fs.onSnapshot 呼叫數為 0');
    }

    // (d) 同步回呼防 TDZ：onSnapshot 返回前同步推送伺服器快照，不拋錯且必定退訂
    {
        const fsx = setup({ fsData: fsLegacy });
        fsx.syncPush = snapOf(fsLegacy, false);
        const c = collect();
        let threw = null;
        try { legacyMigration.subscribeLegacyRecovery(c.onResolved, c.onError); await tick(); } catch (e) { threw = e; }
        eq([threw, c.resolved.length, fsx.onSnapshotCalls, fsx.unsubCalls], [null, 1, 1, 1], '恢復監聽-同步回呼：不拋錯、回呼一次、訂閱必已退訂');
        eq(c.errors.length, 0, '恢復監聽-同步回呼：無錯誤回呼');
    }

    // (e) 訂閱錯誤（permission-denied）：自動退訂並呼叫 onError，之後不再回呼
    {
        const fsx = setup({ fsData: fsLegacy });
        const c = collect();
        legacyMigration.subscribeLegacyRecovery(c.onResolved, c.onError);
        await tick();
        const err = Object.assign(new Error('denied'), { code: 'permission-denied' });
        fsx.fail(err);
        eq([c.errors.length, c.errors[0] === err, fsx.unsubCalls, c.resolved.length], [1, true, 1, 0], '恢復監聽-錯誤：permission-denied 先退訂再呼叫 onError');
        fsx.pushForce(snapOf(fsLegacy, false));
        eq(c.resolved.length, 0, '恢復監聽-錯誤：退訂後晚到的快照不回呼');
    }

    // (f) getFirestore 本身失敗 → onError；無 uid → 不建立訂閱
    {
        useMocks({ firestoreLegacy: fsLegacy });
        legacyMigration.__testHooks.getFirestore = async () => { throw new Error('lib load failed'); };
        const c = collect();
        legacyMigration.subscribeLegacyRecovery(c.onResolved, c.onError);
        await tick();
        eq([c.errors.length, c.resolved.length], [1, 0], '恢復監聽：函式庫載入失敗回報 onError');
        const fsx = makeFakeFs();
        useMocks({ firestoreLegacy: fsLegacy, uid: null });
        legacyMigration.__testHooks.getFirestore = async () => fsx;
        const c2 = collect();
        const stop2 = legacyMigration.subscribeLegacyRecovery(c2.onResolved, c2.onError);
        await tick();
        eq([typeof stop2, fsx.onSnapshotCalls], ['function', 0], '恢復監聽：無 uid 時回傳空 stop、不建立訂閱');
    }

    // (g) 備份與遷移完全不經 onSnapshot：離線嚴格中止不變式仍成立
    {
        const fsx = makeFakeFs();
        const { dataSvc } = useMocks({ localStorageLegacy: lsLegacy, teachers: [{ teacherId: 't1', name: '甲師' }] });
        legacyMigration.__testHooks.getFirestore = async () => fsx;
        legacyMigration.__testHooks.readFirestoreLegacy = async () => { const e = new Error('offline'); e.code = 'unavailable'; throw e; };
        let b = null, m = null;
        try { await legacyMigration.getLegacyBackupPayload(); } catch (e) { b = e; }
        try { await legacyMigration.migrateLegacyRecords(); } catch (e) { m = e; }
        ok(b !== null && m !== null, '恢復監聽-不變式：離線時備份與遷移仍必須 reject');
        eq([dataSvc._calls.createSubstituteRecord, fsx.onSnapshotCalls], [0, 0], '恢復監聽-不變式：0 寫入、備份與遷移不建立任何監聽');
    }
}

console.log(`\n結果：通過 ${pass}，失敗 ${fail}`);

/* ================================================================================
 * 13. batch 大小推導（模擬 + 推算，不對 production Firestore 做任何寫入）
 *
 * 依 firestore.rules 實際內容（substituteRecords create 規則呼叫 isApprover(schoolId)）
 * 逐一追蹤呼叫鏈，手算每個分支會觸發幾次 get()/exists() rules document access：
 * ================================================================================ */
{
    // 最佳情況：登入 email 就在 schools/inhu/config/main.initialAdminEmails 白名單內，
    // isInitialDirector() 短路成立即回傳 true，完全不進入 myTeacherExists/myTeacherDoc 分支。
    // configExists() 1 次 get/exists 呼叫（exists）；configDoc() 在 isInitialDirector 內被
    // 文字呼叫兩次（.initialAdminEmails is list 一次、.hasAny(...) 一次）——是否會被 Firestore
    // 依相同 path 快取尚無法從程式碼本身確認，故保守不假設快取，逐次計數。
    const BEST_CASE_ACCESS_PER_CREATE = 1 /* configExists */ + 2 /* configDoc ×2 */;

    // 最差情況：email 不在白名單（例如 section_chief、或後補晉升未寫入 config 的主任），
    // isInitialDirector 先落空（仍花掉 3 次），接著 myTeacherExists()（內部呼叫
    // mappingExists 與巢狀 myTeacherId→mappingExists+myMapping，再加自身的 exists）與
    // myTeacherDoc()（內部再次呼叫 myTeacherId→mappingExists+myMapping，再加自身的 get）
    // 皆需求值，若無任何快取，粗估總數落在 10 次左右。
    const WORST_CASE_ACCESS_PER_CREATE_NO_CACHE = 10;

    // Firestore 對單一 batch / transaction 的 rules document access 上限（依 Firestore 文件，
    // 「Each transaction or batch of writes can perform a maximum of 20 document access calls
    // via get()/exists() in Security Rules, shared across all writes in that transaction/batch」
    // ——重點是「共用同一額度」，不是每筆各自 20 次）。
    const SHARED_BUDGET_PER_BATCH = 20;

    const planDocBatchSize = 400; // docs/PLAN_v2.0.0.md §7 原訂數字
    const candidateSmallBatch = 10; // 若堅持要用 writeBatch，PLAN 外最直覺會想到的保守數字

    console.log('\n---- batch 大小推導（見 legacyMigrationService.js 檔頭註解的完整版本）----');
    console.log(`樂觀估計：每筆 create 觸發 ${BEST_CASE_ACCESS_PER_CREATE} 次 rules document access（白名單主任捷徑）`);
    console.log(`悲觀估計：每筆 create 觸發約 ${WORST_CASE_ACCESS_PER_CREATE_NO_CACHE} 次（需查 teachers/userMappings 才能判定 approver 身份）`);
    console.log(`單一 batch/transaction 共用配額：約 ${SHARED_BUDGET_PER_BATCH} 次`);
    console.log(`→ PLAN 原訂批次 ${planDocBatchSize} 筆：樂觀 ${planDocBatchSize * BEST_CASE_ACCESS_PER_CREATE} 次／悲觀 ${planDocBatchSize * WORST_CASE_ACCESS_PER_CREATE_NO_CACHE} 次，皆遠超配額 → 不可行`);
    console.log(`→ 保守小批次 ${candidateSmallBatch} 筆：樂觀 ${candidateSmallBatch * BEST_CASE_ACCESS_PER_CREATE} 次（已達/超過配額，無安全餘裕）／悲觀 ${candidateSmallBatch * WORST_CASE_ACCESS_PER_CREATE_NO_CACHE} 次（遠超配額）→ 仍不可行`);

    ok(planDocBatchSize * BEST_CASE_ACCESS_PER_CREATE > SHARED_BUDGET_PER_BATCH, '批次推導：PLAN 原訂 400 筆/batch 即使用最樂觀估計仍超過共用配額');
    ok(candidateSmallBatch * BEST_CASE_ACCESS_PER_CREATE >= SHARED_BUDGET_PER_BATCH, '批次推導：保守的 10 筆/batch 用最樂觀估計也已無安全餘裕（20/20）');
    ok(candidateSmallBatch * WORST_CASE_ACCESS_PER_CREATE_NO_CACHE > SHARED_BUDGET_PER_BATCH, '批次推導：10 筆/batch 用悲觀估計遠超配額');

    // 結論：任何會被同一 writeBatch/runTransaction 共用配額的分組寫入，安全批次大小都小到
    // 個位數、且隨遷移操作者是否在白名單內而變動，不值得維護一個「魔術數字」。
    // 本模組選擇的策略——逐筆呼叫 dataSvc.createSubstituteRecord()（單一 setDoc，不進
    // batch/transaction）——讓每筆的 rules 判斷各自獨立起算配額，等同「安全批次大小 = 1」，
    // 徹底迴避這個問題。上面第 5～11 節的測試已證明這個策略在冪等性、姓名對應、進度回報、
    // 下載中止等情境下都正確運作。
    console.log('結論：本模組不使用 writeBatch/runTransaction，逐筆呼叫 createSubstituteRecord()（單一 setDoc），迴避共用配額問題，等同「安全批次大小 = 1」。\n');
}

console.log(`\n最終結果：通過 ${pass}，失敗 ${fail}`);
process.exit(fail === 0 ? 0 : 1);
