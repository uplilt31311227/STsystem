/**
 * 全流程操作 7：月結算「每月上課週數」設定（設定頁）＋日曆帶入
 *
 * director 在設定頁填日曆 ID／假 key → 按「從日曆帶入」（page.route 攔截 googleapis，回傳
 * test/fixtures/school-calendar-115-1.json，絕不連真實 API）→ 格子出現 1/4/4/5/4/3 →
 * 手改一格 → 儲存 → 以 admin 直讀 Firestore config/settlement 驗證 → 重新整理後值仍在 →
 * 月結算畫面的原定時數依新週數計算。再驗：組長（approver）可編輯並儲存、一般教師欄位停用。
 *
 * 組長寫入依賴 firestore.rules 對 config/settlement 開放 approver；規則未更新時該案會失敗。
 * 開頭重新 seed 並清掉 config/settlement，不依賴前面 suite 的狀態。
 */

import fs from 'node:fs';
import {
    ACCOUNTS, loginStable, gotoTab, shot, codeErrors, isSignedIn, loadedScheduleCount,
    ensureModalClosed, LOGIN_TIMEOUT_MS, SCHEDULE_TIMEOUT_MS,
} from './helpers.mjs';
import { Suite, eq, ok } from '../scenarios/harness.mjs';
import { seedAll } from '../emulator/seed.mjs';
import { getDoc, setDoc, deleteDoc } from '../emulator/emu-client.mjs';

const SCHOOL = 'demo-alpha';
const CFG_PATH = `schools/${SCHOOL}/config/settlement`;
const FIXTURE = fs.readFileSync(new URL('../fixtures/school-calendar-115-1.json', import.meta.url), 'utf8');
const FAKE_KEY = 'FAKE-KEY-FOR-E2E';
const CAL_ID = 'fake-school@group.calendar.google.com';

/** 攔截 Calendar API：回 fixture；記錄請求網址供斷言（確認只帶假 key）。 */
async function mockCalendar(page) {
    page.calendarRequests = [];
    await page.route('https://www.googleapis.com/calendar/**', async (route) => {
        page.calendarRequests.push(route.request().url());
        await route.fulfill({ status: 200, contentType: 'application/json', body: FIXTURE });
    });
}

const readGrid = (page) => page.evaluate(() => {
    const o = {};
    document.querySelectorAll('.sw-week-input').forEach(i => { o[i.dataset.month] = i.value; });
    return o;
});

async function waitCfg(predicate, timeout = 30000) {
    const end = Date.now() + timeout;
    let last = null;
    while (Date.now() < end) {
        const r = await getDoc(CFG_PATH);
        last = r;
        if (r.ok && predicate(r.data)) return r.data;
        await new Promise(r2 => setTimeout(r2, 500));
    }
    return last?.data ?? null;
}

async function reloadAndWait(page) {
    await page.reload({ waitUntil: 'domcontentloaded' });
    const deadline = Date.now() + LOGIN_TIMEOUT_MS + SCHEDULE_TIMEOUT_MS;
    while (Date.now() < deadline) {
        await page.waitForTimeout(500);
        if (await isSignedIn(page) && await loadedScheduleCount(page) > 0) {
            await ensureModalClosed(page);
            return true;
        }
    }
    return false;
}

async function generateAndRead(page, year, month) {
    await gotoTab(page, 'settlement', 1500);
    await page.selectOption('#settle-year', String(year));
    await page.selectOption('#settle-month', String(month));
    await page.evaluate(() => { document.getElementById('settlement-tbody').innerHTML = ''; });
    await page.click('#generate-settlement-btn');
    await page.waitForFunction(() => {
        const btn = document.getElementById('generate-settlement-btn');
        return btn && !btn.disabled && document.querySelector('#settlement-tbody tr[data-has-change]');
    }, null, { timeout: 90000 });
    return page.evaluate(() => {
        const num = (t) => (t.trim() === '-' ? 0 : Number(t.trim().replace('+', '')));
        const out = {};
        document.querySelectorAll('#settlement-tbody tr[data-has-change]').forEach(tr => {
            const c = [...tr.querySelectorAll('td')].map(td => td.innerText);
            out[c[0].trim()] = { original: num(c[1]), actual: num(c[4]), overtime: num(c[5]) };
        });
        const weekly = {};
        (window.app?.dataManager?.scheduleData || []).forEach(r => { weekly[r.teacher] = (weekly[r.teacher] || 0) + 1; });
        return { rows: out, weekly };
    });
}

export async function run(browser) {
    const suite = new Suite('操作 7：月結算上課週數設定與日曆帶入');
    await seedAll({ quiet: true });
    await deleteDoc(CFG_PATH);

    const { page } = await loginStable(browser, ACCOUNTS.director, { needSchedule: true });
    try {
        await mockCalendar(page);

        await suite.case('director：設定頁有「月結算上課週數」卡片，欄位可編輯', async () => {
            await gotoTab(page, 'settings', 2500);
            eq(await page.isVisible('#settlement-weeks-card'), true, '卡片可見');
            eq(await page.evaluate(() => [...document.querySelectorAll('.sw-week-input, #sw-calendar-id, #sw-api-key, #sw-import-btn, #sw-save-btn')].every(e => !e.disabled)), true, '全部可編輯');
            eq(await page.getAttribute('#sw-api-key', 'type'), 'password', 'key 欄為 password');
            eq(await page.inputValue('#sw-year'), '115', '預設當前學年度');
        });

        await suite.case('從日曆帶入：格子出現 8:1 9:4 10:4 11:5 12:4 1:3，2–7 月維持空白，訊息列出兩類月份', async () => {
            await page.fill('#sw-calendar-id', CAL_ID);
            await page.fill('#sw-api-key', FAKE_KEY);
            await page.click('#sw-import-btn');
            await page.waitForFunction(() => document.querySelector('.sw-week-input[data-month="8"]').value === '1', null, { timeout: 15000 });
            eq(await readGrid(page), { 8: '1', 9: '4', 10: '4', 11: '5', 12: '4', 1: '3', 2: '', 3: '', 4: '', 5: '', 6: '', 7: '' }, '12 格');
            const msg = await page.innerText('#sw-message');
            ok(/已帶入/.test(msg) && /找不到資料/.test(msg) && /2 月/.test(msg), `訊息內容：${msg}`);
            eq(page.calendarRequests.length, 1, '只發出 1 次（被攔截的）日曆請求');
            const u = page.calendarRequests[0];
            ok(u.includes(encodeURIComponent(CAL_ID)) && u.includes(`key=${FAKE_KEY}`) && u.includes('timeMin=2026-08-01'), `請求網址：${u}`);
            await shot(page, '07-weeks-imported');
        });

        await suite.case('手改 10 月為 5 → 儲存 → Firestore config/settlement 內容正確', async () => {
            await page.fill('.sw-week-input[data-month="10"]', '5');
            await page.click('#sw-save-btn');
            const data = await waitCfg(d => d.weeksByYear?.['115']?.['10'] === 5);
            eq(data?.weeksByYear?.['115'], { 8: 1, 9: 4, 10: 5, 11: 5, 12: 4, 1: 3 }, 'weeksByYear.115（2–7 月未存）');
            eq([data?.calendarId, data?.calendarApiKey], [CAL_ID, FAKE_KEY], '日曆 ID／key');
            ok(data?.updatedAt && data?.updatedBy, `updatedAt/updatedBy：${data?.updatedAt} ${data?.updatedBy}`);
            eq((await getDoc(`schools/${SCHOOL}/config/main`)).data?.weeksByYear, undefined, 'config/main 未被汙染');
        });

        await suite.case('不合法值（7）被擋下，不寫入', async () => {
            await page.fill('.sw-week-input[data-month="2"]', '7');
            await page.click('#sw-save-btn');
            await page.waitForTimeout(1500);
            const data = (await getDoc(CFG_PATH)).data;
            eq(data.weeksByYear['115']['2'], undefined, '2 月未寫入');
            await page.fill('.sw-week-input[data-month="2"]', '');
        });

        await suite.case('重新整理後：格子與日曆 ID 仍在', async () => {
            ok(await reloadAndWait(page), '重新整理後應回到已登入');
            await mockCalendar(page);
            await gotoTab(page, 'settings', 2500);
            await page.waitForFunction(() => document.querySelector('.sw-week-input[data-month="10"]').value === '5', null, { timeout: 30000 });
            eq(await readGrid(page), { 8: '1', 9: '4', 10: '5', 11: '5', 12: '4', 1: '3', 2: '', 3: '', 4: '', 5: '', 6: '', 7: '' }, '12 格');
            eq(await page.inputValue('#sw-calendar-id'), CAL_ID, '日曆 ID');
        });

        await suite.case('M1：讀取週數設定失敗 → 輸入格／帶入／儲存鈕停用、顯示重試，直接呼叫儲存也不會寫入；重試成功後恢復', async () => {
            await gotoTab(page, 'settings', 1500);
            const before = (await getDoc(CFG_PATH)).data;
            const r = await page.evaluate(async () => {
                const app = window.app;
                const store = app.settlementConfigStore;
                const origLoad = store.load, origSave = store.save;
                let saveCalls = 0;
                store.save = async (...a) => { saveCalls++; return origSave(...a); };
                store.load = () => Promise.reject(new Error('simulated offline'));
                await app.refreshSettlementWeeksCard({ force: true });
                const disabled = [...document.querySelectorAll('.sw-week-input, #sw-calendar-id, #sw-api-key, #sw-import-btn, #sw-save-btn')].map(e => e.disabled);
                const retryVisible = !document.getElementById('sw-retry-btn').classList.contains('hidden');
                const msg = document.getElementById('sw-message').textContent;
                await app.saveSettlementWeeks();
                const savedWhileFailed = saveCalls;
                store.load = origLoad;
                document.getElementById('sw-retry-btn').click();
                await new Promise(r2 => setTimeout(r2, 2500));
                const after = [...document.querySelectorAll('.sw-week-input, #sw-save-btn')].map(e => e.disabled);
                const retryHidden = document.getElementById('sw-retry-btn').classList.contains('hidden');
                const ten = document.querySelector('.sw-week-input[data-month="10"]').value;
                store.save = origSave;
                return { disabled, retryVisible, msg, savedWhileFailed, afterEnabled: after.every(d => !d), retryHidden, ten };
            });
            eq(r.disabled.every(Boolean), true, '讀取失敗時全部停用');
            eq(r.retryVisible, true, '顯示重試鈕');
            ok(/讀不到週數設定/.test(r.msg), `訊息：${r.msg}`);
            eq(r.savedWhileFailed, 0, '讀取失敗時呼叫儲存不會寫入');
            eq([r.afterEnabled, r.retryHidden, r.ten], [true, true, '5'], '重試成功後恢復並帶回已存值');
            eq((await getDoc(CFG_PATH)).data.weeksByYear, before.weeksByYear, 'Firestore 週數未被清掉');
            // 模擬的讀取失敗會留下預期內的 console.error，移除以免影響後面「不應有 console 錯誤」斷言
            page.errors = page.errors.filter(e => !/simulated offline/.test(e));
        });

        await suite.case('L6：有未儲存修改時，再點設定頁籤不重讀覆蓋', async () => {
            await page.fill('.sw-week-input[data-month="3"]', '3');
            await gotoTab(page, 'settings', 2500);
            eq(await page.inputValue('.sw-week-input[data-month="3"]'), '3', '草稿仍在');
            await page.evaluate(() => window.app.refreshSettlementWeeksCard({ force: true }));
            eq(await page.inputValue('.sw-week-input[data-month="3"]'), '', '強制重讀後回到已存值');
        });

        const BASE_WEEKS = { 8: 1, 9: 4, 10: 5, 11: 5, 12: 4, 1: 3 };
        const cardState = (p) => p.evaluate(() => ({
            inputs: [...document.querySelectorAll('.sw-week-input, #sw-calendar-id, #sw-api-key, #sw-import-btn, #sw-save-btn')].map(e => e.disabled),
            ten: document.querySelector('.sw-week-input[data-month="10"]').value,
        }));

        await suite.case('M1：讀取週數設定延遲／store 尚未換成 Firestore 期間，輸入格與儲存鈕皆停用，讀取後才顯示既有值', async () => {
            await gotoTab(page, 'settings', 1500);
            const before = (await getDoc(CFG_PATH)).data;
            const r = await page.evaluate(async () => {
                const app = window.app;
                const real = app.settlementConfigStore;
                const dis = () => [...document.querySelectorAll('.sw-week-input, #sw-calendar-id, #sw-api-key, #sw-import-btn, #sw-save-btn')].map(e => e.disabled);
                // 1) V2 但儲存層不是 Firestore store（尚未裝上）
                app.settlementConfigStore = { canEdit: () => true, readonlyReason: '', load: async () => null, save: async () => {} };
                await app.refreshSettlementWeeksCard({ force: true });
                const noStore = dis();
                const msg = document.getElementById('sw-message').textContent;
                let saveCalls = 0;
                app.settlementConfigStore.save = async () => { saveCalls++; };
                await app.saveSettlementWeeks().catch(() => {});
                // 2) Firestore store 但 load 延遲 5 秒
                const slow = { ...real, load: () => new Promise((res, rej) => setTimeout(() => real.load().then(res, rej), 5000)) };
                app.settlementConfigStore = slow;
                const p = app.refreshSettlementWeeksCard({ force: true });
                await new Promise(r2 => setTimeout(r2, 1500));
                const during = dis();
                const tenDuring = document.querySelector('.sw-week-input[data-month="10"]').value;
                await p;
                const after = dis();
                const tenAfter = document.querySelector('.sw-week-input[data-month="10"]').value;
                app.settlementConfigStore = real;
                return { noStore, msg, saveCalls, during, tenDuring, after, tenAfter };
            });
            eq(r.noStore.every(Boolean), true, 'store 尚未換成 Firestore 時全部停用');
            ok(/載入/.test(r.msg), `訊息：${r.msg}`);
            eq(r.saveCalls, 0, '停用期間直接呼叫儲存不會寫入非 Firestore store');
            eq(r.during.every(Boolean), true, '延遲期間輸入格與儲存鈕皆停用');
            eq(r.after.every(d => !d), true, '延遲結束後開放');
            eq(r.tenAfter, '5', '延遲結束後顯示 Firestore 既有值');
            eq((await getDoc(CFG_PATH)).data.weeksByYear, before.weeksByYear, 'Firestore 未被動到');
        });

        const readWeeks = async () => (await getDoc(CFG_PATH)).data.weeksByYear['115'];

        await suite.case('L1：另一位 approver 改了 10 月，本頁只改 9 月儲存 → 10 月保留伺服器值、9 月為新值（切換學年度不帶入舊值）', async () => {
            await page.evaluate(() => window.app.refreshSettlementWeeksCard({ force: true }));
            eq((await cardState(page)).ten, '5', '畫面載入時 10 月為 5');
            // 另一位 approver 以 admin 寫入伺服器 10 月 = 6（本頁畫面仍是 5）
            const cur = (await getDoc(CFG_PATH)).data;
            await setDoc(CFG_PATH, { ...cur, weeksByYear: { ...cur.weeksByYear, 115: { ...BASE_WEEKS, 10: 6 } } });
            // 切到別的學年度再切回（沒動任何格）→ 不應把畫面舊值寫進草稿
            await page.selectOption('#sw-year', '116');
            await page.selectOption('#sw-year', '115');
            await page.fill('.sw-week-input[data-month="9"]', '3');
            await page.click('#sw-save-btn');
            const data = await waitCfg(d => d.weeksByYear?.['115']?.['9'] === 3);
            eq(data?.weeksByYear?.['115'], { ...BASE_WEEKS, 9: 3, 10: 6 }, '10 月保留 6、9 月為 3');
            eq(data?.weeksByYear?.['116'], undefined, '沒動過的 116 學年度不寫入');
        });

        await suite.case('L1：清空某一格儲存 → 只刪該月，其他月份與學年度保留', async () => {
            await page.fill('.sw-week-input[data-month="1"]', '');
            await page.click('#sw-save-btn');
            const data = await waitCfg(d => d.weeksByYear?.['115'] && d.weeksByYear['115']['1'] === undefined);
            const { 1: _gone, ...rest } = { ...BASE_WEEKS, 9: 3, 10: 6 };
            eq(data?.weeksByYear?.['115'], rest, '只有 1 月被刪除');
            // 還原成基準資料，讓後面案例沿用
            const cur = (await getDoc(CFG_PATH)).data;
            await setDoc(CFG_PATH, { ...cur, weeksByYear: { 115: BASE_WEEKS } });
            await page.evaluate(() => window.app.refreshSettlementWeeksCard({ force: true }));
            eq((await cardState(page)).ten, '5', '還原後重讀');
        });

        await suite.case('月結算：10 月原定時數 = 每週節數 × 5（已存值）、9 月 × 4、8 月 × 1', async () => {
            for (const [month, weeks] of [[10, 5], [9, 4], [8, 1]]) {
                const { rows, weekly } = await generateAndRead(page, 115, month);
                const names = Object.keys(rows);
                ok(names.length > 0, `${month} 月應有列`);
                for (const n of names) eq(rows[n].original, (weekly[n] || 0) * weeks, `${month} 月 ${n} 原定時數`);
            }
            eq(codeErrors(page, 'e2e-07 管理端'), [], '不應有 console 錯誤');
        });
    } finally {
        await page.close();
    }

    // ---- 組長：approver 可編輯並儲存 ----
    const chief = await loginStable(browser, ACCOUNTS.sectionChief, { needSchedule: true });
    try {
        await suite.case('組長：欄位可編輯，改 8 月為 2 並儲存成功，其餘內容保留', async () => {
            await gotoTab(chief.page, 'settings', 2500);
            await chief.page.waitForFunction(() => document.querySelector('.sw-week-input[data-month="10"]').value === '5', null, { timeout: 30000 });
            eq(await chief.page.evaluate(() => [...document.querySelectorAll('.sw-week-input, #sw-save-btn')].every(e => !e.disabled)), true, '組長可編輯');
            await chief.page.fill('.sw-week-input[data-month="8"]', '2');
            await chief.page.click('#sw-save-btn');
            const data = await waitCfg(d => d.weeksByYear?.['115']?.['8'] === 2, 20000);
            eq(data?.weeksByYear?.['115'], { 8: 2, 9: 4, 10: 5, 11: 5, 12: 4, 1: 3 }, '組長儲存後的 weeksByYear（需 firestore.rules 對 approver 開放）');
        });
    } finally {
        await chief.page.close();
    }

    // ---- 一般教師：欄位停用 ----
    const teacher = await loginStable(browser, ACCOUNTS.teacherA);
    try {
        await suite.case('一般教師：欄位與按鈕全部停用，並顯示唯讀說明', async () => {
            // 卡片屬 approver 區塊，教師看不到；仍直接驗 DOM 狀態，確保即使被繞過 CSS 也無法操作
            await teacher.page.evaluate(() => document.querySelector('.tab-btn[data-tab="settings"]')?.click());
            await teacher.page.waitForTimeout(2500);
            const st = await teacher.page.evaluate(() => ({
                disabled: [...document.querySelectorAll('.sw-week-input, #sw-calendar-id, #sw-api-key, #sw-import-btn, #sw-save-btn')].map(e => e.disabled),
                note: document.getElementById('sw-readonly-note')?.textContent || '',
                visible: !!document.getElementById('settlement-weeks-card')?.offsetParent,
                apiKey: document.getElementById('sw-api-key')?.value || '',
            }));
            eq(st.disabled.length, 16, '12 格 + 日曆 ID + key + 2 按鈕');
            eq(st.disabled.every(Boolean), true, '全部停用');
            ok(/僅教務主任與教學組長/.test(st.note), `唯讀說明：${st.note}`);
            eq(st.apiKey, '', '教師端不應拿到日曆 API key');
            eq(codeErrors(teacher.page, 'e2e-07 教師端'), [], '教師端不應有 console 錯誤（含 permission-denied）');
        });
    } finally {
        await teacher.page.close();
    }
    return suite;
}
