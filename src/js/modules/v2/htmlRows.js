/**
 * V2 表格列／卡片的純 HTML 組字函式（從 v2-app.js 抽出，供 node 下單元測試）。
 *
 * 資料全部來自 Firestore（一般教師可寫入任意欄位值），因此：
 *   - 文字內容與屬性值（data-id、title…）一律 escapeHtml()
 *   - class 內的值（角色）走白名單 pickAllowed()
 *   - 數字先轉型（toNum）
 * 不依賴 DOM、不依賴 Firebase，node 下可直接 import。
 */
import { escapeHtml, pickAllowed, toNum } from '../htmlEscape.js';
import { REQUEST_STATUS, REQUEST_TYPES } from './schemaConstants.js';

/** 角色 class 白名單（對應 features.css 的 .v2-role-tag.*）。 */
export const ROLE_CLASS_WHITELIST = ['admin', 'director', 'section_chief', 'teacher'];

/** 格式化時間（Date 解析失敗時 toLocaleString 回傳 "Invalid Date"，不會拋錯、輸出不含 HTML 特殊字元）。 */
export function fmtDate(iso) {
    try { return new Date(iso).toLocaleString('zh-TW', { hour12: false }); }
    catch { return iso || ''; }
}

/** 日誌 details 可能是字串（新格式，JSON 字串）或舊的 map/null：一律轉成純字串後再截長。 */
export function detailsToText(details, max = 160) {
    let s;
    if (typeof details === 'string') s = details;
    else {
        try { s = JSON.stringify(details); } catch { s = ''; }
    }
    return String(s ?? '').slice(0, max);
}

/* ===== 操作日誌的中文對照（UX-M15）：畫面給人看中文，原始代碼與 JSON 放在 title，供稽核對照 ===== */

export const LOG_ACTION_LABELS = Object.freeze({
    create_request: '送出申請', swap_consent: '同意調課', approve: '核准', approve_blocked_conflict: '核准被擋（衝堂）',
    reject: '拒絕／駁回', cancel: '撤回申請', admin_create: '組長／主任代發', edit: '修改', delete: '刪除',
    teacher_bind_email: '綁定教師 Email', role_change: '變更角色', permission_denied: '權限被拒',
    teacher_create: '新增教師', teacher_delete: '刪除教師', schedule_import: '匯入課表', roster_import: '匯入教師名單',
    data_migrate: '遷移舊資料', clear_all_data: '清空資料', semester_switch: '切換學期', semester_archive: '封存學期',
    export_backup: '匯出備份', restore_backup: '還原備份', detail_delete_failed: '假別事由刪除失敗',
});
export const LOG_TARGET_LABELS = Object.freeze({
    substituteRecord: '調代課紀錄', substitute_record: '調代課紀錄', pendingRequest: '待辦申請', pending_request: '待辦申請',
    teacher: '教師', schedule: '課表', auth: '登入', system: '系統',
});
export const LOG_ROLE_LABELS = Object.freeze({
    admin: '主任', director: '主任', section_chief: '組長', teacher: '教師',
});
const LOG_DETAIL_KEY_LABELS = Object.freeze({
    reason: '原因', note: '備註', initiatedBy: '發起人', requestType: '類型', rejectedBy: '處理人', selfApproved: '自行成立',
    fileName: '檔名', semesterId: '學期', from: '從', to: '到', attemptedTeacher: '嘗試代為申請的教師', myTeacher: '本人',
    count: '筆數', counts: '筆數統計', affectedTeacherIds: '受影響教師', source: '來源', teacherId: '教師',
});

/** 日誌摘要：把 details 的鍵值轉成「原因：xxx；類型：yyy」的一行中文；看不懂的鍵直接略過，不顯示原始 JSON。 */
export function summarizeLogDetails(details, max = 120) {
    let obj = details;
    if (typeof details === 'string') {
        try { obj = JSON.parse(details); } catch { return details.slice(0, max); }
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return '';
    const parts = [];
    for (const [k, v] of Object.entries(obj)) {
        const label = LOG_DETAIL_KEY_LABELS[k];
        if (!label || v == null || v === '') continue;
        let text;
        if (Array.isArray(v)) text = `${v.length} 項`;
        else if (typeof v === 'object') continue;
        else if (typeof v === 'boolean') text = v ? '是' : '否';
        else text = String(v);
        parts.push(`${label}：${text}`);
    }
    return parts.join('；').slice(0, max);
}

/** 操作日誌表格的一列（renderLogsTab）。 */
export function renderLogRow(l) {
    const role = l.actor?.role;
    const targetId = l.targetId ? ' / ' + String(l.targetId).slice(-6) : '';
    const actionText = Object.hasOwn(LOG_ACTION_LABELS, l.action) ? LOG_ACTION_LABELS[l.action] : l.action;
    const targetText = Object.hasOwn(LOG_TARGET_LABELS, l.targetType) ? LOG_TARGET_LABELS[l.targetType] : (l.targetType || '');
    const roleText = typeof role === 'string' && Object.hasOwn(LOG_ROLE_LABELS, role) ? LOG_ROLE_LABELS[role] : (role || '—');
    const raw = detailsToText(l.details, 400);
    const summary = summarizeLogDetails(l.details) || (raw && raw !== '{}' ? '（詳見滑鼠提示）' : '');
    return `
                <tr>
                    <td data-label="時間">${escapeHtml(fmtDate(l.timestamp))}</td>
                    <td data-label="操作者">${escapeHtml(l.actor?.name || l.actor?.email || '—')}</td>
                    <td data-label="角色"><span class="v2-role-tag ${pickAllowed(role, ROLE_CLASS_WHITELIST)}">${escapeHtml(roleText)}</span></td>
                    <td data-label="動作" title="${escapeHtml(String(l.action ?? ''))}">${escapeHtml(actionText)}</td>
                    <td data-label="對象" title="${escapeHtml(String(l.targetType ?? ''))}">${escapeHtml(targetText)}${escapeHtml(targetId)}</td>
                    <td data-label="詳情" title="${escapeHtml(raw)}">${escapeHtml(summary)}</td>
                </tr>`;
}

const APPROVER_ROLES_FOR_BADGE = ['admin', 'director', 'section_chief'];

/** 全校調代課紀錄表格的一列（renderRecordsTab）。 */
export function renderRecordRow(r, isApprover, impactNote = '') {
    const id = escapeHtml(r.recordId);
    return `
                <tr data-id="${id}">
                    <td data-label="日期" class="cell-primary">${escapeHtml(r.date || '')}</td>
                    <td data-label="節次">${escapeHtml(r.period || '')}</td>
                    <td data-label="班級">${escapeHtml(r.className || '')}</td>
                    <td data-label="原教師">${escapeHtml(r.originalTeacher || '')}</td>
                    <td data-label="代/調對象">${escapeHtml(r.substituteTeacher || r.swapTeacher || '')}</td>
                    <td data-label="類型">${escapeHtml(r.type || '')}${APPROVER_ROLES_FOR_BADGE.includes(r.initiatedByRole) ? ' <span class="v2-role-tag director">代發</span>' : ''}${r.isLegacy ? ' <span class="v2-legacy-badge" title="遷移自 V1 舊系統">舊系統</span>' : ''}${impactNote ? ` <span class="v2-impact-badge" title="${escapeHtml(impactNote)}">課表已變更</span>` : ''}</td>
                    <td data-label="發起">${escapeHtml(r.initiatedByName || '')}</td>
                    <td class="cell-actions">
                        <button class="btn btn-secondary btn-sm v2-record-more" data-id="${id}" aria-haspopup="dialog">更多</button>
                        <button class="btn btn-secondary btn-sm v2-download-pdf" data-id="${id}">下載 PDF</button>
                        ${isApprover ? `<button class="btn btn-danger btn-sm v2-admin-delete" data-id="${id}">刪除</button>` : ''}
                    </td>
                </tr>`;
}

/**
 * 被退回的原因分兩種，用語拆開（UX-L9）：
 *   對方教師不同意（rejectedBy 在同意名單內）→「對方未同意」；其餘（組長／主任）→「已被駁回」。
 */
export function rejectedLabel(r) {
    const consenters = Array.isArray(r.pendingConsentTeacherIds) ? r.pendingConsentTeacherIds : [];
    if (r.rejectedBy && consenters.includes(r.rejectedBy)) return '對方未同意';
    return '已被駁回';
}

/** 待辦卡片的階段標籤（常數 HTML，不含資料）。 */
export function stageLabel(r) {
    switch (r.status) {
        case REQUEST_STATUS.PENDING_SWAP_CONSENT: return '<span class="v2-status-tag pending">⏳ 待同意</span>';
        case REQUEST_STATUS.PENDING_APPROVAL:      return '<span class="v2-status-tag pending">📋 待核准</span>';
        case REQUEST_STATUS.APPROVED:              return '<span class="v2-status-tag approved">✅ 已核准</span>';
        case REQUEST_STATUS.REJECTED:              return `<span class="v2-status-tag rejected">${rejectedLabel(r)}</span>`;
        default: return '';
    }
}

/** 待辦卡片的類型文字（純文字，輸出處負責跳脫）。 */
export function typeLabel(r) {
    return ({
        [REQUEST_TYPES.SUBSTITUTE]: '代課',
        [REQUEST_TYPES.SWAP]:       '調課',
        [REQUEST_TYPES.MULTI_SWAP]: '多重調課',
    }[r.requestType] || r.type || '調課');
}

/**
 * 待辦卡片。cls 為呼叫端傳入的常數（incoming／outgoing），仍以白名單檢查；
 * actionsHtml / extraMeta 是呼叫端以本檔 consent/approval/mine 動作函式或常數產生的受信任 HTML
 * （其中 data-id 已跳脫；extraMeta 內的資料值已跳脫）。
 */
/** 課表／教師異動後受影響的提示（純文字，呼叫端已算好）；回傳可直接接在 extraMeta 後的 HTML。 */
export function impactMetaHtml(note) {
    return note ? `<br><span class="v2-impact-note">⚠ 課表已變更：${escapeHtml(note)}</span>` : '';
}

export function renderPendingCard(r, cls, actionsHtml, extraMeta = '', detailHtml = '') {
    return `
        <div class="list-item list-item-${pickAllowed(cls, ['incoming', 'outgoing'])}" data-id="${escapeHtml(r.reqId)}">
            <div>
                ${stageLabel(r)}
                <strong>${escapeHtml(typeLabel(r))}</strong> ・ ${escapeHtml(r.date || '')} ${escapeHtml(r.period || '?')} ・ ${escapeHtml(r.className || '')} ${escapeHtml(r.subject || '')}
            </div>
            ${detailHtml}
            <div class="v2-pending-meta">
                發起：${escapeHtml(r.initiatedByName || r.initiatedBy || '')}${extraMeta} ・ ${escapeHtml(fmtDate(r.createdAt))}
                ${r.status === REQUEST_STATUS.REJECTED && r.rejectNote ? `<br>${rejectedLabel(r) === '對方未同意' ? '不同意' : '駁回'}原因：${escapeHtml(r.rejectNote)}` : ''}
            </div>
            <div class="v2-pending-actions">${actionsHtml}</div>
        </div>`;
}

/* ===== P8：待辦卡片的決策資訊（時段 B、代課教師、假別、事由、同批調課） =====
   原本卡片只有「日期・節次・班級・科目」，同意的人看不到自己要換到哪一節，核准的人看不到代課教師、假別與事由。
   以下輸出的每個資料值都經 escapeHtml()（欄位來自 Firestore，一般教師可寫入任意值）；標籤文字是常數。 */

/** 是否為調課類（有時段 B）。 */
function isSwapLike(r) {
    return r.requestType === REQUEST_TYPES.SWAP || r.requestType === REQUEST_TYPES.MULTI_SWAP;
}

/** 時段 B 的純文字描述（無資料回傳空字串）：「2026-11-12 週四第三節 數學」。 */
export function describeSlotB(r) {
    const parts = [r.swapDate, `${r.swapWeekday || ''}${r.swapPeriod || ''}`.trim(), r.swapSubject]
        .map(v => String(v ?? '').trim()).filter(Boolean);
    return parts.join(' ');
}

/** 時段 A 的純文字描述：「2026-11-10 週二第二節 802 國文」。 */
export function describeSlotA(r) {
    const parts = [r.date, `${r.weekday || ''}${r.period || ''}`.trim(), r.className, r.subject]
        .map(v => String(v ?? '').trim()).filter(Boolean);
    return parts.join(' ');
}

function detailLine(label, valueHtml) {
    return `<div class="v2-pending-detail-line"><span class="v2-pending-detail-label">${label}</span>${valueHtml}</div>`;
}

/** 「待我同意」卡片：調課類顯示對方的時段 B；代課（v2.20 起也要代課教師同意）顯示要代誰的課。 */
export function renderConsentDetail(r) {
    if (!isSwapLike(r)) {
        if (r.requestType !== REQUEST_TYPES.SUBSTITUTE) return '';
        const who = r.originalTeacher || r.initiatedByName || '';
        return `<div class="v2-pending-detail">${detailLine('代誰的課', escapeHtml(who || '（未註明）'))}</div>`;
    }
    const slotB = describeSlotB(r);
    if (!slotB && !r.swapTeacher) return '';
    const who = r.swapTeacher ? `（${escapeHtml(r.swapTeacher)} 的課）` : '';
    return `<div class="v2-pending-detail">${detailLine('時段 B', `${escapeHtml(slotB || '（未註明）')}${who}`)}</div>`;
}

/**
 * 「待我審核」卡片：代課教師或時段 B、假別、字號、事由，以及同批調課。
 * 假別與事由的來源：私有明細優先，沒有就退回父文件上的 leaveTypeName／reason（舊資料放在父文件）。
 * 兩處都沒有值時，依「明細讀取狀態」區分，不可把「讀不到」顯示成「未填」：
 *   ok／missing（含未提供）→ 未填；loading → 讀取中…；error → 明細讀取失敗；denied → 無權檢視
 * @param {Object} r 申請（公開欄位）
 * @param {{leaveType?:string, leaveTypeName?:string, reason?:string}|null} detail 私有明細；null＝沒有或讀不到
 * @param {{detailState?:'ok'|'missing'|'loading'|'error'|'denied', detailError?:boolean, related?:Array}} [opts]
 *        detailState：明細讀取狀態；detailError：舊參數，等同 detailState:'error'；related：同批其他申請
 */
export function renderApprovalDetail(r, detail, { detailState = '', detailError = false, related = [] } = {}) {
    const state = detailError ? 'error' : (detailState || 'ok');
    const lines = [];
    if (isSwapLike(r)) {
        lines.push(detailLine('時段 B', `${escapeHtml(describeSlotB(r) || '（未註明）')}${r.swapTeacher ? `（${escapeHtml(r.swapTeacher)} 的課）` : ''}`));
    } else if (r.substituteTeacher) {
        lines.push(detailLine('代課教師', escapeHtml(r.substituteTeacher)));
    }
    const leaveName = (detail && (detail.leaveTypeName || detail.leaveType)) || r.leaveTypeName || '';
    const reasonText = (detail && detail.reason) || r.reason || '';
    const missingText = state === 'loading' ? '讀取中…'
        : state === 'error' ? '明細讀取失敗，請重新整理後再審核'
        : state === 'denied' ? '無權檢視'
        : '未填';
    const missingHtml = `<span class="v2-pending-detail-${state === 'ok' || state === 'missing' ? 'empty' : state}">${escapeHtml(missingText)}</span>`;
    lines.push(detailLine('假別', leaveName ? escapeHtml(leaveName) : missingHtml));
    if (r.docNumber) lines.push(detailLine('字號', escapeHtml(r.docNumber)));
    lines.push(detailLine('事由', reasonText ? escapeHtml(reasonText) : missingHtml));
    const others = Array.isArray(related) ? related.filter(x => x && x.reqId !== r.reqId) : [];
    if (others.length) {
        const shown = others.slice(0, 5).map(x =>
            `<li>${escapeHtml(describeSlotA(x))} ↔ ${escapeHtml(describeSlotB(x) || '（未註明）')}${x.swapTeacher ? `（${escapeHtml(x.swapTeacher)}）` : ''}</li>`).join('');
        const more = others.length > 5 ? `<li>另有 ${toNum(others.length - 5)} 筆</li>` : '';
        lines.push(detailLine(`同批調課（另 ${toNum(others.length)} 筆）`, `<ul class="v2-pending-related">${shown}${more}</ul>`));
    }
    return `<div class="v2-pending-detail" data-approval-detail="${escapeHtml(r.reqId)}">${lines.join('')}</div>`;
}

/* ===== 調代課紀錄「更多」彈窗（V1／V2 共用） ===== */

/** 已成立紀錄是否為調課（紀錄不一定帶 requestType，以 type 判斷；'swap' 為早期舊值）。 */
function isSwapRecord(r) {
    return r.type === '調課' || r.type === 'swap';
}

/**
 * 這筆紀錄所屬的「同一次送出」群組；單筆回傳 null。
 * 注意：不可用 isMultiSwap 判斷，單筆調課的 isMultiSwap 也是 true（見 app.js buildSwapRecord）。
 * @returns {{kind:'multi_swap'|'multi_course', field:string, id:string, total:number}|null}
 */
export function recordGroupInfo(r) {
    if (!r) return null;
    if (isSwapRecord(r) && r.batchId) {
        return { kind: 'multi_swap', field: 'batchId', id: String(r.batchId), total: toNum(r.batchSize) };
    }
    if (!isSwapRecord(r) && r.multiCourseGroupId) {
        return { kind: 'multi_course', field: 'multiCourseGroupId', id: String(r.multiCourseGroupId), total: toNum(r.multiCourseTotal) };
    }
    return null;
}

/** 同批排序鍵：id 為「基礎 id_序號」，序號即送出順序。 */
function groupOrder(r) {
    const n = Number(String(r.id ?? '').split('_').pop());
    return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
}

/** 群組內一筆的純文字：調課列出雙方時段與教師，代課列出代課教師。 */
export function describeGroupItem(r) {
    const a = describeSlotA(r);
    if (!isSwapRecord(r)) return `${a}：${r.originalTeacher || '？'} → ${r.substituteTeacher || '？'}`;
    const b = describeSlotB(r) || '（未註明）';
    if (r.isSelfSwap) return `${a} ↔ ${b}（${r.originalTeacher || '？'} 自行調課）`;
    return `${a}（${r.originalTeacher || '？'}） ↔ ${b}（${r.swapTeacher || r.substituteTeacher || '？'}）`;
}

function recordDetailRow(label, valueHtml) {
    return `<div class="detail-row"><span class="detail-label">${label}</span><span class="detail-value">${valueHtml}</span></div>`;
}

function renderRecordGroup(r, info, group) {
    const title = info.kind === 'multi_swap' ? '多重調課資訊' : '多節代課資訊';
    const wrap = (inner) => `<section class="record-detail-group"><h4>${title}</h4>${inner}</section>`;
    if (!group || group.state === 'loading') return wrap('<p class="muted">讀取同批資料中…</p>');
    if (group.state === 'error') return wrap('<p class="muted">同批資料讀取失敗，請關閉後再試一次。</p>');

    const keyOf = x => x.recordId || x.reqId || x.id;
    const items = [
        ...(group.records || []).map(x => ({ r: x, pending: false })),
        ...(group.pending || []).map(x => ({ r: x, pending: true })),
    ].sort((x, y) => groupOrder(x.r) - groupOrder(y.r) || String(x.r.createdAt || '').localeCompare(String(y.r.createdAt || '')));

    const established = (group.records || []).length + toNum(group.hiddenRecords);
    const inFlight = (group.pending || []).length + toNum(group.hiddenPending);
    const total = Math.max(info.total, established + inFlight);
    const counts = [`已成立 ${established} 筆`];
    if (inFlight) counts.push(`待同意／待核准 ${inFlight} 筆`);
    if (group.pendingUnknown) counts.push('是否有待處理申請無法確認');
    else if (total > established + inFlight) counts.push(`未成立或已刪除 ${total - established - inFlight} 筆`);

    const list = items.map(({ r: x, pending }) => {
        const self = keyOf(x) && keyOf(x) === keyOf(r);
        return `<li${self ? ' class="is-current"' : ''}>${escapeHtml(describeGroupItem(x))}`
            + `${self ? ' <span class="v2-status-tag approved">本筆</span>' : ''}`
            + `${pending ? ` ${stageLabel(x)}` : ''}</li>`;
    }).join('');
    const hidden = toNum(group.hiddenRecords) + toNum(group.hiddenPending);
    return wrap(`<p class="muted">同一次送出共 ${toNum(total)} 筆：${counts.join('、')}</p>`
        + `<ol class="record-detail-list">${list}</ol>`
        + `${hidden ? `<p class="muted">另有 ${hidden} 筆與您無關，未列出內容。</p>` : ''}`);
}

/**
 * 「更多」彈窗內容：完整欄位、請假假別與事由、多重調課／多節代課的同批各筆。
 * 所有資料值一律 escapeHtml()。
 * @param {Object} r 紀錄（假別、事由需已由呼叫端併入）
 * @param {{detailState?:'ok'|'loading'|'error'|'denied', group?:Object|null, leaveTypeName?:string}} [opts]
 *        detailState：假別事由讀取狀態，值為空時才影響文字，不可把「讀不到」顯示成「未填」
 *        group：{state, records, pending, hiddenRecords, hiddenPending, pendingUnknown}；單筆紀錄不看
 */
export function renderRecordDetail(r, { detailState = 'ok', group = null, leaveTypeName = '', consentNames = [] } = {}) {
    const swap = isSwapRecord(r);
    const info = recordGroupInfo(r);
    // 宣告只有 1 筆、同批也沒有其他筆：等同單筆，不顯示群組區
    const groupSize = group && group.state === 'ok'
        ? (group.records || []).length + (group.pending || []).length + toNum(group.hiddenRecords) + toNum(group.hiddenPending) : 0;
    const showGroup = info && !(info.total <= 1 && group && group.state === 'ok' && groupSize <= 1);
    // 全員同意的多重調課是一張申請、多位同意人（requestType multi_swap，無 batchId）
    const consentMulti = swap && r.requestType === REQUEST_TYPES.MULTI_SWAP;
    const typeText = (swap ? '調課' : (r.type || '代課'))
        + (showGroup ? (info.kind === 'multi_swap' ? '（多重調課）' : '（多節代課）') : '')
        + (consentMulti && !showGroup ? '（多重調課・全員同意）' : '')
        + (r.isSelfSwap ? '・教師自行調課' : '');
    const emptyText = ({ loading: '讀取中…', error: '讀取失敗，請關閉後再試一次', denied: '未填寫或無權檢視' })[detailState] || '未填寫';
    const empty = `<span class="muted">${emptyText}</span>`;
    const leave = leaveTypeName || r.leaveTypeName || r.leaveType || '';

    const rows = [recordDetailRow('異動類型', escapeHtml(typeText))];
    if (swap) {
        rows.push(recordDetailRow('時段 A', `${escapeHtml(describeSlotA(r) || '（未註明）')}<br>${escapeHtml(r.originalTeacher || '')}`));
        rows.push(recordDetailRow('時段 B', `${escapeHtml(describeSlotB(r) || '（未註明）')}<br>${escapeHtml(r.swapTeacher || r.substituteTeacher || '')}`));
        if (consentMulti) {
            rows.push(recordDetailRow('其他同意教師', consentNames === null ? '<span class="muted">讀取中…</span>'
                : consentNames.length ? escapeHtml(consentNames.join('、')) : '<span class="muted">（未記錄）</span>'));
        }
        rows.push(recordDetailRow('說明', r.reason ? escapeHtml(r.reason) : empty));
    } else {
        rows.push(recordDetailRow('日期節次', escapeHtml([r.date, `${r.weekday || ''}${r.period || ''}`].filter(Boolean).join(' '))));
        rows.push(recordDetailRow('班級科目', escapeHtml([r.className, r.subject].filter(Boolean).join(' '))));
        rows.push(recordDetailRow('原任課教師', escapeHtml(r.originalTeacher || '')));
        rows.push(recordDetailRow('代課教師', escapeHtml(r.substituteTeacher || '')));
        rows.push(recordDetailRow('請假假別', leave ? escapeHtml(leave) : empty));
        if (r.docNumber) rows.push(recordDetailRow('字號／證明', escapeHtml(r.docNumber)));
        rows.push(recordDetailRow('請假事由', r.reason ? escapeHtml(r.reason) : empty));
    }
    if (r.initiatedByName) rows.push(recordDetailRow('發起', escapeHtml(r.initiatedByName)));
    if (r.adminOperatorName) rows.push(recordDetailRow('代發人', escapeHtml(r.adminOperatorName)));
    if (r.approvedByName) rows.push(recordDetailRow('核准', escapeHtml(r.approvedByName)));
    if (r.createdAt) rows.push(recordDetailRow('建立時間', escapeHtml(fmtDate(r.createdAt))));
    if (r.approvedAt) rows.push(recordDetailRow('成立時間', escapeHtml(fmtDate(r.approvedAt))));
    return rows.join('') + (showGroup ? renderRecordGroup(r, info, group) : '');
}

/** 同意按鈕：純「同意」／「拒絕」。 */
export function consentActions(r) {
    const id = escapeHtml(r.reqId);
    return `<button class="btn btn-primary btn-sm v2-consent-btn" data-id="${id}">同意</button>
         <button class="btn btn-secondary btn-sm v2-reject-btn" data-id="${id}">不同意</button>`;
}

/**
 * 核准／駁回按鈕。blockedReason 非空（職務分離：自己發起的申請，見 approvalPolicy.js）時，核准鈕停用並以文字說明原因，
 * 駁回鈕保留（發起人自行駁回等同撤回，不受職務分離限制）。
 */
export function approvalActions(r, blockedReason = '') {
    const id = escapeHtml(r.reqId);
    const approve = blockedReason
        ? `<button class="btn btn-primary btn-sm v2-final-approve-btn" data-id="${id}" disabled aria-disabled="true" style="opacity:0.55;cursor:not-allowed;" title="${escapeHtml(blockedReason)}">核准並產生 PDF</button>
         <span class="muted v2-approve-blocked-note">${escapeHtml(blockedReason)}</span>`
        : `<button class="btn btn-primary btn-sm v2-final-approve-btn" data-id="${id}">核准並產生 PDF</button>`;
    return `${approve}
         <button class="btn btn-secondary btn-sm v2-reject-btn" data-id="${id}">駁回</button>`;
}

export function mineActions(r) {
    const id = escapeHtml(r.reqId);
    if (r.status === REQUEST_STATUS.REJECTED) {
        return `<button class="btn btn-secondary btn-sm v2-dismiss-btn" data-id="${id}">我知道了</button>`;
    }
    if (r.status === REQUEST_STATUS.APPROVED) return '';
    return `<button class="btn btn-danger btn-sm v2-cancel-btn" data-id="${id}">撤回</button>`;
}
