/**
 * 調代課紀錄頁的排序（純函式，不動原陣列）。
 *
 * 資料來源本身的順序不一致（即時視窗按 createdAt、日期篩選按 date、歷史學期整批查詢），
 * 所以排序一律在顯示層明確做一次。每種方式都有固定的次要排序鍵，同值時順序穩定、可預期。
 */
import { periodIndex } from '../periods.js';

export const RECORD_SORT_MODES = [
    { key: 'created',  label: '最新建立' },
    { key: 'dateDesc', label: '日期（新→舊）' },
    { key: 'dateAsc',  label: '日期（舊→新）' },
    { key: 'teacher',  label: '原教師' },
    { key: 'class',    label: '班級' },
    { key: 'type',     label: '類型' },
];
export const DEFAULT_RECORD_SORT = 'created';

const str = (v) => (v == null ? '' : String(v));

// Collator 只建一次：String.prototype.localeCompare 帶 locale 參數時每次呼叫都會重建，排序時是大宗成本。
// 與 a.localeCompare(b, 'zh-TW', { numeric: true }) 及 a.localeCompare(b) 的比較結果相同。
const ZH_COLLATOR = new Intl.Collator('zh-TW', { numeric: true });
const DEFAULT_COLLATOR = new Intl.Collator();
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** createdAt 可能是 ISO 字串、Firestore Timestamp 或毫秒數，統一成可比較的毫秒值。 */
function createdMs(r) {
    const v = r?.createdAt;
    if (v == null) return 0;
    if (typeof v === 'number') return v;
    if (typeof v.toMillis === 'function') return v.toMillis();
    if (typeof v.seconds === 'number') return v.seconds * 1000;
    const t = Date.parse(v);
    return Number.isNaN(t) ? 0 : t;
}

/** 日期字串比較：兩端都是 YYYY-MM-DD 時字碼大小即日期先後（與 Collator 結果相同）；其餘格式照 Collator。 */
const compareDateStr = (a, b) => (ISO_DATE.test(a) && ISO_DATE.test(b)
    ? (a < b ? -1 : a > b ? 1 : 0)
    : DEFAULT_COLLATOR.compare(a, b));

/** 同一天內依節次先後（第一節→第八節）。dateRank 相同表示日期字串比較為相等。 */
const bySlotAsc  = (a, b) => a.dateRank - b.dateRank || a.periodIdx - b.periodIdx;
const bySlotDesc = (a, b) => b.dateRank - a.dateRank || a.periodIdx - b.periodIdx;
const byCreatedDesc = (a, b) => b.created - a.created;

// 以下比較器吃的是預先算好的 view：{ rec, dateStr, dateRank, periodIdx, created, rank }
const COMPARATORS = {
    created:  (a, b) => byCreatedDesc(a, b) || bySlotDesc(a, b),
    dateDesc: (a, b) => bySlotDesc(a, b) || byCreatedDesc(a, b),
    dateAsc:  (a, b) => bySlotAsc(a, b) || byCreatedDesc(a, b),
    teacher:  (a, b) => a.rank - b.rank || bySlotDesc(a, b),
    class:    (a, b) => a.rank - b.rank || bySlotDesc(a, b),
    type:     (a, b) => a.rank - b.rank || bySlotDesc(a, b),
};

/** 依文字欄位排序的模式 → 取值的欄位。 */
const TEXT_KEY = { teacher: 'originalTeacher', class: 'className', type: 'type' };

export function isValidRecordSort(mode) {
    return Object.prototype.hasOwnProperty.call(COMPARATORS, mode);
}

/**
 * 欄位值的排名：先去重、只排序不同的值，比較結果相等者同名次（才交給次要排序鍵），
 * 之後 N 筆紀錄的排序只比整數名次，不再逐次比對字串。
 */
function rankValues(views, valueOf, compare, assign) {
    const values = [...new Set(views.map(valueOf))].sort(compare);
    const rankOf = new Map();
    let rank = 0;
    values.forEach((t, i) => {
        if (i > 0 && compare(values[i - 1], t) !== 0) rank = i;
        rankOf.set(t, rank);
    });
    for (const v of views) assign(v, rankOf.get(valueOf(v)));
}

/** 回傳排序後的新陣列；未知 mode 退回預設。 */
export function sortRecordsForView(records, mode = DEFAULT_RECORD_SORT) {
    const key = isValidRecordSort(mode) ? mode : DEFAULT_RECORD_SORT;
    const list = [...(records || [])];
    if (list.length < 2) return list;
    const views = list.map(rec => ({ rec, dateStr: str(rec.date), dateRank: 0, periodIdx: periodIndex(rec.period), created: createdMs(rec), rank: 0 }));
    rankValues(views, v => v.dateStr, compareDateStr, (v, r) => { v.dateRank = r; });
    if (TEXT_KEY[key]) rankValues(views, v => str(v.rec[TEXT_KEY[key]]), ZH_COLLATOR.compare, (v, r) => { v.rank = r; });
    return views.sort(COMPARATORS[key]).map(v => v.rec);
}
