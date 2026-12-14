/**
 * 屬性測試：HTML 跳脫、safeUrl、批次依賴、案件文字規則
 *
 * 對應歷史 bug（commit 短 hash 為修正該 bug 的提交）：
 *   [safeUrl與批次]  safeUrl 控制字元繞過、批次回滾計數、批次撤回忽略自我調課
 *   [HTML跳脫]  前端輸出全面跳脫、文件 ID 不被資料欄位覆蓋、檔名非法字元
 *   [XSS封堵]  封堵前端 XSS（同 [HTML跳脫] 的 escapeHtml／htmlRows 性質）
 *   [案件文字]  案件文字欄位長度與字元限制（前端預檢與 firestore.rules hasSafeCaseText 一致）
 *   [檔名校名]  課表檔名擷取學校名稱（extractSchoolNameFromFileName）
 *
 * 通過只代表「已測試未見失敗案例」，不代表已證明。
 * 執行：node test/prop/prop-escaping-parser.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fc, runProp, runPropAsync, finish } from '../helpers/prop-harness.mjs';
import { escapeHtml, unescapeHtml, escapeDeep, safeUrl, safeFileName } from '../../src/js/modules/htmlEscape.js';
import * as rows from '../../src/js/modules/v2/htmlRows.js';
import { checkBatchWithdrawable, rollbackBatchRequests } from '../../src/js/modules/v2/batchDependency.js';
import { extractSchoolNameFromFileName } from '../../src/js/modules/schoolName.js';
import { assertRuleSafeCaseText, caseTextString, CASE_TEXT_MAX_LENGTH } from '../../src/js/modules/v2/caseTextRule.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* ════════════════════════════════════════════════════════════════
 * [HTML跳脫]／[XSS封堵]跳脫
 * ════════════════════════════════════════════════════════════════ */
const HOSTILE_CHARS = ['<', '>', '"', "'", '&', '`', '\\', 'x', ' ', '=', '/', 'script', 'onerror', 'onmouseover'];
const hostileArb = fc.oneof(
    fc.string({ unit: 'binary', maxLength: 30 }),
    fc.array(fc.constantFrom(...HOSTILE_CHARS), { maxLength: 14 }).map(a => a.join('')),
    fc.constantFrom('<script>alert(1)</script>', '" onmouseover="alert(1)', "' onerror='alert(1)", '"><img src=x onerror=alert(1)>', '&lt;b&gt;', '&amp;amp;', '`x`'),
);

runProp('[HTML跳脫] P1 escapeHtml：輸出不含 < > " \' `，且每個 & 都是本模組實體的開頭', fc.property(hostileArb, (s) => {
    const out = escapeHtml(s);
    return !/[<>"'`]/.test(out) && !/&(?!(amp|lt|gt|quot|#39|#96);)/.test(out);
}));

// 手算例子：'<a href="x">&' → '&lt;a href=&quot;x&quot;&gt;&amp;'
runProp('[HTML跳脫] escapeHtml 手算例子', fc.property(fc.constant(0), () =>
    escapeHtml('<a href="x">&') === '&lt;a href=&quot;x&quot;&gt;&amp;' && escapeHtml(null) === '' && escapeHtml(undefined) === '' && escapeHtml(0) === '0'), { numRuns: 1 });

runProp('[HTML跳脫] P2 unescapeHtml(escapeHtml(s)) === s（任意字串，含已像實體的文字）', fc.property(hostileArb, (s) => unescapeHtml(escapeHtml(s)) === s));

const KEYS = ['a', 'b', 'id', 'name', 'x'];
const leafArb = fc.oneof(hostileArb, fc.integer(), fc.boolean(), fc.constant(null));
const treeArb = fc.letrec(tie => ({
    node: fc.oneof({ depthSize: 'small' }, leafArb,
        fc.array(tie('node'), { maxLength: 3 }),
        fc.dictionary(fc.constantFrom(...KEYS), tie('node'), { maxKeys: 3, noNullPrototype: true })),
})).node;
const deepFreeze = (v) => { if (v && typeof v === 'object') { Object.values(v).forEach(deepFreeze); Object.freeze(v); } return v; };
function checkEscapedTree(orig, esc) {
    if (typeof orig === 'string') return esc === escapeHtml(orig);
    if (Array.isArray(orig)) return Array.isArray(esc) && esc.length === orig.length && orig.every((x, i) => checkEscapedTree(x, esc[i]));
    if (orig && typeof orig === 'object') {
        const ks = Object.keys(orig);
        return esc && same(Object.keys(esc), ks) && ks.every(k => checkEscapedTree(orig[k], esc[k]));
    }
    return esc === orig;
}
runProp('[HTML跳脫] P3 escapeDeep：不改輸入（凍結物件不丟錯）、保持形狀與非字串葉節點、每個字串葉節點等於 escapeHtml', fc.property(treeArb, (t) => {
    const snapshot = JSON.stringify(t);
    deepFreeze(t);
    const out = escapeDeep(t);
    return JSON.stringify(t) === snapshot && checkEscapedTree(t, out);
}));

const FILE_CHARS = ['\\', '/', ':', '*', '?', '"', '<', '>', '|', '\u0000', '\u001f', '\u0008', ' ', 'a', '中', '&', '&quot;', '&lt;'];
const fileCharsArb = fc.array(fc.constantFrom(...FILE_CHARS), { maxLength: 12 }).map(a => a.join(''));
runProp('[HTML跳脫] P5 safeFileName：輸出不含反斜線 / : * ? " < > | 與 0x00–0x1f（含 escapeHtml 過的輸入）', fc.property(fc.oneof(hostileArb, fileCharsArb, fileCharsArb.map(escapeHtml)), (s) =>
    !/[\\/:*?"<>|\u0000-\u001f]/.test(safeFileName(s))));

// ── htmlRows：以「有害值 vs 良性值」輸出的標籤／屬性名序列相同，證明資料值沒有注入新標籤或新屬性 ──
/** 極簡 HTML tokenizer：回傳依序出現的標籤與屬性名（引號內的屬性值整段跳過）。 */
function tagSignature(html) {
    const sig = [];
    let i = 0;
    while (i < html.length) {
        if (html[i] !== '<') { i++; continue; }
        i++;
        const m = /^\/?[A-Za-z][A-Za-z0-9-]*/.exec(html.slice(i));
        if (!m) { sig.push('<?'); continue; }
        sig.push(m[0]);
        i += m[0].length;
        for (;;) {
            while (i < html.length && /\s/.test(html[i])) i++;
            if (i >= html.length) { sig.push('EOF'); break; }
            if (html[i] === '>') { i++; break; }
            if (html[i] === '/') { i++; continue; }
            const a = /^[^\s=>/]+/.exec(html.slice(i));
            if (!a) { i++; continue; }
            sig.push('@' + a[0].toLowerCase());
            i += a[0].length;
            while (i < html.length && /\s/.test(html[i])) i++;
            if (html[i] === '=') {
                i++;
                while (i < html.length && /\s/.test(html[i])) i++;
                if (html[i] === '"' || html[i] === "'") {
                    const q = html[i]; const end = html.indexOf(q, i + 1);
                    i = end < 0 ? html.length : end + 1;
                } else {
                    const v = /^[^\s>]*/.exec(html.slice(i)); i += v[0].length;
                }
            }
        }
    }
    return sig.join(' ');
}

const TEXT_FIELDS = ['recordId', 'reqId', 'id', 'date', 'period', 'className', 'subject', 'originalTeacher', 'substituteTeacher', 'swapTeacher',
    'initiatedByName', 'initiatedBy', 'adminOperatorName', 'approvedByName', 'docNumber', 'reason', 'leaveTypeName', 'leaveType', 'swapDate',
    'swapWeekday', 'swapPeriod', 'swapSubject', 'weekday', 'rejectNote', 'rejectedBy', 'batchId'];
const makeReq = (fill, shape) => {
    const r = { ...shape };
    for (const f of TEXT_FIELDS) r[f] = fill(f);
    r.createdAt = '2026-01-01T00:00:00Z'; r.approvedAt = '2026-01-02T00:00:00Z';
    return r;
};
const shapeArb = fc.record({
    requestType: fc.constantFrom('substitute', 'swap', 'multi_swap', undefined),
    status: fc.constantFrom('pending_swap_consent', 'pending_approval', 'approved', 'rejected', 'pending'),
    type: fc.constantFrom('調課', '代課', 'swap', undefined),
    isSelfSwap: fc.boolean(), isLegacy: fc.boolean(),
    initiatedByRole: fc.constantFrom('director', 'teacher', undefined),
    batchSize: fc.constantFrom(1, 2, 3),
});
const renderAll = (r, payloadFill, other) => {
    const q = (f) => payloadFill(f);
    const related = [makeReq(q, { ...r, reqId: 'other' })];
    related[0].reqId = 'other-' + other;
    return [
        rows.renderRecordRow(r, true, other),
        rows.renderPendingCard(r, 'incoming', rows.consentActions(r) + rows.approvalActions(r, other) + rows.mineActions(r), rows.impactMetaHtml(other), rows.renderConsentDetail(r)),
        rows.renderApprovalDetail(r, { leaveTypeName: other, reason: other }, { related }),
        rows.renderRecordDetail(r, { group: { state: 'ok', records: related, pending: [r], hiddenRecords: 0, hiddenPending: 0 }, consentNames: [other] }),
        rows.renderLogRow({ timestamp: '2026-01-01T00:00:00Z', actor: { name: other, role: 'teacher' }, action: other, targetType: other, targetId: other, details: JSON.stringify({ reason: other }) }),
    ].join('\n');
};
runProp('[HTML跳脫]／[XSS封堵] P4 htmlRows 全部 render：資料欄位換成有害值後，標籤與屬性名序列與良性值完全相同（零新增標籤／on* 屬性）', fc.property(
    shapeArb, hostileArb.filter(s => s.length > 0), (shape, evil) => {
        const good = renderAll(makeReq(() => 'xx', shape), () => 'xx', 'xx');
        const bad = renderAll(makeReq(() => evil, shape), () => evil, evil);
        return tagSignature(good) === tagSignature(bad) && !/<script/i.test(bad.replace(/&lt;script/gi, ''));
    }));

// 自證：tokenizer 對「未跳脫」的輸出確實會看出差異（避免 P4 永遠通過）
runProp('[HTML跳脫] P4 自證：tokenizer 能偵測未跳脫的屬性注入', fc.property(fc.constant(0), () =>
    tagSignature('<td title="a">x</td>') !== tagSignature('<td title="a" onmouseover="alert(1)">x</td>')
    && tagSignature('<td title="x" onmouseover=alert(1) y="">') !== tagSignature('<td title="xx">')), { numRuns: 1 });

// P6：靜態掃描 schoolDataService.js——每個 {...X.data(), key: X.id} 展開，id 鍵一定寫在資料展開「之後」
runProp('[HTML跳脫] P6 schoolDataService：所有 `...X.data()` 展開都是 { ...X.data(), <idKey>: X.id }（id 在後覆蓋資料欄位）', fc.property(fc.constant(0), () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/js/modules/v2/schoolDataService.js'), 'utf8');
    const objs = [...src.matchAll(/\{([^{}]*\.\.\.\s*(\w+)\.data\(\)[^{}]*)\}/g)];
    if (objs.length < 30) return false;     // 掃描器失效守門：目前有 40 餘處
    return objs.every(([, body, v]) => {
        const spreadAt = body.search(new RegExp(`\\.\\.\\.\\s*${v}\\.data\\(\\)`));
        const idAt = body.search(new RegExp(`\\w+\\s*:\\s*${v}\\.id\\b`));
        return idAt > spreadAt && spreadAt >= 0;
    });
}), { numRuns: 1 });

/* ════════════════════════════════════════════════════════════════
 * [safeUrl與批次]safeUrl／批次依賴
 * ════════════════════════════════════════════════════════════════ */
const CTRL = ['\t', '\n', '\r', ' ', '\u0000', '\u0001', '\u001f', '\v', '\f'];
const ctrlArb = fc.array(fc.constantFrom(...CTRL), { maxLength: 2 }).map(a => a.join(''));
const caseMix = (s) => fc.array(fc.boolean(), { minLength: s.length, maxLength: s.length }).map(bs => [...s].map((c, i) => bs[i] ? c.toUpperCase() : c).join(''));
/** 危險協定：在協定名稱各字元之間、前後塞控制字元，大小寫混用。 */
const dangerousArb = fc.constantFrom('javascript', 'data', 'vbscript').chain(proto =>
    fc.tuple(caseMix(proto), ctrlArb, fc.array(ctrlArb, { minLength: proto.length, maxLength: proto.length }), fc.string({ maxLength: 8 })).map(([p, lead, gaps, tail]) =>
        lead + [...p].map((c, i) => c + gaps[i]).join('') + ':' + tail));

runProp('[safeUrl與批次] P1 safeUrl：夾控制字元／大小寫混用的 javascript:／data:／vbscript: 一律回傳 "#"', fc.property(dangerousArb, (u) => safeUrl(u) === '#'));

// 合法輸入：http(s)／mailto／blob 與「以字母數字或單一斜線開頭」的相對路徑
const segArb = fc.stringMatching(/^[A-Za-z0-9._~-]{1,8}$/);
const okUrlArb = fc.oneof(
    fc.tuple(fc.constantFrom('http', 'https', 'HTTPS'), segArb, segArb).map(([p, h, q]) => `${p}://${h}.example/${q}?a=1&b="2"`),
    fc.tuple(segArb, segArb).map(([a, b]) => `${a}/${b}.pdf`),
    fc.tuple(segArb, segArb).map(([a, b]) => `/${a}/${b}`),
    fc.tuple(fc.constantFrom('mailto:', 'blob:https://'), segArb).map(([p, a]) => `${p}${a}@x.test`),
    fc.constantFrom('#frag', '', './a/b', '../a', '?q=1'),
);
// 以斜線或反斜線開頭的輸入（前後可夾控制字元）：只允許解析後仍與基底同源者
const slashLeadArb = fc.tuple(ctrlArb, fc.array(fc.constantFrom('/', '\\'), { minLength: 1, maxLength: 3 }), ctrlArb, segArb)
    .map(([lead, sl, mid, host]) => `${lead}${sl.join('')}${mid}${host}.example/x`);
runProp('[safeUrl與批次] P1 safeUrl：非 "#" 的輸出還原後，屬白名單協定，或以 WHATWG URL 解析後與基底同源', fc.property(
    fc.oneof(okUrlArb, dangerousArb, hostileArb.map(s => 'a' + s), slashLeadArb),
    (u) => {
        const out = safeUrl(u);
        if (out === '#') return true;
        const raw = unescapeHtml(out);
        const probe = raw.replace(/[\x00-\x20]/g, '');
        if (/^(https?:|blob:|mailto:)/i.test(probe)) return true;
        return new URL(raw, 'https://app.invalid/').origin === 'https://app.invalid';
    }));
runProp('[safeUrl與批次] safeUrl 放行合法輸入：http(s)（含大寫協定）、mailto、blob 與相對路徑的輸出不是 "#" 且還原後等於輸入', fc.property(okUrlArb, (u) =>
    safeUrl(u) !== '#' && unescapeHtml(safeUrl(u)) === u.trim()));
runProp('[safeUrl與批次] safeUrl 手算例子（放行正常網址與相對路徑、輸出已跳脫）', fc.property(fc.constant(0), () =>
    safeUrl('https://a.b/c?d="e') === 'https://a.b/c?d=&quot;e' && safeUrl('./a/b.pdf') === './a/b.pdf'
    && safeUrl('java\tscript:alert(1)') === '#' && safeUrl('JaVa\u0000script:alert(1)') === '#'), { numRuns: 1 });
runProp('[safeUrl與批次] safeUrl 手算例子（雙斜線與反斜線開頭的網址不放行，單斜線路徑照常放行）', fc.property(fc.constant(0), () =>
    safeUrl('//a.example/x') === '#' && safeUrl('/\\a.example/x') === '#' && safeUrl('\\\\a.example/x') === '#'
    && safeUrl('\\/a.example/x') === '#' && safeUrl('/\t/a.example/x') === '#' && safeUrl('/a/b.pdf') === '/a/b.pdf'), { numRuns: 1 });

// P3 checkBatchWithdrawable 忽略 isSelfSwap：加入任意自我調課紀錄不改變結論
const reqArb = fc.record({
    reqId: fc.constantFrom('r1', 'r2', 'r3'), status: fc.constantFrom('pending_swap_consent', 'pending_approval', 'approved', 'rejected'),
    initiatedBy: fc.constant('t1'), batchId: fc.constant('100'),
});
const recArb = fc.record({ recordId: fc.constantFrom('c1', 'c2', 'c3'), initiatedBy: fc.constant('t1'), batchId: fc.constant('100'), isSelfSwap: fc.boolean() });
runProp('[safeUrl與批次] P3 checkBatchWithdrawable：加入任意自我調課紀錄不改變結果；有非自我調課的核准成立紀錄才擋撤回', fc.property(
    fc.uniqueArray(reqArb, { maxLength: 4, selector: r => r.reqId }), fc.uniqueArray(recArb, { maxLength: 4, selector: r => r.recordId }), fc.array(recArb.map(r => ({ ...r, recordId: 'self-' + r.recordId, isSelfSwap: true })), { maxLength: 3 }),
    (reqs, recs, selfRecs) => {
        const anchor = { reqId: 'anchor', status: 'pending_approval', initiatedBy: 't1', batchId: '100' };
        const requests = [anchor, ...reqs.filter(r => r.reqId !== 'anchor')];
        const base = checkBatchWithdrawable(anchor, requests, recs);
        const withSelf = checkBatchWithdrawable(anchor, requests, [...recs, ...selfRecs]);
        const approvedOthers = requests.some(r => r.reqId !== 'anchor' && r.status === 'approved') || recs.some(r => !r.isSelfSwap);
        return same(base, withSelf) && (base.ok === !approvedOthers);
    }));

// P2 rollbackBatchRequests
const outcomeArb = fc.constantFrom('ok', 'ok', 'notfound', 'error');

/** P2a 獨立模型：依「由後往前、已被連帶撤回者不再呼叫」重演，回傳預期的呼叫序列、已撤回集合與失敗數。 */
function modelRollback(ids, outcomeOf, cascadeOf) {
    const gone = new Set();
    const calls = [];
    let failed = 0;
    for (const id of [...ids].reverse()) {
        if (gone.has(id)) continue;
        calls.push(id);
        const o = outcomeOf(id);
        if (o === 'ok') { gone.add(id); cascadeOf(id).forEach(c => gone.add(c)); }
        else if (o === 'notfound') gone.add(id);
        else failed++;
    }
    return { calls, gone, failed };
}

// P2a：限定 reqId 互異（可混入無 reqId 的自我調課物件）
await runPropAsync('[safeUrl與批次] P2a rollbackBatchRequests：0 ≤ undone、failed ≤ 不重複 reqId 數；undone 精確等於「成功、找不到、或出現在成功呼叫 cascaded」的本次 reqId 數（外部 id 不計）；無 reqId 者不呼叫', fc.asyncProperty(
    fc.integer({ min: 0, max: 5 }), fc.integer({ min: 0, max: 2 }), fc.array(outcomeArb, { minLength: 6, maxLength: 6 }), fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
    fc.array(fc.integer({ min: 0, max: 4 }), { maxLength: 3 }), fc.boolean(),
    async (nCreated, nSelf, outcomes, cascadeFlags, cascadeIdx, selfFirst) => {
        const reqItems = [];
        for (let i = 0; i < nCreated; i++) reqItems.push({ reqId: `req${i}` });
        const selfItems = [];
        for (let i = 0; i < nSelf; i++) selfItems.push({ recordId: `self${i}` });   // 自我調課直接成立，沒有 reqId
        const created = selfFirst ? [...selfItems, ...reqItems] : [...reqItems, ...selfItems];
        const ids = reqItems.map(c => c.reqId);
        const outcomeOf = (id) => outcomes[Number(id.slice(3))] || 'ok';
        const cascadeOf = (id) => (cascadeFlags[Number(id.slice(3))] ? ['external-1', 'external-2', ...cascadeIdx.map(i => `req${i}`)] : []);
        const called = [];
        const cancelFn = async (id) => {
            called.push(id);
            const o = outcomeOf(id);
            if (o === 'notfound') throw new Error('找不到此請求');
            if (o === 'error') throw new Error('其他錯誤');
            return { cascaded: cascadeOf(id) };
        };
        const res = await rollbackBatchRequests(created, cancelFn);
        const m = modelRollback(ids, outcomeOf, cascadeOf);
        const wantUndone = ids.filter(id => m.gone.has(id)).length;
        return res.undone >= 0 && res.failed >= 0 && res.undone <= ids.length && res.failed <= ids.length
            && res.undone === wantUndone && res.failed === m.failed
            && same(called, m.calls) && called.every(id => ids.includes(id));
    }));

// P2b：標準批次取消模型（不重複 reqId、各筆結果一致）
await runPropAsync('[safeUrl與批次] P2b rollbackBatchRequests（標準批次模型）：undone + failed === 不重複 reqId 數，且各自吻合模型計數；無 reqId 項目不觸發 cancelFn', fc.asyncProperty(
    fc.integer({ min: 0, max: 6 }), fc.integer({ min: 0, max: 3 }),
    fc.array(fc.constantFrom('ok', 'not_found', 'error'), { minLength: 6, maxLength: 6 }),
    fc.array(fc.boolean(), { minLength: 36, maxLength: 36 }), fc.integer({ min: 0, max: 2 }),
    async (n, nSelf, term, mask, nExt) => {
        const ids = Array.from({ length: n }, (_, i) => `q${i}`);
        const created = [...ids.map(reqId => ({ reqId })), ...Array.from({ length: nSelf }, (_, i) => ({ recordId: `s${i}` }))];
        // 處理順序為由後往前：呼叫 q(i) 時，「尚待處理」的同批 id 即索引小於 i 者；cascaded 只挑其中非 error 者
        const termOf = (id) => term[Number(id.slice(1))];
        const cascadeOf = (id) => {
            const i = Number(id.slice(1));
            const picked = [];
            for (let j = 0; j < i; j++) if (mask[i * 6 + j] && termOf(`q${j}`) !== 'error') picked.push(`q${j}`);
            for (let e = 0; e < nExt; e++) picked.push(`ext-${e}`);
            return picked;
        };
        const called = [];
        const cancelFn = async (id) => {
            called.push(id);
            const t = termOf(id);
            if (t === 'not_found') throw new Error('找不到此請求');
            if (t === 'error') throw new Error('其他錯誤');
            return { cascaded: cascadeOf(id) };
        };
        const res = await rollbackBatchRequests(created, cancelFn);
        const nErr = ids.filter(id => termOf(id) === 'error').length;
        return res.undone + res.failed === ids.length
            && res.failed === nErr && res.undone === ids.length - nErr
            && called.every(id => ids.includes(id)) && new Set(called).size === called.length;
    }));

/* ════════════════════════════════════════════════════════════════
 * [案件文字]案件文字規則：前端預檢 vs. 從 firestore.rules 解析出來的獨立 oracle
 * ════════════════════════════════════════════════════════════════ */
// 欄位清單與預設值直接從 firestore.rules 的 hasSafeCaseText 本文解析，不依賴 caseTextRule.js 的常數
const rulesSrc = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
const fnBody = /function hasSafeCaseText\(d\) \{([\s\S]*?)\n    \}/.exec(rulesSrc)[1];
const RULE_FIELDS = [...fnBody.matchAll(/string\(d\.get\('(\w+)', ([^)]*)\)\)/g)].map(m => [m[1], m[2] === "''" ? '' : m[2] === '0' ? 0 : m[2] === 'false' ? false : (() => { throw new Error('unknown default ' + m[2]); })()]);
const ruleStr = (v) => { if (v === null) return 'null'; if (typeof v === 'object') return undefined; return String(v); };
/** rules：map／list 與字串串接＝求值錯誤＝拒絕；總長（字元數）<=1000；不得含 < > "。 */
function rulesAccept(d) {
    const parts = [];
    for (const [f, dflt] of RULE_FIELDS) {
        const v = Object.prototype.hasOwnProperty.call(d, f) && d[f] !== undefined ? d[f] : dflt;
        const s = ruleStr(v);
        if (s === undefined) return false;
        parts.push(s);
    }
    const all = parts.join('|');
    return Array.from(all).length <= 1000 && /^[^<>"]*$/.test(all);
}
const frontAccept = (d) => { try { assertRuleSafeCaseText(d); return true; } catch (_) { return false; } };

const badStrings = ['<', '>', '"', 'a<b', 'x>y', 'say "hi"'];
const valArb = (kind) => fc.oneof(
    { weight: 6, arbitrary: fc.constantFrom('701', '數學', '2026-11-12', 'abc') },
    { weight: 1, arbitrary: fc.constant('x'.repeat(1001)) }, { weight: 1, arbitrary: fc.constant('😀'.repeat(500)) }, { weight: 1, arbitrary: fc.constant('😀'.repeat(501)) },
    { weight: 1, arbitrary: fc.constantFrom(...badStrings) },
    { weight: 1, arbitrary: fc.constantFrom(null, 5, 0, true, false, -3) }, { weight: 1, arbitrary: fc.integer({ min: -9007199254740991, max: 9007199254740991 }) },
    { weight: 1, arbitrary: fc.constantFrom({}, [], { a: 1 }, ['x']) },
);

runProp('[案件文字] 前端 assertRuleSafeCaseText 與 rules oracle：前端放行 ⇒ rules 放行；oracle 拒絕 ⇒ 前端拒絕；僅在 UTF-16 長度 >1000 ≥ 字元數時前端更嚴', fc.property(fc.dictionary(fc.constantFrom(...RULE_FIELDS.map(f => f[0]), 'leaveType', 'extra'), valArb(), { maxKeys: 8 }), (d) => {
    const front = frontAccept(d);
    const rules = rulesAccept(d);
    if (front && !rules) return false;
    if (!front && rules) {
        // 前端更嚴只允許因 UTF-16 長度：所有欄位型別皆可串接，且串接結果的 .length 超過 1000
        return caseTextString(d).length > CASE_TEXT_MAX_LENGTH;
    }
    return true;
}));
runProp('[案件文字] 欄位清單與順序：caseTextString 的串接項數等於 rules hasSafeCaseText 解析出的欄位數', fc.property(fc.constant(0), () =>
    RULE_FIELDS.length >= 25 && caseTextString({}).split('|').length === RULE_FIELDS.length), { numRuns: 1 });
// 長度邊界：null 在 rules 以 'null'（4 字元）計入總長；缺欄預設值各為 ''／0／false
runProp('[案件文字] 長度邊界：填充字元數在上限附近、並搭配 0–3 個 null 欄位時，前端與 rules oracle 判定一致（無 emoji，UTF-16 長度＝字元數）', fc.property(
    fc.integer({ min: -12, max: 12 }), fc.integer({ min: 0, max: 3 }), (delta, nNull) => {
        const d = {};
        ['subject', 'domain', 'swapDomain'].slice(0, nNull).forEach(f => { d[f] = null; });
        const base = caseTextString(d).length;     // className 欄位尚為空時的總長
        d.className = 'x'.repeat(Math.max(0, CASE_TEXT_MAX_LENGTH - base + delta));
        return frontAccept(d) === rulesAccept(d);
    }), { numRuns: 100 });

// 手算例子：{className:'7"1'} 含 " → 拒；{ className:'701' } → 放行；1001 個 x 的班級 → 拒
runProp('[案件文字] 手算例子', fc.property(fc.constant(0), () =>
    frontAccept({ className: '701' }) && !frontAccept({ className: '7"1' }) && !frontAccept({ className: 'x'.repeat(1001) })
    && !frontAccept({ className: { a: 1 } }) && frontAccept({ batchSize: 3, isMultiSwap: true }) && !frontAccept({ subject: '<b>' })), { numRuns: 1 });

// ═══════════════ [檔名校名]：課表檔名擷取學校名稱 ═══════════════
// 產生器只用不含學校關鍵字、不含分隔符號的字（天干），oracle 因此可自行組出「應得的學校名稱」。
const SCHOOL_KW = ['國民中學', '國民小學', '國中', '國小', '中學', '高中', '高職'];
const nameBaseArb = fc.array(fc.constantFrom(...'甲乙丙丁戊己庚辛壬癸'.split('')), { minLength: 1, maxLength: 4 }).map((a) => a.join(''));
const schoolArb = fc.tuple(fc.constantFrom('', '縣立', '市立', '私立', '國立'), nameBaseArb, fc.constantFrom(...SCHOOL_KW))
    .map(([p, b, k]) => p + b + k);
const extArb = fc.constantFrom('.xls', '.xlsx', '.csv', '.XLS', '.XlsX', '.CSV');
const sepArb = fc.constantFrom('-', '_', ' ', '--', '_ ');
const yearArb = fc.integer({ min: 100, max: 130 }).map((n) => `${n}學年度`);
const stampArb = fc.integer({ min: 0, max: 99999999 }).map((n) => String(n).padStart(8, '0'));

runProp('[檔名校名] P1 「學年度-學校-課表-時間」格式：取回學校名稱（含各種副檔名大小寫與分隔符號）',
    fc.property(yearArb, schoolArb, stampArb, sepArb, sepArb, extArb, (y, school, t, s1, s2, ext) =>
        extractSchoolNameFromFileName(`${y}${s1}${school}${s2}課表${s2}${t}${ext}`) === school));

runProp('[檔名校名] P2 學校名稱在檔名最前或最後、緊接副檔名時，副檔名不得混進結果',
    fc.property(schoolArb, extArb, sepArb, fc.boolean(), (school, ext, sep, front) =>
        extractSchoolNameFromFileName(front ? `${school}${sep}課表${ext}` : `課表${sep}${school}${ext}`) === school));

runProp('[檔名校名] P3 七個學校關鍵字各自都能辨識（不漏關鍵字）',
    fc.property(fc.constantFrom(...SCHOOL_KW), nameBaseArb, extArb, (k, b, ext) =>
        extractSchoolNameFromFileName(`課表_${b}${k}${ext}`) === b + k));

runProp('[檔名校名] P4 檔名完全不含學校關鍵字 ⇒ 空字串',
    fc.property(yearArb, nameBaseArb, stampArb, sepArb, extArb, (y, b, t, sep, ext) =>
        extractSchoolNameFromFileName(`${y}${sep}${b}${sep}課表${sep}${t}${ext}`) === ''));

runProp('[檔名校名] P5 任意字串：結果必為「去副檔名後檔名」的子字串、無前後空白；非空時必含學校關鍵字',
    fc.property(fc.string({ maxLength: 40 }), (name) => {
        const r = extractSchoolNameFromFileName(name);
        const base = name.replace(/\.(xls|xlsx|csv)$/i, '');
        return base.includes(r) && r === r.trim() && (r === '' || SCHOOL_KW.some((k) => r.includes(k)));
    }));

// 多校名檔名：第一個含學校關鍵字的分段勝出。第一段是「國小」、第二段是其他關鍵字時，
// 若清單少了「國小」，回傳值會變成第二段（迴圈判斷不能被後備 regex 蓋過去）。
const otherKwArb = fc.constantFrom('國民中學', '國中', '中學', '高中', '高職');
runProp('[檔名校名] P6 檔名含兩個學校名（第一段為國小）：取第一個學校，不被第二段搶走',
    fc.property(fc.constantFrom('', '縣立', '市立', '私立', '國立'), nameBaseArb, nameBaseArb, otherKwArb, sepArb, extArb,
        (p, b1, b2, k2, sep, ext) =>
            extractSchoolNameFromFileName(`${p}${b1}國小${sep}${b2}${k2}${ext}`) === p + b1 + '國小'));

// 學校名稱後面緊接非關鍵字的字（附幼、分校…）：分段本身含關鍵字就整段回傳；
// 若迴圈改成只認「以關鍵字開頭」，會落到後備 regex 而被截在關鍵字處。
runProp('[檔名校名] P7 學校名稱後接附設單位（附幼、分校）：整段原樣回傳',
    fc.property(schoolArb, fc.constantFrom('附幼', '分校', '附設幼兒園'), sepArb, extArb,
        (school, tail, sep, ext) =>
            extractSchoolNameFromFileName(`${school}${tail}${sep}課表${ext}`) === school + tail));

runProp('[檔名校名] 多校名與附設單位手算例子', fc.property(fc.constant(0), () =>
    extractSchoolNameFromFileName('甲國小-乙國中.xls') === '甲國小'
    && extractSchoolNameFromFileName('甲國小附幼.xls') === '甲國小附幼'
    && extractSchoolNameFromFileName('甲國小-國中課表.xls') === '甲國小'), { numRuns: 1 });

runProp('[檔名校名] 手算例子（四種常見檔名格式）', fc.property(fc.constant(0), () =>
    extractSchoolNameFromFileName('114學年度-縣立測試國中-課表-20260311161643.xlsx') === '縣立測試國中'
    && extractSchoolNameFromFileName('XX國中_課表.xls') === 'XX國中'
    && extractSchoolNameFromFileName('XX國民中學_課表.csv') === 'XX國民中學'
    && extractSchoolNameFromFileName('課表_XX國中') === 'XX國中'
    && extractSchoolNameFromFileName('課表.xlsx') === ''), { numRuns: 1 });

finish();
