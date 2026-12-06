/**
 * 使用者操作 15：調代課紀錄頁排序按鈕
 *   點各排序按鈕後，表格列順序符合預期、按下狀態（aria-pressed）正確，重新整理後保留上次選擇。
 * 自備 seed。
 */
import { loginStable, gotoTab, shot, realErrors, ACCOUNTS } from './helpers.mjs';
import { Suite, ok } from '../scenarios/harness.mjs';
import { seedAll } from '../emulator/seed.mjs';
import { mustSetDoc } from '../emulator/emu-client.mjs';

const IDS = ['sort_a', 'sort_b', 'sort_c'];

async function rowOrder(page) {
    return page.$$eval('#v2-records-section tbody tr', trs => trs.map(t => t.dataset.id).filter(id => id && id.startsWith('sort_')));
}

async function clickSort(page, mode) {
    await page.click(`.v2-records-sort-btn[data-sort="${mode}"]`);
    await page.waitForSelector(`.v2-records-sort-btn[data-sort="${mode}"][aria-pressed="true"]`, { timeout: 10000 });
}

export async function run(browser) {
    const suite = new Suite('操作 15：紀錄排序按鈕');
    const seed = await seedAll({ quiet: true });
    const { fixture } = seed.alpha;
    const school = `schools/${fixture.preset.schoolId}`;
    const tpl = fixture.substituteRecords[0].public;
    const a = fixture.teachers.find(t => t.email === ACCOUNTS.teacherA);
    const b = fixture.teachers.find(t => t.email === ACCOUNTS.teacherB);
    const base = {
        semesterId: tpl.semesterId, status: 'approved', initiatedBy: a.teacherId, initiatedByName: a.name,
        subject: '國文', approvedByName: '測試組長', type: '代課', weekday: '週二',
        substituteTeacher: b.name, substituteTeacherId: b.teacherId, affectedTeacherIds: [a.teacherId, b.teacherId],
    };
    // 建立時間：c 最新、a 次之、b 最舊；日期：b 最晚、a 與 c 同日（c 第一節、a 第三節）
    const recs = {
        sort_a: { ...base, id: 'sort_a', date: '2026-11-10', period: '第三節', className: '7年10班', originalTeacher: a.name, originalTeacherId: a.teacherId, createdAt: '2027-02-01T00:00:02.000Z' },
        sort_b: { ...base, id: 'sort_b', date: '2026-11-20', period: '第一節', className: '7年2班',  originalTeacher: a.name, originalTeacherId: a.teacherId, createdAt: '2027-02-01T00:00:01.000Z' },
        sort_c: { ...base, id: 'sort_c', date: '2026-11-10', period: '第一節', className: '8年1班',  originalTeacher: a.name, originalTeacherId: a.teacherId, createdAt: '2027-02-01T00:00:03.000Z' },
    };
    for (const id of IDS) await mustSetDoc(`${school}/substituteRecords/${id}`, recs[id]);

    const { page } = await loginStable(browser, ACCOUNTS.director);
    try {
        await page.waitForFunction(() => { const t = document.querySelector('[data-tab="records"]'); return t && t.getAttribute('aria-disabled') !== 'true' && !t.closest('[inert]'); }, null, { timeout: 120000 });
        await gotoTab(page, 'records', 1500);
        await page.waitForSelector('.v2-record-more[data-id="sort_c"]', { timeout: 90000 });

        const expect = { created: 'cab', dateDesc: 'bca', dateAsc: 'cab', class: 'bac' };
        for (const [mode, want] of Object.entries(expect)) {
            await suite.case(`排序 ${mode} → ${want}`, async () => {
                await clickSort(page, mode);
                const got = (await rowOrder(page)).map(id => id.slice(-1)).join('');
                ok(got === want, `得到 ${got}`);
                const pressed = await page.$$eval('.v2-records-sort-btn[aria-pressed="true"]', els => els.map(e => e.dataset.sort));
                ok(pressed.length === 1 && pressed[0] === mode, `按下狀態 ${pressed}`);
            });
        }
        await shot(page, '15-records-sort');

        await suite.case('重新整理後保留排序選擇', async () => {
            await page.reload();
            await page.waitForFunction(() => { const t = document.querySelector('[data-tab="records"]'); return t && t.getAttribute('aria-disabled') !== 'true' && !t.closest('[inert]'); }, null, { timeout: 120000 });
            await gotoTab(page, 'records', 1500);
            await page.waitForSelector('.v2-records-sort-btn[data-sort="class"][aria-pressed="true"]', { timeout: 90000 });
        });

        await suite.case('手機寬度按鈕列換行、不溢出', async () => {
            await page.setViewportSize({ width: 390, height: 844 });
            ok(await page.evaluate(() => { const e = document.querySelector('.v2-records-sort'); return e && e.scrollWidth <= e.clientWidth + 1; }), '按鈕列溢出');
            await shot(page, '15-records-sort-mobile');
            await page.setViewportSize({ width: 1400, height: 950 });
        });

        await suite.case('全程沒有 console 錯誤', async () => {
            const errs = realErrors(page).filter(e => !/client is offline/.test(e));
            ok(errs.length === 0, errs.join('\n'));
        });
    } finally {
        await page.close().catch(() => {});
    }
    return suite;
}
