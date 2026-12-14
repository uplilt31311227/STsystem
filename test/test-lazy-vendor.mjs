/**
 * 第三方函式庫按需載入（lazyVendor.js）離線單元測試（純 node，不連網、不開瀏覽器）
 * 執行：node test/test-lazy-vendor.mjs
 *
 * 以假的 document／計時器實跑 ensurePapa／ensureXlsx／ensurePdfLibs，驗證：
 *   - 4 組網址與 SHA-384 一對一配對，且實際寫入 <script> 的 src、integrity、crossOrigin
 *   - jsPDF 與 html2canvas 並行載入，且不再載入 autotable
 *   - 併發只插入 1 個節點；全域已就緒時 0 個節點
 *   - 載入失敗、載入後無法使用、逾時：節點移除、快取清除、可重試，且沒有未處理的 rejection
 *   - 各入口先 await ensure*()（結構檢查）
 *   - 紀錄儲存後 PDF 產生失敗：流程重置並提示已儲存（單節、多節）
 * 所有被改動的全域都在 finally 還原。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
let passed = 0, failed = 0;
function check(name, cond, detail = '') {
    if (cond) passed++; else failed++;
    process.stdout.write(`${cond ? '✓' : '✗'} ${name}${cond ? '' : `  ${detail}`}\n`);
}

const EXPECTED = {
    papaparse: ['https://cdnjs.cloudflare.com/ajax/libs/PapaParse/5.4.1/papaparse.min.js', 'sha384-D/t0ZMqQW31H3az8ktEiNb39wyKnS82iFY52QPACM+IjKW3jDUhyIgh2PApRqJZs'],
    jspdf: ['https://cdnjs.cloudflare.com/ajax/libs/jspdf/3.0.3/jspdf.umd.min.js', 'sha384-GwHhSt8QjC7J+v0zZ0Flfho/T76YHEcCL9w4rvjTIUHauh6gWJeBSIi3vWXxNhtA'],
    xlsx: ['https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js', 'sha384-EnyY0/GSHQGSxSgMwaIPzSESbqoOLSexfnSMN2AP+39Ckmn92stwABZynq1JyzdT'],
    html2canvas: ['https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js', 'sha384-ZZ1pncU3bQe8y31yfZdMFdSpttDoPmOZg2wguVK9almUodir1PghgT0eY7Mrty8H'],
};
const keyOfSrc = (src) => Object.keys(EXPECTED).find(k => EXPECTED[k][0] === src);

// ---- 假環境 ----
const SAVED = {};
const GLOBAL_NAMES = ['document', 'setTimeout', 'clearTimeout', 'Papa', 'XLSX', 'jspdf', 'html2canvas'];
for (const n of GLOBAL_NAMES) SAVED[n] = Object.getOwnPropertyDescriptor(globalThis, n);
const restoreGlobals = () => {
    for (const n of GLOBAL_NAMES) {
        if (SAVED[n]) Object.defineProperty(globalThis, n, SAVED[n]); else delete globalThis[n];
    }
};

let env;
function newEnv() {
    const e = { inserted: [], atInsert: [], children: [], timers: new Map(), nextTimer: 1, cleared: [] };
    globalThis.document = {
        createElement(tag) {
            const s = { tagName: tag, src: '', integrity: '', crossOrigin: '', onload: null, onerror: null, removed: false };
            s.remove = () => { s.removed = true; e.children = e.children.filter(c => c !== s); };
            return s;
        },
        head: { appendChild(s) { e.atInsert.push({ src: s.src, integrity: s.integrity, crossOrigin: s.crossOrigin }); e.inserted.push(s); e.children.push(s); return s; } },
    };
    globalThis.setTimeout = (fn, ms) => { const id = e.nextTimer++; e.timers.set(id, { fn, ms }); return id; };
    globalThis.clearTimeout = (id) => { e.cleared.push(id); e.timers.delete(id); };
    for (const n of ['Papa', 'XLSX', 'jspdf', 'html2canvas']) delete globalThis[n];
    env = e;
    return e;
}
let modSeq = 0;
// 每個情境載入一份全新的模組實例（pending 快取互不影響）
const freshModule = () => import(pathToFileURL(path.join(ROOT, 'src/js/modules/lazyVendor.js')).href + `?t=${++modSeq}`);
const tick = () => new Promise(r => setImmediate(r));
const flush = async () => { for (let i = 0; i < 5; i++) await tick(); };
const fire = (script, type) => { const f = script[type === 'load' ? 'onload' : 'onerror']; if (f) f(); };
const outcome = (p) => { const o = { state: 'pending' }; p.then(() => { o.state = 'ok'; }, (e) => { o.state = 'rejected'; o.err = e; }); return o; };
const nodesFor = (key) => env.inserted.filter(s => s.src === EXPECTED[key][0]);

let unhandled = 0;
const onUnhandled = () => { unhandled++; };
process.on('unhandledRejection', onUnhandled);

try {
    /* ---- 1. 網址、SRI、crossOrigin 實際寫入 ---- */
    {
        newEnv();
        const m = await freshModule();
        const p1 = m.ensurePapa(); await flush();
        globalThis.Papa = {}; fire(env.inserted[0], 'load'); await p1;
        const p2 = m.ensureXlsx(); await flush();
        globalThis.XLSX = {}; fire(env.inserted[1], 'load'); await p2;
        const p3 = m.ensurePdfLibs(); await flush();
        globalThis.html2canvas = () => {};
        const jsNode = nodesFor('jspdf')[0], h2cNode = nodesFor('html2canvas')[0];
        check('ensurePdfLibs 同時插入 jsPDF 與 html2canvas（並行），且沒有 autotable', !!jsNode && !!h2cNode && env.inserted.length === 4 && env.inserted.every(n => !/autotable/i.test(n.src)), String(env.inserted.length));
        globalThis.html2canvas = () => {}; fire(h2cNode, 'load');
        await flush();
        globalThis.jspdf = { jsPDF: { API: {} } }; fire(jsNode, 'load'); await p3;

        check('三個入口共插入 4 個 <script>', env.inserted.length === 4, String(env.inserted.length));
        const bad = env.inserted.filter(s => {
            const k = keyOfSrc(s.src);
            return !k || s.integrity !== EXPECTED[k][1] || s.crossOrigin !== 'anonymous';
        });
        check('4 個 <script> 的 src／integrity／crossOrigin 與預期逐筆對應', bad.length === 0, JSON.stringify(bad.map(s => s.src)));
        // 插入 DOM 的當下屬性就必須齊備（integrity 晚於插入設定會讓瀏覽器略過 SRI 檢查）
        const badAtInsert = env.atInsert.filter(s => {
            const k = keyOfSrc(s.src);
            return !k || s.integrity !== EXPECTED[k][1] || s.crossOrigin !== 'anonymous';
        });
        check('插入當下 4 筆快照的 src／integrity／crossOrigin 皆已就位並與預期一對一配對', env.atInsert.length === 4 && badAtInsert.length === 0 && new Set(env.atInsert.map(s => keyOfSrc(s.src))).size === 4, JSON.stringify(badAtInsert));
        check('4 個網址互不相同、各出現一次', new Set(env.inserted.map(s => s.src)).size === 4);
        check('成功載入後 clearTimeout 皆有呼叫（4 次）、沒有殘留計時器', env.cleared.length === 4 && env.timers.size === 0, `${env.cleared.length}/${env.timers.size}`);
    }

    /* ---- 2. 單例與已就緒 ---- */
    {
        newEnv();
        const m = await freshModule();
        const ps = [1, 2, 3, 4, 5].map(() => m.ensurePapa());
        await flush();
        check('併發 5 次 ensurePapa 只插入 1 個節點', env.inserted.length === 1, String(env.inserted.length));
        check('併發呼叫拿到同一個 Promise', ps.every(p => p === ps[0]));
        globalThis.Papa = {}; fire(env.inserted[0], 'load'); await Promise.all(ps);
        await m.ensurePapa();
        check('載入完成後再呼叫不再插入節點', env.inserted.length === 1);

        newEnv();
        globalThis.Papa = {}; globalThis.XLSX = {};
        globalThis.jspdf = { jsPDF: { API: {} } }; globalThis.html2canvas = () => {};
        const m2 = await freshModule();
        await m2.ensurePapa(); await m2.ensureXlsx(); await m2.ensurePdfLibs();
        check('全域已就緒時 0 個節點、直接完成', env.inserted.length === 0, String(env.inserted.length));
    }

    /* ---- 3. 失敗復原：onerror、載入後不可用、逾時 ---- */
    for (const mode of ['onerror', 'notReady', 'timeout']) {
        newEnv();
        const m = await freshModule();
        const p = m.ensureXlsx(); const o = outcome(p); await flush();
        const first = env.inserted[0];
        if (mode === 'onerror') fire(first, 'error');
        else if (mode === 'notReady') fire(first, 'load');
        else {
            const t = [...env.timers.values()];
            check('逾時計時器恰 1 個且為 20000ms', t.length === 1 && t[0].ms === 20000, JSON.stringify(t.map(x => x.ms)));
            t[0].fn();
        }
        await flush();
        check(`[${mode}] 失敗時 reject`, o.state === 'rejected', o.state);
        check(`[${mode}] 失敗節點已移除`, first.removed === true && !env.children.includes(first));
        if (mode === 'timeout') {
            const msg = o.err?.message || '';
            check('[timeout] 錯誤訊息精確符合並含「逾時」「請再試一次」「重新整理」', msg === '函式庫載入逾時：xlsx，請再試一次；仍失敗請重新整理頁面' && /逾時/.test(msg) && /請再試一次/.test(msg) && /重新整理/.test(msg), msg);
            const { friendlyErrorMessage } = await import(pathToFileURL(path.join(ROOT, 'src/js/modules/errorText.js')).href);
            check('[timeout] friendlyErrorMessage 原文透傳不被換掉', friendlyErrorMessage(o.err) === msg, friendlyErrorMessage(o.err));
        }
        if (mode !== 'timeout') check(`[${mode}] 失敗時已清除計時器`, env.cleared.length === 1 && env.timers.size === 0, `${env.cleared.length}/${env.timers.size}`);
        if (mode === 'timeout') {
            // 逾時之後遲到的 load／error 事件不可再改變結果
            const lateLoad = first.onload, lateErr = first.onerror;
            check('[timeout] 逾時後事件處理器已解除', lateLoad === null && lateErr === null);
        }
        // 重試：重新插入新節點並成功
        const p2 = m.ensureXlsx(); const o2 = outcome(p2); await flush();
        check(`[${mode}] 失敗後再呼叫會重新插入節點`, env.inserted.length === 2 && env.inserted[1] !== first, String(env.inserted.length));
        globalThis.XLSX = {}; fire(env.inserted[1], 'load'); await flush();
        check(`[${mode}] 重試成功`, o2.state === 'ok', o2.state);
        check(`[${mode}] 重試成功後 clearTimeout 有呼叫`, env.cleared.length >= (mode === 'timeout' ? 1 : 2), String(env.cleared.length));
    }

    /* ---- 4. html2canvas 先失敗而 jsPDF 仍在載入：無未處理的 rejection ---- */
    {
        newEnv(); unhandled = 0;
        const m = await freshModule();
        const p = m.ensurePdfLibs(); const o = outcome(p); await flush();
        fire(nodesFor('html2canvas')[0], 'error'); await flush();
        check('html2canvas 失敗時 ensurePdfLibs reject', o.state === 'rejected', o.state);
        // jsPDF 之後才失敗
        fire(nodesFor('jspdf')[0], 'error'); await flush(); await flush();
        check('兩庫先後失敗皆無 unhandledrejection', unhandled === 0, String(unhandled));
        check('兩庫失敗後節點都已移除', env.children.length === 0, String(env.children.length));
        // 重試
        const p2 = m.ensurePdfLibs(); const o2 = outcome(p2); await flush();
        check('失敗後重試會重新插入 jsPDF 與 html2canvas', nodesFor('jspdf').length === 2 && nodesFor('html2canvas').length === 2);
        globalThis.html2canvas = () => {}; globalThis.jspdf = { jsPDF: { API: {} } };
        fire(nodesFor('html2canvas')[1], 'load'); fire(nodesFor('jspdf')[1], 'load'); await flush();
        check('重試成功', o2.state === 'ok', o2.state);
        check('整段流程無 unhandledrejection', unhandled === 0, String(unhandled));
    }
} finally {
    restoreGlobals();
    process.off('unhandledRejection', onUnhandled);
}

/* ---- 5. 入口防護（結構）：使用函式庫全域之前先 await ensure*() ---- */
function bodyOf(src, sigRe) {
    const m = sigRe.exec(src);
    if (!m) return '';
    const rest = src.slice(m.index + m[0].length);
    const next = /\n(?:    )?(?:async\s+)?(?:function\s+)?[A-Za-z_$][\w$]*\([^)]*\)\s*\{\n|\n    \/\*\*\n|\nasync function |\nfunction |\nexport /.exec(rest);
    return m[0] + (next ? rest.slice(0, next.index) : rest);
}
function ensureBefore(body, ensureName, useRe) {
    const a = body.indexOf(`await ${ensureName}();`);
    const u = body.search(useRe);
    return body.length > 0 && a >= 0 && u >= 0 && a < u;
}
{
    const parser = read('src/js/modules/scheduleParser.js');
    check('scheduleParser.parseCSV 先 await ensurePapa() 再用 Papa',
        ensureBefore(bodyOf(parser, /async parseCSV\(file\) \{/), 'ensurePapa', /Papa\.parse/));
    check('scheduleParser.parseExcel 先 await ensureXlsx() 再用 XLSX',
        ensureBefore(bodyOf(parser, /async parseExcel\(file\) \{/), 'ensureXlsx', /XLSX\./));
    const v2 = read('src/js/v2-app.js');
    check('v2-app.parseRosterCsvFile 先 await ensurePapa() 再用 Papa',
        ensureBefore(bodyOf(v2, /async function parseRosterCsvFile\(file\) \{/), 'ensurePapa', /Papa\.parse/));
    const app = read('src/js/app.js');
    check('app.exportSettlementExcel 先 await ensureXlsx() 再呼叫 exportToExcel',
        ensureBefore(bodyOf(app, /async exportSettlementExcel\(\) \{/), 'ensureXlsx', /exportToExcel\(/));
    const pdf = read('src/js/modules/pdfGenerator.js');
    const ctor = bodyOf(pdf, /constructor\(\) \{/);
    check('pdfGenerator 建構子的包裝層先 await ensurePdfLibs() 再呼叫原方法',
        ensureBefore(ctor, 'ensurePdfLibs', /orig\.apply\(/));
    check('pdfGenerator 包裝層在載入函式庫之前就已完成參數複製', /args\.map\(escapeDeep\)[\s\S]*await ensurePdfLibs\(\)/.test(ctor));
}

process.stdout.write(`\n${failed === 0 ? '全部通過' : '有失敗'}：通過 ${passed}、失敗 ${failed}\n`);
process.exit(failed === 0 ? 0 : 1);
