/**
 * 屬性測試：核准職務分離、調課淨結果、V2 轉址、管理腳本旗標護欄
 *
 * 對應歷史 bug：
 *   [職務分離]  核准者不可核准自己發起的申請（前端 approvalPolicy 與 rules isOwnRequestBlocked 對拍）
 *   [調課淨結果]     多重調課改以整批「淨結果」產生調課單（pdfGenerator.computeSwapNetMoves）
 *   [V2轉址]     V2 轉址與 envDetector.isV2Enabled 判斷一致、轉址保留路徑／參數／hash
 *   [管理腳本旗標]     管理腳本預設 dry-run、--dry-run 恆勝出
 *   [管理腳本旗標]     部署腳本未知參數安全閘、部署需 --confirm=<專案>
 *
 * ── 腳本安全測試的白名單與禁用清單（必讀）──
 *   僅准呼叫 scripts/lib/script-safety.js 的：parseWriteMode、findUnknownFlags、parseDeployArgs、resolveOperatorAccount
 *   （必傳合成 env 物件，嚴禁傳 process.env）、resolveDirectorEmail、isValidAccount、evaluateGitState、isLocalEmulatorHost、
 *   resolveTarget（傳合成 env），以及 scripts/lib/cli-args.js 的 parseAdminArgs、parseInhuArgs。
 *   嚴禁呼叫 gcloudAccessToken、getAccessToken、readGitState（會執行 gcloud／git 子行程）；本檔連名稱都不 import。
 *
 * 通過只代表「已測試未見失敗案例」，不代表已證明。
 * 執行：node test/prop/prop-authz-misc.mjs
 */
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { fc, runProp, finish } from '../helpers/prop-harness.mjs';
import { checkApprovalSeparation, isSelfOnlyRequest } from '../../src/js/modules/v2/approvalPolicy.js';
import { PDFGenerator } from '../../src/js/modules/pdfGenerator.js';
import { isV2Enabled } from '../../src/js/modules/v2/envDetector.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
// 只取白名單內的函式（刻意不解構 gcloudAccessToken／getAccessToken／readGitState）
const safety = require('../../scripts/lib/script-safety.js');
const { parseWriteMode, findUnknownFlags, parseDeployArgs, resolveOperatorAccount, resolveDirectorEmail, isValidAccount, evaluateGitState, isLocalEmulatorHost, resolveTarget, ACCOUNT_RE } = safety;
const { parseAdminArgs, parseInhuArgs } = require('../../scripts/lib/cli-args.js');

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* ════════════════════════════════════════════════════════════════
 * [職務分離]：前端 checkApprovalSeparation vs. rules isOwnRequestBlocked 的獨立 JS oracle
 * 定義域：initiatedBy 為非空字串（缺值／空字串另有前端專屬規則，見 test/test-p9-authz.mjs 約 :58-64 的獨立斷言）
 * ════════════════════════════════════════════════════════════════ */
// rules（firestore.rules isSelfOnlyRequest／isOwnRequestBlocked）逐字翻成 JS
function rulesSelfOnly(od, id) {
    const g = (k, d) => (Object.prototype.hasOwnProperty.call(od, k) && od[k] !== undefined ? od[k] : d);
    const inList = (v) => v === null || v === id;
    return g('isSelfSwap', false) === true
        && g('originalTeacherId', null) === id
        && inList(g('swapTeacherId', null))
        && inList(g('substituteTeacherId', null))
        && g('pendingConsentTeacherIds', []).length === 0
        && inList(g('requiredApproverId', null));
}
function rulesBlocked(od, uid, me) {
    const ini = od.initiatedBy;
    return (ini === uid || ini === me) && !rulesSelfOnly(od, ini);
}

const UID = 'uidA', TID = 'tchA';
const idField = fc.constantFrom(undefined, null, TID, UID, 'other');
const iniArb = fc.constantFrom(UID, TID, 'other', 'other2');
const reqArb = fc.record({
    initiatedBy: iniArb,
    isSelfSwap: fc.constantFrom(true, false, undefined),
    originalTeacherId: fc.constantFrom(UID, TID, 'other', undefined, null),
    swapTeacherId: idField, substituteTeacherId: idField, requiredApproverId: idField,
    pendingConsentTeacherIds: fc.array(fc.constantFrom('c1', 'c2'), { maxLength: 2 }),
}, { requiredKeys: ['initiatedBy'] });
const identityArb = fc.record({
    uid: fc.constant(UID), teacherId: fc.constantFrom(TID, null, undefined, ''), isPlatformAdmin: fc.boolean(),
});

runProp('[職務分離] checkApprovalSeparation.ok 與 rules !isOwnRequestBlocked 逐一致（initiatedBy 為非空字串的全定義域）', fc.property(reqArb, identityArb, (req, identity) => {
    const me = identity.teacherId || '';
    const frontOk = checkApprovalSeparation(req, identity).ok;
    return frontOk === !rulesBlocked(req, identity.uid, me);
}), { numRuns: 400 });

// 手算例子：自己（teacherId）發起、非自我調課 → 擋；自我調課且只牽涉本人 → 放行；他人發起 → 放行
runProp('[職務分離] 職務分離手算例子', fc.property(fc.constant(0), () => {
    const id = { uid: 'u', teacherId: 't' };
    return checkApprovalSeparation({ initiatedBy: 't', isSelfSwap: false, originalTeacherId: 't' }, id).ok === false
        && checkApprovalSeparation({ initiatedBy: 'u', isSelfSwap: false }, id).ok === false
        && checkApprovalSeparation({ initiatedBy: 't', isSelfSwap: true, originalTeacherId: 't', pendingConsentTeacherIds: [] }, id).ok === true
        && checkApprovalSeparation({ initiatedBy: 't', isSelfSwap: true, originalTeacherId: 't', pendingConsentTeacherIds: ['x'] }, id).ok === false
        && checkApprovalSeparation({ initiatedBy: 'zzz' }, id).ok === true;
}), { numRuns: 1 });

// 偏向「自我調課且發起者為原任課教師」的區域，讓 isSelfOnly 各條件（swap／substitute／同意名單／核准對象）都有機會是唯一的破壞者
const selfishArb = iniArb.chain(ini => fc.record({
    initiatedBy: fc.constant(ini), isSelfSwap: fc.constantFrom(true, true, true, false),
    originalTeacherId: fc.constantFrom(ini, ini, ini, 'other'),
    swapTeacherId: fc.constantFrom(undefined, null, ini, ini, 'other'), substituteTeacherId: fc.constantFrom(undefined, null, ini, ini, 'other'),
    requiredApproverId: fc.constantFrom(undefined, null, ini, ini, 'other'),
    pendingConsentTeacherIds: fc.constantFrom([], [], [], ['c1']),
}, { requiredKeys: ['initiatedBy'] }));
runProp('[職務分離] 自我調課區域：checkApprovalSeparation 與 rules oracle 逐一致', fc.property(selfishArb, fc.constantFrom(TID, null), (req, tid) =>
    checkApprovalSeparation(req, { uid: UID, teacherId: tid }).ok === !rulesBlocked(req, UID, tid || '') ));
runProp('[職務分離] isSelfOnlyRequest 與 rules 版對拍；其他人發起的申請任何身分都不被職務分離擋住', fc.property(reqArb, iniArb, (req, id) =>
    isSelfOnlyRequest(req, id) === rulesSelfOnly(req, id)
    && checkApprovalSeparation(req, { uid: 'someoneElse', teacherId: 'nobody' }).ok === true));

/* ════════════════════════════════════════════════════════════════
 * [調課淨結果] computeSwapNetMoves（整批淨結果）
 * ════════════════════════════════════════════════════════════════ */
const gen = new PDFGenerator();
const DATES = [['2026-10-27', '週二'], ['2026-10-28', '週三']];
const PERIODS = ['第一節', '第二節', '第三節'];
const SLOTS = DATES.flatMap(([date, weekday]) => PERIODS.map(period => ({ date, weekday, period })));   // 6 個時段，同一班級
const slotKey = (s) => `${s.date}|${s.period}`;

// 隨機對調序列：(i,j) 兩個不同時段的任課教師互換（合法：原任課教師取「當下」該時段的教師）
const swapSeqArb = fc.array(fc.tuple(fc.integer({ min: 0, max: 5 }), fc.integer({ min: 0, max: 5 })).filter(([i, j]) => i !== j), { minLength: 1, maxLength: 7 });
function buildRecords(seq) {
    const holder = SLOTS.map((_, i) => `T${i}`);          // 時段 i 目前的教師
    const subject = (t) => `科${t.slice(1)}`;
    const records = [];
    for (const [i, j] of seq) {
        const a = SLOTS[i], b = SLOTS[j];
        records.push({
            type: '調課', className: '701',
            date: a.date, weekday: a.weekday, period: a.period, originalTeacher: holder[i], subject: subject(holder[i]),
            swapDate: b.date, swapWeekday: b.weekday, swapPeriod: b.period, swapTeacher: holder[j], swapSubject: subject(holder[j]),
        });
        [holder[i], holder[j]] = [holder[j], holder[i]];
    }
    return { records, finalHolder: holder };
}
const slotOf = (s) => ({ date: s.date, period: s.period });

runProp('[調課淨結果] computeSwapNetMoves：P1 起訖時段多重集相同；P2 不輸出 from===to；P3 淨結果等於總置換映射（與中繼對調拆法無關）', fc.property(swapSeqArb, (seq) => {
    const { records, finalHolder } = buildRecords(seq);
    const moves = gen.computeSwapNetMoves(records);
    // P2
    if (moves.some(m => slotKey(m.from) === slotKey(m.to))) return false;
    // P1
    const froms = moves.map(m => slotKey(m.from)).sort();
    const tos = moves.map(m => slotKey(m.to)).sort();
    if (!same(froms, tos)) return false;
    // P3：oracle——每位教師的起點是初始時段、終點是最終持有的時段
    const expected = [];
    for (let t = 0; t < 6; t++) {
        const to = finalHolder.findIndex(h => h === `T${t}`);
        if (to !== t) expected.push(`T${t}|${slotKey(SLOTS[t])}|${slotKey(SLOTS[to])}`);
    }
    const got = moves.map(m => `${m.teacher}|${slotKey(m.from)}|${slotKey(m.to)}`);
    return same([...got].sort(), expected.sort());
}), { numRuns: 300 });

// 手算例子（連鎖）：T0@s0↔T1@s1，接著 s1(現為 T0)↔s2(T2)：T0 s0→s2、T1 s1→s0、T2 s2→s1
runProp('[調課淨結果] computeSwapNetMoves 連鎖手算例子', fc.property(fc.constant(0), () => {
    const { records } = buildRecords([[0, 1], [1, 2]]);
    const got = gen.computeSwapNetMoves(records).map(m => `${m.teacher}:${m.from.period}${m.from.date}>${m.to.period}${m.to.date}`).sort();
    const s = (i) => `${SLOTS[i].period}${SLOTS[i].date}`;
    return same(got, [`T0:${s(0)}>${s(2)}`, `T1:${s(1)}>${s(0)}`, `T2:${s(2)}>${s(1)}`].sort())
        && gen.computeSwapNetMoves(buildRecords([[0, 1], [0, 1]]).records).length === 0;     // 換過去再換回來 → 無淨移動
}), { numRuns: 1 });

/* ════════════════════════════════════════════════════════════════
 * [V2轉址] v2-redirect.js 與 envDetector.isV2Enabled
 * ════════════════════════════════════════════════════════════════ */
const redirectSrc = fs.readFileSync(path.join(ROOT, 'src/js/v2-redirect.js'), 'utf8');
const redirectScript = new vm.Script(redirectSrc, { filename: 'v2-redirect.js' });

/** 在沙盒中執行 v2-redirect.js，回傳 replace 的目標（未轉址為 null）。 */
function runRedirect({ hostname, pathname, search, hash }) {
    let target = null;
    const location = { hostname, pathname, search, hash, replace(u) { target = u; } };
    const win = { location };
    win.top = win; win.self = win;      // 非 iframe
    redirectScript.runInNewContext({ window: win, URLSearchParams, document: { documentElement: { style: {} } } });
    return target;
}
function withWindow(loc, fn) {
    const prev = globalThis.window;
    globalThis.window = { location: loc };
    try { return fn(); } finally { if (prev === undefined) delete globalThis.window; else globalThis.window = prev; }
}

const seg = fc.stringMatching(/^[a-z0-9_]{1,6}$/);
const hostArb = fc.oneof(
    fc.tuple(seg, fc.constantFrom('github.io', 'example.com')).map(([a, b]) => `${a}.${b}`),
    fc.tuple(fc.constantFrom('preview', 'x-preview', 'previewer'), fc.constantFrom('example.com', 'a.b')).map(([a, b]) => `${a}.${b}`),
);
// 單斜線開頭的路徑：各段可帶 -preview 後綴；可有結尾斜線
const pathArb = fc.tuple(fc.array(fc.tuple(seg, fc.constantFrom('', '', '-preview')).map(([a, b]) => a + b), { maxLength: 3 }), fc.boolean())
    .map(([segs, trail]) => '/' + segs.join('/') + (segs.length && trail ? '/' : ''));
const queryArb = fc.array(fc.tuple(fc.constantFrom('emu', 'v2', 'a', 'b', 'q'), fc.constantFrom('1', '0', 'x', 'y2')), { maxLength: 4 });
const hashArb = fc.constantFrom('', '#top', '#a-1');
const locArb = fc.record({ hostname: hostArb, pathname: pathArb, query: queryArb, hash: hashArb });
const toSearch = (q) => (q.length ? '?' + q.map(([k, v]) => `${k}=${v}`).join('&') : '');

runProp('[V2轉址] P1 v2-redirect 未轉址 ⇔ isV2Enabled()===true（零漏轉、零無限轉址）', fc.property(locArb, (l) => {
    const loc = { hostname: l.hostname, pathname: l.pathname, search: toSearch(l.query), hash: l.hash };
    const target = runRedirect(loc);
    return (target === null) === withWindow(loc, () => isV2Enabled());
}), { numRuns: 400 });

runProp('[V2轉址] P2 轉址後：isV2Enabled() 為真、同源、保留 pathname／其他 query 參數與 hash', fc.property(locArb, (l) => {
    const loc = { hostname: l.hostname, pathname: l.pathname, search: toSearch(l.query), hash: l.hash };
    const target = runRedirect(loc);
    if (target === null) return true;
    const original = new URL(`https://${l.hostname}${l.pathname}${loc.search}${l.hash}`);
    const dest = new URL(target, original);
    if (dest.origin !== original.origin) return false;
    if (dest.pathname !== original.pathname || dest.hash !== original.hash) return false;
    const keep = [...original.searchParams].filter(([k]) => k !== 'v2');
    const got = [...dest.searchParams].filter(([k]) => k !== 'v2');
    if (!same(keep, got) || dest.searchParams.get('v2') !== '1') return false;
    return withWindow({ hostname: l.hostname, pathname: dest.pathname, search: dest.search, hash: dest.hash }, () => isV2Enabled());
}), { numRuns: 400 });

// 手算例子：一般站、無參數 → 轉到 ?v2=1；帶 emu=1 保留；預覽站與 -preview 路徑不轉
runProp('[V2轉址] v2-redirect 手算例子', fc.property(fc.constant(0), () =>
    runRedirect({ hostname: 'u.github.io', pathname: '/STsystem/', search: '', hash: '' }) === '/STsystem/?v2=1'
    && runRedirect({ hostname: 'u.github.io', pathname: '/STsystem/', search: '?emu=1', hash: '#x' }) === '/STsystem/?emu=1&v2=1#x'
    && runRedirect({ hostname: 'u.github.io', pathname: '/STsystem-preview/', search: '', hash: '' }) === null
    && runRedirect({ hostname: 'preview.x.com', pathname: '/', search: '', hash: '' }) === null
    && runRedirect({ hostname: 'u.github.io', pathname: '/STsystem/', search: '?v2=1', hash: '' }) === null), { numRuns: 1 });

/* ════════════════════════════════════════════════════════════════
 * [管理腳本旗標] 管理腳本旗標（只呼叫白名單純函式）
 * ════════════════════════════════════════════════════════════════ */
const FLAG_POOL = ['--apply', '--yes', '--dry-run', '--dry-run=true', '--dry-run=false', '--list', '--remove', '--force-remove-last'];
const junkFlag = fc.constantFrom('--foo', '--uid=u1', '--email=A@B.C', '--note=x', '--account=a@b.c', '--project=p1', '--unknown');
const flagsArb = fc.shuffledSubarray([...FLAG_POOL, '--foo', '--uid=u1', '--note=x', '--account=a@b.c', '--project=p1']);

runProp('[管理腳本旗標] P1 parseWriteMode：含 --dry-run 或 --dry-run=true 時，無論位置與是否併帶 --apply／--yes，apply===false 且 dryRun===true', fc.property(
    flagsArb, fc.constantFrom('--dry-run', '--dry-run=true'), fc.boolean(), (flags, dry, aliasYes) => {
        const argv = [...flags.filter(f => f !== '--dry-run' && f !== '--dry-run=true')];
        argv.splice(argv.length ? argv.length >> 1 : 0, 0, dry);
        const a = parseWriteMode(argv, { applyAliases: aliasYes ? ['--yes'] : [] });
        const b = parseWriteMode(argv, { applyAliases: ['--yes'], dryRunFalseIsApply: true });
        return a.apply === false && a.dryRun === true && b.apply === false && b.dryRun === true;
    }));
runProp('[管理腳本旗標] parseWriteMode：沒有 --apply（或別名）就永遠 dry-run；有 --apply 且無 dry-run 旗標才 apply', fc.property(flagsArb, (argv) => {
    const m = parseWriteMode(argv);
    const wantsApply = argv.includes('--apply');
    const dry = argv.includes('--dry-run') || argv.includes('--dry-run=true');
    return m.apply === (wantsApply && !dry) && m.dryRun === !m.apply;
}));

runProp('[管理腳本旗標] P1 parseAdminArgs：含 --dry-run／--dry-run=true 時 dryRun===true（或丟 Error），不論 --apply／--dry-run=false 併帶', fc.property(
    fc.shuffledSubarray(['--apply', '--dry-run=false', '--list', '--remove', '--uid=u1', '--note=x', '--account=a@b.c']),
    fc.constantFrom('--dry-run', '--dry-run=true'), fc.nat(5), (flags, dry, pos) => {
        const argv = [...flags];
        argv.splice(Math.min(pos, argv.length), 0, dry);
        try { return parseAdminArgs(argv).dryRun === true; } catch (_) { return true; }
    }));
runProp('[管理腳本旗標] parseAdminArgs：沒有任何 dry-run 旗標時，只有 --apply 或 --dry-run=false 會讓 dryRun===false', fc.property(
    fc.shuffledSubarray(['--apply', '--dry-run=false', '--list', '--remove', '--uid=u1', '--account=a@b.c']),
    (argv) => parseAdminArgs(argv).dryRun === !(argv.includes('--apply') || argv.includes('--dry-run=false'))));
runProp('[管理腳本旗標] parseAdminArgs／parseInhuArgs／findUnknownFlags：未知旗標一律丟錯（或被列為未知）', fc.property(
    fc.stringMatching(/^--[a-z]{3,8}-x[a-z]{0,4}$/), (flag) => {
        let a = false, b = false;
        try { parseAdminArgs([flag]); } catch (_) { a = true; }
        try { parseInhuArgs([flag]); } catch (_) { b = true; }
        return a && b && same(findUnknownFlags([flag, '--apply'], ['--apply']), [flag]);
    }));

// P2：parseDeployArgs
const PROJECT = 'proj-x';
const deployTokens = fc.shuffledSubarray(['--apply', '--dry', '--list', '--help', '-h', `--confirm=${PROJECT}`, '--confirm=other', '--confirm=', '--foo', '--project=zz', '--account=a@b.c']);
runProp('[管理腳本旗標] P2 parseDeployArgs：mode==="deploy" ⇔ 有 --apply、第一個 --confirm= 等於專案、無 --dry／--list／--help／未知旗標；缺 --confirm 或併帶 --dry 永不 deploy', fc.property(deployTokens, (argv) => {
    const r = parseDeployArgs(argv, PROJECT);
    const rest = argv.filter(a => !a.startsWith('--project=') && !a.startsWith('--account='));
    const unknown = rest.some(a => !['--dry', '--list', '--help', '-h', '--apply'].includes(a) && !a.startsWith('--confirm='));
    const firstConfirm = rest.find(a => a.startsWith('--confirm='));
    const expectDeploy = !unknown && !rest.includes('--help') && !rest.includes('-h') && !rest.includes('--list') && !rest.includes('--dry')
        && rest.includes('--apply') && firstConfirm === `--confirm=${PROJECT}`;
    const noConfirm = !argv.some(a => a.startsWith('--confirm=')) || argv.includes('--dry');
    const dryApply = !unknown && rest.includes('--dry') && rest.includes('--apply') && !rest.includes('--help') && !rest.includes('-h') && !rest.includes('--list');
    return (r.mode === 'deploy') === expectDeploy && (!noConfirm || r.mode !== 'deploy') && (!dryApply || r.mode === 'error');
}), { numRuns: 400 });

// P3：resolveOperatorAccount 只用合成 env
const METAS = [';', '&', '|', '`', '$', '(', ')', "'", '"', '\\', '\n', '<', '>', '%', ' ', '*', '!', '{', '}'];
const acctChars = fc.stringMatching(/^[A-Za-z0-9._+-]{1,6}$/);
const accountArb = fc.oneof(
    fc.tuple(acctChars, acctChars).map(([a, b]) => `${a}@${b}.tw`),
    fc.tuple(acctChars, acctChars, fc.constantFrom(...METAS), fc.constantFrom(...'abc')).chain(([a, b, m, x]) =>
        fc.constantFrom(`${a}${m}${x}@${b}.tw`, `${a}@${b}${m}${x}.tw`, `${a}@${b}.tw${m}${x}`, `${m}${a}@${b}.tw`, `${a}@${b}.tw${m}`)),
    fc.string({ maxLength: 12 }),
);
runProp('[管理腳本旗標] P3 resolveOperatorAccount：若未丟錯，回傳值必符合 ACCOUNT_RE；含非尾端 shell 特殊字元（含 %）必丟錯（合成 env，不傳 process.env）', fc.property(
    accountArb, fc.boolean(), (acct, viaEnv) => {
        const argv = viaEnv ? [] : [`--account=${acct}`];
        const env = viaEnv ? { STSYSTEM_GCLOUD_ACCOUNT: acct } : {};
        let out = null, threw = false;
        try { out = resolveOperatorAccount(argv, env, { emulator: false }); } catch (_) { threw = true; }
        if (!threw && !ACCOUNT_RE.test(out)) return false;
        // 去掉前後空白後，內部（非首尾）含 shell 特殊字元者必須被拒絕
        const inner = acct.trim();
        if (METAS.some(m => m !== ' ' && inner.includes(m)) && !threw) return false;
        return true;
    }), { numRuns: 500 });
runProp('[管理腳本旗標] isValidAccount 與 ACCOUNT_RE 一致；emulator 目標不需帳號、一律回傳占位值', fc.property(accountArb, (a) =>
    isValidAccount(a) === (typeof a === 'string' && ACCOUNT_RE.test(a))
    && resolveOperatorAccount([], {}, { emulator: true }) === 'operator@example.edu.tw'));

runProp('[管理腳本旗標] resolveTarget（合成 env）：FIRESTORE_EMULATOR_HOST 只接受 127.0.0.1／localhost 加埠號，其他一律丟錯、且 emulator 專案不可能是正式專案', fc.property(
    fc.oneof(fc.constantFrom('127.0.0.1:8080', 'localhost:9000', 'evil.example:8080', '10.0.0.1:8080', '', '127.0.0.1', 'localhost:1', 'localhost:8080/x'), fc.string({ maxLength: 12 })),
    fc.constantFrom(undefined, 'demo-x', 'stsystem-9d5fe', 'other'),
    (host, proj) => {
        let t = null, threw = false;
        try { t = resolveTarget({ FIRESTORE_EMULATOR_HOST: host }, proj); } catch (_) { threw = true; }
        const okHost = /^(127\.0\.0\.1|localhost):\d{2,5}$/.test(host);      // 獨立 oracle，不用被測函式自己判斷
        if (isLocalEmulatorHost(host) !== okHost) return false;
        if (okHost) return !threw && t.emulator === true && t.isProd === false && t.firestoreOrigin === `http://${host}` && t.project !== safety.PROD_PROJECT;
        return threw;
    }));
runProp('[管理腳本旗標] resolveDirectorEmail：--director= 給了就必須通過信箱白名單；沒給就沿用操作者帳號', fc.property(accountArb, (a) => {
    let threw = false, out = null;
    try { out = resolveDirectorEmail([`--director=${a}`], 'op@x.tw'); } catch (_) { threw = true; }
    const noFlag = resolveDirectorEmail([], 'op@x.tw');
    return (threw === !isValidAccount(a.trim())) && (threw || (out.source === 'flag' && ACCOUNT_RE.test(out.email))) && noFlag.source === 'operator' && noFlag.email === 'op@x.tw';
}));
runProp('[管理腳本旗標] evaluateGitState：clean 當且僅當 porcelain 沒有任何非空白行', fc.property(
    fc.array(fc.constantFrom(' M a.js', '?? b', '', '  ', 'A  c'), { maxLength: 4 }), (lines) => {
        const st = evaluateGitState({ porcelain: lines.join('\n'), head: 'h', branch: 'b' });
        return st.clean === lines.every(l => l.trim() === '') && st.dirtyFiles.length === lines.filter(l => l.trim() !== '').length;
    }));

finish();
