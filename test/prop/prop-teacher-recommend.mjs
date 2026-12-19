/**
 * 屬性測試：教師姓名、名冊合併、推薦、建立與匯入
 *
 * 對應歷史 bug（commit 短 hash 為修正該 bug 的提交）：
 *   [姓名比對]  姓名比對正規化、半天假不誤擋、全天請假排最後、重匯課表保留導師班與領域
 *   [教師防重]  新增教師與名冊匯入防重（姓名、Email）、同名解析三態
 *
 * normalizeTeacherName 冪等性的定義域（[姓名比對] / [姓名正規化]）：
 *   產生器字元限於小型 CJK 集合與 ' '、'　'、'​'、'﻿'、'A'；
 *   域外輸入不在本檔斷言範圍。
 *
 * 通過只代表「已測試未見失敗案例」，不代表已證明。
 * 執行：node test/prop/prop-teacher-recommend.mjs
 */
import { fc, runProp, runPropAsync, finish } from '../helpers/prop-harness.mjs';
import { normalizeTeacherName } from '../../src/js/modules/teacherName.js';
import { mergeTeacherAttributes } from '../../src/js/modules/teacherMerge.js';
import { RecommendationEngine } from '../../src/js/modules/recommendationEngine.js';
import * as mgr from '../../src/js/modules/v2/teacherAccountManager.js';
import { resolveTeacherIdByName } from '../../src/js/modules/v2/teacherIdentity.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const engine = new RecommendationEngine();
const origLog = console.log;
const quiet = (fn) => { console.log = () => {}; try { return fn(); } finally { console.log = origLog; } };

// ═══════════════ [姓名比對]姓名正規化 ═══════════════
const CJK_SET = ['王', '李', '小', '明', '華', '張'];
const domainChar = fc.constantFrom(...CJK_SET, ' ', '　', '​', '﻿', 'A');
const domainStr = fc.string({ unit: domainChar, maxLength: 8 });
const cjkStr = fc.string({ unit: fc.constantFrom(...CJK_SET), minLength: 1, maxLength: 6 });

runProp('[姓名比對] P1a normalizeTeacherName 冪等（定義域內）', fc.property(domainStr, (s) =>
    normalizeTeacherName(normalizeTeacherName(s)) === normalizeTeacherName(s)));

runProp('[姓名比對] P1b 任意位置插入零寬字元不改變結果', fc.property(
    domainStr, fc.nat({ max: 8 }), fc.constantFrom('​', '‌', '‍', '﻿'), (s, at, zw) => {
        const i = at % (s.length + 1);
        return normalizeTeacherName(s.slice(0, i) + zw + s.slice(i)) === normalizeTeacherName(s);
    }));

runProp('[姓名比對] P1c 兩個 CJK 字之間的空白（半形、全形、多個）不改變結果', fc.property(
    cjkStr, fc.array(fc.constantFrom('', ' ', '　', '  '), { minLength: 6, maxLength: 6 }), (s, gaps) => {
        const spaced = [...s].map((ch, i) => ch + (i < s.length - 1 ? gaps[i] : '')).join('');
        return normalizeTeacherName(spaced) === s;
    }));

runProp('[姓名比對] P1d 全形英數與前後空白等價於半形', fc.property(
    fc.string({ unit: fc.constantFrom('A', 'B', 'c', '1', '2'), minLength: 1, maxLength: 5 }), wsPad(), (s, pad) => {
        const full = [...s].map(ch => String.fromCharCode(ch.charCodeAt(0) + 0xFEE0)).join('');
        return normalizeTeacherName(`${pad}${full}${pad}`) === s;
    }));
function wsPad() { return fc.constantFrom('', ' ', '　', ' 　'); }

// ── mergeTeacherAttributes ──
const BASE = ['王大明', '李小華', '張三', '陳四', '趙五'];
const domArb = fc.subarray(['數學', '國文', '英文', '自然'], { minLength: 0 });
const oldArb = fc.array(fc.record({
    use: fc.boolean(), homeroomClass: fc.constantFrom('', '701', '802'), domains: domArb, partTime: fc.constantFrom(true, false, undefined), extra: fc.constantFrom('x', undefined),
}), { minLength: 5, maxLength: 5 });
const newArb = fc.array(fc.record({
    idx: fc.nat({ max: 4 }), pre: fc.constantFrom('', ' ', '　'), post: fc.constantFrom('', ' ', '　'),
    homeroomClass: fc.constantFrom('', '703', '801'), domains: domArb,
}), { maxLength: 6 });

runProp('[姓名比對] P2 mergeTeacherAttributes：輸出姓名集合與順序＝新名冊；比對到者保留導師班與領域；不修改輸入', fc.property(
    oldArb, newArb, (oldCfg, newCfg) => {
        const oldT = oldCfg.map((o, i) => (o.use ? { name: BASE[i], homeroomClass: o.homeroomClass, domains: o.domains, partTime: o.partTime, legacy: o.extra } : null)).filter(Boolean);
        const newT = newCfg.map(n => ({ name: `${n.pre}${BASE[n.idx]}${n.post}`, homeroomClass: n.homeroomClass, domains: n.domains, tag: n.idx }));
        const snap = JSON.stringify([oldT, newT]);
        const out = mergeTeacherAttributes(oldT, newT);
        if (JSON.stringify([oldT, newT]) !== snap) return false;
        if (out.length !== newT.length || !out.every((o, i) => o.name === newT[i].name)) return false;
        return out.every((o, i) => {
            const old = oldT.find(t => normalizeTeacherName(t.name) === normalizeTeacherName(newT[i].name));
            if (!old) return same(o, { ...newT[i], domains: [...newT[i].domains] });
            const wantDomains = [...newT[i].domains, ...old.domains.filter(d => !newT[i].domains.includes(d))];
            return o.homeroomClass === (newT[i].homeroomClass || old.homeroomClass)
                && same(o.domains, wantDomains)
                && (old.partTime ? o.partTime === true : o.partTime === undefined)
                && !('legacy' in o) && o.tag === newT[i].tag;
        });
    }));

// ── isFullDayLeave / collectLeavePeriods / getRecommendations ──
const WD = '週三', DATE = '2026-11-18';
const P = ['第一節', '第二節', '第三節', '第四節'];
const T6 = ['T0', 'T1', 'T2', 'T3', 'T4', 'T5'];

runProp('[姓名比對] P3 isFullDayLeave：當天至少 2 節且每節都請假才為真；半天假、單節、沒課皆為假', fc.property(
    fc.subarray(P, { minLength: 0 }), fc.subarray(P, { minLength: 0 }), (taughtP, leaveP) => {
        const sched = taughtP.map(p => ({ weekday: WD, period: p, className: 'C1', teacher: 'T0' }))
            .concat([{ weekday: '週一', period: '第一節', className: 'C1', teacher: 'T0' }]);   // 他日的課不影響
        const got = engine.isFullDayLeave(sched, 'T0', WD, leaveP);
        const want = taughtP.length >= 2 && taughtP.every(p => leaveP.includes(p));
        return got === want;
    }));

const leaveRecArb = fc.record({
    o: fc.nat({ max: 5 }), period: fc.constantFrom(...P), type: fc.constantFrom('代課', '調課'),
    status: fc.constantFrom(undefined, 'approved', 'rejected', 'pending_approval'), isSelfSwap: fc.constantFrom(true, false, undefined),
    date: fc.constantFrom(DATE, '2026-11-19'),
});
runProp('[姓名比對] P3b collectLeavePeriods：只含當日、非駁回、非調課的請假，節次去重並依節次順序', fc.property(
    fc.array(leaveRecArb, { maxLength: 10 }), (recs) => {
        const records = recs.map((r, i) => ({ id: `r${i}`, date: r.date, period: r.period, type: r.type, status: r.status,
            isSelfSwap: r.isSelfSwap, originalTeacher: T6[r.o], substituteTeacher: 'S' }));
        const got = engine.collectLeavePeriods(records, DATE);
        return T6.every(t => {
            const want = P.filter(p => records.some(r => r.originalTeacher === t && r.date === DATE && r.period === p
                && r.status !== 'rejected' && r.type !== '調課' && !r.isSelfSwap));
            return same(got.get(t) || [], want);
        });
    }));

const recoCaseArb = fc.record({
    courses: fc.array(fc.record({ t: fc.nat({ max: 5 }), period: fc.constantFrom(...P) }), { maxLength: 16 }),
    rosterMask: fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
    partTime: fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
    leaves: fc.array(leaveRecArb, { maxLength: 8 }),
    assigns: fc.array(fc.record({ period: fc.constantFrom(...P), sub: fc.nat({ max: 5 }) }), { maxLength: 3 }),
    target: fc.record({ period: fc.constantFrom(...P), orig: fc.nat({ max: 5 }) }),
});

runProp('[姓名比對] P4 getRecommendations：候選＝非原任課、該節沒課、當日該節未被指派者；全天請假者排在所有非全天者之後', fc.property(
    recoCaseArb, (cs) => {
        const schedule = cs.courses.map(c => ({ weekday: WD, period: c.period, className: 'C1', teacher: T6[c.t], subject: '數學', domain: '數學' }));
        const teachers = T6.map((t, i) => (cs.rosterMask[i] ? { name: t, domains: [], homeroomClass: '', partTime: cs.partTime[i] } : null)).filter(Boolean);
        const leaveRecs = cs.leaves.filter(l => l.type === '代課' || l.type === '調課').map((l, i) => ({
            id: `l${i}`, date: l.date, period: l.period, type: '代課', status: l.status, isSelfSwap: l.isSelfSwap,
            originalTeacher: T6[l.o], substituteTeacher: 'X', className: 'C9',
        }));
        const assignRecs = cs.assigns.map((a, i) => ({ id: `a${i}`, date: DATE, period: a.period, type: '代課', originalTeacher: 'Z', substituteTeacher: T6[a.sub], className: 'C9' }));
        const records = [...leaveRecs, ...assignRecs];
        const target = { weekday: WD, period: cs.target.period, className: 'C1', domain: '數學', subject: '數學', originalTeacher: T6[cs.target.orig] };
        const out = quiet(() => engine.getRecommendations(target, schedule, teachers, DATE, records));
        const names = out.map(r => r.teacher.name);
        // 候選＝名冊 ∪ 課表出現者
        const pool = new Set([...teachers.map(t => t.name), ...schedule.map(c => c.teacher)]);
        const expected = [...pool].filter(n => n !== target.originalTeacher
            && !schedule.some(c => c.teacher === n && c.period === target.period)
            && !assignRecs.concat(leaveRecs).some(r => r.date === DATE && r.period === target.period && r.substituteTeacher === n));
        if (new Set(names).size !== names.length || !same([...names].sort(), expected.sort())) return false;
        // 全天請假：當天至少 2 節且每節都有自己的（非駁回）請假紀錄
        const isFull = (n) => {
            const taught = new Set(schedule.filter(c => c.teacher === n).map(c => c.period));
            const leave = new Set(records.filter(r => r.originalTeacher === n && r.date === DATE && r.status !== 'rejected' && r.type !== '調課' && !r.isSelfSwap).map(r => r.period));
            return taught.size >= 2 && [...taught].every(p => leave.has(p));
        };
        if (!out.every(r => !!r.onLeaveFullDay === isFull(r.teacher.name))) return false;
        let seenFull = false;
        for (const r of out) { if (r.onLeaveFullDay) seenFull = true; else if (seenFull) return false; }
        return true;
    }));

// ═══════════════ [教師防重]建立、匯入、同名解析 ═══════════════
function makeSvc(initial = []) {
    let seq = 1;
    const store = new Map(initial.map(t => [t.teacherId, { ...t }]));
    const calls = { create: 0, update: 0 };
    return {
        store, calls,
        async listTeachers() { return [...store.values()].map(t => ({ ...t })); },
        async listTeachersFromServer() { return [...store.values()].map(t => ({ ...t })); },
        async getTeacher(id) { const t = store.get(id); return t ? { ...t } : null; },
        async createTeacher({ name, email = null, domains = [], homeroomClass = '', role = 'teacher' }) {
            calls.create++;
            const rec = { teacherId: `t${seq++}`, name, email: email ? email.toLowerCase().trim() : null, domains, homeroomClass, role };
            store.set(rec.teacherId, rec); return { ...rec };
        },
        async updateTeacher(id, patch) { calls.update++; const cur = { ...store.get(id), ...patch }; store.set(id, cur); return { ...cur }; },
        async deleteTeacher(id) { store.delete(id); },
    };
}
const noopLogger = { async log() {} };
async function withSvc(svc, fn) {
    const prev = { ...mgr.__testHooks };
    mgr.__testHooks.dataSvc = svc; mgr.__testHooks.logger = noopLogger;
    try { return await fn(); } finally { Object.assign(mgr.__testHooks, prev); }
}

const NAMES = ['王小明', '李華', '張三'];
const nameVariantArb = fc.record({ i: fc.nat({ max: 2 }), pre: fc.constantFrom('', ' ', '　'), post: fc.constantFrom('', ' ', '　'), mid: fc.boolean() })
    .map(({ i, pre, post, mid }) => {
        const n = NAMES[i];
        return { key: n, text: `${pre}${mid ? [...n].join(' ') : n}${post}` };
    });
const emailArb = fc.constantFrom(null, undefined, '', 'a@x.tw', 'A@x.tw', ' a@x.tw ', 'b@x.tw', 'B@X.TW');
const stripWs = (s) => String(s).replace(/[\s　]/g, '');

await runPropAsync('[教師防重] P1 createTeacher：已存集合姓名互異、Email 互異；重複一律丟錯且不寫入（模型對照）',
    fc.asyncProperty(fc.array(fc.record({ n: nameVariantArb, email: emailArb }), { maxLength: 15 }), async (calls) => {
        const svc = makeSvc();
        return withSvc(svc, async () => {
            for (const c of calls) {
                const before = svc.store.size;
                const dupName = [...svc.store.values()].some(t => stripWs(t.name) === c.n.key);
                const em = c.email ? String(c.email).toLowerCase().trim() : null;
                const dupEmail = !!em && [...svc.store.values()].some(t => (t.email || '').toLowerCase() === em);
                let threw = false;
                try { await mgr.createTeacher({ name: c.n.text, email: c.email }); } catch { threw = true; }
                if (threw !== (dupName || dupEmail)) return false;
                if (svc.store.size !== before + (threw ? 0 : 1)) return false;
            }
            const all = [...svc.store.values()];
            const nm = all.map(t => stripWs(t.name));
            const ems = all.map(t => (t.email || '').toLowerCase()).filter(Boolean);
            return new Set(nm).size === nm.length && new Set(ems).size === ems.length;
        });
    }));

const rowArb = fc.record({
    n: fc.nat({ max: 5 }), email: fc.constantFrom('', 'a@x.tw', 'A@x.tw', 'b@x.tw', 'c@x.tw', 'd@x.tw'),
    role: fc.constantFrom('', '主任', '組長', '教師', 'teacher', '怪'), domains: fc.constantFrom('', '數學', '數學、國文', '國文;英文'),
    homeroom: fc.constantFrom('', '701', '802'),
});
const ROSTER_NAMES = ['王小明', '李華', '張三', '陳四', '趙五', '錢六'];
const toCsv = (rows) => rows.map(r => ({ 姓名: ROSTER_NAMES[r.n], Email: r.email, 角色: r.role, 領域: r.domains, 導師班: r.homeroom }));
// 產生器使檔內姓名不重複
const uniqueByName = (rows) => { const seen = new Set(); return rows.filter(r => (seen.has(r.n) ? false : (seen.add(r.n), true))); };
const existingArb = fc.array(fc.record({ n: fc.nat({ max: 5 }), email: fc.constantFrom(null, 'z@x.tw', 'y@x.tw'), role: fc.constantFrom('teacher', 'section_chief') }), { maxLength: 4 });
const buildExisting = (ex) => { const seen = new Set(); return ex.filter(e => (seen.has(e.n) ? false : (seen.add(e.n), true)))
    .map((e, i) => ({ teacherId: `e${i}`, name: ROSTER_NAMES[e.n], email: e.email, role: e.role, domains: [], homeroomClass: '' })); };
const names = (list) => list.map(x => x.name);

await runPropAsync('[教師防重] P2 importRosterCsv：dryRun 預覽與實際結果一致且不寫入；重跑冪等（created=0、updated=0）',
    fc.asyncProperty(fc.array(rowArb, { maxLength: 8 }).map(uniqueByName), existingArb, async (rowsCfg, ex) => {
        const rows = toCsv(rowsCfg);
        const existing = buildExisting(ex);
        // 另備一個同初始狀態的服務跑 dryRun
        const dry = makeSvc(existing);
        const dryRes = await withSvc(dry, () => mgr.importRosterCsv(rows, { dryRun: true }));
        if (dry.calls.create !== 0 || dry.calls.update !== 0) return false;
        const svc = makeSvc(existing);
        const first = await withSvc(svc, () => mgr.importRosterCsv(rows));
        const same4 = ['created', 'updated', 'skipped', 'errors'].every(k => same(names(dryRes[k]), names(first[k])));
        const second = await withSvc(svc, () => mgr.importRosterCsv(rows));
        return same4 && second.created.length === 0 && second.updated.length === 0
            && same(names(second.errors), names(first.errors));
    }));

const roster2Arb = fc.array(fc.record({
    n: fc.nat({ max: 3 }), pre: fc.constantFrom('', ' ', '　'), id: fc.option(fc.constantFrom('p', 'q', 'r', 's'), { nil: undefined }),
}), { maxLength: 6 });
runProp('[教師防重] P3 resolveTeacherIdByName：0 位→none、1 位→ok、≥2 位無選擇→ambiguous；選擇或優先者在候選內才採用',
    fc.property(roster2Arb, fc.nat({ max: 3 }), fc.constantFrom(null, 'p', 'q', 'z'), fc.constantFrom(null, 'p', 'r', 'z'), (cfg, who, chosen, prefer) => {
        const teachers = cfg.map((c, i) => ({ name: `${c.pre}${ROSTER_NAMES[c.n]}`, teacherId: c.id ? `${c.id}${i}` : undefined }));
        // teacherId 帶序號避免跨列重複；chosen/prefer 以前綴對應
        const cands = teachers.filter(t => t.teacherId && stripWs(t.name) === ROSTER_NAMES[who]);
        const pick = (pfx) => (pfx ? cands.find(c => c.teacherId.startsWith(pfx))?.teacherId ?? 'none-existing' : null);
        const chosenId = pick(chosen), preferId = pick(prefer);
        const r = resolveTeacherIdByName(teachers, `　${ROSTER_NAMES[who]} `, { chosenTeacherId: chosenId, preferTeacherId: preferId });
        if (cands.length === 0) return r.status === 'none';
        if (cands.length === 1) return r.status === 'ok' && r.teacherId === cands[0].teacherId;
        if (chosenId && cands.some(c => c.teacherId === chosenId)) return r.status === 'ok' && r.teacherId === chosenId;
        if (preferId && cands.some(c => c.teacherId === preferId)) return r.status === 'ok' && r.teacherId === preferId;
        return r.status === 'ambiguous' && r.candidates.length === cands.length;
    }));

finish();
