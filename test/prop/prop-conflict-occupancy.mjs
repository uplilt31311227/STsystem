/**
 * 屬性測試：衝堂與班級時段佔用
 *
 * 對應歷史 bug（commit 短 hash 為修正該 bug 的提交）：
 *   [衝堂重驗]  核准前重驗衝堂（fail-closed）、在途申請納入佔用
 *   [調課衝堂]  調課衝堂依實際日期檢查已指派紀錄；請假教師處理
 *   [遠距調課]  遠距調課移入、查詢窗口與短 TTL 快取、調課不誤判請假
 *   [時段佔用]  時段 B 佔用、當日有效課表、同批連調、併發互斥（前端側）
 *   （條件項）多重調課批次受影響節次收集（collectAffectedSwapSlots）
 *
 * 通過只代表「已測試未見失敗案例」，不代表已證明。
 * 執行：node test/prop/prop-conflict-occupancy.mjs
 */
process.env.TZ = 'Asia/Taipei';

import { fc, runProp, runPropAsync, finish } from '../helpers/prop-harness.mjs';
import {
    findAssignmentConflict, pendingRequestsToOccupancyRecords, dedupeRecords,
    shiftDate, fetchRecordsAroundDates, createShortTtlCache, PENDING_ID_PREFIX,
} from '../../src/js/modules/v2/assignmentConflict.js';
import { findSwapDateConflict, findLeaveOnDate } from '../../src/js/modules/recommendationEngine.js';
import { addDaysLocal } from '../../src/js/modules/localDate.js';
import {
    applySwapsToSchedule, findClassSlotConflict, collectAffectedSwapSlots,
} from '../../src/js/modules/slotOccupancy.js';
import { runExclusive, isBusy } from '../../src/js/modules/busyGuard.js';
import { runWithRecordsGuard, RecordsStaleError } from '../../src/js/modules/v2/recordsGuard.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const nullness = (x) => x === null;

// ── 共用產生器：高碰撞小集合 ──
const DATES = ['2026-11-16', '2026-11-17', '2026-11-18'];
const PERIODS = ['第一節', '第二節', '第三節'];
const TEACHERS = ['甲', '乙', '丙', '丁'];
const STATUSES = ['approved', 'pending_swap_consent', 'pending_approval', 'rejected', undefined];
const dateArb = fc.constantFrom(...DATES);
const periodArb = fc.constantFrom(...PERIODS);
const teacherArb = fc.constantFrom(...TEACHERS);

const recBaseArb = fc.record({
    type: fc.constantFrom('代課', '調課'),
    date: dateArb, period: periodArb,
    originalTeacher: teacherArb,
    substituteTeacher: fc.constantFrom(...TEACHERS, ''),
    swapTeacher: fc.constantFrom(...TEACHERS, undefined),
    swapDate: dateArb, swapPeriod: periodArb,
    status: fc.constantFrom(...STATUSES),
    isSelfSwap: fc.constantFrom(true, false, undefined),
    className: fc.constantFrom('C1', 'C2'),
});
const withIds = (rows) => rows.map((r, i) => ({ ...r, id: `r${i}` }));
const recordsArb = fc.array(recBaseArb, { maxLength: 8 }).map(withIds);

// ═══════════════ [衝堂重驗] ═══════════════
const subQArb = fc.record({
    type: fc.constant('代課'), date: dateArb, period: periodArb, className: fc.constantFrom('C1', 'C2'),
    originalTeacher: teacherArb, substituteTeacher: teacherArb,
});

runProp('[衝堂重驗] P1 代課：同日同節已有他筆紀錄佔用該代課教師 ⇒ 必回報衝突（反之無此類紀錄且無班級衝突時才可能為 null）',
    fc.property(subQArb, recordsArb, (q, records) => {
        const occupied = records.some(r => r.date === q.date && r.period === q.period
            && (r.substituteTeacher === q.substituteTeacher || r.swapTeacher === q.substituteTeacher));
        const hit = findAssignmentConflict(q, records);
        return occupied ? hit !== null : true;
    }));

runProp('[衝堂重驗] P1b 自我調課申請永不衝突', fc.property(subQArb, recordsArb, (q, records) =>
    findAssignmentConflict({ ...q, isSelfSwap: true }, records) === null));

runProp('[衝堂重驗] P2 傳入 excludeRecordId 等價於先濾掉該筆紀錄（編輯自己不誤擋）',
    fc.property(subQArb, recordsArb, fc.nat({ max: 8 }), (q, records, k) => {
        const ex = `r${k}`;
        const a = findAssignmentConflict(q, records, ex);
        const b = findAssignmentConflict(q, records.filter(r => r.id !== ex));
        return nullness(a) === nullness(b);
    }));

runProp('[衝堂重驗] P2c 紀錄只帶 recordId（無 id）時，excludeRecordId 同樣等價於先濾掉該筆',
    fc.property(subQArb, recordsArb, fc.nat({ max: 8 }), (q, records, k) => {
        const ex = `r${k}`;
        const only = records.map(({ id, ...rest }) => ({ ...rest, recordId: id }));
        const a = findAssignmentConflict(q, only, ex);
        const b = findAssignmentConflict(q, only.filter(r => r.recordId !== ex));
        const c = findLeaveOnDate({ teacherName: q.originalTeacher, date: q.date, records: only, excludeRecordId: ex });
        const d = findLeaveOnDate({ teacherName: q.originalTeacher, date: q.date, records: only.filter(r => r.recordId !== ex) });
        return nullness(a) === nullness(b) && nullness(c) === nullness(d);
    }));

runProp('[衝堂重驗] P2b 唯一佔用者被排除後必為 null、未排除則必衝突', fc.property(subQArb, (q) => {
    const r = { id: 'only', type: '代課', date: q.date, period: q.period, className: 'C9',
        originalTeacher: '戊', substituteTeacher: q.substituteTeacher, status: 'approved' };
    return findAssignmentConflict(q, [r]) !== null && findAssignmentConflict(q, [r], 'only') === null;
}));

const reqArb = fc.record({
    status: fc.constantFrom('pending', 'pending_swap_consent', 'pending_approval', 'approved', 'rejected', undefined, 'weird'),
    isSelfSwap: fc.constantFrom(true, false, undefined),
    date: dateArb, swapDate: fc.constantFrom(...DATES, undefined),
    originalTeacher: teacherArb,
}).map(r => r);
const reqsArb = fc.array(reqArb, { maxLength: 8 }).map(rows => rows.map((r, i) => ({ ...r, reqId: `q${i}` })));
const PENDING = new Set(['pending', 'pending_swap_consent', 'pending_approval']);

runProp('[衝堂重驗] P3 pendingRequestsToOccupancyRecords：只轉在途、非自我調課、排除 excludeReqId，id 皆 pending: 開頭',
    fc.property(reqsArb, fc.nat({ max: 8 }), fc.boolean(), (reqs, k, useEx) => {
        const ex = useEx ? `q${k}` : null;
        const out = pendingRequestsToOccupancyRecords(reqs, { excludeReqId: ex });
        const want = reqs.filter(r => PENDING.has(r.status) && r.reqId !== ex && !r.isSelfSwap);
        return out.length === want.length
            && out.every((o, i) => o.id === `${PENDING_ID_PREFIX}${want[i].reqId}` && o.id.startsWith('pending:') && o.__pending === true)
            && out.every(o => o.status !== 'approved' && o.status !== 'rejected' && !o.isSelfSwap);
    }));

runProp('[衝堂重驗] P3b 指定日期範圍時，date 或 swapDate 任一落在範圍內才保留',
    fc.property(reqsArb, dateArb, dateArb, (reqs, x, y) => {
        const [a, b] = x <= y ? [x, y] : [y, x];
        const inR = (d) => !!d && d >= a && d <= b;
        const out = pendingRequestsToOccupancyRecords(reqs, { startDate: a, endDate: b });
        const want = reqs.filter(r => PENDING.has(r.status) && !r.isSelfSwap && (inR(r.date) || inR(r.swapDate)));
        return out.length === want.length && out.every((o, i) => o.reqId === want[i].reqId);
    }));

// ═══════════════ [調課衝堂] ═══════════════
const swapQArb = fc.record({
    teacherA: teacherArb, dateA: dateArb, periodA: periodArb,
    teacherB: teacherArb, dateB: dateArb, periodB: periodArb,
});
const flip = (q) => ({ teacherA: q.teacherB, dateA: q.dateB, periodA: q.periodB,
    teacherB: q.teacherA, dateB: q.dateA, periodB: q.periodA });

runProp('[調課衝堂] P1 findSwapDateConflict 對 (A,B) 互換對稱（null 與否）',
    fc.property(swapQArb, recordsArb, (q, records) =>
        nullness(findSwapDateConflict({ ...q, records })) === nullness(findSwapDateConflict({ ...flip(q), records }))));

runProp('[調課衝堂] P2 單調：增加紀錄不會讓原本的衝突消失',
    fc.property(swapQArb, recordsArb, recBaseArb, (q, records, extra) => {
        const before = findSwapDateConflict({ ...q, records });
        const after = findSwapDateConflict({ ...q, records: [...records, { ...extra, id: 'extra' }] });
        return before === null || after !== null;
    }));

runProp('[調課衝堂] P3 findLeaveOnDate 帶 period 時只命中該節（與獨立 oracle 一致）',
    fc.property(teacherArb, dateArb, periodArb, recordsArb, (t, date, period, records) => {
        const got = findLeaveOnDate({ teacherName: t, date, period, records });
        const want = records.filter(r => r.date === date && r.period === period && r.originalTeacher === t
            && r.status !== 'rejected' && r.type !== '調課' && !r.isSelfSwap);
        if (want.length === 0) return got === null;
        return got !== null && same(got.periods, [period]) && got.detail.period === period && got.detail.date === date;
    }));

runProp('[調課衝堂] P4 調課或自我調課紀錄永不被視為請假', fc.property(
    teacherArb, dateArb, fc.option(periodArb, { nil: null }), recordsArb, (t, date, period, records) => {
        const onlyNonLeave = records.map(r => (r.type === '調課' || r.isSelfSwap === true) ? r : { ...r, type: '調課' });
        return findLeaveOnDate({ teacherName: t, date, period, records: onlyNonLeave }) === null;
    }));

runProp('[調課衝堂] P3c 調課雙方當日請假：請假節次涵蓋要上的那一節才擋（role=請假），同日其他節不擋',
    fc.property(swapQArb, fc.constantFrom('A', 'B'), fc.boolean(), (q, who, sameSlot) => {
        fc.pre(q.teacherA !== q.teacherB);
        // A 要去上 (dateB,periodB)；B 要去上 (dateA,periodA)；請假者為被調去上課的那一位
        const leaver = who === 'A' ? q.teacherA : q.teacherB;
        const date = who === 'A' ? q.dateB : q.dateA;
        const period = who === 'A' ? q.periodB : q.periodA;
        const otherPeriod = PERIODS.find(p => p !== period);
        const leave = { id: 'L1', type: '代課', date, period: sameSlot ? period : otherPeriod, originalTeacher: leaver, substituteTeacher: 'Z', status: 'approved', className: 'C9' };
        const hit = findSwapDateConflict({ ...q, records: [leave] });
        // 另一條腿的時段若恰與請假紀錄同日同節且為同一位教師，也可能是請假命中，故只在「請假節次不涵蓋」時要求非請假命中為 null
        return sameSlot ? (hit !== null && hit.role === '請假' && hit.teacher === leaver) : (hit === null || hit.role !== '請假' || hit.period !== otherPeriod);
    }));

runProp('[調課衝堂] P5 A 與 B 相同（含前後空白、全形空白變體）⇒ null',
    fc.property(teacherArb, fc.constantFrom('', ' ', '　', '​'), fc.constantFrom('', ' ', '　', '﻿'),
        dateArb, periodArb, dateArb, periodArb, recordsArb, (t, p1, p2, dA, pA, dB, pB, records) =>
            findSwapDateConflict({ teacherA: t, dateA: dA, periodA: pA, teacherB: `${p1}${t}${p2}`, dateB: dB, periodB: pB, records }) === null));

runProp('[調課衝堂] P6 姓名空白變體不影響衝突判斷（null 與否一致）',
    fc.property(swapQArb, recordsArb, fc.constantFrom(' ', '　', '​'), (q, records, ws) => {
        const v = (s) => (s == null ? s : `${ws}${s}${ws}`);
        const rv = records.map(r => ({ ...r, originalTeacher: v(r.originalTeacher), substituteTeacher: v(r.substituteTeacher), swapTeacher: v(r.swapTeacher) }));
        return nullness(findSwapDateConflict({ ...q, records })) === nullness(findSwapDateConflict({ ...q, teacherA: v(q.teacherA), teacherB: v(q.teacherB), records: rv }));
    }));

// ═══════════════ [遠距調課] ═══════════════
const DAY = 86400000;
const pad2 = (n) => String(n).padStart(2, '0');
const utcStr = (ms) => { const d = new Date(ms); return `${String(d.getUTCFullYear()).padStart(4, '0')}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`; };
const D_1900 = Date.UTC(1900, 0, 1);
const realDateArb = fc.integer({ min: 0, max: Math.round((Date.UTC(2100, 11, 31) - D_1900) / DAY) }).map(n => utcStr(D_1900 + n * DAY));

runProp('[遠距調課] P1 shiftDate 可逆、與 addDaysLocal 一致（跨月、跨年、閏年）',
    fc.property(realDateArb, fc.integer({ min: -800, max: 800 }), (s, n) =>
        shiftDate(shiftDate(s, n), -n) === s && shiftDate(s, n) === addDaysLocal(s, n)));

const poolArb = fc.array(fc.record({
    id: fc.option(fc.constantFrom('a', 'b', 'c', 'd'), { nil: undefined }),
    recordId: fc.option(fc.constantFrom('a', 'b', 'c'), { nil: undefined }),
    date: dateArb, period: periodArb, originalTeacher: teacherArb,
}), { maxLength: 6 });

await runPropAsync('[遠距調課] P2 fetchRecordsAroundDates 每個日期都查 date±days，輸出 key 唯一',
    fc.asyncProperty(fc.array(fc.option(realDateArb, { nil: '' }), { maxLength: 4 }), fc.integer({ min: 0, max: 60 }), poolArb,
        async (dates, days, pool) => {
            const calls = [];
            const out = await fetchRecordsAroundDates(dates, async (range) => { calls.push(range); return pool; }, days);
            const distinct = [...new Set(dates.filter(Boolean))];
            const covered = distinct.every(d => calls.some(c => c.startDate === shiftDate(d, -days) && c.endDate === shiftDate(d, days)));
            const keys = out.map(r => r.recordId || r.id || r.reqId || JSON.stringify([r.date, r.period, r.originalTeacher, r.substituteTeacher, r.swapTeacher]));
            return calls.length === distinct.length && covered && new Set(keys).size === keys.length;
        }));

await runPropAsync('[遠距調課] P3 createShortTtlCache：失敗不快取、TTL 內成功只呼叫一次（模型對照）',
    fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 30 }),
        fc.array(fc.integer({ min: 0, max: 3000 }), { minLength: 1, maxLength: 30 }), async (outcomes, dts) => {
            const TTL = 1000;
            let clock = 0, calls = 0;
            const cache = createShortTtlCache(async () => {
                const ok = outcomes[calls % outcomes.length];
                calls++;
                if (!ok) throw new Error('fail');
                return calls;
            }, TTL, () => clock);
            let model = null;       // { at, ok, value } 目前快取
            let modelCalls = 0;
            for (const dt of dts) {
                clock += dt;
                const live = model && clock - model.at < TTL;
                let r, err = null;
                try { r = await cache.get(); } catch (e) { err = e; }
                if (live) {
                    if (calls !== modelCalls) return false;
                    if (!model.ok ? !err : (err || r !== model.value)) return false;
                } else {
                    const ok = outcomes[modelCalls % outcomes.length];
                    modelCalls++;
                    if (calls !== modelCalls) return false;
                    if (ok ? (err || r !== modelCalls) : !err) return false;
                    model = ok ? { at: clock, ok: true, value: modelCalls } : null;
                }
            }
            return true;
        }));

await runPropAsync('[遠距調課] P3b createShortTtlCache：併發呼叫共用同一個 Promise、loader 只跑一次',
    fc.asyncProperty(fc.integer({ min: 2, max: 6 }), fc.boolean(), async (k, ok) => {
        let calls = 0;
        const cache = createShortTtlCache(async () => { calls++; if (!ok) throw new Error('x'); return 1; }, 1000, () => 0);
        const ps = Array.from({ length: k }, () => cache.get());
        const allSame = ps.every(p => p === ps[0]);
        await Promise.allSettled(ps);
        return allSame && calls === 1;
    }));

const dedupeRecArb = fc.array(fc.record({
    recordId: fc.option(fc.constantFrom('a', 'b'), { nil: undefined }),
    id: fc.option(fc.constantFrom('a', 'c'), { nil: undefined }),
    reqId: fc.option(fc.constantFrom('d', 'b'), { nil: undefined }),
    date: dateArb, period: periodArb, tag: fc.nat({ max: 99 }),
}), { maxLength: 10 });
const keyOf = (r) => r.recordId || r.id || r.reqId || JSON.stringify([r.date, r.period, r.originalTeacher, r.substituteTeacher, r.swapTeacher]);

runProp('[遠距調課] P4 dedupeRecords：冪等、不增筆、同 key 保留後者、key 唯一',
    fc.property(dedupeRecArb, (rows) => {
        const out = dedupeRecords(rows);
        const keys = out.map(keyOf);
        const lastOf = new Map();
        rows.forEach(r => lastOf.set(keyOf(r), r));
        return same(dedupeRecords(out), out) && out.length <= rows.length && new Set(keys).size === keys.length
            && out.length === lastOf.size && out.every(r => lastOf.get(keyOf(r)) === r);
    }));

// ═══════════════ [時段佔用]前端側 ═══════════════
const WD = { '2026-11-16': '週一', '2026-11-17': '週二', '2026-11-18': '週三' };
const CLASSES = ['C1', 'C2'];
const SLOTS = []; // (className, date, period)
for (const c of CLASSES) for (const d of DATES) for (const p of PERIODS) SLOTS.push({ c, d, p });
const TCH6 = ['T0', 'T1', 'T2', 'T3', 'T4', 'T5'];

const scheduleCfgArb = (allowCo) => fc.array(
    fc.record({ t: fc.nat({ max: 5 }), co: allowCo ? fc.option(fc.nat({ max: 5 }), { nil: null }) : fc.constant(null) }),
    { minLength: SLOTS.length, maxLength: SLOTS.length });
const buildSchedule = (cfg) => {
    const rows = [];
    cfg.forEach((s, i) => {
        const { c, d, p } = SLOTS[i];
        rows.push({ weekday: WD[d], period: p, className: c, teacher: TCH6[s.t], subject: `S${s.t}`, domain: 'D' });
        if (s.co !== null && s.co !== s.t) rows.push({ weekday: WD[d], period: p, className: c, teacher: TCH6[s.co], subject: `S${s.co}`, domain: 'D' });
    });
    return rows;
};
const CREATED = ['2026-11-10T00:00:00.000Z', '2026-11-10T00:00:01.000Z', '2026-11-11T00:00:00.000Z'];
const rawSwapArb = fc.record({
    c: fc.constantFrom(...CLASSES), a: fc.nat({ max: 8 }), b: fc.nat({ max: 8 }),
    created: fc.constantFrom(...CREATED), swapSubj: fc.option(fc.constantFrom('X1', 'X2'), { nil: undefined }),
    subj: fc.option(fc.constantFrom('Y1', 'Y2'), { nil: undefined }),
});
const makeSwaps = (cfg, raws) => {
    const out = [];
    raws.forEach((w, i) => {
        if (w.a === w.b) return;
        const base = CLASSES.indexOf(w.c) * 9;
        const sa = SLOTS[base + w.a], sb = SLOTS[base + w.b];
        const ta = TCH6[cfg[base + w.a].t], tb = TCH6[cfg[base + w.b].t];
        if (ta === tb) return;
        out.push({
            id: `sw${i}`, type: '調課', status: 'approved', className: w.c, createdAt: w.created,
            date: sa.d, weekday: WD[sa.d], period: sa.p, originalTeacher: ta, subject: w.subj,
            swapDate: sb.d, swapWeekday: WD[sb.d], swapPeriod: sb.p, swapTeacher: tb, swapSubject: w.swapSubj,
        });
    });
    return out;
};
const rowsAt = (sched, wd, period, className) => sched.filter(c => c.weekday === wd && c.period === period && c.className === className);

runProp('[時段佔用] P1 applySwapsToSchedule 不改動輸入', fc.property(
    scheduleCfgArb(true), fc.array(rawSwapArb, { maxLength: 6 }), dateArb, (cfg, raws, d) => {
        const sched = buildSchedule(cfg);
        const records = makeSwaps(cfg, raws);
        const s0 = JSON.stringify(sched), r0 = JSON.stringify(records);
        applySwapsToSchedule(sched, records, d);
        return JSON.stringify(sched) === s0 && JSON.stringify(records) === r0;
    }));

runProp('[時段佔用] P2 單筆成立調課：時段 A 任課者換成 swapTeacher、時段 B 任課者換成 originalTeacher',
    fc.property(scheduleCfgArb(true), rawSwapArb, (cfg, raw) => {
        const [r] = makeSwaps(cfg, [raw]);
        fc.pre(!!r);
        const sched = buildSchedule(cfg);
        for (const d of new Set([r.date, r.swapDate])) {
            const eff = applySwapsToSchedule(sched, [r], d);
            if (r.date === d) {
                const rows = rowsAt(eff, r.weekday, r.period, r.className);
                if (!rows.some(c => c.teacher === r.swapTeacher) || rows.some(c => c.teacher === r.originalTeacher)) return false;
            }
            if (r.swapDate === d) {
                const rows = rowsAt(eff, r.swapWeekday, r.swapPeriod, r.className);
                if (!rows.some(c => c.teacher === r.originalTeacher) || rows.some(c => c.teacher === r.swapTeacher)) return false;
            }
        }
        return true;
    }));

runProp('[時段佔用] P3 冪等：每格單一教師的課表，對自己的輸出再套用一次結果不變',
    fc.property(scheduleCfgArb(false), fc.array(rawSwapArb, { maxLength: 6 }), dateArb, (cfg, raws, d) => {
        const sched = buildSchedule(cfg);
        const records = makeSwaps(cfg, raws);
        const once = applySwapsToSchedule(sched, records, d);
        return same(applySwapsToSchedule(once, records, d), once);
    }));

runProp('[時段佔用] P4 紀錄排列順序無關（createdAt 為 ISO 字串、id 兩兩相異）',
    fc.property(scheduleCfgArb(true), fc.array(rawSwapArb, { minLength: 2, maxLength: 6 }),
        fc.array(fc.integer({ min: 0, max: 1000 }), { minLength: 6, maxLength: 6 }), dateArb, (cfg, raws, keys, d) => {
            const sched = buildSchedule(cfg);
            const records = makeSwaps(cfg, raws);
            const shuffled = records.map((r, i) => ({ r, k: keys[i] })).sort((x, y) => x.k - y.k).map(x => x.r);
            return same(applySwapsToSchedule(sched, records, d), applySwapsToSchedule(sched, shuffled, d));
        }));

runProp('[時段佔用] P5 自我調課、代課、在途與已駁回紀錄不改變任課者',
    fc.property(scheduleCfgArb(true), fc.array(rawSwapArb, { maxLength: 6 }), fc.constantFrom('self', 'sub', 'pending', 'rejected', 'pending_flag'),
        dateArb, (cfg, raws, kind, d) => {
            const sched = buildSchedule(cfg);
            const records = makeSwaps(cfg, raws).map(r => {
                if (kind === 'self') return { ...r, isSelfSwap: true };
                if (kind === 'sub') return { ...r, type: '代課' };
                if (kind === 'pending') return { ...r, status: 'pending_approval' };
                if (kind === 'rejected') return { ...r, status: 'rejected' };
                return { ...r, __pending: true };
            });
            return same(applySwapsToSchedule(sched, records, d), sched);
        }));

runProp('[時段佔用] P6 findClassSlotConflict：同批紀錄恆為 null', fc.property(
    recordsArb, dateArb, periodArb, teacherArb, fc.constantFrom('C1', 'C2'), (records, date, period, teacher, className) => {
        const anchor = { batchId: 'B1', initiatedBy: 'u1' };
        const batch = records.map(r => ({ ...r, batchId: 'B1', initiatedBy: 'u1' }));
        return findClassSlotConflict({ className, date, period, teacher, records: batch, anchor }) === null;
    }));

runProp('[時段佔用] P6b 非同批：同班同節已有該教師的代課 ⇒ 衝突；排除該筆 id 後為 null',
    fc.property(dateArb, periodArb, teacherArb, (date, period, teacher) => {
        const r = { id: 'x1', type: '代課', status: 'approved', className: 'C1', date, period, originalTeacher: teacher, substituteTeacher: '丁' };
        const base = { className: 'C1', date, period, teacher, records: [r] };
        return findClassSlotConflict(base) !== null
            && findClassSlotConflict({ ...base, excludeRecordId: 'x1' }) === null
            && findClassSlotConflict({ ...base, anchor: { batchId: 'B', initiatedBy: 'u' } }) !== null;
    }));

await runPropAsync('[時段佔用] P7 runExclusive：同 key 最大併發數 ≤ 1（交錯排程）',
    fc.asyncProperty(fc.scheduler(), fc.array(fc.constantFrom('k1', 'k2'), { minLength: 1, maxLength: 10 }), async (s, keys) => {
        const running = { k1: 0, k2: 0 };
        const maxSeen = { k1: 0, k2: 0 };
        const ran = { k1: 0, k2: 0 };
        const work = (k) => async () => {
            running[k]++; maxSeen[k] = Math.max(maxSeen[k], running[k]); ran[k]++;
            await s.schedule(Promise.resolve());
            running[k]--;
        };
        const tasks = keys.map(k => s.schedule(Promise.resolve()).then(() => runExclusive(k, work(k))));
        await s.waitFor(Promise.all(tasks));
        const results = await Promise.all(tasks);
        return maxSeen.k1 <= 1 && maxSeen.k2 <= 1 && !isBusy('k1') && !isBusy('k2')
            && results.filter(r => !r.skipped).length === ran.k1 + ran.k2
            && keys.every(k => ran[k] >= 1);
    }));

const attemptArb = fc.record({ verifyOk: fc.boolean(), commit: fc.constantFrom('ok', 'stale', 'other') });
await runPropAsync('[時段佔用] P8 runWithRecordsGuard：最多 maxAttempts 次、僅 RECORDS_STALE 重試、verify 失敗不 commit（模型對照）',
    fc.asyncProperty(fc.array(attemptArb, { maxLength: 8 }), fc.integer({ min: 1, max: 6 }), async (script, maxAttempts) => {
        const at = (i) => script[i] ?? { verifyOk: true, commit: 'stale' };
        let reads = 0, verifies = 0, commits = 0, backoffs = 0;
        let actual;
        try {
            const v = await runWithRecordsGuard({
                readSeq: async () => reads++,
                verify: async () => { const i = verifies++; if (!at(i).verifyOk) { const e = new Error('衝堂'); e.code = 'CONFLICT'; throw e; } },
                commit: async (seq) => {
                    const i = commits++;
                    const k = at(i).commit;
                    if (k === 'stale') throw new RecordsStaleError();
                    if (k === 'other') { const e = new Error('其他'); e.code = 'OTHER'; throw e; }
                    return `ok@${seq}`;
                },
                maxAttempts, backoff: async () => { backoffs++; },
            });
            actual = { kind: 'ok', v };
        } catch (e) { actual = { kind: e.code }; }
        // 模型
        let mv = 0, mc = 0, mb = 0, want = null;
        for (let a = 1; a <= maxAttempts && want === null; a++) {
            const step = at(a - 1);
            mv++;
            if (!step.verifyOk) { want = { kind: 'CONFLICT' }; break; }
            mc++;
            if (step.commit === 'ok') want = { kind: 'ok', v: `ok@${a - 1}` };
            else if (step.commit === 'other') want = { kind: 'OTHER' };
            else if (a < maxAttempts) mb++;
            else want = { kind: 'RECORDS_BUSY' };
        }
        return same(actual, want) && verifies === mv && commits === mc && backoffs === mb && commits <= maxAttempts
            && reads === verifies;
    }));

// ═══════════════ [批次受影響節次] 條件項：批次受影響節次收集（collectAffectedSwapSlots）═══════════════
// oracle：把每筆調課的兩個時段攤平成「日期|節次」鍵集合，與函式輸出攤平後的集合比較。
const legArb = fc.record({ dateA: dateArb, periodA: periodArb, dateB: dateArb, periodB: periodArb });
const batchArb = fc.array(legArb, { maxLength: 8 });
const slotKeys = (m) => {
    const out = [];
    for (const [d, ps] of m) for (const p of ps) out.push(`${d}|${p}`);
    return out;
};
const expectedKeys = (batch) => new Set(batch.flatMap((l) => [`${l.dateA}|${l.periodA}`, `${l.dateB}|${l.periodB}`]));

runProp('[批次受影響節次] P1 每一筆調課的時段 A 與時段 B 都收進集合，且集合不含批次以外的槽位',
    fc.property(batchArb, (batch) => {
        const keys = slotKeys(collectAffectedSwapSlots(batch));
        const want = expectedKeys(batch);
        return keys.length === want.size && new Set(keys).size === keys.length && keys.every((k) => want.has(k))
            && [...want].every((k) => keys.includes(k));
    }));

runProp('[批次受影響節次] P2 批次以外的日期與節次必不在集合內',
    fc.property(batchArb, dateArb, periodArb, (batch, d, p) => {
        const m = collectAffectedSwapSlots(batch);
        const inBatch = batch.some((l) => (l.dateA === d && l.periodA === p) || (l.dateB === d && l.periodB === p));
        return (m.has(d) && m.get(d).has(p)) === inBatch;
    }));

runProp('[批次受影響節次] P3 不改輸入（凍結輸入不丟錯、內容不變）',
    fc.property(batchArb, (batch) => {
        const snapshot = JSON.stringify(batch);
        const frozen = Object.freeze(batch.map((l) => Object.freeze({ ...l })));
        collectAffectedSwapSlots(frozen);
        return JSON.stringify(batch) === snapshot;
    }));

runProp('[批次受影響節次] P4 與腿的排列順序無關（集合內容相同）',
    fc.property(batchArb, fc.infiniteStream(fc.nat()), (batch, rnds) => {
        const shuffled = [...batch];
        const it = rnds[Symbol.iterator]();
        for (let i = shuffled.length - 1; i > 0; i--) {
            const j = it.next().value % (i + 1);
            [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
        }
        const a = slotKeys(collectAffectedSwapSlots(batch)).sort();
        const b = slotKeys(collectAffectedSwapSlots(shuffled)).sort();
        return same(a, b);
    }));

runProp('[批次受影響節次] 手算例子', fc.property(fc.constant(0), () => {
    const m = collectAffectedSwapSlots([
        { dateA: '2026-11-16', periodA: '第一節', dateB: '2026-11-17', periodB: '第二節' },
        { dateA: '2026-11-16', periodA: '第三節', dateB: '2026-11-16', periodB: '第一節' },
    ]);
    return same([...m].map(([d, ps]) => [d, [...ps]]), [['2026-11-16', ['第一節', '第三節']], ['2026-11-17', ['第二節']]])
        && collectAffectedSwapSlots([]).size === 0;
}), { numRuns: 1 });

finish();
