/**
 * 全流程操作 13：教師管理頁「偵測到 V1 舊系統資料尚未遷移」卡片可關閉
 *
 *   1. 主任的 V1 個人雲端文件有紀錄 → 卡片出現，含「已處理，不再顯示」鈕。
 *   2. 按下後卡片消失；重新整理後仍不出現（以來源指紋記在本機）。
 *   3. V1 資料變動（筆數與最後修改不同）→ 指紋不符，卡片再次出現。
 * 開頭自行 seed；不寫入任何學校資料。
 */
import { loginStable, gotoTab, shot, waitForIdentityName } from './helpers.mjs';
import { ACCOUNTS } from './helpers.mjs';
import { Suite, ok, eq } from '../scenarios/harness.mjs';
import { seedAll } from '../emulator/seed.mjs';
import { mustSetDoc } from '../emulator/emu-client.mjs';

const rec = (i) => ({
    id: `legacy-e2e-${i}`, date: '2026-03-2' + i, period: '第一節', className: '7年1班',
    type: '代課', originalTeacher: '甲', substituteTeacher: '乙', leaveType: '公假', leaveTypeName: '公假',
});

/**
 * 重新整理後必須先等身份與頁籤就緒，才能切到教師管理頁；
 * 否則 emulator 偏慢時 gotoTab 會在頁籤尚不可見時拋錯（先前版本的失敗點即在此）。
 */
async function reloadAndSettle(page) {
    await page.reload();
    await waitForIdentityName(page, 90000);
    await page.waitForSelector('[data-tab="teachers"]', { state: 'visible', timeout: 30000 });
    // 登入遮罩 #v2-auth-gate（z-index 1100）在「確認身分中」階段仍會攔截所有點擊，
    // 頁籤與身份文字可能已先出現；必須等遮罩真的消失，後續 click 才不會被擋。
    await page.waitForFunction(() => {
        const gate = document.getElementById('v2-auth-gate');
        return !gate || getComputedStyle(gate).display === 'none';
    }, null, { timeout: 90000 });
}

/**
 * 切到教師管理頁，等到表格渲染完成（出現 .v2-section-header；渲染前只有「載入中…」），
 * 再等舊資料偵測有確定結果（#v2-legacy-slot 進入 ready）才判斷卡片。
 * 偵測是背景進行的：離線時會先標為「未知」並自動重試，只有 ready 之後「卡片不存在」才是有效的否定結果。
 * 任何一步逾時都直接拋錯判敗，不吞錯（停在 checking／unknown／error 即判敗）。
 */
async function cardVisible(page) {
    await gotoTab(page, 'teachers', 500);
    await page.waitForSelector('#v2-teachers-admin .v2-section-header', { state: 'visible', timeout: 90000 });
    // 空容器高度為 0，必須用 attached；不可加 .catch()，逾時即判敗
    await page.waitForSelector('#v2-legacy-slot[data-legacy-state="ready"]', { state: 'attached', timeout: 120000 });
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
            // 指紋格式：來源:筆數:最後修改（見 v2-app.js legacyCardFingerprint），鍵為 stsystem.v2.legacyCardDismissed.<uid>
            const key = `stsystem.v2.legacyCardDismissed.${uid}`;
            const stored = await page.evaluate((k) => localStorage.getItem(k), key);
            ok(stored, `localStorage 應有鍵 ${key}（實際：${JSON.stringify(stored)}）`);
            eq(stored, 'firestore:2:2026-04-01T00:00:00.000Z', '指紋應為「來源:筆數:最後修改」');
            await reloadAndSettle(page);
            ok(!(await cardVisible(page)), '重新整理後不應再出現');
        });

        await suite.case('V1 資料變動後，卡片再次出現', async () => {
            await mustSetDoc(v1Path, { substituteRecords: [rec(1), rec(2), rec(3)], lastModified: '2026-05-01T00:00:00.000Z', version: 1 });
            await reloadAndSettle(page);
            ok(await cardVisible(page), '資料變動後應再次顯示');
        });
    } finally {
        await page.close().catch(() => {});
    }
    return suite;
}
