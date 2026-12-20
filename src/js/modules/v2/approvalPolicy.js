/**
 * 核准職務分離（P9 批次 A2，SB-I7）：核准者不可核准自己發起的申請。
 *
 * 與 firestore.rules v2.17 的 isOwnRequestBlocked／isSelfOnlyRequest 逐條對齊（改這裡請同步改 rules）：
 *   - 申請的 initiatedBy 等於核准者「自己」（登入 uid，或教師檔的 teacherId）→ 不可核准。
 *   - 唯一例外：自我調課且不牽涉其他教師（isSelfSwap、換走與換進的教師都是本人、沒有其他同意人）。
 *   - 組長／主任代教師發起：initiatedBy 是被代發的教師，不是核准者，不受影響。
 *   - 駁回不受限。
 * 純函式、無瀏覽器依賴，由 test/test-p9-authz.mjs 測試。
 */
import { normalizeTeacherName } from '../teacherName.js';

/** 這筆申請是否為「自我調課、不牽涉其他教師」（initiatorId 為發起人／核准者本人的 id）。 */
export function isSelfOnlyRequest(req, initiatorId) {
    if (!req || !initiatorId) return false;
    const inSelf = (v) => v === undefined || v === null || v === initiatorId;
    const consents = Array.isArray(req.pendingConsentTeacherIds) ? req.pendingConsentTeacherIds : [];
    return req.isSelfSwap === true
        && req.originalTeacherId === initiatorId
        && inSelf(req.swapTeacherId)
        && inSelf(req.substituteTeacherId)
        && consents.length === 0
        && inSelf(req.requiredApproverId);
}

/**
 * 此身分能否核准這筆申請。
 * @param {object} req 申請（含 initiatedBy）
 * @param {{uid?: string, teacherId?: string|null}} identity 目前登入者（roleService.getCurrentIdentity()）
 * @returns {{ok: boolean, reason: string}}
 */
export function checkApprovalSeparation(req, identity) {
    const ini = req?.initiatedBy;
    // 舊申請缺 initiatedBy：rules 對「沒有成員身分的 platformAdmin」（myTeacherId 為空字串，等於缺值）判成自己發起而擋下，
    // 前端對 platformAdmin 一律比照停用（成員身分的核准者不受影響）。
    if (!ini && identity?.isPlatformAdmin) {
        return { ok: false, reason: '這筆申請沒有記錄發起人，平台管理員無法核准（為落實職務分離），請由該校組長或主任核准。' };
    }
    const mine = new Set([identity?.uid, identity?.teacherId].filter(Boolean));
    if (!ini || !mine.has(ini)) return { ok: true, reason: '' };
    if (isSelfOnlyRequest(req, ini)) return { ok: true, reason: '' };
    return {
        ok: false,
        reason: '這是您自己發起的申請，為落實職務分離，不能由您本人核准，請另一位組長或主任核准。',
    };
}

const normName = (s) => normalizeTeacherName(s);

/**
 * 核准前的同意與身分一致性檢查（純函式，由 test/test-consent-coverage.mjs 測試）。
 *   1. 申請上每位教師的 teacherId 都必須在名冊中，且名冊姓名與申請上的姓名一致
 *      （核准者在待辦卡上看到的是姓名，紀錄與月結算也依姓名；id 與姓名不一致時不可核准）。
 *   2. 調課的對方教師有姓名就必須有 swapTeacherId（代課不要求：v2.20 之前的代課教師可能不在名冊、沒有 id；
 *      v2.20 起由 rules 保證代課申請一定帶 substituteTeacherId，與姓名的一致性由第 1 點檢查）。
 *   3. 調課／多重調課：對方教師必須已在同意紀錄（swapConsents）中。
 *      代課不檢查同意紀錄：v2.20 之前的代課為單簽、沒有同意紀錄；之後的代課由 rules 保證同意名單恰為代課教師。
 *      缺 requestType 的舊資料只做第 1、2 點。
 * @param {object} req 申請（normalizeLegacyRequest 後）
 * @param {Array<{teacherId:string, name:string}>} roster 伺服器名冊
 * @returns {{ok: boolean, reason: string}}
 */
export function checkConsentCoverage(req, roster) {
    // 自我調課且不牽涉其他教師（與職務分離的例外同一判斷，以發起人為準）：沒有需要同意或比對的他人。
    // 不可用 originalTeacherId 判斷：該欄位由發起人填寫，發起人與原任課教師不同時不算自我調課。
    if (isSelfOnlyRequest(req, req?.initiatedBy)) return { ok: true, reason: '' };
    const byId = new Map((roster || []).map(t => [t.teacherId, normName(t.name)]));
    const fail = (reason) => ({ ok: false, reason });
    const pairs = [
        ['原任課教師', req?.originalTeacher, req?.originalTeacherId],
        ['代課教師', req?.substituteTeacher, req?.substituteTeacherId],
        ['調課對方教師', req?.swapTeacher, req?.swapTeacherId],
    ];
    // 原任課教師有姓名就必須有 id，否則無從比對
    if (normName(req?.originalTeacher) && !req?.originalTeacherId) return fail('原任課教師沒有對應的教師帳號資料');
    // 申請只能由教師本人發起（組長／主任代發走直接登記，不產生申請）：原任課教師必須是發起人，
    // 否則原任課教師從未表示同意。rules v2.21 在建立時已擋，這裡再擋 v2.21 之前建立的舊申請。
    if (!req?.originalTeacherId || req.originalTeacherId !== req?.initiatedBy) return fail('原任課教師不是發起人本人（教師只能為自己的課發起；代發請由組長或主任直接登記）');
    for (const [label, name, id] of pairs) {
        if (!id) continue;
        if (!byId.has(id)) return fail(`${label}不在目前的教師名冊中（可能已被刪除）`);
        if (byId.get(id) !== normName(name)) return fail(`${label}的姓名與名冊不一致（若是申請後才在教師管理改名，也會出現此情形）`);
    }
    const type = req?.requestType;
    const isSwapType = type === 'swap' || type === 'multi_swap' || (!type && req?.type === '調課');
    if (isSwapType && normName(req?.swapTeacher) && !req?.swapTeacherId) return fail('調課對方教師沒有對應的教師帳號資料');
    if (type === 'swap' || type === 'multi_swap') {
        const partner = req.swapTeacherId || req.substituteTeacherId;
        if (!partner) return fail('調課對方教師沒有對應的教師帳號資料');
        const consents = (req.swapConsents && typeof req.swapConsents === 'object') ? req.swapConsents : {};
        if (!Object.prototype.hasOwnProperty.call(consents, partner)) return fail('調課對方教師沒有同意紀錄');
    }
    return { ok: true, reason: '' };
}
