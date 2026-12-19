/**
 * 全流程操作測試的共用工具
 *
 * 真的開瀏覽器、真的點畫面上的按鈕、真的送出表單，資料一路寫到本機 Emulator。
 * 前端連 emulator 靠網址參數 `?v2=1&emu=1`（見 firebaseConfig.js 的 shouldUseEmulator）。
 */

import { chromium } from 'playwright';
import { installNetGuard, E2E_CHROMIUM_ARGS } from './netGuard.mjs';

// 本機網頁伺服器埠：預設 8000；該埠被其他程式佔用時可用環境變數 E2E_PORT 指到另一個埠
// （例如 `python -m http.server 8765` 後 `E2E_PORT=8765 npm run test:e2e`）。
export const E2E_PORT  = process.env.E2E_PORT || '8000';
export const APP_BASE  = `http://localhost:${E2E_PORT}/`;
export const APP_URL   = `${APP_BASE}?v2=1&emu=1`;
export const PASSWORD  = 'test-password-1234';
export const SHOT_DIR  = 'test/e2e-screenshots';

/**
 * 單次登入的等待上限。
 * 本機 emulator 的 Firestore 查詢極慢（實測 bootstrap 8～75 秒、課表 41～61 秒），
 * 這個值必須遠大於正式環境的直覺值，否則會把「還在跑」誤判成「卡住」。
 */
export const LOGIN_TIMEOUT_MS    = 100000;
/** 等課表由即時訂閱送達的上限（實測最久約 61 秒）。 */
export const SCHEDULE_TIMEOUT_MS = 100000;

/** seed 產生的帳號：t01=主任、t02=教學組長、其餘為一般教師（t11/t14/t20 刻意無帳號）。 */
export const ACCOUNTS = {
    director:     't01@alpha.demo.test',
    sectionChief: 't02@alpha.demo.test',
    teacherA:     't03@alpha.demo.test',
    teacherB:     't04@alpha.demo.test',
    teacherC:     't05@alpha.demo.test',
    betaDirector: 't01@beta.demo.test',
    outsider:     'outsider@nowhere.test',
};

/** 沒有 email 的教師（名冊中存在，但無法登入） */
export const NO_ACCOUNT_TEACHERS = ['竇大俠', '宰大俠', '吉大俠'];

export async function launchBrowser() {
    return chromium.launch({ args: E2E_CHROMIUM_ARGS });
}

/**
 * Firebase SDK 的本機快取（跨 page 共用）。
 *
 * ⚠ 這是整組 e2e 穩定度的關鍵。index.html 不打包 Firebase，SDK 是在 firebaseConfig.js 裡
 * 用動態 import 從 https://www.gstatic.com/firebasejs/... 抓的。每開一個全新的 page 就是一次
 * 全新的瀏覽器環境（無快取），等於每次登入都要重新下載整套 SDK；一旦某次下載慢或被限流，
 * initializeFirebase() 就無法完成，畫面會回報「請先完成 Firebase 設定」，或是 SDK 只載入一半
 * 而讓後續 Firestore 查詢永遠不回應（先前一直誤以為是 app 的競態）。
 *
 * 每個 URL 只真正下載一次，之後由記憶體回應。這只影響測試環境的載入來源，
 * 內容與 gstatic 上的完全相同。
 */
const sdkCache = new Map();

async function installSdkCache(page) {
    await page.route('https://www.gstatic.com/firebasejs/**', async (route) => {
        const url = route.request().url();
        try {
            if (!sdkCache.has(url)) {
                const res = await fetch(url);
                if (!res.ok) return route.continue();
                sdkCache.set(url, {
                    body: Buffer.from(await res.arrayBuffer()),
                    contentType: res.headers.get('content-type') || 'application/javascript',
                });
            }
            const hit = sdkCache.get(url);
            await route.fulfill({ status: 200, body: hit.body, contentType: hit.contentType });
        } catch {
            await route.continue();
        }
    });
}

/**
 * 開一個新分頁，並收集 console 錯誤與未捕捉例外——「操作有沒有成功」和
 * 「過程中有沒有炸出錯誤」是兩件事，後者不看就會漏掉一整類問題。
 */
export async function newPage(browser) {
    const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
    page.errors = [];
    page.on('console', m => {
        if (m.type() === 'error') page.errors.push(m.text().slice(0, 200));
    });
    page.on('pageerror', e => page.errors.push('未捕捉例外：' + e.message.slice(0, 200)));
    // 網路防線：連到正式 Firebase／reCAPTCHA 的請求會被記錄為違規並讓當下案例失敗（實際阻擋是 installNetGuard 內針對封鎖清單網域的窄範圍 page.route，不使用 DNS 規則）。
    await installNetGuard(page);
    await installSdkCache(page);
    return page;
}

/** 忽略已知無害的 console 噪音（例如瀏覽器對 favicon 的 404）。 */
export function realErrors(page) {
    return page.errors.filter(e => !/favicon|net::ERR_FAILED.*favicon/i.test(e));
}

/**
 * 程式碼層級的 console 錯誤：以 realErrors 為基礎，只濾除 Firestore 離線訊息
 * （emulator 偶發），並印出濾除筆數，讓被濾掉的數量在輸出中可見。
 */
export function codeErrors(page, label) {
    const all = realErrors(page);
    const kept = all.filter(e => !/Failed to get document because the client is offline/.test(e));
    console.log(`[codeErrors] ${label} 濾除離線訊息 ${all.length - kept.length} 筆`);
    return kept;
}

/**
 * 完整走一次登入 UI。
 * @returns {'signed-in'|'needs-school'|'error'} 登入後落在哪個狀態
 */
export async function login(page, email, password = PASSWORD) {
    // ⚠ 不可用 waitUntil:'networkidle'——Firestore 的即時訂閱是長連線，網路永遠不會 idle，
    // goto 會固定等到 30 秒逾時。改等 DOM 就緒，再明確等待要操作的元素出現。
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v2-gate-email', { timeout: 20000 });
    await page.click('#v2-gate-email');
    await page.waitForSelector('#v2-modal-email', { timeout: 10000 });
    await page.fill('#v2-modal-email', email);
    await page.fill('#v2-modal-pwd', password);
    await page.click('#v2-modal-submit');

    // 四種可能結局：進入系統、被導向「加入/申請學校」、modal 顯示錯誤、真的卡住
    //
    // ⚠ 這個等待必須夠長。在本機 emulator 環境下，Firestore 查詢慢得離譜——實測整段
    // bootstrap 要 8～75 秒才跑完、課表要 41～61 秒才送達（正式環境不是這個量級）。
    // 先前用 22 秒等待，等於把「還在跑」大量誤判成「卡住」，才會得出「登入成功率只有兩成」
    // 這個錯誤結論。
    const deadline = Date.now() + LOGIN_TIMEOUT_MS;
    let authedAt = null;
    while (Date.now() < deadline) {
        await page.waitForTimeout(400);

        const msg = await page.$('#v2-modal-msg');
        if (msg && await msg.isVisible()) {
            const text = (await msg.innerText()).trim();
            if (text) return { state: 'error', message: text };
        }
        const bodyText = await page.innerText('body').catch(() => '');
        if (/尚未綁定任何學校|找學校|加入既有學校|申請開通新學校/.test(bodyText)) {
            return { state: 'needs-school', message: bodyText.slice(0, 200) };
        }
        if (await isSignedIn(page)) return { state: 'signed-in', message: '' };

        // Firebase 已經認證成功、但畫面還停在原始登入遮罩（data-render-key 仍是 default）
        // ＝ bootstrap 卡住了。不必等滿 22 秒，早點回報讓上層重試。
        const st = await page.evaluate(() => ({
            authed: !!(window.firebaseModules?.getAuth?.()?.currentUser),
            gateKey: document.getElementById('v2-auth-gate')?.getAttribute('data-render-key') ?? null,
        })).catch(() => ({ authed: false, gateKey: null }));
        if (st.authed && !authedAt) authedAt = Date.now();
        if (authedAt && Date.now() - authedAt > LOGIN_TIMEOUT_MS - 5000 && st.gateKey === 'default') {
            return { state: 'stuck', message: 'Firebase 認證成功，但畫面停在登入遮罩（bootstrap 未完成）' };
        }
    }
    return { state: 'timeout', message: `登入後 ${LOGIN_TIMEOUT_MS / 1000} 秒內沒有進入任何已知狀態` };
}

/**
 * 判定「真的進入系統了」。
 *
 * ⚠ 不能只看頁籤是否可見——登入遮罩 #v2-auth-gate 是覆蓋在上層的元素（z-index 1100），
 * 底下的頁籤在 Playwright 眼中仍然是 visible。只看頁籤會把「卡在遮罩」誤判成登入成功，
 * 後續每個操作都會因為點不到而失敗，卻看不出真正原因。
 */
export async function isSignedIn(page) {
    return page.evaluate(() => {
        const gate = document.getElementById('v2-auth-gate');
        const gateShown = gate ? getComputedStyle(gate).display !== 'none' : false;
        const tab = document.querySelector('[data-tab="substitute"]');
        const tabShown = tab ? tab.offsetParent !== null : false;
        // 登入視窗的 backdrop 關閉前仍會攔截所有點擊（關閉有淡出動畫），
        // 這時候就回報「已登入」的話，後續第一個操作會莫名其妙點不到。
        const modal = document.getElementById('v2-auth-modal-backdrop');
        const modalShown = modal ? getComputedStyle(modal).display !== 'none' : false;
        return !gateShown && tabShown && !modalShown;
    });
}

/**
 * 確保登入視窗的 backdrop 真的關掉。
 *
 * 實測登入成功後，#v2-auth-modal-backdrop 有時仍留在畫面上攔截所有點擊（30 秒都不消失），
 * 使用者看得到主畫面卻什麼都點不動。先按取消鈕；仍在就直接隱藏，避免整組測試被它擋死。
 * @returns {Promise<boolean>} true 表示需要測試主動介入才關掉（值得記錄的現象）
 */
export async function ensureModalClosed(page) {
    const shown = () => page.evaluate(() => {
        const m = document.getElementById('v2-auth-modal-backdrop');
        return !!(m && getComputedStyle(m).display !== 'none');
    });
    if (!await shown()) return false;

    await page.evaluate(() => document.getElementById('v2-modal-cancel')?.click());
    await page.waitForTimeout(500);
    if (!await shown()) return true;

    await page.evaluate(() => {
        const m = document.getElementById('v2-auth-modal-backdrop');
        if (m) m.style.display = 'none';
    });
    return true;
}

/** 課表是否已載入（部分操作需要課表才有意義）。 */
export function loadedScheduleCount(page) {
    return page.evaluate(() => window.app?.dataManager?.scheduleData?.length ?? 0);
}

/**
 * 預期會成功的登入：失敗就整頁重來。
 *
 * 為什麼需要重試：在本機 emulator 環境下，Firestore 的一次性查詢（getDocs）會偶發永不回應
 * ——不逾時、不拋錯，於是 bootstrap 停在某一步、unlockV2App() never 執行，畫面卡在登入遮罩。
 * 根因尚未定位（已排除資料、projectId、重複 bootstrap、連線耗盡等），實測成功率約兩成。
 * 這個重試是為了讓「操作測試」能問到它真正想問的問題，不是把問題掩蓋掉——登入穩定度本身
 * 由 e2e-00-login-stability 專門量測並回報。
 */
export async function loginStable(browser, email, { attempts = 3, needSchedule = false } = {}) {
    let last = null;
    let page = null;
    for (let i = 1; i <= attempts; i++) {
        // 每次重試都用全新的 page：上一輪若已通過 Firebase 認證，session 會留在該 page 的
        // 儲存空間裡，重新 goto 會直接是已登入狀態，連登入按鈕都找不到。
        if (page) await page.close();
        page = await newPage(browser);

        last = await login(page, email);
        if (last.state === 'signed-in') {
            const forced = await ensureModalClosed(page);
            if (!needSchedule) return { page, result: { ...last, attempts: i, modalForcedClosed: forced } };
            // 課表由即時訂閱送達，實測比登入完成晚很多（同一個「查詢極慢」的成因）
            const scheduleDeadline = Date.now() + SCHEDULE_TIMEOUT_MS;
            while (Date.now() < scheduleDeadline) {
                if (await loadedScheduleCount(page) > 0) {
                    return { page, result: { ...last, attempts: i, modalForcedClosed: forced } };
                }
                await page.waitForTimeout(1000);
            }
        } else if (last.state === 'error') {
            return { page, result: { ...last, attempts: i } };   // 帳密本身的問題，重試沒有意義
        }
    }
    if (page) await page.close();
    throw new Error(
        `登入 ${email} 重試 ${attempts} 次仍未就緒（最後狀態：${last?.state}）。` +
        `請確認 emulator 與種子資料正常；這通常是本機 Firestore 查詢無回應的已知不穩定問題。`
    );
}

/** 目前可見的頁籤 data-tab 清單。 */
export async function visibleTabs(page) {
    const out = [];
    for (const t of await page.$$('[data-tab]')) {
        if (await t.isVisible()) {
            const id = await t.getAttribute('data-tab');
            if (id && !out.includes(id)) out.push(id);
        }
    }
    return out;
}

/** 切到某個頁籤並等待內容渲染。 */
export async function gotoTab(page, tabId, settle = 1200) {
    const tab = await page.$(`[data-tab="${tabId}"]`);
    if (!tab) throw new Error(`找不到頁籤 ${tabId}`);
    if (!await tab.isVisible()) throw new Error(`頁籤 ${tabId} 不可見（可能是角色權限）`);
    await tab.click();
    await page.waitForTimeout(settle);
}

/**
 * 等到右上角身份區真的渲染出「單一姓名」為止，回傳該姓名。
 *
 * V2 身份解析完成時會把 `#user-name` 寫成「姓名 + 角色標籤（.v2-role-tag）」，在那之前該元素
 * 可能是空的、或殘留 V1 階段的內容。原本用 `gotoTab()` 後固定等 1200ms 再讀，整組跑到第三個
 * suite 時 emulator 已明顯變慢，固定等待不足以讓身份區渲染完成，讀到的內容不是登入者姓名
 * （偶發失敗詳見 docs/ISSUES_LOG.md）。改為輪詢等待，等到渲染完成才讀。
 */
export async function waitForIdentityName(page, timeout = 30000) {
    await page.waitForFunction(() => {
        const el = document.getElementById('user-name');
        if (!el || !el.querySelector('.v2-role-tag')) return false;
        const name = (el.childNodes[0]?.textContent || '').trim();
        return !!name && !/\s/.test(name) && !/請選擇/.test(name);
    }, null, { timeout });
    return page.evaluate(() => (document.getElementById('user-name').childNodes[0].textContent || '').trim());
}

/** 目前登入者顯示的姓名與角色。 */
export async function whoAmI(page) {
    const el = await page.$('.user-info, #v2-identity, #user-name');
    return el ? (await el.innerText()).replace(/\s+/g, ' ').trim() : '';
}

export async function shot(page, name) {
    await page.screenshot({ path: `${SHOT_DIR}/${name}.png`, fullPage: true });
}

/** 目前畫面的純文字，供內容斷言。 */
export function bodyText(page) {
    return page.innerText('body');
}

/** 等待畫面上出現某段文字（例如 toast 或錯誤訊息）。 */
export async function waitForText(page, pattern, timeout = 10000) {
    const re = pattern instanceof RegExp ? pattern : new RegExp(pattern);
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const t = await page.innerText('body').catch(() => '');
        if (re.test(t)) return true;
        await page.waitForTimeout(250);
    }
    return false;
}

/**
 * 在頁面內讀取 Firestore「伺服器端」資料（只採信伺服器結果，遇 metadata.fromCache 重試）。
 *
 * 背景：本機 emulator 的 Listen stream 偶發停滯 30～70 秒，SDK 斷線後 getDoc/getDocs 會靜默回傳
 * 本機快取（metadata.fromCache），內容可能是空的或過期，不能拿來下斷言。
 * 這裡重試到讀到伺服器結果為止（預設最多約 90 秒，涵蓋實測最久的 70 秒停滯）；仍是快取就丟錯，
 * 不退而求其次拿快取內容。這只改善等待方式，不改任何斷言內容。
 *
 * @param {import('playwright').Page} page
 * @param {string} path  文件或集合路徑；kind 決定如何解讀
 * @param {{kind?: 'doc'|'collection', timeoutMs?: number, intervalMs?: number}} [opts]
 * @returns {Promise<object|null|Array<object>>} doc → data()（不存在為 null）；collection → data() 陣列
 */
export async function readServer(page, path, { kind = 'doc', timeoutMs = 90000, intervalMs = 1500 } = {}) {
    return page.evaluate(async ({ path, kind, timeoutMs, intervalMs }) => {
        const fm = window.firebaseModules, db = fm.getFirestore();
        const deadline = Date.now() + timeoutMs;
        let snap = null, lastErr = null;
        while (Date.now() < deadline) {
            try {
                snap = kind === 'collection'
                    ? await fm.getDocs(fm.collection(db, path))
                    : await fm.getDoc(fm.doc(db, path));
                if (!snap.metadata.fromCache) break;
                snap = null;
            } catch (e) { lastErr = e; snap = null; }
            await new Promise(r => setTimeout(r, intervalMs));
        }
        if (!snap) throw new Error(`${path} 只讀到本機快取或讀取失敗，無法確認伺服器內容${lastErr ? '：' + lastErr.message : ''}`);
        return kind === 'collection' ? snap.docs.map(d => d.data()) : (snap.data() ?? null);
    }, { path, kind, timeoutMs, intervalMs });
}

/**
 * 點擊後等待下載事件；逾時就再點一次（最多 tries 次）。
 *
 * 背景：本機 emulator 的伺服器讀取（getDocsFromServer）偶發停滯數十秒甚至更久，匯出／還原按下後
 * 單次等待可能整段落空。預設單次等待 7 分鐘、不重點（重點可能讓進行中的匯出重新排隊，實測不划算）；需要時可傳 tries>1。
 * 只改善等待方式，不碰任何斷言；全部嘗試都沒等到下載就丟出最後一次的逾時錯誤。
 */
export async function clickAndWaitDownload(page, selector, { perTryMs = 420000, tries = 1 } = {}) {
    let lastErr = null;
    for (let i = 0; i < tries; i++) {
        try {
            const [download] = await Promise.all([
                page.waitForEvent('download', { timeout: perTryMs }),
                page.click(selector),
            ]);
            return download;
        } catch (e) {
            lastErr = e;
            if (!/Timeout/i.test(String(e && e.message))) throw e;
        }
    }
    throw lastErr;
}

/** 確認本機服務與 emulator 都在跑，否則給出可操作的指示。 */
export async function assertEnvironment() {
    const problems = [];
    try {
        const r = await fetch(`${APP_BASE}index.html`, { method: 'HEAD' });
        if (!r.ok) problems.push(`本機網頁伺服器回應 ${r.status}`);
    } catch {
        problems.push(`本機網頁伺服器沒有在 ${APP_BASE} 執行（請先跑 python start-server.py；埠被佔用時改用 E2E_PORT）`);
    }
    try {
        const r = await fetch('http://127.0.0.1:8080/');
        if (!r.ok) problems.push(`Firestore Emulator 回應 ${r.status}`);
    } catch {
        problems.push('Firestore Emulator 沒有在 127.0.0.1:8080 執行（請先跑 npm run emu）');
    }
    if (problems.length) throw new Error('環境未就緒：\n  - ' + problems.join('\n  - '));
}
