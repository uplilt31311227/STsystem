/**
 * 九年級畢業設定「啟動時離線讀不到 → 連線恢復後自動補套用一次」回歸測試（純 node、離線）
 * 執行：node test/test-grade9-offline-recovery.mjs
 *
 * A. schoolDataService.subscribeGrade9ConfigOnce：只接受伺服器確認的快照、收到即退訂、錯誤退訂、提早取消。
 * B. v2-app.js 的 applyGrade9FromCloud／startGrade9Recovery：從原始碼抽出真實程式，以假物件執行。
 *    涵蓋：正常讀取不建立監聽、unavailable 才補套用、權限錯誤不補套用、使用者動過欄位不覆寫、
 *    身分改變作廢、重入時取消前一輪。
 */
import { register } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

register('./helpers/gstatic-stub-loader.mjs', import.meta.url);
globalThis.window = globalThis;
globalThis.location = { hostname: 'example.test', search: '' };
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.document = { getElementById: () => null };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.__fake = { docs: new Map(), writes: [] };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
function check(name, cond, detail = '') {
    if (cond) pass++; else fail++;
    process.stdout.write(`${cond ? '✓' : '✗'} ${name}${cond ? '' : `  ${detail}`}\n`);
}
const eq = (a, b, name) => check(name, JSON.stringify(a) === JSON.stringify(b), `預期 ${JSON.stringify(b)}，實得 ${JSON.stringify(a)}`);
const tick = () => new Promise(r => setTimeout(r, 0));

/* ===== A. subscribeGrade9ConfigOnce ===== */
console.log('=== A. subscribeGrade9ConfigOnce ===');
const svc = await import('../src/js/modules/v2/schoolDataService.js');
const { getV2Firestore } = await import('../src/js/modules/v2/firebaseV2.js');
const { setActiveSchoolId } = await import('../src/js/modules/v2/schemaConstants.js');
setActiveSchoolId('t');
const fsh = await getV2Firestore();

function installFakeSnapshot() {
    const subs = [];
    fsh.onSnapshot = (ref, opts, next, err) => {
        const s = { ref, opts, next, err, unsubscribed: false };
        subs.push(s);
        return () => { s.unsubscribed = true; };
    };
    return subs;
}
const snap = (data, fromCache) => ({ metadata: { fromCache }, exists: () => data !== null, data: () => data });

{
    const subs = installFakeSnapshot();
    const got = [];
    svc.subscribeGrade9ConfigOnce(d => got.push(d), () => got.push('err'));
    await tick();
    eq(subs.length, 1, '建立一個監聽');
    eq(subs[0].opts, { includeMetadataChanges: true }, '監聽含 metadata 變更');
    check('監聽路徑為 config/grade9', /config\/grade9$/.test(subs[0].ref?.path || ''), subs[0].ref?.path);
    subs[0].next(snap({ enabled: true }, true));
    eq(got, [], '本機快取快照不採用');
    subs[0].next(snap({ semesterId: '115-1', enabled: true }, false));
    eq(got, [{ semesterId: '115-1', enabled: true }], '伺服器確認快照 → 回傳設定');
    check('收到後即退訂', subs[0].unsubscribed);
    subs[0].next(snap({ enabled: false }, false));
    eq(got.length, 1, '退訂後的快照不再處理');
}
{
    const subs = installFakeSnapshot();
    const got = [];
    svc.subscribeGrade9ConfigOnce(d => got.push(d));
    await tick();
    subs[0].next(snap(null, false));
    eq(got, [null], '文件不存在 → null');
}
{
    const subs = installFakeSnapshot();
    const got = [];
    svc.subscribeGrade9ConfigOnce(d => got.push(d), e => got.push(e.code));
    await tick();
    subs[0].err(Object.assign(new Error('denied'), { code: 'permission-denied' }));
    eq(got, ['permission-denied'], '訂閱錯誤 → onError');
    check('錯誤時退訂', subs[0].unsubscribed);
}
{
    const subs = installFakeSnapshot();
    const stop = svc.subscribeGrade9ConfigOnce(() => {});
    stop();
    await tick();
    eq(subs.length, 0, 'Firestore 就緒前取消 → 不建立監聽');
    const stop2 = svc.subscribeGrade9ConfigOnce(() => {});
    await tick();
    stop2(); stop2();
    check('就緒後取消 → 退訂（可重複呼叫）', subs[0].unsubscribed);
}

/* ===== B. v2-app.js 補套用流程 ===== */
console.log('=== B. applyGrade9FromCloud 補套用 ===');
const v2src = fs.readFileSync(path.join(ROOT, 'src/js/v2-app.js'), 'utf8').replace(/\r\n/g, '\n');
const a = v2src.indexOf('// 離線補套用：');
const b = v2src.indexOf('/* ===== 頁籤切換偵測');
if (a < 0 || b < 0) throw new Error('找不到九年級補套用原始碼區段');
const BLOCK = v2src.slice(a, b);

function makeEnv({ getGrade9Config }) {
    const els = {
        'grade9-disabled-toggle': { id: 'grade9-disabled-toggle', checked: false },
        'grade9-effective-date': { id: 'grade9-effective-date', value: '' },
    };
    const listeners = [];
    const document = {
        getElementById: id => els[id] || null,
        addEventListener: (type, fn) => listeners.push({ type, fn }),
    };
    const touch = (id, type = 'change') => listeners.filter(l => l.type === type).forEach(l => l.fn({ target: els[id] }));
    const subs = [];
    const dataSvc = {
        getGrade9Config,
        subscribeGrade9ConfigOnce: (onData, onError) => {
            const s = { onData, onError, stopped: false };
            subs.push(s);
            return () => { s.stopped = true; };
        },
    };
    const calls = { disabled: [], toasts: [], refresh: 0, label: 0 };
    const win = {
        app: {
            dataManager: { setGrade9Disabled: v => calls.disabled.push(v) },
            showToast: (m, t) => calls.toasts.push(m),
            refreshGrade9DependentUI: () => { calls.refresh++; },
            updateGrade9StatusLabel: () => { calls.label++; },
        },
    };
    const semesterState = { getCurrentSemesterId: () => '115-1' };
    const isGrade9GraduationActive = (cfg, sid) => !!cfg && cfg.semesterId === sid && cfg.enabled === true;
    const todayLocal = () => '2026-12-19';
    const factory = new Function('dataSvc', 'semesterState', 'isGrade9GraduationActive', 'todayLocal', 'document', 'window', 'console',
        `let _v2IdentityGen = 0;\n${BLOCK}\nreturn { applyGrade9FromCloud, cancelGrade9Recovery, bumpGen: () => { _v2IdentityGen++; } };`);
    const quiet = { warn: () => {}, log: () => {}, error: () => {} };
    const api = factory(dataSvc, semesterState, isGrade9GraduationActive, todayLocal, document, win, quiet);
    return { api, els, subs, calls, touch };
}
const offlineErr = () => Object.assign(new Error('Failed to get document because the client is offline.'), { code: 'unavailable' });
const CFG_ON = { semesterId: '115-1', enabled: true, effectiveDate: '2027-06-10' };
async function rejects(p) { try { await p; return null; } catch (e) { return e; } }

{
    const env = makeEnv({ getGrade9Config: async () => CFG_ON });
    await env.api.applyGrade9FromCloud();
    eq(env.calls.disabled, [true], '正常讀取 → 套用');
    eq(env.els['grade9-effective-date'].value, '2027-06-10', '正常讀取 → 帶入生效日');
    eq(env.subs.length, 0, '正常讀取 → 不建立補套用監聽');
}
{
    const env = makeEnv({ getGrade9Config: async () => { throw offlineErr(); } });
    const err = await rejects(env.api.applyGrade9FromCloud());
    eq(err?.code, 'unavailable', '離線 → 仍向上丟錯（啟動步驟照常提示）');
    eq(env.calls.disabled, [], '離線當下不套用');
    eq(env.subs.length, 1, '離線 → 建立補套用監聽');
    env.subs[0].onData(CFG_ON);
    eq(env.calls.disabled, [true], '連線恢復 → 套用設定');
    check('連線恢復 → 開關與生效日帶入', env.els['grade9-disabled-toggle'].checked === true && env.els['grade9-effective-date'].value === '2027-06-10');
    check('連線恢復 → 重繪相依畫面（含 PL-18 保護）', env.calls.refresh === 1 && env.calls.label === 1);
    check('連線恢復 → 提示已套用', env.calls.toasts.some(m => /已套用九年級畢業設定/.test(m)), JSON.stringify(env.calls.toasts));
}
{
    const env = makeEnv({ getGrade9Config: async () => { throw Object.assign(new Error('denied'), { code: 'permission-denied' }); } });
    const err = await rejects(env.api.applyGrade9FromCloud());
    eq(err?.code, 'permission-denied', '權限錯誤 → 丟錯');
    eq(env.subs.length, 0, '權限錯誤 → 不建立補套用監聽');
}
{
    const env = makeEnv({ getGrade9Config: async () => { throw offlineErr(); } });
    await rejects(env.api.applyGrade9FromCloud());
    env.els['grade9-effective-date'].value = '2027-06-01';
    env.touch('grade9-effective-date', 'input');
    env.subs[0].onData(CFG_ON);
    eq(env.calls.disabled, [true], '使用者動過欄位 → 實際狀態套用');
    check('使用者動過欄位 → 欄位與套用狀態一致（以雲端為準）',
        env.els['grade9-disabled-toggle'].checked === true && env.els['grade9-effective-date'].value === '2027-06-10');
    check('使用者動過欄位 → 提示未儲存的修改已還原', env.calls.toasts.some(m => /尚未儲存的修改已還原/.test(m)), JSON.stringify(env.calls.toasts));
}
{
    const env = makeEnv({ getGrade9Config: async () => { throw offlineErr(); } });
    await rejects(env.api.applyGrade9FromCloud());
    env.api.bumpGen();
    env.subs[0].onData(CFG_ON);
    eq(env.calls.disabled, [], '身分改變後晚到的結果 → 作廢');
}
{
    // 讀取等待期間換人／登出：失敗後不得建立補套用監聽
    let rejectRead;
    const env = makeEnv({ getGrade9Config: () => new Promise((_, rej) => { rejectRead = rej; }) });
    const p = rejects(env.api.applyGrade9FromCloud());
    env.api.bumpGen();
    rejectRead(offlineErr());
    await p;
    eq(env.subs.length, 0, '讀取期間身分改變 → 離線失敗後不建立補套用監聽');
}
{
    // 讀取等待期間換人／登出：讀取成功也不得套用到下一位使用者
    let resolveRead;
    const env = makeEnv({ getGrade9Config: () => new Promise(res => { resolveRead = res; }) });
    const p = env.api.applyGrade9FromCloud();
    env.api.bumpGen();
    resolveRead(CFG_ON);
    await p;
    eq(env.calls.disabled, [], '讀取期間身分改變 → 成功結果不套用');
}
{
    const env = makeEnv({ getGrade9Config: async () => { throw offlineErr(); } });
    await rejects(env.api.applyGrade9FromCloud());
    env.api.cancelGrade9Recovery();
    check('cancelGrade9Recovery → 退訂', env.subs[0].stopped);
}
{
    let n = 0;
    const env = makeEnv({ getGrade9Config: async () => { n++; if (n === 1) throw offlineErr(); return CFG_ON; } });
    await rejects(env.api.applyGrade9FromCloud());
    await env.api.applyGrade9FromCloud();
    check('重入（重新讀取成功）→ 取消前一輪監聽', env.subs[0].stopped && env.subs.length === 1);
    eq(env.calls.disabled, [true], '重入成功 → 套用一次');
}

console.log(`\n結果：通過 ${pass}，失敗 ${fail}`);
if (fail > 0) process.exit(1);
