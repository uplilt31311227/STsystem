/**
 * P8 使用者體驗：靜態結構檢查（純 node、離線）
 * 執行：node test/test-p8-ui.mjs
 *
 * 瀏覽器行為（Esc、焦點移入／還原、Tab 循環、點背景、鍵盤完成申請）由 test/e2e/e2e-10-keyboard.mjs 驗證；
 * 這裡鎖住不需瀏覽器就能檢查的結構，避免日後有人改回去：
 *   - CDN 腳本都有 defer、integrity、crossorigin，且排在 module 腳本之前；CSP 仍允許這些來源
 *   - 所有動態對話框都經過共用的 activateModal；含輸入的對話框沒有自己的「點背景關閉」
 *   - radio／開關沒有 display:none；可選課程格與推薦項目是 <button>
 *   - 6 顆原本沒有防連點的按鈕都已包 withBusyButton
 *   - 學校代碼說明存在、且畫面與公告都沒有寫出真實代碼
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
let failed = 0, passed = 0;
function check(name, cond, detail = '') {
    if (cond) passed++; else failed++;
    process.stdout.write(`${cond ? '✓' : '✗'} ${name}${cond ? '' : `  ${detail}`}\n`);
}

const html = read('index.html');
const v2 = read('src/js/v2-app.js');
const app = read('src/js/app.js');
const rich = read('src/js/modules/richDialog.js');
const a11y = read('src/js/modules/modalA11y.js');
const featuresCss = read('src/css/features.css');

/* ---- (8) CDN 改為按需載入 ---- */
{
    const vendor = read('src/js/modules/lazyVendor.js');
    const cdn = [...html.matchAll(/<script\b[^>]*src="https:\/\/[^"]+"[^>]*>/g)].map(m => m[0]);
    check('(8) index.html 沒有外部 CDN 腳本', cdn.length === 0, String(cdn.length));
    const urls = [...vendor.matchAll(/url:\s*'(https:\/\/[^']+)'/g)].map(m => m[1]);
    const integrities = [...vendor.matchAll(/integrity:\s*'(sha384-[A-Za-z0-9+/=]+)'/g)].map(m => m[1]);
    check('(8) lazyVendor.js 定義恰 4 組 CDN 網址，皆含固定版本', urls.length === 4 && urls.every(u => /\d+\.\d+\.\d+/.test(u)), String(urls.length));
    const pairs = [
        ['https://cdnjs.cloudflare.com/ajax/libs/PapaParse/5.4.1/papaparse.min.js', 'sha384-D/t0ZMqQW31H3az8ktEiNb39wyKnS82iFY52QPACM+IjKW3jDUhyIgh2PApRqJZs'],
        ['https://cdnjs.cloudflare.com/ajax/libs/jspdf/3.0.3/jspdf.umd.min.js', 'sha384-GwHhSt8QjC7J+v0zZ0Flfho/T76YHEcCL9w4rvjTIUHauh6gWJeBSIi3vWXxNhtA'],
        ['https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js', 'sha384-EnyY0/GSHQGSxSgMwaIPzSESbqoOLSexfnSMN2AP+39Ckmn92stwABZynq1JyzdT'],
        ['https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js', 'sha384-ZZ1pncU3bQe8y31yfZdMFdSpttDoPmOZg2wguVK9almUodir1PghgT0eY7Mrty8H'],
    ];
    // 逐筆條目一對一配對：網址與 SRI 必須在同一個條目內（各自收集成陣列時看不出兩庫 SRI 對調）
    const entries = [...vendor.matchAll(/url:\s*'(https:\/\/[^']+)',\s*integrity:\s*'(sha384-[A-Za-z0-9+/=]+)'/g)].map(m => [m[1], m[2]]);
    check('(8) lazyVendor.js 的 4 組網址與 SHA-384 逐筆一對一配對，與原標籤逐字一致',
        integrities.length === 4 && entries.length === 4 && pairs.every(([u, h]) => entries.some(([eu, eh]) => eu === u && eh === h)), `${entries.length}/${integrities.length}`);
    check('(8) lazyVendor.js 載入腳本時實際寫入 src、integrity 與 crossorigin="anonymous"',
        /script\.src = vendor\.url;/.test(vendor) && /script\.integrity = vendor\.integrity;/.test(vendor) && /script\.crossOrigin = 'anonymous'/.test(vendor));
    check('(8) ensurePdfLibs 並行載入 jsPDF 與 html2canvas，且不再有 autotable', /Promise\.all\(\[load\('jspdf'\), load\('html2canvas'\)\]\)/.test(vendor) && !/autotable/i.test(vendor));
    check('(8) index.html 沒有依賴 CDN 的腳本標籤順序（只剩 module 腳本）', !/<script\b[^>]*\sdefer(\s|>)/.test(html));
    const csp = /Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] || '';
    check('(8) CSP script-src 仍允許 cdnjs 與 sheetjs', /script-src[^;]*cdnjs\.cloudflare\.com/.test(csp) && /script-src[^;]*cdn\.sheetjs\.com/.test(csp));
    // 沒有行內腳本會在解析當下使用 CDN 全域變數
    const inline = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).filter(t => t.trim());
    check('(8) 沒有行內腳本使用 Papa／XLSX／jspdf／html2canvas', inline.every(t => !/\b(Papa|XLSX|jspdf|html2canvas)\b/.test(t)));
    // 模組載入時（頂層）不呼叫這些全域；使用處都在函式內，由使用者操作觸發
    const topLevel = [app, read('src/js/modules/scheduleParser.js'), read('src/js/modules/pdfGenerator.js')]
        .some(src => /^(?:const|let|var)\s+\w+\s*=\s*(?:new\s+)?(?:Papa|XLSX|jspdf|html2canvas)\b/m.test(src));
    check('(8) 模組頂層沒有在載入當下呼叫 CDN 全域', !topLevel);
}

/* ---- (5) 對話框統一 ---- */
{
    const created = (v2.match(/\.className = 'modal';/g) || []).length;
    const activated = (v2.match(/activateModal\(/g) || []).length;
    check('(5) v2-app.js 每個動態對話框都呼叫 activateModal', created > 0 && activated >= created, `建立 ${created}，啟用 ${activated}`);
    check('(5) richDialog 使用 activateModal，不再自己處理 Esc／背景', /activateModal\(/.test(rich) && !/addEventListener\('keydown'/.test(rich) && !/e\.target === modal/.test(rich));
    check('(5) activateModal：role=dialog、aria-modal、aria-labelledby、Esc、Tab 循環、焦點還原', ['role', 'aria-modal', 'aria-labelledby', "'Escape'", "'Tab'", 'restoreFocus(opener)'].every(k => a11y.includes(k)));
    check('(5) 含輸入的對話框預設點背景不關閉（hasInputs）', /closeOnBackdrop \?\? !hasInputs\(modal\)/.test(a11y));
    // 含輸入欄位的動態對話框不得再自己綁「點背景就關閉」
    check('(5) 拒絕原因／新增教師／Email 登入對話框不再有點背景關閉', !/backdrop\.addEventListener\('click', \(e\) => \{ if \(e\.target === backdrop\) (cleanup\(null\)|closeAuthModal\(\)); \}\);/.test(v2));
    check('(5) 課程編輯對話框（含輸入）不再有點背景關閉', !/e\.target\.id === 'course-edit-modal'/.test(app));
    check('(5) app.js 啟用靜態對話框的共用行為', /watchStaticModals\(document/.test(app));
    check('(5) 靜態 modal-close 鈕都有 aria-label', [...html.matchAll(/<button[^>]*class="modal-close"[^>]*>/g)].every(m => /aria-label=/.test(m[0])));
    check('(2) 其他教師需同意：有取消鈕、搜尋框、新標題', /id="v2-extra-consent-cancel"/.test(v2) && /id="v2-extra-consent-search"/.test(v2) && /<h3>還有其他教師需要一併同意嗎？<\/h3>/.test(v2) && !/<h3>多重調課：/.test(v2));
    check('(2) 取消＝放棄送出（呼叫端收到 null 即中止）', /extraNames === null/.test(v2));
}

/* ---- (6) 鍵盤與報讀 ---- */
{
    check('(6) radio 與開關不再 display:none', !/change-type-option input\[type="radio"\]\s*\{\s*display:\s*none/.test(featuresCss) && !/multi-course-toggle input\s*\{\s*display:\s*none/.test(featuresCss));
    check('(6) radio 與開關有焦點樣式', /input\[type="radio"\]:focus-visible \+ \.change-type-card/.test(featuresCss) && /multi-course-toggle input:focus-visible \+ \.toggle-slider/.test(featuresCss));
    check('(6) 可選課程格是 <button type=button> 且帶 aria-pressed 與可讀名稱', /const cellTag = isSelectable \? 'button' : 'div'/.test(app) && /aria-pressed="false" aria-label=/.test(app));
    check('(6) 推薦項目是 <button type=button> 且帶 aria-pressed', /document\.createElement\('button'\);\s*item\.type = 'button';\s*item\.setAttribute\('aria-pressed', 'false'\)/.test(app));
    check('(6) aria-pressed 跟著 selected／multi-selected 同步', /_bindPressedState/.test(app) && /classList\.contains\('multi-selected'\)/.test(app));
    check('(6) 上傳區可聚焦（role=button、tabindex=0）並支援 Enter／空白鍵', /id="schedule-upload" role="button" tabindex="0"/.test(html) && /e\.key === 'Enter' \|\| e\.key === ' '/.test(app));
    check('(6) 課程標籤的移除鈕是 <button> 且有名稱', /<button type="button" class="chip-remove"[^>]*aria-label=/.test(app));
    check('(6) 異動類型圖示對報讀隱藏（名稱只剩「代課」「調課」）', (html.match(/class="change-type-icon" aria-hidden="true"/g) || []).length === 3);
    check('(6) toast 容器為 live region', /id="toast-container" role="status" aria-live="polite"/.test(html));
}

/* ---- (9) 6 顆未防連點的按鈕 ---- */
{
    const guarded = (re) => re.test(v2);
    check('(9) .v2-dismiss-btn 已防連點', guarded(/\.v2-dismiss-btn'\)\.forEach\(btn =>\s*btn\.addEventListener\('click', \(\) => withBusyButton\(/));
    check('(9) .v2-delete-teacher 已防連點', guarded(/\.v2-delete-teacher'\)\.forEach\(btn =>\s*btn\.addEventListener\('click', \(\) => withBusyButton\(/));
    check('(9) .v2-admin-delete 已防連點', guarded(/\.v2-admin-delete'\)\.forEach\(btn =>\s*btn\.addEventListener\('click', \(\) => withBusyButton\(/));
    check('(9) #v2-import-legacy-teachers 已防連點', guarded(/v2-import-legacy-teachers'\)\?\.addEventListener\('click', \(ev\) => \{[\s\S]{0,200}withBusyButton\(/));
    check('(9) #v2-roster-csv-input 匯入已互斥（鎖住觸發鈕）', guarded(/v2-roster-csv-input'\)\?\.addEventListener\('change', \(ev\) => \{[\s\S]{0,700}withBusyButton\(document\.getElementById\('v2-import-roster-csv'\)/));
    check('(9) .v2-download-pdf 已防連點', guarded(/\.v2-download-pdf'\)\.forEach\(btn =>\s*btn\.addEventListener\('click', \(\) => withBusyButton\(/));
}

/* ---- (3) 學校代碼說明 ---- */
{
    const picker = read('src/js/modules/v2/schoolPicker.js');
    check('(3) 登入遮罩改為「找學校」搜尋（名稱或代碼），說明不必記系統代碼', /輸入學校名稱或教育部學校代碼即可搜尋，不必記得系統代碼/.test(v2));
    check('(3) 找學校輸入框有 label 與 combobox／listbox 的 ARIA 關聯', /for="\$\{p\}-input"/.test(picker) && /role="combobox"/.test(picker) && /aria-controls=/.test(picker) && /role="listbox"/.test(picker));
    check('(3) 駁回原因在 rejected 狀態登入後直接顯示（找學校之前），且 escape', /id="v2-gate-rejected-note"/.test(v2) && /rejectedNote \+\s*joinSection/.test(v2) && /escapeHtml\(app\.rejectReason\)/.test(v2));
    check('(3) 審核頁：別名代碼警告與名單載入失敗提示', /對應既有學校「\$\{escapeHtml\(target\)\}」/.test(v2) && /無法對照教育部名單/.test(v2));
    const ann = read('docs/ANNOUNCEMENT-115-1.md');
    check('(3) 公告說明學校代碼（不寫出真實代碼）', /學校代碼/.test(ann) && /向教學組長或教務主任詢問/.test(ann));
    // 真實代碼不得出現在畫面文字或公告（程式內部常數不在此檢查範圍，只檢查使用者看得到的兩處）
    const REAL = 'inh' + 'u';
    const gateText = v2.slice(v2.indexOf('const joinSection'), v2.indexOf("if (app?.status === 'pending')"));
    check('(3) 登入遮罩文字沒有真實學校代碼', !gateText.includes(REAL));
    check('(3) 公告沒有真實學校代碼作為輸入範例', !/學校代碼[^\n]{0,40}inhu|請輸入 `?inhu/.test(ann));
    check('(4) 登入遮罩可捲動', /#v2-auth-gate[\s\S]{0,400}overflow-y:\s*auto/.test(read('src/css/features.css').split('body.v2-locked #v2-auth-gate {')[1] ? 'x #v2-auth-gate {' + read('src/css/features.css').split('body.v2-locked #v2-auth-gate {')[1].slice(0, 500) : ''));
}

/* ---- 確認視窗層級：必須蓋過其他對話框，且低於登入遮罩與提示訊息 ---- */
{
    const tokens = read('src/css/tokens.css');
    const components = read('src/css/components.css');
    const z = (name) => Number((new RegExp(`--z-${name}:\\s*(\\d+)`).exec(tokens) || [])[1]);
    const [modal, confirmZ, authgate, toast] = ['modal', 'confirm', 'authgate', 'toast'].map(z);
    check('確認視窗層級 token 存在且嚴格大於一般對話框', Number.isFinite(confirmZ) && confirmZ > modal, `${confirmZ} / ${modal}`);
    check('確認視窗層級低於登入遮罩與提示訊息', confirmZ < authgate && confirmZ < toast, `${confirmZ} / ${authgate} / ${toast}`);
    check('#confirm-modal 套用確認視窗層級 token', /#confirm-modal\s*\{\s*z-index:\s*var\(--z-confirm\);?\s*\}/.test(components));
    check('樣式表版號已隨層級修正更新', /tokens\.css\?v=2\.8\.6/.test(html) && /components\.css\?v=2\.8\.6/.test(html));
}

console.log(`\n結果：${passed} 通過，${failed} 失敗`);
process.exit(failed ? 1 : 0);
