/**
 * 屬性測試：帳單自動斷線、舊資料遷移、課表寫入守門、課表匯入預覽、雲端備份
 *
 * 對應歷史 bug（commit 短 hash 為修正該 bug 的提交）：
 *   [帳單斷線]  帳單自動斷線改為 fail-closed（decide／pacificYearMonth／isArmed）
 *   [舊資料遷移]  舊資料遷移改為兩來源取聯集
 *   [遷移去重]  舊資料遷移一律以伺服器資料去重、讀不到伺服器即中止
 *   [資料遺失防護]  資料遺失防護：課表寫入版本檢查、匯入預覽差異、備份往返與竄改偵測
 *
 * 範圍：只呼叫純函式；遷移服務以記憶體 mock 取代資料層（經 __testHooks 注入），全程離線、不碰 gcloud。
 * decide.js 只測「正式可達的定義域」：payload 為任意 JSON 值、attributes 為字串字典、cfg 為字串或 undefined、
 * now 省略或有效有限的 Date（定義域外的輸入不在本檔的斷言範圍）。
 * 通過只代表「已測試未見失敗案例」，不代表已證明。
 * 執行：node test/prop/prop-billing-migration-backup.mjs
 */
import { fc, runProp, runPropAsync, finish } from '../helpers/prop-harness.mjs';
import { decide, pacificYearMonth, isArmed } from '../../cloud-functions/billing-kill-switch/decide.js';
import * as migration from '../../src/js/modules/v2/legacyMigrationService.js';
import {
    checkScheduleWrite, nextScheduleVersion, scheduleVersionOf, expectedFromDoc, isScheduleDocEmpty,
} from '../../src/js/modules/v2/scheduleWriteGuard.js';
import { diffScheduleSnapshots } from '../../src/js/modules/scheduleImportPreview.js';
import {
    buildBackupFile, serializeBackup, parseAndValidateBackupText, normalizeSections, planRestore,
    cloudStateFromSections, pickTeacherFields, TEACHER_RESTORE_FIELDS,
} from '../../src/js/modules/v2/backupFormat.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const HOUR = 3600 * 1000;

/* ════════════════════════════════════════════════════════════════
 * [帳單斷線]帳單自動斷線 fail-closed
 * ════════════════════════════════════════════════════════════════ */

// ── 獨立 oracle：美國太平洋時間的年月（不用 Intl，改用 DST 規則手算）──
// 美國自 2007 年起：3 月第二個週日 02:00 PST（=10:00 UTC）進入 PDT，11 月第一個週日 02:00 PDT（=09:00 UTC）回到 PST。
function nthSundayUTC(year, month0, n) {
    const firstDow = new Date(Date.UTC(year, month0, 1)).getUTCDay();
    const firstSunday = 1 + ((7 - firstDow) % 7);
    return firstSunday + (n - 1) * 7;
}
function oraclePacificYM(date) {
    const t = date.getTime();
    const y = date.getUTCFullYear();
    const dstStart = Date.UTC(y, 2, nthSundayUTC(y, 2, 2), 10);
    const dstEnd = Date.UTC(y, 10, nthSundayUTC(y, 10, 1), 9);
    const offset = (t >= dstStart && t < dstEnd) ? -7 : -8;
    const shifted = new Date(t + offset * HOUR);
    return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}`;
}

// 範圍 2008–2035 的任意時刻；另對「月界附近」與「DST 切換日附近」加權
const anyInstantArb = fc.integer({ min: Date.UTC(2008, 0, 1), max: Date.UTC(2035, 11, 31) }).map(ms => new Date(ms));
const monthBoundaryArb = fc.record({
    y: fc.integer({ min: 2008, max: 2035 }), m: fc.integer({ min: 0, max: 11 }),
    h: fc.integer({ min: -30, max: 30 }), mi: fc.constantFrom(0, 59, 1, 30),
}).map(({ y, m, h, mi }) => new Date(Date.UTC(y, m, 1, 7, mi) + h * HOUR));
const dstEdgeArb = fc.record({
    y: fc.integer({ min: 2008, max: 2035 }), spring: fc.boolean(), h: fc.integer({ min: -5, max: 5 }),
}).map(({ y, spring, h }) => new Date(spring ? Date.UTC(y, 2, nthSundayUTC(y, 2, 2), 10) + h * HOUR : Date.UTC(y, 10, nthSundayUTC(y, 10, 1), 9) + h * HOUR));
const instantArb = fc.oneof(anyInstantArb, monthBoundaryArb, dstEdgeArb);

runProp('[帳單斷線] pacificYearMonth 與 DST 規則手算 oracle 逐一致（含月界、夏令切換日）', fc.property(instantArb, (d) =>
    pacificYearMonth(d) === oraclePacificYM(d)));

// 手算例子（寫死）：2026-12-01T07:59Z 仍是太平洋 11 月（PST=UTC-8，要 08:00Z 才進 12 月）；2026-07-01T06:59Z 仍是 6 月（PDT=UTC-7）
runProp('[帳單斷線] pacificYearMonth 手算例子（PST／PDT 月界）', fc.property(fc.constant(0), () =>
    pacificYearMonth(new Date('2026-12-01T07:59:00Z')) === '2026-11'
    && pacificYearMonth(new Date('2026-12-01T08:00:00Z')) === '2026-12'
    && pacificYearMonth(new Date('2026-07-01T06:59:00Z')) === '2026-06'
    && pacificYearMonth(new Date('2026-07-01T07:00:00Z')) === '2026-07'), { numRuns: 1 });

// ── decide 的輸入產生器（正式可達定義域）──
const ID_POOL = ['bud-1', 'bud-2', 'acct-1', 'acct-2'];
const amountArb = fc.oneof(
    { weight: 6, arbitrary: fc.double({ min: 0, max: 1000, noNaN: true }) },
    { weight: 2, arbitrary: fc.constantFrom(0, 1, 100, 500, -1, 1e9) },
    { weight: 2, arbitrary: fc.double({ min: 0, max: 1000, noNaN: true }).map(String) },
    { weight: 1, arbitrary: fc.constantFrom('', ' ', 'abc', null, true, false, [], {}, [5]) },
);
const jsonPayloadFieldArb = fc.oneof(amountArb, fc.constant(undefined));

/** now 與 cfg：now 省略或有效 Date；cfg 欄位為字串或 undefined。 */
const scenarioArb = fc.record({
    now: instantArb,
    nowGiven: fc.boolean(),
    // costIntervalStart 相對 now 的位移（小時）；NaN 字串／缺值另列
    startKind: fc.constantFrom('near', 'near', 'near', 'near', 'near', 'near', 'near', 'near', 'far', 'garbage', 'missing', 'null', 'number'),
    startShiftH: fc.integer({ min: -6, max: 6 }),
    farShiftDays: fc.integer({ min: 35, max: 500 }),
    cost: fc.oneof({ weight: 8, arbitrary: fc.constantFrom(0, 50, 99.99, 100, 100.01, 299, 300, 499.99, 500, 500.01, 600, 1000) }, { weight: 2, arbitrary: jsonPayloadFieldArb }),
    budget: fc.oneof({ weight: 8, arbitrary: fc.constantFrom(100, 300, 500, 0, -1) }, { weight: 2, arbitrary: jsonPayloadFieldArb }),
    currency: fc.constantFrom(undefined, 'USD', 'TWD'),
    cfgBudget: fc.constantFrom('bud-1', 'bud-1', 'bud-1', 'bud-1', 'bud-1', 'bud-1', 'bud-1', '', undefined),
    cfgAcct: fc.constantFrom('acct-1', 'acct-1', 'acct-1', 'acct-1', 'acct-1', 'acct-1', 'acct-1', '', undefined),
    attrBudgetSame: fc.constantFrom(true, true, true, true, true, true, true, false),
    attrAcctSame: fc.constantFrom(true, true, true, true, true, true, true, false),
    attrBudgetMissing: fc.constantFrom(false, false, false, false, false, false, false, true),
    disarmKind: fc.constantFrom('none', 'none', 'none', 'none', 'none', 'empty', 'future', 'past', 'garbage'),
    payloadKind: fc.constantFrom('obj', 'obj', 'obj', 'obj', 'obj', 'obj', 'obj', 'obj', 'null', 'string', 'array', 'number'),
});

function buildCase(s) {
    const now = s.now;
    const cfg = { budgetId: s.cfgBudget, billingAccountId: s.cfgAcct };
    if (s.nowGiven) cfg.now = now;
    const refNow = s.nowGiven ? now : null;   // now 省略時用真實時間，oracle 無法預知，改走固定 now 的情境
    if (s.disarmKind === 'empty') cfg.disarmedUntil = '';
    if (s.disarmKind === 'future') cfg.disarmedUntil = new Date(now.getTime() + 5 * HOUR).toISOString();
    if (s.disarmKind === 'past') cfg.disarmedUntil = new Date(now.getTime() - 5 * HOUR).toISOString();
    if (s.disarmKind === 'garbage') cfg.disarmedUntil = 'not-a-date';
    const attributes = {};
    if (!s.attrBudgetMissing) attributes.budgetId = s.attrBudgetSame ? s.cfgBudget : 'bud-2';
    attributes.billingAccountId = s.attrAcctSame ? s.cfgAcct : 'acct-2';
    let costIntervalStart;
    if (s.startKind === 'near') costIntervalStart = new Date(now.getTime() + s.startShiftH * HOUR).toISOString();
    else if (s.startKind === 'far') costIntervalStart = new Date(now.getTime() - s.farShiftDays * 86400000).toISOString();
    else if (s.startKind === 'garbage') costIntervalStart = 'garbage';
    else if (s.startKind === 'null') costIntervalStart = null;
    else if (s.startKind === 'number') costIntervalStart = 12345;
    let payload;
    if (s.payloadKind === 'obj') {
        payload = { costIntervalStart, costAmount: s.cost, budgetAmount: s.budget, currencyCode: s.currency };
        // JSON 往返（payload 真實來自 JSON.parse，不會有 undefined 欄位）
        payload = JSON.parse(JSON.stringify(payload));
    } else if (s.payloadKind === 'null') payload = null;
    else if (s.payloadKind === 'string') payload = 'x';
    else if (s.payloadKind === 'array') payload = [];
    else payload = 5;
    return { payload, attributes, cfg, refNow };
}

/** 獨立 oracle：unlink ⇔ 全部 fail-closed 條件同時成立。 */
function oracleUnlink({ payload, attributes, cfg, refNow }) {
    if (!cfg.budgetId || !cfg.billingAccountId) return false;
    if (cfg.disarmedUntil) {
        const until = new Date(cfg.disarmedUntil);
        if (Number.isNaN(until.getTime())) return false;
        if (refNow < until) return false;
    }
    if (!payload || typeof payload !== 'object') return false;
    if (attributes.budgetId !== cfg.budgetId) return false;
    if (attributes.billingAccountId !== cfg.billingAccountId) return false;
    const start = new Date(payload.costIntervalStart);
    if (Number.isNaN(start.getTime())) return false;
    if (oraclePacificYM(start) !== oraclePacificYM(refNow)) return false;
    const cost = Number(payload.costAmount);
    const budget = Number(payload.budgetAmount);
    return Number.isFinite(cost) && Number.isFinite(budget) && budget > 0 && cost >= budget;
}

let unlinkSeen = 0, totalSeen = 0;
const p1Holds = (s) => {
    const c = buildCase({ ...s, nowGiven: true });
    const out = decide(c.payload, c.attributes, c.cfg);
    totalSeen++;
    const exp = oracleUnlink(c);
    if (exp) unlinkSeen++;
    return (out.action === 'unlink') === exp;
};
runProp('[帳單斷線] P1 decide：action==="unlink" ⇔ 全部 fail-closed 條件同時成立（獨立 oracle 雙向對拍）', fc.property(scenarioArb, p1Holds));
// P1b：設定、訊息屬性、暫停與 payload 形狀固定放行，起始時間與金額照常變動，讓 unlink 端樣本數不依賴種子
const gatesOpenArb = scenarioArb.map(s => ({ ...s, cfgBudget: 'bud-1', cfgAcct: 'acct-1', attrBudgetSame: true, attrAcctSame: true, attrBudgetMissing: false, disarmKind: 'none', payloadKind: 'obj' }));
runProp('[帳單斷線] P1b 同 P1 的雙向對拍，限閘門全開區域（起始時間、月界與金額任意）', fc.property(gatesOpenArb, p1Holds));
// 守門：產生器必須真的產出夠多 unlink 案例（P1＋P1b 合計），否則「雙向」只剩單向、會放過「該斷線卻沒斷」
if (totalSeen > 0 && unlinkSeen / totalSeen < 0.03) {
    console.error(`  ✗ [帳單斷線] 產生器失衡：unlink 案例僅 ${unlinkSeen}/${totalSeen}`);
    process.exit(1);
}

// 手算例子：now=2026-12-10T12:00Z（太平洋 12 月），start 同月、cost 500 >= budget 500 → unlink；cost 499.99 → ignore
runProp('[帳單斷線] decide 手算例子（達標斷線、未達不動、上月訊息不動、設定缺漏不動）', fc.property(fc.constant(0), () => {
    const now = new Date('2026-12-10T12:00:00Z');
    const cfg = { budgetId: 'b', billingAccountId: 'a', now };
    const at = { budgetId: 'b', billingAccountId: 'a' };
    const p = (cost, start = '2026-12-02T08:00:00Z') => ({ costIntervalStart: start, costAmount: cost, budgetAmount: 500 });
    return decide(p(500), at, cfg).action === 'unlink'
        && decide(p(499.99), at, cfg).action === 'ignore'
        && decide(p(900, '2026-11-30T07:00:00Z'), at, cfg).action === 'ignore'
        && decide(p(900), at, { ...cfg, budgetId: '' }).action === 'ignore'
        && decide(p(900), at, { ...cfg, billingAccountId: undefined }).action === 'ignore';
}), { numRuns: 1 });

runProp('[帳單斷線] P2 decide：正式可達定義域的任意輸入一律回傳 {action, reason}，不拋例外', fc.property(
    fc.json().map(s => JSON.parse(s)),
    fc.dictionary(fc.string(), fc.string()),
    fc.record({
        budgetId: fc.option(fc.string(), { nil: undefined }),
        billingAccountId: fc.option(fc.string(), { nil: undefined }),
        disarmedUntil: fc.option(fc.string(), { nil: undefined }),
        now: fc.option(fc.date({ noInvalidDate: true }), { nil: undefined }),
    }),
    (payload, attributes, cfg) => {
        const out = decide(payload, attributes, cfg);
        return out && (out.action === 'unlink' || out.action === 'ignore') && typeof out.reason === 'string';
    }));

// P4：其他欄位固定時，cost 增加不會把 unlink 變 ignore（僅限有限數值）
runProp('[帳單斷線] P4 單調性：cost 增加不把 unlink 變 ignore（有限數值）', fc.property(
    scenarioArb, fc.double({ min: 0, max: 2000, noNaN: true, noDefaultInfinity: true }), fc.double({ min: 0, max: 2000, noNaN: true, noDefaultInfinity: true }),
    (s, a, b) => {
        const [c1, c2] = a <= b ? [a, b] : [b, a];
        if (!(Number.isFinite(c1) && Number.isFinite(c2) && c1 <= c2)) return true;
        const base = buildCase({ ...s, nowGiven: true, payloadKind: 'obj', startKind: 'near', startShiftH: 0, disarmKind: 'none', cfgBudget: 'bud-1', cfgAcct: 'acct-1', attrBudgetSame: true, attrAcctSame: true, attrBudgetMissing: false });
        const mk = (c) => decide({ ...base.payload, costAmount: c, budgetAmount: 300 }, base.attributes, base.cfg).action;
        return !(mk(c1) === 'unlink' && mk(c2) !== 'unlink');
    }));

runProp('[帳單斷線] P3 isArmed：只有 trim 後不分大小寫等於 "false" 才為真（字串域與 undefined／null）', fc.property(
    fc.oneof(fc.string(), fc.constantFrom('false', 'FALSE', ' False ', 'false\n', '\tfalse', 'fals', 'true', '0', 'no', 'false false', '', ' ')),
    (s) => isArmed(s) === /^\s*false\s*$/i.test(s)
        && isArmed(undefined) === false && isArmed(null) === false), { numRuns: 400 });

/* ════════════════════════════════════════════════════════════════
 * [舊資料遷移]、[遷移去重]舊資料遷移
 * ════════════════════════════════════════════════════════════════ */

const keyOf = (r) => [r.date || '', r.period || '', r.className || '', r.originalTeacher || '', r.substituteTeacher || r.swapTeacher || ''].join('|');

/** 記憶體 mock：既有紀錄與名冊「只從伺服器版函式」回傳；讀取失敗劇本由 failScript 控制。 */
function installMocks({ existing = [], fsLegacy = null, lsLegacy = null, failScript = [] } = {}) {
    const records = existing.map(r => ({ ...r }));
    const stats = { writes: 0, serverReads: 0 };
    let readNo = 0;
    const dataSvc = {
        async listTeachersFromServer() { return []; },
        async listAllSubstituteRecordsForClear() {
            stats.serverReads++;
            const failThis = failScript[readNo++] === true;
            if (failThis) throw new Error('offline: server unreachable');
            return records.map(r => ({ ...r }));
        },
        async createSubstituteRecord(rec) { stats.writes++; records.push({ recordId: `rec_${stats.writes}`, ...rec }); return rec; },
    };
    migration.__testHooks.dataSvc = dataSvc;
    migration.__testHooks.logger = { async log() {} };
    migration.__testHooks.roleSvc = { isDirector: () => true, getCurrentIdentity: () => ({ uid: 'u1', role: 'director' }) };
    migration.__testHooks.serverRead = { attempts: 3, delayMs: 0 };
    migration.__testHooks.readFirestoreLegacy = async () => fsLegacy;
    migration.__testHooks.readLocalStorageLegacy = () => lsLegacy;
    return { records, stats, setLegacy(fs_, ls_) { fsLegacy = fs_; lsLegacy = ls_; migration.__testHooks.readFirestoreLegacy = async () => fsLegacy; migration.__testHooks.readLocalStorageLegacy = () => lsLegacy; } };
}

const legacyRecArb = fc.record({
    date: fc.constantFrom('2026-05-04', '2026-05-05', '2026-09-01'),
    period: fc.constantFrom('第一節', '第二節', '第三節'),
    className: fc.constantFrom('701', '702'),
    originalTeacher: fc.constantFrom('甲師', '乙師', '丙師'),
    substituteTeacher: fc.constantFrom('丁師', '戊師', ''),
    swapTeacher: fc.constantFrom('', '己師'),
    type: fc.constantFrom('代課', '調課'),
});
const legacyListArb = fc.array(legacyRecArb, { maxLength: 8 });
const mkSrc = (list) => (list.length ? { substituteRecords: list.map(r => ({ ...r })), lastModified: '2026-06-01T00:00:00.000Z' } : null);
const distinctKeys = (...lists) => new Set(lists.flat().map(keyOf));
const storedKeys = (records) => new Set(records.map(r => (r.migratedFrom && r.migratedFrom.legacyKey) || keyOf(r)));

await runPropAsync('[舊資料遷移] P1 遷移後鍵集合涵蓋 Firestore 與 localStorage 兩來源鍵的聯集（且不多不少、不重複）', fc.asyncProperty(legacyListArb, legacyListArb, async (fsList, lsList) => {
    const m = installMocks({ fsLegacy: mkSrc(fsList), lsLegacy: mkSrc(lsList) });
    await migration.migrateLegacyRecords({});
    const want = distinctKeys(fsList, lsList);
    const got = storedKeys(m.records);
    return got.size === m.records.length                       // 無重複寫入
        && [...want].every(k => got.has(k)) && [...got].every(k => want.has(k));
}));

await runPropAsync('[舊資料遷移] P2 冪等：連續遷移兩次，第二次 created===0 且總筆數不變', fc.asyncProperty(legacyListArb, legacyListArb, async (fsList, lsList) => {
    const m = installMocks({ fsLegacy: mkSrc(fsList), lsLegacy: mkSrc(lsList) });
    await migration.migrateLegacyRecords({});
    const n1 = m.records.length;
    const r2 = await migration.migrateLegacyRecords({});
    return r2.created === 0 && m.records.length === n1;
}));

await runPropAsync('[舊資料遷移] P3 兩來源內容互換，遷移出的鍵集合相同', fc.asyncProperty(legacyListArb, legacyListArb, async (a, b) => {
    const m1 = installMocks({ fsLegacy: mkSrc(a), lsLegacy: mkSrc(b) });
    await migration.migrateLegacyRecords({});
    const k1 = [...storedKeys(m1.records)].sort();
    const m2 = installMocks({ fsLegacy: mkSrc(b), lsLegacy: mkSrc(a) });
    await migration.migrateLegacyRecords({});
    const k2 = [...storedKeys(m2.records)].sort();
    return same(k1, k2);
}));

await runPropAsync('[舊資料遷移] P4 偵測：兩來源皆空 ⇒ source===null；單一來源 ⇒ 該來源；兩者皆有 ⇒ "both" 且筆數相加', fc.asyncProperty(legacyListArb, legacyListArb, async (a, b) => {
    installMocks({ fsLegacy: mkSrc(a), lsLegacy: mkSrc(b) });
    const st = await migration.detectLegacyData();
    if (!a.length && !b.length) return st.source === null && st.count === 0 && st.sources.length === 0;
    if (a.length && !b.length) return st.source === 'firestore' && st.count === a.length;
    if (!a.length && b.length) return st.source === 'localStorage' && st.count === b.length;
    return st.source === 'both' && st.count === a.length + b.length && st.sources.length === 2;
}));

// [遷移去重]：讀伺服器的失敗劇本。attempts=3：前 3 次嘗試全失敗才中止（讀取各自獨立重試；既有紀錄讀取的呼叫序即 failScript 索引）
await runPropAsync('[遷移去重] P1/P2 讀伺服器失敗序列：前 3 次全失敗 ⇒ 中止且寫入 0 筆；否則結果與不曾失敗相同', fc.asyncProperty(
    legacyListArb.filter(l => l.length > 0), fc.array(fc.boolean(), { minLength: 1, maxLength: 5 }),
    async (legacy, script) => {
        const aborts = script.length >= 3 && script[0] && script[1] && script[2];
        const m = installMocks({ fsLegacy: mkSrc(legacy), failScript: script });
        let threw = false;
        try { await migration.migrateLegacyRecords({}); } catch (_) { threw = true; }
        if (aborts) return threw && m.stats.writes === 0;
        const clean = installMocks({ fsLegacy: mkSrc(legacy) });
        await migration.migrateLegacyRecords({});
        return !threw && same([...storedKeys(m.records)].sort(), [...storedKeys(clean.records)].sort()) && m.records.length === clean.records.length;
    }));

await runPropAsync('[遷移去重] P3 以伺服器 existing 為準：已存在的鍵絕不重複寫入，created === 不在 existing 的相異鍵數', fc.asyncProperty(
    legacyListArb, legacyListArb, async (legacy, existing) => {
        const m = installMocks({ existing, fsLegacy: mkSrc(legacy) });
        const before = m.records.length;
        const res = await migration.migrateLegacyRecords({});
        if (!legacy.length) return res.created === 0 && m.records.length === before;
        const exKeys = new Set(existing.map(keyOf));
        const fresh = [...distinctKeys(legacy)].filter(k => !exKeys.has(k));
        const written = m.records.slice(before);
        return res.created === fresh.length && written.length === fresh.length
            && written.every(r => !exKeys.has(r.migratedFrom.legacyKey))
            && res.skipped === legacy.length - fresh.length;
    }));

/* ════════════════════════════════════════════════════════════════
 * [資料遺失防護]課表寫入守門、匯入預覽差異、雲端備份
 * ════════════════════════════════════════════════════════════════ */

const itemsArb = (max) => fc.array(fc.constantFrom('x', 'y', 'z'), { maxLength: max });
const schedDocArb = fc.record({
    scheduleData: itemsArb(3), teachers: itemsArb(2), classes: itemsArb(2),
    version: fc.constantFrom(undefined, 0, 1, 2, 5),
    updatedAt: fc.constantFrom(undefined, 't1', 't2'),
});
const maybeDocArb = fc.option(schedDocArb, { nil: null });
const expectedArb = fc.oneof(
    fc.constant(undefined), fc.constant(null),
    fc.record({ version: fc.constantFrom(undefined, 0, 1, 2, 5), updatedAt: fc.constantFrom(undefined, null, 't1', 't2') }),
);

runProp('[資料遺失防護] P1 checkScheduleWrite：與獨立 oracle 逐一致（空覆寫必擋、版本不符必擋、通過後版本 +1）', fc.property(
    maybeDocArb, schedDocArb, expectedArb, fc.boolean(),
    (existing, incoming, expected, allowEmpty) => {
        const out = checkScheduleWrite({ existing, incoming, expected, allowEmpty });
        const exists = !!existing;
        const curV = exists && Number(existing.version) > 0 ? Math.floor(Number(existing.version)) : 0;
        const curStamp = exists ? (existing.updatedAt || null) : null;
        let conflict = false;
        if (expected === null) conflict = exists;
        else if (expected !== undefined) conflict = !exists || Number(expected.version || 0) !== curV || (expected.updatedAt || null) !== curStamp;
        const isEmpty = (d) => !d || (d.scheduleData.length === 0 && d.teachers.length === 0 && d.classes.length === 0);
        const emptyOver = !allowEmpty && isEmpty(incoming) && !isEmpty(existing);
        if (conflict) return out.ok === false && out.reason === 'conflict';
        if (emptyOver) return out.ok === false && out.reason === 'empty-overwrite';
        return out.ok === true && nextScheduleVersion(existing) === curV + 1;
    }));

runProp('[資料遺失防護] P1b 以 expectedFromDoc 取得的前置條件寫回同一份快照必通過；文件被他人更新（版本或時戳變）必擋', fc.property(
    schedDocArb, fc.constantFrom('version', 'stamp'),
    (doc, what) => {
        const exp = expectedFromDoc(doc);
        const nonEmptyIncoming = { scheduleData: ['x'], teachers: [], classes: [] };
        const okSame = checkScheduleWrite({ existing: doc, incoming: nonEmptyIncoming, expected: exp }).ok === true;
        const changed = what === 'version' ? { ...doc, version: (scheduleVersionOf(doc).version) + 1 } : { ...doc, updatedAt: (doc.updatedAt || '') + '!' };
        const blocked = checkScheduleWrite({ existing: changed, incoming: nonEmptyIncoming, expected: exp });
        return okSame && blocked.ok === false && blocked.reason === 'conflict';
    }));

const snapArb = fc.record({
    scheduleData: fc.array(fc.record({ c: fc.constantFrom('a', 'b', 'c'), p: fc.integer({ min: 1, max: 3 }) }), { maxLength: 4 }),
    teachers: fc.array(fc.oneof(fc.constantFrom('甲', '乙', '丙', '丁'), fc.record({ name: fc.constantFrom('甲', '乙', '丙', '丁') })), { maxLength: 4 }),
    classes: fc.array(fc.constantFrom('701', '702', '703'), { maxLength: 3 }),
});
const snapIsEmpty = (s) => s.scheduleData.length === 0 && s.teachers.length === 0 && s.classes.length === 0;

runProp('[資料遺失防護] P2b diffScheduleSnapshots：課程相同但教師或班級名單不同 ⇒ identical===false 且差異被列出', fc.property(
    snapArb.filter(a => !snapIsEmpty(a)), fc.constantFrom('teachers', 'classes'), (a, which) => {
        const b = { ...a, [which]: [...a[which], '新增名單']  };
        const d = diffScheduleSnapshots(a, b);
        return d.identical === false && d[which].added.includes('新增名單') && diffScheduleSnapshots(b, a)[which].removed.includes('新增名單');
    }));

runProp('[資料遺失防護] P2 diffScheduleSnapshots：diff(a,a).identical 當且僅當 a 非空；diff(a,b) 與 diff(b,a) 的 added／removed 互換、delta 反號', fc.property(
    snapArb, snapArb, (a, b) => {
        const aa = diffScheduleSnapshots(a, a);
        const ab = diffScheduleSnapshots(a, b);
        const ba = diffScheduleSnapshots(b, a);
        return aa.identical === !snapIsEmpty(a)
            && same(ab.teachers.added, ba.teachers.removed) && same(ab.teachers.removed, ba.teachers.added)
            && same(ab.classes.added, ba.classes.removed) && same(ab.classes.removed, ba.classes.added)
            && ab.entries.delta === -ba.entries.delta
            && ab.oldEmpty === ba.newEmpty && ab.newEmpty === ba.oldEmpty
            && (!ab.identical || (ab.teachers.added.length === 0 && ab.teachers.removed.length === 0 && ab.classes.added.length === 0 && ab.classes.removed.length === 0));
    }));

// ── 備份 ──
const strArb = fc.string({ unit: 'binary', maxLength: 8 });
const dataArb = fc.record({ name: strArb, email: fc.option(strArb, { nil: null }), n: fc.integer({ min: -5, max: 5 }), flag: fc.boolean(), nested: fc.record({ k: strArb }) });
const idsArb = (max) => fc.uniqueArray(fc.stringMatching(/^[a-z0-9_]{1,6}$/), { maxLength: max });
const withData = (ids, extra = {}) => fc.tuple(...ids.map(() => dataArb)).map(ds => ids.map((id, i) => ({ id, data: ds[i], ...extra })));
const sectionsArb = fc.record({
    tIds: idsArb(3), sIds: idsArb(3), rIds: idsArb(3), pIds: idsArb(2),
    withPrivate: fc.boolean(), hasMain: fc.boolean(), hasSettle: fc.boolean(), hasGrade9: fc.boolean(),
    cur: fc.constantFrom('115-1', '115-2'),
}).chain(g => fc.record({
    teachers: withData(g.tIds),
    schedules: withData(g.sIds),
    substituteRecords: withData(g.rIds).chain(rs => fc.tuple(...rs.map(() => fc.option(dataArb, { nil: null }))).map(ps => rs.map((r, i) => ({ ...r, private: g.withPrivate ? ps[i] : null })))),
    pendingRequests: withData(g.pIds).map(rs => rs.map(r => ({ ...r, private: null }))),
    config: fc.record({ main: fc.constant(g.hasMain ? { currentSemester: g.cur } : null), settlement: fc.constant(g.hasSettle ? { base: 1 } : null), grade9: fc.constant(g.hasGrade9 ? { x: 1 } : null) }),
}));

const SECTION_KEYS = ['config', 'teachers', 'schedules', 'scheduleImports', 'substituteRecords', 'pendingRequests'];

await runPropAsync('[資料遺失防護] P3 備份往返：build → serialize → parseAndValidate 還原出的各區段逐欄等於原區段', fc.asyncProperty(sectionsArb, async (sections) => {
    const backup = await buildBackupFile({ schoolId: 'sch1', sections });
    const res = await parseAndValidateBackupText(serializeBackup(backup), { schoolId: 'sch1' });
    if (!res.ok) return false;
    const want = normalizeSections(sections);
    return SECTION_KEYS.every(k => same(res.backup[k], JSON.parse(JSON.stringify(want[k]))));
}), { heavy: true });

await runPropAsync('[資料遺失防護] P3b 備份不屬於本校 ⇒ 驗證一律失敗（避免把別校資料寫進這所學校）', fc.asyncProperty(sectionsArb, async (sections) => {
    const backup = await buildBackupFile({ schoolId: 'sch1', sections });
    const res = await parseAndValidateBackupText(serializeBackup(backup), { schoolId: 'sch2' });
    return res.ok === false;
}), { heavy: true });

/** 蒐集 sections 子樹內所有可竄改的葉節點路徑（字串、數字、布林）。 */
function leafPaths(obj) {
    const out = [];
    const walk = (v, path) => {
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out.push(path);
        else if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...path, i]));
        else if (v && typeof v === 'object') Object.keys(v).forEach(k => walk(v[k], [...path, k]));
    };
    for (const k of SECTION_KEYS) walk(obj[k], [k]);
    return out;
}
function tamper(obj, path) {
    let cur = obj;
    for (let i = 0; i < path.length - 1; i++) cur = cur[path[i]];
    const k = path[path.length - 1];
    const v = cur[k];
    cur[k] = typeof v === 'string' ? v + 'x' : typeof v === 'number' ? v + 1 : !v;
}

await runPropAsync('[資料遺失防護] P4 竄改任一區段內的任一葉節點 ⇒ 驗證失敗（檢查碼不符）', fc.asyncProperty(sectionsArb, fc.nat(), async (sections, pick) => {
    const backup = await buildBackupFile({ schoolId: 'sch1', sections });
    const parsed = JSON.parse(serializeBackup(backup));
    const paths = leafPaths(parsed);
    if (paths.length === 0) return true;
    tamper(parsed, paths[pick % paths.length]);
    const res = await parseAndValidateBackupText(JSON.stringify(parsed), { schoolId: 'sch1' });
    return res.ok === false;
}), { heavy: true });

await runPropAsync('[資料遺失防護] P3c planRestore：空雲端 ⇒ 全部教師補回、課表僅目前學期可建立；已還原狀態再計畫 ⇒ 無任何待建立項目', fc.asyncProperty(sectionsArb, async (sections) => {
    const b = normalizeSections(sections);
    const cur = (b.config.main && b.config.main.currentSemester) || '115-1';
    const emptyCloud = cloudStateFromSections({});
    const plan0 = planRestore({ backup: b, cloud: emptyCloud, currentSemesterId: cur });
    const allTeachers = same([...plan0.teachers.create].sort(), b.teachers.map(t => t.id).sort());
    const schedOk = plan0.schedules.every(s => (s.semesterId === cur ? s.action === 'create' : s.action === 'blocked-historical'));
    // 已還原：雲端狀態 = 備份內容
    const restored = cloudStateFromSections(b);
    const plan1 = planRestore({ backup: b, cloud: restored, currentSemesterId: cur });
    const nothing = plan1.teachers.create.length === 0 && plan1.records.create.length === 0
        && plan1.schedules.every(s => s.action === 'same')
        && ['none', 'same'].includes(plan1.config.settlement) && ['none', 'same'].includes(plan1.config.grade9);
    return allTeachers && schedOk && nothing;
}), { heavy: true });

// ── P3c 紀錄還原：獨立 spec oracle（不呼叫 classifyRecordForRestore，日期與學期運算自行手算）──
const STD_SEM = /^[0-9]{2,3}-[12]$/;
const ordOf = (sid) => { const [y, s] = sid.split('-').map(Number); return y * 2 + (s - 1); };
const sidOfOrd = (o) => `${Math.floor(o / 2)}-${(o % 2) + 1}`;
const shiftSid = (sid, k) => sidOfOrd(ordOf(sid) + k);
/** 西元日期字串 → 學期 id；非真實日期回 null（8 月～翌年 1 月為上學期，2～7 月為下學期）。 */
function oracleSemOfDate(d) {
    const m = typeof d === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(d) : null;
    if (!m) return null;
    const y = +m[1], mo = +m[2], dd = +m[3];
    const dim = [31, (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (mo < 1 || mo > 12 || dd < 1 || dd > dim[mo - 1]) return null;
    return mo >= 8 ? `${y - 1911}-1` : mo === 1 ? `${y - 1912}-1` : `${y - 1912}-2`;
}
/** 單筆紀錄的預期分類。回傳 { kind, to? }。 */
function oracleRecord(data, cur, archived) {
    const sid = data.semesterId;
    if (typeof sid !== 'string' || sid === '') return { kind: 'noSemester' };
    if (sid === cur) {
        if (!STD_SEM.test(cur)) return { kind: 'create' };
        const to = oracleSemOfDate(data.date);
        if (to === sid) return { kind: 'create' };
        if (to === null) return { kind: 'mismatchSkipped' };
        const diff = ordOf(to) - ordOf(cur);
        if (diff === 1 || (diff === -1 && Array.isArray(archived) && !archived.includes(to))) return { kind: 'relabel', to };
        return { kind: 'mismatchSkipped' };
    }
    if (data.isLegacy === true && data.migratedFrom) return { kind: 'create' };
    return { kind: 'historical' };
}
/** 目標學期內的日期（含學期首末日邊界）。 */
function dateInSem(sid) {
    if (!STD_SEM.test(sid)) return fc.constantFrom('2026-03-03', '2026-09-09');
    const [y, s] = sid.split('-').map(Number);
    const d2 = fc.integer({ min: 1, max: 28 }).map(n => String(n).padStart(2, '0'));
    if (s === 1) {
        return fc.oneof(
            fc.tuple(fc.integer({ min: 8, max: 12 }), d2).map(([mo, d]) => `${y + 1911}-${String(mo).padStart(2, '0')}-${d}`),
            d2.map(d => `${y + 1912}-01-${d}`),
            fc.constantFrom(`${y + 1911}-08-01`, `${y + 1912}-01-31`));
    }
    return fc.oneof(
        fc.tuple(fc.integer({ min: 2, max: 7 }), d2).map(([mo, d]) => `${y + 1912}-${String(mo).padStart(2, '0')}-${d}`),
        fc.constantFrom(`${y + 1912}-02-01`, `${y + 1912}-07-31`));
}
const stdCurArb = fc.tuple(fc.integer({ min: 100, max: 130 }), fc.constantFrom(1, 2)).map(([y, s]) => `${y}-${s}`);
const curArb = fc.oneof({ weight: 19, arbitrary: stdCurArb }, { weight: 1, arbitrary: fc.constantFrom('s1', 'abc', '1000-1') });
const badDateArb = fc.constantFrom(undefined, '', null, '2027-02-31', '2026-13-01', '2027-00-10', 'abc', 20270101, '2027-2-3');
const noSidArb = fc.constantFrom(undefined, '', null, 123, {});
/** 八種分支（等權重）：每種各產生一筆紀錄內容（不含 id）。 */
function recordDataArb(cur) {
    const withDate = (sid, dateArb, extra = {}) => dateArb.map(date => {
        const o = { semesterId: sid, ...extra };
        if (date !== undefined) o.date = date;
        return o;
    });
    const std = STD_SEM.test(cur);
    const offDate = (ks) => fc.constantFrom(...ks).chain(k => dateInSem(std ? shiftSid(cur, k) : cur));
    const otherSid = std ? fc.constantFrom(-5, -3, -1, 1, 3, 5).map(k => shiftSid(cur, k)) : fc.constantFrom('x1-1', 'abc');
    return fc.oneof(
        withDate(cur, dateInSem(cur)),                                           // 1 目前學期、日期落在目前學期
        withDate(cur, offDate([1])),                                             // 2 日期落在下一學期
        withDate(cur, offDate([-1])),                                            // 3 日期落在上一學期
        withDate(cur, offDate([-4, -3, -2, 2, 3, 4])),                           // 4 日期相差 2 學期以上
        withDate(cur, badDateArb),                                               // 5 日期缺漏或非真實日期
        fc.tuple(otherSid, dateInSem(cur), fc.constantFrom('v1-a', 'legacy', 'x')).map(([sid, date, mf]) => ({ semesterId: sid, date, isLegacy: true, migratedFrom: mf })),   // 6 V1 遷移豁免
        fc.tuple(otherSid, dateInSem(cur), fc.constantFrom(
            { isLegacy: true }, { isLegacy: true, migratedFrom: '' }, { isLegacy: true, migratedFrom: null },
            { isLegacy: false, migratedFrom: 'v1-a' }, { isLegacy: 'true', migratedFrom: 'v1-a' }, { migratedFrom: 'v1-a' }, {},
        )).map(([sid, date, ex]) => ({ semesterId: sid, date, ...ex })),         // 7 非豁免（含相鄰學期標記）
        fc.tuple(noSidArb, dateInSem(cur)).map(([sid, date]) => {                // 8 缺學期
            const o = { date };
            if (sid !== undefined) o.semesterId = sid;
            return o;
        }),
    );
}
const archivedArb = (cur) => fc.constantFrom(undefined, [], STD_SEM.test(cur) ? [shiftSid(cur, -1)] : ['x']);
const restoreCaseArb = curArb.chain(cur => fc.record({
    cur: fc.constant(cur),
    archived: archivedArb(cur),
    recs: fc.array(recordDataArb(cur), { minLength: 1, maxLength: 8 }),
    existsMask: fc.array(fc.boolean(), { minLength: 8, maxLength: 8 }),
}));
const tally = { create: 0, relabel: 0, mismatchSkipped: 0, historical: 0, noSemester: 0, exists: 0 };
const tallyRuns = { n: 0 };
const mkBackup = (recs) => ({ substituteRecords: recs.map((data, i) => ({ id: `rec${i}`, data, private: null })) });
const mkCloud = (recordIds, archived) => {
    const c = { ...cloudStateFromSections({}), recordIds };
    if (archived !== undefined) c.archivedSemesterIds = archived;
    return c;
};

await runPropAsync('[資料遺失防護] P3c 紀錄還原（空雲端）：plan.records 與獨立 oracle 逐筆一致，且分割守恆', fc.asyncProperty(restoreCaseArb, async ({ cur, archived, recs }) => {
    const plan = planRestore({ backup: mkBackup(recs), cloud: mkCloud([], archived), currentSemesterId: cur });
    const exp = { create: [], relabel: {}, historical: 0, noSemester: 0, mismatch: 0, mismatchSkipped: 0 };
    recs.forEach((data, i) => {
        const id = `rec${i}`;
        const r = oracleRecord(data, cur, archived);
        tallyRuns.n++;
        if (r.kind === 'create') { exp.create.push(id); tally.create++; }
        else if (r.kind === 'relabel') { exp.create.push(id); exp.relabel[id] = r.to; exp.mismatch++; tally.relabel++; }
        else if (r.kind === 'mismatchSkipped') { exp.mismatch++; exp.mismatchSkipped++; tally.mismatchSkipped++; }
        else if (r.kind === 'historical') { exp.historical++; tally.historical++; }
        else { exp.noSemester++; tally.noSemester++; }
    });
    const R = plan.records;
    if (!same(R.create, exp.create) || !same(R.relabel, exp.relabel)) return false;
    if (R.historical !== exp.historical || R.noSemester !== exp.noSemester || R.mismatch !== exp.mismatch || R.mismatchSkipped !== exp.mismatchSkipped || R.exists !== 0) return false;
    // 分割守恆
    if (R.exists + R.create.length + R.mismatchSkipped + R.historical + R.noSemester !== recs.length) return false;
    if (Object.keys(R.relabel).length + R.mismatchSkipped !== R.mismatch) return false;
    return Object.keys(R.relabel).every(k => R.create.includes(k));
}), { heavy: true });

await runPropAsync('[資料遺失防護] P3c 紀錄還原（部分已在雲端）：已存在者優先略過，其餘與空雲端的分類一致', fc.asyncProperty(restoreCaseArb, async ({ cur, archived, recs, existsMask }) => {
    const ids = recs.map((_, i) => `rec${i}`);
    const inCloud = ids.filter((_, i) => existsMask[i]);
    const full = planRestore({ backup: mkBackup(recs), cloud: mkCloud([], archived), currentSemesterId: cur }).records;
    const part = planRestore({ backup: mkBackup(recs), cloud: mkCloud(inCloud, archived), currentSemesterId: cur }).records;
    const wantCreate = full.create.filter(id => !inCloud.includes(id));
    tally.exists += inCloud.length;
    return part.exists === inCloud.length && same(part.create, wantCreate)
        && same(part.relabel, Object.fromEntries(Object.entries(full.relabel).filter(([k]) => !inCloud.includes(k))))
        && part.exists + part.create.length + part.mismatchSkipped + part.historical + part.noSemester === recs.length;
}), { heavy: true });

await runPropAsync('[資料遺失防護] P3c 紀錄還原冪等：把實際寫入的紀錄放進雲端後再計畫 ⇒ 無待建立、無改標；未還原者分類不變', fc.asyncProperty(restoreCaseArb, async ({ cur, archived, recs }) => {
    const backup = mkBackup(recs);
    const plan0 = planRestore({ backup, cloud: mkCloud([], archived), currentSemesterId: cur }).records;
    const plan1 = planRestore({ backup, cloud: mkCloud(plan0.create, archived), currentSemesterId: cur }).records;
    return plan1.create.length === 0 && Object.keys(plan1.relabel).length === 0
        && plan1.exists === plan0.create.length
        && plan1.historical === plan0.historical && plan1.noSemester === plan0.noSemester
        && plan1.mismatch === plan0.mismatchSkipped && plan1.mismatchSkipped === plan0.mismatchSkipped;
}), { heavy: true });

runProp('[資料遺失防護] P3c 防空洞：各分支（ok／relabel／mismatchSkipped／historical／noSemester）都有足量命中', fc.property(fc.constant(0), () => {
    const floor = tallyRuns.n >= 400 ? 10 : 1;
    const low = ['create', 'relabel', 'mismatchSkipped', 'historical', 'noSemester', 'exists'].filter(k => tally[k] < floor);
    if (low.length) console.error('    命中不足：' + low.map(k => `${k}=${tally[k]}`).join('、'));
    return low.length === 0;
}), { numRuns: 1 });

runProp('[資料遺失防護] P5 pickTeacherFields：只保留白名單欄位、白名單內的值不變、undefined 不輸出', fc.property(
    fc.dictionary(fc.constantFrom(...TEACHER_RESTORE_FIELDS, 'foo', 'uid', 'isAdmin', 'authUid', 'x'), fc.oneof(strArb, fc.integer(), fc.constant(undefined), fc.constant(null))),
    (data) => {
        const out = pickTeacherFields(data);
        const keysOk = Object.keys(out).every(k => TEACHER_RESTORE_FIELDS.includes(k));
        const valuesOk = Object.keys(data).every(k => !TEACHER_RESTORE_FIELDS.includes(k) || data[k] === undefined || out[k] === data[k]);
        return keysOk && valuesOk;
    }));

finish();
