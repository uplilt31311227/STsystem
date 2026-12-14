/**
 * 讀取快取離線單元測試（純 node，不連網；Firebase SDK 以假的取代）
 * 執行：node test/test-read-caches.mjs
 *
 * [明細去重] 紀錄 private/detail 補讀的「進行中請求去重」（v2-app.js 的 hydrateRecordsWithDetail）
 *     - 併發同一批只讀一次、部分重疊只補讀差集、失敗不快取且可重試、清空或身份切換後不回寫、
 *       進行中表只移除自己的請求、缺明細以空物件快取並保留父文件欄位、同批重複 id 只查一次
 * [名冊快取] 教師名冊 listTeachers 的顯示層快取
 *     - 預設每次直讀、allowCached 才命中、恰好 60 秒過期、失敗／空名冊／本機快取結果不快取、分校隔離、
 *       淺拷貝（含命中分支與併發）、讀取前固定學校路徑、寫入（含失敗）與還原後失效、在途讀取不回填已失效的快取
 * [待辦預讀] 待辦清單預讀的身分世代守門：請求期間切換身分後，成功與失敗結果都不寫回快取、錯誤旗標與畫面；同世代照常更新並重繪
 * [結構檢查] 全專案只有紀錄詳情的姓名對照傳 allowCached、登出與切換身份會清快取、
 *     新匯出一律以命名空間可選呼叫、鎖定的函式簽章行未異動
 */
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
register('./helpers/gstatic-stub-loader.mjs', import.meta.url);

globalThis.window = globalThis;
globalThis.location = { hostname: 'example.test', search: '' };
globalThis.addEventListener = () => {};
globalThis.document = { getElementById: () => null };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
class FailableMap extends Map {
    keys() { if (this.failScan) { this.failScan--; throw new Error('simulated read failure'); } return super.keys(); }
}
const F = (globalThis.__fake = { docs: new FailableMap(), writes: [] });

const dataSvc = await import('../src/js/modules/v2/schoolDataService.js');
const { getV2Firestore } = await import('../src/js/modules/v2/firebaseV2.js');
const { SCHEMA_PATHS, setActiveSchoolId, resetActiveSchoolId, getActiveSchoolId } = await import('../src/js/modules/v2/schemaConstants.js');

let passed = 0, failed = 0;
function check(name, cond, detail = '') {
    if (cond) passed++; else failed++;
    process.stdout.write(`${cond ? '✓' : '✗'} ${name}${cond ? '' : `  ${detail}`}\n`);
}
const quietWarn = console.warn; console.warn = () => {};

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const v2src = read('src/js/v2-app.js');

/* ========== (A) hydrateRecordsWithDetail ========== */
function extractFn(src, header) {
    const start = src.indexOf(header);
    if (start < 0) throw new Error('找不到 ' + header);
    const end = src.indexOf('\n}\n', start);
    return src.slice(start, end + 3);
}
const hydrateSrc = extractFn(v2src, 'function pickRecordsNeedingDetail(') + '\n' + extractFn(v2src, 'async function hydrateRecordsWithDetail(');

function buildHydrate() {
    const ctl = { calls: [], pending: [], identityGen: 0, school: 'alpha', approver: true };
    const dataSvcFake = {
        getRecordDetailsBulk(ids) {
            return new Promise((resolve, reject) => {
                const call = { ids: [...ids], resolve: (m) => resolve(m), reject };
                ctl.calls.push(call.ids);
                ctl.pending.push(call);
            });
        },
    };
    const roleSvc = { isApprover: () => ctl.approver, filterRecordsForCurrent: (r) => r.filter(x => x.mine) };
    const factory = new Function('dataSvc', 'roleSvc', 'getActiveSchoolId', 'ctl', `
        let _v2RecordDetailCache = new Map();
        const _v2RecordDetailInFlight = new Map();
        const getGen = () => ctl.identityGen;
        ${hydrateSrc.replace(/_v2IdentityGen/g, 'getGen()')}
        return { hydrate: hydrateRecordsWithDetail,
                 cache: () => _v2RecordDetailCache, inflight: () => _v2RecordDetailInFlight,
                 clearAll() { _v2RecordDetailCache = new Map(); _v2RecordDetailInFlight.clear(); } };`);
    const api = factory(dataSvcFake, roleSvc, () => ctl.school, ctl);
    return { ctl, ...api };
}
const rec = (id, extra = {}) => ({ recordId: id, ...extra });
const detailMap = (ids, tag = 'D') => new Map(ids.map(id => [id, { leaveType: tag + id, reason: 'r' + id }]));
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); };

{ // A1 併發同一批：只讀一次
    const h = buildHydrate();
    const recs = [rec('a'), rec('b'), rec('c')];
    const p1 = h.hydrate(recs), p2 = h.hydrate(recs);
    await settle();
    check('[明細去重] 併發兩次同一批：getRecordDetailsBulk 只呼叫 1 次', h.ctl.calls.length === 1, JSON.stringify(h.ctl.calls));
    check('[明細去重] 該次請求涵蓋 3 筆（實測 id 數 > 0）', h.ctl.calls[0]?.length === 3, String(h.ctl.calls[0]?.length));
    h.ctl.pending[0].resolve(detailMap(['a', 'b', 'c']));
    const [r1, r2] = await Promise.all([p1, p2]);
    check('[明細去重] 兩個呼叫端都拿到合併後的 leaveType', r1.length === 3 && r2.length === 3 && r1.every(r => r.leaveType === 'D' + r.recordId) && r2.every(r => r.leaveType === 'D' + r.recordId));
    check('[明細去重] 完成後進行中表已清空、快取已寫入 3 筆', h.inflight().size === 0 && h.cache().size === 3, `${h.inflight().size}/${h.cache().size}`);
    await h.hydrate(recs); await settle();
    check('[明細去重] 已快取的紀錄不再發請求', h.ctl.calls.length === 1, String(h.ctl.calls.length));
}
{ // A2 部分重疊：只補差集
    const h = buildHydrate();
    const p1 = h.hydrate([rec('a'), rec('b')]);
    const p2 = h.hydrate([rec('b'), rec('c')]);
    await settle();
    check('[明細去重] 部分重疊：第二次只補讀差集 [c]', h.ctl.calls.length === 2 && JSON.stringify(h.ctl.calls[1]) === '["c"]', JSON.stringify(h.ctl.calls));
    h.ctl.pending[1].resolve(detailMap(['c'])); h.ctl.pending[0].resolve(detailMap(['a', 'b']));
    const [, r2] = await Promise.all([p1, p2]);
    check('[明細去重] 部分重疊：第二個呼叫端同時拿到共用的 b 與自己的 c', r2.find(r => r.recordId === 'b')?.leaveType === 'Db' && r2.find(r => r.recordId === 'c')?.leaveType === 'Dc');
}
{ // A3 失敗：不快取、進行中表清除、可重試；等待者一併失敗
    const h = buildHydrate();
    const recs = [rec('a'), rec('b')];
    const p1 = h.hydrate(recs).then(() => 'ok', (e) => 'rej:' + e.message);
    const p2 = h.hydrate(recs).then(() => 'ok', (e) => 'rej:' + e.message);
    await settle();
    h.ctl.pending[0].reject(new Error('boom'));
    const [o1, o2] = await Promise.all([p1, p2]);
    check('[明細去重] 讀取失敗：發起者與共用者皆收到錯誤', o1 === 'rej:boom' && o2 === 'rej:boom', `${o1}/${o2}`);
    check('[明細去重] 讀取失敗：不快取、進行中表清空', h.cache().size === 0 && h.inflight().size === 0, `${h.cache().size}/${h.inflight().size}`);
    const p3 = h.hydrate(recs); await settle();
    check('[明細去重] 失敗後重試會重新發請求', h.ctl.calls.length === 2, String(h.ctl.calls.length));
    h.ctl.pending[1].resolve(detailMap(['a', 'b'])); await p3;
    check('[明細去重] 重試成功後快取 2 筆', h.cache().size === 2, String(h.cache().size));
}
{ // A4 清空（登出／重置）後：舊請求不回寫、新請求重新讀
    const h = buildHydrate();
    const recs = [rec('a'), rec('b')];
    const p1 = h.hydrate(recs); await settle();
    h.ctl.identityGen++; h.clearAll();
    const p2 = h.hydrate(recs); await settle();
    check('[明細去重] 清空後再呼叫不併入舊請求：共 2 次請求', h.ctl.calls.length === 2, String(h.ctl.calls.length));
    h.ctl.pending[0].resolve(detailMap(['a', 'b'], 'OLD'));
    const r1 = await p1;
    check('[明細去重] 舊身份的結果不寫入快取', h.cache().size === 0, String(h.cache().size));
    check('[明細去重] 舊呼叫端本輪仍拿得到自己的結果（交由呼叫端世代守門丟棄）', r1.every(r => r.leaveType === 'OLD' + r.recordId));
    h.ctl.pending[1].resolve(detailMap(['a', 'b'], 'NEW'));
    const r2 = await p2;
    check('[明細去重] 新身份拿到新結果並寫入快取', r2.every(r => r.leaveType === 'NEW' + r.recordId) && h.cache().get('a')?.leaveType === 'NEWa', JSON.stringify([...h.cache()]));
}
{ // A5 切校（schoolId 改變但沒清空）：舊請求不回寫
    const h = buildHydrate();
    const p1 = h.hydrate([rec('a')]); await settle();
    h.ctl.school = 'beta';
    h.ctl.pending[0].resolve(detailMap(['a']));
    await p1;
    check('[明細去重] 請求期間學校已切換：結果不寫入快取', h.cache().size === 0, String(h.cache().size));
}
{ // A6 一般教師只補讀與自己有關者；空輸入
    const h = buildHydrate(); h.ctl.approver = false;
    const p = h.hydrate([rec('a', { mine: true }), rec('b')]); await settle();
    check('[明細去重] 一般教師只補讀與自己相關的紀錄', JSON.stringify(h.ctl.calls) === '[["a"]]', JSON.stringify(h.ctl.calls));
    h.ctl.pending[0].resolve(detailMap(['a'])); await p;
    check('[明細去重] 空陣列直接回傳、不發請求', (await h.hydrate([])).length === 0 && h.ctl.calls.length === 1);
}
{ // 清空（登出／重置）後：進行中表只移除自己的請求（舊請求成功或失敗結束都不得移掉新請求）
    for (const mode of ['成功', '失敗']) {
        const h = buildHydrate();
        const recs = [rec('a')];
        const p1 = h.hydrate(recs).then(() => 'ok', (e) => 'rej:' + e.message); await settle();
        h.ctl.identityGen++; h.clearAll();
        const p2 = h.hydrate(recs); await settle();
        check(`[明細去重] 清空後新請求登記在進行中表（舊請求${mode}前）`, h.inflight().size === 1 && h.ctl.calls.length === 2, `${h.inflight().size}/${h.ctl.calls.length}`);
        if (mode === '成功') h.ctl.pending[0].resolve(detailMap(['a'], 'OLD')); else h.ctl.pending[0].reject(new Error('boom'));
        await p1; await settle();
        check(`[明細去重] 舊請求${mode}結束後，進行中表仍保有新請求`, h.inflight().size === 1, String(h.inflight().size));
        const p3 = h.hydrate(recs); await settle();
        check(`[明細去重] 舊請求${mode}結束後，第 3 個併發呼叫共用新請求、不再呼叫 getRecordDetailsBulk`, h.ctl.calls.length === 2, String(h.ctl.calls.length));
        h.ctl.pending[1].resolve(detailMap(['a'], 'NEW'));
        const [r2, r3] = await Promise.all([p2, p3]);
        check(`[明細去重] 新請求完成後兩個呼叫端都拿到新結果（${mode}）`, r2[0].leaveType === 'NEWa' && r3[0].leaveType === 'NEWa' && h.inflight().size === 0 && h.cache().get('a')?.leaveType === 'NEWa');
    }
}
{ // 缺明細：以空物件快取（不重讀），並保留父文件原有欄位
    const h = buildHydrate();
    const recs = [rec('a', { leaveType: 'P1', reason: 'PR1' }), rec('b', { leaveType: 'P2', reason: 'PR2' })];
    const p = h.hydrate(recs); await settle();
    h.ctl.pending[0].resolve(detailMap(['a'], 'D'));
    const out = await p;
    check('[明細去重] 缺明細的紀錄快取為空物件 {}', JSON.stringify(h.cache().get('b')) === '{}' && h.cache().has('b'), JSON.stringify([...h.cache()]));
    check('[明細去重] 缺明細的紀錄保留父文件原有 leaveType／reason', out[1].leaveType === 'P2' && out[1].reason === 'PR2', JSON.stringify(out[1]));
    check('[明細去重] 有明細的紀錄以明細為準', out[0].leaveType === 'Da' && out[0].reason === 'ra', JSON.stringify(out[0]));
    await h.hydrate(recs); await settle();
    check('[明細去重] 缺明細（空物件）已快取，二次呼叫不重讀', h.ctl.calls.length === 1, String(h.ctl.calls.length));
}
{ // 同批重複 recordId 只查一次
    const h = buildHydrate();
    const p = h.hydrate([rec('a'), rec('a'), rec('b'), rec('a')]); await settle();
    check('[明細去重] 同批重複 recordId 去重：只查 1 次且 id 不重複', h.ctl.calls.length === 1 && JSON.stringify(h.ctl.calls[0]) === '["a","b"]', JSON.stringify(h.ctl.calls));
    h.ctl.pending[0].resolve(detailMap(['a', 'b'])); await p;
}
{ // 只遞增身份世代（不清空）：舊請求不回寫
    const h = buildHydrate();
    const p = h.hydrate([rec('a'), rec('b')]); await settle();
    h.ctl.identityGen++;
    h.ctl.pending[0].resolve(detailMap(['a', 'b']));
    const out = await p;
    check('[明細去重] 僅身份世代遞增：結果不寫入快取', h.cache().size === 0, String(h.cache().size));
    check('[明細去重] 僅身份世代遞增：本輪回傳仍含明細', out.length === 2 && out.every(r => r.leaveType === 'D' + r.recordId));
}

/* ========== 教師名冊 listTeachers ========== */
const SCHOOL_A = 'sch_a', SCHOOL_B = 'sch_b', SCHOOL_C = 'sch_c';
const putTeacher = (school, id, name, email = null) => F.docs.set(`schools/${school}/teachers/${id}`, { name, email, domains: [], role: 'teacher' });
const teacherReads = () => (F.queries || []).filter(q => q.path.endsWith('/teachers')).length;
const resetFake = () => { F.docs.clear(); F.docs.failScan = 0; F.writes.length = 0; F.queries = []; F.serverDown = false; F.failBatchAt = 0; };
const names = (list) => list.map(t => t.name).join();
const now0 = Date.now;
let clock = 1_000_000;
Date.now = () => clock;

resetFake();
putTeacher(SCHOOL_A, 't1', '甲'); putTeacher(SCHOOL_A, 't2', '乙');
putTeacher(SCHOOL_B, 't9', '丙');
setActiveSchoolId(SCHOOL_A);
dataSvc.invalidateTeachersCache();
const prime = async () => { dataSvc.invalidateTeachersCache(); F.queries = []; await dataSvc.listTeachers({ allowCached: true }); await dataSvc.listTeachers({ allowCached: true }); };

{
    const r1 = await dataSvc.listTeachers(); const r2 = await dataSvc.listTeachers(); const r3 = await dataSvc.listTeachers({});
    check('[名冊快取] 預設（無參數）連讀 3 次：直讀 3 次', teacherReads() === 3, String(teacherReads()));
    check('[名冊快取] 預設直讀回傳完整名冊（筆數 > 0）', r1.length === 2 && r2.length === 2 && r3.length === 2, String(r1.length));
    await dataSvc.listTeachers({ allowCached: false });
    check('[名冊快取] allowCached:false 同樣直讀', teacherReads() === 4, String(teacherReads()));
}
{
    F.queries = [];
    const a = await dataSvc.listTeachers({ allowCached: true });
    const b = await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] allowCached:true 連讀 2 次：只讀 Firestore 1 次', teacherReads() === 1 && a.length === 2 && b.length === 2, String(teacherReads()));
    a[0].name = '被改掉'; a.push({ teacherId: 'x' });
    const c = await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 未命中分支的回傳為淺拷貝：改動回傳值不污染快取', c.length === 2 && c.every(t => t.name !== '被改掉'), JSON.stringify(c));
    c[0].name = '命中後被改'; c.push({ teacherId: 'y' });
    const d = await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 命中分支的回傳為淺拷貝：改動物件與陣列都不污染快取', d.length === 2 && d.every(t => t.name !== '命中後被改') && names(d) === '甲,乙' && teacherReads() === 1, `${names(d)}/${d.length}/${teacherReads()}`);
    check('[名冊快取] 兩次命中回傳不同物件參照', c[0] !== d[0]);
    const direct = await dataSvc.listTeachers();
    check('[名冊快取] 預設直讀不受快取影響、永遠是 Firestore 最新資料', direct.length === 2 && teacherReads() === 2, String(teacherReads()));
}
{ // TTL 邊界
    await prime();
    const t0 = clock;
    clock = t0 + 59_999; await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 59,999 毫秒仍命中快取', teacherReads() === 1, String(teacherReads()));
    clock = t0 + 60_000; await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 恰好 60,000 毫秒即過期並重讀', teacherReads() === 2, String(teacherReads()));
    clock = t0 + 60_000 + 59_999; await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 重讀後以新時間起算：再 59,999 毫秒仍命中', teacherReads() === 2, String(teacherReads()));
    clock += 2_000; await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 超過 60 秒過期後再重讀', teacherReads() === 3, String(teacherReads()));
}
{ // 分校隔離
    dataSvc.invalidateTeachersCache(); F.queries = [];
    const a = await dataSvc.listTeachers({ allowCached: true });
    setActiveSchoolId(SCHOOL_B);
    const b = await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 切到另一所學校：不命中前一校的快取、各讀 1 次', teacherReads() === 2, String(teacherReads()));
    check('[名冊快取] 兩校名冊互不混入', names(a) === '甲,乙' && names(b) === '丙', `${names(a)}|${names(b)}`);
    setActiveSchoolId(SCHOOL_A);
    const a2 = await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 切回原校：命中原校快取（不再讀）', teacherReads() === 2 && a2.length === 2, String(teacherReads()));
}
{ // 失效清除所有學校
    dataSvc.invalidateTeachersCache(); F.queries = [];
    await dataSvc.listTeachers({ allowCached: true });
    setActiveSchoolId(SCHOOL_B); await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 失效測試前置：兩校各已快取 1 次', teacherReads() === 2, String(teacherReads()));
    dataSvc.invalidateTeachersCache();   // 目前學校為 B
    await dataSvc.listTeachers({ allowCached: true });
    setActiveSchoolId(SCHOOL_A);
    const a = await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 失效同時清掉所有學校：目前校與其他校都重讀', teacherReads() === 4 && a.length === 2, String(teacherReads()));
}
{ // 失敗不快取
    dataSvc.invalidateTeachersCache(); F.queries = [];
    F.docs.failScan = 1;
    let e1 = null; try { await dataSvc.listTeachers({ allowCached: true }); } catch (e) { e1 = e; }
    check('[名冊快取] 讀取失敗會丟出錯誤', !!e1, String(e1));
    const ok = await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 失敗不快取：下一次重新讀取並成功', ok.length === 2 && teacherReads() === 1, String(teacherReads()));
}
{ // 併發同一校只讀一次，且各自拿到獨立副本
    dataSvc.invalidateTeachersCache(); F.queries = [];
    const [x, y] = await Promise.all([dataSvc.listTeachers({ allowCached: true }), dataSvc.listTeachers({ allowCached: true })]);
    check('[名冊快取] 併發兩次 allowCached：只讀 1 次', teacherReads() === 1 && x.length === 2 && y.length === 2, String(teacherReads()));
    check('[名冊快取] 併發兩個回傳值的元素不是同一參照', x[0] !== y[0] && x[1] !== y[1]);
    x[0].name = '併發被改'; x.push({ teacherId: 'z' });
    const z = await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 改動併發回傳值後，其他呼叫端與快取皆不受影響', y[0].name === '甲' && y.length === 2 && names(z) === '甲,乙' && teacherReads() === 1, `${y[0].name}/${names(z)}`);
}
{ // 空名冊不快取
    setActiveSchoolId(SCHOOL_C); dataSvc.invalidateTeachersCache(); F.queries = [];
    const e1 = await dataSvc.listTeachers({ allowCached: true });
    const e2 = await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 名冊為 0 筆：不快取，連讀 2 次各自重讀', e1.length === 0 && e2.length === 0 && teacherReads() === 2, String(teacherReads()));
    putTeacher(SCHOOL_C, 'c1', '己');
    const f1 = await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 名冊有資料後立即看到（不黏在 0 筆）', f1.length === 1 && teacherReads() === 3, `${f1.length}/${teacherReads()}`);
    await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 有資料的名冊照常快取', teacherReads() === 3, String(teacherReads()));
    // 併發的 0 筆：同一輪共用請求，但不留存
    dataSvc.invalidateTeachersCache(); F.docs.delete(`schools/${SCHOOL_C}/teachers/c1`); F.queries = [];
    const [g1, g2] = await Promise.all([dataSvc.listTeachers({ allowCached: true }), dataSvc.listTeachers({ allowCached: true })]);
    check('[名冊快取] 併發讀到 0 筆：同輪共用 1 次請求', g1.length === 0 && g2.length === 0 && teacherReads() === 1, String(teacherReads()));
    await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 併發讀到 0 筆之後不留存：下一次重讀', teacherReads() === 2, String(teacherReads()));
    setActiveSchoolId(SCHOOL_A);
}
{ // 本機快取（殘缺）結果不快取
    dataSvc.invalidateTeachersCache(); F.queries = [];
    F.serverDown = true;
    const p1 = await dataSvc.listTeachers({ allowCached: true });
    const p2 = await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 讀到本機快取（殘缺 1 筆）：不快取，連讀 2 次各自重讀', p1.length === 1 && p2.length === 1 && teacherReads() === 2, `${p1.length}/${teacherReads()}`);
    F.serverDown = false;
    const full = await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 恢復連線後立即取得完整名冊', full.length === 2 && teacherReads() === 3, `${full.length}/${teacherReads()}`);
    await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 完整名冊照常快取', teacherReads() === 3, String(teacherReads()));
    // 預設直讀路徑不受影響：離線殘缺時仍照舊回傳（行為零變動）
    F.serverDown = true; const direct = await dataSvc.listTeachers(); F.serverDown = false;
    check('[名冊快取] 預設直讀維持原行為（回傳 SDK 給的結果）', direct.length === 1);
}
{ // 讀取前固定學校路徑：在 getV2Firestore 完成前切校，路徑與分桶仍屬呼叫當下的學校
    setActiveSchoolId(SCHOOL_A); dataSvc.invalidateTeachersCache(); F.queries = [];
    const pending = dataSvc.listTeachers({ allowCached: true });
    setActiveSchoolId(SCHOOL_B);
    const r = await pending;
    check('[名冊快取] 讀取期間切校：查的是呼叫當下那一校的路徑', names(r) === '甲,乙' && F.queries.at(-1)?.path === `schools/${SCHOOL_A}/teachers`, `${names(r)}|${F.queries.at(-1)?.path}`);
    const b = await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 讀取期間切校：現在學校的名冊不被串成前一校的內容', names(b) === '丙' && teacherReads() === 2, `${names(b)}/${teacherReads()}`);
    setActiveSchoolId(SCHOOL_A);
    const a = await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 讀取期間切校：原校結果確實以原校鍵快取', names(a) === '甲,乙' && teacherReads() === 2, `${names(a)}/${teacherReads()}`);
}
{ // 在途讀取遇到失效：舊請求稍後返回時不回填快取
    dataSvc.invalidateTeachersCache(); F.queries = [];
    const inflight = dataSvc.listTeachers({ allowCached: true });
    dataSvc.invalidateTeachersCache();
    const old = await inflight;
    check('[名冊快取] 在途讀取遇到失效：舊請求本輪仍回傳結果', old.length === 2 && teacherReads() === 1, String(teacherReads()));
    const next = await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 在途讀取遇到失效：舊請求不回填快取，下一次重新讀取', next.length === 2 && teacherReads() === 2, String(teacherReads()));
    await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 重新讀取後的結果照常快取', teacherReads() === 2, String(teacherReads()));
}
{ // 舊請求失敗不得誤刪已建立的新快取
    dataSvc.invalidateTeachersCache(); F.queries = [];
    F.docs.failScan = 1;
    const oldReq = dataSvc.listTeachers({ allowCached: true }).then(() => 'ok', () => 'rejected');
    dataSvc.invalidateTeachersCache();
    const newReq = dataSvc.listTeachers({ allowCached: true });
    const [o, n] = await Promise.all([oldReq, newReq]);
    check('[名冊快取] 舊請求失敗、新請求成功（實際觸發 1 次失敗）', o === 'rejected' && n.length === 2 && F.docs.failScan === 0, `${o}/${n.length}/${F.docs.failScan}`);
    const q0 = teacherReads();
    await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 舊請求失敗不誤刪新快取：下一次仍命中', teacherReads() === q0, `${q0}->${teacherReads()}`);
}
{ // 寫入後失效（含寫入失敗）
    await prime();
    check('[名冊快取] 失效測試前置：快取已建立（2 次呼叫只讀 1 次）', teacherReads() === 1, String(teacherReads()));
    const created = await dataSvc.createTeacher({ name: '丁' });
    const afterCreate = await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] createTeacher 後快取失效並看到新教師', afterCreate.some(t => t.name === '丁') && teacherReads() === 2, String(teacherReads()));
    await dataSvc.updateTeacher(created.teacherId, { name: '丁改' });
    const afterUpdate = await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] updateTeacher 後快取失效並看到新名字', afterUpdate.some(t => t.name === '丁改') && teacherReads() === 3, String(teacherReads()));
    await dataSvc.deleteTeacher(created.teacherId);
    const afterDelete = await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] deleteTeacher 後快取失效並不再含該教師', !afterDelete.some(t => t.teacherId === created.teacherId) && teacherReads() === 4, String(teacherReads()));

    for (const [label, op] of [
        ['createTeacher', () => dataSvc.createTeacher({ name: '戊' })],
        ['updateTeacher', () => dataSvc.updateTeacher('t1', { name: '甲改' })],
        ['deleteTeacher', () => dataSvc.deleteTeacher('t2')],
    ]) {
        await prime(); F.failBatchAt = (F.commits || 0) + 1;
        let err = null; try { await op(); } catch (e) { err = e; }
        const base = teacherReads();
        await dataSvc.listTeachers({ allowCached: true });
        check(`[名冊快取] ${label} 寫入失敗時同樣作廢快取（finally）`, !!err && teacherReads() === base + 1, `${!!err}/${teacherReads()}-${base}`);
        F.failBatchAt = 0;
    }
}
{ // 寫入進行中被讀取而快取舊資料：寫入完成後必須失效（失效要在寫入之後）
    await prime();
    const pu = dataSvc.updateTeacher('t1', { email: 'new1@example.test' });
    await dataSvc.listTeachers({ allowCached: true });
    await pu;
    const afterU = await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 更新進行中有人讀取：更新完成後讀到新資料', afterU.find(t => t.teacherId === 't1')?.email === 'new1@example.test', JSON.stringify(afterU.find(t => t.teacherId === 't1')));
    await prime();
    const pd = dataSvc.deleteTeacher('t2');
    await dataSvc.listTeachers({ allowCached: true });
    await pd;
    const afterD = await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 刪除進行中有人讀取：刪除完成後名冊不再含該教師', !afterD.some(t => t.teacherId === 't2'), names(afterD));
    putTeacher(SCHOOL_A, 't2', '乙');
}
{ // createTeacher：寫入進行中被讀取而快取舊名冊，寫入完成後必須看得到新教師（失效要在寫入之後）
    await prime();
    const fsh = await getV2Firestore();
    const origWriteBatch = fsh.writeBatch;
    let gated = 0, release;
    const gate = new Promise(r => { release = r; });
    fsh.writeBatch = (...a) => {
        const b = origWriteBatch(...a), origCommit = b.commit;
        b.commit = async () => { gated++; await gate; return origCommit(); };
        return b;
    };
    let created = null;
    try {
        const pc = dataSvc.createTeacher({ name: '庚' });
        await settle();
        check('[名冊快取] createTeacher 寫入已停在閘門（防空跑）', gated === 1, String(gated));
        const during = await dataSvc.listTeachers({ allowCached: true });
        check('[名冊快取] createTeacher 寫入進行中讀到的是舊名冊', !during.some(t => t.name === '庚'), names(during));
        release();
        created = await pc;
        const after = await dataSvc.listTeachers({ allowCached: true });
        check('[名冊快取] createTeacher 進行中有人讀取：寫入完成後讀到新教師', after.some(t => t.name === '庚'), names(after));
    } finally {
        release();
        fsh.writeBatch = origWriteBatch;
        if (created) F.docs.delete(`schools/${SCHOOL_A}/teachers/${created.teacherId}`);
        dataSvc.invalidateTeachersCache();
    }
}
{ // 直讀函式在快取熱態下不吃快取
    await prime();
    const base = teacherReads();
    const fromServer = await dataSvc.listTeachersFromServer();
    check('[名冊快取] 快取熱態下 listTeachersFromServer 直讀', fromServer.length === 2 && teacherReads() === base + 1, `${fromServer.length}/${teacherReads()}-${base}`);
    putTeacher(SCHOOL_A, 't1', '甲', 'jia@example.test');
    const found = await dataSvc.findTeacherByEmail('JIA@example.test ');
    check('[名冊快取] 快取熱態下 findTeacherByEmail 直讀（看得到最新 email）', found?.teacherId === 't1' && teacherReads() === base + 2, `${found?.teacherId}/${teacherReads()}-${base}`);
    await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] 直讀函式不影響既有快取（仍命中）', teacherReads() === base + 2, String(teacherReads()));
    putTeacher(SCHOOL_A, 't1', '甲');
}
{ // authGuardV2.clear() 實際作廢快取
    await prime();
    const ag = await import('../src/js/modules/v2/authGuardV2.js');
    ag.clear();
    setActiveSchoolId(SCHOOL_A);
    const base = teacherReads();
    await dataSvc.listTeachers({ allowCached: true });
    check('[名冊快取] authGuardV2.clear() 後快取已失效、下一次重讀', teacherReads() === base + 1, `${teacherReads()}-${base}`);
}
{ // 還原名冊：以結構檢查（restoreTeachers 在 finally 作廢）
    const bsrc = read('src/js/modules/v2/backupService.js');
    check('[名冊快取] backupService.restoreTeachers 的 finally 以可選呼叫作廢快取', /finally\s*\{[^}]*dataSvc\.invalidateTeachersCache\?\.\(\)/.test(bsrc.slice(bsrc.indexOf('async function restoreTeachers('), bsrc.indexOf('async function restoreTeachersImpl('))));
}

/* ========== (C) 待辦清單預讀的身分世代守門 ========== */
{
    const start = v2src.indexOf("await safeBootstrapStep('待辦清單預讀', async () => {");
    const tail = '\n            });';
    const end = start < 0 ? -1 : v2src.indexOf(tail, start) + tail.length;
    check('[待辦預讀] 已抽出預讀區塊', start > 0 && end > start, `${start}/${end}`);
    const pendSrc = v2src.slice(start, end);
    const factory = new Function('dataSvc', 'requestSvc', 'safeBootstrapStep', 'renderPendingTab', `
        let _v2IdentityGen = 0, _v2PendingCache = ['初始'], _v2PendingSourceError = null;
        return { run: async () => { ${pendSrc} }, bump() { _v2IdentityGen++; },
                 cache: () => _v2PendingCache, err: () => _v2PendingSourceError };`);
    function build() {
        const ctl = { reads: 0, renders: 0, stepErrors: [], req: null };
        const dataSvcFake = { listOpenPendingRequests: () => new Promise((resolve, reject) => { ctl.reads++; ctl.req = { resolve, reject }; }) };
        const requestSvcFake = { normalizeLegacyRequest: (r) => ({ ...r, normalized: true }) };
        const step = async (_label, fn) => { try { await fn(); } catch (e) { ctl.stepErrors.push(e.message); } };
        const api = factory(dataSvcFake, requestSvcFake, step, () => { ctl.renders++; });
        return { ctl, ...api };
    }
    const flushAll = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); };

    { // 同世代成功
        const h = build(); const p = h.run(); await flushAll();
        h.ctl.req.resolve([{ id: 'q1' }]); await p;
        check('[待辦預讀] 同世代成功：寫入正規化後的快取、清錯誤旗標、重繪 1 次（實讀 1 次）',
            h.ctl.reads === 1 && h.cache().length === 1 && h.cache()[0].normalized === true && h.err() === null && h.ctl.renders === 1 && h.ctl.stepErrors.length === 0, JSON.stringify([h.ctl.reads, h.cache(), h.err(), h.ctl.renders]));
    }
    { // 同世代失敗
        const h = build(); const p = h.run(); await flushAll();
        h.ctl.req.reject(new Error('read failed')); await p;
        check('[待辦預讀] 同世代失敗：記錄錯誤旗標、重繪 1 次、錯誤照常交給外層（實讀 1 次）',
            h.ctl.reads === 1 && h.err()?.message === 'read failed' && h.ctl.renders === 1 && h.ctl.stepErrors.join() === 'read failed' && h.cache()[0] === '初始', JSON.stringify([h.ctl.reads, h.err()?.message, h.ctl.renders, h.ctl.stepErrors]));
    }
    { // 請求期間切換身分：成功結果丟棄
        const h = build(); const p = h.run(); await flushAll();
        h.bump();
        h.ctl.req.resolve([{ id: 'old' }]); await p;
        check('[待辦預讀] 請求期間切換身分、舊請求成功：不覆寫快取、不改錯誤旗標、不重繪（實讀 1 次）',
            h.ctl.reads === 1 && h.cache().length === 1 && h.cache()[0] === '初始' && h.err() === null && h.ctl.renders === 0 && h.ctl.stepErrors.length === 0, JSON.stringify([h.ctl.reads, h.cache(), h.err(), h.ctl.renders]));
    }
    { // 請求期間切換身分：失敗結果丟棄
        const h = build(); const p = h.run(); await flushAll();
        h.bump();
        h.ctl.req.reject(new Error('old failure')); await p;
        check('[待辦預讀] 請求期間切換身分、舊請求失敗：不改錯誤旗標、不重繪、不誤報錯誤（實讀 1 次）',
            h.ctl.reads === 1 && h.err() === null && h.cache()[0] === '初始' && h.ctl.renders === 0 && h.ctl.stepErrors.length === 0, JSON.stringify([h.ctl.reads, h.err(), h.ctl.renders, h.ctl.stepErrors]));
    }
}

/* ========== 結構檢查 ========== */
{
    const allSrc = ['src/js/v2-app.js', 'src/js/app.js', 'src/js/modules/v2/teacherAccountManager.js', 'src/js/modules/v2/backupService.js',
        'src/js/modules/v2/authGuardV2.js', 'src/js/modules/v2/legacyMigrationService.js', 'src/js/modules/v2/schoolDataService.js'];
    const withCached = allSrc.flatMap(f => read(f).split('\n').map((l, i) => ({ f, i: i + 1, l })).filter(x => /allowCached\s*:\s*true/.test(x.l) && !/^\s*(\/\/|\*)/.test(x.l)));
    const lcStart = v2src.indexOf('const loadConsent = async');
    const lcEnd = v2src.indexOf('\n    };\n', lcStart);
    const flagPos = [...v2src.matchAll(/allowCached\s*:\s*true/g)].map(m => m.index);
    check('[結構檢查] 全專案只有 1 處傳 allowCached:true，且位於 loadConsent 函式本體內', withCached.length === 1 && withCached[0].f === 'src/js/v2-app.js'
        && lcStart > 0 && lcEnd > lcStart && flagPos.length === 1 && flagPos[0] > lcStart && flagPos[0] < lcEnd, JSON.stringify({ withCached, lcStart, lcEnd, flagPos }));
    const callArgs = allSrc.flatMap(f => [...read(f).matchAll(/(?<!function )\blistTeachers\(([^)]*)\)/g)].map(m => m[1].trim()));
    check('[結構檢查] 其餘 listTeachers 呼叫端皆維持無參數直讀', callArgs.length > 0 && callArgs.filter(a => a !== '').length === 1 && callArgs.filter(a => a !== '')[0].includes('allowCached: true'), JSON.stringify(callArgs));
    const noStaticImport = ['src/js/v2-app.js', 'src/js/modules/v2/authGuardV2.js', 'src/js/modules/v2/backupService.js', 'src/js/modules/v2/teacherAccountManager.js', 'src/js/app.js']
        .every(f => !/import\s*\{[^}]*invalidateTeachersCache[^}]*\}/.test(read(f)));
    check('[結構檢查] 沒有任何檔案以具名靜態匯入 invalidateTeachersCache', noStaticImport);
    const callers = ['src/js/v2-app.js', 'src/js/modules/v2/authGuardV2.js', 'src/js/modules/v2/backupService.js'];
    const callSites = callers.flatMap(f => [...read(f).matchAll(/[\w.]*invalidateTeachersCache[^\n]*/g)].map(m => m[0]));
    check('[結構檢查] 外部呼叫端一律以 dataSvc.invalidateTeachersCache?.() 呼叫（共 4 處）', callSites.length === 4 && callSites.every(s => s.startsWith('dataSvc.invalidateTeachersCache?.()')), JSON.stringify(callSites));
    const resetBody = v2src.slice(v2src.indexOf('function resetV2ViewState('), v2src.indexOf('\n}\n', v2src.indexOf('function resetV2ViewState(')));
    check('[結構檢查] resetV2ViewState 清教師快取與進行中表', /dataSvc\.invalidateTeachersCache\?\.\(\)/.test(resetBody) && /_v2RecordDetailInFlight\.clear\(\)/.test(resetBody));
    const logoutStart = v2src.indexOf('roleSvc.clearCurrentIdentity();\n            // Stage 3（§8 Stage 3）');
    const logoutBody = logoutStart < 0 ? '' : v2src.slice(logoutStart, v2src.indexOf('_v2RecordsTabExtra', logoutStart));
    check('[結構檢查] 登出分支清教師快取與進行中表', /dataSvc\.invalidateTeachersCache\?\.\(\)/.test(logoutBody) && /_v2RecordDetailInFlight\.clear\(\)/.test(logoutBody));
    const ag = read('src/js/modules/v2/authGuardV2.js');
    const clearBody = ag.slice(ag.indexOf('export function clear()'), ag.indexOf('\n}\n', ag.indexOf('export function clear()')));
    check('[結構檢查] authGuardV2.clear() 清教師快取', /dataSvc\.invalidateTeachersCache\?\.\(\)/.test(clearBody));
    check('[結構檢查] getRequestDetailsBulkWithStatus 簽章行維持原樣', read('src/js/modules/v2/schoolDataService.js').split('\n').includes('export async function getRequestDetailsBulkWithStatus(reqIds) {'));
}

Date.now = now0;
console.warn = quietWarn;
resetActiveSchoolId();
console.log(`\n全部通過：通過 ${passed}、失敗 ${failed}`);
process.exit(failed ? 1 : 0);
