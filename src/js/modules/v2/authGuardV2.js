/**
 * V2 登入綁定閘
 *
 * 於 Google OAuth 登入完成後呼叫 resolveIdentity(user)：
 *   0.（Stage 4，opus 驗收 B1）先解析 uid 屬於哪所學校（resolveSchoolIdForUid()）。完全
 *      查無所屬學校時（不是讀取失敗、不是部署過渡期，是真的沒有）直接回傳 null，**不寫
 *      joinAttempt**（沒有學校可歸屬）——呼叫端（v2-app.js）導向「加入既有學校／申請開通
 *      新學校」雙選項畫面，不再呼叫 signOut。
 *   1. schoolId 確定後，讀 schools/{id}/emailIndex/{我的email} 拿 teacherId（Stage 0 §3.4a）。
 *   2. 若 email 在 config.initialAdminEmails 清單中（白名單，主任初始名單）
 *      → 找到 teacherId 則升級該教師檔為 director；
 *        找不到則建立一筆「教務主任」教師紀錄並綁定為 director（全新學校 bootstrap）。
 *   3. 若 email 對到 emailIndex 中的 teacherId（一般教師）
 *      → 設為該教師（role 依 teachers 紀錄；舊 'admin' 由 normalizeRole 轉為 'director'）。
 *   4. schoolId 已知但配對不到教師（例如 director 尚未在該校建檔，或曾被移除，或
 *      userDirectory 記錯了學校）
 *      → 寫 joinAttempt 紀錄到「該校」（讓該校 approver 看得到有人嘗試加入），回傳 null；
 *        呼叫端同樣導向雙選項畫面（不會自動 signOut），使用者可再次嘗試「加入」不同代碼，
 *        或送出「申請開通新學校」。opus 驗收 R2：Stage 3 原本在這裡有一個「自救」機制
 *        （schoolId 來自既有條目但配對失敗時，靜默改用 DEFAULT_SCHOOL_ID 重試一次），
 *        多租戶下已移除——「使用者自己在雙選項畫面輸入正確代碼」是比「系統替他猜一次」
 *        更明確、更不會猜錯的復原路徑，見 resolveIdentity() 內對應說明。
 *
 * 成功綁定時會將身份寫入 roleService（setCurrentIdentity，內部自動 normalizeRole）。
 *
 * Stage 0（2026-07-31，見 docs/RESEARCH-multitenancy-semester.md §3.3/§3.4）：
 * firestore.rules 的 teachers 讀取從「任何登入者」收緊為「isMember(schoolId)」（成員限定），
 * 首登（尚無 userMappings）因此讀不到 teachers 集合，原本「讀 teachers 集合以 email 配對」
 * 的流程必須改走 emailIndex（規則只開放 get 自己那一份，不需成員資格）。
 *
 * ⚠ 寫入順序不可顛倒：mapping 尚未建立時 isMember(schoolId) 恆為 false，此刻直接
 * getDoc(teachers/{id}) 一樣會被拒——必須「先用 emailIndex 查到的 teacherId 建立
 * userMappings（其 create 規則靠內部 get() 驗證 email 相符，不受 teachers 的 read
 * 規則限制），mapping 建立後才讀教師檔本體」。config 讀取同理收緊為
 * isMemberOrBootstrapDirector，見 getInitialDirectorEmails() 的容錯處理。
 *
 * 驗收修復（2026-07-31）：
 *   - S5：getEmailIndexEntry() 查詢包 try/catch，失敗一律視同查無配對，走正常拒絕
 *     流程，不讓例外變成未捕捉的系統錯誤。
 *   - S6：emailIndex 查無條目時，後備讀自己的 userMappings/{uid}（自己讀自己不需要
 *     成員資格），取既有 linkedTeacherId 接著跑完整流程——索引缺條目不會把「本來就是
 *     成員」的既有教師擋在登入門外。
 *   - S6-R：上述後備路徑取到 teacherId 時代表 mapping 已經存在（isMember 已成立），
 *     跳過 upsertUserMapping 直接讀教師檔——不重複寫入，代價是這次登入不刷新
 *     lastLoginAt 等欄位，見 resolveIdentity() 內 `mappingAlreadyExists` 分支的說明。
 *
 * v2.0.0 升級：白名單建立角色從 ADMIN 改為 DIRECTOR；舊資料 role='admin' 視同 director。
 * Firestore config.initialAdminEmails 欄位名稱維持（避免破壞既有 schools/default config 文件）。
 *
 * Stage 3（2026-07-31，RESEARCH-multitenancy-semester.md §8 Stage 3／§4 集合設計預告）：
 * SCHOOL_ID 動態化。以下所有 dataSvc 呼叫（getConfig/getEmailIndexEntry/getTeacher/...）
 * 內部都透過 SCHEMA_PATHS 依賴 schemaConstants.getActiveSchoolId()，因此本函式必須在
 * 呼叫任何一個 dataSvc 函式「之前」，先解析出這位使用者所屬的學校並呼叫
 * schemaConstants.setActiveSchoolId()——順序寫在 resolveIdentity() 最開頭，
 * 見 resolveSchoolIdForUid() 的完整說明（含目前唯一支援的 fallback 策略）。
 */

import * as dataSvc from './schoolDataService.js';
import * as logger  from './operationLogger.js';
import * as roleSvc from './roleService.js';
import { ROLES, normalizeRole, DEFAULT_SCHOOL_ID, getActiveSchoolId, setActiveSchoolId, resetActiveSchoolId } from './schemaConstants.js';

/**
 * 解析這個 uid 屬於哪所學校，供 resolveIdentity() 在任何 dataSvc 呼叫之前先設定
 * getActiveSchoolId()。
 *
 * 解析順序：
 *   1. 讀頂層 userDirectory/{uid}（不需要知道 schoolId，見 SCHEMA_PATHS.userDirectoryDoc
 *      定義處的說明）。找到就直接回傳裡面記的 schoolId。
 *   2. 找不到（回填腳本尚未執行、或這是一個從未被任何 userDirectory 記錄過的使用者，
 *      Firestore 對這種情況的回應是 `snap.exists()===false`，不是拋錯）：
 *      相容期 fallback 到 DEFAULT_SCHOOL_ID（目前恆為 'inhu'，唯一正式服務的學校）——
 *      這保證現有 inhu 使用者在回填腳本尚未執行的過渡期內，登入行為與 Stage 3 之前
 *      完全一致，不會因為查不到 userDirectory 就被拒於門外。
 *
 * ⚠ Stage 3 opus 驗收 中2：「查無條目」與「讀取本身失敗」語意不同，回傳值用 readFailed
 * 旗標區分（呼叫端見 resolveIdentity()），不能都 fallback 到 DEFAULT_SCHOOL_ID 混為一談——
 * 「查無條目」是 Firestore 明確告訴我們「這份文件不存在」，fallback 有依據；「讀取失敗」是
 * 我們根本不知道答案。在 Stage 3 現況（只有一所學校）兩者 fallback 後看起來沒有差異，但
 * Stage 4 開放多校後，一個屬於其他學校的使用者若剛好遇到暫時性讀取失敗，會被錯誤地當成
 * inhu 的人登入——這是需要提前擋下的錯置風險。
 *
 * 但這裡進一步把 `permission-denied` 從「讀取失敗」中排除、仍視同「查無條目」處理，理由是
 * 部署過渡期的已知情境（見 docs/STAGE0-DEPLOY.md「附註：Stage 3」組合②：新 client × 舊
 * rules，`userDirectory` 尚未加入 match 區塊，Firestore 對未匹配路徑一律 DENY）——在**新**
 * 規則下，讀自己 uid 的 userDirectory 恆放行（`request.auth.uid == uid` 必成立），這個錯誤
 * 碼理論上不會再出現於穩定態，可以安全地當作「這個功能還沒佈署好」而非「我們不知道答案」。
 * 其餘任何錯誤碼（網路逾時、服務不可用等）才真正代表「不知道」，readFailed=true。
 *
 * opus 驗收 B1（TODO 完成，2026-07-31）：開放註冊上線後，「查無條目」這條路徑**不再**無條件
 * fallback 到 DEFAULT_SCHOOL_ID——原本的假設（「查無 userDirectory 的人一律視為 inhu 的人」）
 * 只在「全站只有一所學校」時成立；Stage 4 核准第二所學校後，這個假設會讓「新校的第二位（含
 * 之後）教師」永遠無法登入：director 在教師管理幫他們建了 teachers/emailIndex 記錄，但這些
 * 教師自己從未登入過、沒有 userDirectory 條目，若還 fallback 到 inhu，就會拿他們的 email 去
 * inhu 的 emailIndex 查（查無所獲，因為他們根本不是 inhu 的教師），永遠卡在「查無教師配對」。
 *
 * 修復後的語意分層（三種情況，回傳值用 `schoolId===null` 統一表示「不知道」）：
 *   1. 讀到條目（`entry.schoolId` 存在）→ 回傳該值，`existed:true`。
 *   2. 讀取遭拒（`permission-denied`）→ **僅此情況**才 fallback 到 DEFAULT_SCHOOL_ID，理由是
 *      部署過渡期的已知情境（見下方原本保留的說明）——這不是「不知道」，是「規則還沒佈署好，
 *      暫時假設是目前唯一穩定運作的學校」，語意上與「真的查無條目」不同，故保留 fallback。
 *   3. 真的查無條目（不是被拒，Firestore 明確告知「這份文件不存在」）→ 回傳 `schoolId: null`，
 *      不再猜測。呼叫端（resolveIdentity()）看到 null 時直接回傳 null，不寫 joinAttempt（沒有
 *      學校可歸屬），交給 v2-app.js 的申請流程遮罩導向「加入既有學校（輸入代碼）」或「申請
 *      開通新學校」雙選項——這正是原 TODO 描述的目標行為。
 *
 * ⚠ 相容性紅線（務必在部署前確認）：此修復生效後，任何「從未登入過、且尚無 userDirectory
 * 條目」的使用者都會被導向雙選項畫面，**包含 inhu 自己未來新聘、第一次登入的教師**——這是
 * 刻意接受的行為變更（開放多租戶後，「schoolId 從哪裡來」不能再靠單校時代的隱含假設），但
 * 前提是 `scripts/backfill-user-directory.js` 必須已經對 inhu**現有**全體成員執行過，否則
 * 這些既有成員會被誤判成「查無條目」而被擋在雙選項畫面外——這不是新聘教師的情境，是回歸
 * 到「不知道自己是誰」的錯誤狀態。**本次修復把回填腳本從 Stage 3 的「建議」提升為 Stage 4
 * 部署的硬性前置條件**，見 docs/STAGE4-DEPLOY.md 部署順序一節。
 */
async function resolveSchoolIdForUid(uid) {
    let entry = null;
    let permissionDenied = false;
    let readFailed = false;
    try {
        entry = await dataSvc.getUserDirectoryEntry(uid);
    } catch (e) {
        if (e?.code === 'permission-denied') {
            permissionDenied = true;
            console.warn('[v2] 讀取 userDirectory 遭拒（部署過渡期已知情境，見函式註解），改用預設學校 fallback：', e?.message || e);
        } else {
            readFailed = true;
            console.error('[v2] 讀取 userDirectory 失敗（非查無條目，是讀取本身出錯）：', e?.message || e);
        }
    }
    if (entry?.schoolId) {
        return { schoolId: entry.schoolId, existed: true, readFailed: false };
    }
    if (readFailed) {
        return { schoolId: null, existed: false, readFailed: true };
    }
    if (permissionDenied) {
        // 僅部署過渡期的已知情境才 fallback——見函式頭「情況 2」說明。
        return { schoolId: DEFAULT_SCHOOL_ID, existed: false, readFailed: false };
    }
    // B1：真的查無條目，不再猜測，回傳 null 交給呼叫端導向「加入/申請」流程。
    return { schoolId: null, existed: false, readFailed: false };
}

/**
 * 讀 config/main 的白名單狀態。
 * v2.17（SB-L9）：config.directorEstablished === true 表示學校已有正式主任，白名單整個失效——
 * emails 回傳空陣列，後面所有白名單分支（bootstrap 建檔、補登自己 role）都不會觸發，
 * 與 firestore.rules 的 isInitialDirector 一致（rules 擋下、前端也不再嘗試，避免登入時多一次 permission-denied）。
 * @returns {Promise<{emails: string[], established: boolean, cfg: object|null}>}
 */
async function getInitialDirectorInfo() {
    let cfg;
    try {
        cfg = await dataSvc.getConfig();
    } catch (e) {
        // Stage 0 R2 收緊後（isMemberOrBootstrapDirector），尚非成員且不在白名單的
        // 使用者讀不到 config——這正好等同「不是白名單主任」（若在白名單，isInitialDirector
        // 內部 get() 就會讓這次 read 通過），直接視為空清單即可，不阻斷後續 emailIndex 配對。
        cfg = null;
    }
    // 欄位名稱維持 initialAdminEmails 以兼容既有 Firestore config 文件
    const established = cfg?.directorEstablished === true;
    const raw = established ? [] : (cfg?.initialAdminEmails || cfg?.initialDirectorEmails || []);
    return { emails: raw.map(e => (e || '').toLowerCase().trim()).filter(Boolean), established, cfg };
}

/**
 * 正式主任登入後補設 config.directorEstablished（SB-L9）：教師檔 role 為 director（含舊 admin）、且 mapping 已存在
 * （呼叫端保證，三條路徑都已 upsert mapping 或已讀到既有 mapping）＝學校已有正式主任，白名單從此失效。
 * 涵蓋所有產生正式主任的路徑：白名單 bootstrap 建檔、白名單補登自己 role、他人經 setRole／名冊匯入被設為主任後的首次登入、
 * 既有正式庫主任的下一次登入（補旗標腳本之外的自癒路徑）。失敗不阻擋登入（下次登入再補）。
 * config 讀不到（此時還不是成員）就再讀一次——mapping 已建立，這次讀得到。
 */
async function ensureDirectorEstablished(teacher, info) {
    if (!teacher || normalizeRole(teacher.role) !== ROLES.DIRECTOR) return;
    if (info?.established) return;
    try {
        const cfg = info?.cfg || await dataSvc.getConfig();
        if (!cfg || cfg.directorEstablished === true) return;
        await dataSvc.markDirectorEstablished();
    } catch (e) {
        console.warn('[v2] 補設 directorEstablished 旗標失敗（不阻擋登入，下次登入再補）：', e?.message || e);
    }
}

function buildMappingPatch(email, googleUser, providerId) {
    return {
        email,
        googleName: googleUser.displayName || null,
        googlePhotoUrl: googleUser.photoURL || null,
        lastProviderId: providerId,
    };
}

/**
 * 給定「呼叫前 getActiveSchoolId() 已指向的學校」，依 email 走完整配對流程並回傳教師檔
 * （查無配對回傳 null）。
 *
 * opus 驗收 R2：原本抽成獨立函式是因為 Stage 3 的「自救」機制需要對兩個不同的 schoolId
 * （userDirectory 記錄的值、以及自救時嘗試的 DEFAULT_SCHOOL_ID）各跑一次同一套邏輯——該
 * 機制已移除（見 resolveIdentity() 內對應說明），本函式目前只會被呼叫一次。維持獨立函式
 * 純粹是保留清楚的職責邊界（「已知 schoolId，做教師配對」與「resolveIdentity 的其餘流程
 * 控制」分開），不是因為還需要重跑兩次。呼叫前呼叫端必須已經呼叫過 setActiveSchoolId()，
 * 本函式內部所有 dataSvc 呼叫都依賴這個值。
 */
async function attemptResolveTeacherForActiveSchool(email, googleUser, mappingPatch) {
    const dirInfo           = await getInitialDirectorInfo();
    const isInitialDirector = dirInfo.emails.includes(email);

    // Stage 0：先查 emailIndex（get 自己那一份，不需成員資格），拿到既有 teacherId 才知道
    // 「已有教師檔、只是還沒 mapping」與「全新教師/全新學校」的區別。
    // 驗收修復 S5：查詢失敗（規則拒絕、暫時性網路錯誤等）一律視同查無配對，讓流程繼續走
    // 下面既有成員的後備路徑或正常的拒絕流程，不讓例外把登入炸成未捕捉的系統錯誤。
    let indexEntry = null;
    try {
        indexEntry = await dataSvc.getEmailIndexEntry(email);
    } catch (e) {
        console.warn('[v2] 讀取 emailIndex 失敗，視同查無配對：', e?.message || e);
    }
    let teacherId = indexEntry?.teacherId || null;

    // 驗收修復 S6：索引查無條目時的後備——若使用者其實已經是成員（userMappings 已存在，
    // 例如 Stage 0 上線前就登入過、或回填腳本漏掉的舊資料），直接用既有 mapping 的
    // linkedTeacherId，不因索引缺漏把既有成員擋在登入門外。自己讀自己的 userMappings
    // 不需要成員資格（rules 的 userMappings read 對本人一律開放，見 firestore.rules）。
    // 驗收修復 S6-R：這條後備路徑取到 teacherId 時，userMappings 文件本身「已經存在」
    // （不然 getUserMapping 不會回傳非 null 的 linkedTeacherId），isMember(schoolId) 此刻
    // 已成立——不需要、也不應該再呼叫一次 upsertUserMapping 才能讀教師檔，用
    // `mappingAlreadyExists` 記住這個狀態，下面直接跳過 upsert、只讀教師檔本體。
    let mappingAlreadyExists = false;
    if (!teacherId) {
        try {
            const existingMapping = await dataSvc.getUserMapping(googleUser.uid);
            if (existingMapping?.linkedTeacherId) {
                teacherId = existingMapping.linkedTeacherId;
                mappingAlreadyExists = true;
            }
        } catch (e) {
            console.warn('[v2] 讀取既有 userMapping 後備失敗：', e?.message || e);
        }
    }

    let teacher = null;

    if (teacherId) {
        try {
            if (mappingAlreadyExists) {
                // S6-R：mapping 已存在、isMember 已成立，直接讀教師檔即可。代價是這次
                // 登入不會刷新 mapping 上的 lastLoginAt/googleName/googlePhotoUrl/
                // lastProviderId——這條路徑只在 emailIndex 缺條目時觸發（正常穩定態下
                // 不會發生，因為 createTeacher/updateTeacher 已同步維護 emailIndex），
                // 若要修回「每次登入都更新」，重新跑一次回填腳本補上索引即可，之後
                // 該教師的登入會改走上面的 emailIndex 正常路徑。
                teacher = await dataSvc.getTeacher(teacherId);
            } else {
                // 先建立/更新 mapping：規則內部 get() 驗證 email 相符，不受 teachers 的 read
                // 規則限制。mapping 寫入成功後 isMember(schoolId) 才成立，才能真正讀到教師檔。
                await dataSvc.upsertUserMapping(googleUser.uid, { ...mappingPatch, linkedTeacherId: teacherId });
                teacher = await dataSvc.getTeacher(teacherId);
            }
        } catch (e) {
            // emailIndex 條目與 teachers 集合不同步（理論上不會發生，防禦式處理）：
            // mapping 規則的 exists(teachers/{id}) 驗證會直接擋下寫入，視同找不到教師。
            console.warn('[v2] emailIndex 指向的教師檔不存在或 mapping 建立失敗：', e?.message || e);
            teacher = null;
        }
        if (teacher && isInitialDirector && normalizeRole(teacher.role) !== ROLES.DIRECTOR) {
            teacher = await dataSvc.updateTeacher(teacherId, { role: ROLES.DIRECTOR });
        }
    } else if (isInitialDirector) {
        // 全新學校、白名單主任第一次登入：尚無教師檔也尚無 emailIndex 條目，自建 director
        // 教師檔（createTeacher 內部會同步寫入 emailIndex，見 schoolDataService.js）。
        // isDirector(schoolId) 在此靠 isInitialDirector 白名單分支成立，不需要先有 mapping。
        teacher = await dataSvc.createTeacher({
            name:  googleUser.displayName || email.split('@')[0] || '教務主任',
            email,
            role:  ROLES.DIRECTOR,
        });
        await dataSvc.upsertUserMapping(googleUser.uid, { ...mappingPatch, linkedTeacherId: teacher.teacherId });
    }

    await ensureDirectorEstablished(teacher, dirInfo);
    return teacher;
}

/**
 * @returns {Promise<Identity|null>} 綁定成功的身份；null 表示未綁定，呼叫端應登出
 */
export async function resolveIdentity(googleUser) {
    if (!googleUser || !googleUser.email) return null;
    const email = googleUser.email.toLowerCase().trim();
    // Phase 1.6.c：providerId 來自 Firebase user.providerData[0].providerId
    //   'google.com' → Google 登入；'password' → Email/密碼登入
    const providerId = googleUser.providerId || null;
    const mappingPatch = buildMappingPatch(email, googleUser, providerId);

    // Stage 3：必須排在本函式其餘所有 dataSvc 呼叫之前——attemptResolveTeacherForActiveSchool()
    // 以下每一步都透過 SCHEMA_PATHS 依賴 getActiveSchoolId()，這裡先設定好，後面才會
    // 讀到正確學校的 config/emailIndex/teachers。
    let { schoolId, existed: userDirectoryExisted, readFailed } = await resolveSchoolIdForUid(googleUser.uid);
    if (readFailed) {
        // Stage 3 opus 驗收 中2：讓這個錯誤沿用 v2-app.js 既有的「resolveIdentity 本身失敗」
        // 外層 catch（_v2GateError=true + 「請點下方按鈕重試」，不 signOut、保留 Firebase
        // session），比在這裡自行處理更一致——那個 catch 本來就是為「身份解析這一步驟失敗」
        // 設計的唯一負責邊界（見 v2-app.js safeBootstrapStep() 檔頭註解：resolveIdentity 那
        // 一段刻意不套 wrapper，就是要維持「解析失敗就鎖住＋可重試」）。不寫 joinAttempt——
        // 這不是「身份被拒」，是「暫時無法確認」，語意不同，不該污染稽核用的拒絕紀錄。
        // opus 重驗 4：訊息不重複加「請重試/請重新整理」——v2-app.js 的遮罩渲染（renderAuthGate）
        // 已經統一在這段訊息後面接上「，請點下方按鈕重試，或重新整理頁面。」，這裡只需要交代
        // 「發生了什麼事」，避免兩段呼籲重試的文字疊在一起讀起來很怪。
        throw new Error('無法確認使用者所屬學校（讀取 userDirectory 失敗）');
    }
    if (!schoolId) {
        // opus 驗收 B1：resolveSchoolIdForUid() 回傳 null 代表「真的查無條目，不是讀取失敗、
        // 也不是部署過渡期」——我們完全不知道這位使用者屬於哪所學校，連要對哪個 schoolId 呼叫
        // setActiveSchoolId() 都不知道，後面所有 dataSvc 呼叫（依賴 getActiveSchoolId()）都
        // 無從進行，也沒有任何學校可以寫 joinAttempt。直接回傳 null，呼叫端（v2-app.js
        // enterApplyFlow()）會導向「加入既有學校／申請開通新學校」雙選項畫面——「加入既有
        // 學校」成功後（使用者輸入代碼、自寫 userDirectory）會重新整理頁面重跑一次
        // resolveIdentity()，屆時 resolveSchoolIdForUid() 就能讀到剛寫入的條目，不再進到這裡。
        return null;
    }
    setActiveSchoolId(schoolId);

    let teacher = await attemptResolveTeacherForActiveSchool(email, googleUser, mappingPatch);

    // opus 驗收 R2：移除 Stage 3 原本的「自救」機制（曾經：schoolId 來自既有 userDirectory
    // 條目但查無教師配對時，嘗試改用 DEFAULT_SCHOOL_ID 重試一次）。Stage 3 設計這個機制時，
    // 全站只有一所學校，「userDirectory 記錯校」在單校世界裡幾乎只可能是「其實沒記錯，只是
    // 教師檔剛好被刪」，重試 DEFAULT_SCHOOL_ID 頂多是無害的白工。開放多租戶後，這個假設不再
    // 成立：若某教師的 userDirectory 真的指向「錯的學校」（例如人工誤植、或未來允許使用者
    // 自行更正時的中間態），自救機制會讓他被靜默導去 inhu 重試——如果他剛好在 inhu 也查無
    // 教師配對（多租戶下的常態，畢竟他多半根本不是 inhu 的教師），才會失敗回到雙選項畫面；
    // 但如果 inhu 剛好也能配對到什麼（理論上不該發生，但沒有機制保證不會），會把他錯誤地
    // 登入成 inhu 的身份，這是比「原本卡住」更危險的錯置風險。
    // 移除後的復原路徑：`resolveIdentity()` 直接把 `!teacher` 交給下面的 joinAttempt +
    // 回傳 null，`v2-app.js` 的雙選項畫面本身就是更好的復原手段——使用者可以在「加入既有
    // 學校」欄位自行輸入正確的代碼重新綁定 `userDirectory`（不需要系統替他猜），這條路徑
    // 遠比「系統猜一次 DEFAULT_SCHOOL_ID」更明確、更不會猜錯。
    if (!teacher) {
        await logger.logJoinAttempt(googleUser.uid, { email, reason: 'no_teacher_match' });
        return null;
    }

    // 登入成功、且 userDirectory 尚未有這位使用者的條目時，寫入一筆，讓下次登入直接命中、
    // 不必再靠 resolveSchoolIdForUid() 的 fallback。只在「查無既有條目」時才寫——已存在的
    // 條目不重寫，避免每次登入都多一次寫入；失敗不阻擋登入（單純的收斂優化，不是這次登入
    // 成立與否的必要條件）。
    if (!userDirectoryExisted) {
        try {
            await dataSvc.upsertUserDirectoryEntry(googleUser.uid, getActiveSchoolId());
        } catch (e) {
            console.warn('[v2] 寫入 userDirectory 失敗（不阻擋登入）：', e?.message || e);
        }
    }

    // 記錄登入 provider 到 teachers doc（給教師管理 UI 判斷「寄密碼信」按鈕是否顯示）
    if (providerId && teacher.authProvider !== providerId) {
        try {
            teacher = await dataSvc.updateTeacher(teacher.teacherId, { authProvider: providerId });
        } catch (e) {
            console.warn('[v2] 寫入 teachers.authProvider 失敗（不阻擋登入）：', e?.message || e);
        }
    }

    const identity = {
        uid:       googleUser.uid,
        email,
        teacherId: teacher.teacherId,
        name:      teacher.name,
        role:      normalizeRole(teacher.role) || ROLES.TEACHER,
        authProvider: providerId,
    };
    roleSvc.setCurrentIdentity(identity);
    return identity;
}

/**
 * 全系統最高管理員（platformAdmins/{uid}）進入指定學校：以主任身分（role=director）操作，沒有教師檔，teacherId 用 uid。
 * 呼叫端（v2-app.js）已確認 uid 在 platformAdmins；rules 對 platformAdmin 開放該校全部讀寫（v2.17）。
 * 不寫 userMappings／userDirectory（不是該校成員，也不能改變自己平常所屬學校的歸屬）。
 * @throws 學校不存在或讀不到 config 時丟錯，呼叫端留在選校畫面並顯示原因
 */
export async function resolvePlatformAdminIdentity(googleUser, schoolId) {
    if (!googleUser?.uid || !googleUser.email) throw new Error('尚未登入');
    if (typeof schoolId !== 'string' || !/^[a-z0-9_-]{1,50}$/.test(schoolId)) throw new Error('學校代碼格式不正確');
    setActiveSchoolId(schoolId);
    let cfg;
    try {
        cfg = await dataSvc.getConfig();
    } catch (e) {
        resetActiveSchoolId();
        throw e;
    }
    if (!cfg) {
        resetActiveSchoolId();
        throw new Error(`找不到學校「${schoolId}」`);
    }
    const identity = {
        uid:       googleUser.uid,
        email:     googleUser.email.toLowerCase().trim(),
        teacherId: googleUser.uid,
        name:      PLATFORM_ADMIN_NAME,
        role:      ROLES.DIRECTOR,
        authProvider: googleUser.providerId || null,
        isPlatformAdmin: true,
        schoolName: cfg.schoolName || schoolId,
    };
    roleSvc.setCurrentIdentity(identity);
    return identity;
}

export const PLATFORM_ADMIN_NAME = '平台管理員';

export function clear() {
    roleSvc.clearCurrentIdentity();
    // Stage 3：登出時一併清空 activeSchoolId，下次登入重新走 resolveSchoolIdForUid()——
    // 不留著上一位使用者所屬學校的殘值（實際的登出路徑目前走 v2-app.js 的
    // onAuthStateChange(user=null) 分支直接呼叫 schemaConstants.resetActiveSchoolId()，
    // 這裡同步補上是為了讓本函式本身維持行為完整、不依賴呼叫端記得多做一步）。
    resetActiveSchoolId();
    dataSvc.invalidateTeachersCache?.();
}
