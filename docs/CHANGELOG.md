---
created: 2026-03-12
updated: 2026-12-21
tags:
  - changelog
---

# 版本紀錄

---

## [2026-12-21] 安全強化：教師只能為自己的課發起調代課（已部署 2026-12-21）

- **firestore.rules v2.21**：教師建立調代課申請時，原任課教師（`originalTeacherId`）必須是發起人本人。原本教師可把別人填成原任課教師，對方同意後組長即可核准，原任課教師本人從未表示同意。
- **組長、主任代發不受影響**：兩者代發走直接登記（`adminCreate`），不產生申請。
- **前端**：送出申請前同樣檢查，不符時提示「教師只能為自己的課發起調代課；要替其他教師申請，請洽組長或主任代為登記」，不寫入。一般教師的「原任課教師」欄位本來就鎖定本人，正常操作不會看到此訊息。
- **核准前檢查**：`checkConsentCoverage` 加上原任課教師須為發起人，擋 v2.21 之前建立的舊申請（正式庫 2026-12-19 備份時在途申請為 0）。
- **測試**：`rules-v221.mjs` 新增 F 組（15 項；舊 rules 下 F 組失敗）、`test-consent-coverage.mjs` 33 項、`rules-v2-matrix` X08／X09 setup 補原任課教師。

## [2026-12-20] 修正：rules v2.21 建立學期設定時 null 學期可通過（已部署 2026-12-21）

- `config/main` 建立時（主任刪除後重建、平台管理員建校）若 `currentSemester` 為 `null`，原本會走「維持原值」分支而通過格式檢查，使整校依學期的寫入失效。現在建立時一律須為標準格式字串。
- 獨立驗收時發現；`rules-v221.mjs` E 組補 null 案（14 項，舊 rules 下 2 項失敗）。

## [2026-12-19] 安全強化：rules v2.21 與核准前同意檢查（已部署 2026-12-20）

- **firestore.rules v2.21**：
  - 教師建立調課／多重調課申請時，同意名單必須包含對方教師，且不可有重複 id（重複時同意人永遠無法完成同意）。
  - 目前學期（`config/main.currentSemester`）只能維持原值，或改成標準格式且尚未封存的學期；既有值不可移除，主任重建此文件時必須帶目前學期，平台管理員建立新學校時也須為標準格式。避免誤改後全校寫入失效或已封存學期被重新開啟。
  - 月結算設定與九年級畢業設定文件不可刪除（只能經各自的欄位白名單規則改寫）。
- **核准前檢查**：組長／主任核准時，先以伺服器名冊確認申請上每位教師的 id 與姓名一致（原任課教師必須有 id），調課與多重調課的對方教師必須已同意；不符時中止並提示駁回，讀不到名冊也中止。v2.20 之前建立的代課申請（單簽、沒有同意紀錄）與校外代課教師（不在名冊）不受影響；發起人本人的自我調課不檢查。
  - **注意**：申請送出後才在教師管理更改姓名或刪除教師，該筆申請會無法核准（訊息會說明可能是改名），需駁回後重新申請。
- **多重調課建立**：同意名單一律包含對方教師；取不到對方教師 id 時，在送出前就以中文說明中止。
- **測試**：新增 `test-consent-coverage.mjs`（29 項）、`test/emulator/rules-v221.mjs`（14 案）；既有測試資料補上對方教師 id、同意紀錄與名冊，對齊前端實際寫入的形狀。
- **未改動 `cloud-functions/` 與 `index.html`**；部署方式見 `DEPLOYMENT.md`「rules v2.21」。

## [2026-12-19] 修正：九年級畢業設定在啟動時離線，連線恢復後自動補套用（已部署 2026-12-20）

- **問題**：九年級畢業設定只在啟動時讀取一次；當下若連不上 Firestore，會提示錯誤，但要重新整理才會套用，期間推薦與衝堂判斷都以「九年級未排除」計算。
- **修正**：讀取因連線問題失敗時，照常顯示錯誤，另於背景以單一文件監聽等候連線恢復；只採用伺服器確認的資料，收到即套用並退訂，並提示「連線已恢復，已套用九年級畢業設定」。權限不足等其他錯誤不補套用。
  - 補套用時設定頁的九年級開關與生效日期一律改為雲端值，確保畫面與實際套用的狀態一致；若使用者在等候期間動過這兩個欄位，提示會說明尚未儲存的修改已還原。
  - 讀取等候期間若切換身分或登出，讀取結果與補套用一律作廢。
  - 若套用後「九年級是否排除」改變，且申請表單已選課程，沿用既有保護：清除步驟三之後的選擇並提示重選。
  - 身分切換或登出時，等候中的補套用一律作廢。
- **月結算週數設定**：讀取失敗時本來就停用輸入並提供重試鈕，計算時也會重新讀取、讀不到即中止，本次不改。
- **測試**：新增 `test-grade9-offline-recovery.mjs`（33 項）；另以真瀏覽器搭配 emulator 實測「封鎖連線 → 步驟失敗 → 解除封鎖 → 自動補套用」。
- **未改動 `firestore.rules`、`cloud-functions/` 與 `index.html`**。

## [2026-12-19] 修正：教師名冊寫入前去重改以伺服器為準、提示用詞統一、測試口徑整理（已部署 2026-12-20）

- **教師名冊去重改讀伺服器**：「從課表匯入教師」、名冊 CSV 匯入（含預覽）、新增教師、指定 email 四個入口，寫入前的去重判斷原本會在離線時拿到本機快取（可能殘缺或為空），進而重複建檔。現改為只讀伺服器名冊；連不上伺服器即中止、不寫入任何資料，並提示「目前無法連線到伺服器確認教師名冊…」。權限不足、登入逾時等其他錯誤照原樣顯示。課表匯入後的背景自動同步失敗時只記錄，不打斷主流程。
- **從課表匯入教師**：姓名比對改用共用正規化（全半形空白差異視為同一人），同一批內同名只建一筆。
- **學校代碼別名查詢**只認自有屬性。
- **用詞**：核准與紀錄儲存後的重印提示統一為「可至調代課紀錄重印」。
- **測試**：`test-teacher-dedup.mjs` 補離線中止、權限錯誤原樣拋出、同批同名案例；`test-school-codes.mjs` 補一筆案例；e2e 新增 `codeErrors()`（只濾除 Firestore 離線訊息並印出筆數），`e2e-01`／`07`／`14`／`15` 統一使用；prop 測試檔頭註解修正。
- **未改動 `firestore.rules`、`cloud-functions/` 與 `index.html`**。

## [2026-12-15] 修正：離線時舊資料偵測不再誤判為「沒有舊資料」（已部署 2026-12-17）

- **問題**：教師管理頁開啟時，若當下 Firestore 暫時無法連線，系統會把「讀不到」當成「沒有 V1 舊資料」，畫面沒有任何提示；雲端與瀏覽器本機兩個來源也因單側失敗而一併漏掉。
- **修正**：
  - 偵測結果新增 `status`（`ready`／`unknown`／`error`）、`retryable`、`firestoreFailed` 三個欄位，既有欄位不變。雲端暫時無法連線時回報 `unknown` 並保留已讀到的本機來源；其他錯誤（例如權限不足）回報 `error`，不自動重試。
  - 教師管理頁先顯示表格，舊資料偵測改在背景進行，不再阻塞渲染；結果只更新頁面上方的提示區，不重繪表格，進行中的欄位輸入不受影響。
  - 離線時於背景自動重試（間隔 2、4、8、15、30、30 秒，連同初次最多 7 次）；重試用盡後顯示「重新檢查」鈕，並可隨時按「立即重試」。
  - 離線期間另以單一文件監聽等候連線恢復：只接受伺服器確認的快照，收到即自動退訂並進入確定結果，毋須按任何按鈕；重試用盡後監聽仍待命，不增加重試請求次數（整輪上限仍為 7 次）。正常連線時不建立監聽。
  - 單次偵測請求加上 15 秒逾時上限：連線看似正常卻長時間沒有回應時，逾時後視同暫時無法連線並照常重試，不再無限等待。
  - 身分切換、登出、重新渲染、切換到其他頁籤與離開頁面時，進行中的偵測與排程一律取消，晚到的結果不會寫入畫面；點到尚未開放、不會切頁的頁籤不受影響。從瀏覽器上一頁快取還原頁面時，若仍在教師管理頁且尚無確定結果，會重新偵測。
  - 無法確認時不顯示遷移卡，也不讀寫「已處理，不再顯示」的記錄；備份與遷移仍維持「讀不到雲端就中止、不寫入任何資料」。
- **測試**：`test-legacy-migration.mjs` 補離線偵測與嚴格中止案例；新增 `test-legacy-retry-dom.mjs`（真瀏覽器、可控假計時器，含連線恢復自癒、取消與防疊加、逾時與新舊版本混用）；`e2e-13` 改為等偵測有確定結果再判斷卡片，三個案例的業務斷言不變。
- **未改動 `firestore.rules`、`cloud-functions/` 與 `index.html`**；對先前過渡版本新增 0 個跨檔靜態具名匯入（新版頁面搭配舊版服務檔時，會安全略過連線恢復監聽）。

## [2026-12-14] 優化：第三方函式庫按需載入、讀取與運算加速、修正數項前端缺陷、補強自動化測試（已部署 2026-12-17）

- **第三方函式庫改為按需載入**：首屏不再下載 PapaParse、jsPDF、SheetJS、html2canvas（共 4 個函式庫），改由新模組 `modules/lazyVendor.js` 在第一次使用（課表 CSV／Excel 匯入、名冊 CSV 批次匯入、月結算 Excel 匯出、各 PDF 產生）時才載入。網址、版本、SHA-384 SRI 與 `crossorigin` 不變，CSP 不變。載入有 20 秒逾時，逾時或失敗後會清除殘留腳本，可再試一次；若遇連線掛住未回應，仍須重新整理頁面（錯誤訊息已如此提示）。頁面載入後才斷線時，首次使用這些功能需要連線，恢復連線即可。
- **紀錄明細讀取去重**：啟動預讀與即時訂閱首次快照會幾乎同時補讀同一批紀錄的私有明細，已在途的紀錄改為共用同一個請求；失敗不快取，切換身分或登出時清空。
- **教師名冊短時顯示快取**：只用在「讀取同意書時把教師 id 對照成姓名」的純顯示處，同一所學校 60 秒內複用結果；空結果與本機快取的結果不進快取，讀取前先固定學校路徑；教師新增、修改、刪除、還原名冊、登出與切換身分時作廢。所有會影響寫入決策的讀取維持每次直讀伺服器。
- **純運算加速（輸出語意不變）**：`findScheduleImpact`、`sortRecordsForView`、`applySwapsToSchedule`、`getRecommendations` 改用索引與預先分組，公開介面與輸出不變。
- **行為變更**：推薦引擎的診斷日誌預設不再輸出。需要時在瀏覽器開發者工具主控台輸入 `globalThis.__ST_DEBUG = true`（重新整理後失效），或 `localStorage.setItem('stsystem.debug.recommend', '1')`（持久，`localStorage.removeItem('stsystem.debug.recommend')` 關閉）。
- **修正**：
  - 課表重匯入與刪師的影響分析、待辦卡片提示：非由申請建立（缺少來源申請編號）的已成立調課紀錄，過去可能被一併誤排除而漏列，現會正確列出受影響紀錄；不影響寫入、月結算或權限。
  - 衝堂檢查排除自身紀錄時，同時比對紀錄編號。
  - 課表的星期與節次正規化不再誤認物件內建屬性名稱。
  - `safeUrl` 拒絕以雙斜線或反斜線開頭的網址。
  - 代課／調課紀錄儲存後若 PDF 產生失敗，會重置流程並提示「紀錄已儲存」，避免重複送出。
  - 課表狀態區顯示錯誤時，改以非破壞性方式切換，不再移除狀態區的子元素。
  - 課表編輯器編輯課程時按「刪除」，確認視窗現在會顯示在編輯視窗之上，滑鼠可直接點選（新增確認視窗專用層級，樣式表版號 2.8.6）。
  - V2 核准申請後，若 PDF 產生失敗，不再接著顯示「已核准並產生 PDF」；改為只顯示失敗原因與「已核准，可至紀錄頁重印」。核准本身不受影響。
  - 切換身分時，進行中的待辦清單預讀結果不再寫回新身分的畫面（請求期間身分已改變即丟棄成功與失敗結果）。
- **清理**：移除 `app.js` 中已無呼叫點的 `onTeacherSelected()`（原記於 ISSUES_LOG 的死碼待刪清單）、15 個零引用函式與方法等，詳見 2026-12-13 條目。
- **移除未使用的 jsPDF-AutoTable**：全專案沒有任何呼叫，PDF 一律以 html2canvas 轉圖後貼入 jsPDF；移除後 PDF 載入由「jsPDF 載入完才載入外掛」改為 jsPDF 與 html2canvas 並行，最壞逾時由約 40 秒降為 20 秒，並少一個第三方腳本來源的失敗點。CSP 不變，PDF 輸出與移除前逐頁一致。
- **測試**：新增 `fast-check` 開發依賴（`devDependencies`，固定 4.11.0）與屬性測試（`npm run test:prop`）、按需載入與讀取快取的離線單元測試（含教師新增寫入進行中被讀取時快取失效時機的測試）。
- **未改動 `firestore.rules` 與 `cloud-functions/`**；部署順序與回退注意事項見 `docs/DEPLOYMENT.md`「前端按需載入函式庫的兩階段部署」。

## [2026-12-13] 清理：移除休眠死碼與過時檔案、收斂 PDF 版面重複碼（已部署 2026-12-17）

- 移除一次性 114-2 課表 Python 腳本 5 支，`main.py`、`read_excel.ps1`、`export_csv.ps1`、`test/run_tests.py` 停止追蹤（已列 `.gitignore`，本機檔保留）。
- 移除全專案零呼叫的休眠函式與方法（資料管理、課表解析、推薦引擎、PDF 結算表、角色判斷、紀錄編輯、`app.js` 5 個舊事件方法等），並移除對應的舊結算表測試案例。
- 移除 7 支過時手動測試（`test/v2-*-test.js`、`test/test-runner.html`），`docs/V2_PERMISSION_SYSTEM.md`、`docs/V2_E2E_CHECKLIST.md` 已標註移除與替代測試。
- `pdfGenerator.js` 把 3 組逐字重複的 HTML 版面區塊收進內部函式；改前改後以 4 組固定輸入比對，HTML 字元與逐頁點陣皆無差異。
- 抽出 `getCurrentAcademicYear`（`semesterUtils.js`）、`extractSchoolNameFromFileName`（新模組 `schoolName.js`）、`collectAffectedSwapSlots`（`slotOccupancy.js`），`app.js` 改為委派，並補屬性測試。
- 未改動 `firestore.rules`、`cloud-functions/`、結算輸出與權限語意；`google-apps-script/Code.gs` 與 `settlementCalculator.js` 維持原樣。
- 測試：`npm run check`、`npm test`、`npm run test:prop` 全過。

## [2026-12-06] 修正：平台管理員輸入 183511 顯示「找不到學校」（2026-12-06 已部署）

- 原因：選校畫面把輸入的代碼原樣當 schoolId，教育部代碼 `183511` 沒有轉成正式站的 `inhu`；而 `inhu` 早於學校名錄（`schoolDirectory`）機制，名錄裡沒有它，所以清單顯示「學校名錄沒有資料」。
- 手動輸入代碼與本機殘留的舊選擇都先經 `schoolIdForCode` 轉換（183511 → inhu）；選校清單補上別名表裡、名錄沒有的學校（校名取自教育部代碼檔）。只改前端，未動資料與 rules。v2-app.js 0.1.30。
- 測試：`e2e-11-platform-admin.mjs` 新增 2 案（清單出現 inhu、輸入 183511 進入、殘留 183511 自動轉換），7/7。
## [2026-12-06] 調代課紀錄新增排序按鈕（2026-12-06 已部署）

- V2 紀錄頁篩選列下方新增「排序」按鈕列：最新建立（預設）、日期（新→舊）、日期（舊→新）、原教師、班級、類型。同日依節次先後；班級用數字感知排序（7年2班 在 7年10班 之前）；同值以日期新→舊為次要鍵。選擇記在本機（`stsystem.v2.recordsSort`），重新整理後保留。
- 只排序目前已載入的紀錄（即時視窗＋載入更多、日期篩選或歷史學期查詢結果），不改查詢與資料。排序邏輯在新模組 `modules/v2/recordSort.js`。
- 快取版本 CSS 2.8.5、v2-app.js 0.1.29。
- 測試：`test/test-record-sort.mjs`（已加入 `npm test`）、`test/e2e/e2e-15-records-sort.mjs`（7/7）。
## [2026-12-01] 平台管理員的角色標籤改為「管理員」（2026-12-01 已部署）

- 畫面右上角：平台管理員身分登入時，標籤由「教務主任」改為「管理員」；只改顯示，權限與資料不變。v2-app.js 0.1.28。

## [2026-11-30] 調代課紀錄新增「更多」按鈕：請假事由與多重調課資訊（尚未部署）

- V2 紀錄表每列新增「更多」，彈窗顯示異動類型、時段、請假假別、字號／證明、請假事由、發起／代發／核准人與時間；讀不到假別事由時區分「讀取中／讀取失敗／未填寫或無權檢視」，不顯示成未填。
- 多重調課（同 `batchId`）與一次多節代課（同 `multiCourseGroupId`）列出同批各筆、標示本筆，並統計已成立、待同意／待核准、未成立或已刪除。同批以 `filterSameBatch` 排除冒用批次 id 者；一般教師沿用紀錄頁可見範圍，與自己無關的只計數。
- 「全員同意」的多重調課（一張申請、多位同意人）標示「多重調課・全員同意」並列出其他同意教師；同批紀錄改只讀伺服器，離線時顯示讀取失敗，不會誤報「已成立 0 筆」，本筆一律計入已成立。
- V1 彈窗改用同一個渲染函式（`htmlRows.renderRecordDetail`），修正調課被顯示成「代課」。關閉彈窗、登出或換身份時清空內容。
- 月結算 Excel「明細」分頁最後新增「字號／證明」「事由」兩欄（調課為互換說明），既有欄位位置不變；V2 事由由私有明細併回。
- 未改動 `firestore.rules` 與資料結構。快取版本 CSS 2.8.4、app.js 1.14.11、v2-app.js 0.1.27。
- 測試：`test-html-escape`（內容、跳脫、邊界）、`test/e2e/e2e-14-record-more.mjs`；匯出／備份／還原對假別、事由、字號、同批欄位的逐欄一致由 `test-backup-restore`、`scripts-firestore-backup`、e2e-14 驗證。

## [2026-11-23] 代課改為雙簽：教師發起代課須經代課教師同意（rules v2.20，2026-11-24 已部署）

規格（使用者確認）：主任與教學組長建立調代課直接成立（`adminCreate`，不變）；一般教師發起的代課、調課、多重調課都要對方同意，再經組長／主任核准才成立；全校紀錄與月結算只有組長、主任看得到（畫面限制，rules 層維持校內成員可讀父文件，衝堂檢查與代課推薦需要，假別與事由仍在私有明細）。
- **流程**：代課（`substitute`）由 `create → pending_approval` 改為 `create → pending_swap_consent（代課教師同意）→ pending_approval → 核准`，沿用調課的 `consentRequest`。`createRequest` 以 `substituteTeacherId` 組成同意名單，缺代課教師或代課教師為發起人本人時丟錯。已在 `pending_approval` 的舊代課申請照常可核准。
- **rules v2.20**：`isTeacherPendingCreate` 的 substitute 分支改為 `status == 'pending_swap_consent'`、`substituteTeacherId` 為非空字串且不等於發起人、`pendingConsentTeacherIds == [substituteTeacherId]`。舊形狀（直接 `pending_approval`、空名單）一律 DENY。
- **畫面**：待辦頁「待我同意・調課」改為「待我同意・代課／調課」；代課的同意卡片顯示「代誰的課」；送出訊息改為「已送出給代課教師 ○○ 同意……」；多節代課合併通知文字同步修改。
- **衝堂**：待同意中的代課申請本來就算佔用（標示「（待同意中）」），不會被重複指派；`scenario-05` 補上此案。
- **測試**：`test-html-escape`（代課同意卡片內容與跳脫）、`scenario-02`／`scenario-05`（代課雙簽、跳過同意被拒、第三者同意被拒）、規則測試多支改用新形狀並新增攻擊案例、`e2e-02` 完整流程改為教師送出 → 代課教師同意 → 組長核准。

## [2026-11-23] 備份納入 V1 個人雲端資料；遷移舊資料防重複寫入（尚未部署）

- **備份**：`scripts/firestore-backup.js backup` 預設多備份 `users/{uid}/data/substituteSystem`（V1 個人雲端文件，不屬於任何學校）為 `v1UserData.json`，用 collection group query（`runQuery`，collectionId `data`、allDescendants）取得後只收路徑完全符合者，格式與既有檔相同（原始 REST document）；印出每份文件的 `substituteRecords` 筆數（uid 只印前 6 碼）。`--include-v1=false` 可略過。`restore` 預設不寫回 V1（計畫只提示份數），需 `--restore-v1` 才還原，`--dry-run` 行為不變。新增 `test/emulator/scripts-firestore-backup.mjs`（掛進 `test:rules-all`）：2 份目標文件、1 份無關 `users/*/data/*`、1 份 `schools/*/data/substituteSystem` 同名誘餌，驗證只收正確路徑、預設不還原、帶旗標才還原且內容相同。
- **遷移防重複**：`migrateLegacyRecords()` 的既有紀錄改用 `listAllSubstituteRecordsForClear()`、名冊改用新增的 `listTeachersFromServer()`（皆 `getDocsFromServer`），不再用可能回傳殘缺本機快取的 `getDocs`；`listTeachers()` 行為不變。讀不到伺服器重試 3 次，仍失敗就在寫入前丟出中文錯誤（「無法從伺服器讀取…遷移已中止、未寫入任何資料」），UI 沿用既有 `notifyError` 顯示。既有 key 集合包含已軟刪除紀錄（使用者刪掉的遷移紀錄不因重跑復活）。`test/test-legacy-migration.mjs` 新增案例：快取殘缺不影響結果、重跑冪等、軟刪除不復活、伺服器讀取失敗不寫入、重試成功、寫入中途失敗後重跑只補缺。

## [2026-11-20] 找學校：教育部學校代碼搜尋（尚未部署）

登入後尚未綁定學校的使用者，不必再手打學校代碼。
- **資料**：新增 `scripts/fetch-school-codes.mjs`（`npm run update-school-codes`），從 teach.k12ea.gov.tw/qschool 抓全國學校代碼，只留國小、國中、高中，輸出 `src/data/school-codes.json`（簡寫鍵，欄位說明在腳本檔頭與檔內 `fields`）。同代碼的高中與附設國中合併成一筆（`l` 為學制陣列，高中校名為主名，其餘放 `a`）。抓到筆數低於 3500 時拒絕覆寫。
- **純邏輯**：新增 `modules/v2/schoolCodes.js`（正規化：臺台同字、全形轉半形、去空白、不分大小寫；搜尋排序：代碼完全相符、代碼開頭、校名開頭、校名包含、縣市加校名；`schoolIdForCode`：別名表 `183511→inhu`，其餘為小寫代碼；`loadSchoolCodes` 同源載入含快取，fetch 可注入）。
- **登入遮罩**：「加入既有學校」與「申請開通新學校」兩區合併為一個「找學校」搜尋框（ARIA combobox/listbox，上下鍵、Enter、Esc，輸入防抖，無結果顯示「找不到符合的學校」；`modules/v2/schoolPicker.js`）。選到已在使用的學校（別名命中或 schoolDirectory 已有）顯示「此校已在使用本系統」與「加入」鈕，沿用 `upsertUserDirectoryEntry` 後 reload；尚未使用則顯示申請表單，校名與代碼自動帶入且唯讀，`desiredSchoolId` 為學校代碼（小寫）。送出前再確認一次代碼是否已被開通。審核中／已核准／已駁回卡片與 email 驗證畫面不變。
- **平台管理員審核**：待審申請顯示教育部資料（縣市、行政區、學制、校名）；代碼不在名單內顯示警告，不擋核准。
- **未改動**：`firestore.rules`、申請文件欄位、CSP（`connect-src` 本來就含 `'self'`）。`.github/workflows/static.yml` 已複製整個 `src/`，`src/data/` 自動發布。
- **驗收後修正**：`approveApplication` 拒絕別名代碼（如 183511→inhu，避免建出重複學校），審核頁對別名代碼明示「請駁回」；駁回原因在登入後第一眼顯示（不必先選學校）；搜尋正規化加入國民中學→國中、國民小學→國小、高級中學→高中，且每校比對字串只算一次；名單載入失敗有「重試」鈕，審核頁載入失敗明示「無法對照教育部名單」；抓取腳本逐列驗證（代碼格式、學制、縣市結尾）並在筆數比舊檔掉超過 10% 時拒寫。新增 `test/test-school-picker-dom.mjs`（候選清單 XSS、重試、鍵盤、失焦關閉）。打字後在防抖期間或首次載入期間 Tab 離開，清單不再重新展開；審核頁的別名警告改為先於「名單載入失敗」判斷。快取版本 CSS 2.8.3、v2-app.js 0.1.25。
- **測試**：新增 `test/test-school-codes.mjs`（掛進 `npm test`）、`test/e2e/e2e-12-school-finder.mjs`；`test-p8-ui` 的學校代碼說明檢查、e2e-01 的遮罩文字斷言改為「找學校」。index.html 快取版本 CSS 2.8.2、v2-app.js 0.1.24。

## [2026-11-20] P10 code-review 修正（rules v2.19 與前端，尚未部署）

整條分支（master...HEAD）跑 code-review 後修正，獨立驗收一輪有條件放行，補修後通過。細節見根目錄 `CHANGELOG.md`。

- **rules v2.19**：config 通用主任規則的 create/update 排除 `recordsLock`、`grade9`，delete 排除 `recordsLock`。主任與 platformAdmin 不能直接或以「刪除再重建」回退序號，也不能不經白名單寫 grade9。
- 多重調課批次含自我調課時，其餘在途申請可以回滾撤回；回滾撤回筆數與提示文字依實際結果。
- `safeUrl` 判斷 scheme 前移除控制字元；假別名稱、明細節次排序改讀共用模組；結算節數去重抽成共用 helper，黃金值不變。
- 登入遮罩：SDK 載入失敗時直接顯示原因與「重新整理」鈕；首字圓章用教師姓名。

## [2026-11-19] 資安審計 P9 批次 D（使用者體驗，尚未部署）

- 文案與回饋：依角色的「課表尚未匯入」文案、教師端「送出申請」與持續提示、多節代課合併通知、改日期不清空假別、操作日誌中文化、錯誤訊息中文對照（`errorText.js`）、撤回／駁回／刪除後的回饋。
- 無障礙與樣式：header 顯示學校｜學期、載入中遮罩、課表編輯格可鍵盤操作、44px 關閉鈕、頭像破圖改首字圓章、reduced-motion、列印樣式。
- 修正批次 C 引入的迴歸：V2 登入後頁首不切換（看不到姓名與登出鈕）。

## [2026-11-18] 資安審計 P9 批次 B、C（尚未部署）

- **B 計算邏輯**：姓名比對正規化（存檔保留原字串）、半天假不誤擋調課、全天請假教師在推薦中排最後、PDF 與 app.js 日期改本地解析。
- **C 前端流程**：V2 下停用 V1 個人雲端同步、備份還原的欄位白名單／學期變動中止／中文錯誤／較舊月結算設定預設不覆寫／納入 grade9、逐人門檻三方合併、共用節次常數（含第八節）、公付假別改讀對照表。

---

## [2026-11-17] 紀錄與申請的學期歸屬改依日期推算（rules v2.18 與前端，尚未部署）

使用者 2026-11-17 決定（LC-L7／LF-M8）：`semesterId` 依該筆 `date` 推算，不再取建立（核准）當下的目前學期。

- **推算**：新增 `semesterUtils.semesterIdForDate(date, semesters)`（純函式）與 `resolveWritableSemester`。學期有起訖日時依起訖日判斷，空檔或重疊回 `ok:false`；正式資料沒有起訖日，退回台灣學制預設（8/1–1/31 上學期、2/1–7/31 下學期）。寫入前另檢查落在目前學期±1 的窗口內。
- **前端**：自我調課、申請建立、核准成立、組長代發與批次都經 `schoolDataService.resolveSemesterIdForDate`；推不出來在寫入前丟 `SemesterUnresolvable`。待審申請與紀錄列表的即時視窗改涵蓋相鄰學期（待審含上一學期）。開新學期前的「在途申請」檢查仍只算目前學期。
- **rules v2.18**：create 允許目前學期或「相鄰且與 date 一致」的學期（前一學期須未封存）；組長 update／delete 與四個 private/detail 父文件鎖由「目前學期」放寬為「目前學期或更晚」。archives、課表鎖、主任刪除不變。
- **既有資料**：新增 `scripts/realign-semester-id.js`（預設 dry-run，`--apply` 才寫，已封存學期不自動改）。月結算依日期取資料，不受 `semesterId` 影響。
- **測試**：`test/emulator/rules-semester-by-date`（17 案，掛進 `test:rules-all`，變異測試見回報）、`test/test-semester-for-date`、`test/test-realign-semester-id`。
- **A2-2 驗收補修**：開新學期前檢查全部在途申請（`pendingBlockingSemesterSwitch`）；rules「等於目前學期」分支也要求 date 與 semesterId 一致、update 改 date 須仍屬同學期、update／delete／private 父文件上限為目前學期＋1；核准先推算學期再寫明細；待辦卡片標示補登／預登；備份還原只放行日期屬於目前學期的紀錄；realign 腳本加未知旗標檢查與 updateTime 前置條件；預登申請核准時改用該學期自己的課表（不退回舊版單一文件）。
- **需要處理的既有測試**：`test/test-html-escape.mjs` 第 288 行 `createPendingRequest({ ...evil, status })` 沒有 `date`，新語意下無法推算學期而丟錯；測試輸入需補 `date: '2026-11-10'`（期望值不變）。

---

## [2026-11-17] 資安審計 P9 批次 A2（rules v2.17 與前端，尚未部署）

使用者 2026-11-17 的三項權限決定。

- **初始主任白名單在學校有正式主任後自動失效**（SB-L9）：`config/main.directorEstablished` 旗標為 true 時，`isInitialDirector` 恆為 false，白名單的所有特例（bootstrap 建教師檔、補登自己 role、config 讀取後備、日誌 actor.role 後備）一併失效。旗標只進不退：client（含主任、platformAdmin）不可改回 false、改成非布林、拿掉欄位，也不可刪除已確立的 `config/main`。前端 `authGuardV2` 在「教師檔為 director（或舊 admin）且已有 mapping」的使用者登入時補設旗標，涵蓋所有產生正式主任的路徑；旗標為 true 時也不再走白名單分支。既有正式庫另有 `scripts/set-director-established.js`（預設 dry-run、`--apply` 才寫；沒有已登入過的正式主任時預設拒絕）。
- **platformAdmin 為全系統最高、不可移除的管理員**：每所學校都視同主任（`isDirector`／`isApprover` 加 `isPlatformAdmin()` 分支，讀取走 `canReadSchool`），不需是成員，不受該校名冊、角色、白名單、旗標、刪除操作影響。`platformAdmins/{uid}` 維持 client 完全不可寫（create／update／delete 全擋，含 platformAdmin 本人）；不保留、也不存在「platformAdmin 建立 platformAdmin」的路徑，新增只能由 `scripts/bootstrap-platform-admin.js`（Admin 憑證，信箱以參數給、不寫進 repo）。這取代檔頭第 9 點「platformAdmin 不能讀任何學校的 config」的舊設計，相關說明與註解已同步更新。前端：platformAdmin 登入後先選學校（學校名錄＋手動輸入代碼；也可選「以一般教師身分登入我所屬的學校」），進入後以主任身分操作，頂端橫幅與名稱標示「平台管理員」，可隨時「切換學校」。platformAdmin 沒有教師檔，前端以 uid 當 teacherId，`approvedBy`／`rejectedBy`／日誌 `actor.teacherId` 接受 uid。**核准開通新學校**原本靠「config/main 對 platformAdmin 只有 create 權限」擋住覆寫既有學校，v2.17 起改由前端建校前明確檢查 `config/main` 是否已存在。
- **職務分離：核准者不可核准自己發起的申請**（SB-I7）：`pendingRequests` 核准轉換要求 `initiatedBy` 不是核准者自己（登入 uid 或 mapping 的 teacherId），唯一例外是自我調課且不牽涉他人（`isSelfSwap`、換走與換進教師都是本人、無同意人）；組長代教師發起的申請（`initiatedBy` 是被代發的教師）不受影響；駁回不受限；platformAdmin 同樣適用。前端在自己發起的申請上停用「核准並產生 PDF」並說明原因（新增 `approvalPolicy.js`，與 rules 逐條對齊），`approveRequest` 也先擋下。範圍：組長／主任的「代發」（`adminCreate`）是直接成立紀錄、不經核准，不在此規則涵蓋範圍。
- **測試**：新增 `test/emulator/rules-p9-authz`（20 案，每個攻擊案例配前端形狀的 ALLOW 對照組，每案獨立建新學校與帳號）、`test/emulator/mutate-p9`（變異測試：暫時拿掉新限制，確認對應攻擊案例轉為 ALLOW 而失敗，並還原後位元組比對）、`test/emulator/scripts-p9-admin`（兩支 Admin 腳本對 emulator 實跑）、`test/emulator/probe-rules-limits`（文件存取與運算式上限量測，v2.16 對照 v2.17）、`test/test-p9-authz`（前端：職務分離、authGuard 旗標、platformAdmin 身分、核准開校守門，38 項）。另新增瀏覽器 e2e `test/e2e/e2e-11-platform-admin`（platformAdmin 選校、以主任身分進入甲／乙校、橫幅與名稱標示、自己發起的申請核准鈕停用、核准他人申請後 approvedBy 為 uid、不存在的學校代碼進不去），已掛進 `run-e2e`。
- **文件存取量測**（emulator，單筆請求上限 10、batch／transaction 上限 20）：v2.17 最壞路徑為「組長核准交易」16／20，與 v2.16 相同；platformAdmin 核准交易 14／20；首次登入自建 userMappings 由 4 增為 5／10（多一次 platformAdmins 的 exists）；其餘路徑與 v2.16 相同。運算式上限（1000）：emulator 無法直接回報用量，以追加探針單位量剩餘額度，v2.17 比 v2.16 多用 0～4 個探針單位（核准交易 19→17、config 更新 57→53，其餘 0～1），最壞路徑仍有餘裕；詳見 DEPLOYMENT.md「rules v2.17」。
- **需要處理的既有測試**：`test/scenarios/scenario-04-isolation.mjs` 的「平台管理者不可讀取任何學校的業務資料」斷言 platformAdmin 讀 config 與紀錄會被拒，與使用者的新決定直接衝突，依指示未修改，交由協調者處理（`test:scenarios` 為 95/96，唯一失敗即此案）。

---

## [2026-11-17] 資安審計 P9 批次 A（rules v2.16 與前端，尚未部署）

- **主任不可刪自己的教師檔**（SB-L8）：避免把自己鎖在系統外；刪別人與第二位主任刪主任檔不受影響。
- **組長改教師檔的欄位白名單**（PL-T1）：組長只能改領域、導師班級、兼課（教師管理頁實際會寫的欄位），並限制型別與長度；組長改不了任何人（含主任）的姓名、email、角色。主任與本人更新 authProvider 的路徑不變。
- **撤回、關閉駁回、刪紀錄時一併刪除假別事由明細**（LF-L2）：rules 開放 approver（紀錄側限目前學期）與申請的發起人刪除 `private/detail`；前端以交易或 batch 同時刪明細與父文件（原子），舊 rules 被拒時退回只刪父文件並記錄 `detail_delete_failed`；有明細的申請在父文件標記 `hasDetail`，核准時明細遺失會中止。
- **測試**：新增 `test/emulator/rules-teacher-fields`（23 案，每個攻擊案例配前端形狀的 ALLOW 對照組），掛進 `test:rules-all`。

---

## [2026-11-16] 使用者體驗（P8；純前端，尚未部署）

- **待辦卡片補齊決策資訊**：「待我同意」的調課卡片顯示時段 B（日期、星期節次、科目、對方教師）；「待我審核」卡片顯示代課教師或時段 B、假別、公文字號、事由，以及同一批次的其他調課。假別與事由讀自私有明細，以 reqId 快取；待辦頁先用已有快取立即畫出三區卡片，尚無明細的卡片顯示「讀取中…」，讀完只更新各卡片的明細區（登出或切換身份後的舊讀取結果會丟棄，不寫回快取）。沒有私有明細時退回父文件上的假別與事由（舊資料）；兩處都沒有才顯示「未填」；讀不到則依原因顯示「明細讀取失敗」（網路等錯誤）或「無權檢視」（permission-denied），不會誤顯示成「未填」。新增只讀的 `getRequestDetailsBulkWithStatus`，既有 `getRequestDetailsBulk` 行為不變。所有新欄位都經既有的跳脫函式輸出。另：modalA11y 焦點還原重試期間若已有其他對話框開啟則放棄；課表上傳區移除 role=button 內巢狀的 `<label>`（點擊與鍵盤行為不變）；`app.js`、`v2-app.js` 快取參數升為 1.14.5、0.1.17。
- **「其他教師需同意」對話框**：標題改為「還有其他教師需要一併同意嗎？」，新增「取消」鈕（取消、Esc 都是放棄這次送出，與「僅雙方調課」不同）、名單搜尋框與已勾選人數。
- **新教師首次登入**：登入遮罩說明學校代碼是什麼（分辨各校的英文代號，不是密碼、不需保密）、向教學組長或教務主任詢問、輸入一次即可；「申請開通新學校」標明僅學校負責人使用。畫面與公告都不寫出實際代碼。`docs/ANNOUNCEMENT-115-1.md` 同步補上學校代碼、手機重新整理與狀態查詢位置。
- **登入遮罩可捲動**：小螢幕上內容超出視窗時可上下捲動，卡片在手機縮小內距。
- **對話框統一**：新增 `modalA11y.js`，全站對話框共用：`role="dialog"`、`aria-modal`、標題關聯、開啟時焦點移入、關閉後焦點還原（按鈕因防連點暫時停用時會等它恢復再還原）、Esc 關閉、Tab 不離開對話框。含輸入欄位的對話框（拒絕原因、新增教師、Email 登入、課程編輯、同名教師選擇、其他教師需同意）點背景不再關閉；沒有輸入的（確認框、預覽、紀錄詳情）仍可點背景關閉。`richDialog.js`、`confirmDialog`、靜態對話框與 v2 動態對話框都改走這一份；同名教師選擇框補上 Esc 與焦點管理。
- **鍵盤與螢幕報讀**：異動類型 radio 與多節開關改為視覺隱藏但可聚焦（原本 `display:none`），焦點時畫出焦點環；可選課程格與推薦項目改為原生按鈕並帶 `aria-pressed`（狀態隨選取同步）、課程格有「班級 科目，星期節次」名稱；上傳區可聚焦、Enter／空白鍵開啟檔案選擇；課程標籤移除鈕、對話框關閉鈕、通知關閉鈕有名稱；通知容器為 live region。
- **色彩對比**：次要文字、鎖定頁籤、組長與 B 時段標籤、推薦標籤（導師、請假、空堂）、課表空堂、月結算增減、推薦已選理由、空清單、必填星號、頁尾文字調整到 WCAG AA 4.5:1；輸入框框線與焦點環達 3:1（原 1.23 與 1.43）。鎖定頁籤改用虛線框與底色表示，不再用透明度。
- **CDN 腳本加 `defer`**：PapaParse、jsPDF、AutoTable、SheetJS、html2canvas 不再阻擋首屏；執行順序仍在 module 腳本之前，SRI 與 CSP 不變。CSS 版本參數升為 2.7.0 以更新快取。
- **防連點補齊**：「我知道了」（清除已拒絕申請）、刪除教師、刪除紀錄、從課表匯入教師、名冊 CSV 匯入、下載 PDF 六處加上處理中停用與互斥；從課表匯入教師原本失敗時沒有任何提示，一併補上。
- **測試**：新增 `test-p8-contrast`（讀 CSS 規則與 tokens 算對比，列修前修後）、`test-p8-ui`（CDN defer、對話框共用、鍵盤控制項、防連點、學校代碼說明的靜態檢查），`test-html-escape` 涵蓋新卡片欄位；新增 `e2e-10-keyboard`（只用鍵盤完成代課與調課申請，驗證對話框 Esc、焦點、點背景）。

---

## [2026-11-15] 月結算正確性（P7；前端與 rules v2.15，尚未部署）

- **依月份所屬學期結算**：月結算取該月所屬學期的課表與名冊（8 至 1 月屬上學期、2 至 7 月屬下學期），不再一律用目前學期。補算上學期月份時，原定時數與超鐘點不會被新學期課表影響；該學期沒有課表時明確提示並中止，不會改用其他學期的資料代算。結果表上方顯示「使用哪個學期的課表與名冊計算」。計算核心支援分段（各段各自的課表、名冊與週數），目前每個月只有一段。
- **教師集合改為名冊、課表與當月紀錄的聯集**：已離職或不在名冊的代課者不再消失，列在結算表並加註警示；姓名比對先去除前後空白與全形空白；名冊內同一人重複不再算兩列；同名教師依紀錄上的 teacherId 分開計算代課與被代課，課表只記姓名，無法區分節數時兩人都暫以該姓名的節數計並提示人工確認；紀錄沒有 teacherId 又無法判斷是哪位同名教師時另列一行，不併入任何一位。
- **每週節數去重**：同一教師同一星期同一節次的完全重複列、合班（同節次多個班級）只算 1 節；課表「上課頻率」欄為 2 的隔週課算 0.5 節（匯入時保留該欄）。
- **核准時讀不到私有明細會中止**：核准時讀申請的假別明細若失敗（網路中斷、逾時等），整個核准中止並提示重試，不再當成「沒有明細」建立缺假別的紀錄（否則公假、喪假等會被誤扣時數）。申請本來就沒有明細時仍可核准。
- **假別補齊**：新增婚假、產假、陪產假、公傷假、流產假（不扣原任課教師時數）與家庭照顧假、生理假（扣時數，比照事假、病假）。所有假別是否扣時數集中在 `src/js/modules/leaveTypes.js` 的對照表，既有假別行為不變；請假表單的假別選單同步增加。是否扣時數屬校務規定，學校另有做法時只需改該表。
- **超鐘點門檻可逐人設定**：設定頁「月結算上課週數」卡片新增「每人每週基本授課節數」文字框（每行「姓名,節數」，沒列的教師仍是每週 20 節）；存在雲端 `config/settlement`，只有教務主任與教學組長可讀寫。
- **行事曆判讀修正**：標題含「不放假」「照常上課」不再算放假；只影響部分年級的停課（例如九年級畢旅停課）不再扣全校上課週數，從日曆帶入週數時列出這些事件供人工確認；標題寫明全校者仍算放假。
- **九年級已畢業改存雲端**：設定存在 `config/grade9`（所有成員可讀、只有教務主任與教學組長可寫），只在設定當時的學期有效、換學期自動恢復為未畢業；可選填生效日期，生效日之前九年級課程仍照常計入。設定頁開關旁新增生效日期欄。生效判斷以「今天」為準。
- **結算查詢不再使用過期快取**：月結算與匯出 Excel 每次都重新查詢當月紀錄；核准申請後清除日期範圍查詢快取；查詢進行中遇到清除，舊結果不會寫回快取。
- **結算改以 teacherId 對應紀錄**：紀錄上的原任課與代課教師 teacherId 優先於姓名，解決同名與姓名不一致造成的漏算、重複算。
- **rules v2.15**：`config/settlement` 增加可選欄位 `weeklyBaseByTeacher`（map，最多 400 筆）；新增 `config/grade9`（欄位白名單、型別與長度限制）。
- **一次結算的讀取量**：目前學期的月份不增加讀取；回頭結算其他學期時多讀 1 份該學期課表文件（同一工作階段內快取）；紀錄查詢每次 1 次範圍查詢（原本同月份重複產生會命中快取，現在每次重查，匯出 Excel 再查一次）。
- **驗收補修（2026-11-15）**：課表不存在或是空殼（長度 0）的學期，月結算一律中止，不再產生原定與超鐘點全為 0 的結算；提示改為如實說明歷史學期無法補匯入、請洽系統管理者（目前學期缺課表才提示去匯入）。名冊沒有 teacherId、同名兩位以上時，沒有 teacherId 的同名紀錄不再默默算給第一位，另列一行「無法判斷是哪一位」並警示（與紀錄順序無關）。結算失敗時隱藏上一份結果、清空來源標示與警示並停用匯出鈕。逐人門檻沒有任何設定時不寫入該欄位，舊 rules 下週數設定仍可儲存。名冊外但紀錄中出現的人一律列入（移除相容開關 includeUnlisted）。完全重複的隔週列（同班同節）只算 0.5 節。「全年級停課」「七、八、九年級停課」視為全校放假。月結算 Excel 加「備註」欄（名冊外、同名附 teacherId 尾碼與任教班級、無法判斷是哪一位）與「警示」分頁，只在有特殊列或警示時才出現。九年級設定說明改為如實描述影響推薦與衝突判斷、月結算不套用。
- **複驗補修（2026-11-16）**：名冊只有一筆（或課表只記姓名、名冊沒有 teacherId）的教師，在當月紀錄中出現兩個以上 teacherId（例如刪除教師後再新建同名教師）時，課表每週節數只計入一列（名冊對得上的 id；名冊沒有 id 則為紀錄中最先出現的 id），其餘列原定時數為 0，避免原定時數與超鐘點被重複計算；所有相關列加警示與 Excel 備註，請確認並合併後再發放。名冊確有兩筆同名教師時維持原行為。「無法判斷是哪一位」那一列不再同時被警示為不在名冊內。月結算缺課表的提示依學期先後區分：過去學期說明無法補匯入，未來學期說明該學期尚未開始，目前學期請先匯入課表。課表教師數不到名冊一半時加警示（只警示，不中止、不改數字）。測試補強：e2e-06 新增以歷史學期自己的課表計算的案例。
- **測試**：新增 `test-p7-settlement`（手算固定資料集，涵蓋離職代課者、同名教師、合班、重複列、隔週課、各假別、逐人門檻、行事曆例外、九年級設定、核准讀明細失敗）、`test-p7-settlement-regression`（一般情況修前修後輸出逐欄相同）、`test/emulator/rules-p7-config`（rules v2.15）。

---

## [2026-11-14] 衝堂與申請流程修補（P6；前端與 rules v2.14，尚未部署）

- **調課時段 B 算已佔用**：同一班同一節被調課換走任課者後，不能再為被換走的老師申請代課或調課；送出前檢查另以調課日期（時段 B）查詢紀錄與在途申請，核准重驗與組長代發改比對「班級時段」（不只教師本人），V1 路徑與推薦引擎同步。被調進來的老師請假仍可正常申請。
- **同節重複請假**：同一班同一節同一位原任課教師已有代課紀錄時，換另一位代課者也無法再核准成立。
- **當日有效課表**：請假的課表格、互換課程清單、代課推薦與衝堂檢查，都先套用該日已成立的調課；被調進來的節次可以請假派代，被調走的老師當日該節視為空堂。被調動的格子標示「（調課後）」。
- **多重調課批次**：核准前檢查同批其他申請，有被駁回、或已被撤回而筆數不足時不可單獨核准；組長駁回其中一筆時同批在途申請一併駁回；撤回其中一筆時同批在途申請一併撤回，同批已有核准成立者不可單獨撤回剩下的。組長代發的批次改為全有或全無（同一個交易寫入，任一筆衝堂或失敗整批都不成立）；一般教師批次中途失敗時自動撤回已建立的申請。
- **撤回前檢查狀態**：撤回改在交易內確認申請仍在途才刪除；已核准成立的申請不可撤回，並顯示說明。
- **併發保護**：核准與組長代發的衝堂重驗搭配 `config/recordsLock` 序號鎖（rules v2.14，seq 只能加 1），同節雙核准、同一張申請雙核准、組長代發連點，都只成立一筆。
- **防連點**：送出、加入批次、整批送出、核准、同意、撤回按鈕處理中會停用並顯示「處理中…」，同一動作不重複送出。
- **課表異動影響**：重新匯入或還原課表、刪除教師之後，列出受影響的在途申請與未來紀錄（教師已不在名單、該節任課者已不同），待辦卡片與紀錄列另標示「課表已變更」；只提示，不自動修改資料。
- **同名教師**：送出申請時同名教師不再取名單第一筆；發起人本人優先，否則跳出選擇畫面，取消則不送出。`findTeacherByName` 遇到同名回傳空值。
- **rules v2.14**：新增 `config/recordsLock`（approver 可寫，欄位白名單，seq 建立為 1、之後剛好加 1）；`substituteRecords`／`pendingRequests` 規則未改。部署順序：前端與 rules（v2.13＋v2.14）必須同時上線。舊 rules 的 config 只允許主任寫入，新前端在舊 rules 下，教學組長的核准與代發會全部被拒；v2.13 又要求前端先上，所以不能任一方單獨先上。
- **P6 驗收補修**：協同教學（同班同節兩位教師）的有效課表與請假判斷改為連教師一起比對（核准重驗只在需要時多讀一次週課表）；教師自我調課後可為時段 B 請假；當日有效課表改為只查 `date==D`／`swapDate==D` 兩個等值查詢並快取（修前每次換教師或日期讀前後 31 天）；清空教師或日期時作廢進行中的課表查詢，等待期間先清空課表格；送出警告顯示實際衝突的日期節次，在途申請說明為已有待審的申請；同名教師選擇視窗取消不再記為寫入失敗。
- **P6 收尾修正**：序號鎖重試之間加入指數成長加隨機抖動的退避（重試次數增為 8 次，總等待上限約數秒，用盡後的訊息不變），多位組長或連點同時成立時後送者不再無謂地被要求重試；協同教學判斷需要課表但課表讀不到或為空時，仍擋下核准，但訊息明確標示「無法確認當日課表，請稍後再試」，不當作衝堂；核准前預讀不到申請或狀態已不是在途時，直接中止並回報「已不存在／已被處理」，不再略過衝堂重驗進入交易。
- **測試**：新增 `test-p6-audit-repro`（審計重現情境，修前會紅）、`test-p6-slot-occupancy`、`test-p6-guards`、`test-p6-services`、`test-p6-coteach-selfswap`、`test-p6-day-records`、`test-p6-schedule-race`（掛入 `npm test`）；`test/emulator/rules-records-lock.mjs`、`test/emulator/p6-concurrency.mjs`（掛入 `test:rules-all`）。`test-html-escape` 的 `renderRecordRow` 呼叫形狀檢查放寬為允許第三個參數。

---

## [2026-11-12] V1 寫入迴圈再發處置：帳單綁定解除、預覽站補修正、斷線門檻調為 TWD 500

- **事故**：2026-11-11 08:05–21:44 UTC（台灣 11/11 16:05–11/12 05:44）`users/{uid}/data/substituteSystem` 再次被迴圈寫入（每 30 分鐘約 2,500 次，`version` 570,307 → 710,407），當月花費由 TWD 319.22 升到 414.01。帳單數字延遲約 5–7 小時，迴圈停止後費用仍持續入帳到 11/12 04:39 UTC。
- **根因**：迴圈修正（`02c857a`）只上了正式站；預覽站 `STsystem-preview` 仍為 `7a215d4`，且 V1 轉址排除預覽站、兩站共用 Firestore。
- **帳單**：2026-11-12 08:49 UTC 執行 `gcloud billing projects unlink stsystem-9d5fe`，專案退回免費方案、斷線函式停止。同日 14:05 UTC（台灣 22:05）重新綁定。
- **斷線函式重新部署**：Node 20 執行環境已被 GCP 停用，無法只更新環境變數；改以 `--runtime=nodejs22` 重新部署（`engines.node` 20 → 22，revision `billing-kill-switch-00005-quk`），並設 `DISARMED_UNTIL=2026-12-01T08:00:00Z`。模擬訊息驗證回報 `已暫停至 2026-12-01`。**11 月剩餘期間無自動斷線**，12/1 起恢復。
- **預覽站**：快轉至 `1e38682`（= master），回朔分支 `backup-pre-preview-update-20261112`；Pages `built`，curl 確認線上 `app.js`／`dataManager.js` 含 `fromRealtime`。
- **斷線門檻**：預算 `b31a4d41` 金額由 TWD 1000 調為 500 並改名「STsystem 自動斷線 TWD 500」；函式以預算金額為門檻，未重新部署。
- **斷線函式檢查**：設定正確（`DRY_RUN=false`），11/10 起 111 次預算通知皆記錄 `未達門檻`、無 WARNING 以上日誌；未觸發屬設計內行為。
- 文件：`docs/ISSUES_LOG.md`、`docs/DEPLOYMENT.md`、`docs/BILLING-KILL-SWITCH.md` 已更新。

---

## [2026-11-11] 資料遺失類修補：雲端備份／還原、開新學期不覆寫、課表匯入預覽與並行保護（前端；rules 草稿待套用）

- **備份**：設定頁「匯出完整備份」在 V2 改為匯出雲端資料（各學期課表、各學期調代課紀錄含 private/detail、待審申請、教師名冊、學校設定、匯入紀錄中繼資料；格式版本 1，含 schoolId／匯出時間／匯出者／筆數／內容雜湊）。approver 可用；分頁讀取不受查詢上限截斷；有進度與防連點。V1 的本機備份／還原區塊在 V2 下隱藏。
- **還原**：僅主任；驗證檔案（學校不符、V1 舊格式、封存檔、截斷／竄改一律拒絕並說明）→ 預覽（筆數、與雲端差異、不會還原的清單）→ 輸入確認字樣 → 還原前自動下載目前狀態備份 → 分批寫入，失敗回報已完成與未完成，可重跑補缺。
- **清除所有資料**：確認文案改為與實際能力一致；兩道確認後強制先下載完整備份並請使用者確認已存檔，備份失敗即中止。
- **開新學期**：目標學期課表已存在時只切換 `currentSemester`、不寫課表（舊流程會把它整份覆寫成空殼）；全新學期的 config 與空課表改在同一個 transaction（需 rules v2.13-A，未部署時退回先 config 再建立並以 `expected:null` 不覆寫既有）；確認框改寫並修正錯誤的復原建議。
- **課表匯入**：解析後先顯示預覽（目標學期、節數／班級／教師數、與現有課表的差異、略過列彙整）才寫入；目標學期與今天推算的學期不同時要求勾選確認；覆寫非空課表時，同一次寫入留下 `pre_import` 匯入前備份，可從「匯入紀錄」還原。
- **並行保護**：`saveSchedule` 改為 transaction，帶 `version`＋`updatedAt` 前置條件；他人已更新則拒寫並提示重新載入；以空資料覆寫非空課表一律擋下（清除所有資料以 `allowEmpty` 明確放行）。
- **測試**：新增 `test-schedule-write-guard`／`test-schedule-import-preview`／`test-backup-restore`（掛入 `npm test`）、`test/emulator/rules-backup-restore.mjs`、`e2e-09-backup-restore`；`e2e-03`（匯入需確認預覽）與 `e2e-04`（清除前強制備份）更新。
- **驗收後修正（兩輪獨立驗收）**：
  - 還原補回的教師預設不恢復登入資格：教師檔的信箱欄位留空、不建立登入綁定，原信箱只顯示在預覽與結果訊息，由教務主任之後到教師管理填回；預覽中勾選「同時恢復登入綁定」才連同信箱一起補回。
  - 還原與匯出的失敗訊息改為中文：連不到伺服器時說明「備份沒有產生」，清除前備份失敗會說明清除已中止、資料沒有被刪除，還原前備份失敗會說明沒有寫入任何資料；移除不適用匯出的「恢復網路後會自動同步」提示，原始錯誤仍寫入 console。
  - 還原計畫的「目前學期」改取剛從伺服器讀到的設定；正式執行前重算計畫時，補回的教師只限預覽列過的人，名冊在預覽後有變動則不補回並提示重新執行。
  - 備份檔 `meta.excluded` 對登入綁定的說明改為與實際行為一致；補測試（教師信箱填回流程、錯誤訊息、預覽後名冊變動、單獨集合／文件讀取失敗時匯出中止）與 emulator 案例。

---

## [2026-11-11] 資安修補 v2.12b：驗收補強（firestore.rules，尚未部署）

- **H-1** 近 1MB 文件：自我調課 `approvedAt` 套時間驗證；`pendingConsentTeacherIds`／private `allowedTeacherIds` 的每個元素限字串、長度、不含 `< > "`（`idList20`／`idList30`）；教師自改 `authProvider` 限 `google.com`／`password` 與 ISO `updatedAt`。
- **H-2** 操作日誌 `details` 改為「單一限長 JSON 字串」（≤10000 字元；新增 `logDetails.js` 的 `packDetails`，超大內容截斷成摘要，日誌不會遺失）；舊資料的 map 仍可讀（日誌頁與 `filterLogsForCurrent` 同時相容）。
- **M-1** approver 只能在對應狀態轉換時寫核准／駁回欄位（狀態不變時不得改任何欄位），時間須為近期 ISO。**M-2** 日誌 `actor.role` 須與教師檔 role 一致（`admin` 視同 `director`，白名單主任例外）。**M-3** approver 更新紀錄改欄位白名單＋安全字元＋限長。**M-4** 同意後名單長度須恰少一人。
- **L** id／batchId 格式與型別；案件文字欄位 null 不再造成 evaluation error；時間欄位加絕對下界 2026-03-01；`swapConsents` 須為 map；`attemptedAt`／`userDirectory.createdAt` 限長。前端 `writeV2Record` 送出前先檢查 `< > "` 與長度，給明確繁中訊息。
- **測試**：新增 `rules-hardening`（14 案，每項攻擊配前端形狀 ALLOW 對照）；`rules-workflows` 的核准改用真正的交易；`rules-identity` 撤銷斷言改為有效 payload 並配對照組。

---


## [2026-11-10] 資安修補：身分與授權（firestore.rules v2.12，尚未部署）

- **H1 搶註**：白名單主任、成員資格、userMappings 自建、emailIndex 讀取一律要求 `email_verified == true`；前端新增「email 尚未驗證」遮罩（說明、重寄驗證信、驗證後繼續），註冊成功自動寄驗證信。
- **H2 mapping 撤銷**：成員資格要求 mapping 指向的教師檔存在且 email 與登入者相符；`deleteTeacher`／`updateTeacher`（email 異動）同批次刪除對應 userMappings；新增 `scripts/cleanup-orphan-mappings.js`（預設 dry-run，`--yes` 才刪，並先備份）。
- **M1** 同意人只能變動自己那一筆；approver 不得繞過同意階段。**M2/L4** private/detail 限本人或 approver、docId 鎖 `detail`。**M3** 稽核日誌 actor 須為本人、timestamp 不得為未來、欄位／長度上限。**M4** `users/{uid}/**` 收斂為 `users/{uid}/data/substituteSystem`。**M5/M6** 申請與自我調課紀錄欄位白名單、保留欄位 `reqId`／`recordId` 禁用、長度與未來時間限制。附帶 L2、L3、L5、L6。
- **測試**：新增 `rules-identity`（17）、`rules-consent`（7）、`rules-field-whitelist`（25）、`rules-workflows`（13，前端形狀全流程）、`rules-v1-backup`（5）；`npm run test:rules-all` 一次跑全部規則測試。
- **部署順序與相容性**：見 `docs/ISSUES_LOG.md` 的「v2.12 上線前注意」。

---

## [2026-11-10] 帳單自動斷線（TWD 1000）與多層預算警報

- **預算警報**（只寄信）：沿用 Firebase 自動建立的 TWD 250，新增帳單帳戶層級 TWD 300、500（實際 50%／90%／100%、預測 100%）。
- **自動斷線**：新增 `cloud-functions/billing-kill-switch/`（Cloud Functions gen2、asia-east1、Node 20）。預算「STsystem 自動斷線 TWD 1000」→ Pub/Sub `billing-kill-switch` → 函式；當月實際花費 ≥ 1000 時呼叫 Cloud Billing API 解除 stsystem-9d5fe 的帳單綁定。只認指定的預算 ID 與帳單帳戶、只看實際花費不看預測。專屬 service account 只有 `billing.projectManager`、`browser`、`run.invoker`、`eventarc.eventReceiver`（`browser` 是 DRY_RUN 驗證時發現缺少後補上）。
- stsystem-9d5fe 重新綁回帳單帳戶「STsystem」；啟用 Cloud Functions／Run／Build／Artifact Registry／Eventarc／Pub/Sub／Cloud Billing／Billing Budget API。
- 文件：新增 `docs/BILLING-KILL-SWITCH.md`（運作、觸發後影響、恢復步驟、重新部署），`docs/DEPLOYMENT.md` 補帳單一節。
- **code-review 修正**：設定缺漏時 fail-closed；`DRY_RUN` 只有明確 `false` 才斷線；只處理本月（太平洋時間）訊息；新增 `DISARMED_UNTIL` 暫停開關取代「調高預算再改回」的恢復流程；帳單 API 失敗改記 `CRITICAL` 結構化日誌；`.gcloudignore` 納入版控。
- **驗證**：`decide.js` 單元測試 27/27；DRY_RUN 部署送模擬訊息（本月超標→本來會解除、上月→不動作），並收到真實預算通知（284.89 < 1000 不動作）。詳見 `docs/BILLING-KILL-SWITCH.md` 驗收紀錄。

---

## [2026-11-10] 停用舊版（V1）網址：一律轉址到 V2

- `index.html` `<head>` 最前面加同步轉址程式：沒帶 `?v2=1`、也不是預覽站時，用 `location.replace` 補上 `v2=1`（保留路徑、其他參數與 hash；判斷條件與 `envDetector.isV2Enabled()` 一致）。在任何 V1 程式載入前就轉走，V1 個人雲端同步不會再啟動。
- **驗證**：Playwright 本機實測 `/`→`/?v2=1`、`/?foo=bar#sec`→`/?foo=bar&v2=1#sec`、`/?v2=1` 不變、`/?v2=0`→`/?v2=1`，V2 頁面正常載入。
- **影響**：本機開發（localhost）同樣會被轉到 V2；`test/e2e` 若有不帶 `?v2=1` 的 V1 情境，需改為 V2 或移除。

---

## [2026-11-10] 修正 V1 個人雲端即時同步無限寫入迴圈（正式站帳單事故）

**起因**：[[ISSUES_LOG]] 2026-11-10。V1 頁面（未帶 `?v2=1`）登入後，收到 onSnapshot 快照（含自己剛寫入、伺服器確認後的回音）→ `loadFromCloud()` → `notifyDataChange()` → app.js 監聽回呼 `syncToCloud()` → 再寫入，無限循環。

- `dataManager.loadFromCloud(data, { fromRealtime })`：即時同步來源帶 `fromRealtime: true`，`notifyDataChange(meta)` 把 meta 傳給監聽者。
- `app.js enableRealtimeSyncAndListen()`：`meta.fromRealtime` 時只做九年級開關重繪，不回寫雲端。合併／衝突處理等非即時路徑行為不變。
- 新增 `test/test-v1-realtime-loop.mjs`（已納入 `npm test`）：以 module hook stub 掉 Firebase，假 Firestore 每次 setDoc 後推回回音快照。

**驗證**：新測試 4/4（總寫入 2 次）；同測試套在舊程式 0.4 秒內寫入 60 次、失敗 3 項（成功重現）；`npm test` 全數通過。

---

## [2026-11-07] Firestore rules v2.11：開放組長刪除目前學期的調代課紀錄（已部署）

- 使用者決定開放組長刪除。`substituteRecords` delete 由「僅 director」放寬為「director，或 approver 且紀錄屬目前學期」（無 semesterId 的舊紀錄比照 update 可刪）；歷史學期仍只有主任能刪。前端（adminDeleteRecord、紀錄頁刪除鈕）本就以 approver 判定，不需改。private/detail 的 delete 維持僅 director。
- 新增 `test/emulator/rules-record-delete.mjs`（`npm run test:rules-record-delete`）。

**驗證**：rules-record-delete 5/5（組長刪目前學期 ALLOW、刪歷史學期 DENY、刪舊紀錄 ALLOW、主任刪歷史學期 ALLOW、教師 DENY）；rules-role-guard 4/4、rules-settlement 11/11、rules-schedule-imports 9/9、scenarios 96/96、check 42/42。2026-11-07 由使用者本人部署，release → ruleset `6c56e3da`，完整下載比對與本地一致；前一版 `d14e145f`（v2.10）原文存 `backups/rules/`。

---

## [2026-11-07] V2 多重調課核准與重印改以整批淨結果產生調課單

**起因**：V2 的多重調課批次是每筆各自一張申請、各自核准成立，核准與重印原本逐筆用舊式調代課單，連調會印出中繼位置、也沒有整批通知單（[[ISSUES_LOG]] 2026-11-06 第一項）。

- **核准**（`v2-app.js` generateRecordPdf）：同批仍有待同意／待核准時不產 PDF，提示尚有幾筆；最後一筆核准時一次產生最終結果調課單（兩節互換＝原版四聯、連調只印最終結果）＋整批多重調課通知單。
- **駁回／撤回收尾**（finalizeBatchAfterClose）：approver 駁回或撤回同批最後一筆後，依實際成立者自動產生整批單；教師端拒絕／撤回不下載，改由 approver 重印補產。
- **重印**：只印該筆所屬對調組的最終結果；同批已結束時 approver 另補產整批通知單。
- **提示**：未成立／已刪除筆數（依新欄位 `batchSize`，舊批次提示無法確認）、前段調課未成立致後段失真（⚠ 請人工確認）、淨結果無變動、無法確認在途申請。
- 新增 `schoolDataService.listSubstituteRecordsByBatch`、`listOpenPendingRequestsByBatch`（單欄位查詢，無需索引）；`pdfGenerator.generateSwapFinalForms` 回傳產出組數。

**驗證**：獨立 opus 驗收兩輪（emulator 實測教師送出 3 筆連調→同意→組長逐筆核准、重印、主任刪除後重印、教師拒絕、來回互換、舊批次、單筆回歸），npm test 全過、check 42/42、scenarios 96/96；整套 e2e 54/56（2 例在月結算週數 suite，本次未改該處，單獨重跑 13/13，前一輪整套 56/56，判定 emulator 不穩定）。組長駁回最後一筆→自動產出 2 筆實際成立者的連調單＋通知單；教師撤回最後一筆→0 下載、無錯。D5（兩位 approver 並發核准最後兩筆會重複產出 PDF）刻意不修。

---

## [2026-11-06] 正式站上線：feature 分支合併進 master（P0／P1、課表匯入紀錄、多重調課通知單整合）

- **合併**：master 的多重調課通知單（f199083、5cebe2b）併入 feature（7b3b3a1）。五層推薦等先前雙邊各自 commit 的同內容以 feature 版為準（已確認 master 版無獨有內容）。
- **合併驗收修正**（950d4da，獨立 opus 驗收發現）：
  - 一般教師送出的待同意多重調課不再直接產 PDF（改呼叫 pdfGenerator 後繞過了 V2 的待同意閘門）。
  - 批次寫入逐筆 await，失敗即中止並列出已成立／未成立；PDF 失敗仍重置流程並提示勿重送。
  - **XSS**：調課單、多重調課通知單、連調單、週彙整單於 pdfGenerator 公開入口統一深層跳脫（巢狀呼叫不重複跳脫、不改呼叫端資料），校名讀取時跳脫（rawSchoolName 供需要原值處）。
  - 待同意時吞掉「已產生調課單」成功訊息。
- 正式站自此有：課表匯入日期與版本紀錄、10/22 P0／P1 修正、空課表狀態修正。

**驗證**：npm test 全過、check 42/42；emulator rules 9/9、4/4、11/11；scenarios 96/96；e2e 56/56。驗收腳本：教師待同意（畫面僅顯示「已送出給…同意」、0 下載、0 紀錄、1 pending）、連調與衝突攔截、V1 通過；PDF XSS 直測修正前觸發 91 次／132 個 img（FAIL）、修正後 0／0（PASS）。

---

## [2026-11-05] 正式庫開學匯入 115-1 課表（第 2 版為正確課表）；備份腳本納入匯入版本紀錄

- **資料作業**：正式庫 schools/inhu 開 115-1 學期（22:27）。第 1 版誤匯 `115-1-v1-rebuilt.csv`（22:47，9/11 由 V1 localStorage 重建，349 節／12 班／27 師，含已不在課表的教師）；使用者指出後改匯第 2 版 `115-1-STC-20260904-converted.csv`（23:25，280 節／8 班／21 師，衝堂 0）。雲端逐節與 CSV 相符，第 1 版保留於版本紀錄。匯入新增 4 位教師待指派 email；無課的 10 位教師檔保留。
- **來源轉換**：原檔 `115學年度-市立內湖國中-STC課表匯入-20260904.csv` 為 Big5、班級 `01` 與年級分欄、無類別／領域／科目，解析器無法直接正確處理，轉換為人力資源網 2.0 欄位：班級組成「7年1班」、類別領域科目依舊課表相同課程名稱帶入（社團 6 節領域留空）。
- **備份腳本**（`scripts/firestore-backup.js`）：新增 `schedules/*/imports` 備份（`scheduleImports.json`）並納入 restore 計畫。

**驗證**：REST 讀回 `schedules/115-1` 280 節、時大俠 0 節、與 CSV 差異 0／0、imports 兩版、114-2 未變；備份實跑 imports 2 筆（快照 349／280），restore `--dry-run` 列出 scheduleImports 2 筆（未實際還原）。

---

## [2026-11-05] 修正：V2 雲端課表為空時，畫面殘留開頁時讀到的本機舊課表數字（僅本分支）

- **現象**：正式庫本學期課表為空（114-2，7/30 已清除），但 preview 站 V2 登入後課表管理仍顯示「✓ 課表已載入 班級 12／教師 27／課程 349」與 7 筆衝突。使用者在 Console 實測：記憶體課表 0 筆、localStorage V1 key 349 筆。
- **根因**：開頁時 app.js 先讀 localStorage 的 V1 課表（preview 與正式站同網域共用 localStorage）並繪出狀態區；登入後 `applyRemoteSchedule` 把空的雲端課表套入，但 `refreshUIAfterSync()` 只在課表「有資料」時更新狀態區，空課表時不動，舊數字殘留。資料層正確，僅顯示錯誤；雲端未被寫入（_v2ScheduleReady 守門）。
- **修正**（`app.js` refreshUIAfterSync）：課表為空時收起 `#schedule-status`，清空並隱藏衝突與略過列提示。
- **驗證**：emulator 重現腳本（本機塞 349 節、雲端本學期清空、主任登入）修正前 FAIL（狀態區仍顯示 349）、修正後 PASS；`npm test` 全過、`npm run check` 42/42。

---

## [2026-11-05] 課表匯入日期與版本紀錄（可還原舊版，V1／V2）（僅本分支）

**起因**：使用者需求「匯入課表資料新增匯入日期還有匯入課表版本紀錄」；使用者決定每版存完整快照可還原、V1 也支援（計畫 `docs/PLAN_2026-11-05_schedule-import-history.md`）。

- **最後匯入資訊**：課表匯入區 `.status-header` 顯示「最後匯入：YYYY/MM/DD HH:mm · 匯入者 · 檔名」（V1 無匯入者）；無紀錄顯示「尚無匯入紀錄」。
- **匯入紀錄 modal**（「匯入紀錄」按鈕）：列出各版（版本號、日期、匯入者、檔名、節／班／師數、略過列、來源 檔案匯入／還原），最後一次匯入／還原那版標「目前版本」，其餘可「還原成這一版」（自訂 confirm modal；還原會撤銷之後的匯入與編輯，並記成新的一版 `source:'restore'`、`restoredFromVersion`）。V2 還原限 approver 以上。檔名與姓名一律跳脫。
- **新模組** `src/js/modules/scheduleImportHistory.js`（紀錄建立、指紋、V1 歷史讀寫、格式化）；`DataManager.lastImport`／`recordScheduleImport()`。
- **V1**：`localStorage['substituteSystemScheduleImports']` 保留最近 10 版（含快照，容量不足自動縮減）；「清除所有本機資料」一併清除。
- **V2**：主文件 `schedules/{semesterId}` 新增 `lastImport`（每次 sync 帶上，避免整份覆寫遺失）；子集合 `schedules/{semesterId}/imports/{id}` 存中繼資料＋快照，清單撈最近 20 版。imports 寫入失敗時保留待寫、下次同步重試；課表未載入完成時的匯入會提示重匯而不留過時紀錄。學期封存匯出含 `scheduleImports`，刪除課表一併刪除子集合。
- **操作日誌**：只有真正匯入／還原才記 `schedule_import`（附 kind、versionNo、檔名、計數）；一般課表編輯改記 `edit`（`details.kind:'edit'`），不再冒充匯入。
- **Firestore rules v2.10（未部署）**：`match /imports/{importId}` read isMember；create approver 且目前學期；update 禁止；delete 僅 director 且非目前學期。⚠ 上線須先部署 rules 再上 client。

**驗證**：`npm test` 全過（新增 test-schedule-import-history 48 項）、`npm run check` 42/42；emulator `test:rules-schedule-imports` 9/9、`test:scenarios` 96/96、`test:rules-role-guard` 4/4、`test:rules-settlement` 11/11；整套 e2e 55/56（新斷言「主文件帶 lastImport 且 imports 多一版含快照」通過；唯一失敗為核准時 emulator `client is offline`，獨立驗收判定與本 diff 無關，前一輪同案通過）。獨立 opus 驗收以 Playwright＋emulator 實跑 9 條（V2 匯入／編輯不吃 lastImport／兩版還原且他端同步／教師無法還原與 XSS／V1 十版上限／舊資料相容／封存匯出與刪除），找出 8 項缺陷，修正其中 5 項（CSS 註解缺開頭致樣式失效、未就緒時殘留過時待寫紀錄、V1 清除未刪紀錄、imports 寫入失敗不重試、單格編輯後最新版可被誤還原），修後重跑 CSS／V1／V2 驗收腳本通過。其餘見 [[ISSUES_LOG]] 2026-11-05。

---

## [2026-10-22] P0 修正：雙重指派防護（核准重驗、在途申請、日期感知調課）、月結成立防線與寒暑假下限（僅本分支）

**起因**：與 Course_Scheduling_System 比對發現的 P0 缺口（`docs/research/COMPARE_Course_Scheduling_System.md` §5），以及 [[ISSUES_LOG]] 2026-10-07 月結規則疑點、2026-10-22「在途申請未納入代課衝堂」。

- **核准前重驗衝堂**（新模組 `src/js/modules/v2/assignmentConflict.js`、`pendingRequestService.js`）：`approveRequest` 與 `adminCreate` 在交易**前**以當下 Firestore 紀錄（date 與 swapDate 兩種範圍查詢去重，不吃快取）重驗代課／調課教師是否已被佔用；衝突則拒絕、不寫入、記 `approve_blocked_conflict` 日誌；查詢失敗 fail-closed。核准只比對已成立紀錄（避免兩張互衝的在途申請互卡），驗證到交易間的極小競態已接受並註明。
- **在途申請納入佔用**（V2）：推薦過濾與送出前攔截把待同意／待核准申請視為佔用，訊息標「（待核准中）／（待同意中）」；在途申請讀取有 5 秒 TTL＋in-flight 去重（核准重驗不經快取）。月結與週彙整路徑不含在途申請。
- **調課日期感知**（`recommendationEngine.js` `findSwapDateConflict`／`findSwapInConflict`、`app.js`）：調課下拉與送出前（單筆與多重調課批次）依實際日期檢查兩位教師是否已被代課、被調課佔用或調課移入；遠距調課（date 與 swapDate 相距 >31 天）以 swapDate 補查。代課衝堂也納入「已被調課移入」。
- **推薦標註當日請假**：候選人同日另有被代課紀錄時標「⚠ 當日請假」與理由（第X節，依節次順序），排到同層最後，不跨層、不排除；調課與自我調課不算請假。
- **月結算**（`settlementCalculator.js`）：`isEffectiveRecord` 排除非 approved 與 deleted／isDeleted 紀錄（無 status 視為已成立），彙總、明細、`getDetailedSettlement`、`getSubstituteDetails` 一致；實際時數以 0 為下限（被代課減少照計），Excel 表尾註記受下限影響的教師。
- **多節代課讀取量**：送出前每個不重複日期只查一次 occupancy。
- **UI 修正**：V2 寫入改 await 完成才產 PDF 與顯示成功；直接成立被擋改用「無法成立…請改選代課教師」；錯誤前綴不再重複；待辦卡片「第 第一節 節」修正並補 escapeHtml。
- **XSS**：多重調課下拉選單 conflict／課程欄位補 `esc()`（獨立驗收以 Chrome 實證觸發）；待辦卡片 rejectNote 等欄位補跳脫。

**驗證**：`npm test` 全過（新增 test-swap-conflict、test-assignment-conflict、test-p0-fixes 27 項；settlement 21/21，移除兩個 knownGap）、`npm run check` 41/41；emulator `test:scenarios` 96/96（新情境 5 雙重指派 6/6）、`test:rules-settlement` 11/11、`test:rules-role-guard` 4/4；獨立 opus 驗收以 Playwright＋emulator 真實登入走 V2 四情境（核准被擋且日誌正確、第二張申請送出被攔、無衝突正常核准、推薦排除在途佔用者）與 V1 回歸，修正後重跑 XSS／V2 e2e（9 PASS）／V1 腳本全過。不需新增索引或改 rules。

---

## [2026-10-22] 參考 Course_Scheduling_System 的 P1 改進：推薦公平性、無人可代建議、匯入略過列、月結明細、主任角色護欄（僅本分支）

**起因**：與開源專案 begin0808/Course_Scheduling_System 深度比對（`docs/research/COMPARE_Course_Scheduling_System.md`），挑出低成本的 P1 項目。

- **推薦公平性**（`recommendationEngine.js`、`app.js` showRecommendations）：以推薦日所在月份的代課紀錄（月初～月底日期範圍查詢，V2 不用訂閱快取）計算每人本月代課節數，作為「同分時」的次要排序鍵（分數降序 → 本月節數升序 → 姓名），不改分數、不會壓過任何層級；理由附「本月已代 N 節／本月未代課」。刪除無呼叫端的死碼 `adjustForFrequency`。月範圍查詢失敗時退回本機當日紀錄並提示。
- **無人可代**：顯示「全校 N 位教師此節皆無法代課，建議併班或自習」（N 不含原任課教師）＋併班候選（同星期同節正在上別班課者，同年級優先、其次同科目）；新增 `getMergeOptions`。僅顯示，不新增處置類型。
- **衝堂單一來源**：新增 `findTeacherConflict`（回傳 `{kind:'teaching'|'covering', detail}`），推薦過濾與 `dataManager.checkSubstituteTeacherConflict` 共用；姓名比對改為去前後空白（只更嚴）。
- **課表匯入略過列可見**（`scheduleParser.js`、`index.html`、`features.css`）：缺欄位、無效星期（週六日）、無效節次的列收集為 warnings（Excel 列號、原因、內容摘要），畫面顯示「已匯入 X 筆，略過 Y 列」可展開前 50 筆。行為變更：非週一～五／第一～八節的列以前會進課表（但 UI／PDF 本就不顯示），現在略過並提示；使用者確認本校無週六與第九節課。
- **月結 Excel「明細」分頁**（`settlementCalculator.js` 新增 `buildWorkbook`、`getMonthlyDetailRows`、`isDeductedFromOriginal`）：與彙總同口徑，逐筆列日期／星期／節次／班級／科目／類型／雙方教師／假別／是否扣原任課教師時數。
- **Firestore 規則 v2.9（未部署）**：teachers 的 director update 分支禁止改自己的 `role`（以 `myTeacherId` 判定本人；`initialAdminEmails` 白名單主任刻意豁免作為緊急後備）；前端 `setRole` 同步擋下並寫 `PERMISSION_DENIED` 日誌，教師管理頁自身列角色選單停用。
- **XSS 修正**：教師下拉選單 `<option>` 的姓名改經 `esc()`（獨立驗收實測觸發，舊程式碼）。

**驗證**：`npm test` 全過（含新 `test-schedule-parser.mjs` 2/2、settlement 18/18、recommendation 新增 14 斷言）、`npm run check` 40/40；emulator `test:rules-role-guard` 4/4、`test:rules-settlement` 11/11、`test:scenarios` 90/90；獨立 opus 驗收以 Playwright 在 V1 本機模式實測匯入警告、推薦理由、無人可代（修正後 N=2 正確）、Excel 兩分頁、XSS 不再觸發。**未做**：V2 推薦流程未在瀏覽器實測；rules v2.9 未部署；殘留問題見 [[ISSUES_LOG]] 2026-10-22。

---

## [2026-10-21] 多重調課恢復原版調課單，連調只輸出最終結果

使用者仍需要原版一式四聯調課單，但連鎖對調不應印出中繼步驟。

- 多重調課送出時，依整批淨結果在同班內串成循環：
  - **兩節互換**（含連調後收斂成兩節）：輸出原版一式四聯調課單；批次中本來就有這筆對調時沿用原紀錄。
  - **三節以上輪換**：輸出「連調」調課單，沿用原版版型。基本資訊改成「教師／科目／原時段／改至（最終）」列表，週課表每格標「原 X／改 Y」。每位相關教師一聯，加上班級聯、教學組聯（三節連調為一式五聯），檔名 `調課通知_日期_班級_連調N節.pdf`。
- 前一版的整批「多重調課通知單」照常一併產生。
- 調代課紀錄頁「重印」多重調課紀錄時，改以整批計算，只印該筆所屬的那一組（連調不會印出中繼位置）。

**驗證**：`test/test-swap-batch-form.mjs` 新增 10 項（5 筆案例分成 3 組互換加 1 組三節連調、10/27 實際 4 筆案例為兩組三節連調、重印歸組、互不相干的對調沿用原紀錄），全部通過；在 Chrome 實際渲染連調單，確認一聯在半頁 A4 內。

---


## [2026-10-20] 多重調課改為整批一份通知單，以淨結果呈現

多重調課原本每筆對調各產生一份一式四聯 PDF。遇到連鎖對調（三節輪換）時，中間步驟會寫在給老師的單子上，容易誤解。例：10/27 701 第3節數學→第6節、第6節國語→第4節、第4節生物→第3節，系統要拆成「國語⇄生物」「數學⇄（第6節的）生物」兩筆，家居士會收到一張寫「第6節」的單子，但他實際是在第3節上課。

- 整批送出改為產生一份 `多重調課通知_日期_N筆.pdf`：
  - **教學組聯**（A4 直向）：調課總表（各日期×有異動的班級，劃線為原課程、粗體為調課後）、教師異動一覽（每位教師一格簽名）、附對調明細。明細中屬於中繼位置的一側加註「為前面對調調入的暫時位置，實際上課時段以教師異動一覽為準」。
  - **教師聯**：每位異動教師一張，只列自己的「原本 → 改為」，連鎖移動合併為一筆（林 4→6→3 只寫 4→3），中繼節次不出現。
  - **班級聯**：每班一張，該班有異動日期的調課前後對照。
- 淨結果依批次順序逐堂追蹤課程算出；調課後某格不是剛好一位教師時，總表該格標紅「⚠ 請檢查」。
- 單筆調課、代課、多節代課的 PDF 不變。

**驗證**：新增 `test/test-swap-batch-form.mjs`（17 項，已加入 `npm test`），以 10/27 真實案例檢查淨結果、對照表、中繼註記、自行調課與換回原狀；在 Chrome 實際渲染各頁 HTML 檢查版面。**尚未在正式站實際送出一批並開啟下載的 PDF 檢查。**

---

## [2026-10-07] 月結算上課週數改設定頁逐月設定＋公開學校行事曆帶入；Firestore 規則 v2.8 上線正式站

**起因**：`settlementCalculator.getWeeksInMonth()` 把週數寫死（1 月 2、2 月 3、7/8 月 0、其餘 4），原定時數與超鐘點門檻不準，暑假有紀錄時還會算出負時數（[[ISSUES_LOG]] 2026-10-07）。

- **設定頁「月結算上課週數」**（`#settlement-weeks-card`）：學年度 × 8–7 月 12 格，可「從日曆帶入」後手改，儲存值才是結算依據；沒存值的月份沿用舊預設（向後相容）。V2 存 `schools/{id}/config/settlement`（`calendarId`／`calendarApiKey`／`weeksByYear`／`updatedAt`／`updatedBy`），V1 存 localStorage `substituteSystemData_settlementConfig`。director 與 section_chief 可編輯，一般教師不讀取也看不到。
- **日曆帶入**（新模組 `src/js/modules/schoolCalendar.js`）：Calendar API v3 + API key 讀公開學校行事曆。學期＝「正式上課」（優先）／「開學日」／「開學典禮」到「休業式／結業式」；放假＝標題含放假／補假／停課／颱風假（不含寒假／暑假）；補課＝補行上班／補課，僅學期內計入、與放假同日時放假優先；週一至週日為一週，有上課日即算 1 週，歸入該週第一個上課日的月份；沒有學期覆蓋的月份不覆寫。真實行事曆 115-1：8 月 1、9 月 4、10 月 4、11 月 5、12 月 4、1 月 3 週（21 週、96 上課日），fixture `test/fixtures/school-calendar-115-1.json`。
- **防護**：讀取設定失敗時停用編輯與儲存（避免空白覆蓋既有週數）；草稿切頁不被重讀覆蓋；瀏覽器快取到舊模組時提示 Ctrl+F5 而非 TypeError。
- **API key**：Google Cloud 專案 `stsystem-9d5fe` 新建「STsystem Calendar key」，只允許 Calendar API，網站限制 `https://uplilt31311227.github.io/*`、`http://localhost:8000/*`。key 不進 repo，由使用者在設定頁輸入。
- **Firestore 規則 v2.8 已部署正式站**：ruleset `4d39928b-c4ba-4184-a1fd-86bd23bdab5f`（2026-10-07T11:07Z），回滾點 v2.7 `08bbfa7d-ad35-4285-b82e-8acff8463449`（部署前核對與本地 v2.7 位元相同）。差異只在 `config/{docId}`：settlement 僅 approver 可讀、可 create／update（欄位白名單＋必填＋型別／大小＋`updatedBy` 須為本人 uid 或 email〔不分大小寫〕），組長不可刪；director 寫其他 config 不變。唯一副作用：一般教師不能再 list 整個 config 集合（目前無任何 client 這樣呼叫）。部署後比對線上規則與 repo `firestore.rules` 一致。

**驗證**：`npm test` 全過（school-calendar 14/14、settlement 16/16）、`npm run check` 40/40；emulator 規則測試 `npm run test:rules-settlement` 11/11，另兩輪獨立 opus 驗收以探針比對 v2.7／v2.8 對 config/main 的所有操作結果一致；e2e-07 10/10、e2e-01 6/6、e2e-06 6/6。**未做**：真實日曆以真實 key 帶入（需使用者在設定頁貼 key 實測）；client 端兩項已知缺陷修正中斷未完成（見 [[ISSUES_LOG]]）；正式站 client（master）尚未取得此功能。

---

## [2026-10-07] UI 清理收尾、兼課勾選登入實測、月結算數字以手算黃金資料驗證（僅本分支）

三件 V2 待辦一次收掉，產品行為不變。

- **UI Stage 6 清理**（`fe2b9a1`、`ccd3076`、`0146b13`、`730b7ee`）：刪除 CSS 零引用死碼（`.guide-section`／`.guide-note`／`.tab-locked`／`.description`／`.course-details`／`.backup-restore-*`／`.editor-schedule-stats` 等，以及 `.notice-card` 舊名 alias，HTML 改用 `.card-notice`）；`index.html` 的 inline style 由 51 處收斂為 5 處，剩下的全是 JS 會切換的 `display:none` 初始值。新增 utility（`.m-0 .mt-2 .mt-3 .mb-0 .mb-4 .flex-1 .w-full .hint-flush .required-mark .label-hint`，帶 `!important` 以維持原 inline 的優先權）與數個元件 class。CSS 快取版號升為 `2.6.1`。JS 內的 inline style 與疑似死函式本次未處理。
- **兼課勾選登入實測**：新增 `test/e2e/e2e-05-parttime.mjs`，以 director 登入 emulator，實際點擊教師管理的兼課勾選，驗證 Firestore `partTime` 寫入／重整後保留／推薦清單排到最後一層並帶「兼課」標記／取消後回 false；另驗不在課表的教師勾選為停用、組長看不到教師管理頁籤。
- **月結算數字驗證**：新增手算黃金資料 `test/fixtures/settlement-golden.mjs`（期望值為寫死字面值，檔頭附逐人算式）、單元測試 `test/test-settlement.mjs`（已加入 `npm test`），以及畫面層 `test/e2e/e2e-06`（從 `#settlement-tbody` 讀數字比對，產生報表前先清空表格，相鄰月份期望值互不相同，避免讀到舊表也通過）。V1 與 V2 共用同一個月結算頁籤與 `SettlementCalculator`。規則疑點見 [[ISSUES_LOG]] 2026-10-07。

**驗證**：`npm run check` 39/39、`npm test` 全通過（含 test-settlement）；視覺回歸由獨立驗收以改動前的分支為基準，8 個頁籤 × 1280/375 × 一般與 `.hidden` 全開、加 6 個 modal，共 44 組截圖位元相同；`npm run test:e2e` 整組 40/40（修正測試缺陷前）；修正後 e2e-05 6/6、e2e-06 6/6 單跑通過，並以注入查詢失敗證明 e2e-06 會正確失敗。**未做**：修正後的 e2e-05 只成功跑過一次，未重複驗證穩定度（emulator 查詢慢，等待上限已放寬到 90 秒）。

---

## [2026-10-07] 正式站（master）上線：多節代課班級聯拆分、五層推薦加兼課

從本分支挑出兩項功能 cherry-pick 進 `master`，其餘（原任課教師鎖定、教師管理頁籤 director 限定、CSS 收尾）仍只在本分支。

- `5425a70`（取自 `ce801cf`）：多節代課的班級聯改為每班獨立一張。
- `416e331`（取自 `3a39f80`）：代課推薦改為同科目→班導師→同任課班級→空堂→兼課五層順序。
- `03b8cc4`：e2e-02 推薦標籤斷言修正（取自 `6ef7115` 的測試部分）。
- 衝突僅在 CHANGELOG 與 `package.json` 的 test 指令，只保留已上線項目。上線前 master 備份分支：`backup-pre-prod-class-sheets-20261007`、`backup-pre-prod-five-tier-20261007`（皆已推上 origin）。

**驗證**：master 上 `npm test` 全過、`npm run check` 39/39；emulator 實跑 `npm run test:e2e` **28/28 通過**；GitHub Actions Test 與 Pages 部署成功，正式站檔案已確認為新版。**V2 教師管理表的兼課勾選仍未在登入狀態下點擊實測**（本機記憶體不足，emulator 被系統停掉），僅以程式碼確認寫入路徑：`schoolDataService.updateTeacher` 不過濾欄位，`firestore.rules` 的 teachers 與 schedules 皆無欄位白名單，director／approver 可寫入 `partTime`。

---

## [2026-09-20] 修正 e2e-02 的推薦標籤斷言（測試層，產品未動）

`3a39f80`（推薦改五層順序）把推薦理由的標籤文字從「同領域教師（X）」改成「同科目（X）」「該班導師（X）」「同任課班級（X）」，但 `e2e-02` 的 `recommendedTeachers()` 正則只認舊字串——帶新標籤的教師整個沒被收進待驗清單，斷言必然失敗（`npm run test:e2e` 長期停在 27/28）。推薦引擎本身行為正確（`test-recommendation.mjs` 14 項全通過），這是測試過時，詳見 [[ISSUES_LOG]] 2026-09-20 條目。

- 兩個正則改由共用的 `HEAD` 常數組出，涵蓋引擎目前會產出的全部開頭（同科目／同領域／該班導師／同任課班級／兼課教師／該時段空堂）；`tag` 改為捕獲整行理由文字，因為引擎會用「、」串接多個標記。
- 案名與斷言由「同領域」改為「同科目」。期望名單不寫死姓名，改從當下課表現算（教同一科目、扣掉原任課教師與該時段有課者），再要求這批人全部帶「同科目」標記——fixture 換 seed 重新排課後這條斷言仍然成立。

**驗證**：emulator + 本機伺服器實跑 e2e-02 整組 **5/5 通過**。

---

## [2026-09-20] 一般教師鎖定原任課教師欄位、教師管理頁籤改 director 限定、CSS 相容別名收尾

三件獨立的小改動，分別是一個體驗修復、一個權限對齊、一個重構收尾。

- **一般教師的「原任課教師」鎖定為本人**：原本下拉仍列得出全校教師（實測 20 位），教師可以一路填完四個步驟，才在按下送出時被拒且看不出原因（`ISSUES_LOG.md` 2026-08-11）。改為身份解析完成後收斂成只剩本人並停用。這**不是安全邊界**——送出閘門在 `interceptSubmitButton()`，越權寫入另有 `firestore.rules` 擋下（情境 2 實測回 403），這層只是讓 UI 不要先給出做不到的選項。admin 不受影響，仍可代任一教師發起。另補 `restoreOwnTeacherSelection()`：`resetSubstituteFlow()` 送出成功後會把 `#sub-teacher` 設為 `''`，但鎖定後選單沒有空值選項，select 會變成沒有選中項且欄位已停用，教師送完一張就不能再送第二張。
- **教師管理頁籤改為 director 限定**：[[V2_PERMISSION_SYSTEM]] 的角色表早已寫明「教師管理／學校設定僅 director 可用」，`firestore.rules` 也是 `isDirector` 才放行，但頁籤掛的是 `.v2-approver-only`——組長看得到、點得進去、改得動欄位，要等寫入時才被規則擋下。改掛 `.v2-director-only`（機制已存在，見 `v2-app.js:51`）。
- **CSS 相容別名移除**：Stage 0 為了「零視覺變動」留下的 13 個舊變數（`--primary-color`／`--text-muted`／`--background-color` 等）已無使用者，最後兩個殘留點（`index.html` 課程 modal、`v2-app.js` 加入學校分隔線的 inline style）改用新 token 後，整段別名區塊移除。全庫掃描零殘留（唯一提及是 [[PLAN]] 第 56 行的歷史說明文字）。至此 CSS token 收斂完成，只剩單一組命名。

**驗證**：`npm run check` 39/39；`npm test` 單元 7 支 + 情境 37/37 全通過；`npm run test:e2e` 以 emulator 實跑 **27/28**。

**e2e 的失敗換了一案，需留意**：上一版 27/28 失敗的是 e2e-02「教師身份取得」的偶發失敗（emulator 變慢時身份區來不及渲染就被讀取），本次已隨測試調整修掉——改用新的 `waitForIdentityName()` 輪詢等待取代固定 1200ms。本次失敗的是另一案「代課教師推薦清單排除該時段有課的教師，並標示同領域」，**屬既有問題、非本次改動造成**：`3a39f80`（推薦改五層順序）把標籤文字從「同領域教師（X）」改成「同科目（X）」「該班導師（X）」，但沒有同步更新 `e2e-02` 的 `recommendedTeachers()` 正則，導致有同科目標示的教師整個沒被收進待驗清單，斷言必然失敗。**推薦引擎本身行為正確**（`test-recommendation.mjs` 14 項通過），是 e2e 斷言過時，待後續修正。

---

## [2026-09-20] 多節代課的班級聯改為每班獨立一張

多節代課（「一次選多節（同一天）」）原本只輸出一張綜合班級聯，列出所有班級的節次。例如王老師週一 1、3、5 節分別在 7年1班、7年2班、8年1班，由李老師代課，三個班拿到的是同一張、看得到彼此的異動。

- 班級聯改為依班級拆開：每班一張，標題顯示「7年1班 班級聯」，只列該班的節次與課表格。
- 原任課教師聯、代（調）課教師聯、教學組聯不變，仍列出全部節次。
- 每頁左右各一聯，聯數為奇數時最後一頁右半留白；頁尾「此單一式N聯」依實際聯數顯示（上例為一式六聯、共 3 頁）。同一班的多節代課仍是一式四聯、2 頁，與原本相同。
- 單節代課與 V2 審核通過後產生的 PDF 本來就是一筆一張，不受影響。

**驗證**：新增 `test/test-pdf-class-sheets.mjs`（8 項，已加入 `npm test`）；以 Playwright 在瀏覽器實跑上述三班情境，下載的 PDF 轉圖檢查：共 3 頁，三張班級聯各只含自己班的一節，教學組聯含全部三節。

---

## [2026-09-18] 代課推薦改為五層順序，新增「兼課」「同任課班級」標記，並列出全部可代課教師

**推薦順序**（`recommendationEngine.js`）：同科目 → 班導師 → 同任課班級 → 空堂 → 兼課。

- **同科目**：課表上該教師也教這一科，或教師「任教領域」欄手動填了這一科名（例如「數學」）。取代原本的「同領域」優先；同領域（例如國文與英語同屬語文）不再算一層，只在同層內微調排序、仍寫在說明文字裡。
- **班導師**：沿用既有「導師班級」設定。
- **同任課班級**（新）：課表上也有教這個班的教師，由課表自動判斷，不需手動設定。
- **兼課**（新）：教師管理新增「兼課教師」勾選（V1 教師屬性表與 V2 教師管理合併表皆有），存於 `teacher.partTime`。兼課教師不論是否同科目／導師，一律排在最後一層。V2 表中尚未出現在課表的教師，兼課勾選為停用（兼課不會從 V2 副本回填，勾了也不會生效）；儲存時先寫 Firestore、成功才寫本機，失敗只需還原勾選。
- 同層內符合條件越多越前面，再依姓名排序；推薦卡片改為同時顯示所有符合的標記（例：`同科目／同任課班級／兼課`）。

**確保列出全部可代課教師**：候選名單原本只取「教師名單」，改為「教師名單 ∪ 課表上出現的所有教師」，只存在於課表、尚未加入名單者也會出現；姓名比對一律去除前後空白，避免因空白造成漏排除或重複。清單不截斷。

**驗證**：新增 `test/test-recommendation.mjs`（14 項，已加入 `npm test`），`npm test` 與 `npm run check` 全數通過；以 Playwright 在瀏覽器跑 V1 流程（`test/test-data.csv`，方小生 週一第一節 7年1班 數學）：10 位教師扣除原任課與該節有課者共列出 8 位，順序與標記符合預期，勾選兼課的同科目教師排在最後。**V2 教師管理表的兼課欄未在登入狀態下實測**（需 emulator 登入），僅通過語法檢查。

**重新匯入課表保留兼課設定**：課表檔不含兼課資訊，匯入時依姓名從匯入前的教師資料帶回 `partTime`（已在瀏覽器實測：勾選→重新匯入→仍勾選，localStorage 同步保留）。注意「導師班級」維持既有行為，重新匯入仍會被清空。

---

## [2026-09-10] 用正式站的真實課表驗證 V2，並修好備份的致命缺口

以正式站 V1 目前的真實課表（349 節／27 位教師／12 班）在本機 emulator 上驗證 V2，全程不碰正式 Firestore。

**課表怎麼來的**：正式站的課表只存在使用者瀏覽器的 localStorage（雲端是空的，見下），且不是原始匯出檔。從 `substituteSystemData.scheduleData` 反向組回人力資源網 2.0 格式 CSV（`週次,節次,年級,班級,教師姓名,身分證字號或居留證號,類別,領域,科目,語言別/校訂課程名稱,上課頻率,起始週`），用 `ScheduleParser` 驗證可解析 349 筆、欄位正確。註：重建檔沒有原始匯出檔的身分證欄位內容（留空），其餘欄位與 V1 內部資料一致。

**V2 × 真實課表：5/5 通過**。匯入前種子課表 9 班／20 教師／306 節 → 匯入後 12 班／27 教師／349 節，雲端 `schedules/115-1` 同步 349 筆；抽驗盧小生個人課表 15 節與來源檔一致；對「蕭道人 週一第一節 7年1班（語文領域）」申請代課，推薦 15 位、同領域標示正確（鈄道人／馬道人／姜阿福／<主任姓名> 皆標語文領域），該時段有課的教師沒有任何一位出現在推薦清單。月結算那一案只驗證了頁面可開啟且有內容，**沒有驗證報表數字正確性**。

**開新學期 → 匯入：5/5 通過（這條路徑首次被實測）**。既有 e2e 只驗證過「有在途申請時被擋下」，從沒真的切換過。先清掉 emulator 的 6 筆在途申請以對齊線上狀態（線上 `pendingRequests` 為 0），再實跑：`currentSemester` 115-1 → 115-2 切換成功；新學期課表為空（等待匯入）；**舊學期 115-1 的 306 節完整保留**；349 筆匯入落在 `schedules/115-2`，舊學期未被覆寫。

**`npm run test:e2e` 整組 27/28**。失敗的是 e2e-02「應能取得目前登入教師姓名」——`#user-name` 讀到整份教師名單而非登入者。單獨重跑該 suite 連續兩輪皆 5/5，判定為 flaky（整組跑到第三個 suite 時 emulator 已明顯變慢，`gotoTab` 後固定等 1200ms 不足），非產品缺陷，未修，已記入 `docs/ISSUES_LOG.md`。

**修好備份的致命缺口**（`993f8dd`）：`firestore-backup.js` 只備份 `schools/{id}/data/schedule`——Stage 2（2026-07-31）之前的舊路徑，`schemaConstants.js:58` 已註明不再被任何寫入路徑使用。現行課表在 `schools/{id}/schedules/{semesterId}`，**從未被備份過**，意即「跑過備份」並不能保護課表。一併補上 `archives`、`emailIndex`、`joinAttempts`。修復後實跑正式備份：`backups/firestore/20260910-195714/`（teachers 30／userMappings 6／config 1／operationLogs 64／schedules 1／emailIndex 5）。

**備份查出的正式庫現況**（見 `docs/ISSUES_LOG.md`）：`schools/inhu/schedules/114-2` 是空的（`meta.lastAction: cleared`，2026-07-30），`config.currentSemester` 仍為 `114-2`。正式站畫面上的課表是使用者該台瀏覽器的 localStorage 本機資料，雲端沒有——V2 對其他教師而言等於還沒有課表。開學匯入課表尚未執行。

---

## [2026-09-10] 正式站（master）取得登入穩定性兩項修復

`feature/permission-system` 整條合併進 `master`（merge commit `59647c7`），正式站 https://uplilt31311227.github.io/STsystem/ 因此取得兩項生產缺陷修復：

- **登入不再因 Firebase 尚未初始化完成而直接失敗**（`5dae6cf`）。Firebase SDK 是啟動時才從 CDN 動態 import，網路慢時使用者按下登入會拿到「請先完成 Firebase 設定」，而且該操作**根本不會送出任何請求**。六個對外操作改為先 `await ensureFirebaseReady()`。
- **`initAuthService()` 重複掛載監聽器**（`18121a6`）。app.js 與 v2-app.js 各呼叫一次，每次都再掛一個 `onAuthStateChanged`，導致 V2 bootstrap 跑兩次並互相干擾；同時補上 `initializeFirebase()` 的 in-flight promise 併發保護。

**為何整條合併而非只挑那兩個 commit**：實測 cherry-pick `18121a6` 會在 `firebaseConfig.js` 衝突（它依賴前兩個 emulator 相關 commit），且它同時改了 master 上不存在的 `test/emulator/emu-client.mjs`。硬挑要手工解衝突並產出 master 專屬變體，與支線永久分岔。整條合併也符合此專案既有慣例（master 上既有的 5 個 commit 全是 merge 此支線）。

**帶進 master 的其餘 12 個 commit 全在 `test/` 與 `docs/`**，不影響正式站行為。唯一動到正式站會載入的檔案是 `authService.js` 與 `firebaseConfig.js`；後者的 emulator 分支對正式站是 dead code（`shouldUseEmulator()` 要求 hostname 為 localhost 或 127.0.0.1 **且**帶 `emu=1`）。`index.html` 與 `firestore.rules` 未被動到，線上 ruleset 沿用 `08bbfa7d`，無 rules 部署動作。

**順帶修好 CI**（`464e69c`）：情境測試併入 `npm test` 鏈之後會 `import papaparse`，但 `.github/workflows/test.yml` 從未安裝依賴——本機因為有 `node_modules` 所以一直沒發現，推上去才在 CI 露餡（`ERR_MODULE_NOT_FOUND`）。`package-lock.json` 未進版控，故用 `npm install --no-audit --no-fund --ignore-scripts`（`--ignore-scripts` 避免 playwright 在 CI 下載瀏覽器，E2E 本來就不在此 workflow 跑）。修復後 `Test` 轉綠。

**驗證**：本機 `npm run check` 39/39、`npm test` 全鏈通過（情境 1 與 3 共 37/37）；CI `Test` success；Pages deploy job success；線上 `authService.js` 的 `ensureFirebaseReady` 出現次數與本機一致（7）；瀏覽器實開正式站，V1 畫面正常、`Firebase 初始化成功`、console 無錯誤、無 V2 遮罩。

**未做**：`npm run test:e2e` 未重跑（需 emulator + 本機 server + seed）。

---

## [2026-09-10] Preview（V2）站同步至最新支線

`STsystem-preview` 這個獨立 repo 與其 GitHub Pages 站（https://uplilt31311227.github.io/STsystem-preview/）**先前就已建立並啟用**，只是 `main` 停在 2026-07-30 的 `963eb69`，落後 `feature/permission-system` 30 個 commit。本次以 `git push preview feature/permission-system:main` 快進到 `52e004c`（無需 force，舊 main 是新支線的祖先）。

**推上去的內容**：Stage 0-5 多租戶與學期資料生命週期、登入初始化競態與 `initAuthService()` 重複掛監聽器兩項生產缺陷修復、Emulator 情境測試 90 案、瀏覽器 e2e 28 案、LICENSE 與範例課表。

**回朔點**：`963eb69`（分支 `backup-pre-preview-update-20260910`，已推至 preview remote）；一鍵回朔 `git push preview backup-pre-preview-update-20260910:main -f`。

**firestore.rules 未部署，也不需要**：本次 diff 相對 7/30 的 preview 快照確實有 +700/-60，但那些變更早在 2026-07-31 Stage 0-5 上線時就已發布到 Firebase。查證方式：`node scripts/firestore-deploy-rules.js --list` 顯示目前 release 指向 `08bbfa7d-ad35-4285-b82e-8acff8463449`（建立於 2026-07-31T14:19Z），而 `firestore.rules` 最後一次 commit 也在 2026-07-31。註：此為時間戳與 commit 日期吻合的推論，未取回線上 ruleset 內容做位元比對（部署腳本無此參數）。`docs/DEPLOYMENT.md` 原記載的「現行線上 release `618f5d1e`」已過期，一併更正。

**驗證**：Pages `builds/latest` 狀態 `built`、commit `52e004c`、無錯誤；curl 確認 `LICENSE`、`semesterUtils.js`、`schoolApplicationService.js` 三個新增檔皆回 200，`v2-app.js` 大小 291KB（新版）。靜態資源 `Cache-Control: max-age=600`，舊訪客最多 10 分鐘內仍可能吃到快取的舊 `v2-app.js`（其 `?v=0.1.11` cache-busting 參數未隨內容更動）。

**未做**：`master`（正式站）未動，兩項登入修復仍未上線正式站。

---

## [2026-08-12] 全流程操作測試補完：課表匯入、月結算、學期切換

新增 `test/e2e/e2e-03-admin-flows.mjs`（11 案，全數通過），補上先前缺的三塊操作情境：

- **月結算**：產生 115 學年度 9 月報表並確認列出教師與時數；暑假月份（8 月，上課週數 0）不會出現負數或 NaN；匯出 Excel 入口存在。
- **學期切換**：確認顯示目前作用中學期並帶出下一學期預設值；**目前學期仍有在途申請時按下「開新學期」會被擋下**，且擋下後 `config.currentSemester` 確實沒有被改動（直接讀 Firestore 驗證，不只看畫面提示）。
- **課表匯入**：缺少必要欄位的檔案被拒、只有標題列的空檔案被拒，兩者都確認**既有課表未被更動**；正常檔案匯入後班級數與節數正確更新，且新課表已同步到雲端（其他人也會看到）。
- **角色差異**：教學組長看不到「學期管理」與「清除所有資料」兩個主任專用區塊。

三組共用同一次主任登入（本機 emulator 的 bootstrap 要 8～75 秒，每案各登入一次不可行），順序刻意是「不改資料的先做」：月結算 → 學期切換（只驗證被擋，不真的切換）→ 課表匯入（會覆寫全校課表，放最後）；整組 runner 也把這個 suite 排在最後。

實作上兩個測試層的注意點：CSV 以 buffer 餵給 `<input type="file">`，不落地成實體檔案；驗證匯入結果改看 `dataManager` 的實際狀態而非畫面統計數字——上傳後畫面會切到匯入結果視圖，`#class-count` 那組元素會整個從 DOM 移除，讀畫面會得到假的失敗（畫面統計本身的正確性另有一案在初始狀態驗證）。

## [2026-08-11] 登入「卡住」的根因追查：兩個獨立問題，都已處理

先前 e2e 觀察到「登入成功率只有兩成、畫面卡在登入遮罩」，逐步追查後確認是**兩個互不相關的問題**，先前把它們混為一談才會得出「根因未定位」的結論。

**問題 1：Firebase 初始化競態（真實缺陷，已修）**。SDK 是啟動時才從 CDN 動態 import 的，初始化為非同步。`authService` 的六個對外操作（Google 登入／Email 登入／註冊／密碼重置／驗證信／建教師帳號）原本都是「沒初始化就丟 `請先完成 Firebase 設定`」——這是給開發者看的訊息，對使用者毫無意義（他們沒有任何「設定」可以完成），而且**該操作根本不會送出任何請求**（實測 Auth Emulator 完全沒收到登入請求），畫面只停在登入視窗。以瀏覽器在頁面載入後立刻登入，實測連續 6 次、6 次都是這個錯誤；網路慢時真實使用者同樣會踩到。修法：統一改為先 `await ensureFirebaseReady()`（`initializeFirebase()` 本身已有 in-flight promise 保護，重複呼叫共用同一次初始化），真的失敗才提示「系統尚未完成啟動，請稍候再試一次」。

**問題 2：本機 emulator 的 Firestore 查詢極慢（環境特性，非 app 缺陷）**。實測單一文件讀取只要 20～70ms，但集合查詢要數秒（實測 6.2s）；bootstrap 串行跑多個集合查詢，整段要 8～75 秒才完成，課表由即時訂閱送達要 41～61 秒。先前 e2e 只等 9～22 秒就判定「卡住」——**它不是卡死，只是還在跑**。把等待上限提高到 100 秒後，登入成功率由 2/6 變成 4/4（耗時 72s、7s、9s、36s），整組 e2e 12/12 通過。正式站連的是 Google 的 Firestore 而非本機 Java emulator，這裡的數字不構成正式環境的證據；也不宣稱正式環境一定沒有類似情形（不會拿正式站做這種驗證）。

追查過程中排除的方向：種子資料不完整、`projectId` 命名空間不符、`initAuthService()` 重複掛監聽器、`initializeFirebase()` 缺併發保護（前四項都是真的問題，已分別修正）、Firestore 改用 long-polling、重啟 emulator、每次全新瀏覽器、快取 Firebase SDK 避免重複下載（後四項試過，對症狀沒有影響）。

`test/e2e/README.md` 已改寫為完整的根因說明與實測數字；`docs/ISSUES_LOG.md` 原本「根因未定位」的條目已更正。

## [2026-08-11] 全流程操作測試（e2e）：真實瀏覽器操作，12 案通過

在 90 案的資料層／規則層測試之上，新增「真的開瀏覽器、真的點畫面」的操作測試。前端連本機 Emulator 靠網址參數 `?v2=1&emu=1`——`firebaseConfig.js` 的 `shouldUseEmulator()` 要求 hostname 是 localhost/127.0.0.1 **且**帶 `emu=1`，正式站無法命中，啟用時 console 印紅底警告並跳過 App Check 與離線持久化。

**涵蓋**：登入穩定度量測（刻意不重試）、三種角色的可見範圍、密碼錯誤、名冊外帳號被導向申請流程、跨校資料隔離、代課教師推薦的正確性（排除該時段有課者、標示同領域）、公假未填字號擋下送出、未選課程不可送出，以及**完整流程**：教師選課→選假別→挑代課教師→送出 → 組長在待辦看到 → 核准 → 進入調代課紀錄。12/12 通過。

**過程中修掉的生產缺陷**：(1) `initAuthService()` 被 app.js 與 v2-app.js 各呼叫一次，每次都再掛一個 Firebase `onAuthStateChanged`，而每個監聽器都會遍歷 `authStateCallbacks` 呼叫全部回呼——V2 的整段 bootstrap 因此跑兩次並互相干擾（實測每個步驟都印兩次），已加防重；(2) `initializeFirebase()` 缺併發保護，兩個呼叫端都在 `db` 賦值前通過「已初始化」檢查，整段初始化跑兩次，已改用 in-flight promise。兩者都與 emulator 無關，只是在本機的毫秒級回應下較容易顯現。

**測出的 UI 落差（非資料風險，規則層都有擋）**：一般教師的「原任課教師」下拉未鎖定為本人（可選全校 20 位）；「教師管理」頁籤對教學組長也可見。兩者的越權寫入都由 `firestore.rules` 擋下（情境 2/4 已驗證回 403），屬體驗問題。

**已知限制**：e2e 環境（headless Chromium ＋ 本機 Emulator）下登入成功率僅約兩到四成——Firebase 認證成功但 bootstrap 的某個 Firestore 一次性查詢永不回應，畫面停在登入遮罩。已排除種子資料、projectId 命名空間、上述兩個並發缺陷、long-polling、重啟 emulator、每次全新瀏覽器、快取 Firebase SDK 等原因，根因仍未定位；**無法判定正式環境是否受影響**，不會拿正式站驗證。操作測試以重試繞過，穩定度本身由 `e2e-00-login-stability` 專門量測並如實回報。詳見 `test/e2e/README.md`。

新增指令 `npm run test:e2e`（需先 `npm run emu`、`python start-server.py`、`npm run seed`）。

## [2026-08-11] 完整假資料情境測試（Firebase Emulator，90 案全通過）

建立一套在本機 Firebase Emulator 上跑的情境測試，用固定 seed 產生的完整假資料涵蓋四類情境，**全程不觸及正式 Firestore**。動機是這套系統上線後，課表解析、三種審核流程狀態機、月結算的假別扣減、多租戶隔離與學期唯讀鎖都只靠人工點擊驗證過，缺乏可重複執行的回歸網；而唯一既有的規則測試 `test/v2-rules-matrix.mjs` 是直接打正式庫的（2026-07-30 事故來源）。

**安全設計（針對 2026-07-30 事故的結構性對策）**：`test/emulator/emu-client.mjs` 的 host 寫死 `127.0.0.1`、專案寫死 `demo-stsystem`（`demo-` 前綴使 Firebase CLI 進入離線模式，不可能連上真實專案），每次連線前先探測對端確實是 Emulator，失敗即中止，不 fallback、不讀任何憑證檔——沒有任何程式路徑可以指向正式庫。

**假資料**（`test/fixtures/`，全部固定 seed、日期寫死，可重現）：兩所學校（`demo-alpha` 9 班／`demo-beta` 6 班），各 22 位教師（主任／教學組長／一般教師／3 位未綁定 email／2 位不任課行政）、兩個學期的完整課表（排課器採 most-constrained-first 貪婪，產出後實際驗證無教師衝堂、無班級重複排課）、22 筆已成立紀錄（8 種假別，中英文代碼混用＋一般調課／自行調課）、6 筆待審請求（代課單簽／調課雙簽待同意／待核准／多重調課部分同意／已駁回／alpha 期舊格式）、操作日誌（欄位形狀對齊規則白名單）。另建平台管理者與「不屬於任何學校」的外部帳號。

**四類情境共 90 案，全數通過**：情境 1 課表匯入與解析 18 案（15 種 CSV 變體打真實 `ScheduleParser`：欄位別名、值別名、BOM、CRLF、缺必要欄、缺值、只有標題列、未知週次、衝堂、同名教師、校訂課程名稱優先、排除領域、前後空白、班級數值排序）；情境 2 調課／代課全流程 28 案（打真實 `firestore.rules`：三種申請類型狀態機、同意與核准、私有明細 ACL、偽造已核准／冒名發起／自我同意／灌代課鐘點／假冒自我調課等越權嘗試、學期唯讀鎖、稽核軌跡不可竄改）；情境 3 月結算與調代課單 19 案（民國學年換算、寒暑假週數、16 種假別代碼逐一驗證扣減與否、完整課表的結算不變量、週次推算與版面組裝）；情境 4 多學期與多校隔離 25 案（跨校讀寫全面阻斷、email 索引與學校歸屬自我限定、歷史學期唯讀與刪除權、平台管理者與開校申請的權限邊界）。

**測試骨架**：`harness.mjs` 的 deny 斷言強制要求 HTTP 403——被 400/404 等其他原因擋下不算通過，避免「測試綠燈但擋住它的其實不是權限規則」這種假保證。

**開發過程中修正的兩個會讓結論失效的問題**：(1) Firestore Emulator 要繞過 Security Rules 必須明確帶 `Authorization: Bearer owner`，不帶 header 是被當成「未登入使用者」並套用規則——原本的種子寫入因此全被規則擋下，第一版測試等於在空資料庫上跑，卻有 17/28 顯示通過（deny 案例在空庫上自然成立）；(2) 種子改用 `mustSetDoc()`，任何寫入失敗立刻中止，不再靜默略過。另訂正 fixture 的 `operationLogs.actor` 欄位形狀以對齊規則白名單。

新增指令：`npm run emu`（啟動 emulator）、`npm run seed`（只種資料，供 Emulator UI 手動檢視）、`npm run test:scenarios`（跑全部情境）。`firebase-tools` 與 `papaparse` 加為 devDependency（原全域 firebase-tools 安裝已損壞）。使用說明見 `test/emulator/README.md`。測試過程確認的 5 項系統既有行為（非測試失敗）記於 `docs/ISSUES_LOG.md`。

## [2026-07-31] hotfix：v2- 頁籤點擊無反應（P1，上線後即時修復）

`app.js` 1.13.7→1.13.8、`v2-app.js` 0.1.10→0.1.11。正式站課表為空時，「待辦/調代課紀錄/操作日誌」等 `v2-` 開頭頁籤點擊完全無反應（靜默 no-op）。根因是 `v2-app.js` `bootstrap()` 前段（原約第 4472-4476 行）對 `window.app.canSwitchToTab` 的 monkey-patch 執行時 `window.app` 尚未建立（於 `await authMod.initAuthService()` 之後才由 `app.js` 的 `DOMContentLoaded` 建立），`if (window.app && ...)` 防呆檢查本身失敗，patch 整段被跳過、從未真正生效。此問題於 Stage 3 opus 重驗時已發現並記錄於 `docs/ISSUES_LOG.md`（原判斷為「行為變化需另案評估、非本次修復範圍」），此次因正式站課表為空、缺陷實際影響使用而列為 P1 即時修復。

修法（根治，消除時序依賴）：
- `src/js/app.js` `canSwitchToTab()`（約 986 行起）原生加入 `if (tabId.startsWith('v2-')) return true;`，緊接在 `schedule`/`teachers`/`settings` 白名單之後。V1 模式沒有 `v2-` 開頭的頁籤，此檢查無害；註解說明這取代了原 v2-app.js 的 monkey-patch。
- `src/js/v2-app.js` `bootstrap()` 內原本的 monkey-patch 區塊（含其誤導性的時序註解）整段刪除，原地留一行註解指向 `app.js` 的原生支援。
- `docs/ISSUES_LOG.md` 對應條目（Stage 3 opus 重驗另案記錄）狀態更新為已解決，附修法與日期。

走讀確認：`v2-` 頁籤在 `scheduleData` 為空時可正常切換；V1 模式（無 `?v2=1`）完全不受影響（其頁籤本來就不以 `v2-` 開頭，新增的判斷分支不會命中）；月結算等既有 V1 頁籤的「需先匯入課表」鎖定行為不變（新分支只新增放行條件，不影響原有的 `schedule`/`teachers`/`settings`/鎖定判斷邏輯）。`npm run check`、`npm test` 皆通過。**只改上述範圍，未 commit。**

## [2026-07-31]（feature/permission-system）多租戶研究 Stage 4：多租戶開通（未 commit）

依 `docs/RESEARCH-multitenancy-semester.md` §4（開放註冊的誠實風險評估）／§8 路線圖 Stage 4，與 `docs/RESEARCH-blaze-followup.md` 的補充查證（Blaze 無硬性支出上限、App Check 改選 classic reCAPTCHA v3 免費額度更高、實際部署區域 asia-east1 單價比原估的 nam5 便宜四成）。動機：開放 20+ 校自助申請使用。已定案設計：自助申請 + 平台管理者輕量審核（非全自助建校）。opus 驗收第一輪不通過（3 阻斷/3 高/5 中/6 輕），逐項修復詳見下方「修復」小節，本條目已含全部修復。**只寫程式碼，未寫 Firestore、未部署、未跑 `v2-rules-matrix.mjs`、未跑任何離線腳本、未 commit。**

### 新增

- **`src/js/modules/v2/schoolApplicationService.js`**（新檔）：統一負責三個頂層集合的 CRUD——`schoolApplications/{uid}`（申請開通新學校，doc id 綁申請人 uid）、`platformAdmins/{uid}`（client 唯讀）、`schoolDirectory/{schoolId}`（公開學校名錄）。核心函式 `approveApplication()` 分兩個循序 `writeBatch` 執行（非單一原子批次）：第一批建立 `schools/{id}/config/main` + `schoolDirectory/{id}`，第二批更新申請狀態 + 申請人 `userDirectory`——拆兩批的理由是不依賴「同一 batch 內 exists()/get() 能否看到批次內更早操作效果」這個未文件化的行為；也是本設計依賴的 schoolId 衝突防線（Firestore 對已存在文件送出寫入會判定為 update 而非 create，platformAdmin 的 create-only 權限自然拒絕）。失敗重試設計：第一批失敗無副作用可直接重試；第一批成功、第二批失敗時，重試會用「`schoolDirectory` 既有紀錄的 `schoolName` 是否與本申請相同」這個啟發式判斷是否要跳過第一批，已知限制（極端巧合誤判）寫在函式檔頭
- **登入遮罩改造**（`v2-app.js`）：`resolveIdentity()` 找不到教師配對時，不再呼叫 `signOutUser()` 直接登出，改由 `enterApplyFlow()` 導向**雙選項**畫面（opus 驗收 B1 修復後），保留 Firebase Auth session 供使用者在遮罩內完成：
  - email 未驗證 → 「請先驗證 email」畫面 + 寄送/重新寄送驗證信按鈕（`authService.sendVerificationEmail()`，新增）
  - **「加入既有學校」**（B1 新增，恆常顯示）：輸入學校代碼直接自寫 `userDirectory`（`dataSvc.upsertUserDirectoryEntry()`），成功後重新整理頁面重跑登入鏈——修復「新校第二位起教師從未登入過、永遠卡在查無教師配對」的阻斷級問題
  - 無申請紀錄或曾被駁回 → 「申請開通新學校」表單（學校名稱 + 學校代碼，代碼欄位失焦時即時查詢 `schoolDirectory` 提示是否已被使用）
  - 申請審核中 → 狀態卡片（學校名稱/代碼/送出時間）
  - 已核准（邊界情況）→ 提示重新嘗試登入
  - 所有分支底部皆有「登出，改用其他帳號」——是這個畫面唯一真正呼叫 `signOutUser()` 的入口
- **平台管理者審核頁**（`v2-app.js` `renderPlatformAdminReviewTab()`）：設定頁新增卡片（`index.html` 新增 `#v2-platform-admin-card`，預設 `display:none`，非平台管理者完全看不到痕跡），列出待審申請，核准/駁回各附 `confirmDialog()` 二次確認；駁回原因輸入沿用既有 `promptRejectReason()` textarea modal（Stage 5「殺 prompt()」統一成果），未新增 `window.prompt()` 用法。守門邏輯 `_v2IsPlatformAdmin` 獨立於 `roleService` 的校內角色判斷（一個人可能同時是某校 director 也是平台管理者）；opus 驗收 M3/M4 後改為惰性查詢（設定頁首次開啟才查一次並快取，之後每次切到設定頁重繪清單）。新增「疑難排解：已核准的申請」解套區塊（opus 驗收 H2）
- **App Check**（`firebaseConfig.js`）：新增 classic reCAPTCHA v3（非 Enterprise，依 `RESEARCH-blaze-followup.md` §3 查證，v3 免費額度每月 100 萬次遠高於 Enterprise 的 1 萬次，且超額 fail-open 不粗暴擋請求）的載入與初始化程式碼，站台金鑰為空字串佔位常數（`RECAPTCHA_V3_SITE_KEY`），空值時完全跳過初始化並 `console.info` 提示，**不影響任何現有登入/資料流程**；不啟用 enforcement（Console 端獨立開關，啟用步驟寫進 `docs/STAGE4-DEPLOY.md`）
- **緊急支出風控腳本**：`scripts/emergency-brake.js`（`--brake --yes` 把線上 `firestore.rules` 換成全 deny 版本並部署、`--restore --yes` 還原、`--status` 實際取回 ruleset 內容比對是否為全 deny；比照 `firestore-deploy-rules.js` 的 ruleset/release API 呼叫方式；opus 驗收 H1/M2）；`scripts/bootstrap-platform-admin.js`（`--uid=`/`--email=` 建立 platformAdmins 記錄，`--email=` 走 Identity Toolkit `accounts:lookup` REST API 查 uid，未實際驗證過此路徑的可靠性，文件已註明 `--uid=` 是更可靠的替代路徑；`--dry-run` 預設；另支援 `--list`/`--remove`，`--remove` 內建最後一位管理者保護，opus 驗收 L6）
- **`docs/STAGE4-DEPLOY.md`**（新檔）：部署順序（回填 → 規則 → 建立第一位平台管理者 → 前端）、App Check 啟用步驟（建站台/填金鑰/Console 註冊/觀察期/開 enforcement 時機）、支出風控（多門檻預算警報建議金額、緊急煞車操作、為何不採 Cloud Function 自動斷流）、已知限制（含孤兒學校人工清理程序）、三類族群全鏈走讀
- **`docs/STAGE0-DEPLOY.md`「附註：Stage 4」**：三類族群（現有 inhu 成員／新校成員／全新陌生人）× 四組合部署矩陣分析，並記錄 B1 修復後 `backfill-user-directory.js` 從建議提升為硬性前置條件

### 規則變更（`firestore.rules`，v2.6 → v2.7）

- 新增 helper：`isEmailVerified()`、`isPlatformAdmin()`（讀 `platformAdmins/{uid}` 是否存在）、`isValidNewSchoolConfigWrite()`、`isValidSchoolApplicationReviewFields()`（opus 驗收 L3 新增）
- `schools/{schoolId}/config/{docId}`：新增 `allow create: if isPlatformAdmin() && docId=='main' && isValidNewSchoolConfigWrite(...)`（opus 驗收 L2 補 `docId=='main'` 鎖），與既有 `allow write: if isDirector(schoolId)` 並存（OR 語意，互不影響——新校此刻沒有 director，兩分支不會同時命中同一次請求）
- 頂層 `userDirectory/{uid}`：自寫分支新增 `isEmailVerified()`（Stage 3 上線時刻意留白，本階段補上）；新增 `isPlatformAdmin()` 代寫分支（approval 時代寫申請人 userDirectory，不要求 email_verified——申請時已在 schoolApplications 驗證過一次）。權限面誠實揭露：platformAdmin 可代寫**任意** uid 的 userDirectory，不限申請中那一位，理由與風險評估寫在該 match 區塊完整註解
- `schools/{schoolId}/joinAttempts/{uid}`：create/update 新增 `isEmailVerified()`（opus 驗收 B3）
- 新增頂層 `platformAdmins/{uid}`：read 僅本人，write 恆 `false`
- 新增頂層 `schoolDirectory/{schoolId}`：read 拆 `get`（任何登入者）/`list`（僅 platformAdmin，opus 驗收 M1），write 僅 platformAdmin 且僅 create
- 新增頂層 `schoolApplications/{uid}`：create 需本人 + `isEmailVerified()` + 欄位白名單/型別/長度驗證 + `status=='pending'`；update 分 platformAdmin（`pending→{approved,rejected}` 或 `approved→rejected`，opus 驗收 H2 新增後者，僅能動流程欄位且審核欄位另有型別/長度驗證）與本人（僅限 `status=='rejected'` 時重新送出，`createdAt` 鎖定不可變，opus 驗收 L4）兩分支；delete 恆 `false`

### 測試

- `test/v2-rules-matrix.mjs` 新增 X31-X42（12 條攻擊案例，涵蓋 schoolApplications 的 applicantUid/欄位白名單/狀態機/讀寫越權/自我核准、platformAdmins 自我提權與越權讀取、schoolDirectory 與新校 config 的非 platformAdmin 建立嘗試、schoolDirectory update/delete 恆 DENY）。只寫碼未執行；絕大多數是 DENY 案例，唯一含正向 setup 步驟的 X40 依賴 email_verified 狀態（改用解析 idToken 的 email claim，不依賴憑證檔的 `.email` 欄位，opus 驗收 M5）；「platformAdmin 把已核准申請改成 rejected 以外的值應 DENY」因缺 platformAdmin 測試帳號如實記錄為已知覆蓋缺口（不硬湊誤導性案例）
- `npm run check`（38 檔語法檢查）與 `npm test`（既有 5 支測試，合計 99 案）皆通過（opus 驗收修復後重跑同樣全過）

### 修復（opus 驗收：3 阻斷、3 高、5 中、6 輕）

**阻斷**
- **[B1]** 原設計沒考慮到「新校第二位（含之後）教師從未登入過、無 `userDirectory` 條目」這一類使用者——`authGuardV2.resolveSchoolIdForUid()` 查無條目原本無條件 fallback `DEFAULT_SCHOOL_ID`（`inhu`），會讓這類教師的登入永遠去 `inhu` 的 `emailIndex` 找自己（查無所獲），永遠卡在查無教師配對，原 TODO 描述的目標行為從未實作。修復：查無條目（非讀取失敗、非部署過渡期 `permission-denied`）回傳 `null`，`resolveIdentity()` 直接回傳 `null` 且不寫 `joinAttempt`；`v2-app.js` 登入遮罩新增「加入既有學校」（輸入代碼 → 自寫 `userDirectory` → 重跑登入鏈）與既有「申請開通新學校」並列的雙選項畫面。相容紅線：`scripts/backfill-user-directory.js` 對 `inhu` 現有成員的執行從「建議」提升為部署硬性前置條件（否則未回填成員會被誤判為查無所屬學校），四份文件已同步記錄
- **[B2]** email 驗證完成後的「重新確認」按鈕原本只呼叫 `user.reload()`，只更新本機 `user` 物件的 `emailVerified` 屬性，未更新「已快取、附帶在後續請求上的 ID token」——Firestore 規則讀的是 `request.auth.token.email_verified`（token 內的 claim），需要 `getIdToken(true)` 強制刷新才會重新簽發。修復：補上 `await user.getIdToken(true)`，兩步都做才能讓緊接著的 `schoolApplications`/`joinAttempts`/`userDirectory` 寫入通過規則檢查
- **[B3]** B1 修復後陌生人不再誤打 `inhu` 的 `emailIndex`；`joinAttempts` 的 create/update 規則補 `isEmailVerified()`（與 `schoolApplications`/`userDirectory` 收緊方向一致）；查無所屬學校（`schoolId===null`）時不再寫入任何學校的 `joinAttempts`（沒有學校可歸屬）

**高**
- **[H1]** `scripts/emergency-brake.js` 原本裸執行（不帶參數）就是拉煞車——對一個「一鍵讓全平台斷線」的腳本，這個預設行為誤觸發代價過高。改為必須同時帶 `--brake --yes`（拉煞車）或 `--restore --yes`（還原）才會執行，裸執行只印用法說明；刪除檔頭「沒有 --dry 是設計取捨」的錯誤陳述
- **[H2]** `approveApplication()` 偵測到 `schoolDirectory` 同代碼同名紀錄時，原本靜默判定為「同一筆申請的重試」直接跳過第一批——但這個啟發式不是決定性證據，靜默跳過可能誤把一筆申請「綁」到另一筆不相關申請已建立的學校。修復：改丟 `SameNameConflictError`，`v2-app.js` 接住後顯示「該 schoolId 已存在同名學校，僅執行綁定」的二次確認，確認後才帶 `confirmedSkipFirstBatch:true` 重試；規則新增 platformAdmin 的 `approved→rejected` 解套分支，新增 `revertApprovedApplication()` 與對應 UI（「疑難排解：已核准的申請」區塊），供核准流程卡住或誤核准時撤銷（不會刪除已建立的學校資料）
- **[H3]** `rejectApplication()` 原本沒有檢查「這筆申請是否已對應到真實建立的學校」，可能造成「申請顯示已駁回，但它宣稱的學校卻真實存在」的孤兒資料。修復：簽章改吃完整 `application` 物件（需要 `desiredSchoolId`/`status`），駁回前檢查 `status==='approved'` 或 `schoolDirectory` 同代碼同名，符合任一即阻擋並提示改用核准或人工清理（`docs/STAGE4-DEPLOY.md` 補人工清理程序）

**中**
- **[M1]** `schoolDirectory` 的 read 拆成 `get`（任何登入者，供加入流程查單一代碼）與 `list`（僅 platformAdmin），原本 `allow read` 會讓任何登入者一次撈走全平台學校名單
- **[M2]** `emergency-brake.js --status` 原檔頭誤寫「本 API 不提供規則原始內容下載端點」——訂正：Rules API 的 `projects.rulesets.get` 本來就會回傳 `source.files[].content`，`--status` 改為實際取回目前線上 ruleset 內容並與 `DENY_ALL_RULES` 逐字比對，明確回報「目前是否處於緊急煞車狀態」
- **[M3]** `renderPlatformAdminReviewTab()` 原本只在 bootstrap 執行一次，設定頁重複開啟看到的是過期快照。接上既有的「設定」頁籤切換 hook（`bindV2TabSwitches()`），每次切到設定頁都重繪
- **[M4]** 平台管理者身份判斷（`isPlatformAdmin()`）原本在 bootstrap 對**每一位**登入者無條件查一次 `platformAdmins/{uid}`，絕大多數使用者都不是，等於白白多一次讀取。改為惰性查詢：`_v2IsPlatformAdmin` 初始為 `null`（尚未查過），只在第一次呼叫 `renderPlatformAdminReviewTab()` 時才查並快取，登出／身份切換時重置回 `null`
- **[M5]** `test/v2-rules-matrix.mjs` 補 X40（教師合法建立自己的 pending 申請後，自我更新為 approved 應 DENY，測 update 規則而非既有 X33 的 create 規則）、X41/X42（`schoolDirectory` update/delete 恆 DENY，不論文件是否存在）；「platformAdmin 把已核准申請改成 rejected 以外的值應 DENY」因本檔三個測試帳號皆非 platformAdmin、無法建立前置狀態，如實記錄為已知覆蓋缺口（不硬湊會因為錯誤理由才 DENY 的誤導性案例）

**輕**
- **[L1]** `test/v2-rules-matrix.mjs` 檔頭版本字串訂正為 v2.7（原本仍寫 v2.6，與 firestore.rules 實際版本不同步）
- **[L2]** `isValidNewSchoolConfigWrite()` 的 `initialAdminEmails` 原本只驗證「是 list 且非空」，未逐項驗證元素型別；Firestore 規則語言（CEL 子集）沒有確認可用的通用逐項述語語法（`.all()` 等 CEL 巨集未見官方文件列為 Firestore Security Rules 支援項目，貿然採用有部署期才發現語法錯誤的風險），改用「精確比對實際寫入形狀」：鎖 `size()==1` 並用陣列索引 `[0] is string` 驗證，比逐項驗證更嚴格且語法風險更低；另補 `docId=='main'` 鎖（見上方規則變更）
- **[L3]** `schoolApplications` 的 platformAdmin 審核欄位（`reviewedAt`/`reviewedBy`/`rejectReason`）原本只有 `hasOnly()` 白名單、無型別/長度驗證，新增 `isValidSchoolApplicationReviewFields()`（容忍欄位不存在或為 `null`，比照既有 `archives.note`/`substituteRecords.details` 的既有驗證模式）
- **[L4]** 申請人被駁回後重新申請（`update` 的本人分支）原本沒有鎖定 `createdAt`，理論上可被重寫成任意值；新增 `request.resource.data.createdAt == resource.data.createdAt`
- **[L5]** `docs/STAGE4-DEPLOY.md` App Check 啟用步驟補充提醒：`firebaseConfig.js`/`authService.js` 等子模組沒有 import 版本查詢參數（沿用 `docs/STAGE0-DEPLOY.md` 既有結論，不新增機制），部署後需硬重新整理才會載到新版
- **[L6]** `scripts/bootstrap-platform-admin.js` 的 `--remove` 補「最後一位平台管理者」保護——移除後若名冊會變空則預設拒絕，需明確加 `--force-remove-last` 才會放行，避免把系統鎖進「沒有任何人能審核學校申請」的狀態；檔頭補充本腳本以新增為主要用途的定位

## [2026-07-31]（feature/permission-system）多租戶研究 Stage 3：SCHOOL_ID 動態化（未 commit）

依 `docs/RESEARCH-multitenancy-semester.md` §4（集合設計預告：頂層 `userDirectory`）／§8 Stage 3。動機：`SCHOOL_ID`（`schemaConstants.js:14`）原本是 import-time 常數，全 app 只能服務寫死的 `'inhu'`；要推廣多校（使用者已確定要做，Stage 4 開放註冊隨後即做），必須把「schoolId 從哪裡來」改為「登入後由使用者身份動態解析」。本階段是純鋪路，**不改變任何現有 `inhu` 使用者可觀察到的行為**——只是解析機制從寫死常數換成 runtime 解析 + 相容期 fallback。opus 重驗兩輪：第一輪 4 中／6 輕，第二輪 1 必修／4 小項＋1 筆另案記錄，本條目已含兩輪全部修復。**只寫程式碼，未寫 Firestore、未部署、未跑 `v2-rules-matrix.mjs`、未跑回填腳本、未 commit。**

### 修復（opus 重驗第二輪：1 必修、4 小項）
- **[必修1]** `resetV2ViewState()` 清空 `dm.scheduleData` 等欄位（第一輪中4修復）打破了「dm 內容與 `_v2LastAppliedScheduleSig` 恆一致」的不變式：同一分頁內登出後用同一帳號再登入，若新一輪課表快照與上次相同（`updatedAt`/長度都沒變），`applyRemoteSchedule()` 算出的簽章會跟殘留的舊值相等而提早 `return`，但 `dm.scheduleData` 已經被清空——本該回填的快照被誤判成「重複，不必套用」，畫面永久空白，且下次 approver 編輯課表時會把這份空快照當「本機完整快照」回寫、覆蓋全校雲端課表。修法：`resetV2ViewState()` 在 `_v2ScheduleReady = false;` 旁一併 `_v2LastAppliedScheduleSig = null;`
- **[輕2]** `applyV2LocalStorageKey(getActiveSchoolId())` 之後緊接呼叫 `window.app?.loadSavedData?.()`，從「這所學校」的 school-scoped 本機鏡像回填 `dataManager`——key 已切換到正確學校，不違反 school 隔離；同時修復 `resetV2ViewState()` 清空 dm 欄位後、Firestore 課表訂閱首次快照抵達前這段視窗內畫面空白閃爍，以及暫時離線時完全沒有本機資料可顯示的離線韌性下降。`loadSavedData()` 內部走 `dataManager.loadFromStorage()` 直接賦值，不經 `wrapScheduleMutator`，不觸發回寫，也不受 `_v2ScheduleReady` 影響（這批資料只用於顯示，是否放行回寫雲端仍然只看 `_v2ScheduleReady`）
- **[nit3]** 同 uid re-emit（`identityChanged===false`，Firebase SDK 本機快取還原/token 刷新等情境會觸發）路徑原本不會重置 `_v2ScheduleReady`（該旗標只在 `resetV2ViewState()`——即 `identityChanged===true`——內被清空），但 `clearSubs()` 在**每一次** `onAuthStateChange` 都會執行、無條件取消所有既有訂閱（含課表訂閱）。若 `identityChanged===false`，舊訂閱已停但旗標維持前一輪的 stale-true，於「舊訂閱已停、新訂閱還沒回報」的窗口內誤放行課表回寫。改為 `clearSubs()` 之後、判斷 `identityChanged` 之前，無條件把 `_v2ScheduleReady` 設為 `false`（與 `resetV2ViewState()` 內的重置疊加執行，冪等無害）
- **[nit4]** `authGuardV2.resolveSchoolIdForUid()` 的 `readFailed` 分支拋出的錯誤，原本只讓遮罩顯示通用文案「登入驗證時發生錯誤」。新增 `_v2GateErrorMessage` 記錄拋出的 `e.message`，`renderAuthGate()` 改顯示具體原因（例如「無法確認使用者所屬學校（讀取 userDirectory 失敗）」）；`unlockV2App()` 一併清除這個訊息；渲染去重的 `key` 併入訊息內容，避免兩次連續、訊息不同的失敗被誤判成「同一狀態」而跳過重繪
- **[nit5]** `userDirectory` 規則的白名單正則加上 `^`/`$` 錨點（`matches('^[a-z0-9_-]{1,50}$')`），不依賴「`.matches()` 文件上說隱含全字串匹配」的間接保證，直接在規則本文表達完整意圖，成本為零

### 另案記錄（不在本輪修，已寫入 `docs/ISSUES_LOG.md`）
- `v2-app.js` 的 `window.app.canSwitchToTab` patch 位於 `initAuthService()` 之前，該時點 `window.app` 尚未由 `app.js` 的 `DOMContentLoaded` 建立，patch 的防呆檢查 `if (window.app && ...)` 因此恆為假，patch 從未生效——Stage 3 之前就存在的既有問題，非本次改動引入。意外關聯：這正是必修 1 情境下（`dm.scheduleData` 短暫被清空）approver 仍能正常切換到課表管理／教師管理／學校設定等頁籤、沒有觀察到連鎖症狀的原因（`window.app.canSwitchToTab` 其實一直是原始 V1 版本，判斷條件不只看 `dm.scheduleData` 是否為空）。修復需要先評估「patch 真正生效後」各頁籤可進入性的完整變化範圍，是獨立的分析與驗證工作，故不在本輪 Stage 3 任務範圍內順手修，另案處理

### 新增（schoolId 解析，`schemaConstants.js`／`authGuardV2.js`／`schoolDataService.js`）
- `schemaConstants.js`：移除 `export const SCHOOL_ID = 'inhu'`，改為模組層狀態 `getActiveSchoolId()`／`setActiveSchoolId()`／`resetActiveSchoolId()` + `DEFAULT_SCHOOL_ID='inhu'`（未設定時的相容期 fallback）；`SCHEMA_PATHS` 全部 15 個路徑產生器改吃 `getActiveSchoolId()`；新增 `SCHEMA_PATHS.userDirectoryDoc(uid)` → `userDirectory/{uid}`（頂層路徑，刻意不依賴 schoolId——這正是它存在的意義：在還不知道 schoolId 之前就要能讀到它）
- `schoolDataService.js`：新增 `getUserDirectoryEntry(uid)`／`upsertUserDirectoryEntry(uid, schoolId)`；其餘既有函式**零改動**——已核實它們本來就只透過 `SCHEMA_PATHS.*()` 組路徑，從未直接引用 `SCHOOL_ID` 常數本身，全 app 只有 `v2-app.js` 一處匯出 meta 欄位直接引用過（已改 `getActiveSchoolId()`）
- `authGuardV2.js`：`resolveIdentity()` 開頭新增 `resolveSchoolIdForUid(uid)`——讀頂層 `userDirectory/{uid}` 取得 schoolId（讀取失敗一律 try/catch 接住，視同查無條目）→ `setActiveSchoolId()`，才繼續走既有的 `getInitialDirectorEmails()`/emailIndex/teachers/userMappings 配對流程（這些函式全部依賴 `SCHEMA_PATHS`，必須排在 `setActiveSchoolId()` 之後才會讀到正確學校的資料）；查無條目時 fallback 到 `DEFAULT_SCHOOL_ID`；登入成功（`teacher` 確定非 null）且 `userDirectory` 尚無條目時，補寫一筆（`upsertUserDirectoryEntry`，失敗不阻擋登入）——讓現有成員不必等到回填腳本執行才收斂，下一次登入即為穩定態
- `clear()` 新增 `resetActiveSchoolId()`（登出清空，實際登出路徑走 `v2-app.js` 的 `onAuthStateChange(user=null)` 分支直接呼叫，這裡是讓本函式自身行為完整，不依賴呼叫端多做一步）

### 新增（規則，`firestore.rules` v2.5 → v2.6）
- 新增頂層 `match /userDirectory/{uid}`（見檔頭第 8 點）：`read`／`create`／`update`／`delete` 皆限本人（`request.auth.uid == uid`）；`create`/`update` 欄位白名單 `hasOnly(['schoolId','createdAt'])`、`schoolId` 須為字串、不可含 `/`（防止字串插入路徑模板 `schools/$(schoolId)/config/main` 而使解析出的路徑段數偏離文件路徑必為偶數段的規則，比照 `schemaConstants.emailIndexDoc()` 對相同類型輸入的既有防禦）、且須通過 `configExists(schoolId)`（防止指向不存在的學校）
- 刻意未加 `email_verified` 收緊——本階段唯一寫入路徑是 `authGuardV2.upsertUserDirectoryEntry()`，只在既有 `isMember`/`isInitialDirector` 等機制已判定登入合法「之後」才呼叫，不是任意登入者可自由決定寫入任意 schoolId 的開放端點；留給 Stage 4（開放註冊，屆時任意登入者都可能觸發建校/加入流程）收緊

### 新增（localStorage 前綴化，`v2-app.js`／`app.js`）
- `app.js`：新增 `getLocalStorageKey()` 方法（V1 預設回傳未加前綴的 `'substituteSystemData'`，行為與 Stage 3 之前完全一致）；`loadSavedData()`／`saveDataToStorage()`／`clearLocalData()` 三處硬寫的字面值改呼叫這個方法
- `v2-app.js`：新增 `applyV2LocalStorageKey(schoolId)`，於身份解析成功後呼叫——僅對 `DEFAULT_SCHOOL_ID`（`'inhu'`）執行一次性遷移（新 key `substituteSystemData:{schoolId}` 不存在、舊 key 存在時，**複製**一份到新 key，刻意不刪除舊 key，讓 V1 模式維持舊 key 不動）；之後覆寫 `window.app.getLocalStorageKey` 回傳新 key。已知限制：app.js 建構子在 DOMContentLoaded 時的第一次 `loadSavedData()` 早於身份解析完成，無可避免仍讀舊 key，不影響正確性（V2 真相來源是 Firestore 訂閱，很快會覆蓋）
- `patchClearLocalData()` 改用 `this.getLocalStorageKey()` 清除 school-scoped key，不再清舊的未加前綴 key（V1 資料不受 V2 的「清除所有資料」波及）

### 新增（快取隔離，`v2-app.js`／`semesterState.js`）
- `resetV2ViewState()` 新增 `semesterState.setCurrentSemesterId(null)`——「school 切換」維度：schoolId 改變必然伴隨身份改變（不同 uid），本函式本來就在身份「實際改變」時無條件執行，故不需要額外判斷「schoolId 是否真的不同」，直接併入既有的清空範圍
- 登出分支（`onAuthStateChange(user=null)`）新增 `schemaConstants.resetActiveSchoolId()`
- `semesterState.js` 檔頭原本標記的 Stage 3 相依（「若 SCHOOL_ID 改成 runtime 解析，本模組須改為 `Map<schoolId, semesterId>`」）已重新評估並訂正：不需要改成 Map——「一個分頁同時只服務一所學校」這個前提在 Stage 3 之後依然成立（`getActiveSchoolId()` 本身也只有單一模組層級變數），真正需要處理的只是「切換時舊值不能殘留」，已透過上述 `resetV2ViewState()` 的新增一行解決

### 新增（回填腳本）
- `scripts/backfill-user-directory.js`：讀 `schools/{school}/userMappings`（既有成員），為每個 uid 建立 `userDirectory/{uid}` 條目；`--school=` 參數（預設 `inhu`）；`--dry-run` 預設要求；偵測「uid 已登記在其他 schoolId」的衝突並拒絕覆寫（目前只有一校，理論上不會觸發，防禦性設計）。**本次僅寫好腳本，未執行（含 --dry-run）**

### 四組合部署矩陣（`docs/STAGE0-DEPLOY.md`「附註：Stage 3」）
- 與 Stage 0（`emailIndex`）／Stage 2（`semesterId`）的「必須先部署 rules 再部署 client」不同：Stage 3 的 `resolveSchoolIdForUid()`／`upsertUserDirectoryEntry()` 呼叫兩邊都包 try/catch、失敗一律 fallback 或靜默略過、不 rethrow，四組合矩陣顯示**兩個部署順序皆安全**——「新 client × 舊 rules」時 `userDirectory` 讀寫皆被舊規則的預設 DENY 擋下，但 fallback 讓行為等同「舊 client × 舊 rules」；「舊 client × 新 rules」時舊 client 完全不知道這個新集合存在，新增的 match 區塊是純附加、不影響任何既有 match，行為同樣不受影響
- 回填腳本因此**不是部署前置條件**（與 Stage 0/2 的回填不同，那兩者缺席會造成功能性中斷或查詢遺漏）：新 client × 新 rules 且回填未跑時，首次登入靠 `getDoc` 對不存在文件回傳 `exists()===false`（不是 `permission-denied`）觸發 fallback，登入成功後自動補寫，下一次登入即為穩定態，全程不需要人工介入
- 建議部署順序仍維持與 Stage 0/2 一致的「rules → client」節奏，理由不是正確性風險（兩個順序都安全），而是減少「新 client × 舊 rules」這格會出現的、本身無害但屬雜訊的 `permission-denied` console 警告

### 修復（opus 驗收：4 中、6 輕）
- **[中1]** 「清除所有資料」（`patchClearLocalData()`）原本只清 school-scoped 新 key，不清未加前綴的舊 key——舊 key 在 Stage 3 之後不再被 V2 持續覆寫，成為「一次性遷移時複製過去」的永凍快照，若之後觸發 `legacyMigrationService` 的偵測流程，會把已清除的舊資料誤判成「V1 遺留資料」提供遷移，執行後等於把已刪除的紀錄復活寫回 Firestore。改為兩把 key 一起清；同步訂正 `legacyMigrationService.js` 檔頭一段寫反的風險結論（原文誤稱「風險變小」，實為「風險變大」，見該檔案修正後的完整說明）
- **[中2]** `resolveSchoolIdForUid()` 原本把「讀取失敗」與「查無條目」都 fallback 到 `DEFAULT_SCHOOL_ID`，混為一談。改為回傳值加 `readFailed` 旗標：`permission-denied`（部署過渡期已知情境）仍視同查無條目 fallback；其餘任何錯誤碼視為 `readFailed=true`，`resolveIdentity()` 據此 `throw`，沿用既有的「resolveIdentity 本身失敗」外層 catch（`_v2GateError` + 可重試，不 signOut）中止本次登入，不寫入 `joinAttempt`
- **[中3]** 新增自救機制：若 `userDirectory` 記錄的 schoolId（非 fallback 值）底下查無教師配對，改用 `DEFAULT_SCHOOL_ID` 再跑一次配對鏈（僅一次，不遞迴）。抽出 `attemptResolveTeacherForActiveSchool()` 共用邏輯，避免兩份幾乎一樣的配對程式碼；刻意不自動改寫 `userDirectory` 既有條目，避免掩蓋「教師檔本身被誤刪」這類真正的資料完整性問題
- **[中4]** school 切換未清 `window.app.dataManager` 記憶體 → A 校課表可能被 `setDoc` 進 B 校。`resetV2ViewState()` 新增直接欄位賦值清空 `scheduleData`/`teachers`/`classes`/`schoolName`/`substituteRecords`（比照 `applyRemoteSchedule()` 不經 mutator 的做法，避免觸發回寫）。**取捨**：未依原始要求把 `requireSchedule` 守門擴及 `setScheduleData`/`addScheduleEntry`/`updateScheduleEntry`/`removeScheduleEntry` 四個既有方法——實際走讀發現這會產生迴歸：`app.js editorDeleteTeacher()`／`v2-app.js` 教師刪除流程在「刪除全校唯一教師」這個合法邊界情況下會呼叫 `setScheduleData([])`，若這四個方法都套上 `requireSchedule`，這個合法的「清空」操作會被靜默擋下、不回寫雲端，與 `wrapScheduleMutator` 既有註解「這四者允許空課表寫入，那是正確的課表異動」直接衝突。改為更精準地命中風險視窗本身：新增 `_v2ScheduleReady` 旗標，`resetV2ViewState()` 時歸零，`subscribeSchedule()` 收到「目前這所學校」的第一次快照（不論是否為 null）才轉為 `true`；`queueScheduleSync()`（8 個 wrapped mutator 唯一共用的回寫入口）在旗標為 `false` 時一律不回寫。這同時涵蓋「空」與「非空但過期/錯校」兩種情況，且不影響任何既有 mutator 的 `requireSchedule` 語意。已完成走讀確認：「清除所有資料」（`clearAllSchoolData()`）課表歸零走 `dataSvc.saveSchedule()`，完全不經過 `wrapScheduleMutator`/`queueScheduleSync()`，不受這次改動影響；正常課表匯入/編輯發生在登入後的互動階段，`_v2ScheduleReady` 屆時早已為 `true`，不受影響
- **[輕5]** 登出分支新增 `delete window.app.getLocalStorageKey`，還原 `applyV2LocalStorageKey()` 對 `window.app` 的覆寫，避免同分頁登出後未整頁重新整理就換帳號登入時，短暫空窗期間沿用上一所學校的 key
- **[輕6]** `userDirectory` 規則的 schoolId 驗證原本用負面檢查 `!schoolId.matches('.*/.*')`，但 Firestore 規則的 `.matches()` 是 RE2 全字串匹配、`.` 預設不匹配換行字元，一個同時含 `\n` 與 `/` 的字串（例如 `"inhu\n/x"`）會讓 `.matches('.*/.*')` 因無法跨越 `\n` 而回傳 `false`，負面檢查因此被繞過（即使字串明明含 `/`）。改為正面白名單 `matches('^[a-z0-9_-]{1,50}$')`（opus 重驗 5 再加上 `^`/`$` 錨點，不依賴「文件說 `.matches()` 隱含全字串匹配」的間接保證），只允許小寫英數字/底線/連字號、長度 1-50，無繞過空間
- **[輕7]** `operationLogger.js` 新增匯出 `clearFailedLogs()`，`resetV2ViewState()` 呼叫——`failedLogs` 記的是「哪次寫入失敗」，身份/學校切換若不清空，操作日誌頁籤的「寫入失敗」橫幅會沿用上一位使用者（可能是不同學校）的殘留計數
- **[輕9]**（原編號 8 併入中1；此處為報告取捨記錄）`userDirectory/{uid}` 與報告 §4.2 規劃中的 `schoolOwners/{uid}` 高度重疊，Stage 4 收斂方向已記錄於下方「取捨與報告規格出入」
- **[中10]** 部署矩陣訂正：「新 client × 舊 rules」時每次登入的失敗請求數，原稿估計「兩次」，但 `onAuthStateChange` 在單次登入過程中會因 Firebase SDK 內部行為 re-emit 多次，實測環境下 `resolveIdentity()` 平均被觸發 2 次、每次各 2 次 `userDirectory` 請求，**實際約 4 次**，已於 `docs/STAGE0-DEPLOY.md`「附註：Stage 3」訂正；另補記 `userDirectory` 的 `configExists(schoolId)` 檢查構成一個 schoolId 存在性探測端點，歸入報告 §4.5 已列的「偵測式跨校探測」殘留風險類別（非新增破口），見同一份文件新增的「已知殘留風險」一節

### 取捨與報告規格出入
- **userDirectory 的 create 未加 `email_verified` 驗證**：報告 §4.1 把 `email_verified` 列為開放註冊（Stage 4）才需要的防線之一，但也提到「create 需 email_verified 可留到 Stage 4 再收緊」（本次任務規格原話）——本階段唯一的寫入路徑是登入已通過 `isMember`/`isInitialDirector` 驗證後才觸發的一次性收斂寫入，不是任意登入者可自由觸發的開放端點，故本階段不加，Stage 4 開放註冊時再收緊，已在規則與程式碼中留 TODO 註記
- **`userDirectory` 允許本人自行 `delete`**：報告 §4 沒有細談這個操作；本次判斷"本人可讀寫自己的"字面上涵蓋 delete，且目前沒有任何 client 路徑會呼叫刪除，開放此權限不構成額外風險（能刪的永遠只是自己那一份，刪除後下次登入會重新走 fallback），故予以開放，為未來「使用者主動離開學校」之類的功能保留彈性
- **`semesterState.js` 未改為 `Map<schoolId, semesterId>`**：該檔案 Stage 2 驗收修復（輕 11）曾預告 Stage 3 可能需要這個改動；重新評估後判斷不需要——理由見上方「新增（快取隔離）」一節，「一個分頁同時只服務一所學校」的前提沒有被 Stage 3 打破，用 `resetV2ViewState()` 補一行清空即可解決實際的殘留風險，改用 Map 只是換一種形式維護同一份「單一作用中值」的狀態，不會多解決任何問題，且會讓所有既有呼叫端（`getCurrentSemesterId()`/`setCurrentSemesterId()`）的呼叫介面被迫改變（本次任務範圍之外的擴大改動）
- **localStorage 遷移用「複製」而非「搬移」**：任務規格原文使用「搬移」一詞，但同時要求「V1 模式維持舊 key 不動」——若真的搬移（含刪除舊 key），使用者之後切回 V1 模式會看到資料消失，與後者要求直接衝突。判斷「複製、不刪除舊 key」才是唯一能同時滿足兩項要求的實作，已在程式碼與本文件中明確記錄這個字面出入
- **`userDirectory/{uid}` 與報告 §4.2 規劃中的 `schoolOwners/{uid}` 高度重疊**（opus 驗收 輕9）：兩者結構幾乎相同（doc id 綁 uid、記錄一段歸屬關係），差別只在 `schoolOwners` 多了「一人一校、只能 create 不能 update」這個更嚴格的硬約束（見報告 §4.2 的 `schoolOwners` 規則片段），是為「全自助建校」變體設計的節流閥。Stage 4 若採報告推薦的「變體 B：自助申請＋平台管理者審核開通」，`schoolOwners` 的「防止同一人建立第二所學校」語意仍有價值，但不必是獨立集合——建議收斂方向：**Stage 4 直接沿用 `userDirectory` 作為唯一的 uid→schoolId 反查來源，在其上加一個 `role: 'owner' | 'member'`（或等義）欄位區分「這個人是否為建校者」，或改用 create-only 的子規則（`userDirectory` 一旦建立 `schoolId` 後不可 update 改成別的學校）來實現「一人一校」的約束**，而不是維護兩個內容高度重疊、容易漂移不同步的頂層集合。此為 Stage 4 規劃階段的取捨方向記錄，本階段（Stage 3）不實作 `schoolOwners`，也不改動 `userDirectory` 現有的 `create`/`update` 皆允許的權限（本階段自救機制正需要 `update`，見 `authGuardV2.js` 的自救分支說明）

## [2026-07-31]（feature/permission-system）多租戶研究 Stage 5：封存與生命週期工具（未 commit）

依 `docs/RESEARCH-multitenancy-semester.md` §6.2（封存流程＋三個陷阱）／§6.5（operationLogs 衝突解法 b）／§8 Stage 5。動機：完成「保留 3 年 → 期滿匯出封存 → 從雲端刪除」的生命週期閉環。設定頁新增「資料封存」卡片（director 專用，緊鄰「學期管理」）：選學期 → 匯出該學期完整資料（課表、`substituteRecords`/`pendingRequests` 含 private/detail、`operationLogs`）為單一 JSON → 選擇剛下載的檔案做 SHA-256 雜湊 + 雲端當下筆數雙重驗證 → 輸入學期代碼二次確認 → 執行刪除（僅限非目前學期；private/detail 先刪、父文件後刪，沿用既有 `deleteSubstituteRecordsBatch`/`deletePendingRequestsBatch`；課表 doc 一併刪除）→ 寫入不可改/刪的 `archives/{semesterId}` 封存紀錄與操作日誌。全流程每一步失敗或資料在期間漂移都 fail-closed 中止、不推進到可刪除狀態。`operationLogs` 不在 UI 刪除範圍內（client 規則本次未鬆綁「不可改/刪」），改由新增的離線腳本 `scripts/cleanup-operation-logs.js`（`--before=<日期>`，預設 dry-run、需 `--yes` 才實際刪除，永遠先匯出備份）以 gcloud REST 憑證清理，腳本頭註記已核實「gcloud OAuth 憑證不受 client Security Rules 限制」這個前提（引 `firestore-backup.js`/`backfill-semester-id.js` 既有行為為佐證）。opus 驗收第一輪不通過（2 阻斷/4 中/7 輕），第二輪重驗定案通過、追加 6 項非阻斷收尾（1 中/5 輕），本條目已含兩輪全部修復。**只寫程式碼，未寫 Firestore、未部署、未跑 `cleanup-operation-logs.js`、未 commit。**

### 修復（第二輪 opus 驗收：1 中、5 輕，重驗定案通過後的收尾）
- **[中2]** `docs/STAGE5-ARCHIVE.md` 原文誤稱「規則未部署時匯出完全正常、只有刪除受影響」——訂正：輕7+8 讓匯出前必先呼叫 `getArchiveRecord()`（讀 `archives/` 集合），該集合在舊規則下完全沒有 `match` 區塊、預設 `DENY`，規則未部署時**匯出本身就會被擋下**（`permission-denied`），不是只有刪除功能受影響。部署順序段落已改標「強制」而非「建議」，並新增驗證清單 5j 核對此行為
- **[輕1（原編號中1，重新分類為文件澄清）]** `schoolDataService.js` 的 `getRecordDetailsBulk()` 註解原本描述了一個從未存在的「`hasSensitive` 硬比對」機制（`hasSensitive` 只是 `splitSensitive()` 寫入當下的暫時判斷，從未落盤、讀取路徑上無法回頭比對）——刪除該段錯誤描述，改寫為如實的完整性保證機制：僅 `exists()===false` 視為「真的沒有 detail」，其餘任何錯誤一律中止
- **[輕3]** `getRecordDetailsBulkStrict()`/`getRequestDetailsBulkStrict()` 改用 `Promise.allSettled`（共用新輔助函式 `settleStrictDocReads()`）取代 `Promise.all`，彙整後只拋出第一個失敗原因——避免多筆同時 reject 時，未被 `await` 接住的其餘 rejection 被 JS runtime 記成 unhandled rejection 噪音
- **[輕4]** `batchDeleteRefGroups()` 改為依「累計操作數」（`MAX_OPS_PER_BATCH=500`，Firestore 官方硬上限）分塊，取代原本假設「每筆最多 2 個 ref」的固定筆數分塊（`CHUNK_SIZE_ITEMS=200`）——消除「未來若某筆 ref 數超過 2，200 筆可能就超過 500 上限」的隱患；分塊判斷仍在「加入這一筆之前」進行，同一筆的 ref 保證不被切開
- **[輕5]** `executeSemesterArchiveDelete()` 在寫入 `archives/{semesterId}` 封存紀錄前，新增一次刪除後複查（重用 `fetchSemesterArchiveSnapshot()`）：`substituteRecords`/`pendingRequests` 筆數與 `hasSchedule` 三項皆須為「空」才寫紀錄；任一項有殘留則中止、不寫紀錄，並提示人工檢視——避免 `archives` 這份 create-only、永久不可改/刪的紀錄，在資料實際上還有殘留時就被誤寫成「已完整封存」
- **[輕6]** `switchToNewSemester()` 的「`config` 更新成功、`schedules/{toId}` 建立失敗」分支新增呼叫 `showSemesterChangedBanner(toId)`（既有機制，強制提示使用者重新整理）——避免 `semesterState` 已切換到新學期，但 bootstrap 建立的即時訂閱仍綁定舊學期查詢條件的半套狀態被使用者忽略

### 修復（第一輪 opus 驗收：2 阻斷、4 中、7 輕）
- **[阻斷1，fail-open]** `collectSemesterArchiveData()` 原本用 `getSchedule(semesterId).catch(() => null)` 與一般版 `getRecordDetailsBulk`/`getRequestDetailsBulk`（吞掉 permission-denied）讀取封存資料——對執行封存的 director 而言，讀自己學校的 private/detail 理論上不可能合法遇到 permission-denied，若真的發生代表異常，卻會被靜默當成「沒有」，讓殘缺的匯出通過雜湊驗證後被拿去執行刪除。改為：課表改用不含 legacy fallback、不吞任何錯誤的 `getScheduleForSemesterStrict()`；私有明細改用新增的「零容忍」版本 `getRecordDetailsBulkStrict()`/`getRequestDetailsBulkStrict()`（只有 `snap.exists()===false` 才代表「真的沒有」，其餘任何錯誤一律 rethrow）。一般版 `getRecordDetailsBulk`/`getRequestDetailsBulk`（給一般教師 UI 讀取「不屬於自己」的紀錄容錯用）維持原行為不變，只是內部改自行呼叫 `getDoc()` 並顯式判斷 `isBenignReadError()`（僅 `permission-denied`/`not-found`）
- **[阻斷2，recount 未真正 gate 刪除清單]** 原設計是「recount（只查筆數）→ 比對通過 → 另外再查一次完整文件當刪除清單」，兩次查詢之間存在時間窗，刪除清單其實是 requery 當下的新狀態，並未真的被核對過。改為新函式 `fetchSemesterArchiveSnapshot()`：一次查回完整文件陣列＋筆數，**刪除步驟直接重用同一次查詢的結果去執行刪除，不再另外 requery**；並新增 `idSetsEqual()` 比對 ID 集合是否完全相同（不只是筆數相同——同一時間窗內刪一筆、加一筆，筆數不變但集合已不同）
- **[中3，讀取量修正]** `fetchSemesterArchiveSnapshot()` 不含 operationLogs（理由：歷史學期的 operationLogs 在寫入規則下結構上不可能再變動，見該函式註解），配合阻斷2 消除重複 query，大校情境下單次完整流程讀取量從約 46,503 降到約 24,603（降幅約 47%，`docs/STAGE5-ARCHIVE.md`「何時該做一次封存」一節已補上實算表訂正原版粗估）
- **[中4]** 新增 `getScheduleForSemesterStrict(semesterId)`：不含 `getSchedule()` 的 legacy fallback（避免歷史學期誤讀到不屬於自己的舊版單一課表文件，污染封存內容與 `hasSchedule` 判斷）
- **[中5]** `pendingRequests/{reqId}/private/detail` 的 `create`/`update` 補歷史學期唯讀鎖（新增 `parentPendingRequestCurrentSemester`/`parentAllowsNewPendingRequestPrivateDetail`，比照 `substituteRecords` 側 Stage 2 已有的同款函式），原本完全沒有學期鎖，approver 理論上可對歷史學期的待審請求私有明細任意補建/竄改
- **[中6]** `writeArchiveRecord()` 文件訂正：Firestore 規則判斷 create/update 看「文件此刻是否已存在」而非呼叫端用 `setDoc` 還是 `updateDoc`，故重試（該學期已有封存紀錄時）會被 `allow update: if false` 直接擋下失敗，不是原文誤寫的「整份覆寫也沒問題」；配合輕7+8 從 UI 源頭盡量避免走到重試路徑
- **[輕7+8]** `v2ListSemesterOptions()` 併入 `dataSvc.listArchivedSemesterIds()`（新增），修復封存刪除後該學期從所有下拉選單消失的問題；`renderArchiveAdminTab()` 新增 `getArchiveRecord()` 檢查，已封存學期停用匯出/刪除鈕並顯示封存摘要
- **[輕9]** `batchDeleteRefs(fs, refs)` 改為 `batchDeleteRefGroups(fs, refGroups)`：以「筆」而非攤平陣列的固定數量分塊——原本「CHUNK_SIZE 為偶數即可保證母子同批」的技巧，前提是每筆恆貢獻 2 個 ref，輕10 引入「只有真的有 detail 才刪 detail ref」後這個前提不再成立，必須改用依筆分塊
- **[輕10]** 新增 `deleteSubstituteRecordsBatchKnownDetail`/`deletePendingRequestsBatchKnownDetail`：只對「匯出當下已知有 private/detail」的 id 送出 detail 刪除請求，避免對沒有 detail 的紀錄發送必然 no-op 的刪除
- **[輕11]** `archives/{semesterId}` 規則的 `note` 欄位加 `is string && size() < 500`；訂正規則註解中「封存紀錄是完整匯出並刪除的證明」這類誇大說法，改為如實描述「是什麼、不是什麼」
- **[輕12]** `executeSemesterArchiveDelete()` 刪除前確認「目前作用中學期」改用新增的 `getConfigFromServer()`（強制直讀伺服器、略過本機快取，`firebaseV2.js` 新增 `getDocFromServer` 匯出）
- **[輕13，Stage 2 遺留]** `switchToNewSemester()` 寫入順序對調：`upsertConfig({currentSemester: toId})` 改到 `saveSchedule(toId)` 之前——原順序在規則部署後，`schedules/{toId}` 的寫入會因為當下 `config.currentSemester` 還是 `fromId` 而必定被 `isCurrentSemester()` 拒絕。若 `saveSchedule(toId)` 之後仍失敗，`config.currentSemester` 已指向新學期（可接受狀態，課表可稍後補上傳），錯誤訊息已改為明確說明「已切換但課表建立失敗」

### 新增（規則，`firestore.rules` v2.4 → v2.5）
- `schedules/{semesterId}` 的 `write` 拆成 `create/update`（維持原「僅目前學期」鎖，行為不變）+ `delete`（新增：director 專用，且僅能刪「非目前學期」——供封存流程刪除歷史學期課表使用，目前學期課表不可被此規則刪除）
- 新增 `archives/{semesterId}`：`read` 限 approver；`create` 限 director + 欄位白名單/型別驗證（`semesterId`/`archivedAt`/`archivedBy`/`counts`/`jsonHash`/`note`，`note` 另加字數上限）；`update`/`delete` 恆 `false`，比照 `operationLogs` 的稽核軌跡不可改/刪設計
- `pendingRequests/{reqId}/private/detail` 的 `create`/`update` 補歷史學期唯讀鎖（見上方中5修復）
- `substituteRecords`/`pendingRequests` 既有 `delete` 規則（director-only／approver-or-initiator，皆無學期鎖）、`operationLogs` 的「不可改/刪」規則**皆未變動**，已核實對封存流程的刪除範圍放行

### 新增（`schoolDataService.js`）
- `deleteScheduleForSemester(semesterId)`：刪除 per-semester 課表文件
- `getScheduleForSemesterStrict(semesterId)`（中4新增）；`getConfigFromServer()`（輕12新增）
- `listSubstituteRecordsBySemesterForArchive`／`listPendingRequestsBySemesterForArchive`／`listLogsBySemesterForArchive`：封存專用的一次性查詢，刻意不帶 `orderBy`（只用單欄位 `where`，不需要額外複合索引，與既有「歷史學期檢視」用途的 `listSubstituteRecordsBySemester` 分開維護）
- `getRequestDetailsBulk`：`pendingRequests` 版本的批次讀取私有明細（比照既有 `getRecordDetailsBulk`）；`getRecordDetailsBulkStrict`/`getRequestDetailsBulkStrict`（阻斷1新增，零容忍版本，只給封存匯出鏈用）
- `listArchivedSemesterIds()`（輕7+8新增）
- `deleteSubstituteRecordsBatchKnownDetail`/`deletePendingRequestsBatchKnownDetail`（輕10新增）；`batchDeleteRefs`→`batchDeleteRefGroups`（輕9，改依筆分塊）
- `writeArchiveRecord`／`getArchiveRecord`：封存紀錄的寫入與讀取
- `SCHEMA_PATHS.archivesCol`／`archiveDoc`；`LOG_ACTIONS.SEMESTER_ARCHIVE`

### 新增（`v2-app.js`：`renderArchiveAdminTab()` 與封存流程狀態機）
- 三段狀態機 `null → 'exported' → 'verified'`：匯出（`runSemesterArchiveExport`，含進度顯示、`crypto.subtle` 計算 SHA-256、觸發下載）→ 驗證（`verifyArchiveExportFile`，比對雜湊 + 雲端當下筆數與 ID 集合，任一不符即中止且不解鎖刪除）→ 刪除（`executeSemesterArchiveDelete`，執行前重新讀 `config.currentSemester`（`getConfigFromServer`）確認非目前學期、重新核對筆數與 ID 集合抓漂移，任何一項失敗即 throw、不刪除）
- `fetchSemesterArchiveSnapshot`／`diffArchiveCounts`／`idSetsEqual`：驗證與刪除前的重新核對，刪除步驟直接重用查詢結果（阻斷2）
- 設定頁新卡片「資料封存」（`index.html` `#v2-archive-admin`，緊鄰 `#v2-semester-admin`）；已封存學期自動停用匯出/刪除鈕（輕7+8）；`resetV2ViewState()` 新增 `_archiveState` 清空與 `v2-archive-admin` 併入 `V2_IDENTITY_CONTENT_HOSTS`（身份切換不沿用前一位使用者的匯出狀態）
- 版本號 bump：`index.html` 的 `v2-app.js?v=0.1.8`

### 新增（離線腳本）
- `scripts/cleanup-operation-logs.js`：`--before=<YYYY-MM-DD> [--school=] [--yes] [--dry-run]`，比照 `firestore-backup.js`/`backfill-semester-id.js` 的 gcloud token + REST 慣例；永遠先匯出備份到 `backups/firestore/operationLogs-cleanup/`，`--yes` 才實際 DELETE；`timestamp` 缺席/格式異常的文件 fail-closed 略過不刪

### 新增（文件）
- `docs/STAGE5-ARCHIVE.md`：部署順序（規則先於前端）、3 年保留的封存 SOP（含 opus 驗收修正後的實算讀取量）、驗證清單（5a-5i）、已知限制（缺 `semesterId` 的舊日誌、director 信任邊界、雜湊驗證的侷限性、零容忍錯誤處理的適用範圍，皆誠實列出）

## [2026-07-31]（feature/permission-system）多租戶研究 Stage 2：學期欄位化（含 opus 驗收修復，未 commit）

依 `docs/RESEARCH-multitenancy-semester.md` §5/§6.1/§8 Stage 2。動機：課表原本是單一文件整份覆寫（換學期即蓋掉舊課表）、紀錄無學期標記、`config.currentSemester` 是 bootstrap 寫入但 src/ 零讀取的死欄位。本次把學期升級為一級概念：`currentSemester` 活化為全 app 的「目前作用中學期」；課表改 per-semester 文件；`substituteRecords`/`pendingRequests`/`operationLogs` 新寫入一律帶 `semesterId`；規則層加學期唯讀鎖（歷史學期不可再新增/編輯）；紀錄頁新增歷史學期一次性檢視；設定頁新增「學期管理」（director 專用，開新學期）。opus 驗收第一輪不通過（2 阻斷/5 中/5 輕），第二輪重驗兩個阻斷已通過、追加 R1（阻斷級資料遺失）+ R2-R4（輕）+ R5-R6（文件註記），本條目已含兩輪全部修復。**只寫程式碼，未寫 Firestore、未部署、未跑 v2-rules-matrix.mjs、未 commit。**

### 修復（第二輪 opus 重驗：R1 阻斷、R2-R4 輕、R5-R6 文件註記）
- **[R1，阻斷級資料遺失]** `switchToNewSemester()` 原本用 `listKnownSemesterIds().catch(() => [])` 判斷 `schedules/{fromId}` 是否已存在，讀取失敗時 catch 吞掉錯誤回傳空陣列，會讓判斷誤成立、把可能已有真實課表資料的 `schedules/{fromId}` 整份覆寫成空殼——覆寫後 `fromId` 不再是目前學期，寫入規則禁止回寫，資料永久遺失。改為：用 `getSchedule(fromId)` 直接確認內容（含 per-semester 文件與 legacy fallback）；讀取失敗直接 rethrow 中止整個切換（fail-closed，與中 4 同一原則）；只有確認回傳 `null`（真的沒有任何資料）才建立空殼
- **[R2，輕]** `substituteRecords/{id}/private/detail` 的 **create** 規則也補上歷史學期鎖（原本只鎖了 update），擋「approver 為已鎖定的歷史紀錄事後補建 leaveType，藉此影響結算」。新增 `parentAllowsNewPrivateDetail()`——與 update 版本的 `parentSubstituteRecordCurrentSemester()` 刻意採不同的「父文件不存在」處理方式：`create` 時父文件本來就還沒寫入（`schoolDataService`/`pendingRequestService` 皆先寫 private/detail 後寫父文件），須放行；`update` 時父文件不存在屬異常狀態，維持拒絕
- **[R3，輕]** `isDeclaredLegacyWrite()` 原本在 `isDirector()` 定義「之前」就呼叫它（全檔唯一一處前向參考），改為移到 `isDirector()` 定義之後，避免任何規則引擎/工具鏈版本對前向參考支援度落差帶來部署期意外
- **[R4，輕]** `CHANGELOG.md`／`docs/CHANGELOG.md` 的「新增」段落訂正：`isDeclaredLegacyWrite` 描述補上 `isDirector`/`migratedFrom`/字串型別三條件（原文只寫「豁免」，是修復前的舊描述）；`substituteRecords` update 補上「須仍是目前作用中學期」（原文只提不可變，遺漏阻斷 2 修復的另一半）；`pendingRequests (status, createdAt)` 索引訂正為「保留」（原文寫「移除」，若照做部署會刪掉降級路徑需要的索引）；測試筆數「28 條」訂正為「34 條」（輕 12 又新增 6 條後未同步）
- **[R5，文件註記]** `parentSubstituteRecordCurrentSemester()` 補一行註解：父文件不存在時 `get(...).data` 求值錯誤、規則引擎視為條件不成立（deny），這是刻意接受的 fail-closed 行為，不需要额外用 `exists()` 放寬（因為對 update 而言父文件不存在代表資料異常）
- **[R6，文件註記]** `firestore.rules` 檔頭與 `README.md` 明寫信任根設計的既有事實：學期唯讀鎖對 director 不構成實質約束——`isDeclaredLegacyWrite()` 只要求 `isDirector(schoolId)` 成立即可豁免學期鎖，`config.currentSemester` 本身也只有 director 能改（`config/{docId}` 的 write 規則），一個惡意或被入侵的 director 帳號理論上可以宣告任意寫入為 legacy、或直接把 `currentSemester` 改成任意值再寫入——這與系統既有的其他 director-only 破壞性操作（刪除任何紀錄、刪除教師、清除所有資料）同一信任層級，不是這次新增的破口，只是首次被明確寫下來

### 修復（第一輪 opus 驗收：阻斷）
- **[阻斷1] `isDeclaredLegacyWrite` 可被自我宣告繞過學期鎖**：原本只檢查請求自帶的 `isLegacy==true`，任何通過父層 create 條件的寫入者（approver 或 isSelfSwap 分支的一般教師）都能靠自我宣告偽造任意歷史學期的紀錄。收緊為 `isDirector(schoolId) && isLegacy==true && migratedFrom 存在 && semesterId is string`（`firestore.rules`）；已核實 `legacyMigrationService.js` 的遷移入口本來就是 `roleService.canManageRoster()`（＝`isDirector()`），且寫入的 payload 本來就帶 `migratedFrom` 與（經 `createSubstituteRecord` fallback 保證的）字串 `semesterId`，收緊不影響既有流程
- **[阻斷2] substituteRecords update 只鎖了 semesterId 欄位、沒鎖住歷史紀錄本身**：原規則只保證 `semesterId` 不可被改，但沒檢查「這筆紀錄現在所屬的學期是否仍是目前作用中學期」——歷史紀錄的日期/教師/節次等其他欄位在修復前仍可被 approver 任意編輯。補上 `isCurrentSemester(schoolId, resource.data.semesterId)` 條件（含回填前 `!('semesterId' in resource.data)` 相容豁免）；`substituteRecords/{id}/private/detail` 的 update 同步補鎖（新增 `parentSubstituteRecordCurrentSemester()` 讀父文件判斷，這條路徑新增的唯一一次額外 `get()`）。同步修正 `README.md`／`firestore.rules` 檔頭原本「宣稱有鎖」但實際只鎖半套的不實描述

### 修復（中，opus 驗收）
- **[中3] 學期切換未跨 client 傳播**：`switchToNewSemester()` 只更新自己這個分頁的狀態＋reload，其他仍開著頁面的使用者不會知道學期已切換。新增 `schoolDataService.subscribeConfig()` 訂閱 `config/main`（單文件成本可忽略），bootstrap 掛入既有訂閱管理；偵測到 `currentSemester` 變更時顯示不會自動消失的橫幅（`showSemesterChangedBanner()`），要求重新整理。`STAGE0-DEPLOY.md` 補公告要求
- **[中4] 在途申請黑洞**：學期切換若在有未結案 `pendingRequests`（待同意/待核准）時發生，這些申請的 `semesterId` 會停在舊學期，日後核准會因學期不一致被規則拒絕。切換前先呼叫 `listOpenPendingRequests()` 檢查，非 0 筆就擋下並提示「請先處理完 N 筆在途申請」
- **[中5] 歷史學期在 UI 不可達**：學期選擇器的資料來源是 `schedules/` 集合，若「即將變成歷史」的舊學期從未有人上傳過課表，就沒有對應文件、選單裡完全選不到。`switchToNewSemester()` 改為先確保 `schedules/{fromId}` 存在（缺就補空殼，且必須在改 `config.currentSemester` 之前做——寫入規則只放行目前學期那一份文件，過了這個窗口就再也補不了）。`STAGE0-DEPLOY.md` 補充正式庫 `schedules/` 目前為空的現況與建議動作
- **[中6] rules 對未定義欄位的隱含依賴**：`substituteRecords`/`pendingRequests` create 規則原本直接存取 `request.resource.data.semesterId`，新 rules＋舊 client 過渡窗口內舊 client 不帶這個欄位，屬存取未定義 map key。補上 `('semesterId' in request.resource.data) &&` 顯式檢查，讓拒絕行為明確可預期；`STAGE0-DEPLOY.md` 補這段窗口「全校無法新增紀錄/申請」的說明與部署順序要求
- **[中7] 多項一致性修復**：`firestore.indexes.json` 恢復保留 `pendingRequests (status, createdAt)` 舊索引（給客戶端版本不同步的降級路徑用，不再標記移除）；`getSchedule`/`saveSchedule`/`subscribeSchedule`/`createSubstituteRecord`/`createPendingRequest` 在 `semesterId` 缺席時改為擲出明確訊息的錯誤（`requireScheduleSemesterId()`），不再是含糊的 `缺少 semesterId`；訂正 bootstrap 內「semesterState 未初始化時全面優雅退化」的過度樂觀宣稱——如實區分「查詢類確實會優雅退化」與「課表／新增寫入類其實是硬失敗」

### 修復（輕，opus 驗收）
- **[輕8]** 「清除所有資料」confirm 文案改為如實描述：課表僅清「目前學期」、紀錄與待審請求清全部學期、舊版 `data/schedule` 不受影響
- **[輕9]** `STAGE0-DEPLOY.md` 索引部署段落「四條」訂正為「三條」（不再移除舊索引，淨變動是新增 3 條、既有 3 條全部保留）
- **[輕10]** `queryRecordsByDateRange` 註解原主張「週彙整查一週不可能跨學期邊界」是錯的（1/31→2/1 這種邊界，一週的滾動區間可能同時涵蓋兩個學期）；訂正理由為「日期範圍 range query 本身語意正確完整，疊加 `semesterId` 條件反而會把橫跨邊界那週的合法紀錄濾掉」，結論（不加條件）不變但理由改對
- **[輕11]** `semesterState.js` 補註：目前是單一模組層級變數，成立前提是「一個分頁只服務一所學校」，Stage 3 `SCHOOL_ID` 動態化後需改為以 schoolId 為 key 的 Map
- **[輕12]** `dateToSemesterId` 補日期往返驗證（`new Date(y,m-1,d)` 反查），修正 `'2026-02-31'` 這類正則能過但日期不存在的輸入原本會被誤判為合法；`backfill-semester-id.js` 內重複定義的同款函式同步修正；新增 6 條單元測試（含閏年 2/29 正反例）

### 新增（學期推導，`src/js/modules/v2/semesterUtils.js`＋`semesterState.js`）
- `dateToSemesterId(dateStr)`／`todaySemesterId()`／`parseSemesterId`／`isValidSemesterId`／`compareSemesterId`／`nextSemesterId`：純函式，`semesterId` 格式沿用 bootstrap 既有的 `'114-2'`（民國學年-學期）。台灣學年度切分：8 月～翌年 1 月＝第 1 學期，2～7 月＝第 2 學期
- `semesterState.js`：session 記憶體快取目前作用中學期，供寫入/查詢路徑取用，不必每個呼叫點各自重讀 `config`
- `test/test-semester-utils.mjs`：34 條單元測試（含驗收修復 輕12 新增的 6 條日期往返驗證），涵蓋台灣學年度四個邊界（8/1、1/31、2/1、7/31）、民國年換算（與 `settlementCalculator._resolveMonth` 反向交叉驗證）、格式容錯、日期往返驗證（`2026-02-31`／`2026-04-31`／閏年 2/29 正反例）、`parseSemesterId`/`compareSemesterId`/`nextSemesterId`；已加入 `npm test`

### 新增（課表 per-semester 化，`schoolDataService.js`）
- `SCHEMA_PATHS.scheduleDocForSemester(sid)`／`schedulesCol()` 取代 `data/schedule` 單一文件；`getSchedule(semesterId)`/`saveSchedule(semesterId, data)`/`subscribeSchedule(semesterId, cb, onError)` 全改吃 `semesterId`
- 相容遷移雙保險：`getSchedule`/`subscribeSchedule` 內建一次性讀取 fallback（per-semester 文件不存在時退回讀舊 `data/schedule`）＋獨立腳本 `scripts/migrate-schedule-to-semester.js`（`--dry-run` 預設）
- `listKnownSemesterIds()`：讀 `schedules/` 集合當作學期註冊表，供學期選擇器下拉選單使用

### 新增（`semesterId` 欄位化＋查詢下推，`schoolDataService.js`）
- `createSubstituteRecord`/`createPendingRequest`：`semesterId` 未帶時自動蓋「寫入當下的目前學期」（`semesterState` 快取）；`updateSubstituteRecord` 防禦性剝除 patch 內的 `semesterId`（不可變欄位）
- `subscribeSubstituteRecords`/`listSubstituteRecordsPage`/`subscribePendingRequests`/`listOpenPendingRequests` 加 `semesterId==目前學期` 條件；新增 `listSubstituteRecordsBySemester(semesterId)`（歷史學期一次性查詢）
- 刻意不加 `semesterId` 條件的查詢與理由（各自函式已加註解）：`queryRecordsByExactDate`/`queryPendingRequestsByExactDate`（單一日期天然對應唯一學期）、`queryRecordsByDateRange`（呼叫端的日期範圍天然落在單一學期內）、`listPendingRequestsByInitiator`（用途就是要看橫跨學期的個人歷史）
- `operationLogger.log()` 加 `semesterId`（供 Stage 5 封存分批用）；`legacyMigrationService.js` 改依 `legacy.date` 反推 `semesterId`（歷史正確），不沿用「目前學期」預設值

### 新增（UI，`v2-app.js`＋`index.html`）
- 紀錄頁新增「學期」選擇器：當前學期沿用 Stage 1 即時訂閱＋分頁；選歷史學期改一次性查詢＋記憶體快取（`v2GetRecordsBySemester`），停用起訖日期篩選並提示「唯讀」
- 設定頁新增「學期管理」卡片（`v2-director-only`，`renderSemesterAdminTab`）：顯示目前學期、「開新學期」輸入框＋confirm modal（說明後果：舊學期變唯讀、新學期需重新上傳課表）；確認後建立空殼 `schedules/{new}`、更新 `config.currentSemester`、寫入操作日誌（新增 `LOG_ACTIONS.SEMESTER_SWITCH`）、`reload()` 頁面重建所有訂閱（沿用既有「清除所有資料」的 reload 慣例，不另寫原地重新訂閱機制）
- bootstrap 新增「學期設定」步驟：讀 `config.currentSemester`，缺席時 fallback 為 `semesterUtils.todaySemesterId()`（依今天日期推算，報告未給明確 fallback 規則時的取捨，見程式內註解）

### 新增（規則，`firestore.rules` → v2.4，以下為含全部驗收修復後的最終形狀——見上方阻斷/中/輕各項的修復過程）
- `isCurrentSemester(schoolId, sid)`：讀 `config/main`（已在 `isApprover`/`isInitialDirector` 判斷鏈中讀過一次，計費成本 0，理由同 §3.6）
- `isDeclaredLegacyWrite(schoolId, data)`：豁免 `legacyMigrationService` 的歷史資料遷移，須同時滿足 `isDirector(schoolId)` + 請求自帶 `isLegacy==true` + `migratedFrom` 欄位存在 + `semesterId` 為字串（阻斷 1 修復後的最終條件；只看自身欄位與已在權限鏈讀過的 `isDirector`，零額外 `get()`）
- `parentSubstituteRecordCurrentSemester()`／`parentAllowsNewPrivateDetail()`：`substituteRecords/{id}/private/detail` 的 update／create 各自的歷史學期鎖判斷（阻斷 2、R2 修復；後者對「父文件尚不存在」的處理刻意與前者相反，見 `firestore.rules` 兩函式定義處的說明）
- 新增 `schedules/{semesterId}` match 區塊：讀取全體成員，寫入限 approver 且僅能寫「目前學期」那一份
- `substituteRecords` create：`(isDeclaredLegacyWrite 豁免 || ('semesterId' in request.resource.data && isCurrentSemester))`；update：`semesterId` 不可變 **且該紀錄現在所屬的學期須仍是目前作用中學期**（阻斷 2 修復，原版只鎖了前者），含 `'semesterId' in resource.data` 短路豁免（回填腳本執行前的舊文件仍可正常編輯）
- `substituteRecords/{id}/private/detail` create：加 `parentAllowsNewPrivateDetail()`（R2 修復，擋「approver 為已鎖定的歷史紀錄事後補建 leaveType 影響結算」）
- `pendingRequests` create：同樣加學期鎖（超出報告 §6.1 明文只提到 `substituteRecords` 的範圍，見下方取捨）
- `operationLogs` create 欄位白名單加入 `semesterId`

### 新增（索引與腳本）
- `firestore.indexes.json`：新增 `substituteRecords (semesterId ASC, createdAt DESC)`／`(semesterId ASC, date DESC)`／`pendingRequests (semesterId ASC, status ASC, createdAt DESC)`；**既有的 `pendingRequests (status ASC, createdAt DESC)` 索引保留不動**（中 7 修復訂正——原稿曾規劃移除，實際判斷為降級路徑的安全網而保留，`firestore.indexes.json` 目前內容以保留為準，部署時不要依照任何早於本條目的敘述去移除它）；`docs/STAGE0-DEPLOY.md` 補「附註：Stage 2」記錄部署順序（本次未部署）
- `scripts/backfill-semester-id.js`：回填 `substituteRecords`/`pendingRequests`（依 `date`）／`operationLogs`（依 `timestamp`）的 `semesterId`，`--dry-run` 預設
- `scripts/migrate-schedule-to-semester.js`：舊 `data/schedule` → `schedules/{semesterId}`，`--dry-run` 預設

### 取捨與報告規格出入
- **stats 彙總文件（§5.5/§8 Stage 2 列）未實作**：報告 §8 的 Stage 2 列有提到，但本次 prompt 給的明確 8 條範圍未列入；跨學期統計是獨立的原子 increment + 重算按鈕功能，改動面不小，判斷為超出本次範圍，留待 Stage 5 或另行排期
- **pendingRequests 的學期唯讀鎖**：報告 §6.1 條文只明講 `substituteRecords`，但本次 prompt 第 5 項明確要求兩個集合都要鎖；已依 prompt 加上（cost 仍為 0，理由與 `substituteRecords` 相同），未違背報告，只是報告文字沒寫到這麼細
- **`subscribeSubstituteRecords`/`subscribePendingRequests` 排序**：報告 §5.4 示意用 `orderBy('date')`，Stage 1 實際程式碼已用 `orderBy('createdAt')`；本次維持 `createdAt`（與 Stage 1 一致、改動面最小），只在新增的 `listSubstituteRecordsBySemester`（歷史學期瀏覽）改用 `orderBy('date')`——差異與理由見 `schoolDataService.js` 該函式註解
- **approveRequest 的 `semesterId` 歸屬**：核准把 pendingRequest 轉成 substituteRecord 時，改用「核准當下」而非「申請當下」的目前學期（避免申請在途期間跨學期切換時被學期鎖擋下）；已知限制：極少數「申請在途、期間切換學期」的紀錄會被記到核准當時的學期，而非申請當時
- **`clearAllSchoolData` 的課表清除範圍**：多學期化後只重置「目前學期」`schedules/{cur}`，不觸及歷史學期課表——沿用該函式原本「只有一份 schedule doc」的既有語意，不在未被要求的情況下擴大成「刪除全部歷史課表」

## [2026-07-31]（feature/permission-system）多租戶研究 Stage 1：讀取成本止血（含兩輪 opus 驗收修復）

依 `docs/RESEARCH-multitenancy-semester.md` §5.4/§5.6/§8 Stage 1。動機：§7.3 推算現行整集合訂閱模式下，`inhu` 單校已用掉 Spark 每日免費讀取額度約 78%，累積約 700 筆紀錄即撞頂——是現行系統的存續問題。核心改動：把「頁面載入」的讀取量從隨紀錄數線性成長改為有界。第一輪 opus 驗收不通過（3 阻斷/5 中/5 輕），修復後第二輪瀏覽器實測確認阻斷與多數項目已修好，另揪出 A-G 共 7 項（1 中偽陰性、1 中夾界方向錯、5 輕）。本條目已含兩輪全部修復。獨立驗證、尚未 commit。

### 新增（有界訂閱與分頁，`schoolDataService.js`）
- `subscribeSubstituteRecords` 加 `limit`（預設 50，callback 第二參數帶原生 `lastDoc` 供分頁 cursor 用）；`subscribePendingRequests` 改為只監聽「仍在途」狀態（`where status in [pending, pending_swap_consent, pending_approval]`），已核准／已拒絕的歷史不再即時監聽
- 新增 `listSubstituteRecordsPage()`（**原生 QueryDocumentSnapshot 游標**分頁，供紀錄頁「載入更多」）、`queryRecordsByDateRange()`（月結算／日期篩選按需查詢，**任一端缺席時以有給的一端往缺席方向推一年**（`resolveDateRangeBounds()`），起訖顛倒時短路並提示，不再退化成整表 scan，見下方 [中B]）、`listOpenPendingRequests()`、`listPendingRequestsByInitiator()`（單一教師的請求歷史，天然有界）
- 新增 `queryRecordsByExactDate(date)`／`queryPendingRequestsByExactDate(date)`：單欄位相等查詢（`date`），供衝堂檢查按日期一次性查詢用，不需複合索引
- `subscribeOperationLogs`／`listLogs` 預設筆數 200 → 50

### 修復（阻斷，opus 驗收）
- **[阻斷1] 衝堂檢查漏檢**：`v2CheckExistingRecord` 原本只看即時訂閱視窗（最近 50 筆 `createdAt`），提前 2 週以上建立的紀錄會漏檢，可能同節課重複建檔、月結算重複計費。改為 async，用 `queryRecordsByExactDate`/`queryPendingRequestsByExactDate` 按目標日期一次性查詢；`app.js` 三個呼叫點（`handleMultiCourseSelection`／`checkAndShowExistingRecordWarning`／`confirmSubstitute`）與 `dm.checkExistingRecord` patch 一併改 async
- **[阻斷2] 代課推薦資料來源有界截斷**：`showRecommendations` 改 `await getSubstituteRecordsAsync(date, date)` 單日按需查詢，不再用同步版讀即時訂閱視窗；函式改 async，加 `_recommendationsGen` 世代守門避免快速切課競態覆蓋
- **[阻斷3] 缺索引導致全站鎖死**：`renderPendingTab` 內 `listPendingRequestsByInitiator` 缺複合索引時會 `failed-precondition`，原本會冒泡到 bootstrap 外層致命 catch、`_v2GateError=true` 永久鎖死整個 app（驗收實測全站不可用）。修復：(a) 該查詢包區塊級 try/catch，失敗只讓「我的申請」顯示錯誤卡片＋重新整理鈕；(b) 新增 `safeBootstrapStep()`，bootstrap 內「身份解析成功之後」的所有渲染／訂閱／預讀步驟一律各自降級、不冒泡到外層致命 catch，只有 `resolveIdentity()` 本身失敗才維持鎖定；(c) `docs/STAGE0-DEPLOY.md` 改寫為「索引必須先於 client 上線」硬性順序，並補充 GitHub Pages push 即上線（無 CI 閘門）放大此風險的說明

### 修復（中，opus 驗收）
- **[中4] 日期範圍查詢快取無失效機制**：`_v2DateRangeQueryCache` 在 `subscribeSubstituteRecords` onSnapshot、`adminDeleteRecord`、`writeV2Record` 成功後皆 `clear()`，避免月結算／週彙整/篩選讀到過期快取
- **[中5] 單邊日期等於整表 scan**：`queryRecordsByDateRange` 任一端缺席時自動以「當前學年度起日」／「今天」夾住
- **[中6] 「載入更多」按鈕在總筆數為 50 倍數時永不消失**：改用 `_v2RecordsTabHasMore !== null` 判斷是否已真的查過一次，不再用 `_v2RecordsTabExtra.length > 0`（查回 0 筆新資料時該長度不變，會誤判成「還沒查過」而退回錯誤的樂觀猜測）
- **[中7] 合併顯示順序覆蓋新資料**：`[..._v2RecordsCache, ..._v2RecordsTabExtra]` 對調為 `[..._v2RecordsTabExtra, ..._v2RecordsCache]`，確保同一筆 recordId 同時存在時，即時視窗（較新）蓋掉載入更多當時的舊快照
- **[中8] 見上方阻斷3的 (c)**

### 修復（輕，opus 驗收）
- **[輕9]** 紀錄頁「無日期篩選＋查無紀錄＋非 approver」時顯示提示，說明可能是紀錄較舊、不在最近 50 筆全校視窗內，建議改用日期篩選；已知限制：尚未實作「一般教師預設查詢個人歷史」（`initiatedBy`/`affectedTeacherIds` 天然有界的替代查詢），評估後認為需要新複合索引＋新分頁邏輯，非小改動，暫列已知限制
- **[輕10]** `listSubstituteRecordsPage` 游標從值游標（`createdAt`）改為原生 `QueryDocumentSnapshot`，避免同毫秒建立的紀錄用值游標分頁時漏掉或重複跳過同值的一筆
- **[輕11]** `dm.getSubstituteRecordsAsync` 刪除死碼 `const norm`，補上「date 需為 YYYY-MM-DD、不做防禦性正規化」的註解
- **[輕12]** `updateWeeklySummaryPreview` async 化後加 `_weeklySummaryPreviewGen` 世代守門，避免快速切換週次時後發先至
- **[輕13]** `searchRecords`（V1 UI，`body.v2-active` 下 CSS 隱藏不可觸達）與 `dataManager.getMonthlyRecords`（全專案無呼叫端）維持同步視窗版，各加註警告說明限制與未來若要接上該怎麼改

### 修復（第二輪瀏覽器實測 A-G）
- **[中A] 待辦佇列假陰性**：`subscribePendingRequests` 與 bootstrap prefill（`listOpenPendingRequests`）兩個資料來源同時失敗時，`_v2PendingCache` 停在初始空陣列，「待我同意/待我審核」原本會誤顯示「目前沒有…」這種看似正常的空狀態文字（假陰性，比顯性錯誤更危險），且同步中斷徽章可能被其他訂閱（如課表）成功時洗成「已同步」。修復：新增 `_v2PendingSourceError` 旗標（訂閱 onError 與 prefill 失敗時設定，任一來源成功即清除），兩區塊改顯示錯誤卡片＋重試鈕（`retryPendingSource()`）；`uiFeedback.setSyncStatus(source, ok, reason)` 改為逐一記錄每條訂閱（`pending`/`records`/`schedule`）各自的健康狀態並新增 `resetSyncStatus()`，只要還有任一來源是壞的就不移除徽章；`updatePendingNavBadge` 支援 `count===null`（顯示「!」而非悄悄變 0）；訂正 `docs/STAGE0-DEPLOY.md` 原本「待我同意/待我審核正常」的描述——分開說明兩條複合索引各自缺席時的實際影響範圍
- **[中B] `queryRecordsByDateRange` 夾界方向錯**：原本「缺席端固定夾今天/當前學年度起日」的方向會產生兩種錯誤——只填起日時把缺席的迄日夾成「今天」，未來日期的紀錄（調代課本來就可能預先排定）查不到；只填迄日且該日期早於當前學年度起日時，會產生 `effectiveStart > effectiveEnd` 的恆 0 筆查詢且無任何提示。改為 `schoolDataService.js` 新增 `resolveDateRangeBounds()`：以使用者有給的那一端為基準往缺席方向推一年（缺迄日→起日+1年；缺起日→迄日−1年），並回傳 `valid`（`effectiveStart<=effectiveEnd`）；`queryRecordsByDateRange` 內部改用此函式、`valid===false` 時短路回傳空陣列不發查詢；`renderRecordsTab` 在兩個日期篩選欄位都有值但顛倒時，同步呼叫 `resolveDateRangeBounds` 提前判斷並顯示「起訖日期範圍無效」提示，不必先送一次注定 0 筆的查詢
- **[輕C]** `checkAndShowExistingRecordWarning`（單選模式）加 `this._courseSelectionGen` 世代守門，比照 `_recommendationsGen`；`handleMultiCourseSelection`（多選模式，允許同時多格在途、不適用單一世代計數器）改用 `this._inFlightMultiCourseKeys` Set，擋同一格課程在前一次 `await checkExistingRecord()` 還沒回來前被重複點擊而並行處理
- **[輕D]** 紀錄頁空狀態提示文字移除內部驗收編號「（輕 #9…見 CHANGELOG）」，只留對使用者有意義的說明
- **[輕E]** `uiFeedback.js` 的 `failed-precondition` 原本與 `unavailable` 共用「無法連線，恢復網路後會自動同步」——這句話對 `failed-precondition` 是誤導（本專案的實際觸發情境幾乎都是複合索引未建立，跟網路無關，恢復網路不會自動好）。改為獨立訊息：「查詢所需的資料庫索引尚未建立，請聯絡管理者」
- **[輕F]** bootstrap 的「紀錄清單預讀」（`listSubstituteRecordsPage`）回傳的 `nextCursor` 順手存進 `_v2RecordsLiveLastDoc`（`_v2RecordsLiveLastDoc` 為空時才寫入，訂閱首快照回來後會自然覆蓋成更新值）——原本只有 `subscribeSubstituteRecords` 的 `meta.lastDoc` 會寫入這個變數，若訂閱遲遲沒有首次快照或訂閱本身失敗，`_v2RecordsLiveLastDoc` 會一直是 `null`，使用者點「載入更多」時 cursor 退回 `null`，等於重查第一頁、把 prefill 剛載入的 50 筆整批重抓一次
- **[輕G]** 見下方「驗證」——CHANGELOG 先前的懸空引用（「見本次修復後的最終結果，下方『驗收回報』」，該段落實際不存在）改為兩輪修復後重新實測的實際數字

### 變更（`v2-app.js`）
- 全校紀錄頁籤（`renderRecordsTab`）不再每次重繪都整集合 `getDocs`：無日期篩選時讀即時訂閱視窗＋「載入更多」分頁；有日期篩選時改一次性下推查詢 Firestore（記憶體快取）
- 待辦頁籤（`renderPendingTab`）「待我同意／待我審核」改直接讀已有界的即時訂閱快取（零額外讀取）；「我的申請」（含歷史）改按發起人一次性查詢，不再整集合讀，且已包降級保護（見阻斷3）
- 操作日誌不再於 bootstrap 常駐 `onSnapshot`，且不再於「初次渲染」無條件預讀——改為真正進入日誌頁籤才讀（該頁籤本來就是一次性 `getDocs`）
- bootstrap 的「首次塞 cache」（onSnapshot 首快照前的暫時填充）改用有界查詢，並在填充完成後主動補一次 render，避免使用者看到空白列表閃爍；兩段 prefill 皆已包降級保護
- 新增 `dm.getSubstituteRecordsAsync()`（`dataManager.js` 定義預設、V2 模式覆寫）：有日期範圍時按需查 Firestore，不再假設「快取裡就是全部歷史」；`app.js` 的月結算（`generateSettlement`/`exportSettlementExcel`）與週彙整 PDF（`updateWeeklySummaryPreview`/`generateWeeklySummaryPDF`）改用此方法，避免查詢較舊月份/週次時因訂閱視窗有界而漏算金額

### 新增（`firestore.indexes.json`，未部署）
- `pendingRequests`：`(status ASC, createdAt DESC)`、`(initiatedBy ASC, createdAt DESC)` 兩條複合索引，供 `subscribePendingRequests`/`listOpenPendingRequests`/`listPendingRequestsByInitiator` 使用；**這是本輪唯一需要複合索引的查詢**——`substituteRecords` 的所有查詢（含衝堂檢查新增的 `queryRecordsByExactDate`）與 `queryPendingRequestsByExactDate` 皆為 range/where/orderBy 同欄位或單一相等條件，屬自動單欄位索引，不需額外部署
- `docs/STAGE0-DEPLOY.md` 改寫「Stage 1 索引部署」附註為硬性順序（索引部署＋Console 確認已啟用 → 才能 push client），並補充實測發現的「缺索引=全站鎖死」根因、修復後的降級行為、與 GitHub Pages 部署模型放大風險的說明

### 已知取捨
- 教師管理頁與紀錄頁的教師下拉選單，選項現在只反映「目前已載入範圍」內出現過的姓名，可能比改造前少（不另外呼叫 `listTeachers()` 換取下拉選單完整度）
- 一般教師的紀錄頁預設視圖（無日期篩選時）仍是「全校最近 50 筆中與自己相關的部分」，不是「自己的完整歷史」——見輕 #9
- 訂閱首快照與 bootstrap 「首次塞 cache」的重複讀取（同一批資料被讀兩次）為 Stage 1 之前既有的架構模式，本輪僅將其縮小到有界範圍（50 筆），未消除重複本身，列為已知殘留
- `legacyMigrationService.js`（一次性遷移）與 `scripts/firestore-backup.js`（離線備份）等低頻管理操作維持整集合讀取，不受本輪影響（合理，非頁面載入路徑）

### 驗證
- 兩輪修復後重新實測：`npm run check` 29/29 通過、`npm test` 65/65 通過（18+12+11+24）
- `index.html`：`src/js/app.js?v=1.13.5→1.13.6`、`src/js/v2-app.js?v=0.1.5→0.1.6`

## [2026-07-31]（feature/permission-system）多租戶研究 Stage 0：成員資格隔離規則（isMember）

依 `docs/RESEARCH-multitenancy-semester.md` §3.3/§3.4/§8 Stage 0（commit `2aa88a2`，補記 changelog）。動機：現行 `teachers`／課表／`substituteRecords`／`pendingRequests` 的讀取規則只驗 `isSignedIn()`，任何登入者知道別校 `schoolId` 即可直讀他校資料；開放註冊前必須先補上這個破口。

### 新增
- `firestore.rules`：R1–R7 讀取守門由裸 `isSignedIn()` 收緊為 `isMember(schoolId)`（`exists(userMappings/{uid})`）；新增 `emailIndex/{email}`（首登 email→teacherId 配對，只開放 `get` 自己一份，不開放 `list`）與 `joinAttempts/{uid}`（`login_denied` 改道，doc id 綁 uid 防灌爆）match block
- `authGuardV2.js`：首登流程改讀 `emailIndex` 配對（缺條目時以既有 `userMappings` 後備）
- `schoolDataService.js`：`teachers` 與 `emailIndex` 用 `writeBatch` 原子同步；新增 emailIndex／joinAttempts 的 CRUD
- 操作日誌頁新增「登入遭拒」區塊（僅 approver 可讀）
- `scripts/firestore-backfill-emailindex.js`（回填腳本）、`docs/STAGE0-DEPLOY.md`（部署 runbook：唯一可行順序「回填→部署規則→部署 client」、相容性矩陣、時間窗風險）

### 驗證
- 兩輪獨立驗收（含 17 項缺陷收斂）後定案；`--dry-run` 對正式庫唯讀實測（30 位教師、5 筆待建、0 衝突）
- 規則尚未部署，需依 `docs/STAGE0-DEPLOY.md` 順序執行（回填 → 部署 rules → 部署 client）

## [2026-07-30]（feature/permission-system）「清除所有資料」V2 重寫：根因修復＋兩輪驗收缺陷收斂

使用者回報「清除所有資料」清不乾淨。根因：舊版只清 2 個 localStorage key 就 reload，Firebase 登入 session 仍在，reload 後 `subscribeSchedule`／`subscribeSubstituteRecords`／`subscribePendingRequests` 等即時訂閱會立刻把全校 Firestore 資料整包灌回本機，等於沒清。本次改寫為 director 限定的全校雲端清除，並經兩輪獨立 agent 驗收，共修 10 項缺陷。獨立驗證、尚未 commit。

### 新增（改為全校雲端清除，`v2-app.js` `clearAllSchoolData()`／`patchClearLocalData()`）
- 課表 doc 歸零：`scheduleData`／`teachers`／`classes`／`subjectDomainMap` 清空，`schoolName` 沿用雲端現值（歸零不等於學校改名）
- 批次刪除 `substituteRecords`／`pendingRequests`（各自含 `private/detail` 子文件），改用 `schoolDataService.js` 新增的 `writeBatch` 分塊（≤400 筆/批）循序 `await`，取代原本無上限的 `Promise.all` 併發刪除
- 刪除自己（目前登入 uid）的 V1 個人雲端備份 `users/{uid}/data/substituteSystem`（`cloudSyncService.js` 新增 `deletePersonalCloudBackup()`）——這正是使用者原始抱怨「帳號內資料清不掉」的那份文件，V2 全校清除原本完全不觸碰它，換裝置/網址回舊版頁面會整包復活
- 刻意保留：`teachers/{id}` 帳號檔、`userMappings`、`config`、`operationLogs`（帳號與權限設定、稽核軌跡），成功後記一筆 `CLEAR_ALL_DATA` 稽核 log
- 僅 director 可執行（UI 隱藏 + 執行前重新檢查權限），兩層 `confirmDialog` 二次確認，文案註明「個人 V1 雲端備份也會一併刪除；其他使用者的個人備份不受影響」

### 修復（兩輪 opus 獨立驗收，共 10 項缺陷）
- **[高] 失敗後舊課表被靜默回灌雲端**：失敗路徑改為強制 `location.reload()`，讓本機透過即時訂閱與雲端當下實際狀態重新對齊，不再手動清 dataManager 欄位；原生 `alert()` 首版曾用於擋住畫面直到使用者看到錯誤內容，第二輪驗收指出全站已於 UI 重規劃 Stage 5 統一操作邏輯為 `confirmDialog`、不用原生對話框，已改回 `this.confirmDialog()`（`v2-app.js`）
- **[高] 稽核日誌寫入失敗誤報清除失敗**：`logger.log()` 移出 `try` 並加 `.catch(() => {})`，日誌失敗不影響清除結果判定
- **[中] `getSchedule()` 讀取失敗吞成 `null`，導致 `schoolName` 被空字串覆蓋**：改為讀取失敗直接中止（此時尚未寫入任何東西，安全）
- **[中] `orderBy('createdAt')` 排除缺該欄位的舊文件，清不乾淨**：`schoolDataService.js` 新增不帶 `orderBy` 的清除專用 `listAllSubstituteRecordsForClear()`／`listAllPendingRequestsForClear()`，既有列表函式不動
- **[中] V1 個人雲端備份未清**：見上方「新增」
- **[低] 「清除中」toast 疊在結果訊息上**：`app.js` `showToast()` 改為回傳 `dismiss` 函式，清除完成立即手動關閉；成功訊息延遲 800ms 才 `reload()`，讓使用者看得到
- **[低] 無重入保護／無批次上限**：新增模組級 `_v2ClearAllDataInFlight` 旗標；刪除改走 `writeBatch` 分塊（見上）。第二輪驗收另外指出成功路徑的 `finally` 會在 800ms 延遲 reload 前就解除旗標、留下可重入視窗，改為僅失敗路徑（`catch`）解除，成功路徑刻意不解除（反正即將整頁 reload，模組變數自然歸零）
- **[低] `schedule` doc 的 `meta` 形狀不一致**：`clearedBy*` vs `uploadedBy*` 互相覆寫，統一為 `{ lastAction: 'cleared'|'uploaded', byName, byTeacherId, at }`，`syncScheduleToV2()` 同步調整
- **[中] 快取版本號未 bump**：`index.html` `src/js/app.js?v=1.13.4→1.13.5`、`src/js/v2-app.js?v=0.1.4→0.1.5`（兩檔本次皆有改動，回訪使用者原本會載到舊 JS）

### 新增（`scripts/firestore-backup.js`）
- Firestore V2 完整備份／還原工具：`backup` 備份 `schools/{schoolId}` 底下課表、`substituteRecords`／`pendingRequests`（含 `private/detail`）與 `teachers`／`userMappings`／`config`／`operationLogs`；存 Firestore REST 的原始 `{name, fields, ...}` 格式（非 unwrap 後的人眼可讀格式），供 `restore` 原樣 `PATCH` 回去無損還原
- `restore` 預設只印還原計畫、不寫入，需帶 `--yes` 才真的執行；`--dry-run` 可強制只印計畫（測試用）

### 驗證
- `npm run check`（28/28）、`npm test`（65/65）全數通過
- 逐一核對「清除所有資料」所有 `return` 路徑的重入旗標狀態，確認未提前解除或漏解除（見上方低優先度缺陷說明）

### 已知取捨
- 驗證過程中執行 `test/v2-rules-matrix.mjs`（非 `npm test` 範圍）意外對正式 Firestore 寫入 16 筆 `zz_test_` 測試文件，詳見 `docs/ISSUES_LOG.md`
- 「無課表時不得新增教師」前置閘門已於 2026-07-30 以非破壞性方式實測通過；破壞性 E2E（實際清除全校資料）留待使用者親自執行

---

## [2026-07-30]（feature/permission-system）教師管理表合併、全欄位即時自動儲存與新增教師防重

教師管理頁原本並排兩張欄位重疊的表：V1 教師屬性表（姓名／領域／導師班級）與 V2 教師帳號管理表（姓名／Email／角色／領域），姓名與領域重複，且後者要按每列的「儲存」鈕才生效，兩張表的儲存語意不一致。本次併為單一表並統一為即時自動儲存。分兩個 commit：`d594973` 合併與即時儲存、`14108ad` 防重與刪除保護。

### 變更（合併與即時自動儲存，commit d594973）
- `index.html`：V1 教師屬性卡 `#teacher-editor-card` 加 `.v1-only`，V2 模式下隱藏（純 V1 單機模式行為不變）；V2 卡片權限由 `v2-director-only` 放寬為 `v2-approver-only`
- `base.css` + `v2-app.js injectV2Styles()`：新增 `body.v2-active .v1-only{display:none}`，比照 `.v2-only` 採「靜態 + 注入」雙份
- `v2-app.js renderTeachersAdminTab()` 改為 6 欄合併表：姓名／Email（登入帳號）／角色／任教領域／導師班級／操作，移除每列的「儲存」按鈕
- 新增 `bindAutoSaveField()`：change 即存，成功閃綠框 + ✓（1.4 秒後淡出）、失敗還原「上一次成功儲存的值」並提示。刻意不重繪整表——每格重繪會在連續編輯途中清掉焦點與捲動位置，改為局部更新角色標籤／待指派徽章／列醒目狀態
- 權限改為欄位級分層：領域／導師班級 approver 皆可編（`canEditSchedule`），Email／角色／新增／刪除／CSV 匯入限 director（`canManageRoster`）。組長看到的是 disabled 欄位且無操作欄
- 領域／導師班級的權威來源仍是 V1 dataManager（`recommendationEngine` 讀 `teacher.domains`／`teacher.homeroomClass` 做代課推薦），V2 集合同步寫一份副本；教師只在 V2 名單而未進課表時明確提示「設定要等課表匯入後才會套用到代課推薦」
- 姓名改為唯讀：V1 表原本可改名，但改名不會同步課表內的課程，會讓該教師的課全部變孤兒。更名請重新匯入課表（此為主動縮減的功能，已向使用者說明）
- 刪除改為完整刪除（帳號 + 教師屬性 + 其課表課程），修正 ISSUES_LOG 2026-07-29 記載的「兩個入口各刪一半、留下孤兒課程」功能退化
- 新增「只在課表中、尚未加入名單」的教師偵測提示，避免合併後靜默遺漏

### 修復（既有缺陷：教師屬性改動未回寫全校，commit d594973）
- `dataManager` 的 `updateTeacher`／`addTeacher`／`removeTeacher` 過去未被 `patchDataManager()` 包裝，approver 在教師屬性表改的領域只存在自己的 localStorage，全校教師拿到的 `teachers` 快照永遠是課表匯入當時的版本，代課推薦因此用錯領域。三者補上全校課表回寫，帶 `requireSchedule` 守門（避免空課表覆蓋全校）與新增的 `silent` 選項（逐格即時儲存不跳課表同步 toast，避免洗版）

### 修復（新增教師防重與同名帳號檔刪除保護，commit 14108ad）
- 根因：`authGuardV2.ensureDirectorTeacher()` 只依 email 查既有教師檔，而課表匯入產生的教師檔 email 是 `null`，初始主任首次登入時查不到自己那筆就另建一筆——這正對應 production「<主任姓名>」兩筆的 `authProvider` 一為 `google.com`（登入時建）、一為空（課表匯入）。改用姓名補綁 email 會被 `firestore.rules` 的 `isInitialDirector` 分支擋下（該分支要求 `resource.data.email == userEmail()`，目標那筆是 null），修它需動 rules 並重新部署，未在本次處理
- `teacherAccountManager.createTeacher()` 補防重：建立前檢查姓名與 email 是否已被佔用，重複直接拋錯不建立（過去是裸建立，同名連按兩次就多一筆）；錯誤訊息指出佔用者姓名
- 合併表新增教師改為「兩邊都成功才算成功」：前置要求已有課表（課表是教師名單與代課推薦的資料來源，缺課表硬建帳號檔會留下對不起來的半套資料，而那正是重複建檔的溫床）；課表已有同名者導向「從課表匯入教師」；失敗時對稱回滾 V2 帳號檔與 V1 教師屬性
- 刪除加同名保護：V2 集合尚有其他同名帳號檔時只刪這一筆、不動 V1。V1 側以姓名為鍵、分不出是哪一筆帳號，此時清 V1 會把仍在使用中那筆的課表課程一起刪掉（前一 commit 引入的缺陷，發現於 production 實地檢視）
- 合併表新增同名重複警示，列出重複姓名並指引保留有登入紀錄的那筆

### 測試
- 新增 `test/test-teacher-dedup.mjs`（24 項）：以 `__testHooks` 記憶體替身涵蓋防重與回滾路徑，不碰 production Firestore；已接進 `npm test`。`createTeacher`／`deleteTeacher` 改走 `__testHooks` 以便測試
- 新增 `test/ui-teachers-merge-check.mjs`（10 項）：Playwright 走訪 V1／V2 兩模式，驗重複已消除（`.v1-only` 隱藏、可見教師表 ≤ 1）、V1 即時儲存無回歸、patch 未破壞 `addTeacher`／`updateTeacher`／`removeTeacher` 寫值、375 寬度無橫向溢出、無 console 錯誤
- 合計 216 項自動化檢查全綠

### production 實地驗收（2026-07-30，preview 站 v0.1.4）
- 合併表渲染確認：6 欄齊備、31 列、`.v2-save-teacher` 剩 0 個、V1 卡 `display:none`
- 清理「<主任姓名>」重複帳號檔：刪除零引用孤兒 `tch_<id-B>`（`authProvider` 為空、從未被登入綁定），保留 `tch_<id-A>`（`authProvider=google.com`）。刪除後主任身份與該筆的領域資料完好，重複警示消失，完成 `V2_GO_LIVE.md` 上線前必做步驟 4
- 防重閘門實測：姓名已在課表 → 導向「從課表匯入教師」；V2 名單已有 → 「已存在於名單中」，兩者皆未新增任何列
- 即時儲存端到端持久化：改測試帳號領域欄 → 重新載入後值仍在（確認寫入 Firestore 而非 UI 假象）→ 已還原測試值

### 未處理（留待決策）
- `authGuardV2.ensureDirectorTeacher()` 的 bootstrap 重複建檔根因需改 `firestore.rules` 才能修，目前以 UI 警示讓重複無法被忽略
- 「無課表時不得新增教師」的前置閘門：2026-07-30 已以非破壞性方式實測通過（記憶體清空課表 → 點新增教師 → 閘門提示正確、未開啟新增流程），未觸發 `setScheduleData` 回寫全校課表 doc；破壞性 E2E（實際清除全校資料）由使用者親自執行

---

## [2026-07-30]（feature/permission-system）UI 重規劃 Stage 5：操作邏輯統一

依 `docs/PLAN.md` Stage 5，統一 5 種回饋機制（alert/confirm/prompt/toast/notify）並拆解批次送出鈕的雙重語意。獨立 commit、獨立驗證。

### 新增（A. 統一 confirm modal）
- `app.js` 新增 `confirmDialog({title, message, confirmText, cancelText, danger}) → Promise<boolean>`：單例（重複呼叫時前一個以 `resolve(false)` 關閉）、danger 時確認鈕掛 `.btn-danger` 否則 `.btn-primary`、點背景＝取消（跟 `course-edit-modal`／`record-detail-modal` 等既有 modal 一致；全站無 Esc 關閉慣例，故未新增 Esc 處理）
- `index.html` `#modal-root` 內新增靜態 `#confirm-modal`（`.modal>.modal-content>header/body/actions`，與現有 modal 結構一致）
- 取代 `app.js` 全部 11 處與 `v2-app.js` 全部 4 處原生 `confirm()`（含 `clearLocalData()` 兩層巢狀確認、`showMergeConfirmModal()` 的 `!modal` 防禦分支）。`alert()` 兩檔皆為 0 處（已無殘留）

### 新增（B. 殺 prompt()）
- `v2-app.js` 新增 `promptRejectReason()`（拒絕原因 textarea modal）與 `promptNewTeacherModal()`（新增教師姓名＋Email 雙欄位 modal），沿用檔內既有 `promptAdditionalConsentTeachers()`／`openAuthModal()` 的動態掛載 modal 慣例
- 拒絕原因刻意區分「取消」與「確定但留空」：取消／點背景 `resolve(null)` 中止拒絕動作；舊版 `prompt()` 不論取消或確定留空都會以空字串繼續執行拒絕，屬順手修正的行為收斂（非新增業務判斷）
- 取代 `v2-app.js` 全部 3 處原生 `prompt()`

### 新增（C. 移除假儲存鈕，F7）
- 移除 `#save-data-btn`（教師屬性表本就 change 即存，`saveDataManually()` 除呼叫 `saveDataToStorage()` 外只更新旁邊 `#save-status` 提示文字，無其他副作用），原位置改靜態文字「變更即時自動儲存」（沿用既有 `.hint` class，即任務所指「`.text-muted` 級樣式」在本專案的對應命名）
- `test/v2-approval-flows.mjs` 同步移除對已刪除按鈕的引用（原步驟 3c 會檢查其可見性並點擊驗證無生產環境寫入），避免既有 e2e 腳本因元素消失而卡死

### 新增（D. V2 紀錄頁補篩選＋週彙整入口，F1 方式）
- `v2-app.js` `renderRecordsTab()` 新增起訖日期＋教師 select 過濾（沿用 `.toolbar-row`/`.form-group-inline` 既有元件 class），過濾對象是函式內已經過權限過濾的 `visible` 集合，不觸碰 `dataSvc.listSubstituteRecords()` 資料層；教師選項取自 `visible` 內出現過的姓名，不另外呼叫 `listTeachers()`
- 新增「📄 列印本週彙整」鈕（`.v2-approver-only` 顯隱），呼叫既有 `window.app.openWeeklySummaryModal()`；確認 V2 下 `dataManager.getSubstituteRecords()` 已被 patch 為讀 `_v2RecordsCache`，PDF 彙整會拿到正確的即時同步資料

### 新增（E. 批次機制 UI 統一四動作，含 R2 安全關鍵）
- `index.html` `#confirm-substitute-btn` 旁新增 `#add-to-batch-btn`（初始 `.hidden` class，非原計畫草案的原生 `hidden` 屬性——`.btn{display:inline-flex}` 是一般優先度的作者樣式，會贏過瀏覽器對 `[hidden]` 的預設值，若照草案字面實作按鈕不會真的被隱藏；沿用全站既有 `.hidden{display:none!important}` 慣例才是有效寫法）
- `app.js` 新增 `setSubmitButtonMode(isBatch)` 統一 toggle 兩顆鈕的 `.hidden`，取代原本 4 處（非 3 處——多一處在 `resetSubstituteFlow()`）改寫 `#confirm-substitute-btn.textContent` 的寫法
- **[R2 致命·安全]** `v2-app.js` `interceptSubmitButton()` 改為對 `['confirm-substitute-btn', 'add-to-batch-btn']` 兩個 id 迴圈攔截，與新增按鈕同一 commit
- **[F4]** `onChangeTypeSelected(type)`：非代課（調課/多重調課皆走 `type==='swap'`）時隱藏 `.multi-course-toggle` 整個容器；若切換當下 `isMultiCourseMode` 仍為真，連帶 `checked=false` 並呼叫既有 `onMultiCourseModeToggle(false)` 清理路徑（不改 `confirmMultiCourseSubstitute()` 本身的 guard）
- 文案：「多節課模式」→「一次選多節（同一天）」（含 toggle 標籤與旁邊 hint 說明文字、`onMultiCourseModeToggle()` 內停用調課選項時的 tooltip）；`#multi-swap-batch-panel` 標題「多重調課批次」→「待送出的調課組合」
- `test/v2-approval-flows.mjs` 新增步驟 3d：教師甲把「原任課教師」選為教師乙（非本人）、切多重調課後點 `#add-to-batch-btn`，斷言 toast 出現攔截訊息且 `pendingRequests` 筆數未增加

### 新增（F. 手機 toast 遮 modal 關閉鈕）
- `index.html` `#course-edit-modal` 新增 `#course-modal-msg`（沿用既有 `.form-msg`/`.form-msg.error` class，非新命名）；`editorSaveCourse()` 兩處班級/科目驗證改寫入此元素而非 `showToast()`
- 訊息 3 秒自動清除、任一欄位下次輸入時清除、modal 開啟/關閉時清除（`openCourseEditModal()`/`closeCourseEditModal()`）

### 變更
- CSS 版本號 `?v=2.4.1` → `?v=2.5.0`

### 驗證
- `npm run check`（27/27）、`node test/v2-smoke-test.js`、`node test/ui-rwd-check.mjs`（7/7 無橫向溢出）、`npm test`（41/41）全數通過
- `grep -n "\balert(\|\bconfirm(\|\bprompt(" src/js/app.js src/js/v2-app.js` 只剩 3 處文件註解（描述被取代的舊機制），無任何實際呼叫殘留
- 另寫一次性 Playwright 腳本（未進 repo，跑完即刪）驗證 21 項斷言全數通過：教師表 change 即存且重整後保留、無 `#save-data-btn`；多重調課模式下加入批次鈕獨立可見/主送出鈕隱藏，切回代課後反轉且 `.multi-course-toggle` 恢復可見，調課模式下 toggle 確認消失；刪除紀錄跳出 `#confirm-modal`（非原生 dialog）、取消不刪、確認才刪；`editorSaveCourse()` 空班級時 `#course-modal-msg` 顯示紅字、無全域 toast 產生、modal 不被誤關閉
- 額外以 Playwright 檢查 `?v2=1` 下 `#add-to-batch-btn`／`#confirm-substitute-btn` 皆存在於 DOM 且無 console 錯誤（靜態驗證 `interceptSubmitButton()` 攔截清單可正確找到兩顆按鈕；R2 情境的完整權限攔截需要真實 Firebase 測試帳號，另補於 `test/v2-approval-flows.mjs` 步驟 3d，未實跑）

### 已知取捨
- R11 豁免清單：無。app.js 11 處＋v2-app.js 4 處 confirm()，逐處檢查呼叫端後全數確認可安全 async 化——要嘛呼叫端本身已在 async context 內（如 `confirmSubstitute()`、v2 各按鈕的 `async () => {}` click listener），要嘛是單純 fire-and-forget 的 click 綁定、沒有任何呼叫端依賴同步回傳值（`showMergeConfirmModal()` 的呼叫點在呼叫後立即 `return`，改 async 不影響時序）
- `saveDataManually()`（`app.js`）與 `#save-status`（`index.html`）移除按鈕後成為無呼叫點的死碼，比照 Stage 4 對 `onTeacherSelected()` 的處理方式，留待 Stage 6 死碼清理一併處理，不在本輪個別刪除
- `#change-type` 隱藏 select 未動（計畫列為 Stage 6 選配項目）

## [2026-07-29]（feature/permission-system）UI 重規劃 Stage 4 驗收缺陷修正

派獨立 agent 驗收 Stage 4（commit `8d0acb8`，手機專屬模式）後回報的 5 項缺陷，全數修復，獨立 commit、獨立驗證（含 playwright 量測，前後對照見下方驗證段落）。

### 修復（中）
- **桌機表格操作欄 padding 退化**：`components.css` 640+ 層 `.data-table-cards td.cell-actions{padding-top:var(--sp-3)}` 與 `.data-table-compact.data-table-cards td{padding:.35rem var(--sp-2)}` 特異度同為 (0,2,1)，因載入順序在後蓋掉緊湊版的 0.35rem，5 張卡片化表格在桌機每列高度多出來、操作欄按鈕比同列 input 低。補一條 3-class 選擇器 `.data-table-compact.data-table-cards td.cell-actions{padding-top:.35rem}` 還原，特異度較高不受載入順序影響
- **手機 toast 蓋住 sticky action bar 送出鈕**：`#toast-container` 手機層改由 `top` 定位（`calc(var(--sp-4) + env(safe-area-inset-top))`），不再 `bottom` 釘底，避開申請頁步驟四 sticky action bar；640+ 桌機層明確補 `top:auto` 並保留原本右下角定位（避免同時吃到手機層 `top` 與桌機 `bottom` 兩個值，把 `position:fixed` 容器撐開拉伸）

### 修復（中低）
- **九年級開關路徑弄掉單日檢視**：`refreshGrade9DependentUI()` 原呼叫 `renderTeacherSchedule()`（`highlightWeekday=null`），會把申請頁課表的 `.schedule-grid-single` toggle 掉、當日高亮全失（手機下可見格數 16→48）。改呼叫 `showScheduleForDate(teacherName, subDate)` 保留 highlight 上下文；`sub-date` 尚未填寫時維持原本呼叫（`showScheduleForDate()` 對空日期不會拋錯，但會清空 `#selected-weekday` 且無條件顯示步驟三，等於在背景同步事件裡強行推進使用者流程，故加 guard 避免）

### 修復（低）
- **月結算表 sticky 首欄無效**：`.data-table{width:100%}` 讓表格壓到跟 `.table-wrap` 一樣窄（手機下永遠不會超出容器、表頭文字被迫斷成三行），sticky 首欄沒有橫捲可倚靠、視覺上完全無效。`features.css` 手機層補 `#settlement-table{min-width:640px}` 強制撐開表格，640+ 桌機寬度本來就超過 640px 不需另外還原
- **selection-tray 巢狀層級不一致**：批次調課清單的 `.selection-tray-header` 原本是 `#batch-swap-list` 的兄弟節點（浮在容器外，父層只是普通 `.card`），與「已選課程」tray（header 在 `.selection-tray` 容器內）不一致。`index.html` 新增外層 `.batch-swap-container.selection-tray` 包住標題列與 `#batch-swap-list`，巢狀層級與「已選課程」（`#selected-courses-list` 包住 header 與 `#selected-courses-chips`）一致；`#batch-swap-list` id、內部結構（`renderSwapBatch()` 的 innerHTML 綁定與內容）完全不動，原本掛在它身上的 `.selection-tray` 樣式與 `margin` 改由新外層 `.batch-swap-container` 承接（避免 `#batch-swap-list` 同時吃外層 padding 與自己的 margin，造成雙倍留白）

### 變更
- CSS 版本號 `?v=2.4.0` → `?v=2.4.1`

### 驗證
- `npm run check`（27/27）、`node test/v2-smoke-test.js`、`node test/ui-rwd-check.mjs`（7/7 無橫向溢出）、`npm test`（41/41）全數通過
- 另寫一次性 Playwright 腳本（未進 repo，跑完即刪）逐項量測 11 個斷言，並用 `git stash` 對照修復前（Stage 4 原始 commit）跑同一批量測，前後數字對照：
  - 桌機 1440：教師表列高 43.2px（緊湊水準）；刪除鈕與同列 input 垂直置中差 **0.00px**（修復前 3.20px）
  - 手機 375：toast 改置頂後 `top:16~bottom:132`，與 sticky action bar（`top:464~bottom:533`）明確不相交；修復前兩者僅相距 ~2px（`535` vs `533`），屬脆弱的擦邊不重疊，非穩固修復
  - 手機 375：呼叫 `window.app.refreshGrade9DependentUI()` 後 `.schedule-grid-single` 維持 `true`、可見格數維持 16/48 不變（修復前會變成 `false` 與 48/48，即單日檢視整個回退成整週）
  - 手機 375：`#settlement-table` 的 `.table-wrap` 橫向捲動 `scrollWidth 640 > clientWidth 303`、橫捲到底後首欄仍貼左（sticky 生效）、表頭列高回到 32.5px（修復前 `scrollWidth===clientWidth===303` 完全無法橫捲、表頭列高 74.1px 即「一字斷三行」）
  - selection-tray 結構比對＋截圖：批次調課 tray 的 `#batch-swap-list` 父層 class 修復前為 `"card"`（`batchParentHasTray:false`），修復後為 `"batch-swap-container selection-tray"`（`batchParentHasTray:true`），與「已選課程」tray 巢狀層級一致；`#batch-swap-list` 的 id 與 `renderSwapBatch()` 綁定目標全程不變

### 已知取捨
- `onTeacherSelected()`（`app.js:1724`）確認為死碼（全域無呼叫點），本次未刪，記入 `docs/ISSUES_LOG.md` 的「Stage 6 死碼待刪清單」，留待 Stage 6 統一處理

## [2026-07-29]（feature/permission-system）UI 重規劃 Stage 4：手機專屬模式

依 `docs/PLAN.md` Stage 4，補齊手機場景的三個重點：表格卡片化、課表單日檢視、modal 全螢幕；並順手修掉上輪驗收遺留的 2 個小缺陷。獨立 commit、獨立驗證。

### 前置小修（上輪複驗遺留）
- **`#google-signin-btn` 缺 `.btn` 基底**：Stage 3 收斂後這顆按鈕只掛 `.btn-google-signin`，沒有 `.btn`，桌機下沒有 `border-radius`（`.btn-google-signin` 自己從未定義圓角，圓角只在 `.btn`）。`index.html` 補回 `class="btn btn-google-signin"`
- **3 處 `display:revert`／`padding:revert` 換明確值**：`revert` 會整個跳過所有 author 層規則直接退回瀏覽器原生樣式，不是退回「下一條較低優先度的 author 規則」——`.btn-google-signin{padding:revert}` 若疊在新補上的 `.btn` 之上，會跳過 `.btn` 的 `padding` 直接吃瀏覽器原生 button padding，而非期待中的 `.btn` padding。`components.css`（`.btn-google-signin span`／`.btn-google-signin` padding）與 `base.css`（`.user-name`）三處改為明確值（`display:inline`／`padding:var(--sp-2) var(--sp-4)`）。v2-app.js `injectV2Styles()` 內角色顯隱用的 `display:revert`（3 處）維持不動——那是刻意設計，不在此列

### 新增（A. 表格手機卡片化）
- `components.css` 新增 `.data-table-cards`：手機（<640）td 轉 `display:flex` 卡片列，`::before` 顯示 `data-label` 中文欄名；640+ 還原 `display:table`/`table-row-group`/`table-row`/`table-cell`（**未採用原草案的 `revert`**——同樣的 revert 陷阱，且草案的還原值本身也沒考慮到 5 張目標表格都同時掛 `.data-table-compact`，若直接還原成 `.data-table td` 的 `--sp-3` 會讓緊湊表格意外變寬鬆，另補 `.data-table-compact.data-table-cards td` 更高特異度規則還原緊湊 padding）
- 5 支 render 函式共 31 個 `<td>` 補 `data-label`／`cell-primary`／`cell-actions`（只加屬性，不動 `.map()` 結構與綁定區塊）：`app.js` `renderRecordsTable`（8td）、`updateTeacherTable`（4td）；`v2-app.js` `renderTeachersAdminTab`（5td）、`renderLogsTab`（6td）、`renderRecordsTab`（8td）。對應 `<table>` 加 `data-table-cards`
- `renderLogsTab` 的 JSON `<code>` 欄補 line-clamp（3 行截斷＋`overflow-wrap:anywhere`）
- `#settlement-table`（不轉卡片，維持橫捲）補手機層首欄 sticky；一併補「有變動」列高亮色蓋到 sticky 欄的修正

### 新增（B. 課表手機單日檢視）
- `renderTeacherScheduleWithHighlight`（申請頁）／`renderEditableScheduleGrid`（課表編輯器）樣板補 `is-day-active` class（標題列/課程格/空堂格）、容器 toggle／恆掛 `.schedule-grid-single`；`features.css` 新增對應規則：手機僅顯示節次欄＋當日欄，640+ 還原 5 欄週檢視
- 修一個實作中發現的隱藏漏洞：課表左上角「節次」標籤格只有 `.schedule-header` class（不是 `.schedule-period`），會被單日檢視的隱藏規則誤蓋掉；補 `.schedule-corner` class 並列入豁免清單
- 課表編輯器新增手機日切換器（`#editor-day-switcher`，5 顆按鈕），綁定寫在 `renderEditableScheduleGrid()` 內（每次 render 重建，不累積 listener）；新增 `this.editorActiveDay` 欄位（初始為今日星期，週末 fallback 週一）
- 新增 `.hidden-desktop` 通用工具 class（640+ 隱藏）；**用 `!important`**——`base.css` 載入順序在 `features.css` 之前，若無 `!important`，同特異度時後載入的 `.day-switcher{display:flex}` 會贏過先載入的隱藏規則（與現有 `.hidden` 用 `!important` 同一個理由，非新發明）
- 裸 `.schedule-grid`（無 highlight 情境，目前程式碼路徑理論上不會觸發）補 `overflow-x:auto` 防禦，640+ 還原 `hidden`

### 新增（C. Modal 手機全螢幕）
- `components.css` modal 段落改寫為 mobile-first：<640 佔滿視口（`100dvh`）、`.modal-actions` sticky bottom；640+ 還原為現行桌機值（500px/90%/80vh/`--r-md`，零視覺變動，未採用草案中不同的 340/520/85vh/`--r-lg`）。`#course-edit-modal` 桌機 420px 特例保留

### 新增（D. 申請頁 sticky action bar + selection-tray）
- 步驟四按鈕列（`#selected-course-info .action-buttons`，描述性選擇器避免誤中批次面板同名 class）手機 sticky bottom，640+ 還原 static
- 新增 `.selection-tray`／`.selection-tray-header` 共用視覺（surface/border/radius/標題列 flex），套用於「已選課程」與「多重調課批次清單」；批次清單新增標題列（含即時筆數 `#batch-swap-count`），「清除全部」鈕（`#batch-clear-btn`，id 不變）從底部移到標題列右上，與「已選課程」tray 對齊

### 變更
- CSS 版本號 `?v=2.3.1` → `?v=2.4.0`

### 驗證
- `npm run check`（27/27）、`node test/v2-smoke-test.js`、`node test/ui-rwd-check.mjs`（7/7 無橫向溢出）、`npm test`（41/41）全數通過
- 另寫一次性 Playwright 腳本（未進 repo）涵蓋驗收清單 2(a-f)/3(a-e)/4 共 33 項斷言，全數通過，含最易斷處「編輯器切換日後點格仍能開 `#course-edit-modal`」與「桌機下 5 張表回 `display:table`／課表回 6 欄且全部可見／modal 回置中卡片」
- V2 動態表（`?v2=1` 不登入看不到）以 fetch 原始碼靜態檢查 3 支 render 函式樣板字串皆含 `data-label` 與 `data-table-cards`

### 已知取捨
- `.v2-teacher-row input[type="email"]{max-width:220px}` 未移除：這是總計畫（`docs/PLAN.md` §4）列的項目，但本輪 Stage 4 任務說明只要求該表「姓名 cell-primary、操作 cell-actions」，且此上限不會造成手機溢出（純粹讓輸入框變窄），故留待之後視需要再處理
- selection-tray 的「清除鈕位置文案對齊」以移動既有 `#batch-clear-btn` 到新標題列實作（id 不變，無需改綁定），而非新增重複按鈕；批次清單與已選課程 tray 的底色未強制統一（各自既有底色因載入順序仍會覆蓋 `.selection-tray` 的預設 surface 底，避免抹掉既有重點色）

## [2026-07-29]（feature/permission-system）UI 重規劃 Stage 3 驗收缺陷修正

派獨立 agent 驗收 Stage 3（CSS 全面重寫＋元件收斂）後回報的 8 項缺陷，全數修復，獨立 commit。

### 修復（阻斷）
- **V2 Email 登入 modal 被登入遮罩蓋住**：`openAuthModal()` 的 `#v2-auth-modal-backdrop` 換 `.modal` class 後只吃到 `components.css` 的 `--z-modal`(1000)，被 `#v2-auth-gate` 的 `--z-authgate`(1100) 蓋住，Email 登入輸入框完全無法點擊。`features.css` 補 `#v2-auth-modal-backdrop{z-index:var(--z-authmodal)}`（id selector specificity 已高於 `.modal`，免 `!important`）

### 修復（中）
- **斷點紀律違規 5 條**：`base.css`（`.user-name`）、`components.css`（`.btn`／`.btn-google-signin`）、`features.css`（`.batch-swap-number`／`.conflict-options`／`.conflict-option`）的 `@media (max-width:639px)` 全數翻轉為 mobile-first（預設為手機值，`@media (min-width:640px)` 覆寫回桌機值）；`.user-name`／`.btn-google-signin span`／`.btn-google-signin` padding 三處改用 `display:revert`／`padding:revert` 精確還原「未寫任何規則」時的桌機原貌（經 638px/642px 雙寬度 computed style 比對，兩側視覺與翻轉前一致）
- **`.btn-sm` 手機觸控高度被蓋掉**：`.btn-sm{min-height:30px}` 蓋掉手機 44px 觸控規則（375 實測曾為 30px）。隨斷點翻轉一併修：手機層 `.btn`／`.btn-sm` 皆 `min-height:var(--ctl-h-touch)`（44px），`@media (min-width:640px)` 才各自降回 `--ctl-h`(36px)／`--ctl-h-sm`(30px)
- **行內連結變方塊鈕**：`index.html` 兩處句中操作入口（課表管理「備份與還原請至設定」、同步衝突「建議先匯出備份」）Stage 3 誤併入 `.btn.btn-ghost`，變成 64×37 方塊撐高段落。新增 `.btn-inline`（`display:inline`、無 padding/min-height、底線文字）取代，兩處 class 改用單一 `.btn-inline`（不再掛 `.btn`）

### 修復（低）
- **第三套 toast 收斂**：`v2-app.js` `showGoToTeacherAdminToast()` 自建 fixed toast（硬編 `#fffbeb`/`#d97706`/`#92400e`/`#78350f` + inline `position:fixed`/`z-index`）改掛進共用 `#toast-container`，套 `.toast.toast-warning` 結構 class 與淡入/淡出動畫，僅保留其特有的「前往教師管理」動作鈕（`showToast()`/`notify()` 現有簽章皆不支援附加動作鈕，故仍走自建 DOM，但視覺與生命週期完全併入共用 toast 系統）
- **測試斷言指認性**：`promptAdditionalConsentTeachers()` 的多重調課同意 modal 補專屬 id `#v2-extra-consent-modal`；`test/v2-approval-flows.mjs`／`test/v2-verify-fixes.mjs` 對應的 `.modal` 斷言（會誤中 `#modal-root` 內 5 個常駐但預設 hidden 的靜態 modal）改指向此 id
- **註解過時**：`tokens.css` 與 `test/v2-approval-flows.mjs`（3 處）仍提已刪除的 `style.css`，改為四檔（tokens/base/components/features）載入順序的描述
- **殘留色**：`features.css` `.schedule-course.multi-selected` 的 `box-shadow:0 0 0 2px rgba(14,165,233,.3)` 改 `var(--sh-focus)`

### 變更
- CSS 版本號 `?v=2.3.0` → `?v=2.3.1`（F9：防 GitHub Pages 快取舊 CSS 配新 HTML）

### 驗證
- `npm run check`（27/27）、`node test/v2-smoke-test.js`、`node test/ui-rwd-check.mjs`（7/7 無橫向溢出）、`npm test`（41/41）全數通過；`node --check` 過 `test/v2-approval-flows.mjs`／`test/v2-verify-fixes.mjs`
- Playwright 實測：`?v2=1` 點「使用 Email 登入」後 `#v2-modal-email` 可聚焦、`elementFromPoint` 命中輸入框本身、`type()` 成功寫入文字（z-index 實測 gate=1100 < modal=1200）；375px 下 `#search-records-btn`（`.btn.btn-primary.btn-sm`）`boundingClientRect.height`＝44；`#schedule-goto-settings-btn`／`#export-before-sync-btn` 兩處行內連結高度分別為 17px／21px
- `grep -nE '@media' src/css/*.css`：全部 23 條僅 `min-width:640px`／`min-width:1024px` 兩種，無 `max-width` 殘留

### 已知取捨
- `showGoToTeacherAdminToast()` 未採 (a) 方案（改走 `window.app.showToast`/`notify` 傳入自訂內容節點），因兩者現有簽章都只接受純文字訊息，硬加動作鈕支援會擴大 `app.js showToast()` 的改動面；改採 (b) 方案（保留自建 DOM，但完全併入共用容器/class/動畫）

## [2026-07-29]（feature/permission-system）UI 重規劃 Stage 3：CSS 全面重寫 + 元件收斂 + V2 樣式併入

依 `docs/PLAN.md` Stage 3，將 2891 行 `style.css` 拆分為 tokens/base/components/features 四檔並全面 token 化，收斂按鈕/卡片/Modal/表格/Toast 五套重複系統為單一實作，斷點統一為 mobile-first 640/1024。獨立 commit、獨立驗證。

### 變更（檔案拆分）
- `style.css` 刪除（`git rm`），改為 `tokens.css`（73 行）/`base.css`（330 行）/`components.css`（507 行）/`features.css`（686 行）四檔，`index.html` 依序載入，全部 `?v=2.3.0`
- `v2-app.js` `injectV2Styles()` 內容由約 176 行縮減為約 20 行，只留角色顯隱規則與 R1 隱私邊界規則（保留 `#v2-styles` 元素，F5 斷言不受影響）；其餘視覺規則搬進 `components.css`/`features.css` 並 token 化
- `uiFeedback.js` 移除自建 CSS 注入（`injectStyles`/`stylesInjected`），fallback toast 改用共用 `#toast-container` 與 `.toast`/`.toast-{type}` class；同步中斷徽章樣式移入 `features.css` 靜態規則

### 變更（元件收斂，Tier B 改名，grep 全 repo 逐處同步）
- 按鈕：`.btn-more`→`btn-secondary`、`.btn-xs`→`btn-sm`、`.btn-default`→`btn-secondary`、`.btn-link`→`btn btn-ghost`、`.btn-signout`→`btn btn-ghost btn-sm`、`.v2-email-login-trigger`→`btn btn-ghost btn-sm`、v2 登入遮罩兩顆按鈕新增 `btn btn-google`／`btn btn-ghost btn-sm`；`.btn-success`（確認 0 引用）直接刪除
- 卡片：`.compact-card` 刪除定義並從 HTML/JS 移除 class 字串，併入 `.card` 統一緊湊 padding（新 token `--pad-card`）；`.notice-card` 留 alias 對應新 `.card-notice`（Stage 6 才刪別名）；`.v2-legacy-card` 直接改名 `.card-warning`；`.v2-pending-item`→`.list-item`(`-incoming`/`-outgoing`)
- Modal：刪除 box 版舊 `.modal` 定義與死碼 `.modal-overlay`；`v2-app.js` 三處動態 modal（CSV 匯入預覽／多重調課同意／Email 登入）全面改用 `.modal`/`.modal-content`/`.modal-actions`，並補 `.modal-body`（+ email/password 欄位補 `.form-group`）取得統一 padding 與表單樣式；`.v2-modal-links`→`.modal-links`、`.v2-modal-msg`→`.form-msg`
- 表格：刪除 `#teacher-table` nth-child 固定寬；`.multi-course-table`／`.v2-log-table` 補上 `.data-table.data-table-compact` 共用外觀（各自保留原 class 供特有樣式掛靠：前者 sticky 表頭、後者 code 欄字級）；`app.js` 調課預覽表改用 `.data-table`，移除全部 inline `style=`
- Toast：位置改為桌機右下、手機底部滿寬（含 `safe-area-inset-bottom`），修復與 header/登入 modal 疊放問題

### 修復（隨手清掉的死碼，遷移原則「死規則不帶過去」）
- `.import-layout`、`.firebase-status`(`-item`)、`.firebase-config-form`、`.error-message`、`.step-indicator`(`-dot`/`-line`)、`.v2-login-denied`、`.status-badge`、`.notice-icon`／非 compact 版 `.upload-icon`：全 repo 確認零引用，未搬入新檔
- `.schedule-grid` 手機字級覆寫（原 768px 斷點）因所有文字子元素皆各自有明確 `font-size` 而從未實際生效，改為直接在 `.schedule-cell` 上做 mobile-first 覆寫（行為修正為有效）

### 新增（tokens.css 微調）
- 補 3 個語意色階：`--c-success-100`/`--c-warning-100`/`--c-danger-100`（原散落多處的 `#dcfce7`/`#fef3c7`/`#fee2e2` 收斂於此）
- 新增 `--pad-card`（`.card` 統一緊湊 padding 別名）

### 驗證
- `npm run check`（27/27）、`node test/v2-smoke-test.js`、`node test/ui-rwd-check.mjs`（7/7 無橫向溢出）、`npm test`（41/41）全數通過
- Playwright 1440×900／375×667 各走訪 7 個畫面（含紀錄詳細 modal）+ V2 未登入遮罩，console 零 error
- PDF regression（F6）：代課通知單四聯正常產出，表格線/中文字/欄位對齊無破版
- hex 統計：`src/css/*.css` 由 183 降至 43（全部集中在 `tokens.css` 定義處），`base`/`components`/`features.css` 為 0

### 已知取捨
- `test/v2-approval-flows.mjs`、`test/v2-verify-fixes.mjs` 的 `.v2-modal-backdrop` 選擇器同步改為 `.modal`（非 `npm test` 涵蓋範圍，但屬 grep 全 repo 零殘留要求內的同步改動，未變更任何測試斷言邏輯）
- 部分色相收斂為主色藍（原 multi-course/批次面板區塊的青色系與靛色系），視為「重寫非搬運」授權下的色票收斂，非逐色還原；視覺風格不變（藍白教務風）

## [2026-07-29]（feature/permission-system）UI 重規劃 Stage 2 驗收缺陷修正

派獨立 agent 驗收 Stage 2（資訊架構重組）後回報的 10 項缺陷，全數修復，獨立 commit。

### 修復（高：權限功能回歸）
- **director 失去教師屬性編輯權**：Stage 2 原本讓教師管理頁的 V1 教師屬性表對 director 隱藏
  （只留 V2 帳號表），但 V2 帳號表的「領域」欄是唯讀顯示、沒有導師班欄，且 domains 是推薦
  引擎比對代課人選的依據——等於 director 完全無法編輯任教領域/導師班級。移除
  `body.v2-active.v2-director #teacher-editor-card{display:none}` 規則，director 現在同時
  看到教師屬性卡與 V2 帳號卡（職責不同、可共存）

### 修復（中）
- 分頁名 toast 文案：`app.js`「請先在『課表匯入』頁籤設定學校名稱」、`v2-app.js`「請先於
  『課表匯入』載入課表」均改為「課表管理」，跟上 Stage 2 的分頁改名
- 教師管理無資料時新增教師靜默失效：`#teacher-editor` 的初始 `hidden` 只在匯入課表後由
  `updateScheduleStatus()` 移除，尚未匯入課表就手動新增教師時新列不會顯示；
  `addNewTeacherRow()` 補一行移除 `hidden` 保底
- CSS 版本號 `tokens.css`／`style.css` `?v=2.0.0` → `?v=2.2.0`（F9：每階段遞增防 GitHub Pages
  快取舊 CSS 配新 HTML）

### 修復（低，含安全縱深與體驗細節）
- R1 規則加一層靜態 CSS 防線：`body.v2-active #records-no-data`／`#records-content
  {display:none!important}` 複製一份到 style.css（v2-app.js 注入版保留，兩者內容一致），
  萬一 JS 注入樣式因故未執行仍有靜態規則兜底；前綴 `body.v2-active` 對 V1 零影響
- 無課表點「課表編輯」加提示：`activateScheduleSubview` 因無資料把 'editor' 降級為 'import'
  時，補一個 `showToast('請先匯入課表', 'warning')`，避免使用者以為點擊沒反應
- **推翻 Stage 2 原預設**：課表管理分頁改為一律預設顯示 import view（即使已有課表資料）——
  原設計「有資料預設 editor」會讓回訪者落在空白編輯器（需先選教師才有內容），import view
  的課表狀態盒資訊量更高；使用者需要編輯課表時自行點「課表編輯」切換
- 全新載入時鎖定分頁補視覺：`init()` 的 `loadSavedData()` 後無條件呼叫一次
  `updateTabLockStatus()`，讓 substitute/records/settlement 三顆鎖定按鈕從第一次繪製起就有
  `is-locked` 灰化樣式（點擊攔截原本就有效，這裡只補視覺一致性）
- `teachers-tab` 補初始 `hidden` class，與其餘 7 個 tab-content 的寫法一致（Stage 2 疏漏，
  功能上原本就靠 `.tab-content{display:none}` 基礎規則隱藏，不影響顯示，純一致性修正）
- `docs/ISSUES_LOG.md` 新增 Stage 6 死碼待刪清單，把 `.backup-restore-card`／
  `.backup-restore-row` 與既有的 `.import-layout` 系列並列記錄

## [2026-07-29]（feature/permission-system）UI 重規劃 Stage 2：資訊架構重組 9→8 分頁

依 `docs/PLAN.md` 六階段 UI 重規劃計畫，完成 Stage 2（資訊架構重組），獨立 commit、獨立驗證。

### 變更（分頁重組）
- **9 分頁 → 8 分頁**：教師 CRUD 集中至新「教師管理」分頁；「課表匯入」與「課表編輯」合併為
  「課表管理」分頁下的兩個 sub-view（頂部 segmented control 切換，`#schedule-import-view`/
  `#schedule-editor-view`）；新 nav 順序：調代課申請／待辦／調課紀錄（高頻，中間分隔線
  `.nav-tabs__divider`）／課表管理／教師管理／月結算／操作日誌／設定（管理）
- **教師管理分頁**：`#teacher-editor-card`（V1 教師屬性表，可編輯任教領域/導師班級，全員可見）
  與 V2 教師帳號管理容器（`#v2-teachers-admin`，`v2-only v2-director-only`，管理 email/角色）
  同分頁並列顯示，職責不同、可共存；分頁本身 `v2-approver-only`（section_chief + director
  皆可進，較舊版僅 director 可見的「教師管理」範圍更廣）（*2026-07-29 驗收缺陷修正：原版本
  director 看不到教師屬性表會導致無法編輯領域/導師班，已改為兩卡並列，見下方 Stage 2
  驗收缺陷修正紀錄*）
- **課表編輯器刪除教師按鈕移除**：`#editor-delete-teacher-btn` 與其綁定移除，教師刪除統一由
  教師管理頁「刪除」鈕（`.delete-teacher-btn`，逐列已存在）處理——已知取捨：該鈕原本連帶清除
  該教師的課表資料，教師管理頁的列刪除目前只移除教師本身，不會清課表資料，兩者非完全等價
  行為（記錄於 Stage 2 收尾筆記，非本階段業務邏輯修改範圍）

### 修復（R1 致命風險：V2 個資外洩防線加固）
- `v2-app.js` 隱藏 V1 全校紀錄表的 CSS 規則，原用 `#records-tab > #records-content` 子代組合子，
  records-tab 內部 DOM 調整時會意外失效；改為純 `#records-content`/`#records-no-data` id 選擇器，
  不依賴任何 DOM 層級

### 修復（modal 搬家：F2 既有潛在 bug）
- 5 個 modal（`#course-edit-modal`／`#record-detail-modal`／`#weekly-summary-modal`／
  `#sync-conflict-modal`／`#merge-confirm-modal`）原本內嵌於各 `.tab-content` 內，非該分頁
  時因祖先 `display:none` 打不開；全部搬到 `<body>` 尾端新增的 `#modal-root`，全靠
  `getElementById` 存取，搬家未斷任何綁定

### 修復（既有缺陷，驗收時發現）
- `.v2-only{display:none}` 過去只存在於 v2-app.js 動態注入的樣式，純 V1 網址（無 `?v2=1`）下
  v2-app.js 提早 return 永不注入，導致「待辦」「操作日誌」兩顆 V2 專屬分頁按鈕在 V1 單機模式
  下一直可見（可點但內容空白）；改為 style.css 一律載入的靜態規則，V2 注入的同名規則
  cascade 順序仍正確覆蓋，行為不變

### 變更（其他）
- 備份還原去重：課表管理頁移除「資料備份還原卡」，改為一行提示連結導向設定頁；
  `app.js` `_importContexts` 對應的 `tab` context 與其 5 個 DOM 綁定一併移除，只留 settings 組
- 設定頁分權：「學年度管理」「科目領域對應表」「資料管理」三卡加 `v2-approver-only`；
  「危險操作區」（清除所有資料）加 `v2-director-only`
- 手機可捲頁籤列：`.nav-tabs` 改 `overflow-x:auto` + `scroll-snap`，≥1024px 恢復 `flex-wrap`；
  切換分頁時新作用中按鈕自動 `scrollIntoView`
- `canSwitchToTab`/`updateTabLockStatus` 分頁清單同步新結構：課表管理與教師管理維持不鎖
  （資料入口／無資料仍可用），substitute/records/settlement 三個維持原鎖定邏輯不變
- `test/v2-smoke-test.js`：`.tab-btn.v2-only` 數量斷言 3→2（教師管理不再是純 v2-only 頁籤）；
  `test/ui-rwd-check.mjs`：走訪清單新增「教師管理」分頁測量，等待訊號改用同 sub-view 內的
  `#schedule-status`；`test/v2-interactive-test.js`：`data-tab="v2-teachers"` → `"teachers"`

## [2026-07-29]（feature/permission-system）UI 重規劃 Stage 0-1：design token 基座與手機硬傷急救

依 `docs/PLAN.md` 六階段 UI 重規劃計畫，完成 Stage 0（token 基座）與 Stage 1（硬傷急救），
兩階段各自獨立 commit、獨立驗證。

### 新增
- **`src/css/tokens.css`**：色彩／字級／間距／圓角／陰影／z-index 單一來源，13 個舊 CSS
  變數以相容別名對應；其中 5 個（success/warning/danger 色與 shadow/shadow-lg）因新舊值
  有可辨差異保留舊字面值，確保零視覺變動。`index.html` 兩份樣式表加 `?v=2.0.0` 版本參數。
- **`test/ui-rwd-check.mjs`**：375×667 手機橫向溢出檢查腳本，注入含長班級名/長科目/長教師
  名/長假別事由的種子紀錄後走訪課表匯入、調代課申請、調代課紀錄、月結算、設定，斷言
  `scrollWidth <= innerWidth`。

### 修復（手機硬傷急救）
- 全站 0 個 `overflow-x` 導致表格手機直接撐破：新增 `.table-wrap` 包住 7 處表格（教師屬性、
  調代課紀錄、月結算、科目領域對應、V2 教師管理／操作日誌／全校紀錄、調課預覽 inline 表）
- 課表格子 `overflow:hidden` 裁切內容看不到：`.schedule-cell` 補 `min-width:0` +
  `overflow-wrap:anywhere`（`.schedule-grid` 本身的 `overflow:hidden` 不動）
- flex 子項無法收縮撐破容器：`.form-group`／`.recommendation-info` 補 `min-width:0`；6 處
  操作列（推薦項目、操作按鈕列、modal 操作列、教師/課表編輯操作列、備份還原列）補
  `flex-wrap:wrap`；移除 `.form-group input/select/textarea` 的 `min-width:180px`（原本手機
  版另立 767px 媒體查詢覆蓋，會違反 tokens.css 自訂「僅 640/1024 兩個斷點」的紀律，直接
  刪除改正，桌機由既有 flex/width 撐版面不受影響）
- z-index 打架與右上角三個 fixed overlay 物理重疊：全面換用 tokens.css 分層變數
  （`--z-sticky/--z-veil/--z-modal/--z-authgate/--z-authmodal/--z-toast`），並修正 V2 登入
  modal 蓋住 toast 的既有問題；同步中斷徽章從右上角 fixed 移入 header 使用者資訊區
  （`.user-auth-section`）內排版顯示
- `updateTabLockStatus()`（app.js）直接寫 inline `style.opacity/cursor` 蓋掉新 CSS：改為
  `classList.toggle('is-locked', ...)`，鎖定條件不變

### 驗收缺陷修正（同一批次追加）
- **`test/ui-rwd-check.mjs` 空轉測試**：原始版本在全新 localStorage 下走訪，調代課紀錄表格
  從未渲染出真正會撐寬版面的內容，導致「修復前/修復後」皆 6/6 通過；改為先注入 6 筆長字串
  種子紀錄再斷言，真正驗證到橫向溢出防護
- **sync 徽章位移桌機版面**：插入 `.header-top`（`justify-content:space-between` 的 flex
  容器）會把使用者資訊區從右緣擠向中央；改插入 `.user-auth-section` 內部，並移除對 flex
  item 無效的 `display:inline-block`/`vertical-align:middle` 宣告
- 補齊 2 處漏改的 z-index：`v2-app.js` 匯入教師 followup toast（`showGoToTeacherAdminToast`）、
  `style.css` 死碼 `.modal-overlay`

## [2026-07-29]（feature/permission-system）商用上線實戰化

首次對 preview 站與 production Firestore 進行真實三角色端到端實測——此前所有「待實機驗收」項目從未執行。

### 修復（上線阻斷級）
- **approver 設定的學校名稱不回寫全校課表**：`canSwitchToTab` 同時要求課表與學校名稱，但 `setSchoolName` 不在 V2 的雲端回寫觸發白名單，導致全校教師登入後只能停在「課表匯入」頁、點其他頁籤毫無反應。上線首日必然發生。
- **多重調課全員同意在 UI 上永遠觸發不了**：`buildSwapRecord` 對單次與批次調課一律寫死 `isMultiSwap: true`，使 V2 詢問「其他教師一併同意」的守門條件恆假，Phase 3 的 multi_swap 狀態機成為死碼。改以 `batchId` 區分批次與單次。
- **V2 模式下月結算永遠是空的**：`addSubstituteRecord` 被 patch 成不寫本地陣列，但月結算的資料來源 `getSubstituteRecords` 從未被接管——教學組長每月的主要工作（代課鐘點費結算）在 V2 上線後做不了。

### 修復（權限與運維）
- 月結算頁籤與面板補 `v2-approver-only`：一般教師原本看得到全校結算並可匯出 Excel
- 運維腳本 `firestore-snapshot` / `firestore-health-check` 路徑寫死 `schools/default`，改為 `--school=` 參數（預設 `inhu`）——先前的健檢「全綠」一直是對舊備份學校的結果
- 健檢的驗證邏輯停留在 alpha schema（兩層角色、單一 pending 狀態），對齊三角色與 Phase 3 狀態機，並將測試資料降級為 INFO 獨立統計
- `firestore-bootstrap-inhu` 修 teacherId 顯示被截斷的 bug（照著輸出操作會拿到 permission-denied 並誤判為規則缺陷）

### 新增
- **Phase 4b 教師名單 CSV 批次匯入**：dryRun 預覽後才寫入，姓名重複轉更新、email 衝突與非法角色逐列報錯，同一份 CSV 重跑收斂為全略過（48 項測試）
- **Phase 5 V1 資料遷移**：偵測 Firestore 與 localStorage 兩來源、強制先下載 JSON 備份、冪等鍵防重複匯入、姓名反查補 teacherId、紀錄頁 legacy 徽章與篩選（58 項測試）
- **統一錯誤回饋層** `uiFeedback.js`：四個 Firestore 即時監聽補上錯誤處理（原本斷線或權限被撤時 UI 完全靜默）、18 處阻斷式 alert 收斂為 toast、Firebase 錯誤碼翻成繁中人話、同步中斷徽章
- **`test/v2-rules-matrix.mjs`**：26 案 allow/deny 安全矩陣（12 正向 + 14 攻擊），首次為 `firestore.rules` 建立自動化閘門，**首跑 26/26 全數符合預期，未發現規則缺陷**
- **`test/v2-approval-flows.mjs`**：三種審核流 + 中途拒絕的端到端腳本
- **CI**：`.github/workflows/test.yml` 於 push/PR 跑 41 項單元測試與全檔語法檢查

### 文件
- `V2_E2E_CHECKLIST.md` 整份重寫為 A–G 七組 47 項（原版停留在 admin/teacher 兩角色，驗不到現行功能）
- `PLAN_v2.0.0.md` 裁定 Phase 4 拆 4a/4b、Phase 6 統一定義、過時的延後項與 ruleset 參照更正
- 根目錄與 docs 的 CHANGELOG/README 同步、`V2_PERMISSION_SYSTEM.md` 更新為 v2.2 三角色、`DEPLOYMENT.md` 修正自相矛盾的版本號
- 新增 `V2_ROSTER_CSV.md` 與範例 CSV

### 待決策（未修改，見 ISSUES_LOG）
- 全校調代課紀錄與待審請求在 `firestore.rules` 為任何登入者可讀，過濾僅在前端——教師可用 DevTools 讀到全校病假／喪假等敏感個資。收緊需同步改客戶端查詢與規則，屬架構級變更
- production 存在兩筆重複的主任教師檔（bootstrap 競態產生，其一為零引用孤兒）

---

## [2026-07-09]（feature/permission-system）

### 新增
- **V2 Phase 3 三種審核流程分支**（PLAN_v2.0.0.md §5 Phase 3 全項）：
  - 申請分流：代課（substitute）直接進組長核准；調課（swap）先對方同意再核准；多重調課（multi_swap）全員同意才進核准，任一人拒絕整批 rejected
  - 核准改為 approver（主任/組長）專用，`runTransaction` 原子完成「建紀錄 + 更新請求 + 寫日誌」；並發核准後到者顯示「已被處理」
  - UI 三段式：「待我同意」（swap / multi_swap 分列）、「待我審核」（approver 專用含數量徽章）、「我的申請」（含對象顯示與駁回 dismiss）
  - PDF 改於核准成功後產生（原為同意當下）
  - 舊 alpha 期 `status='pending'` 文件讀取期自動映射，免遷移

### 安全
- `firestore.rules` 收緊（§0.5 延後項全數完成 + 多輪對抗驗收發現）：
  - `substituteRecords` create 封掉教師自寫「已核准」紀錄；自我調課快速路徑鎖 type 與三個 teacherId 欄位，杜絕灌代課費
  - `pendingRequests` create 強制狀態機初始狀態、同意名單非空且不含發起人、禁止預填核准欄位
  - `pendingRequests` update 加 affectedKeys 欄位白名單（申請內容 create 後不可改）、status 轉換限制、approver 與同意人分支雙終態鎖（approved/rejected 不可復活）
  - requiredApproverId 相容條款收緊為僅 legacy 文件適用，已同意者不得再取得 update 權
  - `isValidRoleValue()` 接入 teachers create/update，杜絕列舉外 role
- 修復致命 bug：駁回操作因資料層自動注入 `updatedAt` 違反規則白名單而全面 permission-denied（改交易直寫）

### 重構
- 刪除死碼 `canApprove` 與 `REQUEST_STATUS.CANCELLED`；`genId` 匯出重用；pending 快取統一 normalize；`listTeachers` 單次化；核准後三個獨立 await 平行化

---

## [2026-07-06]（feature/permission-system）

### 新增
- **V2 P2 全校課表共享**：approver 上傳/編輯課表即時同步全校教師（commit 614e4ff）

### 安全
- 登出後以遮罩 + inert 鎖定整個 app，杜絕未登入操作月結算與報表下載（詳見 ISSUES_LOG 2026-07-06）
- 修補同頁切換身份的權限殘留與跨身份資料外洩（2026-07-05）

---

## [2026-06-15]

### 新增
- **九年級畢業停用課程**：設定頁新增「九年級已畢業」開關，停用九年級（9年X班/九年X班/9XX）課程，讓這些時段老師可正常被安排調代課，不被已畢業班級的課擋住。資料保留可還原，狀態同步雲端。影響代課推薦與所有衝堂判斷；月結算/PDF 維持原始課表保留歷史。詳見 root `CHANGELOG.md` 與 `docs/PLAN_grade9_graduation.md`。

---

## [2026-05-20]

### 安全
- `app.js` 補上 11 處遺漏的 `esc()` 包裹（5/19 宣稱「全面包裹」但仍有殘留）：
  - `slotAInfo` 時段 A 摘要（日期 / 星期節次 / 班級 / 原任課教師）
  - `swapDateHint` 調課對應星期提示
  - `swapCourseSelect` option 與「沒有課程可調換」訊息
  - 可互換 / 衝堂課程 option label 與 hint 訊息
  - 「請選擇 XX 的日期」提示、「日期不符」警告、「日期已選定」確認
  - `class-datalist` 班級 option value
- `firebaseConfig.js` 補上註解：API key 為 client-side 公開 key，需在 Cloud Console 設定 HTTP referrer 限制（`uplilt31311227.github.io/*`）為主要防濫用機制

---

## [2026-05-19]

### 安全
- `app.js` 新增 `esc()` HTML 跳脫 helper，全面包裹所有 `innerHTML` 模板字面量，防止 XSS
- `firestore.rules` `operationLogs` 集合新增 schema 欄位驗證，限制寫入欄位與資料型別
- `firestore.rules` `operationLogs` 讀取限制為 admin-only，禁止一般使用者查閱操作日誌
- `firestore.rules` `operationLogs` 禁止 update / delete 操作，確保日誌不可竄改

### 變更
- `pyproject.toml` pandas 版本約束從 `>=3.0.1` 修正為 `>=2.2,<3`（3.x 尚無正式 release）
- **需執行 `firebase deploy --only firestore:rules`** 以套用新 Firestore 安全規則

---

> 完整版本紀錄請參考專案根目錄的 [CHANGELOG.md](../../CHANGELOG.md)

## 進行中

| 版本 | 期間 | 內容 |
|------|------|------|
| v2.0.0 規劃 | 2026-05-29 ~ | 多角色協作（教務主任 / 教學組長 / 一般教師）+ 發起→同意→核准工作流。詳見 [PLAN_v2.0.0.md](./PLAN_v2.0.0.md)。master 維持 v1.11.0 給學校現場使用，所有開發在 `feature/permission-system` 分支。tag `v1.11.0-stable` 可隨時回滾。 |

## 版本摘要

| 版本 | 日期 | 重點變更 |
|------|------|----------|
| v2.0.0-alpha (feature branch) | 2026-04-20 ~ 持續 | 多角色權限系統：三層角色（主任/組長/教師）、email 登入、調課同意流程、操作日誌、Firestore 規則 v2.2、部署/健康檢查腳本 + E2E checklist（見 `docs/V2_PERMISSION_SYSTEM.md` / `PLAN_v2.0.0.md`）。已於 2026-06-18 合併 master 取得 v1.13.x |
| v1.13.2 | 2026-06-18 | 雲端翻轉「九年級已畢業」開關時即時重繪推薦/調課面板 + 即時同步監聽器洩漏修正 |
| v1.13.1 | 2026-06-18 | 修復 `esc is not defined` 導致正式站初始化中斷（Google 登入 / 雲端同步全失效） |
| v1.13.0 | 2026-06-15 | 科目領域對應表：匯入自動擷取「科目→領域」、課表編輯下拉自動帶領域 + 午休間隔橫列 |
| v1.12.0 | 2026-06-15 | 九年級畢業停用課程：設定頁「九年級已畢業」開關，停用 9年X班 課程讓調代課不被已畢業班級擋住；月結算/PDF 維持原始課表保留歷史 |
| v1.11.0 | 2026-05-20 | 週彙整通知單：一鍵產整週綜合 PDF，教學組裁切後分送各方，紙張大幅精簡 |
| v1.10.0 | 2026-05-20 | 衝突檢查強化：推薦引擎排除已派代課教師、送出前衝堂攔截、課表上傳班級衝突檢查 |
| v1.9.0 | 2026-04-13 | 全站緊湊布局改造、Toast 通知系統、資料備份還原 |
| v1.8.0 | 2026-04-10 | 多重調課批次、任教領域編輯、衝突檢查 |
| v1.7.0 | 2026-04-09 | 教師課表手動編輯 |
| v1.6.0 | 2026-03-27 | 多節課調代課模式 |
| v1.5.0 | 2026-03-25 | 登入資料同步智慧判斷、PDF 優化 |
| v1.4.0 | 2026-03-24 | Firebase 雲端同步（取代 Google Sheets） |
| v1.3.3 | 2026-03-23 | PDF 黑白列印優化、各聯差異化 |
| v1.3.2 | 2026-03-17 | 資料匯入功能 |
| v1.3.1 | 2026-03-16 | 調課日期分離、課表異動標示修復 |
| v1.3.0 | 2026-03-16 | 全新步驟式調代課申請介面 |
| v1.2.0 | 2026-03-13 | PDF 四聯單改版、學校名稱設定 |
| v1.1.0 | 2026-03-12 | 設定頁籤、紀錄查詢、月結算優化 |
| v1.0.0 | 2026-03-12 | 初始版本 |
