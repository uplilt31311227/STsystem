/**
 * 全流程操作測試入口
 *
 * 需要三件事同時就緒：Firebase Emulator（npm run emu）、本機網頁伺服器（port 8000）、
 * 種好的假資料（npm run seed）。已知限制與現況見同目錄的 README.md。
 */

import { assertEnvironment, launchBrowser } from './helpers.mjs';
import { seedAll } from '../emulator/seed.mjs';

import { run as runStability }  from './e2e-00-login-stability.mjs';
import { run as runAuth }       from './e2e-01-auth.mjs';
import { run as runSubstitute } from './e2e-02-substitute-flow.mjs';
import { run as runAdmin }      from './e2e-03-admin-flows.mjs';
import { run as runPdfClear }   from './e2e-04-pdf-and-clear.mjs';
import { run as runPartTime }   from './e2e-05-parttime.mjs';
import { run as runSettleNums } from './e2e-06-settlement-numbers.mjs';
import { run as runSettleWeeks } from './e2e-07-settlement-weeks.mjs';
import { run as runV1NoWeeks } from './e2e-08-v1-no-weeks.mjs';
import { run as runBackup }  from './e2e-09-backup-restore.mjs';
import { run as runKeyboard } from './e2e-10-keyboard.mjs';
import { run as runPlatformAdmin } from './e2e-11-platform-admin.mjs';
import { run as runSchoolFinder } from './e2e-12-school-finder.mjs';
import { run as runRecordMore } from './e2e-14-record-more.mjs';

const SUITES = [
    { name: '登入穩定度', run: runStability },
    { name: '登入與角色可見範圍', run: runAuth },
    { name: '代課申請與審核', run: runSubstitute },
    // 以下兩組會改動資料，排在最後；順序不可調換：
    //   03 會覆寫全校課表，04 最後一案會把紀錄與待審請求整個清空。
    { name: '課表匯入／月結算／學期切換', run: runAdmin },
    { name: 'PDF 輸出／清除所有資料', run: runPdfClear },
    // 05、06 開頭各自重新 seed（再覆寫成自己的資料），不依賴前面 suite 的狀態，所以排在 04 清空之後；
    // 06 會把課表與紀錄換成手算黃金資料，必須在最後。
    { name: '兼課教師勾選', run: runPartTime },
    { name: '月結算畫面數字（手算）', run: runSettleNums },
    // 07 開頭自行 seed 並清除 config/settlement，不依賴 06 的狀態。
    { name: '月結算上課週數設定／日曆帶入', run: runSettleWeeks },
    { name: 'V1 不顯示週數設定', run: runV1NoWeeks },
    // 10 開頭自行 seed；只做申請與對話框操作（會留下幾筆在途申請），排在 09 之前讓 09 重新 seed 清掉。
    { name: '鍵盤走查與對話框無障礙', run: runKeyboard },
    // 11 開頭自行 seed；以 platformAdmin 進入甲、乙校並核准一筆申請，排在 09 之前讓 09 重新 seed 清掉。
    { name: 'platformAdmin 進入學校與核准職務分離', run: runPlatformAdmin },
    // 12 開頭自行 seed；外部帳號搜尋學校並送出申請，排在 09 之前讓 09 重新 seed 清掉。
    { name: '找學校（教育部學校代碼）', run: runSchoolFinder },
    { name: '調代課紀錄「更多」', run: runRecordMore },
    // 09 開頭自行 seed；會刪紀錄再以備份還原（破壞性），排在最後。
    { name: '雲端完整備份與還原', run: runBackup },
];

async function main() {
    console.log('\n══════ STsystem 全流程操作測試 ══════');
    await assertEnvironment();

    console.log('▶ 種入假資料…');
    await seedAll({ quiet: true });

    const browser = await launchBrowser();
    const suites = [];
    try {
        for (const s of SUITES) {
            console.log(`▶ ${s.name}…`);
            suites.push(await s.run(browser));
        }
    } finally {
        await browser.close();
    }

    suites.forEach(s => s.print());

    const total  = suites.reduce((n, s) => n + s.cases.length, 0);
    const passed = suites.reduce((n, s) => n + s.passed, 0);

    console.log('\n══════ 總計 ══════');
    for (const s of suites) {
        console.log(`  ${s.failed ? '❌' : '✅'} ${s.title}：${s.passed}/${s.cases.length}`);
    }
    console.log(`  ── 合計 ${passed}/${total} 通過`);

    const gaps = suites.flatMap(s => s.gaps);
    if (gaps.length) {
        console.log(`\n══════ 測試中確認的行為與限制（${gaps.length} 項）══════`);
        for (const g of gaps) {
            console.log(`  • ${g.name}\n    ${g.knownGap}`);
        }
    }

    console.log('\nℹ 本機 emulator 的 Firestore 查詢很慢（bootstrap 8～75 秒），整組耗時偏長是正常的；'
              + '成因與實測數字見 test/e2e/README.md。');
    process.exit(passed === total ? 0 : 1);
}

main().catch(err => {
    console.error('\n💥 執行器異常：', err.message);
    process.exit(2);
});
