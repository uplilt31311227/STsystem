/**
 * 不變量測試：前端轉換、有限全列舉與樂觀並行交易模型
 *
 * 涵蓋：[併發核准]／[併發代發]（併發模型）、[批次全有或全無]、[課表解析]、[匯入預覽]、[學期校正](planRealign)、[月結算學期]、[學期序數]、
 *       [九年級畢業]、[紀錄排序]、[匯入歷史]、[影響分析]。
 *
 * 誠實分級（本檔輸出一律只用這兩級）：
 *   「已證明（有限抽象）」＝定義域完整列舉、每格都與獨立預期函式比對（標示為「全列舉」，輸出格數與不符數）。
 *   「已測試未見失敗案例」＝fast-check 隨機或交錯排程，不代表已證明。
 *
 * 併發模型（[併發核准]／[併發代發]）與真實 Firestore 的差異：
 *   - 只呼叫正式的 runWithRecordsGuard／assertSeqUnchanged／verifyNoAssignmentConflict（純函式與協定本身），
 *     approveRequest／commitAdminRecords 的步驟順序（預讀 → 重驗 → 先寫私有明細 → 交易 → 失敗清孤兒）由本檔重現，
 *     並非直接呼叫 pendingRequestService（它依賴瀏覽器端 Firebase SDK）。
 *   - runTransaction 以樂觀並行模擬：每份文件有遞增 version；commit 時檢查本次 tx.get() 讀過的所有文件 version
 *     是否未變，有變動則放棄寫入並重跑 callback，最多 5 次，超過丟衝突錯。
 *   - 與真實 Firestore 的差異：無網路重送與逾時、無索引查詢延遲（範圍查詢直接掃全表）、無跨分頁持久快取、
 *     交易內的讀取不受 rules 評估配額限制。真實交易隔離由 test/emulator/p6-concurrency.mjs（8 案）覆蓋。
 *   - 交錯由 fc.scheduler 控制：每次非同步 I/O（讀、查詢、寫、退避）都是一個讓出點。
 *
 * 定義域說明：[課表解析] 的欄位值不含繼承自 Object.prototype 的名稱；[影響分析] 的產生器讓每筆已成立紀錄都帶
 * recordId 與 fromRequestId；[九年級畢業] 的日期取格式合法者。
 *
 * 執行：node test/prop/prop-invariants-model.mjs（環境變數 FC_SEED、FC_NUM_RUNS 同其他 prop 檔）
 */
import { createRequire } from 'node:module';
import { fc, runProp, runPropAsync, finish, getNumRuns } from '../helpers/prop-harness.mjs';
import { runWithRecordsGuard, assertSeqUnchanged } from '../../src/js/modules/v2/recordsGuard.js';
import { verifyNoAssignmentConflict } from '../../src/js/modules/v2/assignmentConflict.js';
import { checkBatchApprovable, checkBatchWithdrawable } from '../../src/js/modules/v2/batchDependency.js';
import { ScheduleParser } from '../../src/js/modules/scheduleParser.js';
import { diffScheduleSnapshots, buildImportPreviewModel } from '../../src/js/modules/scheduleImportPreview.js';
import {
    computeFingerprint, appendV1History, loadV1History, makeSnapshot, buildPreImportBackup, createImportRecord,
} from '../../src/js/modules/scheduleImportHistory.js';
import { prepareSettlementInputs } from '../../src/js/modules/settlementInputs.js';
import { SettlementCalculator } from '../../src/js/modules/settlementCalculator.js';
import { isGrade9GraduationActive, buildGrade9Config } from '../../src/js/modules/grade9Graduation.js';
import { sortRecordsForView, RECORD_SORT_MODES, DEFAULT_RECORD_SORT } from '../../src/js/modules/v2/recordSort.js';
import { findScheduleImpact } from '../../src/js/modules/scheduleImpact.js';
import { applySwapsToSchedule, isEstablishedRecord } from '../../src/js/modules/slotOccupancy.js';
import * as sem from '../../src/js/modules/v2/semesterUtils.js';

const require = createRequire(import.meta.url);
const realign = require('../../scripts/lib/semester-realign.js');

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** 執行 fn 期間靜音 console.log／warn（被測的解析器會逐列輸出訊息）。 */
function quiet(fn) {
    const l = console.log, w = console.warn;
    console.log = () => {}; console.warn = () => {};
    try { return fn(); } finally { console.log = l; console.warn = w; }
}

/* ── 全列舉輔助：逐格比對，印出格數與不符數；不符者記入失敗並在檔尾以非 0 結束 ── */
let exhaustFailed = 0;
function exhaustive(name, cellCount, failures) {
    if (failures.length === 0) console.log(`  ✓ ${name}（全列舉 ${cellCount} 格，不符 0）`);
    else {
        exhaustFailed++;
        console.error(`  ✗ ${name}（全列舉 ${cellCount} 格，不符 ${failures.length}）`);
        console.error('    前 3 筆：' + JSON.stringify(failures.slice(0, 3)));
    }
}

/* ════════════════════════════════════════════════════════════════
 * [學期序數] 學期序數運算（全列舉）：學年 10..999 × {1,2} 共 1,980 格，另測 1000-1、9999-2 端點
 * ════════════════════════════════════════════════════════════════ */
{
    const fails = [];
    let cells = 0;
    const ids = [];
    for (let y = 10; y <= 999; y++) for (const s of [1, 2]) ids.push(`${y}-${s}`);
    const ord = (id) => { const [y, s] = id.split('-').map(Number); return y * 2 + s - 1; };
    for (const id of ids) {
        cells++;
        const n = sem.nextSemesterId(id), p = sem.prevSemesterId(id);
        const bad = (why) => fails.push({ id, why, n, p });
        if (sem.semesterOrdinal(id) !== ord(id)) bad('ordinal');
        if (n === null || sem.semesterOrdinal(n) !== ord(id) + 1) bad('ordinal(next)=ordinal+1');
        if (sem.compareSemesterId(id, n) >= 0 || sem.compareSemesterId(n, id) <= 0) bad('compare 與 next 不一致');
        // 互逆：對 prev(id) 為有效學期 id 者檢查
        if (p !== null && sem.isValidSemesterId(p)) {
            if (sem.nextSemesterId(p) !== id) bad('next(prev(s))===s');
            if (sem.semesterOrdinal(p) !== ord(id) - 1) bad('ordinal(prev)=ordinal-1');
        }
        if (n !== null && sem.isValidSemesterId(n) && sem.prevSemesterId(n) !== id) bad('prev(next(s))===s');
        // pendingBlockingSemesterSwitch：補集（未被列出者）的序數必在 [new-1,new+1] 且不等於 currentSid
        const offs = [-4, -3, -2, -1, 0, 1, 2, 3, 4];
        const at = (k) => { const o = ord(id) + k; return o >= 20 ? `${Math.floor(o / 2)}-${(o % 2) + 1}` : null; };
        const reqs = [...offs.map(k => at(k)).filter(Boolean).map(semesterId => ({ semesterId })), { semesterId: '' }, { semesterId: 'x' }, {}];
        for (const cur of [at(-1), id, at(1), at(3)].filter(Boolean)) {
            const blocked = sem.pendingBlockingSemesterSwitch(reqs, cur, id);
            const rest = reqs.filter(r => !blocked.includes(r));
            const wantBlocked = reqs.filter(r => {
                if (!/^\d{2,4}-[12]$/.test(r.semesterId || '')) return true;
                return r.semesterId === cur || Math.abs(ord(r.semesterId) - ord(id)) > 1;
            });
            if (!same(blocked, wantBlocked)) bad(`blocking cur=${cur}`);
            if (!rest.every(r => Math.abs(ord(r.semesterId) - ord(id)) <= 1 && r.semesterId !== cur)) bad(`complement cur=${cur}`);
        }
    }
    for (const [id, nextWant] of [['1000-1', '1000-2'], ['9999-2', '10000-1'], ['1000-2', '1001-1']]) {
        cells++;
        if (id !== '9999-2' && sem.nextSemesterId(id) !== nextWant) fails.push({ id, nextWant });
        if (id === '9999-2' && sem.nextSemesterId(id) !== nextWant) fails.push({ id, nextWant });
        if (id === '1000-1' && sem.prevSemesterId(id) !== '999-2') fails.push({ id, prev: sem.prevSemesterId(id) });
    }
    exhaustive('[學期序數] 學期序數：next／prev 互逆（定義域內）、ordinal 連續、pendingBlockingSemesterSwitch 補集（學年 10..999×{1,2} ＋ 端點 1000-1／9999-2）', cells, fails);
}

/* ════════════════════════════════════════════════════════════════
 * [批次全有或全無] 批次全有或全無（全列舉）：每筆腿狀態 {open,approved,rejected,absent}，腿數 n=1..4，共 340 格
 * ════════════════════════════════════════════════════════════════ */
{
    const LEG = ['open', 'approved', 'rejected', 'absent'];
    const cells = [];
    for (let n = 1; n <= 4; n++) {
        let tuples = [[]];
        for (let i = 0; i < n; i++) tuples = tuples.flatMap(t => LEG.map(s => [...t, s]));
        cells.push(...tuples);
    }
    const fails = [];
    let evals = 0;
    for (const cell of cells) {
        const n = cell.length;
        for (const rep of ['request', 'record', 'both']) {
            for (const noise of [false, true]) {
                evals++;
                const common = (i) => ({ batchId: 'B', initiatedBy: 't1', batchSize: n });
                const anchor = { reqId: 'r0', status: 'pending_approval', ...common(0) };
                const reqs = [], recs = [];
                cell.forEach((st, i) => {
                    if (st === 'absent') return;
                    const asReq = { reqId: `r${i}`, status: st === 'open' ? 'pending_approval' : st, ...common(i) };
                    const asRec = { recordId: `rec${i}`, fromRequestId: `r${i}`, ...common(i) };
                    if (st !== 'approved') reqs.push(asReq);
                    else if (rep === 'request') reqs.push(asReq);
                    else if (rep === 'record') recs.push(asRec);
                    else { reqs.push(asReq); recs.push(asRec); }
                });
                if (noise) recs.push({ recordId: 'self1', isSelfSwap: true, ...common(0) });
                // 獨立預期：只看其餘腿（i>=1）
                const others = cell.slice(1);
                const hasRejected = others.includes('rejected');
                const present = 1 + others.filter(s => s !== 'absent').length + (noise ? 1 : 0);
                const wantApprove = hasRejected ? 'BATCH_REJECTED' : present < n ? 'BATCH_INCOMPLETE' : 'ok';
                const gotA = checkBatchApprovable(anchor, reqs, recs);
                const gotApprove = gotA.ok ? 'ok' : gotA.code;
                const wantWithdraw = others.includes('approved') ? 'BATCH_PARTLY_APPROVED' : 'ok';
                const gotW = checkBatchWithdrawable(anchor, reqs, recs);
                const gotWithdraw = gotW.ok ? 'ok' : gotW.code;
                const wantSiblings = others.map((s, j) => (s === 'open' ? `r${j + 1}` : null)).filter(Boolean).sort();
                const gotSiblings = gotW.ok ? gotW.openSiblings.map(r => r.reqId).sort() : [];
                if (gotApprove !== wantApprove || gotWithdraw !== wantWithdraw || (wantWithdraw === 'ok' && !same(gotSiblings, wantSiblings))) {
                    fails.push({ cell, rep, noise, wantApprove, gotApprove, wantWithdraw, gotWithdraw });
                }
            }
        }
    }
    exhaustive(`[批次全有或全無] 批次核准／撤回：同批任一腿駁回⇒不可核准、腿數不足⇒不可核准、同批已有核准腿⇒不可撤回（自我調課不算核准腿；每格 ${evals / cells.length} 種呈現方式）`, cells.length, fails);
}

/* ════════════════════════════════════════════════════════════════
 * [月結算學期] 月結算只讀「該月所屬學期」的課表（全列舉）：學年 100..130 × 月份 1..12 × 讀取結果 4 種
 * ════════════════════════════════════════════════════════════════ */
{
    const calc = new SettlementCalculator();
    const fails = [];
    let cells = 0;
    const VARIANTS = ['有課表', '無此學期', '空課表', '缺 schedule 欄位'];
    for (let year = 100; year <= 130; year++) {
        for (let month = 1; month <= 12; month++) {
            const wantSid = (month >= 8 || month === 1) ? `${year}-1` : `${year}-2`;
            const prefix = `${month >= 8 ? year + 1911 : year + 1912}-${String(month).padStart(2, '0')}`;
            for (const v of VARIANTS) {
                cells++;
                const asked = [];
                const dm = {
                    getSubstituteRecordsAsync: async (s, e, _t, o) => { asked.push(['records', s, e, o && o.fresh]); return []; },
                    getSettlementSemesterData: async (sid) => {
                        asked.push(['semester', sid]);
                        if (v === '有課表') return { schedule: [{ teacher: 'A' }], teachers: [{ name: 'A' }] };
                        if (v === '空課表') return { schedule: [], teachers: [] };
                        if (v === '缺 schedule 欄位') return { teachers: [] };
                        return null;
                    },
                };
                let out = null, err = null;
                try { out = await prepareSettlementInputs({ calculator: calc, dataManager: dm, year, month, applyConfig: null }); } catch (e) { err = e; }
                const sems = asked.filter(a => a[0] === 'semester');
                const rec = asked.find(a => a[0] === 'records');
                let ok = sems.length === 1 && sems[0][1] === wantSid && rec && rec[1] === `${prefix}-01` && rec[2] === `${prefix}-31` && rec[3] === true;
                if (v === '有課表') ok = ok && out && out.semesterId === wantSid && out.opts.segments.length === 1
                    && out.opts.segments[0].semesterId === wantSid && out.opts.segments[0].weeks === calc.getWeeksInMonth(year, month);
                else ok = ok && err && err.name === 'SettlementScheduleMissing' && err.semesterId === wantSid && out === null;
                if (!ok) fails.push({ year, month, v, wantSid, asked, err: err && err.name });
            }
        }
    }
    exhaustive('[月結算學期] 月結算輸入：只讀該月所屬學期（1、8～12 月屬上學期，2～7 月屬下學期），讀不到即中止、不退回其他學期、紀錄查詢帶 fresh', cells, fails);
}

/* ════════════════════════════════════════════════════════════════
 * [課表解析] 課表解析守恆與一致（scheduleParser）
 * ════════════════════════════════════════════════════════════════ */
const parser = new ScheduleParser();
const WK_ALIAS = { '週一': '週一', '星期一': '週一', '一': '週一', '1': '週一', '週二': '週二', '星期二': '週二', '二': '週二', '2': '週二', '週三': '週三', '星期三': '週三', '三': '週三', '3': '週三', '週四': '週四', '星期四': '週四', '四': '週四', '4': '週四', '週五': '週五', '星期五': '週五', '五': '週五', '5': '週五' };
const PD_ALIAS = {};
['一', '二', '三', '四', '五', '六', '七', '八'].forEach((c, i) => { PD_ALIAS[`第${c}節`] = `第${c}節`; PD_ALIAS[String(i + 1)] = `第${c}節`; PD_ALIAS[`第${i + 1}節`] = `第${c}節`; });
const nonProto = (s) => !(String(s).trim() in Object.prototype);
const BASE_HEADERS = { weekday: '週次', period: '節次', className: '班級', teacher: '教師姓名', domain: '領域', subject: '科目', courseName: '語言別/校訂課程名稱', category: '類別' };
const wdCell = fc.oneof(fc.constantFrom('週一', '星期二', '三', '4', '週五', ' 週三 ', 1, 5), fc.constantFrom('週六', '星期日', '0', '9', '', undefined, null, '  ', 0), fc.string({ maxLength: 4 }).filter(nonProto));
const pdCell = fc.oneof(fc.constantFrom('第一節', '2', '第3節', '第八節', ' 第四節', 5, 8), fc.constantFrom('第九節', '0', '9', '', undefined, null, 0), fc.string({ maxLength: 4 }).filter(nonProto));
const textCell = fc.oneof(fc.constantFrom('A師', 'B師', '701', '702', ' 703 ', 701, '', '  ', undefined, null), fc.string({ maxLength: 5 }).filter(nonProto));
const rowArb = fc.record({ weekday: wdCell, period: pdCell, className: textCell, teacher: textCell, domain: textCell, subject: textCell, courseName: textCell, category: textCell, freq: fc.constantFrom(undefined, '', '1', '2') });
const parseCase = fc.record({
    rows: fc.array(rowArb, { minLength: 1, maxLength: 12 }),
    order: fc.shuffledSubarray(Object.keys(BASE_HEADERS), { minLength: 8, maxLength: 8 }),
    withFreq: fc.boolean(),
    pad: fc.boolean(),
});
const cellStr = (v) => (v === undefined || v === null ? '' : String(v).trim());
const isBlankCell = (v) => v === undefined || v === null || String(v).trim() === '';

runProp('[課表解析] processRawData：資料列守恆（有效列＋略過列＝非全空白列）、名單與班級等於 scheduleData 的集合、星期與節次皆標準值、略過原因與獨立 oracle 一致', fc.property(parseCase, ({ rows, order, withFreq, pad }) => {
    const hdr = (k) => (pad ? ` ${BASE_HEADERS[k]} ` : BASE_HEADERS[k]);
    const raw = rows.map(r => {
        const o = {};
        for (const k of order) o[hdr(k)] = r[k];
        if (withFreq) o['上課頻率'] = r.freq;
        return o;
    });
    const res = quiet(() => parser.processRawData(raw));
    const nonBlank = raw.filter(row => !Object.values(row).every(isBlankCell));
    if (nonBlank.length === 0) return true;
    const valid = [];
    let skipped = 0;
    for (const r of rows) {
        const row = [r.weekday, r.period, r.className, r.teacher, r.domain, r.subject, r.courseName, r.category, withFreq ? r.freq : undefined];
        if (row.every(isBlankCell)) continue;
        const wd = r.weekday ? WK_ALIAS[cellStr(r.weekday)] : null;
        const pd = r.period ? PD_ALIAS[cellStr(r.period)] : null;
        if (wd && pd && cellStr(r.className) && cellStr(r.teacher)) valid.push({ r, wd, pd }); else skipped++;
    }
    if (!res.success) return false;
    if (res.scheduleData.length !== valid.length || res.skippedCount !== skipped || res.warnings.length !== skipped) return false;
    if (res.scheduleData.length + res.skippedCount !== nonBlank.length) return false;
    const names = new Set(res.scheduleData.map(e => e.teacher));
    if (res.teachers.length !== names.size || !res.teachers.every(t => names.has(t.name))) return false;
    if (new Set(res.teachers.map(t => t.name)).size !== res.teachers.length) return false;
    const cls = new Set(res.scheduleData.map(e => e.className));
    if (!same([...res.classes].sort(), [...cls].sort()) || new Set(res.classes).size !== res.classes.length) return false;
    const WD = new Set(Object.values(WK_ALIAS)), PD = new Set(Object.values(PD_ALIAS));
    if (!res.scheduleData.every((e, i) => WD.has(e.weekday) && PD.has(e.period) && e.weekday === valid[i].wd && e.period === valid[i].pd
        && e.className === cellStr(valid[i].r.className) && e.teacher === cellStr(valid[i].r.teacher))) return false;
    if (withFreq && !res.scheduleData.every((e, i) => (cellStr(valid[i].r.freq) === '2') === (e.frequency === 2))) return false;
    return true;
}));

runProp('[課表解析] detectFieldMapping：欄位順序與前後空白不影響對應結果（每個標準欄位都對到同一個標題）', fc.property(
    fc.shuffledSubarray(Object.keys(BASE_HEADERS), { minLength: 8, maxLength: 8 }), fc.boolean(), fc.shuffledSubarray(Object.keys(BASE_HEADERS), { minLength: 8, maxLength: 8 }),
    (order1, pad, order2) => {
        const mk = (order) => order.map(k => (pad ? `  ${BASE_HEADERS[k]}\t` : BASE_HEADERS[k]));
        const m1 = parser.detectFieldMapping(mk(order1)), m2 = parser.detectFieldMapping(mk(order2));
        return Object.keys(BASE_HEADERS).every(k => m1[k] === m2[k] && m1[k] !== undefined && m1[k].trim() === BASE_HEADERS[k]);
    }));

/* ════════════════════════════════════════════════════════════════
 * [匯入預覽] 匯入預覽與實際寫入一致；[匯入歷史] 匯入歷史上限與穩定指紋
 * ════════════════════════════════════════════════════════════════ */
const entryArb = fc.record({ weekday: fc.constantFrom('週一', '週二'), period: fc.constantFrom('第一節', '第二節', '第三節'), className: fc.constantFrom('701', '702'), teacher: fc.constantFrom('甲', '乙', '丙'), subject: fc.constantFrom('國', '數') });
const nameListArb = fc.array(fc.oneof(fc.constantFrom('甲', '乙', '丙', '丁', ' 甲 '), fc.constantFrom('甲', '乙', '丙').map(name => ({ name }))), { maxLength: 4 });
const snapArb = fc.record({ scheduleData: fc.array(entryArb, { maxLength: 5 }), teachers: nameListArb, classes: fc.array(fc.constantFrom('701', '702', '703'), { maxLength: 3 }) });
const nameSet = (l) => new Set((l || []).map(x => String(x && typeof x === 'object' ? (x.name ?? '') : (x ?? '')).trim()).filter(Boolean));

runProp('[匯入預覽] 預覽與寫入一致：預覽的差異計數等於「寫入後」新舊快照的 diff；diff(a,a)、互換與指紋守恆', fc.property(snapArb, snapArb, (cur, inc) => {
    const preview = buildImportPreviewModel({ current: cur, incoming: inc, target: null });
    const written = makeSnapshot(inc);                       // 模擬寫入：以快照深拷貝落地
    const after = diffScheduleSnapshots(cur, written);
    if (!same(preview.diff, after)) return false;
    // 差異計數與集合論手算一致
    const ct = nameSet(cur.teachers), it = nameSet(inc.teachers);
    if (preview.diff.teachers.added.length !== [...it].filter(x => !ct.has(x)).length || preview.diff.teachers.removed.length !== [...ct].filter(x => !it.has(x)).length) return false;
    if (preview.diff.entries.delta !== inc.scheduleData.length - cur.scheduleData.length) return false;
    // 寫入內容的指紋等於預覽時 incoming 的指紋；pre_import 備份的指紋等於被覆寫前的指紋
    if (computeFingerprint(written.scheduleData) !== computeFingerprint(inc.scheduleData)) return false;
    const bak = buildPreImportBackup(cur);
    if (bak.record.fingerprint !== computeFingerprint(cur.scheduleData) || bak.record.counts.entries !== cur.scheduleData.length) return false;
    // diff(a,a)：非空則 identical；a 與 b 互換時新增／移除互換
    const aa = diffScheduleSnapshots(cur, makeSnapshot(cur));
    const ab = diffScheduleSnapshots(cur, inc), ba = diffScheduleSnapshots(inc, cur);
    const empty = cur.scheduleData.length === 0 && nameSet(cur.teachers).size === 0 && nameSet(cur.classes).size === 0;
    return aa.identical === !empty && same(ab.teachers.added, ba.teachers.removed) && same(ab.classes.added, ba.classes.removed) && ab.entries.delta === -ba.entries.delta;
}));

/** 假 localStorage：容量上限（字元）與「第 k 次 setItem 必失敗」兩種失敗模式。 */
function fakeStorage({ cap = Infinity, failCalls = new Set() } = {}) {
    const m = new Map();
    let calls = 0;
    return {
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => { calls++; if (failCalls.has(calls) || String(v).length > cap) { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; } m.set(k, String(v)); },
        _m: m,
    };
}
const histArb = fc.record({
    steps: fc.array(snapArb, { minLength: 1, maxLength: 14 }),
    cap: fc.constantFrom(Infinity, Infinity, 100000, 2500, 900, 300, 5),
    failCalls: fc.array(fc.integer({ min: 1, max: 40 }), { maxLength: 3 }),
});
runProp('[匯入歷史] appendV1History：長度 ≤ 10、新到舊、儲存失敗退化時至少保留最新一版的中繼資料；computeFingerprint 決定性且為 8 位十六進位', fc.property(histArb, ({ steps, cap, failCalls }) => {
    const st = fakeStorage({ cap, failCalls: new Set(failCalls) });
    const ids = [];
    for (let i = 0; i < steps.length; i++) {
        const rec = createImportRecord({ ...steps[i], versionNo: i + 1, fileName: `f${i}` });
        const snap = makeSnapshot(steps[i]);
        const out = appendV1History(rec, snap, st);
        ids.push(rec.id);
        if (out.length < 1 || out.length > 10 || out[0].id !== rec.id) return false;
        // 回傳清單由新到舊：其 id 是「到目前為止所有 id」依新到舊的前綴子序列
        const newestFirst = [...ids].reverse();
        let k = 0;
        for (const e of out) { while (k < newestFirst.length && newestFirst[k] !== e.id) k++; if (k >= newestFirst.length) return false; k++; }
        // 已持久化的內容（若有）必為同一份清單的 JSON
        const persisted = loadV1History(st);
        if (persisted.length > 10) return false;
        let kp = 0;                                            // 已持久化者（寫入失敗時可能停在較舊的狀態）仍須是「新到舊」的子序列
        for (const e of persisted) { while (kp < newestFirst.length && newestFirst[kp] !== e.id) kp++; if (kp >= newestFirst.length) return false; kp++; }
        const fp = computeFingerprint(steps[i].scheduleData);
        if (!/^[0-9a-f]{8}$/.test(fp) || fp !== computeFingerprint(JSON.parse(JSON.stringify(steps[i].scheduleData)))) return false;
    }
    return true;
}));

/* ════════════════════════════════════════════════════════════════
 * [學期校正] planRealign：已校正文件再跑為空計畫、分類守恆
 * ════════════════════════════════════════════════════════════════ */
const dateArb = fc.oneof(
    fc.integer({ min: Date.UTC(1990, 0, 1), max: Date.UTC(2100, 11, 31) }).map(ms => new Date(ms).toISOString().slice(0, 10)),
    fc.constantFrom('2027-02-31', '', 'abc', undefined, null, '2026-13-01'));
const sidArb = fc.oneof(
    fc.integer({ min: 100, max: 190 }).chain(y => fc.constantFrom(1, 2).map(s => `${y}-${s}`)),
    fc.constantFrom('', undefined, null, 's1', 5));
const docArb = fc.record({ semesterId: sidArb, date: dateArb });
runProp('[學期校正] planRealign：分類守恆；套用計畫後再計畫 ⇒ mismatched 為空且 ok 增加 mismatched 筆數；封存學期只列出不改；dateToSemesterId 與前端公式逐筆一致', fc.property(
    fc.array(docArb, { maxLength: 12 }), fc.array(fc.integer({ min: 100, max: 190 }).chain(y => fc.constantFrom(1, 2).map(s => `${y}-${s}`)), { maxLength: 6 }), fc.nat(1000),
    (datas, archivedIds0, pick) => {
        // 已封存學期：隨機學期，並有一半機會納入某份文件日期推算出的學期（確保封存分支被命中）
        const dsids = datas.map(d => realign.dateToSemesterId(d.date)).filter(Boolean);
        const archivedIds = dsids.length && pick % 2 ? [...archivedIds0, dsids[pick % dsids.length]] : archivedIds0;
        const docs = datas.map((data, i) => ({ id: `d${i}`, data, updateTime: `t${i}` }));
        const archived = new Set(archivedIds);
        const plan = realign.planRealign(docs, archived);
        const total = plan.ok + plan.noSemesterId.length + plan.unresolved.length + plan.mismatched.length + plan.blockedByArchive.length;
        if (total !== docs.length) return false;
        if (!plan.mismatched.every(m => !archived.has(m.to) && m.to === realign.dateToSemesterId(m.date) && m.from !== m.to)) return false;
        if (!plan.blockedByArchive.every(m => archived.has(m.to))) return false;
        for (const d of docs) if (realign.dateToSemesterId(d.data.date) !== (sem.dateToSemesterId(d.data.date))) return false;
        // 套用計畫（只改 mismatched 的 semesterId）後再計畫
        const fixed = docs.map(d => { const hit = plan.mismatched.find(m => m.id === d.id); return hit ? { ...d, data: { ...d.data, semesterId: hit.to } } : d; });
        const plan2 = realign.planRealign(fixed, archived);
        return plan2.mismatched.length === 0 && plan2.ok === plan.ok + plan.mismatched.length
            && plan2.noSemesterId.length === plan.noSemesterId.length && plan2.unresolved.length === plan.unresolved.length
            && plan2.blockedByArchive.length === plan.blockedByArchive.length;
    }));

/* ════════════════════════════════════════════════════════════════
 * [九年級畢業] 九年級畢業停用的生效條件
 * ════════════════════════════════════════════════════════════════ */
const isoDay = fc.integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2028, 11, 31) }).map(ms => new Date(ms).toISOString().slice(0, 10));
const semIdArb = fc.constantFrom('115-1', '115-2', '116-1', '116-2');
const g9cfg = fc.option(fc.record({
    semesterId: semIdArb, enabled: fc.constantFrom(true, false, 'true', 1, undefined), effectiveDate: fc.oneof(isoDay, fc.constantFrom('', undefined, null)),
}), { nil: null });
runProp('[九年級畢業] isGrade9GraduationActive：僅當 enabled===true 且學期相同且（無生效日或今天 ≥ 生效日）；同學期內隨今天遞增只會由 false 變 true；換學期一律 false', fc.property(
    g9cfg, semIdArb, isoDay, isoDay, (cfg, cur, d1, d2) => {
        const want = (c, today) => !!c && c.enabled === true && c.semesterId === cur && (!c.effectiveDate || today >= c.effectiveDate);
        if (isGrade9GraduationActive(cfg, cur, d1) !== want(cfg, d1)) return false;
        const [lo, hi] = d1 <= d2 ? [d1, d2] : [d2, d1];
        if (isGrade9GraduationActive(cfg, cur, lo) && !isGrade9GraduationActive(cfg, cur, hi)) return false;
        if (cfg) for (const other of ['115-1', '115-2', '116-1', '116-2', null, '']) if (other !== cfg.semesterId && isGrade9GraduationActive(cfg, other, hi)) return false;
        return true;
    }));
runProp('[九年級畢業] buildGrade9Config：格式不是 YYYY-MM-DD 的生效日丟錯；格式合法或空白者不丟錯，且 semesterId 取自目前學期、enabled 轉為布林', fc.property(
    fc.oneof(isoDay, fc.constantFrom('', '  ', undefined, null), fc.string({ maxLength: 12 })), fc.constantFrom(true, false, 0, 1, 'x', undefined), semIdArb,
    (eff, en, cur) => {
        const t = String(eff || '').trim();
        const fmtOk = t === '' || /^\d{4}-\d{2}-\d{2}$/.test(t);
        let cfg = null, threw = false;
        try { cfg = buildGrade9Config(cur, en, eff); } catch (_) { threw = true; }
        return fmtOk ? (!threw && cfg.semesterId === cur && cfg.enabled === !!en && cfg.effectiveDate === t) : threw;
    }));

/* ════════════════════════════════════════════════════════════════
 * [紀錄排序] 紀錄排序
 * ════════════════════════════════════════════════════════════════ */
const recArb = fc.record({
    recordId: fc.stringMatching(/^r[0-9]{1,3}$/), date: fc.constantFrom('2026-12-01', '2026-12-02', '2027-01-05', undefined),
    period: fc.constantFrom('第一節', '第二節', '第五節', '第八節', '第九節', undefined),
    createdAt: fc.oneof(fc.constantFrom('2026-11-01T00:00:00.000Z', '2026-11-02T00:00:00.000Z', 'bad', undefined), fc.integer({ min: 0, max: 2e12 }), fc.constant({ toMillis: () => 5 }), fc.constant({ seconds: 7 })),
    originalTeacher: fc.constantFrom('王', '李', '陳10', '陳2', undefined), className: fc.constantFrom('701', '702', '1001', undefined), type: fc.constantFrom('代課', '調課', undefined),
});
runProp('[紀錄排序] sortRecordsForView：是輸入的排列（多重集相同）、不改輸入、冪等、未知 mode 等同預設；依序兩兩不違反該 mode 的比較鍵', fc.property(
    fc.array(recArb, { maxLength: 10 }), fc.constantFrom(...RECORD_SORT_MODES.map(m => m.key), 'zzz', undefined, '', 'constructor'),
    (recs, mode) => {
        const before = JSON.stringify(recs);
        const out = sortRecordsForView(recs, mode);
        if (JSON.stringify(recs) !== before || out === recs || out.length !== recs.length) return false;
        const key = (r) => JSON.stringify(r);
        if (!same(out.map(key).sort(), recs.map(key).sort())) return false;
        if (!same(sortRecordsForView(out, mode), out)) return false;
        const eff = RECORD_SORT_MODES.some(m => m.key === mode) ? mode : DEFAULT_RECORD_SORT;
        if (!same(sortRecordsForView(recs, undefined), sortRecordsForView(recs, DEFAULT_RECORD_SORT))) return false;
        if (eff !== mode && !same(sortRecordsForView(recs, mode), sortRecordsForView(recs, DEFAULT_RECORD_SORT))) return false;
        // 鍵單調（只斷言單調性，不假設 locale 順序）
        const ms = (v) => (v == null ? 0 : typeof v === 'number' ? v : typeof v.toMillis === 'function' ? v.toMillis() : typeof v.seconds === 'number' ? v.seconds * 1000 : (Number.isNaN(Date.parse(v)) ? 0 : Date.parse(v)));
        for (let i = 1; i < out.length; i++) {
            const a = out[i - 1], b = out[i];
            if (eff === 'created' && ms(a.createdAt) < ms(b.createdAt)) return false;
            if (eff === 'dateDesc' && String(a.date ?? '') < String(b.date ?? '')) return false;
            if (eff === 'dateAsc' && String(a.date ?? '') > String(b.date ?? '')) return false;
        }
        return true;
    }));

/* ════════════════════════════════════════════════════════════════
 * [影響分析] 課表異動影響分析：排除「自己」時不得連帶排除其他紀錄
 * ════════════════════════════════════════════════════════════════ */
const SCHED = [
    { weekday: '週一', period: '第一節', className: '701', teacher: 'A' }, { weekday: '週一', period: '第二節', className: '701', teacher: 'B' },
    { weekday: '週二', period: '第一節', className: '702', teacher: 'C' }, { weekday: '週二', period: '第二節', className: '702', teacher: 'A' },
];
const DAYS = [['2030-01-07', '週一'], ['2030-01-08', '週二']];
const slotArb = fc.record({ d: fc.constantFrom(...DAYS), period: fc.constantFrom('第一節', '第二節'), className: fc.constantFrom('701', '702') });
const swapBody = (s, t) => ({ type: '調課', originalTeacher: s.who, swapTeacher: t.who, date: s.d[0], weekday: s.d[1], period: s.period, className: s.className,
    swapDate: t.d[0], swapWeekday: t.d[1], swapPeriod: t.period });
const teacherPick = fc.constantFrom('A', 'B', 'C', 'Z');
const swapArb = fc.tuple(slotArb, teacherPick, slotArb, teacherPick).map(([s, a, t, b]) => swapBody({ ...s, who: a }, { ...t, who: b }));
const impactCase = fc.record({
    recs: fc.array(swapArb, { minLength: 1, maxLength: 5 }),
    froms: fc.array(fc.constantFrom('q1', 'q2', 'q3'), { minLength: 5, maxLength: 5 }),
    reqs: fc.array(swapArb, { maxLength: 3 }),
    reqIds: fc.array(fc.constantFrom('q1', 'q2', 'q3', 'q4'), { minLength: 3, maxLength: 3 }),
    selfInList: fc.boolean(),
});
runProp('[影響分析] findScheduleImpact：每筆紀錄／申請的影響原因，等於「只排除它自己與其來源申請」後重算的結果（含 established 內同一物件參考）', fc.property(impactCase, ({ recs, froms, reqs, reqIds, selfInList }) => {
    const established = recs.map((r, i) => ({ ...r, recordId: `rec${i}`, fromRequestId: froms[i], status: 'approved', createdAt: `2030-01-0${i + 1}` }));
    const requests = reqs.map((r, i) => ({ ...r, reqId: reqIds[i], status: 'pending_approval' }));
    const records = selfInList ? [...established, established[0]] : established;
    const teachers = ['A', 'B', 'C'];
    const got = findScheduleImpact({ scheduleData: SCHED, teachers, requests, records, today: '' });
    // 獨立 oracle
    const known = new Set([...teachers, ...SCHED.map(c => c.teacher)]);
    const key = (r) => r.recordId || r.reqId || r.id;
    const reasonsOf = (item) => {
        const out = [];
        const others = established.filter(r => r !== item && key(r) !== key(item) && !(item.reqId && r.fromRequestId === item.reqId));
        const eff = applySwapsToSchedule(SCHED, others, item.date);
        const roles = [['原任課教師', item.originalTeacher], item.type === '調課' ? ['互換教師', item.swapTeacher] : ['代課教師', item.substituteTeacher]];
        for (const [label, name] of roles) if (name && !known.has(name)) out.push(`${label}「${name}」已不在教師名單與課表中`);
        const check = (label, date, weekday, period, expected) => {
            if (!date || !period || !item.className || !expected) return;
            const eff2 = date === item.date ? eff : applySwapsToSchedule(SCHED, others, date);
            const c = eff2.find(x => x.weekday === weekday && x.period === period && x.className === item.className);
            if (!c) out.push(`課表已沒有${weekday || ''}${period} ${item.className} 的課（${label}）`);
            else if (c.teacher !== expected) out.push(`${label}：${weekday || ''}${period} ${item.className} 現在是「${c.teacher}」的課，與申請的「${expected}」不符`);
        };
        check('時段 A', item.date, item.weekday, item.period, item.originalTeacher);
        check('時段 B', item.swapDate, item.swapWeekday, item.swapPeriod, item.swapTeacher);
        return out;
    };
    const want = { requests: requests.map(i => ({ item: i, reasons: reasonsOf(i) })).filter(x => x.reasons.length), records: [...new Set(records.filter(isEstablishedRecord))].map(i => ({ item: i, reasons: reasonsOf(i) })).filter(x => x.reasons.length) };
    // 實作對 records 逐筆分析（含重複參考會各分析一次）
    const wantRecords = records.filter(isEstablishedRecord).map(i => ({ item: i, reasons: reasonsOf(i) })).filter(x => x.reasons.length);
    return same(got.requests.map(x => x.reasons), want.requests.map(x => x.reasons)) && same(got.records.map(x => x.reasons), wantRecords.map(x => x.reasons));
}));

/* ════════════════════════════════════════════════════════════════
 * [併發核准]／[併發代發] 併發模型：fake Firestore（樂觀並行交易）＋ recordsLock 序號鎖
 * ════════════════════════════════════════════════════════════════ */
const LOCK = 'lock';
class Err extends Error { constructor(code, m) { super(m || code); this.code = code; } }

/** tick：讓出點；交錯模式由 fc.scheduler 控制，循序模式直接略過。 */
function makeStore(tick) {
    const docs = new Map();                                   // path → { data, version }
    const ver = (p) => (docs.get(p) ? docs.get(p).version : 0);
    const snap = (p) => { const d = docs.get(p); return { exists: () => !!d, data: () => (d ? structuredClone(d.data) : undefined) }; };
    const put = (p, data) => docs.set(p, { data: structuredClone(data), version: ver(p) + 1 });
    return {
        docs, tick, snap, put,
        async getDoc(p) { await tick(); return snap(p); },
        async setDoc(p, data) { await tick(); put(p, data); },
        async deleteDoc(p) { await tick(); docs.delete(p); },
        /** 範圍查詢（date 或 swapDate 落在範圍內的已成立紀錄）；模型直接掃全表。 */
        async queryRange({ startDate, endDate }) {
            await tick();
            const inR = (d) => !!d && d >= startDate && d <= endDate;
            return [...docs].filter(([p]) => p.startsWith('rec/') && !p.endsWith('/detail'))
                .map(([p, d]) => ({ ...structuredClone(d.data), recordId: p.slice(4) })).filter(r => inR(r.date) || inR(r.swapDate));
        },
        /** 樂觀並行交易：commit 時若本次讀過的任一文件 version 已變，放棄寫入並重跑 callback，最多 5 次。 */
        async runTransaction(fn) {
            for (let attempt = 1; attempt <= 5; attempt++) {
                const reads = new Map(), writes = [];
                const tx = {
                    get: async (p) => { await tick(); reads.set(p, ver(p)); return snap(p); },
                    set: (p, d) => writes.push(['set', p, d]),
                    update: (p, d) => writes.push(['update', p, d]),
                };
                const result = await fn(tx);
                let clean = true;                                     // 以下為同步段（commit 為原子）
                for (const [p, v] of reads) if (ver(p) !== v) { clean = false; break; }
                if (!clean) continue;
                for (const [op, p, d] of writes) put(p, op === 'set' ? d : { ...(docs.get(p) ? docs.get(p).data : {}), ...d });
                return result;
            }
            throw new Err('aborted', '交易衝突（重試 5 次仍失敗）');
        },
    };
}
const readSeqOf = (st) => async () => { const s = await st.getDoc(LOCK); return s.exists() ? Number(s.data().seq) || 0 : 0; };

/** approveRequest 的步驟：預讀 → 重驗 → 先寫私有明細 → 序號鎖交易 → 失敗清孤兒明細。unsafe＝交易內不讀序號鎖（負向對照）。 */
async function approveModel(st, reqId, recordId, { unsafe = false } = {}) {
    const pre = await st.getDoc(`req/${reqId}`);
    if (!pre.exists()) throw new Err('REQUEST_NOT_FOUND');
    const preReq = { ...pre.data(), reqId };
    if (preReq.status !== 'pending_approval') throw new Err('ALREADY_PROCESSED');
    let detailWritten = false, done = false;
    try {
        await runWithRecordsGuard({
            readSeq: readSeqOf(st),
            backoff: () => st.tick(),
            verify: async () => {
                const hit = await verifyNoAssignmentConflict(preReq, st.queryRange);
                if (hit) throw new Err('ASSIGNMENT_CONFLICT');
                const b = checkBatchApprovable(preReq, [], []);
                if (!b.ok) throw new Err(b.code);
            },
            commit: async (seq) => {
                if (!detailWritten) {
                    const d = await st.getDoc(`reqDetail/${reqId}`);
                    if (!d.exists() && preReq.hasDetail === true) throw new Err('DETAIL_MISSING');
                    if (d.exists()) await st.setDoc(`recDetail/${recordId}`, d.data());
                    detailWritten = true;
                }
                await st.runTransaction(async (tx) => {
                    const s = await tx.get(`req/${reqId}`);
                    if (!s.exists()) throw new Err('REQUEST_NOT_FOUND');
                    if (s.data().status !== 'pending_approval') throw new Err('ALREADY_PROCESSED');
                    const next = unsafe ? seq + 1 : assertSeqUnchanged(await tx.get(LOCK), seq);
                    const rec = { ...s.data(), status: 'approved', fromRequestId: reqId };
                    delete rec.hasDetail;
                    tx.set(`rec/${recordId}`, rec);
                    tx.set(LOCK, { seq: next });
                    tx.update(`req/${reqId}`, { status: 'approved' });
                });
                done = true;
            },
        });
    } catch (e) {
        if (detailWritten && !done) { try { await st.deleteDoc(`recDetail/${recordId}`); } catch (_) { /* 孤兒明細無害 */ } }
        throw e;
    }
}
/** commitAdminRecords 的步驟（單筆或批次全有或全無）。 */
async function adminModel(st, payloads, recordIds, { unsafe = false } = {}) {
    let done = false;
    await runWithRecordsGuard({
        readSeq: readSeqOf(st),
        backoff: () => st.tick(),
        verify: async () => { for (const p of payloads) if (await verifyNoAssignmentConflict(p, st.queryRange)) throw new Err('ASSIGNMENT_CONFLICT'); },
        commit: async (seq) => {
            await st.runTransaction(async (tx) => {
                const next = unsafe ? seq + 1 : assertSeqUnchanged(await tx.get(LOCK), seq);
                payloads.forEach((p, i) => tx.set(`rec/${recordIds[i]}`, { ...p, status: 'approved', initiatedByRole: 'admin' }));
                tx.set(LOCK, { seq: next });
            });
            done = true;
        },
    });
    return done;
}

/** 世界：3 位教師、2 班、2 日、2 節；代課申請彼此高度重疊。 */
const T3 = ['T0', 'T1', 'T2'], C2 = ['C0', 'C1'], D2 = ['2030-03-04', '2030-03-05'], P2 = ['第一節', '第二節'];
const specArb = fc.record({
    orig: fc.constantFrom(...T3), sub: fc.constantFrom(...T3), cls: fc.constantFrom(...C2), date: fc.constantFrom(...D2), period: fc.constantFrom(...P2), detail: fc.boolean(),
}).filter(s => s.orig !== s.sub);
const reqDoc = (s) => ({ type: '代課', status: 'pending_approval', date: s.date, period: s.period, className: s.cls, originalTeacher: s.orig, substituteTeacher: s.sub, initiatedBy: `i-${s.orig}`, hasDetail: s.detail });
const payloadOf = (s) => ({ type: '代課', date: s.date, period: s.period, className: s.cls, originalTeacher: s.orig, substituteTeacher: s.sub, initiatedBy: `i-${s.orig}` });
function seedRequests(st, specs) {
    specs.forEach((s, i) => {
        st.put(`req/q${i}`, reqDoc(s));
        if (s.detail) st.put(`reqDetail/q${i}`, { leaveType: '事假', reason: `r${i}`, allowedTeacherIds: [s.orig, s.sub] });
    });
}
/** 獨立 oracle（只看紀錄本身）：代課者同日同節至多一筆；同班同日同節同原任課者至多一筆。 */
function duplicateAssignments(st) {
    const recs = [...st.docs].filter(([p]) => p.startsWith('rec/') && !p.endsWith('/detail')).map(([p, d]) => ({ id: p.slice(4), ...d.data }));
    const cnt = (keyOf) => { const m = new Map(); for (const r of recs) m.set(keyOf(r), (m.get(keyOf(r)) || 0) + 1); return [...m].filter(([, n]) => n > 1).map(([k]) => k); };
    return [...cnt(r => `sub|${r.substituteTeacher}|${r.date}|${r.period}`), ...cnt(r => `cls|${r.className}|${r.originalTeacher}|${r.date}|${r.period}`)];
}
/** 終態不變量（[併發核准]＋[併發代發] 的資料面）：回傳違反清單。 */
function finalViolations(st, successes) {
    const bad = [];
    const dup = duplicateAssignments(st);
    if (dup.length) bad.push(`重複指派：${dup.join(';')}`);
    const recs = [...st.docs].filter(([p]) => p.startsWith('rec/') && !p.endsWith('/detail')).map(([p, d]) => ({ id: p.slice(4), ...d.data }));
    const seq = st.docs.get(LOCK) ? st.docs.get(LOCK).data.seq : 0;
    if (seq !== successes) bad.push(`序號 ${seq} ≠ 成功次數 ${successes}`);
    const byReq = new Map();
    for (const r of recs) if (r.fromRequestId) byReq.set(r.fromRequestId, (byReq.get(r.fromRequestId) || 0) + 1);
    for (const [k, n] of byReq) if (n > 1) bad.push(`申請 ${k} 成立 ${n} 筆`);
    for (const [p, d] of st.docs) {
        if (p.startsWith('req/') && !p.includes('Detail')) {
            const id = p.slice(4);
            if ((d.data.status === 'approved') !== byReq.has(id)) bad.push(`申請 ${id} 狀態 ${d.data.status} 與紀錄不一致`);
        }
        if (p.startsWith('recDetail/') && !st.docs.has(`rec/${p.slice(10)}`)) bad.push(`孤兒明細 ${p}`);
    }
    for (const r of recs) {
        if ('leaveType' in r || 'reason' in r || 'hasDetail' in r) bad.push(`父文件含敏感或暫態欄位 ${r.id}`);
        if (r.fromRequestId) {
            const reqHad = st.docs.has(`reqDetail/${r.fromRequestId}`);
            const d = st.docs.get(`recDetail/${r.id}`);
            if (reqHad !== !!d) bad.push(`紀錄 ${r.id} 與明細存在性不一致`);
            if (reqHad && d && !same(d.data, st.docs.get(`reqDetail/${r.fromRequestId}`).data)) bad.push(`紀錄 ${r.id} 明細內容或名單被改動`);
        } else if (st.docs.has(`recDetail/${r.id}`)) bad.push(`代發紀錄 ${r.id} 不應有明細`);
    }
    return bad;
}

// 定義域：同一批次內各筆彼此不衝突（批次內互相衝突由送出前的整批模擬負責，不屬於序號鎖協定）
const clashes = (x, y) => (x.sub === y.sub && x.date === y.date && x.period === y.period) || (x.cls === y.cls && x.orig === y.orig && x.date === y.date && x.period === y.period);
const opsArb = fc.record({
    specs: fc.array(specArb, { minLength: 2, maxLength: 4 }),
    ops: fc.array(fc.oneof(
        fc.record({ k: fc.constant('approve'), i: fc.integer({ min: 0, max: 3 }) }),
        fc.record({ k: fc.constant('admin'), s: specArb }),
        fc.record({ k: fc.constant('adminBatch'), s: specArb, t: specArb }).filter(o => !clashes(o.s, o.t))), { minLength: 2, maxLength: 4 }),
});
let raceStats = { runs: 0, conflicts: 0, successes: 0 };
async function runConcurrent(s, { specs, ops }, { unsafe = false } = {}) {
    const st = makeStore(() => s.schedule(Promise.resolve()));
    seedRequests(st, specs);
    let n = 0;
    const jobs = ops.map((op, j) => {
        const rid = `R${j}`;
        const run = op.k === 'approve' ? () => approveModel(st, `q${op.i % specs.length}`, rid, { unsafe }).then(() => true)
            : op.k === 'admin' ? () => adminModel(st, [payloadOf(op.s)], [rid], { unsafe })
                : () => adminModel(st, [payloadOf(op.s), payloadOf(op.t)], [rid, `${rid}b`], { unsafe });
        return run().then(ok => ({ ok }), err => ({ err: err.code || err.message }));
    });
    const results = await s.waitFor(Promise.all(jobs));
    const successes = results.filter(r => r.ok).length;
    const unexpected = results.filter(r => r.err && !['ASSIGNMENT_CONFLICT', 'ALREADY_PROCESSED'].includes(r.err));
    raceStats.runs++; raceStats.successes += successes; raceStats.conflicts += results.filter(r => r.err === 'ASSIGNMENT_CONFLICT').length;
    return { st, results, successes, unexpected, violations: finalViolations(st, successes) };
}

await runPropAsync('[併發核准]／[併發代發] 併發交錯（fc.scheduler）：任意交錯下，核准與代發的終態無重複指派、序號＝成功次數、同一申請只成立一筆、私有明細與父紀錄成對且不留孤兒', fc.asyncProperty(fc.scheduler(), opsArb, async (s, c) => {
    const r = await runConcurrent(s, c);
    return r.violations.length === 0 && r.unexpected.length === 0;
}), { heavy: true, numRuns: Math.max(getNumRuns({ heavy: true }), 150) });

// 負向對照：交易內不讀序號鎖時，同一模型必須找得到重複指派（證明模型與終態檢查本身有偵測力）
{
    const control = await fc.check(fc.asyncProperty(fc.scheduler(), opsArb, async (s, c) => (await runConcurrent(s, c, { unsafe: true })).violations.length === 0), { seed: 20261209, numRuns: 400 });
    await runPropAsync('[併發核准] 模型負向對照：拿掉交易內的序號鎖讀取後，模型找得到違反（確認偵測力）', fc.asyncProperty(fc.constant(0), async () => control.failed), { numRuns: 1 });
}
runProp('[併發核准] 模型防空洞：併發案例中確有成功成立與衝堂擋下', fc.property(fc.constant(0), () => {
    if (raceStats.runs >= 100) { if (!(raceStats.successes > 0 && raceStats.conflicts > 0)) { console.error(`    ${JSON.stringify(raceStats)}`); return false; } }
    return true;
}), { numRuns: 1 });

/* ── 循序狀態機（fc.commands）：真實模型 vs. 純 JS 參考模型，逐步比對結果與終態 ── */
class NewReq { constructor(spec) { this.spec = spec; } check() { return true; } toString() { return `NewReq(${this.spec.sub}@${this.spec.date}${this.spec.period}/${this.spec.cls}/${this.spec.orig})`; }
    async run(m, r) { const id = `q${m.reqs.length}`; seedRequests({ put: (p, d) => r.st.put(p.replace(/q\d+/, id), d) }, [this.spec]); m.reqs.push({ id, spec: this.spec, status: 'pending' }); } }
class Approve { constructor(i) { this.i = i; } check(m) { return m.reqs.length > 0; } toString() { return `Approve(#${this.i})`; }
    async run(m, r) {
        const q = m.reqs[this.i % m.reqs.length];
        const sp = q.spec;
        const clash = m.recs.some(x => (x.sub === sp.sub && x.date === sp.date && x.period === sp.period) || (x.cls === sp.cls && x.orig === sp.orig && x.date === sp.date && x.period === sp.period));
        const want = q.status !== 'pending' ? 'ALREADY_PROCESSED' : clash ? 'ASSIGNMENT_CONFLICT' : 'ok';
        let got = 'ok';
        try { await approveModel(r.st, q.id, `S${m.n++}`); } catch (e) { got = e.code; }
        if (got !== want) throw new Error(`approve 結果 ${got}，預期 ${want}`);
        if (want === 'ok') { q.status = 'approved'; m.recs.push(sp); m.seq++; }
    } }
class Reject { constructor(i) { this.i = i; } check(m) { return m.reqs.length > 0; } toString() { return `Reject(#${this.i})`; }
    async run(m, r) { const q = m.reqs[this.i % m.reqs.length]; if (q.status === 'pending') { r.st.put(`req/${q.id}`, { ...r.st.docs.get(`req/${q.id}`).data, status: 'rejected' }); q.status = 'rejected'; } } }
class Admin { constructor(spec) { this.spec = spec; } check() { return true; } toString() { return `Admin(${this.spec.sub}@${this.spec.date}${this.spec.period}/${this.spec.cls}/${this.spec.orig})`; }
    async run(m, r) {
        const sp = this.spec;
        const clash = m.recs.some(x => (x.sub === sp.sub && x.date === sp.date && x.period === sp.period) || (x.cls === sp.cls && x.orig === sp.orig && x.date === sp.date && x.period === sp.period));
        let got = 'ok';
        try { await adminModel(r.st, [payloadOf(sp)], [`S${m.n++}`]); } catch (e) { got = e.code; }
        if (got !== (clash ? 'ASSIGNMENT_CONFLICT' : 'ok')) throw new Error(`admin 結果 ${got}，預期 ${clash ? 'ASSIGNMENT_CONFLICT' : 'ok'}`);
        if (!clash) { m.recs.push(sp); m.seq++; }
    } }
class Audit { check() { return true; } toString() { return 'Audit'; }
    async run(m, r) { const v = finalViolations(r.st, m.seq); if (v.length) throw new Error(v.join(';')); } }
await runPropAsync('[併發核准]／[併發代發] 循序狀態機（fc.commands）：核准、駁回、代發的每一步結果與獨立參考模型一致，每步後終態不變量成立', fc.asyncProperty(
    fc.commands([specArb.map(s => new NewReq(s)), fc.nat(5).map(i => new Approve(i)), fc.nat(5).map(i => new Reject(i)), specArb.map(s => new Admin(s)), fc.constant(new Audit())], { maxCommands: 18 }),
    async (cmds) => {
        const st = makeStore(async () => {});
        await fc.asyncModelRun(() => ({ model: { reqs: [], recs: [], n: 0, seq: 0 }, real: { st } }), cmds);
        return finalViolations(st, [...st.docs].filter(([p]) => p === LOCK).length ? st.docs.get(LOCK).data.seq : 0).length === 0;
    }), { heavy: true });

if (exhaustFailed > 0) { console.error(`  ✗ 全列舉項目有 ${exhaustFailed} 項不符`); process.exit(1); }
finish();
