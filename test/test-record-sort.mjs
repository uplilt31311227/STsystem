/**
 * 調代課紀錄頁排序（recordSort.js）單元測試。執行：node test/test-record-sort.mjs
 */
import assert from 'node:assert/strict';
import { sortRecordsForView, RECORD_SORT_MODES, isValidRecordSort } from '../src/js/modules/v2/recordSort.js';

const recs = [
    { recordId: 'a', date: '2026-12-01', period: '第三節', className: '7年10班', originalTeacher: '王小明', type: '代課', createdAt: '2026-11-20T08:00:00Z' },
    { recordId: 'b', date: '2026-12-03', period: '第一節', className: '7年2班',  originalTeacher: '陳大文', type: '調課', createdAt: '2026-11-25T08:00:00Z' },
    { recordId: 'c', date: '2026-12-01', period: '第一節', className: '8年1班',  originalTeacher: '王小明', type: '代課', createdAt: { toMillis: () => Date.parse('2026-11-28T08:00:00Z') } },
    { recordId: 'd', date: '2026-11-15', period: '第八節', className: '9年3班',  originalTeacher: '林美', type: '公假代課', createdAt: undefined },
];
const ids = (mode) => sortRecordsForView(recs, mode).map(r => r.recordId).join('');

assert.equal(ids('created'),  'cbad', '最新建立：Timestamp 與字串混用、缺值排最後');
assert.equal(ids('dateDesc'), 'bcad', '日期新→舊，同日依節次先後');
assert.equal(ids('dateAsc'),  'dcab', '日期舊→新，同日依節次先後');
assert.equal(ids('class'),    'bacd', '班級用數字感知排序：7年2班 在 7年10班 之前');
assert.equal(ids('bogus'), ids('created'), '未知模式退回預設');

// 不動原陣列
const before = recs.map(r => r.recordId).join('');
sortRecordsForView(recs, 'dateAsc');
assert.equal(recs.map(r => r.recordId).join(''), before, '不得就地排序原陣列');

// 同一原教師內依日期新→舊
const wang = sortRecordsForView(recs, 'teacher').filter(r => r.originalTeacher === '王小明').map(r => r.recordId).join('');
assert.equal(wang, 'ca', '同教師內依日期新→舊、同日節次先後');

assert.ok(RECORD_SORT_MODES.every(m => isValidRecordSort(m.key)));
assert.deepEqual(sortRecordsForView(undefined), []);
console.log('test-record-sort: all passed');
