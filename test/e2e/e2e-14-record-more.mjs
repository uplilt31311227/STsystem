/**
 * 全流程操作 14：調代課紀錄「更多」彈窗
 *
 *   1. 主任：代課紀錄看得到請假假別與事由（私有明細）。
 *   2. 主任：多重調課列出同批各筆；冒用 batchId 的他人紀錄不混入；登出後彈窗內容清空。
 *   3. 多節代課列出同組，且含在途的申請。
 *   4. 一般教師：同批中與自己無關的只計數，不列內容。
 * 開頭自行 seed。
 */
import { loginStable, gotoTab, shot, realErrors, ACCOUNTS } from './helpers.mjs';
import { Suite, ok, includes } from '../scenarios/harness.mjs';
import { seedAll } from '../emulator/seed.mjs';
import { mustSetDoc } from '../emulator/emu-client.mjs';

const CONTENT = '#record-detail-content';

async function openMore(page, recordId) {
    // 登入後載入遮罩期間頁面為 inert，等它解除再操作（本機 emulator 很慢）
    await page.waitForFunction(() => !document.querySelector('[data-tab="records"]')?.closest('[inert]'), null, { timeout: 120000 });
    await gotoTab(page, 'records', 1500);
    const btn = `.v2-record-more[data-id="${recordId}"]`;
    await page.waitForSelector(btn, { timeout: 90000 });
    await page.click(btn);
    await page.waitForSelector('#record-detail-modal:not(.hidden)', { timeout: 5000 });
    // 等補讀完成（本機 emulator 可能很慢）
    await page.waitForFunction(s => !/讀取中|讀取同批資料中/.test(document.querySelector(s).innerText), CONTENT, { timeout: 90000 });
    return page.innerText(CONTENT);
}

async function closeByEsc(page) {
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('record-detail-modal').classList.contains('hidden'), null, { timeout: 5000 });
}

export async function run(browser) {
    const suite = new Suite('操作 14：調代課紀錄「更多」');
    const seed = await seedAll({ quiet: true });
    const { fixture } = seed.alpha;
    const school = `schools/${fixture.preset.schoolId}`;
    const tpl = fixture.substituteRecords[0].public;
    const T = email => fixture.teachers.find(t => t.email === email);
    const [a, b, c] = [T(ACCOUNTS.teacherA), T(ACCOUNTS.teacherB), T(ACCOUNTS.teacherC)];

    const base = {
        semesterId: tpl.semesterId, status: 'approved', initiatedBy: a.teacherId, initiatedByName: a.name,
        originalTeacher: a.name, originalTeacherId: a.teacherId, className: '7年1班', subject: '國文', approvedByName: '測試組長',
    };
    const at = s => `2027-01-01T00:00:0${s}.000Z`;   // 比種子新，落在即時視窗最上面
    const sub = (i) => ({
        ...base, id: `900_${i}`, type: '代課', date: '2026-11-10', weekday: '週二', period: ['第一節', '第二節'][i],
        substituteTeacher: b.name, substituteTeacherId: b.teacherId, docNumber: '測字第123號',
        isMultiCourse: true, multiCourseGroupId: '900', multiCourseIndex: i, multiCourseTotal: 2,
        affectedTeacherIds: [a.teacherId, b.teacherId], createdAt: at(1),
    });
    const leg = (i, who) => ({
        ...base, id: `800_${i}`, type: '調課', date: `2026-11-1${i + 6}`, weekday: '週一', period: '第三節',
        swapDate: '2026-11-19', swapWeekday: '週四', swapPeriod: '第四節', swapSubject: '數學',
        swapTeacher: who.name, swapTeacherId: who.teacherId, substituteTeacher: who.name, substituteTeacherId: who.teacherId,
        isMultiSwap: true, batchId: '800', batchSize: 2, affectedTeacherIds: [a.teacherId, who.teacherId], createdAt: at(2),
    });
    const put = async (id, data, detail) => {
        await mustSetDoc(`${school}/substituteRecords/${id}`, data);
        if (detail) await mustSetDoc(`${school}/substituteRecords/${id}/private/detail`, { ...detail, allowedTeacherIds: data.affectedTeacherIds });
    };
    await put('more_sub0', sub(0), { leaveType: '公假', leaveTypeName: '公假', reason: '帶隊參加科展' });
    await put('more_leg0', leg(0, b), { leaveType: '調課', leaveTypeName: '調課', reason: '課程互換說明' });
    await put('more_leg1', leg(1, c), { leaveType: '調課', leaveTypeName: '調課', reason: '課程互換說明' });
    // 冒用 batchId：發起者不同
    await put('more_fake', { ...leg(1, c), id: '800_5', initiatedBy: c.teacherId, className: '冒用班' }, null);
    await mustSetDoc(`${school}/pendingRequests/more_req1`, {
        ...sub(1), requestType: 'substitute', status: 'pending_swap_consent', pendingConsentTeacherIds: [b.teacherId], swapConsents: {},
    });

    const { page } = await loginStable(browser, ACCOUNTS.director);
    try {
        await suite.case('主任：代課顯示請假假別、字號與事由，多節代課列出同組（含待同意）', async () => {
            const text = await openMore(page, 'more_sub0');
            for (const t of ['公假', '測字第123號', '帶隊參加科展', '多節代課資訊', '待同意', '已成立 1 筆、待同意／待核准 1 筆']) includes(text, t);
            await shot(page, '14-sub');
            await closeByEsc(page);
            ok((await page.textContent(CONTENT)) === '', '關閉後內容應清空');
        });
        await suite.case('主任：多重調課列出同批，冒用 batchId 的紀錄不混入', async () => {
            const text = await openMore(page, 'more_leg0');
            for (const t of ['多重調課資訊', '共 2 筆：已成立 2 筆', b.name, c.name, '本筆', '課程互換說明']) includes(text, t);
            ok(!text.includes('冒用班'), '不得混入他人紀錄');
            await page.setViewportSize({ width: 390, height: 844 });
            await shot(page, '14-swap-mobile');
            ok(await page.evaluate(s => { const e = document.querySelector(s); return e.scrollWidth <= e.clientWidth + 1; }, CONTENT), '手機版不可橫向溢出');
            await page.setViewportSize({ width: 1400, height: 950 });
            await shot(page, '14-swap');
        });
        await suite.case('登出時彈窗關閉且內容清空', async () => {
            await page.evaluate(() => window.firebaseModules.signOut(window.firebaseModules.getAuth()));
            await page.waitForFunction(s => document.getElementById('record-detail-modal').classList.contains('hidden')
                && document.querySelector(s).innerHTML === '', CONTENT, { timeout: 20000 });
        });
        await suite.case('過程沒有 console 錯誤', async () => {
            const errs = realErrors(page).filter(e => !/client is offline/.test(e)); // emulator 偶發 offline，README 已記錄
            ok(errs.length === 0, errs.join('\n'));
        });
    } finally {
        await page.close().catch(() => {});
    }

    const { page: p2 } = await loginStable(browser, ACCOUNTS.teacherB);
    try {
        await suite.case('一般教師：同批中與自己無關者只計數；自己相關的假別事由看得到', async () => {
            const text = await openMore(p2, 'more_leg0');
            includes(text, '另有 1 筆與您無關');
            ok(!text.includes(c.name), '不得列出無關教師');
            await closeByEsc(p2);
            includes(await openMore(p2, 'more_sub0'), '帶隊參加科展');
            await shot(p2, '14-teacher');
        });
    } finally {
        await p2.close().catch(() => {});
    }
    return suite;
}
