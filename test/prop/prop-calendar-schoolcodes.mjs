/**
 * 屬性測試：行事曆週數與學校代碼
 *
 * 對應歷史 bug（commit 短 hash 為修正該 bug 的提交）：
 *   [日曆週數]  日曆週數：補課限學期內、放假優先；開學標記優先序
 *   [學校代碼]  教育部代碼轉 schoolId、別名學校、搜尋正規化
 *
 * 通過只代表「已測試未見失敗案例」，不代表已證明。
 * 執行：node test/prop/prop-calendar-schoolcodes.mjs
 */
import { fc, runProp, finish } from '../helpers/prop-harness.mjs';
import { computeWeeksByMonth, findSemesterRanges } from '../../src/js/modules/schoolCalendar.js';
import {
    schoolIdForCode, codeForSchoolId, SCHOOL_ID_ALIASES, normalizeQuery, searchSchools,
} from '../../src/js/modules/v2/schoolCodes.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ═══════════════ [日曆週數]日曆週數 ═══════════════
const DAY = 86400000;
const WIN0 = Date.UTC(2026, 7, 1);                 // 115 學年度起點
const dayMs = (i) => WIN0 + i * DAY;
const ymd = (ms) => { const d = new Date(ms); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`; };
const allDay = (summary, i, len = 1) => ({ summary, start: { date: ymd(dayMs(i)) }, end: { date: ymd(dayMs(i + len)) } });

// 噪音事件：holiday／makeup 為依 schoolCalendar 規則手工標註的分類
const NOISE = [
    { t: '放假', hol: true, mk: false }, { t: '補假', hol: true, mk: false }, { t: '補行上班', hol: false, mk: true },
    { t: '補課', hol: false, mk: true }, { t: '補假補課', hol: true, mk: true }, { t: '不放假', hol: false, mk: false },
    { t: '不放假補課', hol: false, mk: true }, { t: '寒假', hol: false, mk: false }, { t: '暑假', hol: false, mk: false },
    { t: '校慶', hol: false, mk: false }, { t: '段考', hol: false, mk: false },
];
const IRRELEVANT = ['校慶', '段考', '運動會', '親師座談'];
const START_TITLES = ['正式上課', '開學日', '開學典禮'];

const calArb = fc.record({
    s1: fc.integer({ min: 0, max: 120 }), l1: fc.integer({ min: 20, max: 150 }),
    gap: fc.integer({ min: 1, max: 30 }), l2: fc.integer({ min: 20, max: 120 }),
    startTitle1: fc.constantFrom(...START_TITLES), startTitle2: fc.constantFrom(...START_TITLES),
    endTitle: fc.constantFrom('休業式', '結業式'),
    noise: fc.array(fc.record({ k: fc.nat({ max: NOISE.length - 1 }), at: fc.integer({ min: 0, max: 364 }), len: fc.integer({ min: 1, max: 30 }) }), { maxLength: 14 }),
});

function buildCal(c) {
    const sems = [];
    sems.push({ s: c.s1, e: c.s1 + c.l1 });
    const s2 = sems[0].e + c.gap;
    const e2 = Math.min(364, s2 + c.l2);
    if (s2 < e2) sems.push({ s: s2, e: e2 });
    const events = [];
    sems.forEach((m, i) => {
        events.push(allDay(i === 0 ? c.startTitle1 : c.startTitle2, m.s));
        events.push(allDay(c.endTitle, m.e));
    });
    const noise = c.noise.map(n => ({ ...NOISE[n.k], at: n.at, len: n.len }));
    noise.forEach(n => events.push(allDay(n.t, n.at, n.len)));
    return { sems, events, noise };
}

// 獨立 oracle：以日序號（相對 115-08-01）逐日推算
function oracleWeeks({ sems, noise }) {
    const hol = new Set(), mk = new Set();
    for (const n of noise) for (let d = n.at; d < n.at + n.len; d++) { if (n.hol) hol.add(d); if (n.mk) mk.add(d); }
    const inSem = (d) => sems.some(m => d >= m.s && d <= m.e);
    const inWin = (d) => d >= 0 && d <= 364;
    const covered = new Set(), school = new Set();
    for (const m of sems) for (let d = m.s; d <= m.e; d++) {
        if (!inWin(d)) continue;
        covered.add(new Date(dayMs(d)).getUTCMonth() + 1);
        const dow = new Date(dayMs(d)).getUTCDay();
        if (dow >= 1 && dow <= 5 && !hol.has(d)) school.add(d);
    }
    for (const d of mk) {
        if (hol.has(d) || !inSem(d) || !inWin(d)) continue;
        school.add(d); covered.add(new Date(dayMs(d)).getUTCMonth() + 1);
    }
    const weeks = {}; for (const m of covered) weeks[m] = 0;
    const seen = new Set();
    for (const d of [...school].sort((a, b) => a - b)) {
        const dow = (new Date(dayMs(d)).getUTCDay() + 6) % 7;
        const monday = d - dow;
        if (seen.has(monday)) continue;
        seen.add(monday);
        weeks[new Date(dayMs(d)).getUTCMonth() + 1] += 1;
    }
    return { weeks, covered, schoolDays: school.size };
}
const sortObj = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => Number(a) - Number(b)));
const ORDER = [8, 9, 10, 11, 12, 1, 2, 3, 4, 5, 6, 7];

runProp('[日曆週數] P1/P2/P3/P4 每月週數與逐日 oracle 一致（整數 0..6、學期外為缺漏、放假優先、補課限學期內）',
    fc.property(calArb, (c) => {
        const cal = buildCal(c);
        const got = computeWeeksByMonth(cal.events, 115);
        const o = oracleWeeks(cal);
        return same(sortObj(got.weeks), sortObj(o.weeks))
            && same(got.missingMonths, ORDER.filter(m => !o.covered.has(m)))
            && Object.values(got.weeks).every(w => Number.isInteger(w) && w >= 0 && w <= 6)
            && got.schoolDayCount === o.schoolDays;
    }));

runProp('[日曆週數] P3 同一天標為放假與補課 ⇒ 該日不算上課日（放假優先）', fc.property(
    fc.integer({ min: 0, max: 130 }), fc.constantFrom('補假補課', '放假', '補假'), fc.constantFrom('補課', '補行上班'), (offset, holTitle, mkTitle) => {
        // 單一學期 [0,200]；選定一個週一（日序號 0 為 2026-08-01 週六；第 2 天為週一）
        const monday = 2 + 7 * Math.floor(offset / 7);
        const base = [allDay('正式上課', 0), allDay('結業式', 200)];
        const withBoth = computeWeeksByMonth([...base, allDay(holTitle, monday), allDay(mkTitle, monday)], 115);
        const none = computeWeeksByMonth([...base, allDay(holTitle, monday)], 115);
        return same(sortObj(withBoth.weeks), sortObj(none.weeks)) && withBoth.schoolDayCount === none.schoolDayCount;
    }));

runProp('[日曆週數] P4 學期外的補課不計入（暑假補課事件不增加任何週數）', fc.property(
    fc.integer({ min: 0, max: 40 }), fc.constantFrom('補課', '補行上班'), (offset, title) => {
        const base = [allDay('正式上課', 60), allDay('結業式', 160)];
        const day = 200 + offset;                               // 結業式之後
        const a = computeWeeksByMonth(base, 115);
        const b = computeWeeksByMonth([...base, allDay(title, day)], 115);
        return same(sortObj(a.weeks), sortObj(b.weeks)) && a.schoolDayCount === b.schoolDayCount && same(a.missingMonths, b.missingMonths);
    }));

runProp('[日曆週數] P5 事件順序與無關雜訊標題不影響結果', fc.property(
    calArb, fc.array(fc.integer({ min: 0, max: 100000 }), { minLength: 30, maxLength: 30 }),
    fc.array(fc.record({ t: fc.constantFrom(...IRRELEVANT), at: fc.integer({ min: 0, max: 364 }), len: fc.integer({ min: 1, max: 5 }) }), { maxLength: 5 }),
    (c, keys, junk) => {
        const cal = buildCal(c);
        const base = computeWeeksByMonth(cal.events, 115);
        const shuffled = cal.events.map((e, i) => ({ e, k: keys[i % keys.length] })).sort((a, b) => a.k - b.k).map(x => x.e);
        const withJunk = [...shuffled, ...junk.map(j => allDay(j.t, j.at, j.len))];
        const got = computeWeeksByMonth(withJunk, 115);
        return same(sortObj(got.weeks), sortObj(base.weeks)) && same(got.missingMonths, base.missingMonths) && got.schoolDayCount === base.schoolDayCount;
    }));

runProp('[日曆週數] P6 同一結束日對應多個開始標記：優先序 正式上課 > 開學日 > 開學典禮、同優先序取最早，與事件順序無關', fc.property(
    fc.array(fc.record({ title: fc.constantFrom(...START_TITLES), at: fc.integer({ min: 0, max: 100 }) }), { minLength: 1, maxLength: 5 }),
    fc.array(fc.integer({ min: 0, max: 1000 }), { minLength: 6, maxLength: 6 }), (starts, keys) => {
        const END = 150;
        const events = [...starts.map(s => allDay(s.title, s.at)), allDay('休業式', END)];
        const shuffled = events.map((e, i) => ({ e, k: keys[i % keys.length] })).sort((a, b) => a.k - b.k).map(x => x.e);
        const tier = (t) => (t === '正式上課' ? 0 : t === '開學日' ? 1 : 2);
        const best = [...starts].sort((a, b) => tier(a.title) - tier(b.title) || a.at - b.at)[0];
        const r1 = findSemesterRanges(events).semesters, r2 = findSemesterRanges(shuffled).semesters;
        return r1.length === 1 && same(r1, r2) && r1[0].start === ymd(dayMs(best.at)) && r1[0].end === ymd(dayMs(END));
    }));

// ═══════════════ [學校代碼]學校代碼 ═══════════════
// 產生器限定為一般學校代碼字串。
const PROTO_KEYS = new Set([...Object.getOwnPropertyNames(Object.prototype), '__proto__']);
const notProtoKey = (s) => !PROTO_KEYS.has(String(s).trim().toLowerCase());
const codeChars = [...'0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ _-－１２３４５６７８９'];
const anyCodeArb = fc.string({ unit: fc.constantFrom(...codeChars), maxLength: 10 }).filter(notProtoKey);
const validIdArb = fc.string({ unit: fc.constantFrom(...'0123456789abcdefghijklmnopqrstuvwxyz_-'), minLength: 1, maxLength: 12 }).filter(notProtoKey);

runProp('[學校代碼] P1 schoolIdForCode 冪等', fc.property(fc.oneof(anyCodeArb, fc.constantFrom('183511', 'inhu', ' 183511 ', 'INHU')), (x) =>
    schoolIdForCode(schoolIdForCode(x)) === schoolIdForCode(x)));

runProp('[學校代碼] P2 合法輸入映射後仍符合 ^[a-z0-9_-]{1,50}$', fc.property(
    fc.oneof(validIdArb, fc.constantFrom(...Object.keys(SCHOOL_ID_ALIASES))), fc.constantFrom('', ' ', '  '), (id, ws) =>
        /^[a-z0-9_-]{1,50}$/.test(schoolIdForCode(`${ws}${id.toUpperCase()}${ws}`))));

runProp('[學校代碼] P3 別名表每項往返；一般代碼 code→schoolId→code 還原', fc.property(validIdArb, (id) => {
    const aliasOk = Object.keys(SCHOOL_ID_ALIASES).every(c => codeForSchoolId(schoolIdForCode(c)) === c && schoolIdForCode(c) === SCHOOL_ID_ALIASES[c])
        && schoolIdForCode('183511') === 'inhu';
    const aliasTargets = Object.values(SCHOOL_ID_ALIASES);
    // 一般代碼（非別名目標）還原為自己；別名目標 schoolId 還原為對應的 MOE 代碼
    const back = codeForSchoolId(schoolIdForCode(id));
    const expected = aliasTargets.includes(id) ? Object.keys(SCHOOL_ID_ALIASES).find(k => SCHOOL_ID_ALIASES[k] === id) : id;
    return aliasOk && back === expected;
}));

const qChars = [...'台北國中學小高民級A1 ａＢ１ '].concat(['臺', '　']);
runProp('[學校代碼] P4a normalizeQuery 冪等', fc.property(fc.string({ unit: fc.constantFrom(...qChars, '國民中學', '國民小學', '高級中學'), maxLength: 8 }), (s) =>
    normalizeQuery(normalizeQuery(s)) === normalizeQuery(s)));

runProp('[學校代碼] P4b 臺／台、全形半形、大小寫、空白等價', fc.property(
    fc.string({ unit: fc.constantFrom('台', '北', '國', '中', 'a', 'b', '1', '2'), minLength: 1, maxLength: 8 }),
    fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 8, maxLength: 8 }), (s, modes) => {
        const v = [...s].map((ch, i) => {
            const m = modes[i];
            if (ch === '台' && m === 1) return '臺';
            if (/[a-z0-9]/.test(ch) && m === 1) return String.fromCharCode(ch.charCodeAt(0) + 0xFEE0);
            if (/[a-z]/.test(ch) && m === 2) return ch.toUpperCase();
            if (m === 3) return ` ${ch}`;
            return ch;
        }).join('');
        return normalizeQuery(v) === normalizeQuery(s);
    }));

const schoolArb = fc.array(fc.record({
    c: fc.string({ unit: fc.constantFrom('1', '2', 'a', 'b'), minLength: 1, maxLength: 3 }),
    n: fc.constantFrom('市立內湖國中', '縣立北埔國小', '國立竹中', '私立光復高中', '台北高中'),
    ct: fc.constantFrom('新竹市', '新竹縣', '台北市'), d: fc.constantFrom('東區', '北埔鄉', '香山區'),
    l: fc.constant(['國中']),
    a: fc.option(fc.array(fc.constantFrom('別名校', '內湖國民中學'), { maxLength: 2 }), { nil: undefined }),
}), { maxLength: 12 }).map(list => { const seen = new Set(); return list.filter(s => (seen.has(s.c) ? false : (seen.add(s.c), true))); });
const queryArb = fc.oneof(
    fc.constantFrom('內湖', '新竹', '國中', '1', 'a', 'ab', '內湖國民中學', '臺北', '新竹內湖', '光復', '東區'),
    fc.string({ unit: fc.constantFrom('1', '2', 'a', 'b'), maxLength: 3 }));

runProp('[學校代碼] P5 searchSchools：結果皆來自名錄、無重複、≤ limit、為不限量結果的前綴、代碼完全相符者排第一',
    fc.property(schoolArb, queryArb, fc.integer({ min: 1, max: 15 }), (list, q, limit) => {
        const full = searchSchools(list, q, 1000);
        const got = searchSchools(list, q, limit);
        const codes = got.map(s => s.c);
        if (got.length > limit || new Set(codes).size !== codes.length || !got.every(s => list.includes(s))) return false;
        if (!same(got, full.slice(0, limit))) return false;
        const nq = normalizeQuery(q);
        const exact = list.filter(s => nq && normalizeQuery(s.c) === nq);
        if (exact.length && (full.length === 0 || normalizeQuery(full[0].c) !== nq)) return false;
        return nq !== '' || got.length === 0;
    }));

finish();
