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
const zh = (a, b) => str(a).localeCompare(str(b), 'zh-TW', { numeric: true });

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

/** 同一天內依節次先後（第一節→第八節）。日期為 YYYY-MM-DD 字串，可直接字串比較。 */
const bySlotAsc  = (a, b) => str(a.date).localeCompare(str(b.date)) || periodIndex(a.period) - periodIndex(b.period);
const bySlotDesc = (a, b) => str(b.date).localeCompare(str(a.date)) || periodIndex(a.period) - periodIndex(b.period);
const byCreatedDesc = (a, b) => createdMs(b) - createdMs(a);

const COMPARATORS = {
    created:  (a, b) => byCreatedDesc(a, b) || bySlotDesc(a, b),
    dateDesc: (a, b) => bySlotDesc(a, b) || byCreatedDesc(a, b),
    dateAsc:  (a, b) => bySlotAsc(a, b) || byCreatedDesc(a, b),
    teacher:  (a, b) => zh(a.originalTeacher, b.originalTeacher) || bySlotDesc(a, b),
    class:    (a, b) => zh(a.className, b.className) || bySlotDesc(a, b),
    type:     (a, b) => zh(a.type, b.type) || bySlotDesc(a, b),
};

export function isValidRecordSort(mode) {
    return Object.prototype.hasOwnProperty.call(COMPARATORS, mode);
}

/** 回傳排序後的新陣列；未知 mode 退回預設。 */
export function sortRecordsForView(records, mode = DEFAULT_RECORD_SORT) {
    const cmp = COMPARATORS[isValidRecordSort(mode) ? mode : DEFAULT_RECORD_SORT];
    return [...(records || [])].sort(cmp);
}
