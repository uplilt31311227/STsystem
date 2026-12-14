/**
 * 課表狀態區錯誤顯示的離線回歸測試（純 node）
 * 執行：node test/test-schedule-status-error.mjs
 *
 * 抽出 app.js 真實方法，搭配還原 index.html 課表狀態區結構的假 DOM 實跑：
 *   - showError 不移除狀態區內任何既有子節點，錯誤文字只走 textContent
 *   - 錯誤之後再更新課表狀態（匯入、編輯器）不丟例外，標頭、計數、衝突、略過列都恢復
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = fs.readFileSync(path.join(ROOT, 'src/js/app.js'), 'utf8').replace(/\r\n/g, '\n');
const { esc } = await import(pathToFileURL(path.join(ROOT, 'src/js/modules/htmlEscape.js')).href);
let passed = 0, failed = 0;
function check(name, cond, detail = '') {
    if (cond) passed++; else failed++;
    process.stdout.write(`${cond ? '✓' : '✗'} ${name}${cond ? '' : `  ${detail}`}\n`);
}

function extractMethod(name) {
    const m = new RegExp(`^    (async )?${name}\\(([^)]*)\\) \\{$`, 'm').exec(app);
    if (!m) throw new Error(`找不到方法 ${name}`);
    let depth = 0, i = m.index + m[0].length - 1; const start = i;
    for (; i < app.length; i++) { if (app[i] === '{') depth++; else if (app[i] === '}') { depth--; if (depth === 0) break; } }
    return { args: m[2], body: app.slice(start, i + 1) };
}

// ---- 最小假 DOM ----
class El {
    constructor(tag, { id = '', cls = '', text = '' } = {}) {
        this.tag = tag; this.id = id; this.children = []; this.parent = null; this._text = text; this.innerHTML = '';
        this.cl = new Set(cls.split(/\s+/).filter(Boolean));
        const self = this;
        this.classList = {
            add: (...c) => c.forEach(x => self.cl.add(x)), remove: (...c) => c.forEach(x => self.cl.delete(x)),
            contains: (c) => self.cl.has(c),
        };
    }
    get className() { return [...this.cl].join(' '); }
    set className(v) { this.cl = new Set(String(v).split(/\s+/).filter(Boolean)); }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v); }
    appendChild(c) { c.parent = this; this.children.push(c); return c; }
    all() { return this.children.flatMap(c => [c, ...c.all()]); }
    querySelector(sel) {
        const test = sel.startsWith('.') ? (e) => e.cl.has(sel.slice(1)) : (e) => e.tag === sel;
        return this.all().find(test) || null;
    }
    has(el) { return this.all().includes(el); }
}
function buildDom() {
    const box = new El('div', { id: 'schedule-status', cls: 'status-box status-box-compact hidden' });
    const header = box.appendChild(new El('div', { cls: 'status-header' }));
    header.appendChild(new El('span', { cls: 'status-icon', text: '✓' }));
    header.appendChild(new El('span', { cls: 'status-text', text: '課表已載入' }));
    header.appendChild(new El('span', { id: 'schedule-last-import', cls: 'status-last-import' }));
    const det = box.appendChild(new El('div', { cls: 'status-details status-details-inline' }));
    for (const id of ['class-count', 'teacher-count', 'course-count']) det.appendChild(new El('strong', { id, text: '0' }));
    box.appendChild(new El('div', { id: 'schedule-conflicts', cls: 'hidden' }));
    box.appendChild(new El('div', { id: 'schedule-import-warnings', cls: 'schedule-import-warnings hidden' }));
    const editor = new El('div', { id: 'teacher-editor', cls: 'hidden' });
    const all = () => [box, ...box.all(), editor];
    const doc = {
        getElementById: (id) => all().find(e => e.id === id) || null,
        querySelector: (sel) => (sel === '#schedule-status .status-header' ? header : null),
        createElement: (tag) => new El(tag),
    };
    return { box, doc };
}

const METHODS = ['showError', 'clearScheduleStatusError', 'updateScheduleStatus', 'updateScheduleStatusFromData', 'checkScheduleConflicts', 'renderImportWarnings', 'renderLastImport'];
function makeApp(doc, data) {
    const ctx = {
        dataManager: { lastImport: null, getScheduleData: () => data.schedule, getTeachers: () => data.teachers, getClasses: () => data.classes },
        updateTeacherTable() {}, saveDataToStorage() {},
    };
    for (const n of METHODS) {
        const mm = extractMethod(n);
        ctx[n] = new Function('document', 'esc', 'formatLastImport', `return (function(${mm.args}) ${mm.body});`)(doc, esc, () => '最後匯入：測試').bind(ctx);
    }
    return ctx;
}

const course = (teacher, className, weekday, period) => ({ teacher, className, weekday, period, subject: '數學' });
const schedule = [course('甲', '701', '週一', '第一節'), course('甲', '702', '週一', '第一節'), course('乙', '701', '週二', '第二節')];
const parseResult = {
    classes: ['701', '702'], teachers: ['甲', '乙'], scheduleData: schedule,
    warnings: [{ row: 5, reason: '缺少節次', summary: '測試列' }],
};
const data = { schedule, teachers: [{ name: '甲' }, { name: '乙' }], classes: ['701', '702'] };

const STATIC_IDS = ['class-count', 'teacher-count', 'course-count', 'schedule-last-import', 'schedule-conflicts', 'schedule-import-warnings'];
const payload = '<img src=x onerror=1>';

// ---- 1. showError ----
{
    const { box, doc } = buildDom(); const a = makeApp(doc, data);
    const before = STATIC_IDS.map(id => doc.getElementById(id));
    a.showError(payload); a.showError(payload + '2');
    check('showError：加上 error、移除 hidden', box.cl.has('error') && !box.cl.has('hidden'));
    check('showError：標頭改為 ✗／錯誤', box.querySelector('.status-icon').textContent === '✗' && box.querySelector('.status-text').textContent === '錯誤');
    check('showError：6 個既有子節點全部仍在 DOM 且是同一個節點', STATIC_IDS.every((id, i) => doc.getElementById(id) === before[i] && before[i] && box.has(before[i])));
    check('showError：成功狀態區塊隱藏（計數區、衝突、略過列）', box.querySelector('.status-details-inline').cl.has('hidden') && doc.getElementById('schedule-conflicts').cl.has('hidden') && doc.getElementById('schedule-import-warnings').cl.has('hidden'));
    const errs = box.all().filter(e => e.id === 'schedule-error-details');
    check('showError：連呼兩次只建立 1 個錯誤容器', errs.length === 1, String(errs.length));
    check('showError：錯誤文字以 textContent 寫入、原字串保留', errs[0].querySelector('p').textContent === payload + '2');
    check('showError：沒有改動任何 innerHTML', box.all().every(e => e.innerHTML === ''));
}

// ---- 2. 錯誤後 updateScheduleStatus ----
{
    const { box, doc } = buildDom(); const a = makeApp(doc, data);
    a.showError(payload);
    let threw = null; try { a.updateScheduleStatus(parseResult); } catch (e) { threw = e; }
    check('錯誤後 updateScheduleStatus：0 例外', !threw, String(threw));
    check('錯誤後 updateScheduleStatus：error 與 hidden 移除、標頭恢復 ✓／課表已載入', !box.cl.has('error') && !box.cl.has('hidden') && box.querySelector('.status-icon').textContent === '✓' && box.querySelector('.status-text').textContent === '課表已載入');
    const err = doc.getElementById('schedule-error-details');
    check('錯誤容器隱藏且清空', err.cl.has('hidden') && err.querySelector('p').textContent === '');
    check('計數區恢復顯示，三項計數正確', !box.querySelector('.status-details-inline').cl.has('hidden') && doc.getElementById('class-count').textContent === '2' && doc.getElementById('teacher-count').textContent === '2' && doc.getElementById('course-count').textContent === '3');
    check('衝突區渲染並顯示', !doc.getElementById('schedule-conflicts').cl.has('hidden') && /衝突/.test(doc.getElementById('schedule-conflicts').innerHTML));
    check('略過列區渲染並顯示', !doc.getElementById('schedule-import-warnings').cl.has('hidden') && /略過 1 列/.test(doc.getElementById('schedule-import-warnings').innerHTML));
    check('最後匯入資訊更新', doc.getElementById('schedule-last-import').textContent === '最後匯入：測試');
}

// ---- 3. 錯誤後 updateScheduleStatusFromData ----
{
    const { box, doc } = buildDom(); const a = makeApp(doc, data);
    a.showError(payload);
    let threw = null; try { a.updateScheduleStatusFromData(); } catch (e) { threw = e; }
    check('錯誤後 updateScheduleStatusFromData：0 例外', !threw, String(threw));
    check('標頭與計數恢復', box.querySelector('.status-icon').textContent === '✓' && box.querySelector('.status-text').textContent === '課表已載入' && doc.getElementById('course-count').textContent === '3' && !box.cl.has('error'));
    check('衝突區更新、最後匯入節點仍在', /衝突/.test(doc.getElementById('schedule-conflicts').innerHTML) && !!doc.getElementById('schedule-last-import'));
}

// ---- 4. 結構：不再整塊覆寫 ----
{
    const body = extractMethod('showError').body;
    check('showError 內不使用 innerHTML', !/innerHTML/.test(body));
}

process.stdout.write(`\n${failed === 0 ? '全部通過' : '有失敗'}：通過 ${passed}、失敗 ${failed}\n`);
process.exit(failed === 0 ? 0 : 1);
