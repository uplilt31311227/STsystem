/**
 * 頁內驗真：V2 包裝後的 dataManager.getSubstituteRecords() 回傳「複本」，且篩選參數有效。
 *
 *   呼叫端對回傳陣列做 push／pop／reverse／sort／splice／賦值／清空後，
 *   再次讀取的筆數與內容（含順序）必須與第一次相同；每次回傳的陣列互為不同物件；
 *   日期篩選落在範圍外時回傳空陣列。
 *
 * 呼叫的是真正的 window.app.dataManager（已被 V2 patchDataManager 包裝），不是自寫副本。
 * 自備 seed。連到正式環境的請求（netGuard 違規）一律 exit 2。
 * 用法：node test/e2e/inv-v2-cache-copy.mjs （需先有靜態伺服器與 emulator，埠被佔用時設 E2E_PORT）
 */
import { assertEnvironment, launchBrowser, loginStable, gotoTab, ACCOUNTS } from './helpers.mjs';
import { getGuardState } from './netGuard.mjs';
import { seedAll } from '../emulator/seed.mjs';

await assertEnvironment();
await seedAll({ quiet: true });

const failures = [];
const check = (name, cond, detail = '') => {
    console.log(`  ${cond ? '✓' : '✗'} ${name}${cond || !detail ? '' : `：${detail}`}`);
    if (!cond) failures.push(name);
};

const browser = await launchBrowser();
try {
    const { page } = await loginStable(browser, ACCOUNTS.director);
    try {
        await page.waitForFunction(() => { const t = document.querySelector('[data-tab="records"]'); return t && t.getAttribute('aria-disabled') !== 'true' && !t.closest('[inert]'); }, null, { timeout: 120000 });
        await gotoTab(page, 'records', 1500);
        await page.waitForSelector('.v2-record-more', { timeout: 120000 });
        await page.waitForFunction(() => {
            const dm = window.app?.dataManager;
            return dm && typeof dm.getSubstituteRecords === 'function' && dm.getSubstituteRecords().length > 0;
        }, null, { timeout: 120000 });

        const r = await page.evaluate(() => {
            const dm = window.app.dataManager;
            const snap = (a) => JSON.stringify(a);
            const first = dm.getSubstituteRecords();
            const n = first.length;
            const base = snap(first);
            const out = { n, distinct: true, steps: [], filterFuture: -1, filterPast: -1 };

            // 每個操作都作用在一份新取得的回傳陣列上，再重新讀取比對
            const ops = {
                push: (a) => { a.push({ id: 'x', date: '2026-01-01' }); a.push(null); },
                pop: (a) => { a.pop(); a.pop(); },
                reverse: (a) => { a.reverse(); },
                sort: (a) => { a.sort(() => -1); },
                splice: (a) => { a.splice(0, 2, { id: 'y' }); },
                assign: (a) => { a[0] = null; a[a.length - 1] = undefined; },
                clear: (a) => { a.length = 0; },
            };
            for (const [name, fn] of Object.entries(ops)) {
                const a = dm.getSubstituteRecords();
                fn(a);
                const b = dm.getSubstituteRecords();
                out.steps.push({ name, sameLen: b.length === n, sameContent: snap(b) === base, distinct: a !== b });
            }
            out.distinct = dm.getSubstituteRecords() !== dm.getSubstituteRecords();
            out.filterFuture = dm.getSubstituteRecords('2999-01-01').length;
            out.filterPast = dm.getSubstituteRecords('', '1900-01-01').length;
            out.afterAll = snap(dm.getSubstituteRecords()) === base;
            return out;
        });

        console.log(`▶ inv-v2-cache-copy（讀到 ${r.n} 筆）`);
        check('伺服器端有紀錄可供驗證（n > 0）', r.n > 0, String(r.n));
        for (const s of r.steps) check(`${s.name} 後再次讀取：筆數相同`, s.sameLen);
        for (const s of r.steps) check(`${s.name} 後再次讀取：內容與順序相同`, s.sameContent);
        for (const s of r.steps) check(`${s.name}：兩次回傳為不同陣列物件`, s.distinct);
        check('連續兩次讀取為不同陣列物件', r.distinct);
        check('全部操作之後內容仍與第一次相同', r.afterAll);
        check('起日在未來 → 空陣列', r.filterFuture === 0, String(r.filterFuture));
        check('迄日在遠古 → 空陣列', r.filterPast === 0, String(r.filterPast));
    } finally {
        await page.close().catch(() => {});
    }
} finally {
    await browser.close();
}

const g = getGuardState();
if (g.violations.length) {
    console.error('✗ netGuard 違規請求：\n  ' + g.violations.map((v) => `${v.reason} ${v.url}`).join('\n  '));
    process.exit(2);
}
console.log(failures.length ? `── 失敗 ${failures.length} 項` : '── 全部通過');
process.exit(failures.length ? 1 : 0);
