/**
 * 核准前的同意與身分一致性檢查（approvalPolicy.checkConsentCoverage）＋ approveRequest 串接
 * ＋ createRequest 多重調課同意名單一律含對方教師。純 node、假 Firebase SDK。
 * 執行：node test/test-consent-coverage.mjs
 */
import { register } from 'node:module';
register('./helpers/gstatic-stub-loader.mjs', import.meta.url);

globalThis.window = globalThis;
globalThis.location = { hostname: 'example.test', search: '' };
globalThis.addEventListener = () => {};
globalThis.document = { getElementById: () => null };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const F = (globalThis.__fake = { docs: new Map(), writes: [] });

const { checkConsentCoverage } = await import('../src/js/modules/v2/approvalPolicy.js');
const req = await import('../src/js/modules/v2/pendingRequestService.js');
const roleSvc = await import('../src/js/modules/v2/roleService.js');
const semesterState = await import('../src/js/modules/v2/semesterState.js');
const { SCHEMA_PATHS } = await import('../src/js/modules/v2/schemaConstants.js');

let failed = 0, passed = 0;
function check(name, cond, detail = '') {
    process.stdout.write(`${cond ? '✓' : '✗'} ${name}${cond ? '' : `  ${detail}`}\n`);
    if (cond) passed++; else failed++;
}

const ROSTER = [
    { teacherId: 't_a', name: '王大明' },
    { teacherId: 't_b', name: '林小華' },
    { teacherId: 't_c', name: '陳志強' },
    { teacherId: 't_d', name: '張美玲' },
];
const consent = (...ids) => Object.fromEntries(ids.map(id => [id, { consentedAt: '2026-12-01T00:00:00.000Z' }]));
const swap = (over = {}) => ({
    type: '調課', requestType: 'swap', status: 'pending_approval', initiatedBy: 't_a',
    originalTeacher: '王大明', originalTeacherId: 't_a', swapTeacher: '林小華', swapTeacherId: 't_b',
    pendingConsentTeacherIds: [], swapConsents: consent('t_b'), ...over,
});
const sub = (over = {}) => ({
    type: '代課', requestType: 'substitute', status: 'pending_approval', initiatedBy: 't_a',
    originalTeacher: '王大明', originalTeacherId: 't_a', substituteTeacher: '林小華', substituteTeacherId: 't_b',
    pendingConsentTeacherIds: [], swapConsents: consent('t_b'), ...over,
});
const ok = (r) => r.ok === true;
const no = (r, re) => r.ok === false && (!re || re.test(r.reason));

console.log('=== checkConsentCoverage ===');
check('調課：對方已同意、姓名一致 → 可核准', ok(checkConsentCoverage(swap(), ROSTER)));
check('調課：同意紀錄只有無關的人 → 不可', no(checkConsentCoverage(swap({ swapConsents: consent('t_c') }), ROSTER), /沒有同意紀錄/));
check('調課：沒有任何同意紀錄 → 不可', no(checkConsentCoverage(swap({ swapConsents: {} }), ROSTER), /沒有同意紀錄/));
check('調課：對方 id 與姓名不一致 → 不可', no(checkConsentCoverage(swap({ swapTeacherId: 't_c', swapConsents: consent('t_c') }), ROSTER), /姓名與名冊不一致/));
check('調課：有對方姓名但沒有 swapTeacherId，改以他人為對方 → 不可',
    no(checkConsentCoverage(swap({ swapTeacherId: null, substituteTeacherId: 't_c', substituteTeacher: '陳志強', swapConsents: consent('t_c') }), ROSTER), /沒有對應的教師帳號資料/));
check('調課：對方記在代課教師欄（無 swapTeacher）且已同意 → 可核准',
    ok(checkConsentCoverage(swap({ swapTeacher: '', swapTeacherId: null, substituteTeacher: '陳志強', substituteTeacherId: 't_c', swapConsents: consent('t_c') }), ROSTER)));
check('調課：完全沒有對方 id → 不可', no(checkConsentCoverage(swap({ swapTeacher: '', swapTeacherId: null }), ROSTER), /沒有對應的教師帳號資料/));
check('多重調課：對方與其他同意人都已同意 → 可核准', ok(checkConsentCoverage(swap({ requestType: 'multi_swap', swapConsents: consent('t_b', 't_c') }), ROSTER)));
check('多重調課：只有其他同意人、對方未同意 → 不可', no(checkConsentCoverage(swap({ requestType: 'multi_swap', swapConsents: consent('t_c', 't_d') }), ROSTER), /沒有同意紀錄/));
check('原任課教師 id 與姓名不一致 → 不可', no(checkConsentCoverage(swap({ originalTeacher: '陳志強' }), ROSTER), /原任課教師的姓名與名冊不一致/));
check('教師 id 不在名冊 → 不可', no(checkConsentCoverage(swap({ swapTeacherId: 't_x', swapConsents: consent('t_x') }), ROSTER), /不在目前的教師名冊/));
check('姓名含全形或半形空白 → 視為一致', ok(checkConsentCoverage(swap({ swapTeacher: '林　小華 ' }), ROSTER)));
check('代課：姓名一致 → 可核准', ok(checkConsentCoverage(sub(), ROSTER)));
check('代課：代課教師 id 與姓名不一致 → 不可', no(checkConsentCoverage(sub({ substituteTeacherId: 't_c' }), ROSTER), /代課教師的姓名與名冊不一致/));
check('代課：舊申請（v2.20 前）無同意紀錄 → 不檢查同意，可核准', ok(checkConsentCoverage(sub({ swapConsents: {} }), ROSTER)));
check('代課：代課教師不在名冊、沒有 id（校外代課）→ 可核准', ok(checkConsentCoverage(sub({ substituteTeacher: '外聘老師', substituteTeacherId: null }), ROSTER)));
check('舊資料缺 requestType 的調課：有 id 即可，不檢查同意紀錄', ok(checkConsentCoverage(swap({ requestType: undefined, swapConsents: {} }), ROSTER)));
check('舊資料缺 requestType 的調課：有對方姓名但沒有 id → 不可', no(checkConsentCoverage(swap({ requestType: undefined, swapTeacherId: null, swapConsents: {} }), ROSTER)));
check('自我調課且不牽涉他人 → 可核准（不需名冊）',
    ok(checkConsentCoverage({ isSelfSwap: true, initiatedBy: 'u_pa', originalTeacherId: 'u_pa', swapTeacherId: 'u_pa', substituteTeacherId: null, pendingConsentTeacherIds: [], requiredApproverId: null, originalTeacher: '平台管理員', swapTeacher: '平台管理員' }, [])));

check('標成自我調課但發起人不是原任課教師 → 不適用自我調課例外，且原任課教師須為發起人',
    no(checkConsentCoverage({ type: '調課', requestType: 'swap', isSelfSwap: true, initiatedBy: 't_a',
        originalTeacher: '王大明', originalTeacherId: 't_b', swapTeacher: '林小華', swapTeacherId: 't_b',
        pendingConsentTeacherIds: [], requiredApproverId: null, swapConsents: consent('t_b') }, ROSTER), /原任課教師不是發起人本人/));
check('教師替他人發起（原任課教師 t_c、發起人 t_a），對方已同意、姓名皆符 → 不可（原任課教師從未同意）',
    no(checkConsentCoverage(swap({ initiatedBy: 't_a', originalTeacher: '陳志強', originalTeacherId: 't_c' }), ROSTER), /原任課教師不是發起人本人/));
check('原任課教師與發起人相同、但原任課教師姓名與名冊不符 → 不可',
    no(checkConsentCoverage(swap({ originalTeacher: '王小明' }), ROSTER), /原任課教師的姓名與名冊不一致/));
check('原任課教師有姓名但沒有 id → 不可', no(checkConsentCoverage(sub({ originalTeacherId: null }), ROSTER), /原任課教師沒有對應的教師帳號資料/));
check('姓名不符時訊息提示可能是事後改名', /改名/.test(checkConsentCoverage(sub({ substituteTeacherId: 't_c' }), ROSTER).reason));

/* ===== approveRequest 串接 ===== */
console.log('=== approveRequest 串接 ===');
const realLog = console.log, realWarn = console.warn, realErr = console.error;
const quiet = () => { console.log = () => {}; console.warn = () => {}; console.error = () => {}; };
const loud = () => { console.log = realLog; console.warn = realWarn; console.error = realErr; };
semesterState.setCurrentSemesterId('115-1');
const asChief = () => roleSvc.setCurrentIdentity({ uid: 'u_chief', email: 'chief@x', teacherId: 't_chief', name: '組長', role: 'section_chief' });
const reset = () => {
    F.docs.clear(); F.writes.length = 0;
    for (const t of ROSTER) F.docs.set(SCHEMA_PATHS.teacherDoc(t.teacherId), { name: t.name, role: 'teacher' });
};
const putReq = (id, over) => F.docs.set(SCHEMA_PATHS.pendingDoc(id), swap({
    date: '2026-12-04', weekday: '週五', period: '第三節', className: '801', swapDate: '2026-12-11', swapWeekday: '週五', swapPeriod: '第二節',
    semesterId: '115-1', createdAt: '2026-11-14T00:00:00.000Z', ...over,
}));
const wroteRecord = () => F.writes.some(w => w.path.includes('/substituteRecords/'));

quiet();
reset(); asChief(); putReq('ok1');
let res = null, err = null;
try { res = await req.approveRequest('ok1'); } catch (e) { err = e; }
loud();
check('approveRequest：對方已同意 → 成立紀錄', !err && wroteRecord(), String(err));

quiet();
reset(); asChief(); putReq('bad1', { swapConsents: consent('t_c') });
err = null;
try { await req.approveRequest('bad1'); } catch (e) { err = e; }
loud();
check('approveRequest：對方未同意 → CONSENT_MISMATCH、不成立紀錄、申請仍待核准',
    err?.code === 'CONSENT_MISMATCH' && !wroteRecord() && F.docs.get(SCHEMA_PATHS.pendingDoc('bad1'))?.status === 'pending_approval', String(err));
check('approveRequest：中止訊息為中文並請駁回', /無法核准：.*請駁回/.test(err?.message || ''), err?.message);

quiet();
reset(); asChief(); putReq('ro1');
F.docs.delete(SCHEMA_PATHS.teacherDoc('t_b'));
err = null;
try { await req.approveRequest('ro1'); } catch (e) { err = e; }
loud();
check('approveRequest：名冊找不到對方 → 不成立紀錄', err?.code === 'CONSENT_MISMATCH' && !wroteRecord(), String(err));

/* ===== createRequest：多重調課同意名單含對方 ===== */
console.log('=== createRequest 多重調課 ===');
const asTeacherA = () => roleSvc.setCurrentIdentity({ uid: 'u_a', email: 'a@x', teacherId: 't_a', name: '王大明', role: 'teacher' });
const base = {
    type: '調課', requestType: 'multi_swap', date: '2026-12-04', weekday: '週五', period: '第三節', className: '801',
    originalTeacher: '王大明', originalTeacherId: 't_a', swapTeacher: '林小華', swapTeacherId: 't_b',
    swapDate: '2026-12-11', swapWeekday: '週五', swapPeriod: '第二節', initiatedBy: 't_a', initiatedByName: '王大明',
};
quiet();
reset(); asTeacherA();
let created = null; err = null;
try { created = await req.createRequest({ ...base, consentTeacherIds: ['t_c', 't_d'] }); } catch (e) { err = e; }
loud();
const doc1 = created && F.docs.get(SCHEMA_PATHS.pendingDoc(created.reqId));
check('createRequest：consentTeacherIds 未含對方 → 名單自動補上對方', !err && doc1 && doc1.pendingConsentTeacherIds.includes('t_b') && doc1.pendingConsentTeacherIds.length === 3, String(err) + JSON.stringify(doc1?.pendingConsentTeacherIds));

quiet();
reset(); asTeacherA();
created = null; err = null;
try { created = await req.createRequest({ ...base, consentTeacherIds: ['t_b', 't_c', 't_b'] }); } catch (e) { err = e; }
loud();
const doc2 = created && F.docs.get(SCHEMA_PATHS.pendingDoc(created.reqId));
check('createRequest：名單去重、不重複列對方', !err && JSON.stringify(doc2?.pendingConsentTeacherIds) === JSON.stringify(['t_b', 't_c']), JSON.stringify(doc2?.pendingConsentTeacherIds));

quiet();
reset(); asTeacherA();
err = null;
try { await req.createRequest({ ...base, swapTeacherId: null, consentTeacherIds: ['t_c'] }); } catch (e) { err = e; }
loud();
check('createRequest：沒有對方教師 id → 中文錯誤、不寫入', /缺少對方教師 ID/.test(err?.message || '') && !F.writes.some(w => w.path.includes('/pendingRequests/')), String(err));

for (const [label, over] of [['原任課教師是他人', { originalTeacher: '陳志強', originalTeacherId: 't_c' }], ['沒有原任課教師 id', { originalTeacherId: null }]]) {
    quiet();
    reset(); asTeacherA();
    err = null;
    try { await req.createRequest({ ...base, ...over }); } catch (e) { err = e; }
    loud();
    check(`createRequest：${label} → 中文錯誤、不寫入申請`, /只能為自己的課發起/.test(err?.message || '') && !F.writes.some(w => w.path.includes('/pendingRequests/')), String(err));
}

console.log(`\n結果：通過 ${passed}，失敗 ${failed}`);
if (failed > 0) process.exit(1);
