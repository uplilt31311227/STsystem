/**
 * V2 新增教師防重單元測試
 * 執行：node test/test-teacher-dedup.mjs
 *
 * 背景：teacherAccountManager.createTeacher() 原本是「裸建立」——沒有任何唯一性檢查，
 * 同一個姓名連按兩次新增就會產生兩筆教師檔。而 V1 側（dataManager.teachers）以姓名為鍵、
 * 分不出是哪一筆，導致領域／導師班級的編輯與刪除都對不上目標（production 的「<主任姓名>」
 * 就有兩筆同名檔，一筆零引用的孤兒）。本檔驗證補上的防重邏輯。
 *
 * 與 test-roster-import.mjs 相同做法：匯入真正的模組，透過 __testHooks 換上記憶體
 * mock，全程不對 production Firestore 做任何讀寫。
 */

import * as teacherMgr from '../src/js/modules/v2/teacherAccountManager.js';
import { LOG_ACTIONS } from '../src/js/modules/v2/schemaConstants.js';

let pass = 0, fail = 0;
function eq(actual, expected, label) {
    if (actual === expected) { pass++; }
    else { fail++; console.error(`✗ ${label}：預期 ${JSON.stringify(expected)}，實得 ${JSON.stringify(actual)}`); }
}
function ok(cond, label) {
    if (cond) { pass++; }
    else { fail++; console.error(`✗ ${label}`); }
}
/** 斷言 fn() 會拋錯，且錯誤訊息包含 needle */
async function throwsWith(fn, needle, label) {
    try {
        await fn();
        fail++; console.error(`✗ ${label}：預期拋錯但成功回傳`);
        return null;
    } catch (e) {
        if (String(e.message).includes(needle)) { pass++; return e; }
        fail++; console.error(`✗ ${label}：錯誤訊息應含「${needle}」，實得「${e.message}」`);
        return e;
    }
}

function makeMockDataSvc(initialTeachers = []) {
    let seq = 1;
    const store = new Map(initialTeachers.map(t => [t.teacherId, { ...t }]));
    const calls = { createTeacher: 0, deleteTeacher: 0, updateTeacher: 0 };
    const state = { offline: false };
    const needServer = () => {
        if (state.denied) throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
        if (state.offline) throw Object.assign(new Error('Failed to get documents from server.'), { code: 'unavailable' });
    };
    return {
        _state: state,
        async listTeachersFromServer() {
            needServer();
            return Array.from(store.values()).map(t => ({ ...t }));
        },
        async findTeacherByEmailFromServer(email) {
            needServer();
            const n = email.toLowerCase().trim();
            return Array.from(store.values()).find(t => (t.email || '') === n) || null;
        },
        async updateTeacher(id, patch) {
            calls.updateTeacher++;
            const t = { ...store.get(id), ...patch };
            store.set(id, t);
            return { ...t };
        },
        _store: store,
        _calls: calls,
        async listTeachers() {
            // 離線時 getDocs 會靜默回殘缺（空）的本機快取
            if (state.offline) return [];
            return Array.from(store.values()).map(t => ({ ...t }));
        },
        async getTeacher(id) {
            const t = store.get(id);
            return t ? { ...t } : null;
        },
        async createTeacher({ name, email = null, domains = [], homeroomClass = '', role = 'teacher' }) {
            calls.createTeacher++;
            const teacherId = `tch_mock_${seq++}`;
            const rec = {
                teacherId, name,
                email: email ? email.toLowerCase().trim() : null,
                domains: Array.isArray(domains) ? domains : [],
                homeroomClass: homeroomClass || '',
                role,
            };
            store.set(teacherId, rec);
            return { ...rec };
        },
        async deleteTeacher(id) {
            calls.deleteTeacher++;
            store.delete(id);
        },
    };
}

function makeMockLogger() {
    const entries = [];
    return { entries, async log(action, targetType, targetId, details) { entries.push({ action, targetType, targetId, details }); } };
}

function useMocks(initialTeachers = []) {
    const svc = makeMockDataSvc(initialTeachers);
    const log = makeMockLogger();
    teacherMgr.__testHooks.dataSvc = svc;
    teacherMgr.__testHooks.logger  = log;
    return { svc, log };
}

/* ============================================================ */
console.log('=== createTeacher 防重 ===');

// 1. 全新姓名 → 正常建立
{
    const { svc, log } = useMocks();
    const t = await teacherMgr.createTeacher({ name: '方小生', email: 'wang@example.com' });
    ok(!!t.teacherId, '全新姓名可建立，回傳含 teacherId');
    eq(t.name, '方小生', '姓名正確');
    eq(t.email, 'wang@example.com', 'email 已正規化為小寫');
    eq(svc._calls.createTeacher, 1, '底層 createTeacher 呼叫 1 次');
    eq(log.entries.length, 1, '寫入 1 筆操作日誌');
    eq(log.entries[0].action, LOG_ACTIONS.TEACHER_CREATE, '日誌動作為 TEACHER_CREATE');
}

// 2. 同名 → 拒絕，且不得寫入任何資料
{
    const { svc, log } = useMocks([
        { teacherId: 'tch_a', name: '方小生', email: 'wang@example.com', role: 'teacher' },
    ]);
    await throwsWith(() => teacherMgr.createTeacher({ name: '方小生' }), '已存在於名單中', '同名應被拒絕');
    eq(svc._calls.createTeacher, 0, '同名被拒時不呼叫底層 createTeacher');
    eq(svc._store.size, 1, '同名被拒時名單筆數不變');
    eq(log.entries.length, 0, '同名被拒時不寫操作日誌');
}

// 3. 同名但前後有空白 → 仍視為同名（trim 後比對）
{
    const { svc } = useMocks([
        { teacherId: 'tch_a', name: '方小生', email: null, role: 'teacher' },
    ]);
    await throwsWith(() => teacherMgr.createTeacher({ name: '  方小生  ' }), '已存在於名單中',
        '姓名前後空白 trim 後仍判為同名');
    eq(svc._store.size, 1, '名單筆數不變');
}

// 4. 姓名空白 → 拒絕
{
    const { svc } = useMocks();
    await throwsWith(() => teacherMgr.createTeacher({ name: '   ' }), '姓名不可為空', '純空白姓名應被拒絕');
    await throwsWith(() => teacherMgr.createTeacher({}), '姓名不可為空', '缺少姓名欄位應被拒絕');
    eq(svc._calls.createTeacher, 0, '姓名不合法時不建立');
}

// 5. email 已被他人使用 → 拒絕（大小寫不敏感）
{
    const { svc } = useMocks([
        { teacherId: 'tch_a', name: '方小生', email: 'wang@example.com', role: 'teacher' },
    ]);
    const err = await throwsWith(
        () => teacherMgr.createTeacher({ name: '李小華', email: 'WANG@example.com' }),
        '已被教師', 'email 重複（不同大小寫）應被拒絕');
    ok(String(err?.message).includes('方小生'), '錯誤訊息指出佔用者姓名，主任才知道要找誰');
    eq(svc._calls.createTeacher, 0, 'email 重複時不建立');
}

// 6. 不同姓名 + 未填 email → 可建立多筆（26 位待指派 email 的實際情境）
{
    const { svc } = useMocks([
        { teacherId: 'tch_a', name: '方小生', email: null, role: 'teacher' },
    ]);
    const t1 = await teacherMgr.createTeacher({ name: '李小華' });
    const t2 = await teacherMgr.createTeacher({ name: '陳某', email: '' });
    eq(t1.email, null, '未填 email 存為 null');
    eq(t2.email, null, 'email 空字串存為 null');
    eq(svc._store.size, 3, '多位未指派 email 的教師可並存（不因 email 皆為 null 而誤判重複）');
}

// 7. 回滾情境：建立後刪除，名單應回到原狀（新增教師失敗時 UI 走這條路）
{
    const { svc } = useMocks();
    const t = await teacherMgr.createTeacher({ name: '待回滾教師' });
    eq(svc._store.size, 1, '建立後名單有 1 筆');
    await teacherMgr.deleteTeacher(t.teacherId);
    eq(svc._store.size, 0, '刪除後名單回到 0 筆（回滾不留孤兒）');
    // 回滾後同一個姓名必須能再次建立，否則使用者會被永久卡住
    const again = await teacherMgr.createTeacher({ name: '待回滾教師' });
    ok(!!again.teacherId, '回滾後同名可重新建立');
}

/* ============================================================ */
console.log('=== 名冊去重讀伺服器 ===');

const OFFLINE_MSG = '無法連線到伺服器確認教師名冊';

// (i) 伺服器讀取失敗 → 四個入口都不寫入且丟錯
{
    const { svc, log } = useMocks([{ teacherId: 'tch_a', name: '方小生', email: 'a@example.com', role: 'teacher' }]);
    svc._state.offline = true;
    await throwsWith(() => teacherMgr.createTeacher({ name: '新人甲' }), OFFLINE_MSG, '離線 createTeacher 丟錯');
    await throwsWith(() => teacherMgr.importFromLegacyTeachers([{ name: '新人乙' }]), OFFLINE_MSG, '離線 importFromLegacyTeachers 丟錯');
    await throwsWith(() => teacherMgr.importRosterCsv([{ 姓名: '新人丙' }]), OFFLINE_MSG, '離線 importRosterCsv 丟錯');
    await throwsWith(() => teacherMgr.importRosterCsv([{ 姓名: '新人丙' }], { dryRun: true }), OFFLINE_MSG, '離線 importRosterCsv dryRun 丟錯');
    await throwsWith(() => teacherMgr.assignEmail('tch_a', 'b@example.com'), OFFLINE_MSG, '離線 assignEmail 丟錯');
    eq(svc._calls.createTeacher, 0, '離線時不建立');
    eq(svc._calls.updateTeacher, 0, '離線時不更新');
    eq(svc._store.size, 1, '離線時名單不變');
    eq(log.entries.length, 0, '離線時不寫日誌');
}

// (i-b) 非連線類錯誤（權限不足等）原樣拋出，不被誤報為網路問題
{
    const { svc } = useMocks([{ teacherId: 'tch_a', name: '方小生', email: 'a@example.com', role: 'teacher' }]);
    svc._state.denied = true;
    for (const [label, fn] of [
        ['createTeacher', () => teacherMgr.createTeacher({ name: '新人甲' })],
        ['assignEmail', () => teacherMgr.assignEmail('tch_a', 'b@example.com')],
    ]) {
        let err = null;
        try { await fn(); } catch (e) { err = e; }
        eq(err?.code, 'permission-denied', `權限不足時 ${label} 保留原錯誤碼`);
        ok(!String(err?.message).includes(OFFLINE_MSG), `權限不足時 ${label} 不顯示網路提示`);
    }
    eq(svc._calls.createTeacher, 0, '權限不足時不建立');
}

// (ii) 同批同名只建一筆（含全半形空白差異）
{
    const { svc } = useMocks([{ teacherId: 'tch_a', name: '方小生', role: 'teacher' }]);
    const created = await teacherMgr.importFromLegacyTeachers([
        { name: '李小華' }, { name: '李小華' }, { name: '李　小華' }, { name: '方小生 ' }, { name: '陳某' },
    ]);
    eq(created.length, 2, '同批同名與既有同名皆略過，僅建 2 筆');
    eq(svc._calls.createTeacher, 2, '底層 createTeacher 呼叫 2 次');
}

// (iii) 正常路徑
{
    const { svc } = useMocks([{ teacherId: 'tch_a', name: '方小生', email: 'a@example.com', role: 'teacher' }]);
    const r = await teacherMgr.importRosterCsv([{ 姓名: '新人丁', Email: 'd@example.com' }, { 姓名: '方小生' }]);
    eq(r.created.length, 1, 'CSV 新增 1 筆');
    eq(r.skipped.length, 1, 'CSV 既有同資料略過');
    await throwsWith(() => teacherMgr.assignEmail('tch_a', 'D@example.com'), '已被教師', 'assignEmail email 衝突仍拒絕');
    const after = await teacherMgr.assignEmail('tch_a', 'new@example.com');
    eq(after.email, 'new@example.com', 'assignEmail 正常更新');
}

/* ============================================================ */
console.log(`\n結果：通過 ${pass}，失敗 ${fail}`);
if (fail > 0) process.exit(1);
