/**
 * 智慧推薦引擎模組
 *
 * 代課教師推薦邏輯：
 * 1. 候選名單 = 教師名單 ∪ 課表上出現的所有教師（只存在於課表、尚未加入名單者也會列出）
 * 2. 排除該時段有課、當日該節已被指派代/調課（含被調課移入）者，以及原任課教師 → 全部可代課教師
 * 3. 依以下優先順序排序（全部列出，不截斷）：
 *    - 優先度 1：同科目教師（課表上也教這一科，或任教領域欄填了這一科）
 *    - 優先度 2：該班導師
 *    - 優先度 3：同任課班級教師（課表上也有教這個班）
 *    - 優先度 4：其他空堂教師
 *    - 優先度 5：兼課教師（teacher.partTime === true，不論是否符合上述條件一律排最後）
 *
 * 同一優先度內，符合的條件越多越前面；再以「同領域」微調；同分者「本月已代節數」少者優先
 * （公平性 tie-break，不改分數、不會壓過上述任何一層），最後依姓名排序以保持穩定。
 */

import { PERIOD_ORDER, periodIndex } from './periods.js';
import { applySwapsToSchedule } from './slotOccupancy.js';
import { normalizeTeacherName } from './teacherName.js';

/**
 * 推薦引擎的診斷日誌開關（預設關閉，避免每次推薦都往主控台印出整份名單）。
 * 開啟方式：globalThis.__ST_DEBUG = true，或在瀏覽器 localStorage 設 stsystem.debug.recommend = '1'。
 */
export function isRecommendDebugEnabled() {
    if (globalThis.__ST_DEBUG === true) return true;
    try {
        return typeof localStorage !== 'undefined' && localStorage.getItem('stsystem.debug.recommend') === '1';
    } catch {
        return false;
    }
}

/**
 * 衝堂訊息用的「在途」標示：V2 把待同意／待核准的申請轉成佔用紀錄（帶 __pendingLabel）後，
 * 與已成立紀錄一起丟進衝堂判斷；訊息組裝時用本函式補上「（待核准中）」或「（待同意中）」。
 * 已成立紀錄沒有 __pendingLabel，回傳空字串，V1 行為不變。
 * @param {Object} [detail] - 命中的紀錄
 * @returns {string}
 */
export function pendingTag(detail) {
    return detail && detail.__pendingLabel ? `（${detail.__pendingLabel}）` : '';
}

/** 編輯既有紀錄時排除自身：id 與 recordId 任一相符即排除；未指定排除 id 時一律不排除。 */
const isExcludedRecord = (r, excludeRecordId) =>
    excludeRecordId != null && (r.id === excludeRecordId || r.recordId === excludeRecordId);

/**
 * 單一衝堂判斷來源：某教師在指定日期／星期／節次是否已無法再被指派代課。
 * 推薦過濾（RecommendationEngine）與送出前攔截（DataManager.checkSubstituteTeacherConflict）
 * 共用此函式，避免兩份邏輯日後各自漂移。
 *
 * 檢查兩件事（先「有課」後「已代課」）：
 *   (1) kind:'teaching' 該教師當星期當節原本有自己的課（scheduleData；呼叫端負責傳入有效課表）
 *   (2) kind:'covering' 該教師同日同節已被指派為代課(role:'代課')或調課(role:'調課')
 * 姓名比對一律先經 normalizeTeacherName（全形空白、前後空白、零寬字元）。
 *
 * @param {Object} p
 * @param {string} p.teacherName - 教師姓名
 * @param {string} p.date - 日期 YYYY-MM-DD
 * @param {string} [p.weekday] - 星期；未提供則略過「有課」檢查
 * @param {string} p.period - 節次
 * @param {Array} [p.scheduleData] - 課表
 * @param {Array} [p.records] - 已存在的調代課紀錄（呼叫端自行決定是否含 V2 在途請求）
 * @param {string} [p.excludeRecordId] - 編輯既有紀錄時排除該 id
 * @returns {{kind:'teaching', detail:Object}|{kind:'covering', detail:Object, role:string}|null}
 */
export function findTeacherConflict({ teacherName, date, weekday, period, scheduleData = [], records = [], excludeRecordId = null }) {
    const name = normalizeTeacherName(teacherName);
    if (!name || !period) return null;
    const same = v => v != null && normalizeTeacherName(v) === name;

    if (weekday) {
        const own = (scheduleData || []).find(c =>
            c.weekday === weekday && c.period === period && same(c.teacher));
        if (own) return { kind: 'teaching', detail: own };
    }

    if (date) {
        const hit = (records || []).find(r =>
            !isExcludedRecord(r, excludeRecordId) && r.date === date && r.period === period &&
            (same(r.substituteTeacher) || same(r.swapTeacher)));
        if (hit) return { kind: 'covering', detail: hit, role: same(hit.swapTeacher) ? '調課' : '代課' };
    }
    return null;
}

/**
 * 「調課移入」判斷：教師是否因另一筆調課，在指定日期／節次被移去上別班的課。
 *
 * 調課紀錄 R（date/period = 時段 A、swapDate/swapPeriod = 時段 B）：
 *   - 互換教師(swapTeacher/substituteTeacher) 在 A（date, period）上原任課教師的課 → findTeacherConflict 已涵蓋
 *   - 原任課教師(originalTeacher) 在 B（swapDate, swapPeriod）上互換教師的課 → 本函式涵蓋
 * 自行調課（originalTeacher === swapTeacher）是同一人搬動自己的課，不算佔用他人時段，略過。
 * 不併入 findTeacherConflict：代課推薦的既有行為不變。
 *
 * @returns {{kind:'covering', detail:Object, role:'調課'}|null}
 */
export function findSwapInConflict({ teacherName, date, period, records = [], excludeRecordId = null }) {
    const name = normalizeTeacherName(teacherName);
    if (!name || !date || !period) return null;
    const hit = (records || []).find(r =>
        r && r.type === '調課' && !isExcludedRecord(r, excludeRecordId) &&
        r.swapDate === date && r.swapPeriod === period &&
        r.originalTeacher != null && normalizeTeacherName(r.originalTeacher) === name &&
        normalizeTeacherName(r.swapTeacher) !== name);
    return hit ? { kind: 'covering', detail: hit, role: '調課' } : null;
}

/**
 * 請假判斷：教師在指定日期（有給 period 時限該節次）是否有自己的請假紀錄（originalTeacher、type 為代課、未被駁回）。
 * 調課（含自我調課）是教師自行互換，不算請假。回傳請假節次（依節次排序，去重）。
 *
 * @returns {{kind:'leave', detail:Object, role:'請假', periods:string[]}|null}
 */
export function findLeaveOnDate({ teacherName, date, period = null, records = [], excludeRecordId = null }) {
    const name = normalizeTeacherName(teacherName);
    if (!name || !date) return null;
    const hits = (records || []).filter(r =>
        r && !isExcludedRecord(r, excludeRecordId) && r.date === date && r.originalTeacher != null && r.period &&
        (!period || r.period === period) &&
        r.status !== 'rejected' && r.type !== '調課' && !r.isSelfSwap &&
        normalizeTeacherName(r.originalTeacher) === name);
    if (hits.length === 0) return null;
    const periods = [...new Set(hits.map(r => r.period))].sort((x, y) => periodIndex(x) - periodIndex(y));
    return { kind: 'leave', detail: hits[0], role: '請假', periods };
}

/**
 * 調課「日期層級」衝堂判斷（純函式，送出前攔截／互換課程下拉共用）。
 *
 * 週課表衝堂（兩位教師在對方時段是否另有課）仍由 app.js checkSwapConflict 負責；
 * 本函式補上「實際日期」是否已被其他紀錄佔用：
 *   - 教師 B 要去上時段 A（dateA, periodA）：該日該節是否已被指派代課／調課，或已調課移入別班
 *   - 教師 A 要去上時段 B（dateB, periodB）：同上
 * 另檢查（審計 LC-L12）：人在請假卻被調去上課。只在請假「節次涵蓋」要上的那一節才算衝突：
 *   - 原任課教師 A 在 dateB 的請假節次含 periodB
 *   - 互換教師 B 在 dateA 的請假節次含 periodA
 * 同日其他節請假（例如上午公假、把課調到下午）不擋。命中時 role 為「請假」。
 * 自行調課（同一教師）不檢查。回傳第一個衝突，無衝突回傳 null。
 *
 * @param {Object} p
 * @param {string} p.teacherA - 時段 A 原任課教師
 * @param {string} p.dateA
 * @param {string} p.periodA
 * @param {string} p.teacherB - 時段 B 原任課教師
 * @param {string} p.dateB
 * @param {string} p.periodB
 * @param {Array} [p.records] - 已存在的調代課紀錄（須涵蓋 dateA、dateB 附近日期）
 * @param {string} [p.excludeRecordId] - 編輯既有紀錄時排除該 id
 * @returns {{teacher:string, date:string, period:string, role:string, detail:Object}|null}
 */
export function findSwapDateConflict({ teacherA, dateA, periodA, teacherB, dateB, periodB, records = [], excludeRecordId = null }) {
    const a = normalizeTeacherName(teacherA);
    const b = normalizeTeacherName(teacherB);
    if (!a || !b || a === b) return null;
    const legs = [
        { teacher: b, date: dateA, period: periodA },
        { teacher: a, date: dateB, period: periodB }
    ];
    for (const leg of legs) {
        const hit = findTeacherConflict({ teacherName: leg.teacher, date: leg.date, period: leg.period, records, excludeRecordId })
            || findSwapInConflict({ teacherName: leg.teacher, date: leg.date, period: leg.period, records, excludeRecordId });
        if (hit) return { teacher: leg.teacher, date: leg.date, period: leg.period, role: hit.role, detail: hit.detail };
    }
    const legsLeave = [
        { teacher: a, date: dateB, period: periodB },
        { teacher: b, date: dateA, period: periodA }
    ];
    for (const leg of legsLeave) {
        if (!leg.date || !leg.period) continue;
        const leave = findLeaveOnDate({ teacherName: leg.teacher, date: leg.date, period: leg.period, records, excludeRecordId });
        if (leave) {
            return { teacher: leg.teacher, date: leg.date, period: leg.period, role: leave.role, detail: { ...leave.detail, leavePeriods: leave.periods } };
        }
    }
    return null;
}

/** 節次順序（排序用）；常數集中在 periods.js，這裡維持原匯出名稱以相容既有呼叫端 */
export { PERIOD_ORDER, periodIndex };

const CN_DIGITS = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };

/**
 * 解析 1～99 的數字字串：阿拉伯數字（可有前導 0）或中文數字（一～九、十、十一～十九、二十～九十九）。
 * 無法解析回傳 null。
 */
export function parseChineseInt(str) {
    const s = String(str == null ? '' : str);
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    const t = /^([一二三四五六七八九])?十([一二三四五六七八九])?$/.exec(s);
    if (t) return (t[1] ? CN_DIGITS[t[1]] : 1) * 10 + (t[2] ? CN_DIGITS[t[2]] : 0);
    return CN_DIGITS[s] || null;
}

export class RecommendationEngine {
    constructor() {
        // 評分權重：各層相差夠大，確保高優先條件永遠壓過低優先條件的組合
        // （同科目 1000 > 班導師 300 + 同任課班級 100 + 同領域 5）
        this.weights = {
            sameSubject: 1000,  // 同科目教師
            homeroom: 300,      // 該班導師
            sameClass: 100,     // 同任課班級教師
            sameDomain: 5,      // 同領域（僅作同層微調）
            base: 10,           // 基礎分數（空堂）
            partTime: -10000    // 兼課教師：整批排到最後
        };
    }

    /**
     * 取得推薦代課教師列表
     * @param {Object} targetCourse - 目標課程資訊
     * @param {Array} scheduleData - 全部課表資料
     * @param {Array} teachers - 全部教師資料
     * @param {string} date - 調課日期（用於判斷星期）
     * @param {Array} [substituteRecords=[]] - 已存在的調代課紀錄（用於排除已被指派的教師）
     * @param {Array|null} [monthRecords=null] - 目標日期所在月份的調代課紀錄（用於「本月已代 N 節」公平性
     *        tie-break）；不提供（null）則不做公平性排序也不顯示本月節數
     * @returns {Array} 推薦教師列表（已排序）：{ teacher, score, reason, reasonText, tags }
     */
    getRecommendations(targetCourse, scheduleData, teachers, date, substituteRecords = [], monthRecords = null) {
        const { weekday, period, className, domain, originalTeacher } = targetCourse;
        // 當日有效課表（P6）：先套用已成立的調課，再判斷誰有課、誰空堂（被調走的節次不再算有課，
        // 被調進來的節次算有課）。只影響「有課」判斷；導師、同科目等評分仍以呼叫端傳入的課表為準。
        scheduleData = applySwapsToSchedule(scheduleData || [], substituteRecords, date);

        const debug = isRecommendDebugEnabled();
        if (debug) {
            console.log('===== 智慧推薦引擎開始運算 =====');
            console.log('目標課程:', { weekday, period, className, domain, originalTeacher });
        }

        // 步驟 1+2：篩選出空堂教師。衝堂（該節有課、當日該節已被指派代/調課）一律走共用的
        // findTeacherConflict；另排除原任課教師
        const original = this.normalizeName(originalTeacher);
        // 對每位候選人逐一呼叫 findTeacherConflict／findSwapInConflict 會每人各掃一次整張課表與全部紀錄；
        // 這裡改為進場時各掃一次、建出「該節已被占用的教師姓名集合」，判斷結果與逐人呼叫相同。
        const busy = this.buildBusyNames({ weekday, period, date, scheduleData, records: substituteRecords });
        const freeTeachers = this.getCandidateTeachers(teachers, scheduleData).filter(teacher => {
            const name = this.normalizeName(teacher.name);
            return name && name !== original && !busy.has(name);
        });
        if (debug) console.log('空堂教師:', freeTeachers.map(t => t.name));

        // 步驟 3：計算每位空堂教師的推薦分數
        const teachingIndex = this.buildTeachingIndex(scheduleData);
        const monthCounts = monthRecords ? this.countMonthlySubstitutes(monthRecords, date) : null;
        // 當日請假：候選人當天任一節是原任課教師（被代課／調課）。優先用月紀錄，否則用傳入的當日紀錄
        const leaveToday = this.collectLeavePeriods(monthRecords || substituteRecords, date);
        let coursesByName = null;
        const scoredTeachers = freeTeachers.map(teacher => {
            const score = this.calculateScore(teacher, targetCourse, teachingIndex);
            const rec = {
                teacher,
                score: score.total,
                reason: score.primaryReason,
                reasonText: score.reasonText,
                tags: score.reasons
            };
            const leavePeriods = leaveToday.get(this.normalizeName(teacher.name));
            if (leavePeriods && leavePeriods.length) {
                // 不硬性排除（可能是半天假）：只標記與提示，並在同層內排後面
                rec.onLeaveToday = true;
                rec.tags = [...rec.tags, 'onLeaveToday'];
                rec.reasonText += (rec.reasonText ? '、' : '') + `⚠ 當日另有請假紀錄（${leavePeriods.join('、')}）`;
                // 全天請假（使用者決定 f）：當天自己有課的每一節都已請假 → 不排除，但降到最後一層
                if (this.isFullDayLeave(scheduleData, teacher.name, weekday, leavePeriods,
                    coursesByName || (coursesByName = this.groupCoursesByName(scheduleData)))) {
                    rec.onLeaveFullDay = true;
                    rec.tags = [...rec.tags, 'onLeaveFullDay'];
                    rec.reasonText += '、⚠ 全天請假（已排至最後）';
                }
            }
            if (monthCounts) {
                // 有提供本月紀錄時一律標示：N>0 顯示「本月已代 N 節」，N=0 顯示「本月未代課」
                const n = monthCounts.get(this.normalizeName(teacher.name)) || 0;
                rec.monthlyCount = n;
                rec.reasonText += (rec.reasonText ? '、' : '') + (n > 0 ? `本月已代 ${n} 節` : '本月未代課');
            }
            return rec;
        });

        // 步驟 4：全天請假者一律排最後一層（壓過分數，連兼課層都在其前）；其餘依分數降序；
        // 同分者「當日也請假」者排後，再比本月已代節數少者優先
        // （皆只在同分內生效，因此不可能壓過任何一層）；最後依姓名排序以保持穩定
        scoredTeachers.sort((a, b) =>
            (Number(!!a.onLeaveFullDay) - Number(!!b.onLeaveFullDay)) ||
            (b.score - a.score) ||
            (Number(!!a.onLeaveToday) - Number(!!b.onLeaveToday)) ||
            ((a.monthlyCount || 0) - (b.monthlyCount || 0)) ||
            String(a.teacher.name).localeCompare(String(b.teacher.name), 'zh-Hant'));

        if (debug) {
            console.log('推薦結果:', scoredTeachers.map(r =>
                `${r.teacher.name}: ${r.score}分 (${r.reasonText})`
            ));
            console.log('===== 推薦引擎運算完成 =====');
        }

        return scoredTeachers;
    }

    /**
     * 指定日期／節次「已無法再被指派代課」的教師姓名集合（正規化後）。
     * 等同對每位教師各呼叫一次 findTeacherConflict（有課、當日該節已代課／調課）加 findSwapInConflict
     * （被別筆調課移入該節）後有命中者；只是改成整張課表與紀錄各掃一次。
     * 與 findTeacherConflict 一樣，period 為空時沒有任何人算衝堂，weekday 為空時略過有課檢查。
     *
     * @returns {Set<string>}
     */
    buildBusyNames({ weekday, period, date, scheduleData, records }) {
        const busy = new Set();
        if (!period) return busy;
        const add = (v) => { if (v != null) busy.add(this.normalizeName(v)); };
        if (weekday) {
            for (const c of scheduleData || []) {
                if (c.weekday === weekday && c.period === period) add(c.teacher);
            }
        }
        if (date) {
            for (const r of records || []) {
                if (r.date === date && r.period === period) { add(r.substituteTeacher); add(r.swapTeacher); }
                if (r && r.type === '調課' && r.swapDate === date && r.swapPeriod === period && r.originalTeacher != null) {
                    const from = this.normalizeName(r.originalTeacher);
                    if (this.normalizeName(r.swapTeacher) !== from) busy.add(from);
                }
            }
        }
        return busy;
    }

    /**
     * 候選教師 = 教師名單 ∪ 課表上出現的教師（依姓名去重，名單內的資料優先）
     *
     * Why: 教師名單可能漏人（課表編輯後新增的教師、V2 尚未補入名單者），
     * 只從名單挑會讓這些其實有空堂的老師從推薦中消失。
     *
     * @param {Array} teachers - 教師名單
     * @param {Array} scheduleData - 課表資料
     * @returns {Array} 教師資料陣列
     */
    getCandidateTeachers(teachers, scheduleData) {
        const byName = new Map();
        (teachers || []).forEach(t => {
            const name = this.normalizeName(t && t.name);
            if (name && !byName.has(name)) byName.set(name, t);
        });
        (scheduleData || []).forEach(course => {
            const key = this.normalizeName(course.teacher);
            if (key && !byName.has(key)) {
                // name 維持課表上的原字串（只 trim）：推薦結果的姓名之後會被存成紀錄的代課教師
                byName.set(key, { name: String(course.teacher).trim(), domains: [], homeroomClass: '' });
            }
        });
        return [...byName.values()];
    }

    /**
     * 由課表建立「教師 → 任教科目／任教班級」索引
     * @param {Array} scheduleData - 課表資料
     * @returns {Map<string, {subjects: Set<string>, classes: Set<string>}>}
     */
    buildTeachingIndex(scheduleData) {
        const index = new Map();
        (scheduleData || []).forEach(course => {
            const name = this.normalizeName(course.teacher);
            if (!name) return;
            if (!index.has(name)) index.set(name, { subjects: new Set(), classes: new Set() });
            const entry = index.get(name);
            [course.subject, course.rawSubject].forEach(s => {
                const n = this.normalizeSubject(s);
                if (n) entry.subjects.add(n);
            });
            const cls = this.normalizeClassName(course.className);
            if (cls) entry.classes.add(cls);
        });
        return index;
    }

    /**
     * 統計目標日期所在月份，每位教師擔任代課教師(substituteTeacher)的節數
     *
     * 只算 type==='代課'；有 status 欄位且不是 'approved' 者不算（待同意／待核准／已拒絕）；
     * V1 紀錄沒有 status，視為已成立。每筆紀錄 = 一節。
     *
     * @param {Array} records - 調代課紀錄（可含其他月份，本函式會依日期前綴過濾）
     * @param {string} date - 目標日期 YYYY-MM-DD
     * @returns {Map<string, number>} 教師姓名（trim）→ 本月節數
     */
    countMonthlySubstitutes(records, date) {
        const counts = new Map();
        const month = String(date || '').slice(0, 7);
        if (!month) return counts;
        (records || []).forEach(r => {
            if (!r || r.type !== '代課' || !r.substituteTeacher) return;
            if (r.status && r.status !== 'approved') return;
            if (String(r.date || '').slice(0, 7) !== month) return;
            const name = this.normalizeName(r.substituteTeacher);
            counts.set(name, (counts.get(name) || 0) + 1);
        });
        return counts;
    }

    /**
     * 統計目標日期各教師「自己請假（originalTeacher）」的節次，用於推薦時標註當日也請假者
     *
     * 只算「請假」性質的紀錄（type 為代課）；調課（type==='調課'，含自我調課 isSelfSwap）是教師自行
     * 與人互換，並非請假，不計入。已被拒絕（status==='rejected'）者不算。節次去重後依節次順序排列。
     *
     * @param {Array} records - 調代課紀錄（可含其他日期，本函式會依日期過濾）
     * @param {string} date - 目標日期 YYYY-MM-DD
     * @returns {Map<string, string[]>} 教師姓名（trim）→ 當日請假節次（如 ['第三節']）
     */
    collectLeavePeriods(records, date) {
        const map = new Map();
        if (!date) return map;
        (records || []).forEach(r => {
            if (!r || r.date !== date || !r.originalTeacher || !r.period) return;
            if (r.status === 'rejected') return;
            if (r.type === '調課' || r.isSelfSwap) return;   // 調課不是請假
            const name = this.normalizeName(r.originalTeacher);
            if (!map.has(name)) map.set(name, []);
            if (!map.get(name).includes(r.period)) map.get(name).push(r.period);
        });
        map.forEach(list => list.sort((a, b) => periodIndex(a) - periodIndex(b)));
        return map;
    }

    /** 課表列依任課教師（正規化姓名）分組，供 isFullDayLeave 批次判斷用。 */
    groupCoursesByName(scheduleData) {
        const map = new Map();
        for (const c of scheduleData || []) {
            const name = this.normalizeName(c.teacher);
            const list = map.get(name);
            if (list) list.push(c); else map.set(name, [c]);
        }
        return map;
    }

    /**
     * 全天請假判定：教師當天（weekday）在課表上至少有 2 節課，且每一節都有自己的請假紀錄。
     * 只有 1 節課而請那 1 節，只是單節請假、不是「整天不在」，不算；沒課者無節次可比對，也不算；
     * 半天假（只請其中幾節）不算。
     *
     * @param {Array} scheduleData - 當日有效課表
     * @param {string} teacherName
     * @param {string} weekday - 星期（與課表同格式）
     * @param {string[]} leavePeriods - collectLeavePeriods 的結果（該教師當日請假節次）
     * @param {Map<string, Array>} [coursesByName] - 教師姓名（正規化）→ 該教師的課表列；
     *        呼叫端要連續判斷多位教師時先建好傳入，省去每人各掃一次整張課表。結果與不傳相同。
     * @returns {boolean}
     */
    isFullDayLeave(scheduleData, teacherName, weekday, leavePeriods, coursesByName = null) {
        const name = this.normalizeName(teacherName);
        const taught = new Set();
        const courses = coursesByName ? (coursesByName.get(name) || []) : (scheduleData || []);
        courses.forEach(c => {
            if (c.weekday === weekday && c.period && this.normalizeName(c.teacher) === name) taught.add(c.period);
        });
        if (taught.size < 2) return false;
        const leave = new Set(leavePeriods || []);
        return [...taught].every(p => leave.has(p));
    }

    /**
     * 併班候選：同一星期同一節「正在上別班課」的教師（無人可代時的建議，僅供顯示）
     *
     * 排除原任課教師與目標班級自己的課；同年級優先，其次同科目，再依姓名排序。
     *
     * @param {Object} targetCourse - { weekday, period, className, subject, rawSubject, originalTeacher }
     * @param {Array} scheduleData - 課表（呼叫端傳有效課表）
     * @returns {Array<{teacher:string, className:string, subject:string, sameGrade:boolean, sameSubject:boolean}>}
     */
    getMergeOptions(targetCourse, scheduleData) {
        const { weekday, period, className, originalTeacher } = targetCourse || {};
        const original = this.normalizeName(originalTeacher);
        const targetClass = this.normalizeClassName(className);
        const gradeOf = c => { const m = this.normalizeClassName(c).match(/^(\d+)年/); return m ? m[1] : ''; };
        const targetGrade = gradeOf(className);
        const targetSubjects = [targetCourse && targetCourse.subject, targetCourse && targetCourse.rawSubject]
            .map(s => this.normalizeSubject(s)).filter(Boolean);

        const seen = new Set();
        const options = [];
        (scheduleData || []).forEach(course => {
            if (course.weekday !== weekday || course.period !== period) return;
            const teacher = this.normalizeName(course.teacher);
            if (!teacher || teacher === original) return;
            const cls = this.normalizeClassName(course.className);
            if (!cls || cls === targetClass) return;
            const key = `${teacher}|${cls}`;
            if (seen.has(key)) return;
            seen.add(key);
            options.push({
                teacher: String(course.teacher).trim(),
                className: course.className,
                subject: course.subject || course.rawSubject || '',
                sameGrade: !!targetGrade && gradeOf(course.className) === targetGrade,
                sameSubject: [course.subject, course.rawSubject]
                    .map(x => this.normalizeSubject(x)).some(x => x && targetSubjects.includes(x))
            });
        });
        options.sort((a, b) =>
            (Number(b.sameGrade) - Number(a.sameGrade)) ||
            (Number(b.sameSubject) - Number(a.sameSubject)) ||
            a.teacher.localeCompare(b.teacher, 'zh-Hant'));
        return options;
    }

    /**
     * 計算教師推薦分數
     * @param {Object} teacher - 教師資料
     * @param {Object} targetCourse - 目標課程資訊
     * @param {Map} [teachingIndex] - buildTeachingIndex() 的結果；未提供時只看教師資料本身
     * @returns {Object} 分數詳情：{ total, primaryReason, reasonText, reasons }
     */
    calculateScore(teacher, targetCourse, teachingIndex = new Map()) {
        const w = this.weights;
        const teaching = teachingIndex.get(this.normalizeName(teacher.name));
        let total = w.base;
        const reasons = [];
        const texts = [];

        if (this.isSameSubject(teacher, targetCourse, teaching)) {
            total += w.sameSubject;
            reasons.push('same_subject');
            texts.push(`同科目（${targetCourse.subject}）`);
        } else if (this.isSameDomain(teacher, targetCourse.domain)) {
            // 同領域不在五層順序中，只作同層內微調與說明
            total += w.sameDomain;
            reasons.push('same_domain');
            texts.push(`同領域（${teacher.domains.join('、')}）`);
        }

        if (this.isHomeroomTeacher(teacher, targetCourse.className)) {
            total += w.homeroom;
            reasons.push('homeroom');
            texts.push(`該班導師（${teacher.homeroomClass}）`);
        }

        if (teaching && teaching.classes.has(this.normalizeClassName(targetCourse.className))) {
            total += w.sameClass;
            reasons.push('same_class');
            texts.push(`同任課班級（也有教 ${targetCourse.className}）`);
        }

        if (teacher.partTime) {
            total += w.partTime;
            reasons.push('part_time');
            texts.push('兼課教師');
        }

        // 主要推薦理由：依五層順序取第一個符合者（same_domain 不算一層，歸在空堂）
        const primaryReason = ['same_subject', 'homeroom', 'same_class', 'part_time'].find(r => reasons.includes(r))
            || 'free';
        const onlyFree = !reasons.some(r => r !== 'part_time' && r !== 'same_domain');
        const reasonText = onlyFree ? [...texts, '該時段空堂'].join('、') : texts.join('、');

        return {
            total,
            primaryReason,
            reasonText,
            reasons
        };
    }

    /**
     * 檢查教師是否教同科目
     * 判準：課表上該教師也教這一科，或教師「任教領域」欄手動填了這一科（例如「國文」）
     * @param {Object} teacher - 教師資料
     * @param {Object} targetCourse - 目標課程（使用 subject / rawSubject）
     * @param {Object} [teaching] - 該教師的課表索引 { subjects, classes }
     * @returns {boolean}
     */
    isSameSubject(teacher, targetCourse, teaching) {
        const targets = [targetCourse.subject, targetCourse.rawSubject]
            .map(s => this.normalizeSubject(s))
            .filter(Boolean);
        if (targets.length === 0) return false;
        if (teaching && targets.some(t => teaching.subjects.has(t))) return true;
        return (teacher.domains || []).some(d => targets.includes(this.normalizeSubject(d)));
    }

    /**
     * 標準化科目名稱（去空白、統一常見同義寫法）
     * @param {string} subject - 科目名稱
     * @returns {string}
     */
    normalizeSubject(subject) {
        if (!subject) return '';
        const s = String(subject).replace(/\s+/g, '');
        const aliases = { '國語': '國文', '英文': '英語', '美術': '視覺藝術' };
        return aliases[s] || s;
    }

    /**
     * 標準化教師姓名（共用 normalizeTeacherName：全形空白、前後空白、零寬字元）
     * @param {string} name - 教師姓名
     * @returns {string}
     */
    normalizeName(name) {
        return normalizeNameCached(name);
    }

    /**
     * 檢查教師是否為同領域
     * @param {Object} teacher - 教師資料
     * @param {string} targetDomain - 目標領域
     * @returns {boolean}
     */
    isSameDomain(teacher, targetDomain) {
        if (!teacher.domains || teacher.domains.length === 0) {
            return false;
        }

        // 標準化領域名稱進行比對；兩端任一為空（課程無領域、教師領域欄含空字串）都不算同領域
        const normalizedTarget = this.normalizeDomain(targetDomain);
        if (!normalizedTarget) return false;
        return teacher.domains.some(d => {
            const n = this.normalizeDomain(d);
            return n !== '' && n === normalizedTarget;
        });
    }

    /**
     * 標準化領域名稱
     * @param {string} domain - 領域名稱
     * @returns {string} 標準化後的領域名稱
     */
    normalizeDomain(domain) {
        if (!domain) return '';

        // 移除「領域」後綴
        let normalized = domain.replace(/領域$/, '').trim();

        // 處理常見的領域別名
        const domainAliases = {
            '國語': '語文',
            '國文': '語文',
            '英語': '語文',
            '英文': '語文',
            '本土語': '語文',
            '閩南語': '語文',
            '客語': '語文',
            '原住民語': '語文',
            '數學': '數學',
            '理化': '自然科學',
            '生物': '自然科學',
            '地球科學': '自然科學',
            '地理': '社會',
            '歷史': '社會',
            '公民': '社會',
            '音樂': '藝術',
            '視覺藝術': '藝術',
            '美術': '藝術',
            '表演藝術': '藝術',
            '體育': '健康與體育',
            '健康教育': '健康與體育',
            '健康': '健康與體育',
            '家政': '綜合活動',
            '童軍': '綜合活動',
            '輔導': '綜合活動',
            '資訊': '科技',
            '資訊科技': '科技',
            '生活科技': '科技'
        };

        // 嘗試比對別名
        for (const [alias, standard] of Object.entries(domainAliases)) {
            if (normalized.includes(alias)) {
                return standard;
            }
        }

        return normalized;
    }

    /**
     * 檢查教師是否為該班導師
     * @param {Object} teacher - 教師資料
     * @param {string} className - 班級名稱
     * @returns {boolean}
     */
    isHomeroomTeacher(teacher, className) {
        if (!teacher.homeroomClass) {
            return false;
        }

        // 標準化班級名稱進行比對
        return this.normalizeClassName(teacher.homeroomClass) ===
            this.normalizeClassName(className);
    }

    /**
     * 標準化班級名稱
     * @param {string} className - 班級名稱
     * @returns {string} 標準化後的班級名稱
     */
    normalizeClassName(className) {
        return normalizeClassNameCached(className);
    }
}

/** 純字串函式的記憶化：推薦時同一批課表、紀錄會重複正規化相同的姓名與班級，字典滿了就整個清掉。 */
function memoizeString(fn, limit = 4096) {
    const cache = new Map();
    return (v) => {
        if (typeof v !== 'string') return fn(v);
        let r = cache.get(v);
        if (r === undefined) {
            if (cache.size >= limit) cache.clear();
            r = fn(v);
            cache.set(v, r);
        }
        return r;
    };
}

const normalizeNameCached = memoizeString(normalizeTeacherName);

const normalizeClassNameCached = memoizeString((className) => {
    if (!className) return '';

    // 移除空白並標準化格式
    let normalized = String(className).replace(/\s+/g, '');

    // 處理常見格式變化：701 -> 7年1班, 七年一班 -> 7年1班
    const numberMatch = normalized.match(/^(\d)(\d{2})$/);
    if (numberMatch) {
        // 格式如 701
        return `${numberMatch[1]}年${parseInt(numberMatch[2])}班`;
    }

    // 「X年Y班」：X、Y 各自以整體解析（阿拉伯或中文數字，含十、十一～十九、二十～），
    // 不可逐字替換（否則「十二」會變成「102」）
    const m = normalized.match(/^([一二三四五六七八九十\d]+)年([一二三四五六七八九十\d]+)班$/);
    if (m) {
        const g = parseChineseInt(m[1]);
        const c = parseChineseInt(m[2]);
        if (g !== null && c !== null) return `${g}年${c}班`;
    }

    // 其他寫法（例如「七年級」）：維持逐字替換
    const chineseNumbers = {
        '一': '1', '二': '2', '三': '3', '四': '4', '五': '5',
        '六': '6', '七': '7', '八': '8', '九': '9', '十': '10'
    };

    for (const [cn, num] of Object.entries(chineseNumbers)) {
        normalized = normalized.replace(new RegExp(cn, 'g'), num);
    }

    return normalized;
});

