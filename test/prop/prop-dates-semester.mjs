/**
 * 屬性測試：日期／學期
 *
 * 對應歷史 bug（commit 短 hash 為修正該 bug 的提交）：
 *   [本地日期]  取日期改用本地時區（台灣清晨預設日期偏一天；UTC 與本地混用）
 *   [學期歸屬]  紀錄學期歸屬依日期推算（前端側：dateToSemesterId 與 rules 同式）
 *   [查詢日期]  查詢日期比較（斜線／連字號、補零不一致時範圍錯誤）
 *   [學年度換算]  學年度換算（8 月起跳；getCurrentAcademicYear）
 *
 * [本地日期] 以子行程在 5 個時區各跑一次（Node 不能在行程內切 TZ；子行程首行斷言 TZ 生效）。
 * 通過只代表「已測試未見失敗案例」；[學期歸屬] 的逐日掃描是對指定日域的全列舉。
 *
 * 執行：node test/prop/prop-dates-semester.mjs
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const isWorker = process.argv.includes('--tz-worker');
const WORKER_TZ = process.env.TZ;
if (!isWorker) process.env.TZ = 'Asia/Taipei';

if (isWorker && Intl.DateTimeFormat().resolvedOptions().timeZone !== WORKER_TZ) {
    console.error(`TZ 未生效：預期 ${WORKER_TZ}，實得 ${Intl.DateTimeFormat().resolvedOptions().timeZone}`);
    process.exit(1);
}

const { fc, runProp, finish } = await import('../helpers/prop-harness.mjs');
const { formatLocalDate, parseLocalDate, addDaysLocal } = await import('../../src/js/modules/localDate.js');
const { DataManager } = await import('../../src/js/modules/dataManager.js');
const sem = await import('../../src/js/modules/v2/semesterUtils.js');
const require = createRequire(import.meta.url);
const realign = require('../../scripts/lib/semester-realign.js');

// ── 共用小工具（與被測程式獨立：全部用 UTC 運算）──
const pad2 = (n) => String(n).padStart(2, '0');
const utcStr = (ms) => {
    const d = new Date(ms);
    return `${String(d.getUTCFullYear()).padStart(4, '0')}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
};
const DAY = 86400000;
const D_1900 = Date.UTC(1900, 0, 1);
const D_2100_END = Date.UTC(2100, 11, 31);
const realDateArb = fc.integer({ min: 0, max: Math.round((D_2100_END - D_1900) / DAY) })
    .map((n) => utcStr(D_1900 + n * DAY));
const utcShift = (s, n) => utcStr(Date.parse(`${s}T00:00:00Z`) + n * DAY);
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

// ═══════════════ [本地日期]：多時區子行程 ═══════════════
if (isWorker) {
    console.log(`  [TZ=${WORKER_TZ}]`);
    // 獨立 oracle：Intl 以指定時區格式化（en-CA 輸出 YYYY-MM-DD）
    const intlFmt = new Intl.DateTimeFormat('en-CA', { timeZone: WORKER_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

    runProp(`[本地日期] P0 formatLocalDate(瞬間) 等於該時區的日曆日 [${WORKER_TZ}]`,
        fc.property(fc.integer({ min: Date.UTC(1990, 0, 1), max: Date.UTC(2100, 11, 31) }),
            (ms) => formatLocalDate(new Date(ms)) === intlFmt.format(new Date(ms))));

    runProp(`[本地日期] P1 formatLocalDate(parseLocalDate(s))===s [${WORKER_TZ}]`,
        fc.property(realDateArb, (s) => formatLocalDate(parseLocalDate(s)) === s));

    runProp(`[本地日期] P2 addDaysLocal 可逆且與 UTC oracle 一致 [${WORKER_TZ}]`,
        fc.property(realDateArb, fc.integer({ min: -800, max: 800 }), (s, n) => {
            const t = addDaysLocal(s, n);
            return t === utcShift(s, n) && addDaysLocal(t, -n) === s;
        }));

    runProp(`[本地日期] P3 addDaysLocal(s,1) 嚴格大於 s [${WORKER_TZ}]`,
        fc.property(realDateArb, (s) => addDaysLocal(s, 1) > s));

    finish();
}

// ═══════════════ 主行程 ═══════════════
const here = fileURLToPath(import.meta.url);
const TZS = ['Asia/Taipei', 'UTC', 'America/Los_Angeles', 'Australia/Lord_Howe', 'America/Sao_Paulo'];
const workerOk = TZS.map((TZ) => {
    const r = spawnSync(process.execPath, [here, '--tz-worker'], {
        env: { ...process.env, TZ }, stdio: 'inherit',
    });
    return r.status === 0;
});
runProp('[本地日期] 5 個時區子行程全部通過',
    fc.property(fc.constant(0), () => workerOk.every(Boolean)), { numRuns: 1 });

// ── [本地日期] P4：normalizeDate 冪等且不滾動進位（與時區無關，主行程 Asia/Taipei）──
const norm = (s) => DataManager.prototype.normalizeDate.call({}, s);
const fmtVariant = (y, m, d, v) => {
    const Y = String(y).padStart(4, '0');
    if (v === 0) return `${Y}-${pad2(m)}-${pad2(d)}`;
    if (v === 1) return `${Y}/${pad2(m)}/${pad2(d)}`;
    if (v === 2) return `${Y}-${m}-${d}`;
    return `${Y}/${m}/${d}`;
};
const ymdArb = fc.tuple(fc.integer({ min: 1990, max: 2100 }), fc.integer({ min: 0, max: 13 }),
    fc.integer({ min: 0, max: 32 }), fc.integer({ min: 0, max: 3 }));
const isRealYmd = (y, m, d) => m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);

runProp('[本地日期] P4a normalizeDate 冪等', fc.property(ymdArb, ([y, m, d, v]) => {
    const once = norm(fmtVariant(y, m, d, v));
    return norm(once) === once;
}));
runProp('[本地日期] P4b normalizeDate：真實日期→補零連字號；不存在的日期原樣回傳（不滾動進位）',
    fc.property(ymdArb, ([y, m, d, v]) => {
        const input = fmtVariant(y, m, d, v);
        return isRealYmd(y, m, d)
            ? norm(input) === `${y}-${pad2(m)}-${pad2(d)}`
            : norm(input) === input;
    }));
runProp('[本地日期] P4c normalizeDate 對明確的 02-31／04-31／13-01 原樣回傳', fc.property(
    fc.integer({ min: 1990, max: 2100 }), fc.constantFrom('02-31', '04-31', '06-31', '09-31', '11-31', '13-01', '00-10'),
    fc.constantFrom('-', '/'), (y, md, sep) => {
        const s = `${y}-${md}`.replace(/-/g, sep);
        return norm(s) === s;
    }));

// ═══════════════ [學期歸屬]前端側學期推算 ═══════════════
// 與 firestore.rules semesterOfDate / isStdSemester 逐字轉寫的獨立 oracle
function rulesSemesterOfDate(ds) {
    const p = ds.split('-');
    const late = p[1] >= '08';
    return String(parseInt(p[0], 10) - (late ? 1911 : 1912)) + ((late || p[1] === '01') ? '-1' : '-2');
}
const rulesIsStd = (s) => /^[0-9]{2,3}-[12]$/.test(s);

runProp('[學期歸屬] 逐日全列舉 1921-08-01～2911-07-31：前端＝realign＝rules oracle、合法、單調、無空隙', fc.property(fc.constant(0), () => {
    const start = Date.UTC(1921, 7, 1);
    const end = Date.UTC(2911, 6, 31);
    let prevOrd = null;
    let count = 0;
    for (let ms = start; ms <= end; ms += DAY, count++) {
        const s = utcStr(ms);
        const f = sem.dateToSemesterId(s);
        if (f === null || !sem.isValidSemesterId(f)) throw new Error(`${s} 前端輸出不合法：${f}`);
        if (f !== realign.dateToSemesterId(s)) throw new Error(`${s} 前端與 semester-realign 不一致`);
        const r = rulesSemesterOfDate(s);
        if (f !== r || !rulesIsStd(r)) throw new Error(`${s} 前端 ${f} 與 rules oracle ${r} 不一致或非標準格式`);
        const o = sem.semesterOrdinal(f);
        if (prevOrd !== null && !(o - prevOrd === 0 || o - prevOrd === 1)) throw new Error(`${s} 序數跳躍 ${prevOrd}→${o}`);
        prevOrd = o;
    }
    return count === 361590 || (() => { throw new Error(`全列舉天數 ${count} 不是 361590`); })();
}), { numRuns: 1 });

runProp('[學期歸屬] 學期有效域端點', fc.property(fc.constant(0), () => {
    const lo = sem.dateToSemesterId('1921-07-31');
    const hi = sem.dateToSemesterId('2911-08-01');
    return lo === '9-2' && !sem.isValidSemesterId(lo) && !rulesIsStd(lo)
        && sem.dateToSemesterId('1921-08-01') === '10-1' && sem.dateToSemesterId('2911-07-31') === '999-2'
        && hi === '1000-1' && sem.isValidSemesterId(hi) && !rulesIsStd(hi);
}), { numRuns: 1 });

// 已知手算例子（114-1 起訖）
runProp('[學期歸屬] 手算邊界', fc.property(fc.constant(0), () =>
    sem.dateToSemesterId('2025-08-01') === '114-1' && sem.dateToSemesterId('2026-01-31') === '114-1'
    && sem.dateToSemesterId('2026-02-01') === '114-2' && sem.dateToSemesterId('2026-07-31') === '114-2'
    && sem.dateToSemesterId('2026-08-01') === '115-1'), { numRuns: 1 });

// 學期有效域 1921-08-01～2911-07-31（域外行為不在本檔斷言範圍）
const D_SEM_LO = Date.UTC(1921, 7, 1);
const dayCases = fc.integer({ min: 0, max: Math.round((Date.UTC(2911, 6, 31) - D_SEM_LO) / DAY) }).map((n) => utcStr(D_SEM_LO + n * DAY));
runProp('[學期歸屬] P2 單調：d1≤d2 ⇒ ordinal(d1)≤ordinal(d2)', fc.property(dayCases, dayCases, (a, b) => {
    const [x, y] = a <= b ? [a, b] : [b, a];
    return sem.semesterOrdinal(sem.dateToSemesterId(x)) <= sem.semesterOrdinal(sem.dateToSemesterId(y));
}));

runProp('[學期歸屬] P3 next(prev(s))===s 且 prev(next(s))===s（學年 11..998 全列舉）', fc.property(fc.constant(0), () => {
    for (let roc = 11; roc <= 998; roc++) {
        for (const t of [1, 2]) {
            const s = `${roc}-${t}`;
            if (sem.nextSemesterId(sem.prevSemesterId(s)) !== s) throw new Error(`next(prev(${s}))`);
            if (sem.prevSemesterId(sem.nextSemesterId(s)) !== s) throw new Error(`prev(next(${s}))`);
        }
    }
    return true;
}), { numRuns: 1 });

const stdSidArb = fc.tuple(fc.integer({ min: 20, max: 300 }), fc.constantFrom(1, 2)).map(([r, t]) => `${r}-${t}`);
runProp('[學期歸屬] P4 resolveWritableSemester：ok ⇒ 與目前學期相差 ≤1 且等於日期推算；!ok ⇒ 相差 >1 或無效日期',
    fc.property(dayCases, stdSidArb, (d, cur) => {
        const r = sem.resolveWritableSemester(d, cur);
        const derived = sem.dateToSemesterId(d);
        const gap = Math.abs(sem.semesterOrdinal(derived) - sem.semesterOrdinal(cur));
        if (r.ok) return r.semesterId === derived && gap <= 1;
        return gap > 1;
    }));
runProp('[學期歸屬] P4b 非標準目前學期：ok ⇒ 歸目前學期本身', fc.property(
    dayCases, fc.constantFrom('test', '115-3', 'x-1', '115-0'), (d, cur) => {
        const r = sem.resolveWritableSemester(d, cur);
        return r.ok && r.semesterId === cur;
    }));
runProp('[學期歸屬] P4c 無目前學期 ⇒ ok:false', fc.property(dayCases, fc.constantFrom('', null, undefined), (d, cur) =>
    sem.resolveWritableSemester(d, cur).ok === false));

const reqArb = fc.record({
    semesterId: fc.oneof(stdSidArb, fc.constantFrom(undefined, '', 'x', '115-3', 'test')),
    tag: fc.integer({ min: 0, max: 999 }),
});
runProp('[學期歸屬] P5 pendingBlockingSemesterSwitch：放行者必為標準格式、落在 new±1 且不等於目前學期；阻擋者為其補集',
    fc.property(fc.array(reqArb, { maxLength: 12 }), stdSidArb, fc.oneof(stdSidArb, fc.constantFrom('test', '', undefined)),
        (reqs, cur, nw) => {
            const blocked = sem.pendingBlockingSemesterSwitch(reqs, cur, nw);
            const n = sem.semesterOrdinal(nw);
            const passes = reqs.filter((r) => !blocked.includes(r));
            const okPass = passes.every((r) => {
                const o = sem.semesterOrdinal(r.semesterId);
                return Number.isFinite(o) && Number.isFinite(n) && Math.abs(o - n) <= 1 && r.semesterId !== cur;
            });
            const keepOrder = blocked.every((r, i, a) => i === 0 || reqs.indexOf(a[i - 1]) < reqs.indexOf(r));
            return okPass && keepOrder && blocked.length + passes.length === reqs.length;
        }));

const ymdTupleArb = fc.tuple(fc.integer({ min: 1900, max: 2200 }), fc.integer({ min: 0, max: 13 }), fc.integer({ min: 0, max: 32 }));
runProp('[學期歸屬] P6 非法日期 ⇒ null／ok:false；真實日期 ⇒ 有結果', fc.property(ymdTupleArb, ([y, m, d]) => {
    const s = `${y}-${pad2(m)}-${pad2(d)}`;
    const real = isRealYmd(y, m, d);
    const id = sem.dateToSemesterId(s);
    const r = sem.semesterIdForDate(s);
    return real ? (id !== null && r.ok === true && r.semesterId === id) : (id === null && r.ok === false);
}));
runProp('[學期歸屬] P6b 非補零格式（2026-1-5）、空值一律 ok:false', fc.property(
    fc.integer({ min: 1990, max: 2100 }), fc.integer({ min: 1, max: 9 }), fc.integer({ min: 1, max: 9 }), (y, m, d) =>
        sem.semesterIdForDate(`${y}-${m}-${d}`).ok === false && sem.semesterIdForDate('').ok === false
        && sem.semesterIdForDate(null).ok === false));

// ═══════════════ [查詢日期]getSubstituteRecords 日期比較 ═══════════════
const fmtDate = (s, v) => {
    const [y, m, d] = s.split('-').map(Number);
    return fmtVariant(y, m, d, v);
};
const rangeDay = fc.integer({ min: 0, max: 400 }).map((n) => utcStr(Date.UTC(2026, 0, 1) + n * DAY));
const T = ['甲', '乙', '丙'];
const recArb = fc.record({
    id: fc.uuid(),
    date: fc.tuple(rangeDay, fc.integer({ min: 0, max: 3 })).map(([s, v]) => fmtDate(s, v)),
    originalTeacher: fc.constantFrom(...T),
    substituteTeacher: fc.constantFrom(...T, ''),
});
const origLog = console.log;
const quiet = (fn) => { console.log = () => {}; try { return fn(); } finally { console.log = origLog; } };
const query = (records, a, b, t) => quiet(() => DataManager.prototype.getSubstituteRecords.call(
    { substituteRecords: records, normalizeDate: DataManager.prototype.normalizeDate }, a, b, t));

runProp('[查詢日期] P1 日期範圍與正規化 oracle 一致（混用 -、/、補零與否）',
    fc.property(fc.array(recArb, { maxLength: 20 }), rangeDay, rangeDay, fc.integer({ min: 0, max: 3 }), fc.integer({ min: 0, max: 3 }),
        (records, x, y, v1, v2) => {
            const [a, b] = x <= y ? [x, y] : [y, x];
            const got = query(records, fmtDate(a, v1), fmtDate(b, v2), '');
            const want = records.filter((r) => {
                const rd = r.date.split(/[-/]/).map(Number);
                const canon = `${rd[0]}-${pad2(rd[1])}-${pad2(rd[2])}`;
                return canon >= a && canon <= b;
            });
            return got.length === want.length && want.every((r) => got.includes(r));
        }));

runProp('[查詢日期] P2 結果依日期遞減排序', fc.property(fc.array(recArb, { maxLength: 20 }), (records) => {
    const got = query(records, '', '', '');
    const canon = (r) => { const p = r.date.split(/[-/]/).map(Number); return `${p[0]}-${pad2(p[1])}-${pad2(p[2])}`; };
    return got.length === records.length && got.every((r, i) => i === 0 || canon(got[i - 1]) >= canon(r));
}));

runProp('[查詢日期] P3 teacherFilter：每筆命中原任或代課教師，且不漏', fc.property(
    fc.array(recArb, { maxLength: 20 }), fc.constantFrom(...T), (records, t) => {
        const got = query(records, '', '', t);
        const want = records.filter((r) => r.originalTeacher === t || r.substituteTeacher === t);
        return got.length === want.length && got.every((r) => r.originalTeacher === t || r.substituteTeacher === t)
            && want.every((r) => got.includes(r));
    }));

// ═══════════════ [學年度換算]：學年度換算（getCurrentAcademicYear）═══════════════
// oracle 自行用西元年月推算，不呼叫被測函式；以本地時間建構 Date（行程 TZ 已固定 Asia/Taipei）。
const rocAcademicYear = (y, m) => (m >= 8 ? y - 1911 : y - 1912);
const ymdParts = (s) => s.split('-').map(Number);

runProp('[學年度換算] P1 學年度＝民國年（8 月起跳），與一天中的時刻無關',
    fc.property(realDateArb, fc.integer({ min: 0, max: 23 }), fc.integer({ min: 0, max: 59 }), (s, h, mi) => {
        const [y, m, d] = ymdParts(s);
        return sem.getCurrentAcademicYear(new Date(y, m - 1, d, h, mi, 30)) === rocAcademicYear(y, m);
    }));

runProp('[學年度換算] P2 與 dateToSemesterId 的學年度一致（有效域內）',
    fc.property(fc.integer({ min: 0, max: Math.round((Date.UTC(2900, 6, 31) - Date.UTC(1921, 7, 1)) / DAY) }), (n) => {
        const s = utcStr(Date.UTC(1921, 7, 1) + n * DAY);
        const [y, m, d] = ymdParts(s);
        return sem.getCurrentAcademicYear(new Date(y, m - 1, d, 12)) === sem.parseSemesterId(sem.dateToSemesterId(s)).rocYear;
    }));

runProp('[學年度換算] P3 同一學年度內不降、跨 8 月 1 日剛好加 1',
    fc.property(fc.integer({ min: 1950, max: 2090 }), (y) => {
        const a = (yy, mm, dd) => sem.getCurrentAcademicYear(new Date(yy, mm - 1, dd, 12));
        return a(y, 7, 31) === y - 1912 && a(y, 8, 1) === y - 1911 && a(y, 8, 1) - a(y, 7, 31) === 1
            && a(y, 12, 31) === a(y, 8, 1) && a(y + 1, 1, 1) === a(y, 8, 1) && a(y + 1, 7, 31) === a(y, 8, 1);
    }));

runProp('[學年度換算] 手算例子（學年度邊界）', fc.property(fc.constant(0), () =>
    sem.getCurrentAcademicYear(new Date(2026, 6, 31, 23, 59, 59)) === 114
    && sem.getCurrentAcademicYear(new Date(2026, 7, 1, 0, 0, 0)) === 115
    && sem.getCurrentAcademicYear(new Date(2027, 0, 1)) === 115
    && sem.getCurrentAcademicYear(new Date(2026, 1, 28)) === 114), { numRuns: 1 });

finish();
