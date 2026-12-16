/**
 * 舊資料偵測「離線時標示未知並於背景重試」的 DOM 層測試（真瀏覽器，不連任何 Firebase）
 * 執行：node test/test-legacy-retry-dom.mjs
 *
 * 做法（比照 test-read-caches.mjs）：從 src/js/v2-app.js 原始碼抽出真實函式（renderTeachersAdminTab、
 * startLegacyCheck、cancelLegacyCheck、renderLegacyStatusBanner、遷移卡相關函式、bindV2TabSwitches），
 * 放進真瀏覽器頁面執行；偵測走真正的 legacyMigrationService.detectLegacyData（只替換其讀取器），
 * 計時器換成可控假 timer，因此不會等待真實秒數。只用 port 0 的臨時 http 伺服器提供 src/。
 *
 * 涵蓋：表格先顯示且晚到補卡不洗輸入；前 2 次離線後成功；持續離線的 1+6 次上限與手動重試；
 * permission-denied 不重試；身分切換／重繪／切離頁籤／離頁／容器移除的取消防競態；
 * 關閉指紋互動；舊版服務（缺 status）相容。
 * 另涵蓋：連線恢復單次監聽（耗盡後／重試途中自癒、取消與防疊加、訂閱錯誤）、單次偵測逾時上限、
 * 舊版服務缺少恢復監聽函式時的相容。恢復監聽走真正的 subscribeLegacyRecovery，只替換 Firestore 函式庫。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.js': 'text/javascript; charset=utf-8', '.html': 'text/html; charset=utf-8', '.json': 'application/json' };
let passed = 0, failed = 0;
function check(name, cond, detail = '') {
    if (cond) passed++; else failed++;
    process.stdout.write(`${cond ? '✓' : '✗'} ${name}${cond ? '' : `  ${detail}`}\n`);
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* ---------- 從真實原始碼抽出函式 ---------- */
const v2src = fs.readFileSync(path.join(ROOT, 'src/js/v2-app.js'), 'utf8').replace(/\r\n/g, '\n');
function slice(startMark, endMark) {
    const a = v2src.indexOf(startMark);
    if (a < 0) throw new Error('找不到 ' + startMark);
    const b = endMark ? v2src.indexOf(endMark, a) : a;
    if (b < 0) throw new Error('找不到 ' + endMark);
    return v2src.slice(a, endMark ? b : a);
}
function fn(header) {
    const a = v2src.indexOf(header);
    if (a < 0) throw new Error('找不到 ' + header);
    return v2src.slice(a, v2src.indexOf('\n}\n', a) + 3);
}
const CODE = [
    slice('const LEGACY_SOURCE_LABELS = {', '/** 遷移前強制下載完整備份 JSON'),   // 遷移卡、指紋、偵測狀態機、重試
    fn('async function renderTeachersAdminTab() {'),
    fn('function bindV2TabSwitches() {'),
].join('\n');

/* ---------- 臨時伺服器（只供 src/ 與空白頁） ---------- */
const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/blank.html') {
        res.setHeader('content-type', MIME['.html']);
        res.end(`<!doctype html><meta charset="utf-8"><body>
<button class="tab-btn" data-tab="substitute">調代課申請</button>
<button class="tab-btn" data-tab="teachers">教師管理</button>
<button class="tab-btn" data-tab="records">紀錄</button>
<button class="tab-btn" data-tab="settlement" data-locked="1">月結算（尚未開放）</button>
<section id="substitute-tab" class="tab-content hidden"></section>
<section id="teachers-tab" class="tab-content active"><div id="v2-teachers-admin"></div></section>
<section id="records-tab" class="tab-content hidden"></section></body>`);
        return;
    }
    const file = path.join(ROOT, decodeURIComponent(url.pathname));
    if (!file.startsWith(path.join(ROOT, 'src')) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.statusCode = 404; res.end('nf'); return; }
    res.setHeader('content-type', MIME[path.extname(file)] || 'application/octet-stream');
    res.end(fs.readFileSync(file));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const browser = await chromium.launch();

async function newPage() {
    const page = await browser.newPage();
    page.on('pageerror', e => { failed++; process.stdout.write(`✗ 頁面例外：${e.message}\n`); });
    await page.goto(`http://127.0.0.1:${port}/blank.html`);
    await page.evaluate(async (code) => {
        const svc = await import('/src/js/modules/v2/legacyMigrationService.js');

        // 可控假計時器
        // 退避 timer（timers／scheduled）與單次偵測逾時 timer（attemptTimers）分開記錄；
        // 逾時 timer 以回呼內容含哨兵 TIMED_OUT 辨識（其毫秒數與退避序列的 15000 相同）。
        const timers = []; const attemptTimers = []; let tid = 0; const scheduled = [];
        const fakeSetTimeout = (f, ms) => {
            const t = { id: ++tid, ms, f, done: false };
            if (ms === 15000 && /TIMED_OUT/.test(String(f))) { attemptTimers.push(t); return t.id; }
            timers.push(t); scheduled.push(ms); return t.id;
        };
        const fakeClearTimeout = (id) => { const t = timers.find(x => x.id === id) || attemptTimers.find(x => x.id === id); if (t) t.done = true; };
        const pending = () => timers.filter(t => !t.done);
        const pendingAttempt = () => attemptTimers.filter(t => !t.done);
        const flush = async () => { for (let i = 0; i < 12; i++) await new Promise(r => queueMicrotask(r)); await new Promise(r => setTimeout(r, 0)); };

        // 偵測讀取器：以佇列控制每次雲端讀取的結果
        const ctl = { calls: 0, queue: [], last: { ok: null }, ls: null, detectImpl: null };
        const mkErr = (code) => Object.assign(new Error('simulated ' + code), { code });
        svc.__testHooks.roleSvc = { getCurrentIdentity: () => ({ uid: 'u1' }) };
        svc.__testHooks.readLocalStorageLegacy = () => ctl.ls;
        svc.__testHooks.readFirestoreLegacy = () => {
            ctl.calls++;
            const step = ctl.queue.length ? ctl.queue.shift() : ctl.last;
            if (ctl.queue.length === 0 && !step.once) ctl.last = step;
            if (step.defer) return new Promise((res, rej) => { step.resolve = res; step.reject = rej; ctl.deferred = step; });
            if (step.err) return Promise.reject(mkErr(step.err));
            return Promise.resolve(step.ok);
        };
        // 恢復監聽：Firestore 函式庫換成記憶體替身，訂閱邏輯走真正的 subscribeLegacyRecovery
        const fsx = {
            db: {}, onSnapshotCalls: 0, listeners: [],
            doc: (_db, p) => ({ p }),
            onSnapshot(_ref, _opts, next, err) {
                fsx.onSnapshotCalls++;
                const l = { next, err, active: true }; fsx.listeners.push(l);
                return () => { l.active = false; };
            },
            live: () => fsx.listeners.filter(l => l.active).length,
            push(data, fromCache) { for (const l of fsx.listeners) if (l.active) l.next({ metadata: { fromCache }, exists: () => data != null, data: () => data }); },
            fail(code) { for (const l of fsx.listeners) if (l.active) l.err(Object.assign(new Error('sim ' + code), { code })); },
        };
        svc.__testHooks.getFirestore = async () => fsx;
        const sub = { total: 0, active: 0 };
        const subscribeWrapped = (a, b) => {
            const stop = svc.subscribeLegacyRecovery(a, b);
            sub.total++; sub.active++;
            let on = true;
            return () => { if (on) { on = false; sub.active--; } stop(); };
        };
        const legacyMigration = { detectLegacyData: () => (ctl.detectImpl ? ctl.detectImpl() : svc.detectLegacyData()), subscribeLegacyRecovery: subscribeWrapped };
        window.__unhandled = 0;
        window.addEventListener('unhandledrejection', () => { window.__unhandled++; });

        const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        const roleCtl = { roster: true };
        const env = {
            legacyMigration, setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout, escapeHtml,
            toNum: (v) => Number(v) || 0, fmtDate: (s) => String(s),
            roleSvc: { canEditSchedule: () => true, canManageRoster: () => roleCtl.roster, getCurrentIdentity: () => ({ teacherId: 't0' }) },
            teacherMgr: { listAllTeachers: async () => [{ teacherId: 't1', name: '甲師', email: 'a@x.test', role: 'teacher', domains: [] }] },
            pickAllowed: (v) => v, ROLE_CLASS_WHITELIST: [], isPartTime: () => false, legacyTeacherIndex: () => -1,
            renderTeacherAuthAction: () => '', bindAutoSaveField: () => {}, refreshMissingEmailBadge: () => {},
            notify: () => {}, notifyError: () => {}, withBusyButton: async () => {}, emailFormatError: () => null,
            downloadLegacyBackupJson: () => {}, todayLocal: () => '2026-01-01',
            renderPendingTab: async () => {}, renderLogsTab: async () => {}, renderRecordsTab: async () => {},
            renderSemesterAdminTab: async () => {}, renderArchiveAdminTab: async () => {},
            renderBackupAdmin: () => {}, renderPlatformAdminReviewTab: async () => {},
        };
        const names = Object.keys(env);
        const body = `
            let _v2IdentityGen = 0;
            function isStaleRender(gen) { return gen !== _v2IdentityGen; }
            ${code}
            return { renderTeachersAdminTab, cancelLegacyCheck, bindV2TabSwitches,
                     bumpGen: () => { _v2IdentityGen++; }, clearCard: () => { _legacyCardInfo = null; },
                     seq: () => _legacyRenderSeq, resume: resumeLegacyCheck, cardInfo: () => _legacyCardInfo, delays: LEGACY_RETRY_DELAYS_MS,
                     detectTimeout: LEGACY_DETECT_TIMEOUT_MS, recoveryRef: () => _legacyRecoveryUnsub };`;
        const api = new Function(...names, body)(...names.map(n => env[n]));

        const reset = () => {
            ctl.calls = 0; ctl.queue = []; ctl.last = { ok: null }; ctl.ls = null; ctl.detectImpl = null; ctl.deferred = null;
            timers.length = 0; attemptTimers.length = 0; scheduled.length = 0; roleCtl.roster = true;
            legacyMigration.subscribeLegacyRecovery = subscribeWrapped;
            localStorage.clear();
            document.getElementById('v2-teachers-admin').innerHTML = '';
            const pane = document.getElementById('teachers-tab');
            pane.classList.add('active'); pane.classList.remove('hidden');
            api.cancelLegacyCheck(); api.clearCard();
            sub.total = 0; sub.active = 0; fsx.listeners.length = 0; fsx.onSnapshotCalls = 0; window.__unhandled = 0;
            states.length = 0;
        };
        // 記錄 #v2-legacy-slot 的 data-legacy-state 變化歷程
        const states = [];
        let mo = null;
        const watch = () => {
            if (mo) mo.disconnect();
            mo = new MutationObserver(() => {
                const s = document.getElementById('v2-legacy-slot')?.dataset.legacyState;
                if (s && states[states.length - 1] !== s) states.push(s);
            });
            mo.observe(document.getElementById('v2-teachers-admin'), { subtree: true, childList: true, attributes: true, attributeFilter: ['data-legacy-state'] });
        };
        const slot = () => document.getElementById('v2-legacy-slot');
        const snap = () => ({
            state: slot()?.dataset.legacyState ?? null, retrying: slot()?.dataset.legacyRetrying ?? null,
            card: !!document.getElementById('v2-legacy-card'),
            retryBtn: document.getElementById('v2-legacy-retry-btn')?.textContent ?? null,
            retryBtnDisabled: document.getElementById('v2-legacy-retry-btn')?.disabled ?? null,
            text: document.getElementById('v2-legacy-status')?.textContent ?? null,
            warn: document.getElementById('v2-legacy-status')?.classList.contains('v2-hint-warning') ?? null,
            timers: pending().length, calls: ctl.calls, states: [...states], delays: [...scheduled],
            cardInfo: !!api.cardInfo(),
            attemptTimers: pendingAttempt().length, activeSubs: sub.active, subTotal: sub.total, liveListeners: fsx.live(), unhandled: window.__unhandled,
        });
        const fireNext = async () => {
            const t = pending().sort((a, b) => a.id - b.id)[0];
            if (!t) return null;
            t.done = true; t.f(); await flush(); return t.ms;
        };
        // 模擬 app.js 的頁籤處理器：先於 v2 的處理器註冊；鎖住的頁籤只提示、不切頁
        const installApp = () => {
            document.querySelectorAll('.tab-btn').forEach(b => b.addEventListener('click', () => {
                if (b.dataset.locked) return;
                document.querySelectorAll('.tab-content').forEach(c => { c.classList.remove('active'); c.classList.add('hidden'); });
                const pane = document.getElementById(b.dataset.tab + '-tab');
                if (pane) { pane.classList.add('active'); pane.classList.remove('hidden'); }
            }));
        };
        const fireAttempt = async () => {
            const t = pendingAttempt().sort((a, b) => a.id - b.id)[0];
            if (!t) return null;
            t.done = true; t.f(); await flush(); return t.ms;
        };
        window.H = { installApp, api, ctl, svc, reset, watch, slot, snap, fireNext, fireAttempt, flush, pending, pendingAttempt, timers, mkErr, roleCtl, states, env, fsx, sub, legacyMigration };
    }, CODE);
    return page;
}

const FS2 = { substituteRecords: [{ date: '2026-03-21' }, { date: '2026-03-22' }], lastModified: '2026-04-01T00:00:00.000Z' };
const LS2 = { substituteRecords: [{ date: '2026-03-23' }, { date: '2026-03-24' }] };
const FP_KEY = 'stsystem.v2.legacyCardDismissed.u1';
const FP_FS2 = 'firestore:2:2026-04-01T00:00:00.000Z';

try {
    const page = await newPage();
    const run = (fnArg, arg) => page.evaluate(fnArg, arg);
    const S = () => run(() => window.H.snap());
    const setup = (opts = {}) => run(async (o) => {
        const H = window.H; H.reset(); H.watch();
        if (o.queue) H.ctl.queue = o.queue.map(q => (q.err ? { err: q.err } : q.defer ? { defer: true } : { ok: q.ok ?? null }));
        if (o.last) H.ctl.last = o.last.err ? { err: o.last.err } : { ok: o.last.ok ?? null };
        if (o.ls) H.ctl.ls = o.ls;
        if (o.seedFp) localStorage.setItem('stsystem.v2.legacyCardDismissed.u1', o.seedFp);
    }, opts);
    const render = () => run(async () => { await window.H.api.renderTeachersAdminTab(); await window.H.flush(); return window.H.snap(); });

    /* ---- 1. 表格先顯示，晚到補卡不洗輸入 ---- */
    {
        await setup({ queue: [{ defer: true }] });
        const r = await run(async () => {
            const H = window.H;
            await H.api.renderTeachersAdminTab();           // 偵測尚未回來，渲染必須已完成
            const input = document.querySelector('.v2-email-input');
            const out = { tableBefore: !!document.querySelector('.v2-section-header') && !!input, before: H.snap() };
            input.value = 'typed@x.test'; input.dataset.mark = 'm1';
            H.ctl.deferred.resolve({ substituteRecords: [{ date: '2026-03-21' }, { date: '2026-03-22' }], lastModified: '2026-04-01T00:00:00.000Z' });
            await H.flush();
            const input2 = document.querySelector('.v2-email-input');
            out.after = H.snap();
            out.inputKept = input2 === input && input2.value === 'typed@x.test' && input2.dataset.mark === 'm1';
            document.getElementById('v2-legacy-dismiss-btn').click();
            out.dismissBound = !document.getElementById('v2-legacy-card') && localStorage.getItem('stsystem.v2.legacyCardDismissed.u1');
            out.slotFirst = document.getElementById('v2-teachers-admin').firstElementChild?.id;
            return out;
        });
        check('[先顯示] 偵測未回來時表格與輸入欄已渲染，狀態為 checking', r.tableBefore && r.before.state === 'checking' && !r.before.card, JSON.stringify(r.before));
        check('[先顯示] 晚到補卡：狀態 ready 且卡片出現', r.after.state === 'ready' && r.after.card, JSON.stringify(r.after));
        check('[先顯示] 補卡後表格輸入欄為同一元素且輸入值不遺失', r.inputKept);
        check('[先顯示] 晚到補上的卡片按鈕已綁定（關閉鈕可寫入指紋）', r.dismissBound === FP_FS2, String(r.dismissBound));
        check('[先顯示] 容器位於區塊最前（卡片在表頭之前）', r.slotFirst === 'v2-legacy-slot', String(r.slotFirst));
    }

    /* ---- 2. 前 2 次離線、第 3 次成功 ---- */
    {
        await setup({ queue: [{ err: 'unavailable' }, { err: 'firestore/unavailable' }, { ok: FS2 }] });
        const a = await render();
        check('[重試] 首次離線：unknown、重試中、排程 2000ms、無遷移卡', a.state === 'unknown' && a.retrying === 'true' && same(a.delays, [2000]) && !a.card && a.timers === 1, JSON.stringify(a));
        check('[重試] 離線提示文字與「立即重試」鈕', a.text === '目前無法連線，正於背景確認是否有 V1 雲端舊資料…' && a.retryBtn === '立即重試' && a.warn === false, JSON.stringify(a));
        const d1 = await run(() => window.H.fireNext());
        const b = await S();
        check('[重試] 第 1 次重試後仍離線：改排 4000ms', d1 === 2000 && b.state === 'unknown' && same(b.delays, [2000, 4000]) && b.calls === 2, JSON.stringify(b));
        const d2 = await run(() => window.H.fireNext());
        const c = await S();
        check('[重試] 第 3 次成功：ready、出現遷移卡、0 殘留 timer、共 3 次呼叫', d2 === 4000 && c.state === 'ready' && c.retrying === 'false' && c.card && c.timers === 0 && c.calls === 3, JSON.stringify(c));
        check('[重試] 狀態歷程 checking → unknown → ready', same(c.states, ['checking', 'unknown', 'ready']), JSON.stringify(c.states));
    }

    /* ---- 3. 持續離線：1+6 次後停止；手動重試 ---- */
    {
        await setup({ last: { err: 'unavailable' } });
        await render();
        for (let i = 0; i < 6; i++) await run(() => window.H.fireNext());
        const a = await S();
        check('[上限] 持續離線恰跑 1+6=7 次、間隔序列正確、0 殘留 timer', a.calls === 7 && a.timers === 0 && same(a.delays, [2000, 4000, 8000, 15000, 30000, 30000]), JSON.stringify(a));
        check('[上限] 耗盡後 unknown＋retrying=false、警示樣式與「重新檢查」鈕', a.state === 'unknown' && a.retrying === 'false' && a.retryBtn === '重新檢查' && a.warn === true
            && a.text === '目前無法連線，暫時無法確認是否有 V1 雲端舊資料（不代表沒有）；恢復連線後會自動更新，也可按「重新檢查」。', JSON.stringify(a));
        check('[上限] 耗盡後不再有任何排程（再推進也不增加呼叫）', (await run(() => window.H.fireNext())) === null && (await S()).calls === 7);
        // 手動重試：仍離線 → 重新計算一輪
        const b = await run(async () => {
            const H = window.H;
            document.getElementById('v2-legacy-retry-btn').click();
            const mid = H.snap();                      // 點擊當下：立即發出請求，鈕停用
            await H.flush();
            return { mid, after: H.snap() };
        });
        check('[手動重試] 點擊後立即重測（第 8 次）並重新進入背景重試', b.after.calls === 8 && b.after.state === 'unknown' && b.after.retrying === 'true' && b.after.timers === 1, JSON.stringify(b));
        check('[手動重試] 單次請求期間按鈕停用、狀態為重試中', b.mid.retryBtnDisabled === true && b.mid.retrying === 'true', JSON.stringify(b.mid));
        // 恢復連線後進 ready
        await run(() => { window.H.ctl.last = { ok: window.H.env && null }; window.H.ctl.queue = [{ ok: null }]; });
        await run(() => window.H.fireNext());
        const c = await S();
        check('[手動重試] 恢復連線後進 ready（無舊資料則無卡片）', c.state === 'ready' && !c.card && c.timers === 0, JSON.stringify(c));
    }
    {   // 3b 耗盡後按「重新檢查」，這次連上且有資料
        await setup({ last: { err: 'unavailable' } });
        await render();
        for (let i = 0; i < 6; i++) await run(() => window.H.fireNext());
        await run(() => { window.H.ctl.queue = [{ ok: { substituteRecords: [{ date: '2026-03-21' }], lastModified: 'x' } }]; });
        await run(async () => { document.getElementById('v2-legacy-retry-btn').click(); await window.H.flush(); });
        const c = await S();
        check('[手動重試] 耗盡後按「重新檢查」且已恢復：直接進 ready 並出現遷移卡', c.state === 'ready' && c.card && c.timers === 0, JSON.stringify(c));
    }

    /* ---- 4. permission-denied：1 次即停 ---- */
    {
        await setup({ last: { err: 'permission-denied' } });
        const a = await render();
        check('[錯誤] permission-denied：1 次呼叫、0 timer、state=error、「重新檢查」鈕', a.calls === 1 && a.timers === 0 && a.state === 'error' && a.retrying === 'false' && a.retryBtn === '重新檢查' && a.warn === true
            && a.text === '暫時無法確認雲端 V1 舊資料，請稍後再試或重新整理頁面。', JSON.stringify(a));
        await setup({ last: { err: 'permission-denied' }, ls: LS2 });
        const b = await render();
        check('[錯誤] 有本機來源時提示本機筆數且不出現遷移卡', b.state === 'error' && !b.card && b.text === '本機偵測到 2 筆 V1 舊資料，但暫時無法確認雲端舊資料，請稍後再試或重新整理頁面。', JSON.stringify(b));
        await setup({ last: { err: 'unavailable' }, ls: LS2 });
        const c = await render();
        check('[未知] 有本機來源：提示本機筆數、重試中、不出現遷移卡', c.state === 'unknown' && c.retrying === 'true' && !c.card
            && c.text === '本機偵測到 2 筆 V1 舊資料；目前無法連線，正於背景確認雲端舊資料…', JSON.stringify(c));
    }

    /* ---- 5. 取消防競態 ---- */
    // 5.1 每條守門各自成立：只動單一條件，晚到結果不得寫入
    const lateCases = [
        ['身分世代改變（僅 _v2IdentityGen++）', () => window.H.api.bumpGen()],
        ['重繪／身分切換的取消（僅 cancelLegacyCheck）', () => window.H.api.cancelLegacyCheck()],
        ['離頁 pagehide 的取消入口', () => window.H.api.cancelLegacyCheck()],
        ['教師頁籤不再作用中（僅移除 active 類別）', () => { const p = document.getElementById('teachers-tab'); p.classList.remove('active'); p.classList.add('hidden'); }],
        ['容器已被移出畫面（僅移除節點）', () => { window.H.slot().remove(); }],
    ];
    for (const kind of ['ready', 'unavailable']) {
        for (const [label, act] of lateCases) {
            await setup({ queue: [{ defer: true }] });
            const r = await run(async ({ kind, actSrc }) => {
                const H = window.H;
                await H.api.renderTeachersAdminTab();
                const slotEl = H.slot(); const before = H.snap();
                new Function('H', `(${actSrc})()`)(H);
                const mid = H.snap();
                if (kind === 'ready') H.ctl.deferred.resolve({ substituteRecords: [{ date: '2026-03-21' }], lastModified: 'm' });
                else H.ctl.deferred.reject(H.mkErr('unavailable'));
                await H.flush();
                const after = { timers: H.pending().length, card: !!document.getElementById('v2-legacy-card'), info: !!H.api.cardInfo(),
                    slotHtml: slotEl.innerHTML, state: slotEl.dataset.legacyState, calls: H.ctl.calls };
                return { before, mid, after };
            }, { kind, actSrc: act.toString() });
            const ok = r.after.timers === 0 && !r.after.card && !r.after.info && r.after.slotHtml === '' && r.after.state === 'checking' && r.after.calls === 1;
            check(`[取消] ${label}／晚到${kind === 'ready' ? '有資料' : '離線'}：不寫畫面、不改卡片資料、0 timer`, ok, JSON.stringify(r));
        }
    }
    // 5.2 取消時已排程的背景重試被清除（0 殘留 timer，且之後不再發請求）
    for (const [label, act] of [['cancelLegacyCheck', () => window.H.api.cancelLegacyCheck()]]) {
        await setup({ last: { err: 'unavailable' } });
        await render();
        const r = await run(async (actSrc) => {
            const H = window.H; const had = H.pending().length;
            new Function('H', `(${actSrc})()`)(H);
            const left = H.pending().length;
            while (H.timers.some(t => !t.done)) await H.fireNext();
            return { had, left, calls: H.ctl.calls };
        }, act.toString());
        check(`[取消] ${label}：已排程的重試立即清除（排程中 1 → 0）且不再請求`, r.had === 1 && r.left === 0 && r.calls === 1, JSON.stringify(r));
    }
    // 5.3 重繪：舊一輪偵測被新一輪取代，舊結果晚到不寫入新容器
    {
        await setup({ queue: [{ defer: true }, { defer: true }] });
        const r = await run(async () => {
            const H = window.H;
            await H.api.renderTeachersAdminTab(); const first = H.ctl.deferred;
            await H.api.renderTeachersAdminTab(); const second = H.ctl.deferred;
            first.resolve({ substituteRecords: [{ date: 'old' }], lastModified: 'old' });
            await H.flush();
            const midCard = !!document.getElementById('v2-legacy-card');
            second.resolve(null);
            await H.flush();
            return { midCard, end: H.snap(), calls: H.ctl.calls };
        });
        check('[取消] 重繪：舊一輪的晚到結果不寫入，新一輪結果正常', !r.midCard && r.end.state === 'ready' && !r.end.card && r.calls === 2, JSON.stringify(r));
    }
    // 5.4 真實的頁籤切換處理器：離開教師頁籤即取消
    {
        await setup({ last: { err: 'unavailable' } });
        await render();
        const r = await run(async () => {
            const H = window.H; H.installApp(); H.api.bindV2TabSwitches();
            const had = H.pending().length;
            document.querySelector('.tab-btn[data-tab="records"]').click();
            await H.flush();
            return { had, left: H.pending().length };
        });
        check('[取消] 點選非教師管理頁籤：排程中的背景重試被取消', r.had === 1 && r.left === 0, JSON.stringify(r));
        // 點回教師管理頁籤（頁籤已為作用中）會重繪並重新偵測
        await setup({ queue: [{ err: 'unavailable' }, { ok: FS2 }] });
        await render();
        const r2 = await run(async () => {
            const H = window.H;
            document.querySelector('.tab-btn[data-tab="teachers"]').click();   // 先前綁定的處理器仍在，會重繪
            await H.flush(); await H.flush();
            return H.snap();
        });
        check('[取消] 點回教師管理頁籤：重繪後立即重新偵測', r2.calls === 2 && r2.state === 'ready' && r2.card, JSON.stringify(r2));
        // 鎖住的頁籤（app.js 不切頁、仍停在教師管理）：偵測必須繼續
        await setup({ queue: [{ defer: true }] });
        const r3 = await run(async () => {
            const H = window.H;
            await H.api.renderTeachersAdminTab();
            document.querySelector('.tab-btn[data-tab="settlement"]').click();
            await H.flush();
            const mid = H.snap();
            H.ctl.deferred.resolve({ substituteRecords: [{ date: '2026-03-21' }, { date: '2026-03-22' }], lastModified: '2026-04-01T00:00:00.000Z' });
            await H.flush();
            return { mid, end: H.snap() };
        });
        check('[取消] 初次偵測中點到鎖住的頁籤（不切頁）：偵測繼續，結果到達後補卡', r3.mid.state === 'checking' && r3.end.state === 'ready' && r3.end.card, JSON.stringify(r3));
        await setup({ queue: [{ err: 'unavailable' }, { ok: FS2 }] });
        await render();
        const r4 = await run(async () => {
            const H = window.H;
            document.querySelector('.tab-btn[data-tab="settlement"]').click();
            await H.flush();
            const mid = H.snap();
            await H.fireNext();
            return { mid, end: H.snap() };
        });
        check('[取消] 重試中點到鎖住的頁籤（不切頁）：排程保留，恢復後補卡', r4.mid.timers === 1 && r4.mid.state === 'unknown' && r4.end.state === 'ready' && r4.end.card, JSON.stringify(r4));
    }
    // 5.4b 重試中按「立即重試」：先取消既有排程，未完成的 timer 恰為 1
    {
        await setup({ last: { err: 'unavailable' } });
        await render();
        const r = await run(async () => {
            const H = window.H; const had = H.pending().length;
            document.getElementById('v2-legacy-retry-btn').click();
            await H.flush();
            return { had, left: H.pending().length, calls: H.ctl.calls };
        });
        check('[手動重試] 重試中按「立即重試」：舊排程被取消，未完成 timer 恰為 1，立即多 1 次請求', r.had === 1 && r.left === 1 && r.calls === 2, JSON.stringify(r));
    }
    // 5.4c 從瀏覽器上一頁快取還原（pageshow persisted）：非 ready 且在教師頁時重新啟動偵測
    {
        await setup({ last: { err: 'unavailable' } });
        await render();
        const r = await run(async () => {
            const H = window.H;
            H.api.cancelLegacyCheck();                       // 模擬 pagehide
            const mid = H.snap();
            H.api.resume();                                  // 模擬 pageshow（persisted）
            await H.flush();
            return { mid, end: H.snap() };
        });
        check('[還原] 重試中被 pagehide 取消後還原：重新偵測並重新排程', r.mid.timers === 0 && r.end.calls === 2 && r.end.timers === 1 && r.end.state === 'unknown', JSON.stringify(r));
        await setup({ queue: [{ defer: true }, { ok: FS2 }] });
        const r2 = await run(async () => {
            const H = window.H;
            await H.api.renderTeachersAdminTab();
            H.api.cancelLegacyCheck();
            H.api.resume(); await H.flush();
            return H.snap();
        });
        check('[還原] 初次偵測中被取消後還原：重新偵測並補卡', r2.calls === 2 && r2.state === 'ready' && r2.card, JSON.stringify(r2));
        const r3 = await run(async () => { const H = window.H; const c = H.ctl.calls; H.api.resume(); await H.flush(); return { c, now: H.ctl.calls }; });
        check('[還原] 已是 ready 時不重複偵測', r3.c === r3.now, JSON.stringify(r3));
        await setup({ last: { err: 'unavailable' } });
        await render();
        const r4 = await run(async () => {
            const H = window.H; const p = document.getElementById('teachers-tab'); p.classList.remove('active'); p.classList.add('hidden');
            H.api.cancelLegacyCheck(); const c = H.ctl.calls; H.api.resume(); await H.flush();
            return { c, now: H.ctl.calls, timers: H.pending().length };
        });
        check('[還原] 教師管理非作用中頁籤時不啟動偵測', r4.c === r4.now && r4.timers === 0, JSON.stringify(r4));
    }
    // 5.5 靜態：登出／身分切換／離頁都接上取消入口
    {
        const resetFn = fn('function resetV2ViewState() {');
        check('[取消] resetV2ViewState 取消偵測並清除 _legacyCardInfo', /cancelLegacyCheck\(\)/.test(resetFn) && /_legacyCardInfo = null/.test(resetFn));
        const outBranch = v2src.slice(v2src.indexOf('        if (!user) {\n            cancelLegacyCheck'), v2src.indexOf('lockV2App();\n            return;'));
        check('[取消] 登出分支取消偵測並清除 _legacyCardInfo', /cancelLegacyCheck\(\)/.test(outBranch) && /_legacyCardInfo = null/.test(outBranch));
        check('[還原] bootstrap 註冊 pageshow（僅 persisted）→ resumeLegacyCheck', /addEventListener\('pageshow', \(ev\) => \{ if \(ev\.persisted\) resumeLegacyCheck\(\); \}\)/.test(v2src));
        check('[取消] bootstrap 註冊 pagehide → cancelLegacyCheck', /window\.addEventListener\('pagehide', cancelLegacyCheck\)/.test(v2src));
        check('[取消] renderTeachersAdminTab 入口先取消、且不再同步等待 detectLegacyData',
            /async function renderTeachersAdminTab\(\) \{\n\s*cancelLegacyCheck\(\);/.test(v2src) && !/await legacyMigration\.detectLegacyData/.test(fn('async function renderTeachersAdminTab() {')));
    }

    /* ---- 6. 關閉指紋互動 ---- */
    {
        // unknown 期間（僅本機來源）：不寫入、不改動既有指紋，也沒有遷移卡
        await setup({ queue: [{ err: 'unavailable' }, { ok: FS2 }], ls: LS2, seedFp: FP_FS2 });
        const a = await render();
        const fpDuring = await run(() => localStorage.getItem('stsystem.v2.legacyCardDismissed.u1'));
        check('[指紋] unknown 期間（僅本機來源）：無遷移卡、既有指紋不變', a.state === 'unknown' && !a.card && fpDuring === FP_FS2, `${JSON.stringify(a)} ${fpDuring}`);
        // 恢復：ready 後雲端 2 筆 + 本機 2 筆（雙來源）→ 指紋與先前單來源不符 → 顯示卡片
        await run(() => window.H.fireNext());
        const b = await S();
        const fpAfter = await run(() => localStorage.getItem('stsystem.v2.legacyCardDismissed.u1'));
        check('[指紋] 恢復後指紋不符（來源組合變了）：顯示遷移卡且不覆寫指紋', b.state === 'ready' && b.card && fpAfter === FP_FS2, `${JSON.stringify(b)} ${fpAfter}`);
    }
    {
        // 指紋相符 → 恢復後維持隱藏
        await setup({ queue: [{ err: 'unavailable' }, { ok: FS2 }], seedFp: FP_FS2 });
        await render();
        await run(() => window.H.fireNext());
        const b = await S();
        check('[指紋] 恢復後指紋相符：不顯示卡片（容器為空、state=ready）', b.state === 'ready' && !b.card, JSON.stringify(b));
    }
    {
        // error 期間同樣不碰指紋
        await setup({ last: { err: 'permission-denied' }, ls: LS2 });
        await render();
        const fp = await run(() => localStorage.getItem('stsystem.v2.legacyCardDismissed.u1'));
        check('[指紋] error 期間不寫入任何關閉指紋', fp === null, String(fp));
    }

    /* ---- 7. 舊版服務相容（回傳缺 status、或直接 reject） ---- */
    {
        const oldInfo = { source: 'firestore', count: 2, lastModified: '2026-04-01T00:00:00.000Z', sources: [{ source: 'firestore', uid: 'u1', count: 2, lastModified: '2026-04-01T00:00:00.000Z' }] };
        await setup({});
        await run((o) => { window.H.ctl.detectImpl = async () => o; }, oldInfo);
        const a = await render();
        check('[相容] 舊版回傳缺 status：視為 ready，正常顯示遷移卡', a.state === 'ready' && a.card && a.timers === 0, JSON.stringify(a));
        await setup({});
        await run(() => { window.H.ctl.detectImpl = async () => ({ source: null, count: 0, lastModified: null, sources: [] }); });
        const b = await render();
        check('[相容] 舊版回傳缺 status 且無資料：ready 且無卡片', b.state === 'ready' && !b.card, JSON.stringify(b));
        await setup({});
        await run(() => { window.H.ctl.detectImpl = () => Promise.reject(window.H.mkErr('unavailable')); });
        const c = await render();
        check('[相容] 舊版直接 reject（離線）：視為 unknown 並背景重試', c.state === 'unknown' && c.retrying === 'true' && c.timers === 1 && !c.card, JSON.stringify(c));
        await setup({});
        await run(() => { window.H.ctl.detectImpl = () => Promise.reject(window.H.mkErr('permission-denied')); });
        const d = await render();
        check('[相容] 舊版直接 reject（其他錯誤）：視為 error、不重試', d.state === 'error' && d.timers === 0 && d.calls === 0, JSON.stringify(d));
    }

    /* ---- 8. 非主任（無名冊權限）不發偵測、無容器 ---- */
    {
        await setup({});
        await run(() => { window.H.roleCtl.roster = false; });
        const a = await render();
        check('[權限] 無名冊權限：沒有偵測容器、0 次偵測呼叫', a.state === null && a.calls === 0 && a.timers === 0, JSON.stringify(a));
    }
    {   // 作用中頁籤不是教師管理：渲染表格但不啟動偵測
        await setup({});
        await run(() => { const p = document.getElementById('teachers-tab'); p.classList.remove('active'); p.classList.add('hidden'); });
        const a = await render();
        check('[頁籤] 教師管理非作用中頁籤：表格照常渲染、不發偵測、容器維持 idle', a.state === 'idle' && a.calls === 0 && a.timers === 0, JSON.stringify(a));
    }
    /* ---- 9. 連線恢復單次監聽 ---- */
    const exhaust = async () => { await render(); for (let i = 0; i < 6; i++) await run(() => window.H.fireNext()); };
    // 9.1 耗盡後自癒：被動監聽仍存活；快取快照被忽略；伺服器快照轉 ready，且不多發 getDoc
    {
        await setup({ last: { err: 'unavailable' } });
        await exhaust();
        const a = await S();
        check('[恢復] 持續離線跑滿 7 次後：retrying=false、0 退避 timer、0 逾時 timer、恢復監聽恰 1 條存活',
            a.calls === 7 && a.retrying === 'false' && a.state === 'unknown' && a.timers === 0 && a.attemptTimers === 0 && a.activeSubs === 1 && a.liveListeners === 1 && a.subTotal === 1, JSON.stringify(a));
        const b = await run(async () => { window.H.fsx.push({ substituteRecords: [{ date: 'c' }] }, true); await window.H.flush(); return window.H.snap(); });
        check('[恢復] 快取快照（fromCache: true）被忽略：狀態不變、監聽仍在', b.state === 'unknown' && b.retrying === 'false' && !b.card && b.activeSubs === 1 && b.liveListeners === 1, JSON.stringify(b));
        const c = await run(async () => { window.H.fsx.push({ substituteRecords: [{ date: '2026-03-21' }, { date: '2026-03-22' }], lastModified: '2026-04-01T00:00:00.000Z' }, false); await window.H.flush(); return window.H.snap(); });
        check('[恢復] 伺服器快照（有資料）：進 ready、顯示遷移卡、監聽歸 0、總 getDoc 仍為 7', c.state === 'ready' && c.card && c.activeSubs === 0 && c.liveListeners === 0 && c.calls === 7 && c.timers === 0, JSON.stringify(c));
        const d = await run(async () => { window.H.fsx.push(null, false); await window.H.flush(); return window.H.snap(); });
        check('[恢復] 已 ready 後再推送：不改變畫面', d.state === 'ready' && d.card && d.calls === 7, JSON.stringify(d));
    }
    {   // 雲端文件不存在 → 容器清空
        await setup({ last: { err: 'unavailable' } });
        await exhaust();
        const c = await run(async () => { window.H.fsx.push(null, false); await window.H.flush(); return { s: window.H.snap(), html: window.H.slot().innerHTML }; });
        check('[恢復] 伺服器回報文件不存在：進 ready、容器清空、無卡片', c.s.state === 'ready' && !c.s.card && c.html === '' && c.s.activeSubs === 0 && c.s.calls === 7, JSON.stringify(c));
    }
    {   // 已關閉指紋相符 → 維持隱藏
        await setup({ last: { err: 'unavailable' }, seedFp: FP_FS2 });
        await exhaust();
        const c = await run(async () => { window.H.fsx.push({ substituteRecords: [{ date: '2026-03-21' }, { date: '2026-03-22' }], lastModified: '2026-04-01T00:00:00.000Z' }, false); await window.H.flush(); return window.H.snap(); });
        check('[恢復] 指紋相符：進 ready 但維持隱藏卡片', c.state === 'ready' && !c.card && c.activeSubs === 0, JSON.stringify(c));
    }
    {   // 雲端＋本機雙來源
        await setup({ last: { err: 'unavailable' }, ls: LS2 });
        await exhaust();
        const c = await run(async () => { window.H.fsx.push({ substituteRecords: [{ date: '2026-03-21' }, { date: '2026-03-22' }], lastModified: '2026-04-01T00:00:00.000Z' }, false); await window.H.flush(); return { s: window.H.snap(), n: document.querySelectorAll('.v2-legacy-sources li').length }; });
        check('[恢復] 雲端＋本機雙來源：卡片列出兩個來源', c.s.state === 'ready' && c.s.card && c.n === 2, JSON.stringify(c));
    }

    // 9.2 重試途中自癒
    {
        await setup({ queue: [{ err: 'unavailable' }], last: { err: 'unavailable' } });
        const a = await render();
        check('[恢復] 首次離線即啟動恢復監聽（整輪 1 條）', a.state === 'unknown' && a.retrying === 'true' && a.activeSubs === 1 && a.subTotal === 1 && a.timers === 1, JSON.stringify(a));
        const b = await run(async () => { window.H.fsx.push({ substituteRecords: [{ date: '2026-03-21' }, { date: '2026-03-22' }], lastModified: '2026-04-01T00:00:00.000Z' }, false); await window.H.flush(); return window.H.snap(); });
        check('[恢復] 重試途中恢復：立即 ready、退避 timer 歸 0、監聽歸 0、不再多發 getDoc', b.state === 'ready' && b.card && b.timers === 0 && b.activeSubs === 0 && b.calls === 1 && b.retrying === 'false', JSON.stringify(b));
        check('[恢復] 自癒後無任何排程可推進', (await run(() => window.H.fireNext())) === null);
    }
    {   // 進行中的請求遲到不可覆寫已自癒的結果
        await setup({ queue: [{ err: 'unavailable' }, { defer: true }] });
        await render();
        const r = await run(async () => {
            const H = window.H;
            await H.fireNext();                                // 重試請求發出但尚未回來
            const mid = H.snap();
            H.fsx.push(null, false); await H.flush();          // 恢復：雲端確定無資料
            const healed = H.snap();
            H.ctl.deferred.resolve({ substituteRecords: [{ date: 'late' }], lastModified: 'late' }); await H.flush();
            return { mid, healed, end: H.snap() };
        });
        check('[恢復] 重試請求在途中自癒：晚到的舊請求不再覆寫（無卡片、仍 ready、0 timer）', r.mid.calls === 2 && r.healed.state === 'ready' && r.end.state === 'ready' && !r.end.card && !r.end.cardInfo && r.end.timers === 0 && r.end.activeSubs === 0, JSON.stringify(r));
    }

    // 9.3 取消與防疊加
    for (const [label, act, immediate] of [
        ['身分世代改變（僅 _v2IdentityGen++）', () => window.H.api.bumpGen(), false],
        ['cancelLegacyCheck（重繪／切身分／離頁）', () => window.H.api.cancelLegacyCheck(), true],
        ['教師頁籤不再作用中', () => { const p = document.getElementById('teachers-tab'); p.classList.remove('active'); p.classList.add('hidden'); }, false],
        ['容器被移出畫面', () => { window.H.slot().remove(); }, false],
    ]) {
        await setup({ last: { err: 'unavailable' } });
        await render();
        const r = await run(async (actSrc) => {
            const H = window.H; const slotEl = H.slot();
            new Function('H', `(${actSrc})()`)(H);
            const mid = H.snap();
            H.fsx.push({ substituteRecords: [{ date: 'x' }], lastModified: 'x' }, false); await H.flush();
            return { mid, end: H.snap(), html: slotEl.innerHTML, state: slotEl.dataset.legacyState, info: !!H.api.cardInfo() };
        }, act.toString());
        const okImmediate = !immediate || (r.mid.activeSubs === 0 && r.mid.liveListeners === 0);
        check(`[恢復取消] ${label}：晚到的伺服器快照不寫畫面／不改卡片資料，監聽 0`, okImmediate && r.end.activeSubs === 0 && r.end.liveListeners === 0 && !r.end.card && !r.info && r.state === 'unknown' && !/legacy-card/.test(r.html), JSON.stringify(r));
    }
    {   // 鎖住的頁籤：不退訂
        await setup({ last: { err: 'unavailable' } });
        await render();
        const r = await run(async () => { const H = window.H; H.installApp(); H.api.bindV2TabSwitches(); document.querySelector('.tab-btn[data-tab="settlement"]').click(); await H.flush(); return H.snap(); });
        check('[恢復取消] 點到不會切頁的鎖住頁籤：恢復監聽不退訂', r.activeSubs === 1 && r.liveListeners === 1 && r.timers === 1, JSON.stringify(r));
        const r2 = await run(async () => { const H = window.H; document.querySelector('.tab-btn[data-tab="records"]').click(); await H.flush(); return H.snap(); });
        check('[恢復取消] 真正切離教師管理頁籤：監聽退訂、0 timer', r2.activeSubs === 0 && r2.liveListeners === 0 && r2.timers === 0, JSON.stringify(r2));
    }
    {   // 重試中按「立即重試」：先退訂舊的，不疊出第 2 條
        await setup({ last: { err: 'unavailable' } });
        await render();
        const r = await run(async () => { const H = window.H; document.getElementById('v2-legacy-retry-btn').click(); await H.flush(); return H.snap(); });
        check('[恢復取消] 重試中按「立即重試」：存活監聽 ≤ 1（舊的已退訂、新的取代）', r.activeSubs === 1 && r.liveListeners === 1 && r.subTotal === 2, JSON.stringify(r));
        await setup({ last: { err: 'unavailable' } });
        await exhaust();
        const r2 = await run(async () => { const H = window.H; document.getElementById('v2-legacy-retry-btn').click(); await H.flush(); return H.snap(); });
        check('[恢復取消] 耗盡後按「重新檢查」：存活監聽 ≤ 1', r2.activeSubs === 1 && r2.liveListeners === 1 && r2.subTotal === 2 && r2.retrying === 'true', JSON.stringify(r2));
        // 手動重試成功（恢復連線）→ 監聽退訂
        await run(() => { window.H.ctl.queue = [{ ok: null }]; });
        await run(() => window.H.fireNext());
        const r3 = await S();
        check('[恢復取消] 手動／退避重試成功進 ready：恢復監聽立即退訂', r3.state === 'ready' && r3.activeSubs === 0 && r3.liveListeners === 0 && r3.timers === 0, JSON.stringify(r3));
    }
    {   // permission-denied 以外的 error 狀態：偵測直接 error → 不啟動恢復監聽
        await setup({ last: { err: 'permission-denied' } });
        const a = await render();
        check('[恢復] 偵測直接回報 error（非離線）：不啟動恢復監聽', a.state === 'error' && a.subTotal === 0 && a.activeSubs === 0, JSON.stringify(a));
    }
    {   // bfcache pageshow（persisted）：取消後還原，重新啟動且恰 1 條
        await setup({ last: { err: 'unavailable' } });
        await render();
        const r = await run(async () => {
            const H = window.H;
            H.api.cancelLegacyCheck();
            const mid = H.snap();
            H.api.resume(); await H.flush();
            return { mid, end: H.snap() };
        });
        check('[恢復取消] pagehide 取消後 pageshow 還原：先 0 條，重新偵測後恰 1 條', r.mid.activeSubs === 0 && r.end.activeSubs === 1 && r.end.liveListeners === 1 && r.end.timers === 1, JSON.stringify(r));
    }

    // 9.4 訂閱錯誤
    {
        await setup({ last: { err: 'unavailable' } });
        await exhaust();
        const r = await run(async () => { const H = window.H; H.fsx.fail('permission-denied'); await H.flush(); return H.snap(); });
        check('[恢復錯誤] 耗盡後訂閱回 permission-denied：退訂、進 error、0 timer、「重新檢查」鈕', r.state === 'error' && r.retrying === 'false' && r.activeSubs === 0 && r.timers === 0 && r.retryBtn === '重新檢查', JSON.stringify(r));
        await setup({ last: { err: 'unavailable' } });
        await render();
        const r2 = await run(async () => { const H = window.H; H.fsx.fail('permission-denied'); await H.flush(); return H.snap(); });
        check('[恢復錯誤] 重試途中訂閱回 permission-denied：清退避 timer、進 error', r2.state === 'error' && r2.timers === 0 && r2.activeSubs === 0 && r2.calls === 1, JSON.stringify(r2));
        await setup({ last: { err: 'unavailable' } });
        await render();
        const r3 = await run(async () => { const H = window.H; H.fsx.fail('unavailable'); await H.flush(); return H.snap(); });
        check('[恢復錯誤] 訂閱回暫時性 unavailable：只停掉訂閱，不降成 error，重試照舊', r3.state === 'unknown' && r3.retrying === 'true' && r3.activeSubs === 0 && r3.timers === 1, JSON.stringify(r3));
    }

    /* ---- 10. 單次偵測請求逾時上限 ---- */
    {
        await setup({});
        await run(() => { window.H.ctl.detectImpl = () => new Promise(() => {}); });   // 永不回應
        const a = await render();
        check('[逾時] 偵測永不回應：逾時 timer 恰 1 條（與退避 timer 分開）、狀態 checking', a.state === 'checking' && a.attemptTimers === 1 && a.timers === 0, JSON.stringify(a));
        const ms = await run(async () => { const H = window.H; const t = H.pendingAttempt()[0].ms; await H.fireAttempt(); return t; });
        const b = await S();
        check('[逾時] 15000ms 逾時後：unknown＋重試中、顯示提示、排 2000ms 退避、啟動恢復監聽、逾時 timer 歸 0',
            ms === 15000 && b.state === 'unknown' && b.retrying === 'true' && same(b.delays, [2000]) && b.timers === 1 && b.attemptTimers === 0 && b.activeSubs === 1
            && b.text === '目前無法連線，正於背景確認是否有 V1 雲端舊資料…', JSON.stringify(b));
        const c = await run(async () => { const H = window.H; H.api.cancelLegacyCheck(); return H.snap(); });
        check('[逾時] 取消後 0 退避 timer、0 逾時 timer、0 監聽', c.timers === 0 && c.attemptTimers === 0 && c.activeSubs === 0, JSON.stringify(c));
    }
    {   // 取消時逾時 timer 立刻歸 0
        await setup({});
        await run(() => { window.H.ctl.detectImpl = () => new Promise(() => {}); });
        await render();
        const r = await run(async () => { const H = window.H; const had = H.pendingAttempt().length; H.api.cancelLegacyCheck(); return { had, left: H.pendingAttempt().length }; });
        check('[逾時] 單次請求進行中取消：逾時 timer 立即歸 0', r.had === 1 && r.left === 0, JSON.stringify(r));
    }
    {   // 正常返回後逾時 timer 必清（無殘留）
        await setup({ queue: [{ ok: FS2 }] });
        const a = await render();
        check('[逾時] 請求在上限內正常返回：逾時 timer 歸 0（無殘留）', a.state === 'ready' && a.attemptTimers === 0 && a.timers === 0, JSON.stringify(a));
        await setup({ last: { err: 'unavailable' } });
        const b = await render();
        check('[逾時] 離線快速失敗：逾時 timer 歸 0', b.attemptTimers === 0 && b.timers === 1, JSON.stringify(b));
    }
    for (const mode of ['resolve', 'reject']) {   // 逾時後才回來的舊請求：無例外、不寫畫面
        await setup({});
        const r = await run(async (m) => {
            const H = window.H; let res, rej;
            H.ctl.detectImpl = () => new Promise((a, b) => { res = a; rej = b; });
            await H.api.renderTeachersAdminTab(); await H.flush();
            await H.fireAttempt();
            const mid = H.snap();
            if (m === 'resolve') res({ source: 'firestore', count: 1, lastModified: 'late', sources: [{ source: 'firestore', uid: 'u1', count: 1, lastModified: 'late' }], status: 'ready', retryable: false, firestoreFailed: false });
            else rej(H.mkErr('permission-denied'));
            await H.flush(); await new Promise(r => setTimeout(r, 20));
            return { mid, end: H.snap() };
        }, mode);
        check(`[逾時] 逾時後舊請求${mode === 'resolve' ? '成功' : '失敗'}才回來：無未捕捉拒絕、不寫畫面、狀態維持重試中`,
            r.end.unhandled === 0 && r.end.state === 'unknown' && r.end.retrying === 'true' && !r.end.card && r.end.timers === 1, JSON.stringify(r));
    }
    {   // 持續逾時：每次嘗試各有逾時 timer，歷程依舊遵守 1+6 次
        await setup({});
        await run(() => { window.H.ctl.detectImpl = () => new Promise(() => {}); });
        await render();
        for (let i = 0; i < 7; i++) { await run(() => window.H.fireAttempt()); if (i < 6) await run(() => window.H.fireNext()); }
        const a = await S();
        check('[逾時] 持續逾時：7 次嘗試後停止排程、unknown＋retrying=false、監聽仍待命、0 timer', a.state === 'unknown' && a.retrying === 'false' && a.timers === 0 && a.attemptTimers === 0 && a.activeSubs === 1 && same(a.delays, [2000, 4000, 8000, 15000, 30000, 30000]), JSON.stringify(a));
        const b = await run(async () => { window.H.fsx.push(null, false); await window.H.flush(); return window.H.snap(); });
        check('[逾時] 持續逾時耗盡後連線恢復：自動進 ready', b.state === 'ready' && b.activeSubs === 0, JSON.stringify(b));
    }

    /* ---- 11. 快取混用相容：舊版服務沒有 subscribeLegacyRecovery ---- */
    {
        await setup({ last: { err: 'unavailable' } });
        await run(() => { delete window.H.legacyMigration.subscribeLegacyRecovery; });
        await render();
        for (let i = 0; i < 6; i++) await run(() => window.H.fireNext());
        const a = await S();
        check('[混用] 缺恢復監聽函式：離線重試照常（1+6 次、耗盡警示）、0 例外、0 訂閱', a.calls === 7 && a.state === 'unknown' && a.retrying === 'false' && a.retryBtn === '重新檢查' && a.subTotal === 0 && a.liveListeners === 0, JSON.stringify(a));
        await setup({});
        await run(() => { delete window.H.legacyMigration.subscribeLegacyRecovery; window.H.ctl.detectImpl = () => new Promise(() => {}); });
        await render();
        await run(() => window.H.fireAttempt());
        const b = await S();
        check('[混用] 缺恢復監聽函式：單次逾時保護仍運作', b.state === 'unknown' && b.retrying === 'true' && b.timers === 1 && b.attemptTimers === 0, JSON.stringify(b));
    }

    /* ---- 12. 靜態：新增常數與取消入口 ---- */
    {
        const cancelFn = fn('function cancelLegacyCheck() {');
        check('[靜態] cancelLegacyCheck 清除退避與逾時 timer、退訂恢復監聽並遞增序號', /clearTimeout\(_legacyRetryTimer\)/.test(cancelFn) && /clearTimeout\(_legacyAttemptTimer\)/.test(cancelFn) && /_legacyRecoveryUnsub/.test(cancelFn) && /_legacyRenderSeq\+\+/.test(cancelFn));
        check('[靜態] 單次偵測逾時上限為 15000ms', /const LEGACY_DETECT_TIMEOUT_MS = 15000;/.test(v2src));
        check('[靜態] v2-app.js 仍以 namespace 引入服務、未新增具名靜態匯入', /import \* as legacyMigration\s+from '\.\/modules\/v2\/legacyMigrationService\.js'/.test(v2src) && !/import \{[^}]*\} from '\.\/modules\/v2\/legacyMigrationService\.js'/.test(v2src));
    }

    /* ---- 13. 提示文字、逾時保留本機來源、輪次失效時退訂 ---- */
    {   // 耗盡後（有本機來源）：新服務提示會自動更新；舊服務維持原文
        await setup({ last: { err: 'unavailable' }, ls: LS2 });
        await exhaust();
        const a = await S();
        check('[提示] 重試用完且有本機來源（新服務）：提示恢復後自動更新，也可按「重新檢查」',
            a.text === '本機偵測到 2 筆 V1 舊資料，但目前無法連線確認雲端舊資料；恢復連線後會自動更新，也可按「重新檢查」。' && a.retryBtn === '重新檢查', JSON.stringify(a));
        await setup({ last: { err: 'unavailable' }, ls: LS2 });
        await run(() => { delete window.H.legacyMigration.subscribeLegacyRecovery; });
        await exhaust();
        const b = await S();
        check('[提示] 重試用完且有本機來源（舊服務混用）：維持原文', b.text === '本機偵測到 2 筆 V1 舊資料，但目前無法連線確認雲端舊資料；恢復連線後請重新檢查。', JSON.stringify(b));
        await setup({ last: { err: 'unavailable' } });
        await run(() => { delete window.H.legacyMigration.subscribeLegacyRecovery; });
        await exhaust();
        const c = await S();
        check('[提示] 重試用完且無本機來源（舊服務混用）：維持原文', c.text === '目前無法連線，暫時無法確認是否有 V1 雲端舊資料（不代表沒有）。', JSON.stringify(c));
    }
    {   // 逾時沿用已讀到的本機來源
        await setup({ queue: [{ err: 'unavailable' }], ls: LS2 });
        await render();
        const r = await run(async () => {
            const H = window.H;
            H.ctl.detectImpl = () => new Promise(() => {});      // 第 2 次起永不回應
            await H.fireNext(); await H.fireAttempt();
            return H.snap();
        });
        check('[逾時] 先前已讀到本機來源：逾時後提示仍顯示本機筆數', r.state === 'unknown' && r.retrying === 'true' && r.text === '本機偵測到 2 筆 V1 舊資料；目前無法連線，正於背景確認雲端舊資料…', JSON.stringify(r));
        await setup({ ls: LS2 });
        await run(() => { window.H.ctl.detectImpl = () => new Promise(() => {}); });
        await render(); await run(() => window.H.fireAttempt());
        const r2 = await S();
        check('[逾時] 首次即逾時（尚無讀到的來源）：提示為無本機筆數版本', r2.text === '目前無法連線，正於背景確認是否有 V1 雲端舊資料…', JSON.stringify(r2));
    }
    {   // 輪次經非取消路徑失效（頁籤被程式切走）：下一次退避到期時退訂恢復監聽
        await setup({ last: { err: 'unavailable' } });
        await render();
        const r = await run(async () => {
            const H = window.H;
            const p = document.getElementById('teachers-tab'); p.classList.remove('active'); p.classList.add('hidden');
            const mid = H.snap();
            await H.fireNext();
            return { mid, end: H.snap() };
        });
        check('[恢復取消] 輪次因頁籤被程式切走而失效：退避到期時退訂恢復監聽、不再排程、不再發請求', r.mid.activeSubs === 1 && r.end.activeSubs === 0 && r.end.liveListeners === 0 && r.end.timers === 0 && r.end.calls === 1, JSON.stringify(r));
    }
    await page.close();
} finally {
    await browser.close();
    server.close();
}

console.log(`\n結果：通過 ${passed}，失敗 ${failed}`);
process.exit(failed === 0 ? 0 : 1);
