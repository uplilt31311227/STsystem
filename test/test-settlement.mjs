/**
 * 月結算數字正確性（單元層）
 *
 * 用一組「手算期望值」固定資料驗證 SettlementCalculator 的輸出。
 * 期望值與手算依據寫在 test/fixtures/settlement-golden.mjs（與畫面層 e2e-06 共用同一組），
 * 這裡的邊界案例（寒暑假週數與 0 下限、缺假別、status／deleted 防線）則在各案例內註解手算過程。
 * 期望值一律寫死，不呼叫被測函式產生。
 */

import { SettlementCalculator } from '../src/js/modules/settlementCalculator.js';
import { createRequire } from 'node:module';
import { Suite, eq, ok } from './scenarios/harness.mjs';
import {
    GOLDEN_EXPECTED_2026_10, buildGoldenSchedule, goldenRecordsForCalculator,
    GOLDEN_RECORDS, GOLDEN_NAME,
} from './fixtures/settlement-golden.mjs';

const XLSX = createRequire(import.meta.url)('xlsx');   // 瀏覽器端由 CDN 提供，node 端用 devDependency

const suite = new Suite('月結算數字正確性（單元）');
const calc = () => new SettlementCalculator();
const roster = Object.values(GOLDEN_NAME).map(name => ({ name }));
const run = (year, month, schedule, records, names = roster) =>
    calc().calculate(year, month, schedule, records, names);
const row = (res, name) => res.find(r => r.teacherName === name);

await suite.case('黃金資料：115 學年度 10 月，五位教師的每個欄位等於手算值', () => {
    const res = run(115, 10, buildGoldenSchedule(), goldenRecordsForCalculator());
    eq(res.length, 5, '五位教師都應有列');
    for (const [name, exp] of Object.entries(GOLDEN_EXPECTED_2026_10)) {
        const got = row(res, name);
        eq({ ...got, teacherName: undefined, baseMonthlyHours: undefined },
           { ...exp, teacherName: undefined, baseMonthlyHours: undefined }, `${name} 的結算列`);
        eq(got.baseMonthlyHours, 80, `${name} 的基本月時數（20×4）`);
    }
});

await suite.case('黃金資料：結果依實際時數由大到小排序（手算：84、81、23、20、16）', () => {
    const res = run(115, 10, buildGoldenSchedule(), goldenRecordsForCalculator());
    eq(res.map(r => r.actualHours), [84, 81, 23, 20, 16], '實際時數排序');
    eq(res.map(r => r.teacherName), ['黃大俠', '史大俠', '方小生', '巫阿福', '婁某'], '教師排序');
});

await suite.case('黃金資料：範圍外紀錄（9/30、11/2、前一學年度 10 月）單獨結算時皆為 0 影響', () => {
    const out = goldenRecordsForCalculator().filter((_, i) => !GOLDEN_RECORDS[i].inScope);
    eq(out.length, 3, '範圍外紀錄共 3 筆');
    const res = run(115, 10, buildGoldenSchedule(), out);
    // 手算：沒有任何紀錄進入 10 月 → 每人 actual = original；A=24 B=20 C=12 D=84 E=80
    eq(res.map(r => [r.teacherName, r.substituteHours, r.substitutedHours, r.actualHours]).sort(),
       [['史大俠', 0, 0, 80], ['婁某', 0, 0, 12], ['巫阿福', 0, 0, 24], ['方小生', 0, 0, 20], ['黃大俠', 0, 0, 84]].sort(),
       '範圍外紀錄不得影響任何人');
});

await suite.case('相鄰月份各自結算：9 月只有 x01（9/30）、11 月只有 x02（11/2）', () => {
    const sched = buildGoldenSchedule();
    const recs = goldenRecordsForCalculator();
    // 9 月：僅 x01（9/30，A 事假被 B 代）。A = 6×4 − 1 = 23；B = 5×4 + 1 = 21
    const sep = run(115, 9, sched, recs);
    eq([row(sep, '巫阿福').actualHours, row(sep, '方小生').actualHours], [23, 21], '9 月 A、B');
    // 11 月：僅 x02（11/2，B 事假被 C 代）。B = 5×4 − 1 = 19；C = 3×4 + 1 = 13；A 不變 24
    const nov = run(115, 11, sched, recs);
    eq([row(nov, '巫阿福').actualHours, row(nov, '方小生').actualHours, row(nov, '婁某').actualHours], [24, 19, 13], '11 月 A、B、C');
    // 114 學年度 10 月（2025-10-06，C 事假被 A 代）：A = 24 + 1 = 25；C = 12 − 1 = 11；B 不變 20
    const prev = run(114, 10, sched, recs);
    eq([row(prev, '巫阿福').actualHours, row(prev, '方小生').actualHours, row(prev, '婁某').actualHours], [25, 20, 11], '114 學年度 10 月 A、B、C');
});

await suite.case('學年度換算：1～7 月屬次年（115 學年度 1 月 = 2027-01）', () => {
    // 手算：2027-01 週數 2。A 6 列 → 原定 12；紀錄 2027-01-11 A 事假被 B 代 → A 11、B 5×2+1=11
    const recs = [{ date: '2027-01-11', type: '代課', originalTeacher: '巫阿福', substituteTeacher: '方小生', leaveType: '事假' }];
    const res = run(115, 1, buildGoldenSchedule(), recs);
    eq([row(res, '巫阿福').originalHours, row(res, '巫阿福').actualHours], [12, 11], 'A（1 月 2 週）');
    eq([row(res, '方小生').originalHours, row(res, '方小生').actualHours], [10, 11], 'B（1 月 2 週）');
    // 同一筆紀錄在 115 學年度 8 月（2026-08）不應出現
    const aug = run(115, 8, buildGoldenSchedule(), recs);
    eq([row(aug, '巫阿福').substitutedHours, row(aug, '方小生').substituteHours], [0, 0], '2027-01 的紀錄不屬於 2026-08');
});

await suite.case('學年度換算：8 月屬本年（115 學年度 8 月 = 2026-08）；8 月週數 0，實際時數以 0 為下限', () => {
    // 手算：2026-08 週數 0 → 原定 0、基本 0。紀錄 2026-08-10 A 事假被 B 代：A 實際 max(0, 0+0−1) = 0（下限）、被代 1；B 實際 0+1−0 = 1、超鐘點 1。
    const recs = [{ date: '2026-08-10', type: '代課', originalTeacher: '巫阿福', substituteTeacher: '方小生', leaveType: '事假' }];
    const aug = run(115, 8, buildGoldenSchedule(), recs);
    eq([row(aug, '巫阿福').substitutedHours, row(aug, '巫阿福').actualHours], [1, 0], '2026-08 歸 115 學年度 8 月：A 被代 1、實際 0（下限）');
    eq([row(aug, '方小生').substituteHours, row(aug, '方小生').actualHours, row(aug, '方小生').overtimeHours], [1, 1, 1], 'B 代 1、實際 1、超鐘點 1');
    // 反向：同一筆紀錄不屬於 114 學年度 8 月（2025-08）
    const prevYear = run(114, 8, buildGoldenSchedule(), recs);
    eq([row(prevYear, '巫阿福').substitutedHours, row(prevYear, '方小生').substituteHours], [0, 0], '2026-08 不屬於 114 學年度');
});

await suite.case('2 月 3 週：D 21 列 → 63；基本 20×3=60；超鐘點 3', () => {
    const d = row(run(115, 2, buildGoldenSchedule(), []), '黃大俠');
    eq([d.originalHours, d.baseMonthlyHours, d.overtimeHours], [63, 60, 3], '2 月');
});

await suite.case('缺假別的代課視為一般假別扣 1（公付判斷靠 leaveType）', () => {
    // 手算：A 被代一節、無 leaveType → A 減 1 = 23；B +1 = 21
    const recs = [{ date: '2026-10-05', type: '代課', originalTeacher: '巫阿福', substituteTeacher: '方小生' }];
    const res = run(115, 10, buildGoldenSchedule(), recs);
    eq([row(res, '巫阿福').substitutedHours, row(res, '方小生').substituteHours], [1, 1], '缺假別');
});

await suite.case('status 防線：rejected／pending_* 等非核准、deleted／isDeleted 的紀錄不計入彙總', () => {
    // 手算：每筆各自單獨餵入；若被排除，A 維持 24（6×4）、B 維持 20（5×4），代課／被代課皆 0。
    const mk = extra => [{ date: '2026-10-05', type: '代課', originalTeacher: '巫阿福', substituteTeacher: '方小生', leaveType: '事假', ...extra }];
    for (const extra of [{ status: 'rejected' }, { status: 'pending_approval' }, { status: 'pending_swap_consent' },
                         { status: 'pending' }, { status: 'weird' }, { deleted: true }, { isDeleted: true }]) {
        const res = run(115, 10, buildGoldenSchedule(), mk(extra));
        eq([row(res, '巫阿福').substitutedHours, row(res, '方小生').substituteHours,
            row(res, '巫阿福').actualHours, row(res, '方小生').actualHours], [0, 0, 24, 20], `排除 ${JSON.stringify(extra)}`);
        eq(calc().getMonthlyDetailRows(mk(extra), 115, 10).length, 0, `明細也排除 ${JSON.stringify(extra)}`);
    }
});

await suite.case('status 防線：approved 與沒有 status（V1 本機紀錄）照算，明細同樣出現', () => {
    const mk = extra => [{ date: '2026-10-05', type: '代課', originalTeacher: '巫阿福', substituteTeacher: '方小生', leaveType: '事假', ...extra }];
    for (const extra of [{ status: 'approved' }, {}, { status: undefined }, { status: '' }, { deleted: false }]) {
        const res = run(115, 10, buildGoldenSchedule(), mk(extra));
        // 手算：A 24−1=23；B 20+1=21
        eq([row(res, '巫阿福').actualHours, row(res, '方小生').actualHours], [23, 21], `計入 ${JSON.stringify(extra)}`);
        eq(calc().getMonthlyDetailRows(mk(extra), 115, 10).length, 1, `明細有 1 列 ${JSON.stringify(extra)}`);
    }
});

await suite.case('兼課教師與一般教師同一套算法（partTime 不影響結算）', () => {
    const names = roster.map(t => ({ ...t, partTime: t.name === '方小生' }));
    const res = run(115, 10, buildGoldenSchedule(), goldenRecordsForCalculator(), names);
    eq(row(res, '方小生').actualHours, 23, '兼課的 B 仍是 20+3−0=23');
    eq(row(res, '方小生').overtimeHours, 0, '兼課的 B 超鐘點仍為 0');
});

// 此條依 2026-11-10 審計修復計畫 P7 更正：教師集合＝名冊∪紀錄（原期望「名冊外不列入」本身是錯的）
await suite.case('不在名冊的教師也會出現在結算表（課表或紀錄有他，鐘點照算）', () => {
    const res = run(115, 10, buildGoldenSchedule(), goldenRecordsForCalculator(), [{ name: '巫阿福' }]);
    // 手算：沿用黃金資料的數字，名冊外四位實際時數 黃大俠 84、史大俠 81、方小生 23、婁某 16；名冊內 A 仍為 24−4=20
    eq(res.map(r => r.teacherName), ['黃大俠', '史大俠', '方小生', '巫阿福', '婁某'], '名冊外的人也列出');
    eq(row(res, '巫阿福').actualHours, 20, 'A 仍為 24−4=20');
    eq([row(res, '方小生').actualHours, row(res, '方小生').notInRoster], [23, true], 'B 名冊外但鐘點正確');
});

await suite.case('寒暑假月份有紀錄時：實際時數以 0 為下限，被代課減少仍計 1，代課者超鐘點 1', () => {
    // 手算：2027-07 週數 0 → 原定 0、基本 0。A 被代一節事假：實際 max(0, 0+0−1) = 0、被代課減少 1；
    // B 代課 +1：實際 1、超鐘點 max(0,1−0)=1（寒暑假代課全部算額外）。
    const recs = [{ date: '2027-07-05', type: '代課', originalTeacher: '巫阿福', substituteTeacher: '方小生', leaveType: '事假' }];
    const res = run(115, 7, buildGoldenSchedule(), recs);
    eq([row(res, '巫阿福').actualHours, row(res, '巫阿福').substitutedHours, row(res, '巫阿福').overtimeHours], [0, 1, 0],
       'A：實際 0、被代課減少 1、超鐘點 0');
    eq([row(res, '方小生').actualHours, row(res, '方小生').overtimeHours], [1, 1], 'B：實際 1、超鐘點 1');
});

await suite.case('明細列數與彙總一致：非核准紀錄被排除後，明細列數仍 = 彙總代課／扣時數合計', () => {
    const c = calc();
    const base = { date: '2026-10-05', type: '代課', originalTeacher: '巫阿福', substituteTeacher: '方小生', leaveType: '事假' };
    const records = [
        { ...base, status: 'approved' }, { ...base, status: 'rejected' }, { ...base, status: 'pending_approval' },
        { ...base }, { ...base, deleted: true }, { ...base, isDeleted: true },
    ];
    const res = c.calculate(115, 10, buildGoldenSchedule(), records, roster);
    const rows = c.getMonthlyDetailRows(records, 115, 10);
    eq(rows.length, 2, '只剩 approved 與無 status 兩列');
    eq(rows.length, res.reduce((s, r) => s + r.substituteHours, 0), '明細列數 = 代課增加合計');
    eq(rows.filter(r => r.deducted).length, res.reduce((s, r) => s + r.substitutedHours, 0), '扣時數列數 = 被代課減少合計');
});

await suite.case('buildWorkbook：下限造成不平衡時彙總表尾有註記；無下限時不加', () => {
    const c = calc();
    const recs = [{ date: '2027-07-05', type: '代課', originalTeacher: '巫阿福', substituteTeacher: '方小生', leaveType: '事假' }];
    const wb = c.buildWorkbook(c.calculate(115, 7, buildGoldenSchedule(), recs, roster), 115, 7, recs, XLSX);
    const aoa = XLSX.utils.sheet_to_json(wb.Sheets['結算表'], { header: 1 });
    const note = aoa[aoa.length - 1][0];
    ok(/^註：實際授課時數最低以 0 計/.test(note) && note.includes('巫阿福'), `表尾註記（實際：${note}）`);
    const wb2 = c.buildWorkbook(c.calculate(115, 10, buildGoldenSchedule(), [], roster), 115, 10, [], XLSX);
    const aoa2 = XLSX.utils.sheet_to_json(wb2.Sheets['結算表'], { header: 1 });
    eq(aoa2[aoa2.length - 1][0], '合計', '無下限時表尾仍是合計列');
});

await suite.case('getDetailedSettlement：A 在 10 月的分類（手算）', () => {
    const recs = goldenRecordsForCalculator().filter((_, i) => GOLDEN_RECORDS[i].inScope);
    const d = calc().getDetailedSettlement(recs, '巫阿福');
    // A 被代：g01 事假、g02 病假、g03 病假、g04 公假、g05 調課、g08 事假
    eq(d.substitutedByLeaveType.personal, 2, '事假 g01、g08');
    eq(d.substitutedByLeaveType.sick, 2, '病假 g02、g03');
    eq(d.substitutedByLeaveType.official, 1, '公假 g04');
    eq(d.substitutedByLeaveType.swap, 1, '調課 g05');
    eq(d.deductedHours, 4, '扣減 = 2+2');
    eq(d.paidLeaveCount, 1, '公付 = 1');
    eq(d.substituteCount, 0, 'A 沒有代過別人的課（g05 調課不計）');
});

await suite.case('週數覆寫：10 月改 5 週時，原定時數與超鐘點門檻依覆寫計算（A 6 節/週、D 21 節/週）', () => {
    const c = calc();
    c.setWeeksOverride(115, { 10: 5 });
    const res = c.calculate(115, 10, buildGoldenSchedule(), [], roster);
    // 手算：A 6×5=30、D 21×5=105；基本門檻 20×5=100；D 超鐘點 5
    eq([row(res, '巫阿福').originalHours, row(res, '巫阿福').baseMonthlyHours], [30, 100], 'A 原定與門檻');
    eq([row(res, '黃大俠').originalHours, row(res, '黃大俠').overtimeHours], [105, 5], 'D 原定與超鐘點');
    // 其他學年度、其他月份不受影響
    eq(c.getWeeksInMonth(114, 10), 4, '114 學年度 10 月沿用預設 4');
    eq(c.getWeeksInMonth(115, 11), 4, '115 學年度 11 月沿用預設 4');
    eq(c.getWeeksInMonth('115', '10'), 5, '字串年月也能命中覆寫');
});

await suite.case('週數覆寫：暑假 8 月設 1 週後不再算負時數；非法值（空、7、小數）視為未設定', () => {
    const c = calc();
    c.setWeeksOverride(115, { 8: 1, 7: '', 9: 7, 10: 2.5, 11: 'abc', 12: '0' });
    eq(c.getWeeksInMonth(115, 8), 1, '8 月 1 週');
    eq(c.getWeeksInMonth(115, 7), 0, '空字串 → 預設（7 月 0）');
    eq(c.getWeeksInMonth(115, 9), 4, '7 超出 0–6 → 預設');
    eq(c.getWeeksInMonth(115, 10), 4, '小數 → 預設');
    eq(c.getWeeksInMonth(115, 11), 4, '非數字 → 預設');
    eq(c.getWeeksInMonth(115, 12), 0, '"0" 為合法 0 週');
    c.setWeeksOverride(115, {});
    eq(c.getWeeksInMonth(115, 8), 0, '清空覆寫後回到預設');
});

await suite.case('無覆寫時結果與預設完全相同（深比較）', () => {
    const a = run(115, 10, buildGoldenSchedule(), goldenRecordsForCalculator());
    const c = calc();
    c.setWeeksOverride(115, {});
    c.setWeeksOverride(114, { 10: 5 });   // 其他學年度的覆寫不得外溢
    const b = c.calculate(115, 10, buildGoldenSchedule(), goldenRecordsForCalculator(), roster);
    eq(b, a, '結果一致');
});

await suite.case('明細分頁：列數與彙總的代課／被代課總數一致（同一口徑）', () => {
    const c = calc();
    const records = goldenRecordsForCalculator();
    const res = c.calculate(115, 10, buildGoldenSchedule(), records, roster);
    const rows = c.getMonthlyDetailRows(records, 115, 10);
    // 黃金資料 10 月 in-scope 共 10 筆（g01–g10），x01–x03 跨月不得出現
    eq(rows.length, 10, '當月明細 10 列');
    eq(rows.filter(r => r.type === '代課').length, res.reduce((s, r) => s + r.substituteHours, 0), '代課列數 = 彙總代課增加合計（9）');
    eq(rows.filter(r => r.deducted).length, res.reduce((s, r) => s + r.substitutedHours, 0), '扣時數列數 = 彙總被代課減少合計（5）');
    eq(rows.filter(r => r.type === '調課').length, 1, '調課 1 列');
    eq(rows.filter(r => r.type === '調課').every(r => !r.deducted), true, '調課不扣');
    eq(rows[0].date, '2026-10-01', '依日期排序');
    eq(rows[0].weekday, '週四', '2026-10-01 為週四');
});

await suite.case('buildWorkbook：兩個分頁、名稱正確、明細列數與內容', () => {
    const c = calc();
    const records = goldenRecordsForCalculator();
    const res = c.calculate(115, 10, buildGoldenSchedule(), records, roster);
    const wb = c.buildWorkbook(res, 115, 10, records, XLSX);
    eq(wb.SheetNames, ['結算表', '明細'], '分頁名稱');
    const detail = XLSX.utils.sheet_to_json(wb.Sheets['明細'], { header: 1 });
    eq(detail[2][0], '日期', '明細表頭第一欄');
    eq(detail[2].length, 12, '明細 12 欄');
    eq(detail[2].slice(9), ['是否扣原任課教師時數', '字號／證明', '事由'], '既有欄位位置不變，新增欄位在最後');
    eq(detail.length - 3, 10, '明細資料列 10');
    ok(detail.slice(3).some(r => r[5] === '代課' && r[8] === '公假' && r[9] === '否'), '公假代課標示不扣');
    ok(detail.slice(3).some(r => r[5] === '代課' && r[8] === '事假' && r[9] === '是'), '事假代課標示扣');
    const one = [{ ...records.find(r => r.type === '代課'), docNumber: '測字第1號', reason: '帶隊參加科展' }];
    const d2 = XLSX.utils.sheet_to_json(c.buildWorkbook(c.calculate(115, 10, buildGoldenSchedule(), one, roster), 115, 10, one, XLSX).Sheets['明細'], { header: 1 });
    eq(d2[3].slice(10), ['測字第1號', '帶隊參加科展'], '字號與事由寫入明細');
});

suite.print();
process.exit(suite.failed ? 1 : 0);
