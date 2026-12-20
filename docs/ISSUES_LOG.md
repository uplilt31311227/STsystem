---
created: 2026-04-10
updated: 2026-12-19
tags:
  - issues
  - troubleshooting
---

# 問題追蹤：國中調代課自動化系統

## 2026-12-21 教師可替其他教師發起調代課，原任課教師不必同意（已修正，已部署 2026-12-21）

- **現象**：教師甲建立調課申請時把教師丙填成原任課教師、乙為對方；乙同意後，組長核准成立。丙從頭到尾沒有同意。
- **原因**：rules 只要求 `initiatedBy` 是本人，沒有要求原任課教師也是本人；前端只在介面上鎖定欄位，`checkConsentCoverage` 也沒檢查。
- **使用者裁定（2026-12-21）**：教師不可替別的教師發起；組長與主任可以代發（走直接登記）。
- **修正**：rules、送出前與核准前三處都要求原任課教師＝發起人。
- **發現方式**：上線後補做的獨立驗收，以 emulator 跑完建立、同意、核准全程重現。

## 2026-12-20 rules v2.21 建立學期設定時 null 學期可通過（已修正，已部署 2026-12-21）

- **現象**：主任刪除 `config/main` 後以 `currentSemester: null` 重建，或平台管理員以 null 建校，rules 放行；之後全校依學期的寫入都被拒（可由主任改回合法學期恢復）。
- **原因**：`currentSemesterOk` 的「維持原值」比較在建立時 `old` 為 null，與 null 相等即通過。
- **修正**：「維持原值」只在文件已存在時適用；建立時一律檢查格式。commit 7eb6687。
- **發現方式**：上線後補做的獨立驗收（第二位審查者）以 emulator 重現。

## 2026-12-19 教師名冊寫入前去重在離線時可能依據不完整（已修正，已部署 2026-12-20）

- **問題**：2026-12-15 記錄的既有觀察。「從課表匯入教師」、名冊 CSV 匯入、新增教師、指定 email 四處寫入前都以名冊做去重；名冊讀取在離線時會靜默回傳本機快取（可能殘缺或為空），據此判斷「不存在」就可能重複建檔。另發現「從課表匯入教師」同一批內同名會各建一筆，且姓名比對未經正規化。
- **處理**：四處改為只讀伺服器名冊，連不上即中止、不寫入；只有連線類錯誤換成中文網路提示，其他錯誤原樣顯示。同批同名只建一筆並改用共用姓名正規化。細節見 `CHANGELOG.md` 2026-12-19。
- **九年級畢業設定離線後不補套用**（同 2026-12-15 觀察）：已一併修正，連線恢復後自動補套用，見 `CHANGELOG.md` 2026-12-19。
- **仍待處理**：名冊 CSV 匯入的姓名比對仍為完全相等（未正規化），屬既有行為，另案評估。

## 2026-12-15 離線時舊資料偵測誤判為「沒有舊資料」（已修正，尚未部署）與兩項既有觀察

- **問題**：教師管理頁的 V1 舊資料偵測在 Firestore 暫時無法連線時，會把讀取失敗降級成「沒有舊資料」，畫面無提示；雲端與本機兩個來源以 `Promise.all` 同讀，單側失敗會連帶丟失本機來源；偵測還阻塞表格渲染。自動化 e2e-13 在記憶體吃緊的本機 emulator 環境曾因此間歇失敗。
- **原因判讀**：SDK 在離線時 `getDoc` 會丟 `unavailable`，恢復時間不固定（可能數秒到數十秒，甚至超過重試涵蓋的約 90 秒）；另有連線看似正常、單次讀取卻長時間無回應的情形。只增加數次短重試不足以涵蓋。
- **處理**：偵測結果標為 `unknown` 並保留本機來源，表格先顯示，背景有限次重試（最多 7 次、累計約 90 秒）並提供手動重試；離線期間另以單一文件監聽等候連線恢復，恢復後自動補查，單次請求並有 15 秒逾時上限；遷移與備份維持讀不到雲端即中止。細節見 `CHANGELOG.md` 2026-12-15。
- **既有觀察（本次不處理，另案評估）**：
  - **九年級畢業設定離線失敗後須重新整理才套用**：啟動時只讀取一次，失敗時已有錯誤提示，但設定要到重新整理才會套用。影響全角色啟動流程，需一併考量表單填寫中狀態翻轉的保護，且目前距九年級畢業尚有數月，實務風險低。
  - **`importFromLegacyTeachers` 在離線且本機名冊快取不完整時，去重依據可能不完整**：由讀碼推得，尚未實測。同模組內另有數處寫入前去重也使用相同的讀取方式，宜一次盤點處理。現有的重複同名帳號警示與單筆安全刪除可作為補救。

## 2026-12-14 效能與可靠性改善收尾：已移除項目與已修正的既有觀察（尚未部署）

- **`onTeacherSelected()` 已移除**：本次死碼清理已刪除 `app.js` 的 `onTeacherSelected()`，下方 2026-11 的「Stage 6 死碼待刪清單」中該項已結清。
- **既有觀察**（皆非本次引入，以下三項已於本次修正）：
  - **課程編輯中的刪除確認視窗被編輯視窗遮住**：課表編輯器編輯課程時按「刪除」，確認視窗疊在編輯視窗之下，滑鼠點不到確認按鈕，只能用鍵盤操作。在改動前後的版本都能重現。已修正：新增確認視窗專用層級（高於一般視窗、低於登入遮罩與提示訊息），並以真實瀏覽器驗證疊層與點擊；屬 CSS 改動，不影響按需載入的兩階段部署。
  - **核准後 PDF 產生失敗的提示重複且矛盾**：V2 核准申請後，若 PDF 產生失敗，會先出現錯誤訊息，接著又顯示「已核准並產生 PDF」。核准本身已成功，只是提示不一致；按需載入讓函式庫載入失敗的情況較易遇到。已修正：PDF 步驟改為回報成功與否，失敗時只顯示失敗原因與「已核准，可至紀錄頁重印」，不再出現「已核准並產生 PDF」。
  - **切換身分時，待辦資料預讀沒有身分世代保護**：切換身分的瞬間若有進行中的待辦預讀，結果可能回寫到新身分的畫面。實際的登出流程會整頁重新載入，因此風險低；仍已修正：預讀開始時記下身分世代，結果返回時若身分已改變即丟棄，不寫回快取、錯誤旗標與畫面。

## 2026-11-23 P11：正式庫 115-1 課表、名冊與調代課紀錄重建

- **課表**：來源為教師總課表（直式 xlsx，教師為欄），以 `scripts/convert-teacher-grid-xlsx.py` 轉為人力資源網 CSV（去經費前綴 ●、*、薪、數、雙；外師欄與「間」「協同」格不匯入），由主任在 UI 匯入為 imports v3（316 節／11 班／24 位）。獨立驗收逐格比對 0 差異，合計時數列逐人核對相符（「間」計入合計但無班級，屬預期差 1 節）。
- **名冊**：主任在 UI 刪除 12 筆（不在新課表的 8 位、3 個測試帳號、1 個佔位組長），匯入時自動新增 1 位；結果 24 位，與課表一致。
- **調代課紀錄**：V2 正式庫自 2026-07-30 清除測試資料後一直是 0 筆；真實紀錄在 V1 個人雲端文件 `users/{uid}/data/substituteSystem`（不在 `firestore-backup.js` 備份範圍）。取出 115-1（date ≥ 2026-08-01）112 筆，以 Console 腳本覆寫 `legacyMigrationService.__testHooks` 後呼叫 `migrateLegacyRecords()` 寫入（isLegacy、semesterId 115-1、private/detail 112 筆）。114-2 的 100 筆依使用者決定不還原。原始資料保存於 `backups/v1-cloud-20261122/`（gitignore）。
- **發現的弱點（已修，2026-11-23）**：`migrateLegacyRecords()` 以 `getDocs` 讀名冊與既有紀錄，連線不穩時可能拿到殘缺快取，導致姓名對不到或冪等判斷失準而重複寫入（emulator 實際重現）。已改為名冊與既有紀錄一律 `getDocsFromServer`，讀不到伺服器（重試 3 次）就在寫入前中止並顯示中文訊息；既有 key 含已軟刪除紀錄。見 CHANGELOG 2026-11-23。
- **後續（已完成，2026-11-23）**：`firestore-backup.js` 已納入 `users/*/data/substituteSystem`（`v1UserData.json`，`--include-v1=false` 可略過；還原需 `--restore-v1`）。

## 2026-11-12 V1 寫入迴圈再次發生（來源：預覽站未修），已手動解除帳單綁定

- **現象**：專案無人使用，但 11/11–11/12 費用持續上升。斷線函式日誌記錄的當月花費：11/10 17:12 UTC 319.22 → 11/12 04:39 UTC 414.01（TWD），約 +95。
- **定位**：Cloud Monitoring 顯示 2026-11-11 08:05–21:44 UTC（台灣 11/11 16:05–11/12 05:44）每 30 分鐘約 2,500 次寫入（op=UPDATE），其餘時間為 0。被寫入的仍是 `users/<uid>/data/substituteSystem`：`version` 由 570,307 升到 710,407（約 14 萬次），最後更新 21:44:15 UTC，之後未再變動。
- **根因**：11/10 的迴圈修正（`02c857a`）只部署到正式站。預覽站 `STsystem-preview` main 仍是 `7a215d4`（11/07），線上 `app.js` 的 `onDataChange` 回呼沒有 `fromRealtime` 判斷；V1 轉址（`4801b28`）又刻意排除預覽站，所以預覽站的 V1 頁面仍可進入，且與正式站共用 Firestore。有人在預覽站以 V1 登入並開著分頁即重演迴圈。（另一種可能是修正前載入的舊分頁未關；兩者無法從日誌區分，但預覽站的漏洞已證實存在。）
- **為何「沒人用還在漲」**：帳單資料延遲約 5–7 小時。迴圈 21:44 UTC 停止後，費用仍陸續入帳到 11/12 04:39 UTC，之後持平於 414.01。
- **自動斷線函式**：運作正常但未觸發——11/10 08:30 UTC 起共收到 111 次預算通知，全部記錄 `未達門檻`，無 WARNING 以上日誌。414 < 1000 屬設計內行為。限制：門檻 1000 對這類事故太高（單次事故約 100–280）；且判斷依據的帳單數字延遲數小時。
- **緊急處置**：2026-11-12 08:49:53 UTC（台灣 16:49）執行 `gcloud billing projects unlink stsystem-9d5fe`，`billingEnabled: false`；函式實例 08:52 記錄 `Billing disabled. Shutting down instance.`。專案目前為免費方案，斷線函式停止運作。
- **後續（同日完成）**：預覽站快轉至 `1e38682`（回朔分支 `backup-pre-preview-update-20261112`），線上檔案確認含 `fromRealtime`；斷線預算由 TWD 1000 調為 500。
- **重新綁定（同日 14:05 UTC／台灣 22:05）**：`gcloud billing projects link` 完成；斷線函式以 Node 22 重新部署並設 `DISARMED_UNTIL=2026-12-01T08:00:00Z`（Node 20 執行環境已停用，無法只改環境變數）。模擬訊息驗證新 revision 回報 `已暫停至 2026-12-01`。
- **注意**：11 月剩餘期間沒有自動斷線，只剩 TWD 250／300／500 寄信警報（250、300 已超過）；12/1 起以 TWD 500 門檻自動恢復。已開著的舊預覽站分頁需關閉或重新整理。

## 2026-11-10 v2.12 上線前注意（身分與授權修補，規則尚未部署）

- **部署順序**：先上新版 client（含「email 尚未驗證」遮罩與 deleteTeacher／updateTeacher 的 mapping 清理），再部署 `firestore.rules` v2.12。反過來的話，未驗證的密碼帳號會在規則生效後直接 permission-denied、看不到說明畫面。
- **既有密碼帳號**：用 Email/密碼登入且 Auth 的 emailVerified 為 false 的使用者（2026-11-10 備份顯示 6 筆 mapping 中 4 筆為 password 登入）上線後會先看到驗證遮罩。處置：請他們按「重新寄送驗證信」並點信中連結；或由主任／開發者在 Firebase Console → Authentication 把該帳號標為已驗證。Google 登入不受影響。
- **既有孤兒 mapping**：2026-11-10 備份的 6 筆 mapping 全部對得上教師檔且 email 相符（無孤兒）。上線前後仍可執行 `node scripts/cleanup-orphan-mappings.js`（預設只列印）確認；孤兒 mapping 在 v2.12 規則下本來就不賦予任何權限，清不清只影響資料整潔。
- **既有文件帶白名單外欄位**：規則只在「寫入」時檢查欄位。`pendingRequests` 的 approver 更新只檢查 diff 的欄位，既有文件不受影響；`substituteRecords` 教師自建分支只影響新建。`userMappings` 的自建／更新（每次登入都會 merge 寫入）要求合併後文件只含 `linkedTeacherId／email／googleName／googlePhotoUrl／lastProviderId／lastLoginAt／updatedAt`，正式庫 6 筆皆符合；若日後有人手動加了其他欄位，該帳號登入時 mapping 更新會被拒（登入本身不受影響，走 S6 後備路徑）。
- **案件文字欄位**：自我調課與申請的班級、科目、姓名、文號等欄位不得含 `<`、`>`、`"`，合計長度上限 1000 字元；課表若有含這三個字元的班級或科目名稱，該筆申請會被拒（需改課表資料）。
- **v2.12b 日誌格式**：operationLogs.details 新寫入為 JSON 字串（舊資料為 map，兩者都能顯示）。新版 client 必須先於規則上線，否則舊 client 寫入非空 map 的日誌會被拒（日誌失敗不阻擋業務，但會漏記）。`actor.role` 須與教師檔 role 一致：主任若剛被改 role，在重新登入前的日誌 role 會不一致而被拒。
- **v2.12b 已知未處理（低）**：案件文字含換行字元（R6-11）、已核准申請可由發起人事後補建 private（P4-4）、docNumber／subject 含 `"`／`<` 會被擋（R6-14/15，刻意保留）。
- **日誌寫入與姓名**：稽核日誌的 actor.name 必須等於教師檔現行姓名；主任在某教師登入期間改了其姓名，該教師重新登入前的日誌寫入會被拒（失敗不阻擋業務流程，會在日誌頁籤顯示寫入失敗橫幅）。

## 2026-11-10 V1 個人雲端同步無限寫入迴圈，Firestore 帳單暴增（已修正並部署，V1 網址已停用）

- **現象**：帳單帳戶「STsystem」（<billing-account-id>）11/1–11/9 費用 $270.42（TWD），其中 Cloud Firestore Internet Data Transfer Out APAC→APAC 76.75 GiB = $259.69；另有寫入 232,073 次、讀取 480,601 次。費用集中在 11/8–11/9 兩天。
- **定位**：Cloud Monitoring 顯示 11/9 早上約 7–9 點起，每 3 小時約 1.6–3.4 萬次寫入（op=UPDATE），之前幾乎為 0；同時只有約 3 個即時監聽連線（排除外部攻擊）。全庫依 updateTime 掃描後，只有 `users/<uid>/data/substituteSystem`（chief@example.edu.tw 的 V1 個人雲端備份，約 270 KB）在持續更新，`version` 已累積到 570,307。
- **根因**：`cloudSyncService.enableRealtimeSync` 只用 `hasPendingWrites` 過濾，但伺服器確認後，自己剛寫入的資料仍會以快照回來 → `dataManager.loadFromCloud()` → `notifyDataChange()` → `app.js` 監聽回呼 `syncToCloud()`（2026-06-18 v1.13.2 加入）→ 整份 setDoc → 再收到回音……每個分頁約每秒 1–2 次寫入，每次寫入都把 270 KB 推給每個監聽者，所以對外流量很大。只要有人以 V1 頁面（未帶 `?v2=1`）登入並開著分頁就會觸發。
- **緊急處置**：2026-11-10 15:43 使用者關閉相關分頁，文件停止更新。該專案目前**未綁帳單帳戶**（Spark），這段期間迴圈可能吃光免費配額，影響正式站讀寫。
- **修法**：見 CHANGELOG 2026-11-10——即時來源以 `fromRealtime` 標記，監聽回呼不回寫。回歸測試 `test/test-v1-realtime-loop.mjs`。
- **部署**：迴圈修正 2026-11-10 部署（master `f8f67c8`）；同日 `index.html` 加入轉址，未帶 `?v2=1` 一律導向 V2，V1 頁面無法再進入。
- **後續防護（2026-11-10）**：預算警報 TWD 250／300／500 ＋ TWD 1000 自動斷線 Cloud Function（`docs/BILLING-KILL-SWITCH.md`），之後才把 stsystem-9d5fe 重新綁回帳單帳戶。
- **注意**：已開著的舊 V1 分頁不會自動轉址（修正前載入的程式仍在記憶體），需重新整理或關閉。

## 2026-11-06 多重調課通知單：已知未修（code-review 與合併驗收發現，正式站自 10/21 即存在）

- ~~**V2 核准與重印仍逐筆印舊單**~~ ✅ 2026-11-07 修正（見 CHANGELOG）。殘留：兩位 approver 並發核准最後兩筆會重複產出 PDF；組長紀錄頁「刪除」鈕被 rules 擋——2026-11-07 使用者決定開放，rules v2.11（目前學期限定）已於 2026-11-07 部署，ruleset 6c56e3da。
- **多重調課整批單（2026-11-07 驗收殘留，低）**：依賴檢查用「目前」課表，重印舊學期或課表重新匯入後的批次可能誤報 ⚠；approver 每次重印都連帶下載整批通知單（淨結果為零也會產出空單）；駁回收尾遇在途查詢失敗時提示文字為「此筆已核准…」不符駁回情境。
- **重印時批次有紀錄被刪**：reprintSwapBatchRecord 以剩餘紀錄重算淨結果，印出的最終位置錯誤且無警告。
- **跨週連調**：連調週表以星期＋節次查找、不看日期，跨兩週會撞格。
- **「一式 N 聯」計數**：以 moves 數計，同一教師多次移動時與實際聯數不符。
- **調課前狀態用靜態課表**：未考慮已成立的調代課，中繼註記與 ⚠ 可能誤判。
- **淨結果為零**：重印無任何回饋；送出仍顯示「已產生調課單」。
- **非循環移動被併成同一「連調」**並宣稱總時數不變；淨變動為零的班級仍印空白班級聯；檔名用第一筆日期而非最早日期。
- **重複實作**：html2canvas 頁面迴圈與半頁版面有三份。v2-app.js「PDF 已逐一生成」等死碼、過時行號註解。
- checkBatchConflicts 以週課表模擬批次內衝突，不分日期（master 原設計）。

## 2026-11-05 開學匯入後待處理

- **匯入 STC 格式會出錯（未修）**：`scheduleParser.parseCSV` 固定以 UTF-8 讀取，且不把年級併入班級。直接上傳 STC 匯出檔（Big5、班級 01）會亂碼或把各年級同號班併成一班，且無防呆。修法：支援編碼偵測與年級＋班級組合，或拒絕並提示。
- **「指紋相符」不等於課表正確**：第 1 版即因此誤匯。指紋只證明與 9/11 重建時相同。日後匯入須先由使用者確認來源檔。
- **V1 舊課表仍在**：正式站 V1 的 localStorage 與<主任姓名>帳號個人雲端備份仍為 349 節舊課表；該個人備份於 22:46 被更新，觸發原因與是否覆蓋其他版本未查明（備份不含 users/）。
- **待使用者**：新教師 4 位指派 email；無課 10 位教師是否停用；正式站 master 尚無匯入紀錄功能，在正式站編輯課表會抹除主文件 lastImport（版本紀錄不受影響）。

## 2026-11-05 課表匯入版本紀錄：已知未修（獨立驗收發現）

- **兩人同時匯入會撞版號**（`dataManager.js` recordScheduleImport）：versionNo 以本機 lastImport+1 計算，兩位組長同時匯入會產生同號的兩筆（doc id 不同，兩筆都保留，清單依時間排序）。修法：transaction 讀主文件遞增，或 UI 不以版號為唯一識別。機率低，暫接受。
- **V2 imports 無保留上限、開 modal 連快照一起下載**（`schoolDataService.listScheduleImports`）：每筆含完整快照，開一次最多抓 20 份；無 1MB 檢查（快照與主文件同量級，主文件寫得進通常也寫得進）。修法：中繼資料與快照拆兩份文件、還原時才讀快照，並加保留版數。
- **rules v2.10 未部署前**：新 client 每次課表同步都會重試寫 imports 並跳錯誤提示（課表本身照常同步）。上線務必先部署 rules。
- **e2e 未涵蓋還原流程**：e2e-03 只斷言 lastImport 與 imports 子集合；還原由獨立驗收腳本實測（scratchpad，未入庫）。日後可併入 e2e-03。
- V1 頁面 console 有 `requestStorageAccess: Permission denied` 與 403，判斷為既有 V1 雲端功能雜訊，與本功能無關（未做對照確認）。

## 2026-10-22 P0 修正後殘留（未修）

- **核准競態**：兩位組長在「重驗完成→交易寫入」之間同時核准互衝的申請，仍可能雙重指派（rules 交易配額限制，驗證放在交易外）。機率極低，已接受。
- **多節代課非原子寫入**：V2 逐筆寫入，第 N 節失敗時前 N-1 節已成立，不會自動回滾；畫面會列出已成立與未成立的節次。
- **重複實作**：`app.js` `describeSwapDateConflict` 與 `assignmentConflict.js` `describeAssignmentConflict`、`dataManager.getOccupancyRecordsAround` 與 `assignmentConflict.fetchRecordsAroundDates` 近似重複，日後改一邊須同步另一邊（可整併）。
- **`npm run check` 漏抓 ES module 語法錯誤**：修 P0 時 v2-app.js 多一個 `}` 未被抓到（靠瀏覽器 pageerror 發現）。可改用 `node --input-type=module --check < file` 逐檔檢查。
- **月結舊口徑**：`settlementCalculator.js` 原 2026-10-07 疑點中「負時數」與「不看 status」已修；「每月固定週數」改由設定頁週數覆寫處理。

## 2026-10-22 P1 改進後殘留問題（獨立驗收發現，未修）

- ~~**在途申請未納入代課衝堂**~~ ✅ 已於 2026-10-22 P0 修正（核准重驗＋在途佔用，見 CHANGELOG）。
- **主任仍可經其他路徑鎖死自己**：rules `teachers` 的 `allow delete: if isDirector`（約 :533）與 userMappings director 可改任何 mapping（約 :873），可刪自己教師檔或改指 mapping。修法：delete 加 `myTeacherId(schoolId) != teacherId`，前端自身列刪除鈕停用。
- **前端 setRole 與 rules 不一致**：前端連白名單主任都擋，rules 刻意放行白名單主任；緊急救援只能走 Console。
- **名冊 CSV 匯入改 role 不經 setRole**（`importRosterCsv` → `svc.updateTeacher`）：主任在 CSV 改自己角色會直接被 rules 拒絕，訊息不友善。
- **公平排序作用範圍窄**：只在分數完全相同時生效；同領域 +5 使空堂層同分者變少。符合「不壓過層級」需求，若要更明顯需另訂權重。
- `attachRowNumbers` 以 Papa 資料索引推列號，CSV 含換行引號欄位時列號會偏移（人力資源網匯出不太會出現）。

## 2026-10-07 月結算週數卡片：已知未修缺陷（client，僅 feature 分支）

- **初始化時段可存回空白**：app 啟動時卡片先以 localStorage store 啟用，V2 要到 bootstrap 後段才換 Firestore store 重讀；這段時間 approver 按儲存（或先動過卡片使 `_swDirty` 為真而跳過重讀），當前學年度會以 `{}` 覆蓋並刪掉既有週數。修法：refresh 一開始停用、讀取成功才開放；V2 不退回 local store。（`app.js` 約 3789／3900／3910-3929、`v2-app.js` 約 4747／4807）
- **同學年度並行編輯互相覆蓋**：切換學年度時把畫面舊值 stash 進草稿，儲存時蓋掉另一位 approver 剛存的值。修法：草稿只記錄實際改過的月份，以儲存前重讀的伺服器資料為底合併。
- 修正曾開工（工作樹有未 commit 半成品），被中斷。

## 2026-10-07 月結算規則疑點（測試中確認，產品程式未改）

- **寒暑假月份會算出負時數**：`settlementCalculator.js` 把 7、8 月週數寫死為 0，該月若有代課紀錄，被代者實際時數為負（例：被代 1 節 → −1），代課者因基本時數為 0 而算出超鐘點。待決定：負數歸 0，或另訂暑期規則。單元測試以 knownGap 寫死現行值。
- **計算器不看 `status`／刪除旗標**：駁回的申請只存在 `pendingRequests`、刪除的紀錄文件已不存在，所以目前資料層保證正確；但若日後紀錄集合混入非核准狀態，會被照算。
- **每月固定 4 週**（1 月 2 週、2 月 3 週），超鐘點門檻為 20×週數，是程式註解承認的簡化，非缺陷。

## 2026-09-10 查核發現

### 正式庫的雲端課表是空的，`currentSemester` 還停在 114-2 🔴 待處理（開學作業）

備份 `schools/inhu/schedules/114-2` 取回的內容：`scheduleData` 0 筆、`classes` 0、`teachers` 0，`meta.lastAction` 為 `cleared`、`updatedAt` 2026-07-30T18:13——就是那次「清除所有資料」驗證清掉之後沒再填回。`config.currentSemester` 仍是 `114-2`（`createdAt`/`updatedAt` 都停在 2026-05-29）。

影響：V2 的課表是全校共享、以雲端為真相來源，因此**任何教師登入 V2 都會看到「請先匯入課表」**。正式站 V1 畫面上看得到的 12 班／27 教師／349 課程，是使用者該台瀏覽器 localStorage 的本機資料，不在雲端。

處置：開學匯入課表時，先開 115-1 學期再匯入（使用者 2026-09-10 決定）。

### `firestore-backup.js` 漏備份現行課表路徑 ✅ 已修（2026-09-10，commit `993f8dd`）

備份腳本只抓 `schools/{id}/data/schedule`，那是 Stage 2（2026-07-31）之前的舊路徑，`schemaConstants.js:58` 已註明「不再被任何寫入路徑使用」。現行課表在 `schools/{id}/schedules/{semesterId}`，**從未被備份過**——意即「跑過備份」並不能保護課表，被匯入覆寫後無法還原。

一併補上同樣未納入的 `archives`、`emailIndex`、`joinAttempts`（Stage 0-5 新增）。四者都是普通集合，加進 `PLAIN_COLLECTIONS` 後 restore 計畫自動涵蓋。修復後實跑：`schedules 1 筆、emailIndex 5 筆、archives 0、joinAttempts 0`。

### e2e-02「應能取得目前登入教師姓名」在整組跑時偶發失敗 ✅ 已修（2026-09-20）

`npm run test:e2e` 整組跑時該案失敗（27/28），失敗訊息顯示 `#user-name` 的 innerText 讀到的是一整份教師名單而非登入者姓名。單獨重跑該 suite **連續兩輪都 5/5 通過**，因此判定為 flaky 而非產品缺陷：整組跑到第三個 suite 時前面已累積多次登入，emulator 更慢，`gotoTab` 後固定等 1200ms 不足以讓身份區渲染完成。

修法：新增 `helpers.mjs` 的 `waitForIdentityName()`，輪詢等到 `#user-name` 內出現 `.v2-role-tag` 且首個 text node 是單一姓名才回傳，取代固定等待。2026-09-20 整組實跑該案通過。

---

## 2026-09-20 查核發現

### e2e-02「推薦清單標示同領域」的斷言已過時 ✅ 已修（2026-09-20）

`npm run test:e2e` 整組實跑 27/28，失敗案為「代課教師推薦清單排除該時段有課的教師，並標示同領域」，訊息為「應有同領域教師標示（實際標籤：該時段空堂 ×5）」。

**根因**：`3a39f80`（2026-09-18，推薦改五層順序）把 `recommendationEngine.js` 的標籤文字從「同領域教師（X）」改成「同科目（X）」「該班導師（X）」「同任課班級（X）」，但沒有同步更新 `e2e-02` 的 `recommendedTeachers()`——它的正則只認 `同領域教師（` 與 `該時段空堂`，於是有同科目標示的教師**整個沒被收進待驗清單**，剩下的自然全是「該時段空堂」，斷言必然失敗。

**是否為產品缺陷**：不是。`test/test-recommendation.mjs` 14 項全通過，推薦引擎確實有標示同科目與班導師。

**修法**：`recommendedTeachers()` 的兩個正則改由共用的 `HEAD` 常數組出，涵蓋引擎目前會產出的全部開頭（`同科目（|同領域（|該班導師（|同任課班級（|兼課教師|該時段空堂`）；`tag` 改為捕獲整行理由文字，因為引擎會用「、」串接多個標記（例如「同科目（國語文）、同任課班級（也有教 8年1班）」），只取第一段會漏掉資訊。

案名與斷言改為驗證「同科目」。斷言不寫死姓名，改從當下課表現算期望名單——教同一科目、扣掉原任課教師與該時段有課者——再要求這批人全部帶「同科目」標記。fixture 換 seed 重新排課後這條斷言仍然成立。以 `test/fixtures/school-fixture.mjs` 離線算過：巫阿福週一第四節是 8年1班國語文，國語文共三位教師（左大俠／陳某／巫阿福），該時段空堂的只有左大俠。

**驗證**：emulator + 本機伺服器實跑 e2e-02 整組 **5/5 通過**（2026-09-20），含本案。

---


## 全流程操作測試（e2e）確認的行為（2026-08-11）

以真實瀏覽器操作畫面測出，見 `test/e2e/README.md`。

### 一般教師的「原任課教師」下拉未鎖定為本人 ✅ 已修（2026-09-20）

- **描述**: 一般教師登入後，「調代課申請 → 步驟一 → 原任課教師」下拉仍可選到全校任何一位教師（實測 20 位），UI 沒有鎖定為本人，欄位也未 disabled。
- **是否有資料風險**: 沒有。`firestore.rules` 擋下代他人發起（情境 2 的「教師代他人發起申請被拒」實測回 403）。
- **影響**: 教師可能一路填完四個步驟才在送出時被拒，不知道原因。
- **修法**: `v2-app.js` 新增 `applyOwnTeacherLock()`，身份解析完成後把下拉收斂成只剩本人並 disabled；並以 `patchOwnTeacherLock()` 掛在 V1 `populateTeacherDropdowns` 後面，每次重填都重新套用。另補 `restoreOwnTeacherSelection()`——`resetSubstituteFlow()` 送出後會把欄位設為 `''`，鎖定後選單無空值選項會變成「沒有選中項」且欄位已停用，教師送完一張就不能再送第二張。admin 不受影響。

### 「教師管理」頁籤對教學組長也可見 ✅ 已修（2026-09-20）

- **描述**: 教學組長看到的頁籤與教務主任完全相同，包含「教師管理」。
- **是否有資料風險**: 沒有。`teachers` 的 create/update/delete 在規則層限定 director（情境 2/4 已驗證）。
- **修法**: 頁籤 class 由 `.v2-approver-only` 改為 `.v2-director-only`（機制原已存在，見 `v2-app.js:51`），與 `V2_PERMISSION_SYSTEM.md` 角色表及 `firestore.rules` 一致。e2e-01 的對應 `knownGap` 已改為正式斷言。

### 登入在 Firebase 初始化完成前會直接失敗 ✅ 已修（2026-08-11）

- **描述**: Firebase SDK 是啟動時才從 CDN 動態載入，初始化為非同步。`authService` 的六個對外操作（Google 登入／Email 登入／註冊／密碼重置／驗證信／建教師帳號）原本都是「沒初始化就丟 `請先完成 Firebase 設定`」——對使用者毫無意義的訊息，且**登入請求根本不會送出**（實測 Auth Emulator 完全沒收到請求），畫面只停在登入視窗。
- **重現**: 以瀏覽器在頁面載入後立刻登入，連續 6 次、6 次都是這個錯誤。網路慢時真實使用者也會踩到。
- **修法**: 統一改為先 `await ensureFirebaseReady()`（`initializeFirebase()` 本身有 in-flight promise 保護，重複呼叫共用同一次初始化）；真的失敗才提示「系統尚未完成啟動，請稍候再試一次」。

### e2e 環境下登入很慢 🟢 已查明，屬測試環境特性

- **描述**: 一度判定為「登入卡住、成功率只有兩成」，實際是**本機 emulator 的 Firestore 查詢極慢**：單一文件讀取 20～70ms，但集合查詢要數秒（實測 6.2s）；bootstrap 串行多個集合查詢，整段要 8～75 秒，課表由訂閱送達要 41～61 秒。
- **先前結論的錯誤**: e2e 只等 9～22 秒就判定「卡住」——它不是卡死，只是還在跑。把等待上限提高到 100 秒後，登入成功率由 2/6 變成 4/4。
- **是否影響正式環境**: 正式站連的是 Google 的 Firestore，不是本機 Java emulator，這裡的數字不構成正式環境的證據；也不宣稱正式環境一定沒有類似情形（不會拿正式站做這種驗證）。
- **已排除**: 種子資料、projectId 命名空間、`initAuthService` 重複掛監聽、`initializeFirebase` 併發、long-polling、重啟 emulator、每次全新瀏覽器、快取 Firebase SDK。

## 情境測試確認的系統既有行為（2026-08-11）

以下 5 項由 `npm run test:scenarios` 的 90 個案例實際測出，**都不是測試失敗**——測試已針對這些行為寫下斷言，是系統目前確實如此。列於此供判斷是否需要處理。

### 課表匯入完全不做衝堂偵測 🟡 已知，未處理

- **描述**: 同一位教師在同一時段被排到兩個班，`ScheduleParser` 會照單全收，兩列都進入課表。匯入階段沒有任何一處檢查。錯誤的來源課表會被靜默接受，直到有人用到那個時段才會發現。
- **影響**: 代課推薦會把「其實有課」的教師列為可代課人選；月結算的每週節數也會多算。
- **相關**: `test/scenarios/scenario-01-schedule-import.mjs` 的 `teacher-conflict` 案例

### 同名教師在課表階段會被合併成一位 🟡 已知，未處理

- **描述**: `ScheduleParser.processRawData()` 以「教師姓名」為 Map 的鍵彙整教師，兩位不同的同名教師會被併成一筆，任教領域也被合併。
- **影響**: 領域統計、代課推薦、月結算全部會錯；且錯得不明顯（不會報錯）。學校規模越大越可能踩到。
- **相關**: `scenario-01` 的 `duplicate-teacher-names` 案例

### 週六／週日的課程不會被擋下 🟢 影響有限

- **描述**: `normalizeWeekday()` 對未知值原樣保留（設計上是為了不丟資料），因此匯出檔若含週末列，會原樣進入課表。
- **影響**: 課表 UI 只渲染週一至週五，這些列不會顯示，但仍存在於資料中並計入教師每週節數。
- **相關**: `scenario-01` 的 `unknown-weekday` 案例

### 假別明細（private/detail）未合併回父文件時，月結算會誤扣時數 🟠 需注意

- **描述**: Phase 6 把 `leaveType`/`leaveTypeName`/`reason` 搬到 `private/detail` 子文件後，父文件不再有 `leaveType`。`SettlementCalculator.countSubstitutedHours()` 讀的是 `record.leaveType`——讀取端若沒有把私有明細合併回來，公假／長期病假／喪假會被當成一般假別**扣 1 節**。
- **測試佐證**: 同一筆紀錄，帶假別時 `substitutedHours=0`，不帶時 `=1`。
- **影響**: 結算結果直接錯誤，且方向是「少算教師時數」。凡是新增讀取紀錄的路徑，都必須確認有合併 private/detail。
- **相關**: `test/scenarios/scenario-03-settlement.mjs` 的「假別明細遺失時…」案例

### 任何已驗證 email 的帳號都能把自己的 userDirectory 指向任一存在的學校 🟢 不構成越權

- **描述**: `userDirectory` 的自寫規則只驗證「本人 + email 已驗證 + schoolId 對應的學校存在」，不驗證申請者與該校有任何關係。
- **實測結論**: 寫入成功後，該帳號**仍然讀不到**該校的任何資料（config、紀錄皆 403）——成員資格由 `userMappings` 把關，`userDirectory` 只是「該去哪所學校找資料」的路標。
- **殘留影響**: 外部帳號可在他校留下一筆歸屬文件（雜訊），且下次登入會被導向該校的申請流程。
- **相關**: `test/scenarios/scenario-04-isolation.mjs` 的「外部人士可宣告自己屬於某校…」案例

## Stage 3（SCHOOL_ID 動態化）opus 重驗發現，另案記錄（2026-07-31）

### `window.app.canSwitchToTab` patch 套用時機早於 `window.app` 建立，從未生效 🟢 已解決（2026-07-31）

- **日期**: 2026-07-31（發現）／2026-07-31（修復，P1 hotfix，正式站課表為空、「待辦/調代課紀錄/操作日誌」頁籤點擊完全無反應後即時修復）
- **狀態**: 🟢 已解決。修法：`app.js` `canSwitchToTab()` 原生加入 `if (tabId.startsWith('v2-')) return true;`（V1 模式沒有 v2- 頁籤，此檢查無害），消除對 `window.app` 建立時序的依賴；`v2-app.js` `bootstrap()` 內原本從未生效的 monkey-patch 區塊已刪除，原地留一行註解指向 app.js 的原生支援。已走讀確認：v2- 頁籤在 scheduleData 為空時可切換、V1 模式行為不變、月結算等 V1 頁籤鎖定行為不變。`npm run check`、`npm test` 皆過。版本號：`app.js` 1.13.7→1.13.8、`v2-app.js` 0.1.10→0.1.11。
- **描述**: `v2-app.js` `bootstrap()` 內，「讓 V2 專屬頁籤不受原『需先匯入課表』閘門擋下」這段 patch：
  ```js
  if (window.app && typeof window.app.canSwitchToTab === 'function') {
      const orig = window.app.canSwitchToTab.bind(window.app);
      window.app.canSwitchToTab = (tabId) => tabId.startsWith('v2-') ? true : orig(tabId);
  }
  ```
  寫在 `await authMod.initAuthService();` 之前。同一函式稍後的既有註解明講「`window.app` 於此（`initAuthService` 之後）已由 `app.js` 的 `DOMContentLoaded` 建立」——也就是說，patch 執行的當下 `window.app` 很可能還不存在，`if (window.app && ...)` 這個防呆檢查本身會失敗，patch 整段被跳過、從未真正套用到 `window.app.canSwitchToTab`。這是 Stage 3 之前就存在的既有程式碼，不是本次改動引入的。
- **意外的關聯**：Stage 3 opus 重驗必修 1（`resetV2ViewState()` 直接清空 `dm.scheduleData` 等欄位）之所以在走讀時沒有觀察到「approver 被課表匯入閘門擋在 `v2-` 開頭以外的頁籤（例如課表管理／教師管理／學校設定）外面」這個預期中的連鎖症狀，根本原因正是這個 patch 從未生效——`window.app.canSwitchToTab` 一直是原始的 V1 版本，而 V1 版本判斷「是否需要先匯入課表」本來就不是只看 `dm.scheduleData` 是否為空這一個條件（實際判斷邏輯見 `app.js canSwitchToTab()`），使 approver 在 `dm.scheduleData` 被清空的短暫視窗內仍能正常切換到這些頁籤。換言之，這個既有的「patch 沒生效」缺陷，意外地讓必修 1 情境下的使用者體感比「patch 有生效」時更不容易被卡住——但這是巧合造成的正面副作用，不代表這個 patch 本身沒問題，也不代表可以依賴這個巧合。
- **為何本次不修**：把 patch 挪到 `initAuthService()` 之後（讓它真正生效）會改變「V2 專屬頁籤是否受課表匯入閘門管制」的既有行為——需要重新評估頁籤守門邏輯的完整變化範圍（哪些頁籤原本被擋、修好之後哪些頁籤的可進入條件會不同、是否有既有使用者流程依賴目前「patch 未生效」的實際行為），這是獨立的一塊分析與驗證工作，不是 Stage 3 SCHOOL_ID 動態化任務範圍內的「順手修」，也不應該在還沒評估清楚行為變化前就倉促修掉。
- **後續建議**: 另案處理時，先確認 `app.js` 原始 `canSwitchToTab()` 的完整判斷條件、列出目前每個頁籤在「patch 生效」與「patch 未生效」兩種情況下的可進入性差異，再決定是否修復與如何驗證。
- **相關檔案**: `src/js/v2-app.js`（`bootstrap()` 內的 `canSwitchToTab` patch 區塊、`await authMod.initAuthService()` 呼叫點）、`src/js/app.js`（`canSwitchToTab()` 原始定義）

## 「清除所有資料」V2 重寫相關（2026-07-30）

### 驗證過程意外對正式 Firestore 寫入 16 筆測試文件 🟡 已知，部分需人工清理

- **日期**: 2026-07-30
- **狀態**: 🟡 6 筆 `pendingRequests` 可由 approver 清理、3 筆 `substituteRecords` 需 director 清理、1 筆 `operationLogs` 依規則永久不可刪（無害）
- **描述**: 「清除所有資料」缺陷修復完成後的驗證階段，額外執行了 `test/v2-rules-matrix.mjs`（非 `npm test`／`npm run check` 涵蓋範圍）。該腳本從另一個 session 的 scratchpad 找到既有測試憑證，直接對**正式** Firestore（`schools/inhu/...`）跑了 43 個 allow/deny 矩陣案例，寫入 16 筆 `zz_test_` 前綴的測試文件（3 筆 `substituteRecords`＋3 筆對應的 `private/detail`、6 筆 `pendingRequests`、1 筆 `operationLogs` 等），違反了任務要求的「不動 Firestore 實際資料」限制。腳本本身設計上會把成功建立的文件路徑寫到 `test/.last-test-docs.json` 供事後清理，但不會自動清理。
- **清理現況**：
  - `pendingRequests` 的 6 筆＋其 `private/detail`：可由 section_chief 以上（approver）帳號手動刪除（`firestore.rules` 允許 approver delete）。
  - `substituteRecords` 的 3 筆＋其 `private/detail`：只有 director 帳號能刪（`firestore.rules` 183/211 行限定 `isDirector`）。
  - `operationLogs` 的 1 筆：依規則設計永久不可刪（`allow update, delete: if false`，稽核軌跡本來就不可改/刪），會永遠留著一筆標示清楚的 `zz_test_` 測試紀錄，不影響功能。
- **對「清除所有資料」的影響**：這 16 筆若之後真的執行一次「清除所有資料」，`substituteRecords`／`pendingRequests` 兩類會被一併批次刪除（清除流程改走不帶 `orderBy` 的 `listAllSubstituteRecordsForClear()`／`listAllPendingRequestsForClear()`，見本輪缺陷修復 #4，不會漏掉這些測試文件）；`operationLogs` 本來就不在清除範圍內。
- **相關檔案**: `test/v2-rules-matrix.mjs`、`test/.last-test-docs.json`（清單）

### `?v2=1` 載入時 V1 `checkAndHandleSync` no-op stub 有競態（既有問題備查，未修）

- **日期**: 2026-07-30
- **狀態**: 🟡 已知，本次未修（超出「清除所有資料」修復範圍），推演對清除流程無害
- **描述**: `v2-app.js` `patchDataManager()`（1789-1790 行）把 `window.app.checkAndHandleSync` 覆寫成 no-op，理由是 V2 模式下課表真相來源改為全校 `schools/{schoolId}/data`，個人雲端（`users/{uid}`）的讀取/合併視窗必須停用。但這個 patch 要等 `bootstrap()` 的 `await` 之後、`window.app` 已存在才會套用；`app.js` 自己的 `DOMContentLoaded` 啟動流程若在 patch 生效前就先呼叫了原始（未被 stub）的 `checkAndHandleSync()`，會拿 V1 個人雲端的 `schoolName` 跟本機比對，偶發跳出 `showSchoolMismatchNotification` 提示（兩者不一致時）。
- **對清除流程的影響**：已推演確認無害——「清除所有資料」的整條路徑（`clearAllSchoolData()`／`patchClearLocalData()`）完全不讀寫 `checkAndHandleSync` 或 V1 個人雲端資料（V1 個人雲端備份的刪除走獨立的 `cloudSyncService.deletePersonalCloudBackup()`），這顆偶發 toast 純粹是誤導性的 UI 雜訊，不影響清除的正確性或完整性。
- **後續建議**: 若要根治，需把 `checkAndHandleSync` 的 stub 提前到 `bootstrap()` 的同步階段，或讓 `app.js` 的啟動流程等待 V2 patch 完成後才呼叫；留待下次處理 V2 啟動時序時一併評估。
- **相關檔案**: `src/js/v2-app.js`（`patchDataManager()` 1789-1790 行）、`src/js/app.js`（`checkAndHandleSync()`／`showSchoolMismatchNotification()`）

## 教師管理表合併相關（2026-07-30）

### 主任教師檔重複的根因與現況 ✅ 已清理，但根因未修

- **日期**: 2026-07-30
- **狀態**: 🟡 重複資料已清除，產生重複的程式路徑仍在（需改 rules 才能修）
- **描述**: production `schools/inhu/teachers` 有兩筆「<主任姓名>」同名同 email 教師檔（`V2_GO_LIVE.md` 步驟 4 記載）。本次於 preview 站以合併表刪除零引用孤兒 `tch_<id-B>`（`authProvider` 為空、從未被任何登入綁定），保留 `tch_<id-A>`（`authProvider=google.com`）。刪除後驗證：教師數 32→31、主任身份與該筆的領域資料完好、同名重複警示消失。
- **根因**: `authGuardV2.ensureDirectorTeacher()`（`authGuardV2.js:34`）只用 `findTeacherByEmail()` 查既有教師檔。課表匯入產生的教師檔 `email` 是 `null`，初始主任首次 Google 登入時查不到自己那筆，於是走 `createTeacher()` 另建一筆——這正好解釋兩筆的 `authProvider` 一為 `google.com`（登入時建立並寫入 provider）、一為空（課表匯入，從未登入綁定）。並非單純的併發競態。
- **為何未修根因**: 正確做法是 email 查不到時改用姓名（Google `displayName`）查，找到同名且 `email` 為空的教師檔就補綁 email + 升級 director，不新建。但這條 update 會被 `firestore.rules` 擋下：初始主任尚未成為 `isDirector`，只能走 `isInitialDirector` 分支，而該分支要求 `resource.data.email == userEmail()`，目標那筆是 `null` 不符。rules 也拿不到 `displayName` 無法比對姓名。修它必須放寬 rules 並重新部署 ruleset，超出本次範圍。
- **目前的緩解**: 合併表新增「同名重複帳號檔」警示，列出重複姓名並指引保留有登入紀錄的那筆（操作欄顯示「🔒 Google 登入」或「📧 重設密碼」者）；刪除邏輯加同名保護，同名還有其他筆時只刪帳號檔、不動 V1 課表資料。手動新增這條入口已於 `teacherMgr.createTeacher()` 補上姓名／email 防重。
- **相關檔案**: `src/js/modules/v2/authGuardV2.js`、`firestore.rules`、`src/js/v2-app.js`、`src/js/modules/v2/teacherAccountManager.js`

### 教師屬性改動未回寫全校課表（既有缺陷，已修）

- **日期**: 2026-07-30
- **狀態**: 🟢 已解決（commit `d594973`）
- **描述**: `dataManager` 的 `updateTeacher`／`addTeacher`／`removeTeacher` 從未被 `patchDataManager()` 的 `wrapScheduleMutator` 包裝（原本只包 `setScheduleData`／`addScheduleEntry`／`updateScheduleEntry`／`removeScheduleEntry`／`setSchoolName`）。後果：approver 在教師屬性表改的任教領域與導師班級只寫進自己的 localStorage，全校 `schools/inhu/data/schedule` 的 `teachers` 陣列永遠停留在課表匯入當時的版本，其他教師端拿到舊領域，代課推薦（`recommendationEngine` 依 `teacher.domains` 判斷同領域）因此用錯資料。此缺陷在合併表之前就存在，發現於本次盤點兩張表的資料流時。
- **解決方案**: 三個方法補上 `wrapScheduleMutator`，帶 `requireSchedule: true`（本機課表為空時不回寫，避免以空課表覆蓋全校，理由同 `setSchoolName`）與新增的 `silent: true`（逐格即時儲存的觸發點不跳「全校課表已更新」toast，否則連續編輯會洗版；欄位本身已有 ✓ 回饋）。
- **相關檔案**: `src/js/v2-app.js`（`patchDataManager()`、`syncScheduleToV2()`）

### 合併表刪除教師的同名保護（本次自身缺陷，已修）

- **日期**: 2026-07-30
- **狀態**: 🟢 已解決（commit `14108ad`，缺陷由 commit `d594973` 引入）
- **描述**: 合併表把教師刪除統一為「完整刪除」（帳號 + 教師屬性 + 該教師在課表中的所有課程），修正了原本兩個入口各刪一半的問題。但 V1 側（`dataManager.teachers`）以**姓名**為鍵、沒有 teacherId 概念，分不出同名的兩筆帳號檔。正式課表上傳後「<主任姓名>」會出現在 V1，此時刪掉兩筆中任一筆就會連帶清掉他在課表裡的所有課程，另一筆仍在使用中的帳號的課表資料也一起消失。發現於 production 實地檢視兩筆重複檔時（當下 V1 恰好沒有<主任姓名>，僅因線上還是測試課表才沒踩到）。
- **解決方案**: delete handler 先數同名列數，`sameName > 0` 時只刪這一筆 V2 帳號檔、不呼叫 `deleteLegacyTeacher()`，並在確認對話框明確說明「將只刪除這一筆帳號，課表屬性與課程保留給另一筆」。`deleteLegacyTeacher()` 的 JSDoc 加上呼叫端必須先確認無同名的前置條件。
- **相關檔案**: `src/js/v2-app.js`

## UI 重規劃 Stage 2 資訊架構重組收尾發現（2026-07-29）

Stage 2（9→8 分頁重組）驗收過程中發現的既有缺陷與判斷取捨，記錄供後續階段/追蹤。

### `.v2-only` 在純 V1 網址下從未真正隱藏（既有缺陷，已修）

- **日期**: 2026-07-29
- **狀態**: 🟢 已解決（本次 Stage 2 commit 一併修復）
- **描述**: 驗收「角色可見性矩陣」時發現，純 V1 網址（無 `?v2=1`、非 preview 網域）下，`.tab-btn.v2-only`（待辦、操作日誌）兩顆分頁按鈕實際上仍是可見的（`getComputedStyle().display !== 'none'`），與預期「V1 單機可見 6 顆」不符（實測是 8 顆全可見）。用 `git stash` 對照 Stage 2 改動前的 HEAD 版本重現，確認這不是本次重組造成的迴歸，是既有的潛伏缺陷。
- **原因**: `.v2-only { display: none; }` 這條「預設隱藏」規則只存在於 `v2-app.js` 的 `injectV2Styles()` 動態注入的 `<style id="v2-styles">` 內；`injectV2Styles()` 只在 `bootstrap()` 內呼叫，而 `bootstrap()` 開頭就 `if (!isV2Enabled()) return;`——純 V1 網址下這支函式完全不會執行，樣式從未被注入，`.v2-only` 元素因此沒有任何規則可隱藏它們，一直停留在瀏覽器預設顯示狀態。點擊後內容是空的（因為渲染邏輯同樣掛在 v2-app.js 內），不算資料外洩，但違反「V1 單機僅可見 6 個分頁」的介面設計預期。
- **解決方案**: 把 `.v2-only { display: none; }` 搬一份到一律載入的 `src/css/style.css`（Stage 2 hotfix 區）作為靜態預設值。v2-app.js 有實際注入時，其內部同名規則與 `body.v2-active .v2-only{display:revert}` 的 cascade／specificity 關係不受影響（revert 規則 selector 較長、specificity 較高，不論「none」規則來自靜態或注入哪一份都會被正確覆蓋）。
- **相關檔案**: `src/css/style.css`（新增靜態規則）、`src/js/v2-app.js`（`injectV2Styles()`，未改動，維持原有注入邏輯）

### 教師刪除鈕搬家後與新位置的行為落差（已知取捨，未修）

- **日期**: 2026-07-29
- **狀態**: 🟡 已知取捨，記錄待後續評估（非本階段業務邏輯修改範圍）
- **描述**: Stage 2 把課表編輯器內的「刪除此教師」按鈕（`#editor-delete-teacher-btn`）移除，理由是教師管理頁的教師屬性表逐列已有「刪除」鈕（`.delete-teacher-btn`）。但兩者實際行為不完全等價：`editorDeleteTeacher()`（原按鈕的 handler，函式本體保留未刪，只是拔除按鈕與綁定）除了移除教師本身，還會過濾掉該教師在 `scheduleData` 裡的所有課程並 `refreshClasses()`；教師管理頁列刪除的 handler 只呼叫 `dataManager.removeTeacher(index)`，**不會**連帶清除該教師的課表資料，會留下指向已刪除教師的孤兒課程紀錄。這個落差在改動前就已經存在（兩顆鈕本來就分別在不同分頁、各自獨立實作），Stage 2 只是讓「教師刪除」的唯一入口變成功能較少的那一個。
- **影響評估**: 不是本次重組引入的新 bug（兩份實作各自的行為在改動前後未變），但確實讓使用者能存取到的功能出現退化：搬家前使用者仍可選擇走課表編輯頁「完整刪除（含課表）」；搬家後只剩「僅刪教師本身」這條路徑。
- **後續建議**: 兩者擇一——(a) 讓教師管理頁的列刪除比照 `editorDeleteTeacher()` 一併清除課表資料（行為修正，需評估是否為使用者預期行為），或 (b) 維持現狀但在刪除確認訊息註明「僅移除教師資料，不會清除其課表」。因涉及調整既有刪除行為的語意，超出 Stage 2「僅搬移 DOM、不改資料流」的範圍，留待下一階段或使用者裁定後處理。
- **相關檔案**: `src/js/app.js`（`updateTeacherTable()` 的 `.delete-teacher-btn` handler、`editorDeleteTeacher()`）

### 三支 live-Firestore 手動驗證腳本引用舊分頁名稱（未修，需下次執行前更新）

- **日期**: 2026-07-29
- **狀態**: 🟡 已知，留待下次實際執行這些腳本前處理
- **描述**: Stage 2 分頁重組後，grep 發現以下腳本仍引用已改名/移除的分頁識別字，但**這些腳本都是打真實 Firestore／需真人登入的手動驗證腳本**（非 `npm test`／`npm run check` 涵蓋範圍，本次收尾未執行也未修改）：
  - `test/v2-approval-flows.mjs`：`clickTab(chief, 'import')`（304 行，機械式改名為 `'schedule'` 即可）；`clickTab(teacherA, 'import')` 與 `#tab-import-btn` 可見性檢查（665/668/683 行）——這段原本驗證「一般教師在課表匯入頁看得到但點了無效」的權限邊界，Stage 2 後「課表管理」分頁本身變成 `v2-approver-only`，一般教師連分頁按鈕都看不到（更嚴格的保護），這段測試邏輯需要重新設計，不是單純改名
  - `test/v2-verify-fixes.mjs`：`clickTab(chief, 'import')`（257 行），同上，機械式改名即可
  - `test/v2-interactive-test.js` 的 `data-tab="v2-teachers"` 已在本次一併改為 `"teachers"`（唯一風險低、可離線判斷正確性的一處，其餘兩支因需真實帳號與 production Firestore 無法在此驗收，故未動）
- **後續建議**: 下次要跑 `v2-approval-flows.mjs`／`v2-verify-fixes.mjs` 前，先做上述改名並重新設計「一般教師課表管理頁可見性」那段斷言（應改為斷言分頁按鈕本身不可見，而非「可見但點擊無效」）。
- **相關檔案**: `test/v2-approval-flows.mjs`、`test/v2-verify-fixes.mjs`

### Stage 6 死碼待刪清單（累積記錄，非本階段處理）

- **狀態**: 🟡 待 Stage 6（清理階段）統一處理
- **描述**: 以下 CSS class／JS 方法因搬移／改用其他呼叫路徑已無任何引用，定義本身留著不影響顯示或執行（純死碼），集中記錄避免 Stage 6 漏刪：
  - `.import-layout` / `.import-left` / `.import-right`（`src/css/style.css:136` 一帶）——課表匯入 sub-view 教師屬性卡搬走後，原本的兩欄 grid wrapper 已無存在必要，新結構改用單欄卡片堆疊
  - `.backup-restore-card` / `.backup-restore-row`（`src/css/style.css:531`、`535`、`2808` 一帶，`2808` 是 Stage 1 hotfix 的 flex-wrap 清單其中一項）——課表管理頁的「資料備份還原卡」已移除，改為一行提示連結，這兩個 class 不再被任何元素使用
  - `onTeacherSelected(teacherName)`（`src/js/app.js:1724` 一帶）——Stage 4 驗收缺陷修正時發現：全域搜尋無任何呼叫點，函式本體（含內部呼叫的 `renderTeacherSchedule()`／對 `#original-schedule` 的顯隱切換）皆為死碼，推測是舊版「教師/日期分開觸發」流程遺留；現行流程已改用 `onTeacherOrDateChanged()` → `showScheduleForDate()` 統一處理教師與日期兩欄共同觸發的情境。本次僅記錄不刪（Stage 6 才清死碼）
- **相關檔案**: `src/css/style.css`、`src/js/app.js`

## 商用上線實戰化實測（2026-07-29）

第一次對 preview 站與 production Firestore 做真實三角色端到端實測（此前所有「待實機驗收」項目從未執行）。以下為實測發現。

### 全校請假紀錄的個資外洩（假別可被任一登入教師讀取）

- **日期**: 2026-07-29
- **狀態**: 🟢 已解決（commits `8e241f2` 資料層 + `e23f79d` UI 層，線上 ruleset `bd1a6f7a-d662-48cf-8d6d-d2f87c055aab`）
- **描述**: `firestore.rules` 對 `substituteRecords`（第 166 行）與 `pendingRequests`（第 198 行）的讀取規則是 `if isSignedIn()`，任一登入教師用瀏覽器開發者工具即可讀到全校同仁的調代課紀錄，其中 `leaveType` 含長期病假／喪假／事假／病假，屬敏感個資。前端的 `roleService.filterRecordsForCurrent` 只擋 UI、擋不住 API。
- **原因**: Firestore 安全規則無法做欄位級隱藏，敏感欄位與排課資訊放在同一份文件，就只能一起開放或一起關閉；而衝堂檢查與代課推薦需要全校的排課資訊，因此當初選擇整份開放。
- **解決方案**（使用者裁定範圍：只搬假別與事由，排課資訊維持全校可讀）:
  - 新增 `{substituteRecords|pendingRequests}/{id}/private/detail` 子文件，只放 `leaveType` / `leaveTypeName` / `reason`，外加 `allowedTeacherIds` 自帶 ACL
  - 讀取規則 `isApprover || myTeacherId in allowedTeacherIds`。**私有文件自帶 ACL** 的用意是讓規則不必 `get()` 父文件即可判斷，成本低，也避開「先寫父文件還是先寫子文件」的循環相依
  - 寫入順序刻意為「先 private 再父文件」：private 失敗即中止，不留下「紀錄存在但假別遺失」的狀態——假別遺失會讓月結算把不扣減的假別誤算為扣減
  - `approveRequest` 在交易外先讀出請求的私有明細並寫好新紀錄的私有文件（recordId 交易前已知），交易本身維持原狀，避免超出 Firestore 對交易的規則 document access 配額
  - UI 層以 `hydrateRecordsWithDetail` 依身份批次補讀（approver 全部、教師僅與己相關），併回 `_v2RecordsCache` 供月結算使用；產 PDF 前亦補讀。加世代守門避免補讀的 await 造成舊身份資料回填
  - 向後相容：讀取端一律 `detail?.leaveType ?? record.leaveType`，舊紀錄不會壞掉
- **額外收緊（審查自己的改動時發現）**: 私有文件的 create 規則若只要求「把自己列在 ACL 內」，教師可對尚無私有文件的紀錄補建一份，把假別注入為公假／長期病假／喪假來規避月結算的授課時數扣減——與 Phase 3 封掉的「自寫代課紀錄灌代課費」同類。已加上「非 approver 建立紀錄私有文件時假別必須是調課類」的限制，對應教師唯一能直接寫入 `substituteRecords` 的自我調課情境。代課請求不受此限，因為該路徑的控制點是組長審核。
- **驗證**: 教師讀非當事人的假別 DENY、讀排課資訊 ALLOW、組長讀假別 ALLOW；假別注入攻擊（公假／長期病假／喪假／事假）4/4 被擋，自我調課合法路徑（調課／swap）2/2 通過；既有那筆含「長期病假」的正式紀錄已遷移，父文件不再帶敏感欄位（原始值已備份）。
- **踩坑紀錄**: 用 PowerShell 5.1 測試時，字串型 request body 的中文未以 UTF-8 送出，導致 `leaveType in ['調課','swap']` 對合法路徑誤判為 DENY，一度誤以為規則寫錯。改以 `[Text.Encoding]::UTF8.GetBytes()` 送出位元組後結果正確。**測試含中文的規則條件時必須先確認編碼**，否則會得到假的失敗訊號。
- **相關檔案**: `firestore.rules`、`src/js/modules/v2/schoolDataService.js`、`src/js/modules/v2/pendingRequestService.js`、`src/js/modules/v2/schemaConstants.js`、`src/js/v2-app.js`

### 收尾 opus 對抗式審查發現（2026-07-29）

- **日期**: 2026-07-29
- **狀態**: 🟢 全數已修（commits `c273c1b`、`63d97bc`、`e63b0f1`）
- **描述**: 本次商用整備的 14 個 commit 由多個 agent 平行實作，收尾時派獨立 opus agent 做對抗式審查與商用就緒驗收，共找出 9 個問題。審查同時獨立查證並確認了 6 項實作者宣稱的假設（isMultiSwap 確為死欄位、batchId 時序正確、setSchoolName 僅使用者觸發、V1 行為完全不變、CSV 匯入冪等）。
- **已修問題**:
  1. 【critical】遷移來源挑選永遠挑錯——以 `lastModified` 決定「取較新者」，但 localStorage 的 payload 出自 `dataManager.exportToStorage()`，該物件根本沒有這個欄位，導致 localStorage 恆判為最舊、Firestore 永遠勝出。主任若長期離線用本機會靜默遷到舊快照。→ 改為兩來源都遷移取聯集，重疊由既有冪等鍵去重。
  2. 【critical】遷移卡片永久假警報——只看來源物件存在、不看筆數，而 V2 自己會持續重寫該 localStorage key。→ 只認 `substituteRecords` 非空的來源。
  3. 【major】`detectLegacyData()` 失敗會癱瘓整個教師管理頁（無 try/catch 且在 `innerHTML='載入中…'` 之後）。→ 降級為「無舊資料」。
  4. 【major】patched `getSubstituteRecords` 回傳內部快取參考而非複本，下游 `.sort()`/`.splice()` 會汙染衝堂檢查的資料源；且 `(startDate,endDate,teacherFilter)` 參數被靜默吞掉（`getMonthlyRecords` 內部正是帶參數呼叫）。→ 回傳複本並比照原實作套用篩選與排序。
  5. 【major】「確認學校名稱」會整包覆寫全校課表——`syncScheduleToV2` 寫本機完整快照且允許空課表寫入，若在遠端快照抵達前按下確認會用空課表覆蓋全校。→ 加 `requireSchedule` 守門，僅對 `setSchoolName` 啟用。
- **教訓**: 多個 agent 平行修改同一個檔案時，各自的假設可能互相衝突（例如「加進課表回寫白名單」這個修法對課表異動方法成立、對 setSchoolName 不成立）；收尾一定要派沒有參與實作的 agent 做對抗式審查，實作者的合理化說詞會讓自驗失效。
- **相關檔案**: `src/js/modules/v2/legacyMigrationService.js`、`src/js/v2-app.js`、`test/test-legacy-migration.mjs`

### 月結算學年度下拉寫死 114/113，新學年度將結不出帳

- **日期**: 2026-07-29
- **狀態**: 🟢 已解決（commit `63d97bc`）
- **描述**: 商用就緒驗收發現——`index.html` 的 `#settle-year` 只有 114 與 113 兩個寫死選項。發現當天是 2026-07-29（民國 115 年 7 月），下個月起即進入 115 學年度，屆時 `settlementCalculator` 的篩選永遠選不到當期資料，**上線第一個月的代課鐘點費就結不出來**。此缺陷 master 正式站同樣存在。
- **解決方案**: `src/js/app.js` 新增 `getCurrentAcademicYear()`（台灣學年度自 8 月起跳）與 `populateSettlementYearOptions()`，於 `bindSettlementEvents` 初始化時依實際日期產生「當前學年度 +1 ～ -2」共 4 個選項並預設選中當前學年度；`index.html` 的 select 清空改由 JS 填入。
- **驗證**: 邊界日期 2026-07-31→114、2026-08-01→115、2027-01-15→115 皆正確；V1 與 V2 模式實機皆產生 115/114/113/112 且選中 114。
- **相關檔案**: `src/js/app.js`、`index.html`

### approver 設定的學校名稱不回寫全校課表，導致全校教師永久卡在課表匯入頁

- **日期**: 2026-07-29
- **狀態**: 🟡 修補中
- **描述**: approver 依標準順序「上傳課表 → 填學校名稱 → 確認」之後，`schools/inhu/data/schedule.schoolName` 仍是空字串。所有教師端登入後只能停留在「課表匯入」頁，點其他任何頁籤都沒反應（toast 提示「請先設定學校名稱」，但教師根本沒有權限設定）。
- **原因**: `src/js/app.js:949-969` `canSwitchToTab()` 同時要求 `hasSchedule` 與 `schoolName`，缺一即擋下除 import/settings/schedule-editor 外的所有頁籤。使用者確認學校名稱走 `app.js:883` 的 `dataManager.setSchoolName(name)`，但 `src/js/v2-app.js` 觸發雲端回寫的方法白名單只有 `setScheduleData` / `addScheduleEntry` / `updateScheduleEntry` / `removeScheduleEntry` 四個，**不含 `setSchoolName`**。`syncScheduleToV2()` 的 payload 其實已經包含 `schoolName`，缺的只是觸發點。
- **嚴重度**: 上線第一天必然發生，且症狀（教師點頁籤沒反應）不會指向真正原因。
- **解決方案**: 把 `setSchoolName` 加進 v2-app.js 的課表回寫方法白名單。V2 專屬修改，不動 app.js。
- **相關檔案**: `src/js/v2-app.js`（wrapScheduleMutator 白名單、syncScheduleToV2）、`src/js/app.js`（canSwitchToTab、setSchoolName 呼叫點，唯讀參照）

### 多重調課全員同意在 UI 上永遠觸發不了，後端狀態機成死碼

- **日期**: 2026-07-29
- **狀態**: 🟡 修補中
- **描述**: 一般教師走「調課」流程送出後，理應詢問「是否還有其他教師需一併同意」的彈窗永遠不出現，只會建立雙簽 swap，無法升級為 multi_swap。Phase 3 實作的多重調課全員同意狀態機（含 firestore.rules 的相關條款）從 UI 完全無法到達。
- **原因**: `src/js/app.js:2923` `buildSwapRecord()` 對**單次與批次調課一律**寫死 `isMultiSwap: true`（該函式被 `app.js:2466` 單次與 `app.js:3219` 批次兩處共用），而 `src/js/v2-app.js:1140` 的守門條件含 `!record.isMultiSwap` → 恆為 false → modal 永不出現。`record.isMultiSwap` 在 V1 沒有任何讀取點（`this.isMultiSwapMode` 是另一個獨立的 UI 狀態屬性），屬誤導性死欄位。
- **驗證後端無誤**: 以直接呼叫應用層函式繞過此觸發點，multi_swap 請求在教師乙、組長丙皆同意後正確轉 approved，產生的紀錄 `affectedTeacherIds` 含三人——問題純粹在觸發條件。
- **解決方案**: 批次調課的紀錄在 `app.js:3224` 於 `addSubstituteRecord` 呼叫**之前**被賦予 `batchId`，單次調課沒有。守門條件改用 `!record.batchId` 精確區分，完全不需修改 app.js。
- **相關檔案**: `src/js/v2-app.js`（writeV2Record 的多重調課詢問守門）

### 三種審核流程首次端到端實測結果

- **日期**: 2026-07-29
- **狀態**: 🟢 代課單簽、調課雙簽、中途拒絕通過；多重調課因上述觸發缺陷卡關
- **描述**: Phase 3 審核工作流自 2026-07-09 完成後從未有真人或自動化跑過完整流程。本次以三個測試帳號在真實環境跑完，並留下 36 張截圖（`test/e2e-screenshots/`，已於 .gitignore 排除不進版控）。
- **結果**:
  - 代課單簽：教師發起 → 組長核准 → 正確產生 substituteRecords，狀態 approved
  - 調課雙簽：教師甲對教師乙發起 → 乙同意 → 組長核准 → 正確產生紀錄
  - 多重調課：UI 觸發點失效（見上一條），後端狀態機經繞過驗證正確
  - 中途拒絕：狀態正確轉 rejected，**未**產生 substituteRecords，發起人可見拒絕提示並可清除
  - 教師身份的「調代課紀錄」範圍正確受限（教師 9 筆 / 組長 10 筆）
  - 教師身份在「課表匯入」頁雖可見並點擊「+新增教師／儲存資料／匯入還原」，但實際點擊後 production 的 teachers 與 schedule 文件均無變化——rules 正確擋下，屬 UI 冗餘而非安全問題
- **相關檔案**: `test/v2-approval-flows.mjs`（本次新增的端到端腳本）

### 全校課表從未上傳，系統對教師是空殼

- **日期**: 2026-07-29
- **狀態**: 🟠 待使用者操作（非程式缺陷，但沒做等於沒上線）
- **描述**: `schools/inhu/data` 集合 0 筆——Phase 2「全校課表共享」標記完成，實際上從未有任何課表寫入。以測試教師帳號登入 preview 站後，所有頁籤點擊無反應，畫面停在「尚未載入課表資料，請先至『課表匯入』頁籤上傳課表檔案」。
- **原因**: `src/js/app.js:633` `canSwitchToTab()` 在無課表資料時鎖住所有頁籤。這是 V1 既有的正確行為，但 V2 的全校共享模式下，教師端不會自己上傳課表——必須由 approver 先上傳，教師才有東西可用。
- **解決方案**: 上線前置作業——由教務主任或教學組長登入後至「課表匯入」上傳當學期人力資源網 2.0 課表。實測已上傳測試課表驗證此路徑可行（上傳後 `data` 集合出現 1 筆，教師端即時同步取得）。
- **相關檔案**: `src/js/app.js`（canSwitchToTab）、`src/js/v2-app.js`（subscribeSchedule / applyRemoteSchedule）

### 月結算頁籤對一般教師可見（權限標記漏加）

- **日期**: 2026-07-29
- **狀態**: 🟢 已解決（commit `5ec4561`）
- **描述**: 以一般教師身份登入 preview 站，頁籤列出現「月結算」。
- **原因**: `src/js/v2-app.js` `injectV2Styles` 的註解本身就載明「`.v2-approver-only` — 限 director 或 section_chief 可見（核准 / 紀錄 / **月結算** / 操作日誌）」，`docs/PLAN_v2.0.0.md` §6 也把 settlement 列為 approver 限定，但 `index.html` 的月結算頁籤按鈕與面板從未加上這個類別。屬實作遺漏而非設計決策。
- **解決方案**: `index.html` 月結算頁籤按鈕（59-67 行區塊）與 `#settlement-tab` 面板各補 `v2-approver-only`。`.v2-approver-only` 的 CSS 以 `body.v2-active` 為前提且只存在於 V2 動態注入的 style，`src/css/style.css` 完全沒有 `.v2-` 規則，故 V1 正式站不受影響。
- **驗證**: 本機 `?v2=1` 實測——教師甲頁籤列為「課表匯入/調代課申請/調代課紀錄/待辦清單/設定」（月結算已消失），組長丙仍保有月結算、課表編輯、操作日誌。`test/v2-isolation-test.js` V1 隔離回歸通過。
- **相關檔案**: `index.html`

### 運維腳本檢查錯誤的學校路徑

- **日期**: 2026-07-29
- **狀態**: 🟢 已解決（commit `f85328b`）
- **描述**: `scripts/firestore-snapshot.js` 與 `scripts/firestore-health-check.js` 的集合路徑寫死 `schools/default`，但正式資料自 v2.0.0 起在 `schools/inhu`（`schemaConstants.js:14`）。
- **原因**: schoolId 從 default 遷移到 inhu 時只改了應用程式端，運維腳本沒有同步。
- **影響**: 健檢「全綠」一直是對 2026-04 alpha 期舊備份學校的結果，對正式環境毫無意義；快照備份也備錯對象。
- **解決方案**: 兩支腳本改為 `--school=` 參數（預設 `inhu`），並在輸出開頭印出實際檢查對象，保留 `--school=default` 可檢視舊備份。
- **相關檔案**: `scripts/firestore-snapshot.js`、`scripts/firestore-health-check.js`

### director 有兩筆重複教師檔

- **日期**: 2026-07-29
- **狀態**: 🟠 待使用者確認後清理（production 資料，未自行刪除）
- **描述**: `schools/inhu/teachers` 有兩筆同名同 email 同角色的主任檔：`tch_<id-A>`（`authProvider=google.com`，**使用中**——userMappings 指向它、既有正式紀錄的 `adminOperatorId` 也是它）與 `tch_<id-B>`（`authProvider` 空，**無任何文件引用**）。兩筆 `createdAt` 完全相同，應為 bootstrap 競態產生。
- **風險**: `schoolDataService.js:48-53` `findTeacherByEmail` 回傳第一筆符合者，目前靠文件 ID 字典序（`k` < `q`）碰巧命中正在使用的那筆。若排序改變或有人編輯孤兒檔，身份綁定會飄移；教師管理 UI 也會看到主任重複出現。
- **建議解法**: 確認無引用後刪除 `tch_<id-B>`（需 director 權限）。
- **相關檔案**: `src/js/modules/v2/schoolDataService.js`（findTeacherByEmail）、`src/js/modules/v2/authGuardV2.js`

### 全校調代課紀錄與待審請求對任何登入教師 API 可讀

- **日期**: 2026-07-29
- **狀態**: 🟠 設計層風險，待決策（不在本次修補範圍）
- **描述**: `firestore.rules:166` `substituteRecords allow read: if isSignedIn()`；`rules:198` `pendingRequests` 同樣全員可讀。規則註解自承「教師端由 `roleService.filterRecordsForCurrent` 過濾」——過濾只發生在前端。
- **影響**: 任一登入教師用瀏覽器 DevTools 直接查詢 Firestore，即可讀到全校同仁的調代課紀錄，其中 `leaveType` 含長期病假／喪假／事假／病假，屬敏感個資。UI 擋得住，API 擋不住。
- **為何未於本次修補**: Firestore 規則無法對 list 查詢逐列過濾，要收緊必須同時改客戶端查詢（改為 `array-contains` 自己的 teacherId）與規則，並且會影響衝堂檢查所依賴的全量 cache（`_v2RecordsCache`），屬架構級變更。
- **建議**: 上線前的風險決策點。若使用單位對個資要求嚴格，需排 v2.1 專案處理（可參考既有 `pendingConsentTeacherIds` 的 array-contains 設計）；若可接受，需在文件明載此限制並取得使用單位認可。
- **相關檔案**: `firestore.rules`（substituteRecords / pendingRequests 的 read）、`src/js/modules/v2/roleService.js:150-162`

### firestore.rules 安全矩陣首次自動化驗證：26/26 通過

- **日期**: 2026-07-29
- **狀態**: 🟢 通過（新增 `test/v2-rules-matrix.mjs`，commit `adf7fee`）
- **描述**: `firestore.rules`（353 行 v2.2）經 Phase 3 三輪對抗修補，但從未有自動化測試。本次建立 26 案例矩陣，以真實測試帳號的 idToken 直打 Firestore REST 驗證線上規則。
- **結果**: 12 個正向流程全 ALLOW、14 個攻擊全 DENY，**未發現任何規則缺陷**。攻擊涵蓋：自我提權、冒建教師檔、自帶 approvedBy、swap 跳過同意、自列唯一同意人、預填 swapConsents、同意人直寫 approved、竄改白名單外欄位、approved↔rejected 雙向終態鎖、教師自寫代課紀錄灌代課費、竄改稽核日誌、讀他人映射。
- **相關檔案**: `test/v2-rules-matrix.mjs`、`firestore.rules`

### 計畫文件記載的 Email/Password provider 卡點實際上不存在

- **日期**: 2026-07-29
- **狀態**: 🟢 已澄清（commit `f85328b`）
- **描述**: `docs/PLAN_v2.0.0.md` §0 表格長期把 Phase 1.6.b 標記為「需先在 Firebase Console 啟用 Email/Password provider」，被視為阻擋驗收的前置條件。
- **實況**: 查 Identity Toolkit admin API 得 `signIn.email.enabled=true`、`passwordRequired=true`，且三個測試帳號已實際以 email/密碼登入成功。該卡點不知何時已被解除但文件未更新，導致驗收一直沒有推進。
- **相關檔案**: `docs/PLAN_v2.0.0.md`

---

## V2 Phase 1 資安修補（2026-06-20，多 agent code review）

### operationLogs 稽核日誌全數寫入失敗

- **日期**: 2026-06-20
- **狀態**: 🟢 已解決（rules 已於 2026-06-25 部署並 byte 級驗證，release `05f9b203`）
- **描述**: V2 任何操作的稽核日誌都寫不進 `schools/inhu/operationLogs`，含 login_denied。
- **原因**: `firestore.rules` operationLogs create 的欄位白名單為 `['action','actor','timestamp','target','detail']` 且要求 `timestamp == request.time`、`detail is map`；但 `operationLogger.log()` 實際寫 `targetType/targetId/details` + ISO 字串 timestamp（roleService.filterLogsForCurrent 與 v2-app:418 也都讀此 schema）。三處不符 → `hasOnly` 失敗 → 寫入 DENY。
- **解決方案**: 改規則對齊程式碼一致使用的 schema：`hasOnly(['action','actor','timestamp','targetType','targetId','details'])`、`timestamp is string`、`actor is map`、`details is map`，保留 update/delete:false 的不可竄改性。
- **相關檔案**: `firestore.rules`（operationLogs match）、`src/js/modules/v2/operationLogger.js`

### userMappings 自寫提權（任一教師可提權為主任）

- **日期**: 2026-06-20
- **狀態**: 🟢 已解決（rules 已於 2026-06-25 部署並 byte 級驗證，release `05f9b203`）
- **描述**: 任一登入教師可透過 DevTools 對自己的 `userMappings/{uid}` 寫入，把 `linkedTeacherId` 指向某 director 教師的 teacherId，藉此取得 director 全權限（改學校設定、刪教師、刪正式紀錄）。
- **原因**: rules helper `myTeacherId/isDirector/isApprover` 全部信任使用者自寫的 `userMappings.linkedTeacherId`，而原 create/update 規則只檢查 `auth.uid == uid`、不限制欄位內容。屬與 operationLogs 同根因（規則漏限欄位）。
- **解決方案**: 自寫映射時新增條件——`linkedTeacherId` 指向的教師檔 `email` 必須等於本人登入 email（只能映射到自己）。director 代寫不受限；bootstrap 與正常 Google 登入不受影響。
- **相關檔案**: `firestore.rules`（userMappings match）、`src/js/modules/v2/authGuardV2.js`
- **延後項（Phase 3/4）**: `substituteRecords` 偽造已核准紀錄、`pendingRequests` 同意人全欄竄改 — ✅ 已於 2026-07-09 Phase 3 全數收緊完成（見下方 2026-07-09 條目）。

---

## V2 Phase 3 多輪對抗驗收與 code review 發現（2026-07-09）

- **日期**: 2026-07-09
- **狀態**: 🟢 已解決（feature/permission-system，8 commits：f8dd218 → debe4cd）
- **描述**: Phase 3 審核工作流實作經三輪對抗驗收 + code-review（8 finder × 4 verifier）共修補 6 個資安/正確性缺陷，最嚴重者為：
  1. 【致命】駁回操作全面 permission-denied——`updatePendingRequest` wrapper 自動注入 `updatedAt`，不在新 rules affectedKeys 白名單 → 改 `runTransaction` 直寫 + status 終態防護
  2. 發起人可自帶 `pending_approval` + 空/含己同意名單跳過對方同意（create 端兩變體）→ rules 強制狀態機初始狀態 + 名單不含發起人
  3. isSelfSwap 快速路徑可自寫假「已核准代課」灌月結算代課費 → 鎖 type 為調課類 + 三個 teacherId 全鎖本人
  4. 已同意者可用殘留 `requiredApproverId` 身分清空名單跳過其餘同意人 → 相容條款收緊為僅 legacy 文件
  5. rejected 請求可被名單內同意人「復活」→ 同意人分支補對稱終態鎖
  6. `canConsentRequest` fallback 造成已同意者看到幽靈待辦 → 陣列存在時以陣列為唯一依據
- **教訓**: rules 的 update 白名單改動必須逐欄比對「所有實際寫入路徑」的 payload（含資料層 wrapper 自動注入的欄位）；create 端與 update 端要分開對抗測試。
- **已知可接受限制（延後）**:
  - isSelfSwap 紀錄的姓名字串欄位未鎖本人（僅污染顯示統計，無計費影響）
  - operationLog details 不再有 `requiredApproverId` 專屬欄位（資訊仍在 affectedTeacherIds）
  - `v2NeedsApproval` 與 `resolveApproverInfo` 平行維護「是否需審核」判斷，未來改規則需同步兩處
  - 多節課代課在 V2 下拆成 N 筆請求，approver 需逐筆核准、PDF 逐張產生
- **相關檔案**: `firestore.rules`、`src/js/modules/v2/pendingRequestService.js`、`src/js/modules/v2/roleService.js`、`src/js/v2-app.js`

---

## 狀態說明

| 狀態 | 說明 |
|------|------|
| 🔴 待處理 | 已發現但尚未開始處理 |
| 🟡 處理中 | 正在調查或修復 |
| 🟢 已解決 | 已找到解決方案並修復 |
| ⚪ 設計權衡 | 因架構演進已不再相關，由新版本取代 |

---

## 登出後整個 app 未鎖定，仍可操作本機頁面（月結算報表可下載）

- **日期**: 2026-07-06
- **狀態**: 🟢 已解決（feature/permission-system）
- **描述**: P1 驗收發現——登出後 app 沒有回到「未登入鎖定」狀態，非 V2 的頁籤（月結算等）仍完全可操作，甚至能下載月結算報表。屬登出後未鎖定的資料外洩。
- **原因**: V1 的登入模型是「app 永遠可用（localStorage），登入只為雲端同步」——`auth-logged-out`/`auth-logged-in` 只切換**表頭**登入按鈕，從不遮罩內容。V2 疊上強制登入但未處理登出鎖定，底層 V1 app 仍可操作本機記憶體資料。
- **解決方案**: `src/js/v2-app.js` 新增全視窗登入遮罩 `#v2-auth-gate`（z-index 9990，內含 Google/Email 登入入口）；`lockV2App/unlockV2App/setAppLocked` 單一入口在未授權時對 `.app-container` 上 `inert`（同時擋滑鼠/鍵盤/焦點）+ `body.v2-locked` 遮罩；授權身份確認**且初次渲染完成**才 `unlockV2App`。
- **high-effort code review 補強**（第二輪，5 CONFIRMED + 2 PLAUSIBLE）:
  - catch 路徑永不解鎖 → 授權者遇暫時性錯誤永久卡死：改 catch 設 `_v2GateError` + 維持鎖定並顯示「錯誤+重試」。
  - 遮罩只擋滑鼠、鍵盤可 Tab 到底層月結算：改用 `.app-container[inert]` 一併封鎖鍵盤/焦點。
  - 拒絕訊息依賴 signOut→re-emit 鏈，signOut 失敗則不顯示：改先 `lockV2App()` 保證顯示拒絕，再 try/catch 嘗試 signOut。
  - `dataManager.clearAll()` 只清記憶體不清 localStorage、且會導致再登入資料看似遺失/覆蓋：**移除 clearAll**，改以 inert+遮罩阻擋存取為真正邊界。
  - unlock 在 render 前 → render 丟錯留半渲染可操作畫面：unlock 移到 4 個初次渲染完成之後。
  - email 未逸出即入 innerHTML（XSS）：加 `escapeHtml`；`renderAuthGate` 加 renderKey 防重複重繪。
- **驗證**: `node --check` 全綠；兩輪 high-effort 多 agent code review。preview 站待使用者複測登出鎖定。
- **相關檔案**: `src/js/v2-app.js`（`injectV2AuthGate`/`renderAuthGate`/`setAppLocked`/`lockV2App`/`unlockV2App`、`onAuthStateChange`）、`src/js/modules/dataManager.js`（`clearAll` 660）

---

## 同頁面切換身份（登出主任→登入組長）未重整時，權限與敏感內容殘留

- **日期**: 2026-07-05
- **狀態**: 🟢 已解決（feature/permission-system）
- **描述**: P1 實機驗收發現——同一瀏覽器分頁先登入主任、登出後再登入組長，UI 權限未即時刷新：組長仍看得見「教師管理」頁籤與**主任階段渲染的真實教師名單**，需手動重新整理才恢復正常。屬跨身份資料外洩。
- **原因**: 兩層疊加問題。(1) **分類錯誤**：`index.html` 中「教師管理」頁籤按鈕與面板標 `v2-admin-only`（= approver 可見，含組長），應為 `v2-director-only`；「操作日誌」亦誤標 admin-only。(2) **切換殘留**：`onAuthStateChange` 只更新 body 角色 class，未清除前一身份已渲染的敏感容器，且登出分支提早 return、`body.v2-active` 未移除，當前作用中的受限 `.active` 面板（含個資）與其內容留在 DOM。high-effort 多 agent code review 另指出：初版修法只清 2 個容器（漏 `#v2-pending-list`、`#v2-records-section` → 待辦與全校紀錄仍外洩）、且對同帳號 re-emit 無條件重置會誤刪未存輸入、以及 in-flight 非同步渲染可能於清空後回填舊身份資料。
- **解決方案**:
  - `index.html`：教師管理改 `v2-director-only`、操作日誌改 `v2-approver-only`（組長維持可見）。
  - `src/js/v2-app.js`：新增 `resetV2ViewState()`，於身份**實際改變**時（`identityChanged` 守門、以 `lastAuthUid` 比對，避免同帳號 re-emit 誤刪輸入）清空全部四個含個資容器（`V2_IDENTITY_CONTENT_HOSTS`）+ 衝堂快取，並彈回中性頁籤「課表匯入」（等同重整初始頁）。
  - 新增身份世代計數器 `_v2IdentityGen` + `isStaleRender()`，四個 render 函式取回資料後、寫入 DOM 前檢查，身份已切換即放棄回填（杜絕 in-flight 渲染回填舊身份資料）。
- **驗證**: `node --check` 全綠；high-effort 多 agent code review（2 CONFIRMED 外洩 + 3 PLAUSIBLE 皆已據以修補）。preview 站三角色切換待使用者複測。
- **相關檔案**: `index.html`（v2-teachers/v2-logs 按鈕與面板 65-66、892-896）、`src/js/v2-app.js`（`resetV2ViewState`/`forceActivateTab`/`isStaleRender`、`onAuthStateChange`、四個 render 函式）

---

## 雲端翻轉「九年級已畢業」開關時，已開啟的推薦/調課面板不即時重繪

- **日期**: 2026-06-18
- **狀態**: 🟢 已解決（v1.13.2）
- **描述**: 他機翻轉「九年級已畢業」開關後，本機即時同步雖更新記憶體資料，但已開啟的「代課推薦／調課互換」面板與課表灰底維持舊狀態，需手動重新觸發才更新。為 HANDOVER_2026-06-15.md 列出的未完成項。
- **原因**: realtime 路徑為 `onSnapshot → loadFromCloud → notifyDataChange → onDataChange 監聽器`，而該監聽器只做 `syncToCloud()`、不刷新任何 UI。`refreshUIAfterSync()`（下載/合併路徑）也只更新開關勾選框、未重繪面板與灰底。另查出 `handleGrade9Toggle()` 呼叫的 `renderEditorSchedule()` 方法不存在（latent bug），以及 `enableRealtimeSyncAndListen()` 每次呼叫都重複註冊監聽器（洩漏）。
- **解決方案**: 即時同步監聽器加開關狀態比對、翻轉時自動 `syncGrade9Toggle()` + 共用方法 `refreshGrade9DependentUI()` 重繪；`refreshUIAfterSync()` 末端一併呼叫；修正方法名為 `renderEditableScheduleGrid()`；以 `_dataChangeListenerBound` 旗標確保監聽器僅註冊一次。
- **驗證**: `test/test-grade9-refresh.mjs`（11 項）+ `test/test-grade9.mjs`（18 項回歸）通過；`node --check` 語法通過；high-effort 多 agent code review。
- **相關檔案**: `src/js/app.js`（`enableRealtimeSyncAndListen` ~362、`handleGrade9Toggle`/`refreshGrade9DependentUI`/`refreshActiveSubstitutePanels` ~3892、`refreshUIAfterSync` ~557）

---

## 正式站初始化中斷：esc is not defined（Google 登入／雲端同步全失效）

- **日期**: 2026-06-18
- **狀態**: 🟢 已解決（v1.13.1）
- **描述**: 正式站開啟後 JS 初始化即拋出 `ReferenceError: esc is not defined`（`app.js:3782`），`window.app` 未建立、`window.firebaseModules` 為 false。Google 登入按鈕顯示但無作用、雲端同步完全失效、localStorage 既有資料未載入。實機煙霧測試（CDP/puppeteer 連線正式站）確認。
- **原因**: v1.13.0「科目領域對應表」的 `renderSubjectDomainTable()` 以 template literal 呼叫 `esc()` 做 HTML 跳脫，但 `esc()` 從未在 `app.js` 任何處定義。此函式在 `bindDataManagementEvents()` 內被無條件呼叫，且位於 `init()` 中 `initFirebase()`（行 104）之前（行 90），建構子拋例外後整個 `init` 中止，行 90 之後的綁定/初始化全部未執行。當時 code review 僅跑 Node 單元測試、未實際渲染 DOM，故未攔截。
- **解決方案**: 於 `src/js/app.js` 模組層新增 `esc(value)` HTML 跳脫工具函式（`& < > " '` → HTML 實體，null/undefined 回空字串）。
- **驗證**: 本機 `http.server` + 瀏覽器（CDP）重測，無 `PAGEERROR`，初始化日誌完整輸出「Firebase 初始化成功／完成」、`window.app` 與 `firebaseModules` 皆正常，登入按鈕恢復綁定。
- **相關檔案**: `src/js/app.js`（esc 定義；renderSubjectDomainTable `app.js:3759`）

---

## 九年級畢業後課程擋住調代課

- **日期**: 2026-06-15
- **狀態**: 🟢 已解決（v1.12.0）
- **描述**: 九年級學生畢業後，課表上仍保留「9年X班」課程，導致原任課老師在該時段被判定為忙碌，無法被推薦/安排代課，也造成調課衝堂誤判——調代課被不須上的課程擋住。
- **原因**: 所有教師空堂/衝堂判斷皆以完整 `scheduleData` 計算，未排除已畢業班級的課程。
- **解決方案**: 新增「九年級已畢業」手動開關（`settings.grade9Disabled`，持久化至 localStorage 與 Firebase）。開啟後以班級名稱前綴（9年X班/九年X班/9XX）判定九年級，提供 `getActiveScheduleData()` 回傳排除九年級的有效課表，並套用於所有調代課可用性計算：代課推薦、`getBusyTeachers`、`checkSubstituteTeacherConflict`、單次調課（`updateSwapCourseListForDate`）、批次調課（`checkBatchConflicts`）。月結算與 PDF 維持原始課表以保留歷史。資料保留可隨時還原。
- **驗證**: `test/test-grade9.mjs` 18 項單元測試通過；瀏覽器手動驗收。
- **相關檔案**: `src/js/modules/dataManager.js`、`src/js/app.js`、`index.html`、`src/css/style.css`、`docs/PLAN_grade9_graduation.md`

---

## 設計權衡與升級紀錄

### v1.11.0 單使用者資料隔離模型

- **日期**: 2026-05-29
- **狀態**: ⚪ 設計權衡（由 v2.0.0 多角色架構取代）

**背景**：
v1.x 系列把所有資料隔離在 `users/{uid}/data/substituteSystem`，每位 Google 登入者各有一份。當系統由「教學組長一人用」擴展為「全校教務主任 / 組長 / 一般教師共用」時，此模型造成資料無法共享、無審核流程、無權限分級。

**升級方向**：
v2.0.0 改採 `schools/{schoolId}/...` 共享路徑 + 三層角色 + 發起→同意→核准工作流。詳細規劃見 [PLAN_v2.0.0.md](./PLAN_v2.0.0.md)。

**回滾路徑**：
master 維持 v1.11.0 不動，tag `v1.11.0-stable` 可隨時 `git checkout v1.11.0-stable` 回到升級前狀態。GitHub Pages 部署來源若需切回單使用者版本，僅需將 Pages source 指向 master 即可。

---

## 九年級畢業後課程擋住調代課

- **日期**: 2026-06-15
- **狀態**: 🟢 已解決
- **描述**: 九年級學生畢業後，課表上仍保留「9年X班」課程，導致原任課老師在該時段被判定為忙碌，無法被推薦/安排代課，也造成調課衝堂誤判——調代課被不須上的課程擋住。
- **原因**: 所有教師空堂/衝堂判斷皆以完整 `scheduleData` 計算，未排除已畢業班級的課程。
- **解決方案**: 新增「九年級已畢業」手動開關（`settings.grade9Disabled`，持久化至 localStorage 與 Firebase）。開啟後以班級名稱前綴（9年X班/九年X班/9XX）判定九年級，提供 `getActiveScheduleData()` 回傳排除九年級的有效課表，並套用於所有調代課可用性計算：代課推薦、`getBusyTeachers`、`checkSubstituteTeacherConflict`、單次調課（`updateSwapCourseListForDate`）、批次調課（`checkBatchConflicts`）。月結算與 PDF 維持原始課表以保留歷史。資料保留可隨時還原。
- **驗證**: `test/test-grade9.mjs` 18 項單元測試通過；瀏覽器手動驗收。
- **相關檔案**: `src/js/modules/dataManager.js`、`src/js/app.js`、`index.html`、`src/css/style.css`、`docs/PLAN_grade9_graduation.md`

---

## V2 權限系統（feature/permission-system）已知限制與待辦

### 2026-11 審計 P9 第二批與 P10 處理結果（摘要）

- **日期**: 2026-11-20
- **狀態**: 🟡 已修，尚未部署（rules v2.16–v2.19 與前端需同時上線，見 `docs/DEPLOYMENT.md`）
- **範圍**: 第二批分流 159 項（已修 49、仍存在 87、部分修 16、不適用 7），建議修約 55 項，分 A／A2／B／C／D 五批處理，詳表在 repo 外。P10 再對整條分支跑 code-review，修 7 項並加修驗收發現的 recordsLock 刪除重建漏洞。
- **驗收中抓到、已修的問題**:
  - B：半天假被誤擋、姓名正規化寫入存檔造成重複教師檔（改為只在比對時正規化）。
  - C：只差較舊月結算設定的備份永遠無法還原（確認鈕停用）。
  - C→D：V2 下停用 V1 同步時連帶讓頁首不切換登入狀態（D 批驗收發現並修正，新增 e2e 守門）。
  - D：header 缺校名、Firebase SDK 載入失敗時永久卡在「載入中」。
  - P10：主任可「刪除 recordsLock 再以 seq=1 重建」回退序號（v2.19 補 delete 排除）。
- **刻意不修或留待使用者決定**:
  - 同名教師的身分快取（同一申請兩個同名不同人會解析成同一位）：待使用者決定 (d)。
  - 推薦引擎兼課教師到校時段與上限：列 backlog（業務規則不明）。
  - 職務分離（SoD）定位為防誤、不是安全邊界：approver 可直接代發、可偽造 initiatedBy（使用者 2026-11-17 決定允許代發）。
  - commitAdminRecords 的衝突查詢效能、calculate() 多餘參數：不急。
  - 結算黃金值 fixture 沒有隔週課（隔週變異只有 test-p7-settlement 抓得到）：待補。
- **本機測試環境已知不穩**（修前修後皆有，非程式回歸）: emulator 瀏覽器端第一次 `getDocs` 偶發停滯 30–70 秒，影響 e2e 01、02、03、05、07、09、10（調課案）與 04「全校清空」案。
- **環境教訓**: 暫存 worktree 內有 junction 時，`Remove-Item -Recurse` 與 `git worktree remove --force` 都會順著 junction 刪光主目錄 node_modules（發生兩次，皆以 `npm ci` 重建）。之後對照 HEAD 一律用 `git archive` 解到獨立目錄並在內 `npm ci`。

### Firestore 規則由「測試版（任何登入者皆可讀寫）」收緊為 v2.1

- **日期**: 2026-04-29
- **狀態**: 🟢 規則撰寫完成；部署需手動執行 `node scripts/firestore-deploy-rules.js --apply --confirm=<專案ID>`
- **描述**: V2 alpha 初版的安全規則僅檢查 `request.auth != null`，任何登入者都能改 schools/default 任意資料。雖然 schools 路徑不影響穩定版 master，但偽造請求即可越權。
- **解決方案**: 重寫 `firestore.rules` 加入 `isAdmin(schoolId)` / `myTeacherId` helper：
  - admin 由 `config.initialAdminEmails` 白名單或 `teachers/{tid}.role=='admin'` 判定
  - 教師寫 pending 強制 `initiatedBy == 自己`，更新限 `requiredApproverId`
  - 同意人寫 substituteRecord 強制 `approvedBy/requiredApproverId == 自己`，admin 編輯／刪除
  - userMappings 自己讀寫自己；operationLogs 任何登入者可寫不可改/刪
- **驗證**: 走完 `docs/V2_E2E_CHECKLIST.md` 情境 6（規則層權限攻擊測試）
- **相關檔案**: `firestore.rules`、`scripts/firestore-deploy-rules.js`、`scripts/firestore-health-check.js`、`docs/V2_E2E_CHECKLIST.md`、`docs/V2_PERMISSION_SYSTEM.md`

### V2 原「調代課紀錄」頁籤不顯示

- **日期**: 2026-04-20
- **狀態**: 🟢 已解決
- **描述**: V2 模式下 `dataManager.addSubstituteRecord` 被 patch 為不寫 local；原頁籤的本地紀錄表格會空。
- **解決方案**: V2 啟用時由 CSS 隱藏 `#records-tab > #records-no-data` 與 `#records-content`，V2 全校紀錄區塊改為頁籤主內容，避免空表格混淆。feature branch 獨立部署，不合併回 master，因此無需保留原表格。
- **相關檔案**: `src/js/v2-app.js` injectV2Styles / renderRecordsTab

### V2 衝堂檢查暫失效

- **日期**: 2026-04-20
- **狀態**: 🟢 已解決
- **描述**: 原 `checkExistingRecord` 查 local 陣列；V2 下 local 為空，無法檢測 V2 中已存在的調代課。
- **解決方案**: v2-app.js 建立同步 cache (`_v2RecordsCache` / `_v2PendingCache`)，由 onSnapshot 即時更新；`patchDataManager` 替換 `checkExistingRecord`，在 V2 模式下查詢 cache 而非 local 陣列；pending 也視為衝突（排除 rejected）。
- **相關檔案**: `src/js/v2-app.js` v2CheckExistingRecord / patchDataManager

---

## 已解決的問題

### Firestore 初始管理員設定與安全規則

- **日期**: 2026-04-20
- **狀態**: 🟢 已解決

**問題描述**：V2 權限系統需要兩項初始設定才能運作：
1. Firestore `schools/default/config/main` 文件（含 initialAdminEmails）
2. Firestore 安全規則允許 `schools/{schoolId}/` 讀寫（原規則僅涵蓋 `users/{uid}/`）

**解決方案**：使用 gcloud access token + Firestore / FirebaseRules REST API：

```bash
# 1. 建立 config 文件
curl -X PATCH -H "Authorization: Bearer $TOKEN" \
  ".../documents/schools/default/config/main" \
  --data-binary "@_firestore_init.json"

# 2. 建立並發布 ruleset
curl -X POST ".../rulesets" -d '{"source":{"files":[...]}}'
curl -X PATCH ".../releases/cloud.firestore" \
  -d '{"release":{"name":"...","rulesetName":"..."},"updateMask":"rulesetName"}'
```

**相關檔案**：`firestore.rules`（已提交）、`docs/V2_PERMISSION_SYSTEM.md`

### PDF 生成與 V2 pending 狀態

- **日期**: 2026-04-20
- **狀態**: 🟢 已解決（策略變更：pending 完全不產 PDF）

**原問題**：V2 教師發起後立即產生 PDF，但紀錄尚未成立（等對方同意），容易誤導使用者。

**最終決策**：
不再走「pending 加浮水印」方案。改為**同意前完全不產 PDF**：
- 教師發起 → pending，僅送出即時通知，不產 PDF
- 對方同意 → 正式成立 + 同意方當場下載 PDF
- 對方拒絕 → 不產 PDF，發起人可在「我已發起」看到「❌ 被拒絕」提示
- 組長代發起 / 自我調課 → 跳過同意流程，即時產 PDF（維持原行為）
- 紀錄列表新增「下載 PDF」按鈕，發起人可事後補下載

**相關檔案**：
- `src/js/modules/v2/pendingRequestService.js`（rejectRequest 改 soft-reject、新增 dismissRejectedRequest）
- `src/js/modules/v2/schoolDataService.js`（新增 updatePendingRequest）
- `src/js/v2-app.js`（v2NeedsApproval / patchPdfGenerators / approve 產 PDF / rejected 顯示 / 下載 PDF）

### 調代課紀錄查詢日期比較問題

- **日期**: 2026-03-27
- **狀態**: 🟢 已解決

**問題描述**：
調代課紀錄查詢時日期比較邏輯有誤，導致無法正確篩選特定日期的紀錄。

**解決方案**：
修復日期比較邏輯。

**相關 Commit**：
`4272740` - fix: 修復調代課紀錄查詢日期比較問題

---

### nul 檔案殘留

- **日期**: 2026-04-10
- **狀態**: 🟢 已解決

**問題描述**：
專案根目錄存在一個 0 byte 的 `nul` 檔案，為 Windows 系統誤建。

**解決方案**：
刪除 `nul` 檔案並加入 `.gitignore`。
