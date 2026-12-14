/**
 * 第三方函式庫按需載入
 *
 * 這 4 支 CDN 腳本只在匯入／匯出／產生 PDF 時才會用到，不放在首屏載入，
 * 改在對應的 async 入口先 await 對應的 ensure*()。
 * - 網址、版本、SHA-384 SRI 與 crossorigin 與原 index.html 一致，CSP 不變。
 * - 全域物件已存在（例如頁面仍以 <script> 引入，或單元測試注入）就直接回傳。
 * - 同一個函式庫只會建立一次載入工作；載入失敗或逾時（20 秒）時移除該 <script> 並清掉快取，下次呼叫可重試；若遇連線掛住未回應，仍需重新整理頁面。
 */

const VENDORS = {
    papaparse: {
        url: 'https://cdnjs.cloudflare.com/ajax/libs/PapaParse/5.4.1/papaparse.min.js',
        integrity: 'sha384-D/t0ZMqQW31H3az8ktEiNb39wyKnS82iFY52QPACM+IjKW3jDUhyIgh2PApRqJZs',
        isReady: () => typeof globalThis.Papa !== 'undefined',
    },
    jspdf: {
        url: 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/3.0.3/jspdf.umd.min.js',
        integrity: 'sha384-GwHhSt8QjC7J+v0zZ0Flfho/T76YHEcCL9w4rvjTIUHauh6gWJeBSIi3vWXxNhtA',
        isReady: () => typeof globalThis.jspdf !== 'undefined',
    },
    xlsx: {
        url: 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js',
        integrity: 'sha384-EnyY0/GSHQGSxSgMwaIPzSESbqoOLSexfnSMN2AP+39Ckmn92stwABZynq1JyzdT',
        isReady: () => typeof globalThis.XLSX !== 'undefined',
    },
    html2canvas: {
        url: 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js',
        integrity: 'sha384-ZZ1pncU3bQe8y31yfZdMFdSpttDoPmOZg2wguVK9almUodir1PghgT0eY7Mrty8H',
        isReady: () => typeof globalThis.html2canvas !== 'undefined',
    },
};

const LOAD_TIMEOUT_MS = 20000;

const pending = new Map();

function load(key) {
    const vendor = VENDORS[key];
    if (vendor.isReady()) return Promise.resolve();
    if (pending.has(key)) return pending.get(key);

    const promise = new Promise((resolve, reject) => {
        if (typeof document === 'undefined') {
            reject(new Error('無法載入函式庫：' + key));
            return;
        }
        const script = document.createElement('script');
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            script.onload = script.onerror = null;
            script.remove();
            reject(new Error('函式庫載入逾時：' + key + '，請再試一次；仍失敗請重新整理頁面'));
        }, LOAD_TIMEOUT_MS);
        script.src = vendor.url;
        script.integrity = vendor.integrity;
        script.crossOrigin = 'anonymous';
        script.onload = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (vendor.isReady()) {
                resolve();
            } else {
                script.remove();
                reject(new Error('函式庫載入後無法使用：' + key));
            }
        };
        script.onerror = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            script.remove();
            reject(new Error('函式庫載入失敗：' + key));
        };
        document.head.appendChild(script);
    });
    // 失敗時清掉快取，讓下一次呼叫能重試
    const tracked = promise.catch((err) => {
        pending.delete(key);
        throw err;
    });
    pending.set(key, tracked);
    return tracked;
}

/** CSV 解析（PapaParse） */
export function ensurePapa() {
    return load('papaparse');
}

/** Excel 讀寫（SheetJS） */
export function ensureXlsx() {
    return load('xlsx');
}

/** PDF 產生：jsPDF 與 html2canvas 互不相依，並行載入 */
export function ensurePdfLibs() {
    return Promise.all([load('jspdf'), load('html2canvas')]).then(() => undefined);
}
