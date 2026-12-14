/**
 * 全流程操作 14：調代課紀錄「更多」彈窗
 *
 *   1. 主任：代課紀錄看得到請假假別與事由（私有明細）。
 *   2. 主任：多重調課列出同批各筆；冒用 batchId 的他人紀錄不混入；登出後彈窗內容清空。
 *   3. 多節代課列出同組，且含在途的申請。
 *   4. 一般教師：同批中與自己無關的只計數，不列內容。
 * 開頭自行 seed。
 */
import { loginStable, gotoTab, shot, realErrors, ACCOUNTS } from './helpers.mjs';
import { Suite, ok, includes } from '../scenarios/harness.mjs';
import { seedAll } from '../emulator/seed.mjs';
import { mustSetDoc, getDoc, deleteDoc } from '../emulator/emu-client.mjs';

/** 備份讀不到伺服器會直接中止（設計如此）；本機 emulator 偶發瞬斷，只對這種錯誤重試。 */
async function retryOffline(fn, times = 4) {
    for (let i = 1; ; i++) {
        try { return await fn(); }
        catch (e) {
            if (i >= times || !/from server|client is offline/.test(e.message)) throw e;
            await new Promise(r => setTimeout(r, 5000));
        }
    }
}

const sorted = v => Array.isArray(v) ? v.map(sorted)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v;
const same = (a, b, msg) => ok(JSON.stringify(sorted(a)) === JSON.stringify(sorted(b)), `${msg} 不一致：${JSON.stringify(a)} / ${JSON.stringify(b)}`);

const CONTENT = '#record-detail-content';

async function openMore(page, recordId) {
    // 課表送達前頁籤為鎖定（aria-disabled），等解鎖再操作（本機 emulator 約 30 秒以上）
    await page.waitForFunction(() => { const t = document.querySelector('[data-tab="records"]'); return t && t.getAttribute('aria-disabled') !== 'true' && !t.closest('[inert]'); }, null, { timeout: 120000 });
    await gotoTab(page, 'records', 1500);
    const btn = `.v2-record-more[data-id="${recordId}"]`;
    await page.waitForSelector(btn, { timeout: 90000 });
    await page.click(btn);
    await page.waitForSelector('#record-detail-modal:not(.hidden)', { timeout: 5000 });
    // 等補讀完成（本機 emulator 可能很慢）
    await page.waitForFunction(s => !/讀取中|讀取同批資料中/.test(document.querySelector(s).innerText), CONTENT, { timeout: 90000 });
    return page.innerText(CONTENT);
}

async function closeByEsc(page) {
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('record-detail-modal').classList.contains('hidden'), null, { timeout: 5000 });
}

export async function run(browser) {
    const suite = new Suite('操作 14：調代課紀錄「更多」');
    const seed = await seedAll({ quiet: true });
    const { fixture } = seed.alpha;
    const school = `schools/${fixture.preset.schoolId}`;
    const tpl = fixture.substituteRecords[0].public;
    const T = email => fixture.teachers.find(t => t.email === email);
    const [a, b, c] = [T(ACCOUNTS.teacherA), T(ACCOUNTS.teacherB), T(ACCOUNTS.teacherC)];

    const base = {
        semesterId: tpl.semesterId, status: 'approved', initiatedBy: a.teacherId, initiatedByName: a.name,
        originalTeacher: a.name, originalTeacherId: a.teacherId, className: '7年1班', subject: '國文', approvedByName: '測試組長',
    };
    const at = s => `2027-01-01T00:00:0${s}.000Z`;   // 比種子新，落在即時視窗最上面
    const sub = (i) => ({
        ...base, id: `900_${i}`, type: '代課', date: '2026-11-10', weekday: '週二', period: ['第一節', '第二節'][i],
        substituteTeacher: b.name, substituteTeacherId: b.teacherId, docNumber: '測字第123號',
        isMultiCourse: true, multiCourseGroupId: '900', multiCourseIndex: i, multiCourseTotal: 2,
        affectedTeacherIds: [a.teacherId, b.teacherId], createdAt: at(1),
    });
    const leg = (i, who) => ({
        ...base, id: `800_${i}`, type: '調課', date: `2026-11-1${i + 6}`, weekday: '週一', period: '第三節',
        swapDate: '2026-11-19', swapWeekday: '週四', swapPeriod: '第四節', swapSubject: '數學',
        swapTeacher: who.name, swapTeacherId: who.teacherId, substituteTeacher: who.name, substituteTeacherId: who.teacherId,
        isMultiSwap: true, batchId: '800', batchSize: 2, affectedTeacherIds: [a.teacherId, who.teacherId], createdAt: at(2),
    });
    const put = async (id, data, detail) => {
        await mustSetDoc(`${school}/substituteRecords/${id}`, data);
        if (detail) await mustSetDoc(`${school}/substituteRecords/${id}/private/detail`, { ...detail, allowedTeacherIds: data.affectedTeacherIds });
    };
    await put('more_sub0', sub(0), { leaveType: '公假', leaveTypeName: '公假', reason: '帶隊參加科展' });
    await put('more_leg0', leg(0, b), { leaveType: '調課', leaveTypeName: '調課', reason: '課程互換說明' });
    await put('more_leg1', leg(1, c), { leaveType: '調課', leaveTypeName: '調課', reason: '課程互換說明' });
    // 全員同意的多重調課：單一紀錄，第三位同意人只在 affectedTeacherIds
    await put('more_ms', { ...leg(0, b), id: 'ms_0', batchId: undefined, batchSize: undefined, requestType: 'multi_swap',
        className: '全員班', affectedTeacherIds: [a.teacherId, b.teacherId, c.teacherId] }, null);
    // 冒用 batchId：發起者不同
    await put('more_fake', { ...leg(1, c), id: '800_5', initiatedBy: c.teacherId, className: '冒用班' }, null);
    await mustSetDoc(`${school}/pendingRequests/more_req1`, {
        ...sub(1), requestType: 'substitute', status: 'pending_swap_consent', pendingConsentTeacherIds: [b.teacherId], swapConsents: {},
    });

    let errsBeforeOffline = 0, errsAfterOffline = 0;
    const { page } = await loginStable(browser, ACCOUNTS.director);
    try {
        await suite.case('主任：代課顯示請假假別、字號與事由，多節代課列出同組（含待同意）', async () => {
            const text = await openMore(page, 'more_sub0');
            for (const t of ['公假', '測字第123號', '帶隊參加科展', '多節代課資訊', '待同意', '已成立 1 筆、待同意／待核准 1 筆']) includes(text, t);
            await shot(page, '14-sub');
            await closeByEsc(page);
            ok((await page.textContent(CONTENT)) === '', '關閉後內容應清空');
        });
        await suite.case('主任：多重調課列出同批，冒用 batchId 的紀錄不混入', async () => {
            const text = await openMore(page, 'more_leg0');
            for (const t of ['多重調課資訊', '共 2 筆：已成立 2 筆', b.name, c.name, '本筆', '課程互換說明']) includes(text, t);
            ok(!text.includes('冒用班'), '不得混入他人紀錄');
            await page.setViewportSize({ width: 390, height: 844 });
            await shot(page, '14-swap-mobile');
            ok(await page.evaluate(s => { const e = document.querySelector(s); return e.scrollWidth <= e.clientWidth + 1; }, CONTENT), '手機版不可橫向溢出');
            await page.setViewportSize({ width: 1400, height: 950 });
            await shot(page, '14-swap');
        });
        await suite.case('全員同意多重調課：標示類型並列出其他同意教師', async () => {
            await closeByEsc(page);
            const text = await openMore(page, 'more_ms');
            includes(text, '多重調課・全員同意'); includes(text, c.name);
            await closeByEsc(page);
        });
        await suite.case('完整備份與學期封存都含這些資料；刪除後由備份還原逐欄一致，「更多」照常顯示', async () => {
            const paths = ['more_sub0', 'more_leg0', 'more_leg1'].flatMap(id => [`${school}/substituteRecords/${id}`, `${school}/substituteRecords/${id}/private/detail`]);
            const before = {};
            for (const p of paths) before[p] = (await getDoc(p)).data;

            // 與畫面「匯出完整備份」「學期封存」同一組模組與登入身分（套用 firestore.rules）
            const out = await retryOffline(() => page.evaluate(async (sid) => {
                const ctl = await import('./src/js/modules/v2/backupController.js');
                const svc = await import('./src/js/modules/v2/schoolDataService.js');
                const { text } = await ctl.buildCloudBackup();
                const archive = await svc.listSubstituteRecordsBySemesterForArchive(sid);
                const details = await svc.getRecordDetailsBulkStrict(archive.map(r => r.recordId));
                return { text, archive: archive.map(r => ({ ...r, private: details.get(r.recordId) || null })) };
            }, tpl.semesterId));
            const bk = JSON.parse(out.text);
            for (const id of ['more_sub0', 'more_leg0', 'more_leg1']) {
                const [pub, priv] = [before[`${school}/substituteRecords/${id}`], before[`${school}/substituteRecords/${id}/private/detail`]];
                const r = bk.substituteRecords.find(x => x.id === id);
                same(r.data, pub, `備份 ${id}`); same(r.private, priv, `備份 ${id} 明細`);
                const { recordId, private: ap, ...adata } = out.archive.find(x => x.recordId === id);
                same(adata, pub, `封存 ${id}`); same(ap, priv, `封存 ${id} 明細`);
            }
            const req = bk.pendingRequests.find(x => x.id === 'more_req1');
            ok(req && req.data.multiCourseGroupId === '900', '備份應含同批在途申請');

            for (const p of paths.slice().reverse()) await deleteDoc(p);
            const rep = await retryOffline(() => page.evaluate(async (text) => {
                const fmt = await import('./src/js/modules/v2/backupFormat.js');
                const svc = await import('./src/js/modules/v2/backupService.js');
                const v = await fmt.parseAndValidateBackupText(text, {});
                const cloud = fmt.cloudStateFromSections(await svc.collectCloudBackupSections({ includeDetails: false, includeImports: false }));
                const plan = fmt.planRestore({ backup: v.backup, cloud, currentSemesterId: cloud.currentSemester });
                const report = await svc.executeRestore({ backup: v.backup, plan, cloud, me: null });
                return { valid: v.ok, create: plan.records.create, report };
            }, out.text));
            ok(rep.valid && rep.report.ok, JSON.stringify(rep.report));
            ok(['more_sub0', 'more_leg0', 'more_leg1'].every(id => rep.create.includes(id)), `應補回三筆：${rep.create}`);
            for (const p of paths) same((await getDoc(p)).data, before[p], `還原 ${p}`);
            const text = await openMore(page, 'more_sub0');
            for (const t of ['公假', '測字第123號', '帶隊參加科展', '多節代課資訊']) includes(text, t);
        });
        await suite.case('月結算 Excel 明細含字號與事由（V2 從私有明細併回）', async () => {
            const rows = await page.evaluate(async () => {
                const app = window.app;
                // XLSX 不再於首屏載入；buildWorkbook 是同步函式，先確保函式庫就緒
                const { ensureXlsx } = await import('./src/js/modules/lazyVendor.js');
                await ensureXlsx();
                const { records, opts } = await app.prepareSettlement('115', '11');
                const data = app.settlementCalculator.calculate('115', '11', opts.segments[0].schedule, records, opts.segments[0].teachers, opts);
                const wb = app.settlementCalculator.buildWorkbook(data, '115', '11', records);
                return XLSX.utils.sheet_to_json(wb.Sheets['明細'], { header: 1 });
            });
            same(rows[2].slice(10), ['字號／證明', '事由'], '表頭');
            ok(rows.some(r => r[10] === '測字第123號' && r[11] === '帶隊參加科展'), '應有 more_sub0 的字號與事由');
        });
        await suite.case('離線時同批讀不到：顯示讀取失敗，不得宣稱已成立 0 筆', async () => {
            await closeByEsc(page);   // 上一案例最後開著「更多」
            errsBeforeOffline = page.errors.length;
            await page.context().setOffline(true);
            try {
                await page.click('.v2-record-more[data-id="more_leg0"]');
                await page.waitForFunction(s => /讀取失敗/.test(document.querySelector(s).innerText), CONTENT, { timeout: 60000 });
                const text = await page.innerText(CONTENT);
                ok(!/已成立 0 筆|未成立或已刪除/.test(text), text);
            } finally {
                await page.context().setOffline(false);
                errsAfterOffline = page.errors.length;
            }
            await closeByEsc(page);
        });
        await suite.case('登出時彈窗關閉且內容清空', async () => {
            await page.evaluate(() => window.firebaseModules.signOut(window.firebaseModules.getAuth()));
            await page.waitForFunction(s => document.getElementById('record-detail-modal').classList.contains('hidden')
                && document.querySelector(s).innerHTML === '', CONTENT, { timeout: 20000 });
        });
        await suite.case('過程沒有 console 錯誤', async () => {
            // 離線案例期間的網路錯誤是刻意製造的，不算
            const offline = new Set(page.errors.slice(errsBeforeOffline, errsAfterOffline));
            const errs = realErrors(page).filter(e => !/client is offline/.test(e) && !offline.has(e)); // emulator 偶發 offline，README 已記錄
            ok(errs.length === 0, errs.join('\n'));
        });
    } finally {
        await page.close().catch(() => {});
    }

    const { page: p2 } = await loginStable(browser, ACCOUNTS.teacherB);
    try {
        await suite.case('一般教師：同批中與自己無關者只計數；自己相關的假別事由看得到', async () => {
            const text = await openMore(p2, 'more_leg0');
            includes(text, '另有 1 筆與您無關');
            ok(!text.includes(c.name), '不得列出無關教師');
            await closeByEsc(p2);
            includes(await openMore(p2, 'more_sub0'), '帶隊參加科展');
            await shot(p2, '14-teacher');
        });
    } finally {
        await p2.close().catch(() => {});
    }
    return suite;
}
