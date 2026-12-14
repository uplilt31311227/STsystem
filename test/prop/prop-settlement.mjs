/**
 * 屬性測試：月結算與逐人門檻
 *
 * 對應歷史 bug（commit 短 hash 為修正該 bug 的提交）：
 *   [月結算]  月結算排除非核准／刪除旗標紀錄；寒暑假實際時數以 0 為下限
 *   [每週節數]  每週節數去重、同名與名冊外教師、紀錄順序、假別對照
 *   [逐人門檻]  逐人門檻三方合併、基本節數文字往返、公付假別清單、節次常數
 *   [自我調課紀錄]  （結算連動）符合自我調課形狀的紀錄不增減任何人的時數
 *
 * 通過只代表「已測試未見失敗案例」，不代表已證明。
 * 執行：node test/prop/prop-settlement.mjs
 */
import { fc, runProp, finish } from '../helpers/prop-harness.mjs';
import { SettlementCalculator, parseBaseMapText, formatBaseMapText } from '../../src/js/modules/settlementCalculator.js';
import { mergeBaseMapEdits } from '../../src/js/modules/settlementInputs.js';
import { LEAVE_TYPES, SWAP_CODES, noDeductCodesAndLabels, findLeaveType } from '../../src/js/modules/leaveTypes.js';
import { PERIOD_ORDER, periodIndex } from '../../src/js/modules/periods.js';
import { ScheduleParser } from '../../src/js/modules/scheduleParser.js';

const calc = new SettlementCalculator();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const normName = (s) => String(s == null ? '' : s).replace(/　/g, ' ').trim();

const NAMES = ['王大明', '李小華', '張三', '陳四', '趙五', '錢六'];
const WEEKDAYS = ['週一', '週二', '週三'];
const PERIODS4 = ['第一節', '第二節', '第三節', '第四節'];
const CLASSES = ['A', 'B', 'C'];
const WS = ['', ' ', '　', '  ', ' 　'];
const STATUSES = [undefined, null, '', 'approved', 'rejected', 'pending', 'pending_swap_consent', 'pending_approval', 'weird'];
const LEAVE_VALUES = [...LEAVE_TYPES.flatMap(t => [t.code, t.label]), 'swap', '調課', 'weird', undefined, ''];
const FREQS = [undefined, null, 1, 2, '2', true, '1', false];

const wsArb = fc.constantFrom(...WS);
const personIdx = fc.nat({ max: 5 });

const courseArb = fc.record({
    t: personIdx, weekday: fc.constantFrom(...WEEKDAYS), period: fc.constantFrom(...PERIODS4),
    className: fc.constantFrom(...CLASSES), frequency: fc.constantFrom(...FREQS), pre: wsArb, post: wsArb,
});
const recArb = fc.record({
    date: fc.constantFrom('2025-09-01', '2025-09-02', '2025-09-15', '2025-09-30', '2025-10-01', '2025-08-31'),
    type: fc.constantFrom('代課', '調課', 'swap', undefined),
    status: fc.constantFrom(...STATUSES),
    deleted: fc.constantFrom(true, false, undefined), isDeleted: fc.constantFrom(true, false, undefined),
    o: personIdx, s: personIdx, leaveType: fc.constantFrom(...LEAVE_VALUES),
    oPre: wsArb, sPost: wsArb,
});
const scenArb = fc.record({
    roster: fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
    hasId: fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
    courses: fc.array(courseArb, { maxLength: 18 }),
    records: fc.array(recArb, { maxLength: 10 }),
    weeks: fc.integer({ min: 0, max: 6 }),
});

const idOf = (sc, i) => (sc.roster[i] && sc.hasId[i] ? `id_${i}` : undefined);
const buildRoster = (sc) => NAMES.map((n, i) => (sc.roster[i] ? { name: n, ...(idOf(sc, i) ? { teacherId: idOf(sc, i) } : {}) } : null)).filter(Boolean);
const buildSchedule = (sc) => sc.courses.map(c => ({
    teacher: `${c.pre}${NAMES[c.t]}${c.post}`, weekday: c.weekday, period: c.period, className: c.className,
    ...(c.frequency === undefined ? {} : { frequency: c.frequency }),
}));
const buildRecords = (sc) => sc.records.map((r, i) => ({
    id: `r${i}`, date: r.date, type: r.type, status: r.status, deleted: r.deleted, isDeleted: r.isDeleted,
    originalTeacher: `${r.oPre}${NAMES[r.o]}`, substituteTeacher: `${NAMES[r.s]}${r.sPost}`,
    originalTeacherId: idOf(sc, r.o), substituteTeacherId: idOf(sc, r.s), leaveType: r.leaveType,
}));
const run = (sc, { schedule, records, roster } = {}) => {
    const sch = schedule ?? buildSchedule(sc);
    const ros = roster ?? buildRoster(sc);
    const rows = calc.calculate(114, 9, sch, records ?? buildRecords(sc), ros, { segments: [{ schedule: sch, teachers: ros, weeks: sc.weeks }] });
    return { rows: JSON.parse(JSON.stringify(rows)), warnings: [...rows.warnings] };
};
const canon = (out) => ({ rows: [...out.rows].map(r => JSON.stringify(r)).sort(), warnings: [...out.warnings].sort() });

// 獨立 oracle：成立、當月、不扣假別
const NO_DEDUCT = new Set([...LEAVE_TYPES.filter(t => !t.deduct).flatMap(t => [t.code, t.label]), 'swap', '調課']);
const effective = (r) => !r.deleted && !r.isDeleted && (r.status === undefined || r.status === null || r.status === '' || r.status === 'approved');
const inMonth = (r) => r.date.startsWith('2025-09');
const isSwapType = (r) => r.type === 'swap' || r.type === '調課';
const oracleCounts = (records) => {
    const sub = new Map(), subd = new Map();
    for (const r of records.filter(x => effective(x) && inMonth(x))) {
        if (!isSwapType(r)) sub.set(normName(r.substituteTeacher), (sub.get(normName(r.substituteTeacher)) || 0) + 1);
        if (!isSwapType(r) && !NO_DEDUCT.has(r.leaveType || '')) subd.set(normName(r.originalTeacher), (subd.get(normName(r.originalTeacher)) || 0) + 1);
    }
    return { sub, subd };
};
const oracleWeekly = (schedule, name) => {
    const slots = new Map();
    for (const c of schedule) {
        if (normName(c.teacher) !== name) continue;
        const k = `${c.weekday}|${c.period}`;
        const cur = slots.get(k) || { weekly: false, classes: new Set() };
        const f = c.frequency;
        if (f === true || f === 2 || f === '2') cur.classes.add(String(c.className ?? '').trim()); else cur.weekly = true;
        slots.set(k, cur);
    }
    let total = 0;
    for (const v of slots.values()) total += v.weekly ? 1 : Math.min(1, 0.5 * v.classes.size);
    return { total, slotCount: slots.size };
};

// ═══════════════ [月結算] ═══════════════
runProp('[月結算] P1 calculate(R) 與只保留成立紀錄後的 calculate 逐列相等', fc.property(scenArb, (sc) => {
    const records = buildRecords(sc);
    const kept = records.filter(r => calc.isEffectiveRecord(r));
    return same(run(sc, { records }), run(sc, { records: kept }));
}));

runProp('[月結算] P1b isEffectiveRecord 與獨立 oracle 一致（僅無 status 或 approved 且未刪除）', fc.property(
    fc.constantFrom(...STATUSES), fc.constantFrom(true, false, undefined), fc.constantFrom(true, false, undefined), (status, deleted, isDeleted) =>
        calc.isEffectiveRecord({ status, deleted, isDeleted }) === effective({ status, deleted, isDeleted })));

runProp('[月結算] P2 每列 actualHours ≥ 0、overtimeHours ≥ 0（含 0 週的寒暑假）', fc.property(scenArb, (sc) =>
    run(sc).rows.every(r => r.actualHours >= 0 && r.overtimeHours >= 0)));

runProp('[月結算] P3 彙總與明細同口徑，且等於獨立 oracle 的代課／被代課筆數', fc.property(scenArb, (sc) => {
    const records = buildRecords(sc);
    const { rows } = run(sc, { records });
    const detail = calc.getMonthlyDetailRows(records, 114, 9);
    const sumSub = rows.reduce((n, r) => n + r.substituteHours, 0);
    const sumSubd = rows.reduce((n, r) => n + r.substitutedHours, 0);
    const o = oracleCounts(records);
    const osub = [...o.sub.values()].reduce((a, b) => a + b, 0);
    const osubd = [...o.subd.values()].reduce((a, b) => a + b, 0);
    return sumSub === detail.filter(d => d.type === '代課').length && sumSub === osub
        && sumSubd === detail.filter(d => d.deducted).length && sumSubd === osubd
        && detail.length === records.filter(r => effective(r) && inMonth(r)).length;
}));

runProp('[月結算] P4 加入非成立（待審、駁回、刪除旗標）或他月紀錄不改變輸出', fc.property(
    scenArb, fc.array(recArb, { maxLength: 6 }), fc.array(fc.nat({ max: 20 }), { minLength: 6, maxLength: 6 }), (sc, extra, pos) => {
        const records = buildRecords(sc);
        const junk = extra.map((r, i) => {
            const base = buildRecords({ ...sc, records: [r] })[0];
            const kind = i % 4;
            const j = { ...base, id: `junk${i}` };
            if (kind === 0) j.status = 'pending_approval';
            else if (kind === 1) j.status = 'rejected';
            else if (kind === 2) { j.deleted = true; j.status = undefined; }
            else j.date = '2025-10-05';
            return j;
        });
        const mixed = [...records];
        junk.forEach((j, i) => mixed.splice(pos[i] % (mixed.length + 1), 0, j));
        return same(run(sc, { records }), run(sc, { records: mixed }));
    }));

// ═══════════════ [每週節數] ═══════════════
runProp('[每週節數] P1 課表任一列複製 k 份，weeklyHours／originalHours 與整體輸出不變', fc.property(
    scenArb, fc.nat({ max: 17 }), fc.integer({ min: 1, max: 4 }), (sc, idx, k) => {
        const schedule = buildSchedule(sc);
        fc.pre(schedule.length > 0);
        const row = schedule[idx % schedule.length];
        return same(run(sc, { schedule }), run(sc, { schedule: [...schedule, ...Array.from({ length: k }, () => ({ ...row }))] }));
    }));

runProp('[每週節數] P2 每週節數＝逐槽位獨立 oracle；≤ 不同 (星期,節次) 槽位數', fc.property(scenArb, (sc) => {
    const schedule = buildSchedule(sc);
    const { rows } = run(sc, { schedule });
    for (const n of NAMES) {
        const o = oracleWeekly(schedule, n);
        if (calc.getTeacherWeeklyHours(schedule, n) !== o.total || o.total > o.slotCount) return false;
        const row = rows.find(r => normName(r.teacherName) === n);
        if (o.slotCount > 0 && (!row || row.weeklyHours !== o.total || row.originalHours !== o.total * sc.weeks)) return false;
    }
    return true;
}));

runProp('[每週節數] P2b 只含隔週列的槽位貢獻 === min(1, 0.5 × 不同班數)', fc.property(
    fc.array(fc.constantFrom('A', 'B', 'C', 'D'), { minLength: 1, maxLength: 8 }), fc.constantFrom(2, '2', true), (classes, f) => {
        const schedule = classes.map(c => ({ teacher: '王大明', weekday: '週一', period: '第一節', className: c, frequency: f }));
        return calc.getTeacherWeeklyHours(schedule, '王大明') === Math.min(1, 0.5 * new Set(classes).size);
    }));

runProp('[每週節數] P3 紀錄排列順序無關（rows 與 warnings 的集合相等）', fc.property(
    scenArb, fc.array(fc.integer({ min: 0, max: 1000 }), { minLength: 10, maxLength: 10 }), (sc, keys) => {
        const records = buildRecords(sc);
        const shuffled = records.map((r, i) => ({ r, k: keys[i] })).sort((a, b) => a.k - b.k).map(x => x.r);
        return same(canon(run(sc, { records })), canon(run(sc, { records: shuffled })));
    }));

runProp('[每週節數] P4 姓名首尾／全形空白變體不新增列、數值不變', fc.property(
    scenArb, fc.array(wsArb, { minLength: 6, maxLength: 6 }), (sc, pads) => {
        const clean = (s) => s;
        const plainSched = buildSchedule(sc).map(c => ({ ...c, teacher: normName(c.teacher) }));
        const plainRecs = buildRecords(sc).map(r => ({ ...r, originalTeacher: normName(r.originalTeacher), substituteTeacher: normName(r.substituteTeacher) }));
        const plainRoster = buildRoster(sc).map(t => ({ ...t, name: clean(t.name) }));
        const padRoster = plainRoster.map((t, i) => ({ ...t, name: `${pads[i % 6]}${t.name}${pads[(i + 1) % 6]}` }));
        const padSched = plainSched.map((c, i) => ({ ...c, teacher: `${pads[i % 6]}${c.teacher}${pads[(i + 2) % 6]}` }));
        const padRecs = plainRecs.map((r, i) => ({ ...r, originalTeacher: `${pads[i % 6]}${r.originalTeacher}`, substituteTeacher: `${r.substituteTeacher}${pads[(i + 3) % 6]}` }));
        const a = run(sc, { schedule: plainSched, records: plainRecs, roster: plainRoster }).rows;
        const b = run(sc, { schedule: padSched, records: padRecs, roster: padRoster }).rows;
        const key = (r) => JSON.stringify([normName(r.teacherName), r.weeklyHours, r.originalHours, r.substituteHours, r.substitutedHours, r.actualHours, r.overtimeHours]);
        return a.length === b.length && same(a.map(key).sort(), b.map(key).sort());
    }));

runProp('[每週節數] P5 代課／被代課時數對照獨立 Map oracle；P6 名冊∪課表∪紀錄的人至少一列', fc.property(scenArb, (sc) => {
    const records = buildRecords(sc);
    const schedule = buildSchedule(sc);
    const roster = buildRoster(sc);
    const { rows } = run(sc, { schedule, records, roster });
    const o = oracleCounts(records);
    const byName = new Map(rows.map(r => [normName(r.teacherName), r]));
    if (byName.size !== rows.length) return false;
    for (const [n, c] of o.sub) if (!byName.has(n) || byName.get(n).substituteHours !== c) return false;
    for (const [n, c] of o.subd) if (!byName.has(n) || byName.get(n).substitutedHours !== c) return false;
    for (const r of rows) {
        const n = normName(r.teacherName);
        if (r.substituteHours !== (o.sub.get(n) || 0) || r.substitutedHours !== (o.subd.get(n) || 0)) return false;
    }
    const mustExist = new Set([
        ...roster.map(t => normName(t.name)),
        ...schedule.map(c => normName(c.teacher)),
        ...records.filter(r => effective(r) && inMonth(r)).flatMap(r => [normName(r.originalTeacher), normName(r.substituteTeacher)]),
    ]);
    return [...mustExist].every(n => byName.has(n));
}));

runProp('[每週節數]／[自我調課紀錄] P7 符合自我調課形狀的紀錄不增減任何人的時數', fc.property(
    scenArb, personIdx, fc.constantFrom('調課', 'swap'), fc.constantFrom(undefined, 'approved'), fc.constantFrom('2025-09-01', '2025-09-20'),
    (sc, who, type, status, date) => {
        const sc2 = { ...sc, roster: sc.roster.map((v, i) => (i === who ? true : v)) };
        const name = NAMES[who];
        const id = idOf(sc2, who);
        const selfSwap = { id: 'self1', type, status, date, isSelfSwap: true, originalTeacher: name, swapTeacher: name, substituteTeacher: name,
            originalTeacherId: id, swapTeacherId: id, substituteTeacherId: id };
        const records = buildRecords(sc2);
        return same(run(sc2, { records }), run(sc2, { records: [...records, selfSwap] }));
    }));

// ═══════════════ [逐人門檻] ═══════════════
const KEYS = ['王大明', '李小華', 'id_a', 'id_b', 'x'];
const mapArb = fc.dictionary(fc.constantFrom(...KEYS), fc.integer({ min: 0, max: 40 }));
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

runProp('[逐人門檻] P1 merge(b,b,c)===c 且 merge(b,e,b)===e', fc.property(mapArb, mapArb, mapArb, (b, e, c) =>
    same(sortObj(mergeBaseMapEdits(b, b, c)), sortObj(c)) && same(sortObj(mergeBaseMapEdits(b, e, b)), sortObj(e))));

runProp('[逐人門檻] P2 逐鍵獨立：改過的人用編輯值、刪除的人移除、其餘取雲端值，且不修改輸入', fc.property(mapArb, mapArb, mapArb, (b, e, c) => {
    const snap = JSON.stringify([b, e, c]);
    const out = mergeBaseMapEdits(b, e, c);
    for (const k of new Set([...Object.keys(b), ...Object.keys(e), ...Object.keys(c)])) {
        let want;       // undefined = 不存在
        if (hasOwn(e, k)) want = (b[k] !== e[k]) ? e[k] : (hasOwn(c, k) ? c[k] : undefined);
        else if (hasOwn(b, k)) want = undefined;
        else want = hasOwn(c, k) ? c[k] : undefined;
        if (want === undefined ? hasOwn(out, k) : out[k] !== want) return false;
    }
    return JSON.stringify([b, e, c]) === snap;
}));
function sortObj(o) { return Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1))); }

const baseNameArb = fc.string({ unit: fc.constantFrom(...'王李張陳abcXYZ0129_-'), minLength: 1, maxLength: 6 });
runProp('[逐人門檻] P3 parseBaseMapText(formatBaseMapText(m)) 往返相等', fc.property(
    fc.dictionary(baseNameArb, fc.integer({ min: 0, max: 160 }).map(n => n / 4)), (m) => {
        const r = parseBaseMapText(formatBaseMapText(m));
        return r.errors.length === 0 && same(sortObj(r.map), sortObj(m));
    }));

runProp('[逐人門檻] P3b parseBaseMapText 拒絕負值、超過 40、非數字，且不產生該鍵', fc.property(
    baseNameArb, fc.constantFrom('41', '40.5', '100', 'abc', '-1', ''), (name, bad) => {
        const r = parseBaseMapText(`${name},${bad}`);
        return r.errors.length === 1 && !hasOwn(r.map, name);
    }));

runProp('[逐人門檻] P4 periodIndex 對 PERIOD_ORDER 雙射、未知值為固定哨兵；與 scheduleParser 值域一致', fc.property(
    fc.constantFrom(...PERIOD_ORDER), fc.string(), (p, junk) => {
        const sp = new ScheduleParser();
        const std = new Set(Object.values(sp.periodMap));
        return PERIOD_ORDER.indexOf(p) === periodIndex(p)
            && new Set(PERIOD_ORDER.map(periodIndex)).size === PERIOD_ORDER.length
            && (PERIOD_ORDER.includes(junk) || periodIndex(junk) === PERIOD_ORDER.length)
            && std.size === PERIOD_ORDER.length && PERIOD_ORDER.every(x => std.has(x));
    }));

runProp('[逐人門檻] P5 noDeductCodesAndLabels：假別項目皆 deduct===false 且找得到、扣時數假別不在清單、含調課代碼', fc.property(
    fc.constant(0), () => {
        const list = noDeductCodesAndLabels();
        const leaveItems = list.filter(x => !SWAP_CODES.includes(x));
        const deductItems = LEAVE_TYPES.filter(t => t.deduct).flatMap(t => [t.code, t.label]);
        return leaveItems.every(x => { const t = findLeaveType(x); return t && t.deduct === false; })
            && deductItems.every(x => !list.includes(x))
            && SWAP_CODES.every(x => list.includes(x))
            // 寫死的既有行為：公付假別不扣、一般假別扣、調課不扣
            && ['official', '公假', 'longsick', '長期病假', 'funeral', '喪假', 'swap', '調課'].every(x => list.includes(x))
            && ['personal', '事假', 'sick', '病假', 'rest', '休假', 'other', '其他'].every(x => !list.includes(x))
            && LEAVE_TYPES.filter(t => !t.deduct).every(t => list.includes(t.code) && list.includes(t.label));
    }), { numRuns: 1 });

finish();
