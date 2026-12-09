/**
 * 全流程操作 13：教師管理頁「偵測到 V1 舊系統資料尚未遷移」卡片可關閉
 *
 *   1. 主任的 V1 個人雲端文件有紀錄 → 卡片出現，含「已處理，不再顯示」鈕。
 *   2. 按下後卡片消失；重新整理後仍不出現（以來源指紋記在本機）。
 *   3. V1 資料變動（筆數與最後修改不同）→ 指紋不符，卡片再次出現。
 * 開頭自行 seed；不寫入任何學校資料。
 */
import { loginStable, gotoTab, shot } from './helpers.mjs';
import { ACCOUNTS } from './helpers.mjs';
import { Suite, ok } from '../scenarios/harness.mjs';
import { seedAll } from '../emulator/seed.mjs';
import { mustSetDoc } from '../emulator/emu-client.mjs';

const rec = (i) => ({
    id: `legacy-e2e-${i}`, date: '2026-03-2' + i, period: '第一節', className: '7年1班',
    type: '代課', originalTeacher: '甲', substituteTeacher: '乙', leaveType: '公假', leaveTypeName: '公假',
});

async function cardVisible(page) {
    await gotoTab(page, 'teachers', 2500);
    await page.waitForSelector('#v2-teachers-admin-host, .v2-section-header', { timeout: 90000 }).catch(() => {});
    await page.waitForTimeout(1500);
    return (await page.$('#v2-legacy-card')) !== null;
}

export async function run(browser) {
    const suite = new Suite('操作 13：V1 遷移提示卡可關閉');
    const seed = await seedAll({ quiet: true });
    const uid = seed.alpha.director.localId;
    const v1Path = `users/${uid}/data/substituteSystem`;
    await mustSetDoc(v1Path, { substituteRecords: [rec(1), rec(2)], lastModified: '2026-04-01T00:00:00.000Z', version: 1 });

    const { page } = await loginStable(browser, ACCOUNTS.director);
    try {
        await suite.case('有 V1 舊資料時顯示提示卡與「已處理，不再顯示」鈕', async () => {
            ok(await cardVisible(page), '應顯示 #v2-legacy-card');
            ok((await page.$('#v2-legacy-dismiss-btn')) !== null, '應有關閉鈕');
            await shot(page, '13-card');
        });

        await suite.case('按下關閉後卡片消失，重新整理後仍不出現', async () => {
            await page.click('#v2-legacy-dismiss-btn');
            await page.waitForSelector('#v2-legacy-card', { state: 'detached', timeout: 5000 });
            await page.reload();
            ok(!(await cardVisible(page)), '重新整理後不應再出現');
        });

        await suite.case('V1 資料變動後，卡片再次出現', async () => {
            await mustSetDoc(v1Path, { substituteRecords: [rec(1), rec(2), rec(3)], lastModified: '2026-05-01T00:00:00.000Z', version: 1 });
            await page.reload();
            ok(await cardVisible(page), '資料變動後應再次顯示');
        });
    } finally {
        await page.close().catch(() => {});
    }
    return suite;
}
