#!/usr/bin/env node
/**
 * firestore.rules v2.21（emulator，project demo-stsystem）
 *   A. 調課／多重調課建立時，同意名單須含對方教師（swapTeacherId；未帶時為 substituteTeacherId）
 *   B. 同意名單不可有重複 id
 *   C. config/main.currentSemester 只能維持原值，或改成標準格式且尚未封存的學期；既有值不可移除
 *   D. config/settlement、config/grade9 不可刪除
 *   F. pendingRequests 的原任課教師必須是發起人本人（教師不可替他人發起）
 * 每組 DENY 都配前端正常形狀 → ALLOW 對照。
 *
 * 用法：先 npm run emu，再 node test/emulator/rules-v221.mjs（會清空並重建 emulator 資料）
 */
import { createDoc, getDoc, setDoc, mergeDoc, deleteDoc, mustSetDoc, signIn } from './emu-client.mjs';
import { Suite, allowed, denied, eq } from '../scenarios/harness.mjs';
import { setup, P, as, iso, buildPending } from './kit.mjs';

const W = await setup();
const { semesterId, fixture, dir, chief, t1, t2, t3, t4 } = W;
const SCHOOL = fixture.schoolId;
const suite = new Suite('firestore.rules v2.21：調課同意名單、目前學期、設定文件刪除');

const pend = (mut, user = t1, type = 'swap') => {
    const b = buildPending(W, user, { type });
    return createDoc(P.pending, b.reqId, mut({ ...b.publicDoc }), as(user));
};

/* ===================== A. 同意名單須含對方教師 ===================== */
await suite.case('A 調課：同意名單是對方本人 → ALLOW；名單換成別人 → DENY', async () => {
    allowed(await pend(d => ({ ...d, swapTeacherId: t2.teacherId, pendingConsentTeacherIds: [t2.teacherId] })), '前端形狀（名單＝對方）');
    denied(await pend(d => ({ ...d, swapTeacherId: t2.teacherId, pendingConsentTeacherIds: [t3.teacherId] })), '名單只有無關教師');
});
await suite.case('A 調課：未帶 swapTeacherId 時以 substituteTeacherId 為對方', async () => {
    allowed(await pend(d => ({ ...d, swapTeacherId: null, substituteTeacherId: t3.teacherId, pendingConsentTeacherIds: [t3.teacherId] })), '對方記在 substituteTeacherId 且在名單');
    denied(await pend(d => ({ ...d, swapTeacherId: null, substituteTeacherId: t3.teacherId, pendingConsentTeacherIds: [t4.teacherId] })), '對方不在名單');
    denied(await pend(d => ({ ...d, swapTeacherId: null, substituteTeacherId: null, pendingConsentTeacherIds: [t3.teacherId] })), '沒有任何對方 id');
    denied(await pend(d => ({ ...d, swapTeacherId: '', substituteTeacherId: '', pendingConsentTeacherIds: [t3.teacherId] })), '對方 id 皆為空字串');
});
await suite.case('A 多重調課：名單含對方與其他教師 → ALLOW；名單不含對方 → DENY', async () => {
    allowed(await pend(d => ({ ...d, requestType: 'multi_swap', swapTeacherId: t2.teacherId, pendingConsentTeacherIds: [t2.teacherId, t3.teacherId] })), '含對方');
    denied(await pend(d => ({ ...d, requestType: 'multi_swap', swapTeacherId: t2.teacherId, pendingConsentTeacherIds: [t3.teacherId, t4.teacherId] })), '不含對方');
});
await suite.case('A 代課不受影響：名單恰為代課教師 → ALLOW', async () => {
    allowed(await pend(d => d, t1, 'sub'), '前端代課形狀');
});

/* ===================== B. 同意名單不可重複 ===================== */
await suite.case('B 同意名單有重複 id → DENY；不重複 → ALLOW', async () => {
    denied(await pend(d => ({ ...d, swapTeacherId: t2.teacherId, pendingConsentTeacherIds: [t2.teacherId, t2.teacherId] })), '調課 [對方, 對方]');
    denied(await pend(d => ({ ...d, requestType: 'multi_swap', swapTeacherId: t2.teacherId, pendingConsentTeacherIds: [t2.teacherId, t3.teacherId, t3.teacherId] })), '多重調課含重複');
    allowed(await pend(d => ({ ...d, requestType: 'multi_swap', swapTeacherId: t2.teacherId, pendingConsentTeacherIds: [t2.teacherId, t3.teacherId] })), '不重複');
});

/* ===================== F. 原任課教師必須是發起人本人 ===================== */
await suite.case('F 教師替他人發起（原任課教師是 t3）→ DENY；原任課教師是本人 → ALLOW', async () => {
    const other = (d) => ({ ...d, originalTeacher: t3.name, originalTeacherId: t3.teacherId,
        affectedTeacherIds: [...new Set([...(d.affectedTeacherIds || []), t3.teacherId])] });
    allowed(await pend(d => d), '調課前端形狀（原任課教師＝本人）');
    denied(await pend(other), '調課：原任課教師是他人');
    denied(await pend(other, t1, 'sub'), '代課：原任課教師是他人');
    denied(await pend(d => ({ ...d, originalTeacherId: null })), '缺原任課教師 id');
});

/* ===================== C. config/main.currentSemester ===================== */
const CFG = P.config;
const original = (await getDoc(CFG)).data;
const [yy, term] = semesterId.split('-');
const prevSid = term === '1' ? `${Number(yy) - 1}-2` : `${yy}-1`;
const nextSid = term === '1' ? `${yy}-2` : `${Number(yy) + 1}-1`;
await mustSetDoc(`schools/${SCHOOL}/archives/${prevSid}`, { semesterId: prevSid, archivedAt: iso(), archivedBy: { uid: dir.localId }, counts: { records: 0 }, jsonHash: 'x' });

await suite.case('C 主任改其他欄位、currentSemester 不變 → ALLOW', async () => {
    allowed(await mergeDoc(CFG, { updatedAt: iso() }, as(dir)), '只改 updatedAt');
});
await suite.case('C currentSemester 改成已封存學期 → DENY；改成未封存的下一學期 → ALLOW', async () => {
    denied(await mergeDoc(CFG, { currentSemester: prevSid, updatedAt: iso() }, as(dir)), `改成已封存 ${prevSid}`);
    allowed(await mergeDoc(CFG, { currentSemester: nextSid, updatedAt: iso() }, as(dir)), `改成下一學期 ${nextSid}`);
    allowed(await mergeDoc(CFG, { currentSemester: semesterId, updatedAt: iso() }, as(dir)), `改回 ${semesterId}（未封存）`);
});
await suite.case('C currentSemester 非標準格式或非字串 → DENY', async () => {
    for (const bad of ['115-3', '115', 'abc', '', '1150-1']) {
        denied(await mergeDoc(CFG, { currentSemester: bad, updatedAt: iso() }, as(dir)), `格式 ${JSON.stringify(bad)}`);
    }
    denied(await mergeDoc(CFG, { currentSemester: 1151, updatedAt: iso() }, as(dir)), '數字');
});
await suite.case('C 整份覆寫拿掉 currentSemester → DENY；整份覆寫保留原值 → ALLOW', async () => {
    const { currentSemester, ...rest } = (await getDoc(CFG)).data;
    denied(await setDoc(CFG, { ...rest, updatedAt: iso() }, as(dir)), '移除 currentSemester');
    allowed(await setDoc(CFG, { ...rest, currentSemester, updatedAt: iso() }, as(dir)), '保留原值');
});
await suite.case('C 組長不可改 config/main（既有規則）', async () => {
    denied(await mergeDoc(CFG, { currentSemester: nextSid, updatedAt: iso() }, as(chief)), '組長改學期');
});
await suite.case('C 測試後 currentSemester 回到原值', async () => {
    eq((await getDoc(CFG)).data.currentSemester, original.currentSemester, 'currentSemester');
});
await mustSetDoc(CFG, original);   // 不論上面結果如何，以管理權限還原，避免影響後續測試

/* ===================== D. settlement／grade9 不可刪除 ===================== */
const SET = `schools/${SCHOOL}/config/settlement`;
const G9  = `schools/${SCHOOL}/config/grade9`;
await mustSetDoc(SET, { calendarId: '', calendarApiKey: '', weeksByYear: {}, updatedAt: iso(), updatedBy: chief.email });
await mustSetDoc(G9, { semesterId, enabled: false, effectiveDate: '', updatedAt: iso(), updatedBy: chief.email });
await mustSetDoc(`schools/${SCHOOL}/config/misc`, { note: 'x' });
await suite.case('D 主任刪除 config/settlement、config/grade9 → DENY；其他一般設定文件 → ALLOW', async () => {
    denied(await deleteDoc(SET, as(dir)), '刪 settlement');
    denied(await deleteDoc(G9, as(dir)), '刪 grade9');
    allowed(await getDoc(SET), 'settlement 仍在');
    allowed(await getDoc(G9), 'grade9 仍在');
    allowed(await deleteDoc(`schools/${SCHOOL}/config/misc`, as(dir)), '刪一般設定文件');
});

/* ===================== E. config/main 重建與新學校建立 ===================== */
await suite.case('E 主任重建 config/main（刪除後）不帶 currentSemester → DENY；帶標準格式 → ALLOW', async () => {
    const saved = (await getDoc(CFG)).data;
    await deleteDoc(CFG);   // 管理權限刪除，模擬「刪除後重建」
    const { currentSemester, ...rest } = saved;
    denied(await createDoc(`schools/${SCHOOL}/config`, 'main', { ...rest, updatedAt: iso() }, as(dir)), '重建時缺 currentSemester');
    denied(await createDoc(`schools/${SCHOOL}/config`, 'main', { ...rest, currentSemester: 'abc', updatedAt: iso() }, as(dir)), '重建時格式錯誤');
    denied(await createDoc(`schools/${SCHOOL}/config`, 'main', { ...rest, currentSemester: null, updatedAt: iso() }, as(dir)), '重建時 currentSemester 為 null');
    allowed(await createDoc(`schools/${SCHOOL}/config`, 'main', { ...rest, currentSemester, updatedAt: iso() }, as(dir)), '重建時帶原學期');
    await mustSetDoc(CFG, saved);
});
await suite.case('E 平台管理員建立新學校 config/main：currentSemester 格式錯誤 → DENY；標準格式 → ALLOW', async () => {
    const pa = await signIn('platform.admin@demo.test');
    const sid = `zz_v221_${Date.now()}`;
    const body = (cs) => ({ schoolName: '測試學校', currentSemester: cs, initialAdminEmails: ['zz_v221_admin@example.com'], createdAt: iso(), updatedAt: iso() });
    denied(await createDoc(`schools/${sid}/config`, 'main', body('abc'), { idToken: pa.idToken }), '格式 abc');
    denied(await createDoc(`schools/${sid}/config`, 'main', body('115-3'), { idToken: pa.idToken }), '格式 115-3');
    denied(await createDoc(`schools/${sid}/config`, 'main', body(null), { idToken: pa.idToken }), 'currentSemester 為 null');
    allowed(await createDoc(`schools/${sid}/config`, 'main', body('115-1'), { idToken: pa.idToken }), '標準格式 115-1');
});

suite.print();
process.exit(suite.failed ? 1 : 0);
