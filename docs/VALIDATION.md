# 驗證紀錄

## 1.1.21：1.1.20 的外部審查、`@hono/node-server` 與 `hono` 更新、附件快取用量的顯示修正（2026-12-24）

1.1.20 發布後，使用者指示把那一版送到開著的 Grok session（`hc` 終端機）審查，之後指定把修正以 1.1.21 發布、發布前送回複審，並要求追查離線同步驗收腳本的間歇性失敗。審查共三輪。

### 第一輪審查（對象是 `v1.1.19..v1.1.20`）

- 回報 1 項 P2、3 項 P3，其餘面向（nginx `map` 兩項 CVE 的判斷、busybox `awk` 的判斷、Node 模組的判斷、nginx／Node／hono／vite 升級後的行為、映像 digest、lock 的變動、發布說明與驗證紀錄）未發現問題。逐項對照後全部成立：
  - P2：`@hono/node-server` 2.1.6 漏掉已公布的安全性修正。該套件在 2026-11-11 至 2026-12-15 之間公布的通報只列在它自己的 repository，還沒有進入 GitHub 的全域通報資料庫，所以 `npm audit` 是 0 筆；1.1.20 的檢查只靠 `npm audit` 看 npm 套件，因此漏掉。以 `gh api /repos/honojs/node-server/security-advisories` 查證，影響 2.1.6 的共 11 筆，最新修正版為 2.1.13。
    - 適用於本專案、影響小的：GHSA-fc93-c74h-77mv（串流回應在送出第一段之前失敗時，500 的內容帶出錯誤訊息；`src/server/routes/files.ts` 以 `createReadStream` 送附件）。
    - 條件相符但公告註明不影響應用程式內授權的：GHSA-9p9w-j23h-x3px（`Host` 標頭改寫路徑）、GHSA-2qhq-466j-6xf6（`%2e` 的點區段）。nginx 把 `Host` 原樣轉送，但沒有依路徑做存取控制，授權都在應用程式內。
    - 不適用的：`serveStatic` 沒有設 `root`（`src/server/static.ts` 有設）；傳送中變長的靜態檔（靜態目錄是建置產物）；`allowPercentInPath`（沒有使用）；4 筆 WebSocket 相關（`serve()` 沒有開 `websocket`）；同步回應的標頭錯誤讓程序結束（所有路徑都經過 middleware，且放進標頭的檔名以 `encodeURIComponent` 編碼）。
  - P3：nginx 1.30.6 把 `invalid alert`、`record layer failure` 與 SSL alert 的紀錄等級由 `crit` 降為 `info`，`error_log … warn` 之下這幾類訊息不再出現。已對照 nginx 1.30 的變更紀錄確認；轉送與遮蔽不受影響，沒有修改設定。
  - P3：`docs/ARCHITECTURE.md` 仍寫「Node 22.23 內建」。
  - P3：`src/shared/releases.ts` 的 1.1.20 項目把兩個 nginx 漏洞都寫成讓網站停止回應，其中 CVE-2026-141128 是 worker 重啟。
- 依同樣的方式另外查了 `hono` 自己的 repository（審查沒有指出這一項）：1.1.20 選的 4.13.26 只是當時 `npm audit` 那一筆通報的最低修正版，之後還有 4.13.27 與 4.13.28 兩批修正，同樣不在 `npm audit` 裡。可能適用的一筆：GHSA-mw99-gmf7-9h45（對回傳串流的 GET 路由送 HEAD 時，串流沒有被取消；4.13.28 修正）。附件路由自己先處理 HEAD（`src/server/routes/files.ts`），靜態檔由 `serveStatic` 回應，沒有實測舊版是否受影響。其餘幾筆對應 `validator()`、`app.mount()`、`except()`、`hono/quick`、帶條件的路由參數、`hono/jsx`，專案都沒有使用。
- 修正：`npm install --save-exact @hono/node-server@2.1.13` 與 `npm install --save-exact hono@4.13.28`（相對 1.1.20，lock 的套件只有這兩個改變，`npm audit` 仍為 0 筆）；`docs/ARCHITECTURE.md` 改為不寫死小版本；`src/shared/releases.ts` 的 1.1.20 項目改為分別描述兩個漏洞。`docs/releases/1.1.20.md` 與 GitHub 上的 1.1.20 發布說明原本就分開描述，沒有改。
- 驗證（兩個套件都更新後，隔離的 Compose 專案 `-p notes-adapter-check2`，加 HTTPS overlay 與自簽憑證，埠 18090／18443）：
  - 直接對 app：路徑含 `%2e%2e` 的請求回 400；`Host: 127.1/healthz` 回 400；`HEAD /` 回 200；對 2 MB 的主要 bundle 連續送 300 次 HEAD 後，GET 仍回完整的 2,089,042 位元組，app 程序開啟的檔案描述元為 22 個。
  - 經 nginx：HEAD 同一個 bundle 回 200 與正確的 `Content-Length`。只更新 `@hono/node-server` 的那一輪另外測過 `/api/%2e%2e/healthz` 經 nginx 回 200（nginx 先解碼並正規化成 `/healthz` 再比對 location），以及帶 `Upgrade: websocket` 的請求照一般請求回 200。
  - `scripts/check-share.mjs` 9 項、`scripts/check-mobile-nav.mjs` 8 項、`npm run test:app` 40 項通過；app 的紀錄沒有 error 等級或未處理的例外。
  - 伺服器測試以 `app.request()` 執行，不經過 `@hono/node-server`，所以這個套件的更新靠容器驗證。

### 第二輪審查（上述修正）

- 回覆可以發布，回報 2 項 P3，都是本檔的紀錄錯誤，已更正：WebSocket 相關的通報是 4 筆（原寫 5 筆，總數 11 筆不變）；「還沒有送回 Grok 複審」一句已過時。
- 其餘未發現問題：兩個套件這段版本的變更對附件上傳下載、`Host` 檢查、HEAD 與路由沒有影響正常請求；各筆通報適用與否的判斷成立；`@hono/node-server` 2.1.13 與 `hono` 4.13.28 沒有仍然適用的通報；另外看過 `zod`、`react-router`、`@tiptap/core`、React 的 repository，沒有影響目前安裝版本的通報；lock 只有這兩個套件改變。

### 離線同步驗收腳本的間歇性失敗

`scripts/check-offline-sync.mjs` 在這次驗證中偶爾失敗。以 `git worktree` 取出已發布的 `v1.1.20` 建置同樣的容器對照，6 次裡也有 1 次失敗，所以不是這次的套件更新造成的。追查出兩個各自獨立的原因。

- 第三項等待「附件快取已用 21.0 MB／700 MB」逾時（修正前：更新後的版本 5 次裡 2 次，`v1.1.20` 6 次裡 1 次）。
  - 以加上紀錄的腳本副本重現一次：失敗時快取裡已經有那個 22,020,096 位元組的附件，畫面仍顯示「附件快取已用 0.0 MB／700 MB，共 0 個附件」，再等 15 秒也不變。
  - 原因在應用程式：`OfflineStatus.tsx` 在視窗開啟時讀一次用量，之後只在收到 service worker 的訊息時重讀；`storeFile` 把附件寫進快取是在頁面拿到回應之後才完成，完成後不會發訊息。視窗在這之間打開，數字就停在舊的。離線時能否開啟附件不受影響。
  - 修正（`src/client/offline/service-worker.js`）：新增 `announceFiles()`，附件確實存好並完成清理之後通知開著的分頁；`notes:trim-files` 的處理改用同一個函式。沒有存進去的情況（超過容量、ETag 相同、帳號已切換）不通知。
  - `tests/server/offlineShell.test.ts` 新增一項；暫時還原修正後這一項失敗。
  - 修正後以沒有改過的原腳本對容器連跑 12 次，第三項 12 次都通過。
- 第二項的斷言失敗（上述 12 次裡 1 次）：按下「以我的內容覆蓋」並等到 `.save-status` 變成 `clean` 之後立刻讀伺服器，內容仍是另一裝置的版本。
  - 原因在腳本：離線草稿的路徑上，`resolveLocalNote` 把覆蓋記在本機（`pending: true`）再交給同步送出，`resolveConflict` 接著把畫面狀態設回 `clean`，所以 `clean` 的當下伺服器不一定已經收到。第三輪審查確認覆蓋的內容不會被丟掉：送出成功才清掉 `pending`，失敗會保留草稿並標示問題，下載線上內容時會跳過 `pending` 的筆記。
  - 修正（只改腳本）：改為輪詢伺服器直到內容換成草稿，每 200 毫秒一次；之後的斷言與歷史版本的檢查不變。
  - 以加上紀錄的副本連跑 12 次，全部通過。其中 1 次在 `clean` 的當下本機紀錄仍是 `pending: true`（其餘 11 次已送完），3 毫秒後伺服器已有草稿；先讀到舊內容、之後才換成草稿的情況這 12 次沒有再出現。

### 第三輪審查（service worker 的修正、新增的測試、腳本與 1.1.21 的說明）

- 回覆可以發布，回報 3 項 P3。其餘未發現問題：通知的位置與錯誤處理、訊息不帶帳號或快取內容、新增的測試、腳本改為輪詢後原本要驗證的事沒有被削弱、發布說明如實。
  - P3（已修正）：伺服器回 401、403、404 而刪掉快取裡的附件時同樣沒有通知，視窗上的用量停在刪除前的數字。改為確實刪掉一筆時也呼叫 `announceFiles()`；`tests/server/offlineShell.test.ts` 再新增一項，暫時還原這一處後該項失敗。
  - P3（已修正）：腳本的輪詢上限約 20 秒可能不夠。這一次同步若併進一輪已經略過這篇筆記的同步，要等下一輪（每 15 秒），所以把上限改為 40 秒。
  - P3（已知而未處理）：離線草稿按「以我的內容覆蓋」後，覆蓋還在待送時，狀態文字顯示「已同步」；一般的儲存在待送時顯示的是「已存此裝置，待同步」。內容不會遺失，是狀態文字與實際進度不一致。這牽涉衝突處理的狀態邏輯，這一版沒有改。
- 第三輪的兩處修正之後沒有再送審（都是該輪審查自己提出的做法）。

### 發布前檢查

- 使用者指定版號 1.1.21。`npm version 1.1.21 --no-git-tag-version` 只更新 `package.json` 與 `package-lock.json` 的版號；`src/shared/releases.ts` 與 `docs/releases/1.1.21.md` 加入更新資訊。
- Node 22.24.0、npm 10.9.8 執行 `VITEST_MAX_WORKERS=4 npm run check`：型別檢查、lint、54 個測試檔共 451 項測試與正式建置全部通過（1.1.20 為 449 項），建置出的 `sw.js` 版號為 1.1.21；`npm audit` 為 0 筆。
- 隔離的 Compose 專案（`-p notes-release-1121-check`，加 HTTPS overlay 與自簽憑證，埠 18090／18443）執行 `docker compose up -d --build --wait`：兩個容器 healthy，容器內為 Node 22.24.0 與 nginx 1.30.9；`/healthz` 經 HTTP 與 HTTPS 都回 200 與 `ok`；`/api/version` 的版本與更新紀錄首筆皆為 `1.1.21`；經 nginx 的 TLS 1.2 與 TLS 1.3 都回 200，TLS 1.1 被拒絕；直接對 app 的 `%2e%2e` 路徑與填充過的 `Host` 都回 400。
- 同一個專案上的瀏覽器驗收腳本（每支之前重置資料）：`check-share.mjs` 9 項通過；`check-offline-sync.mjs` 連跑 3 次，每次 3 項都通過；`check-mobile-nav.mjs` 8 項通過。重置後 `npm run test:app -- http://127.0.0.1:18090` 通過全部 40 項；app 的紀錄沒有 error 等級或未處理的例外。
- 所有驗證用的 Compose 專案都以 `down -v --rmi local` 移除，對照用的 worktree 已移除，沒有動到 `notes_notes-data`。
- 未驗證的部分：沒有重現 `@hono/node-server` 或 `hono` 的任何一筆通報；沒有重跑綁定裝置的瀏覽器驗收腳本；用量顯示的修正沒有另外寫瀏覽器腳本，依據是新增的兩項測試與原腳本第三項不再失敗；刪除快取後的通知只有測試，沒有在瀏覽器實際操作；1.1.19 以前是否也有這兩個間歇性失敗，沒有測。正式環境尚未部署。
- 之後檢查相依套件的通報時，除了 `npm audit`，直接對外提供服務的套件（`hono`、`@hono/node-server`）要另外查它們 repository 的 security advisories。

## 1.1.20：更新 Node 與 nginx 映像及有通報的 npm 套件（2026-12-24）

使用者要求檢查專案是否受已公布的 CVE 影響，之後指示更新 nginx 與 Node。先改兩個映像的版本與 digest，之後再依指示更新有通報的 npm 套件；沒有改程式。版號由使用者在發布時指定為 1.1.20。

- 檢查方式：`npm audit`（341 個套件，其中正式依賴 86 個）；以 OSV 資料庫比對兩個映像內的系統套件（app 映像的 Debian 套件、nginx 映像的 Alpine 套件）；Node 22 的 changelog；nginx 官方安全公告。只做版本比對與設定對照，沒有重現任何漏洞。Docker Scout 需要登入而沒有執行。
- nginx 1.30.3 → 1.30.9（`compose.https.yaml`）：
  - 與設定相符的兩項：CVE-2026-118899（`listen … ssl` 加 TLS 1.3，讀取請求內容時 worker 進入無窮迴圈，1.30.7 修正）、CVE-2026-141128（TLS 1.3 加 keepalive，worker 重啟，1.30.9 修正）。兩者都不需要登入。
  - 沒有實測、判斷為未觸發的兩項：CVE-2026-42533 與 CVE-2026-93479（`map` 使用 regex 時的緩衝區溢位，1.30.4 與 1.30.6 修正）。設定裡遮蔽公開連結 token 的 `map` 有具名擷取，但 `log_format` 只引用 `$logged_uri`，不是公告描述的寫法。
  - 其餘公告（HTTP/2、HTTP/3、mp4、SSI、alias、resolver、`ssl_early_data`、session tickets、子請求）對應的功能設定裡都沒有啟用。
- Node 22.23.1 → 22.24.0（`Dockerfile` 的 build 與 runtime 兩個階段，仍為 bookworm-slim）：中間有 22.23.2、22.23.4、22.23.5、22.24.0 四個安全版本。伺服器只用明文 `node:http`，沒有使用 http2、tls、zlib、dns、permission model，也沒有對外的 `fetch`，多數 CVE 在這些模組。讀過的三項：CVE-2026-123864（公告註明明文 http 不受影響）、CVE-2026-58044（轉送代理的情境）、CVE-2026-144283（同一次讀取中的管線請求在 socket 銷毀後仍執行，影響很小）。其餘沒有逐一閱讀。內含的 SQLite 由 3.51.3 變為 3.54.1，其間的 SQLite CVE 沒有逐一閱讀；專案的查詢全部參數化，全文搜尋把輸入包成引號片語。
- npm 的通報共 10 筆，判斷都不受影響，映像更新時先沒有處理（之後使用者指示一併更新，見本段最後一點）：hono 4.13.17 的 CVE-2026-154431（只影響 AWS Lambda adapter，專案使用 `@hono/node-server`）；vite 8.3.6 的 CVE-2026-140097（開發伺服器以 `--host` 或 `server.host` 對外開放時才受影響，專案沒有這樣設定，正式映像不含 vite）；cross-spawn 7.0.6 的 CVE-2026-137197、137198、137199（只在 Windows）；minimatch 10.2.6 的 CVE-2026-118764、CVE-2026-140006（只在 lint 時使用）。
- Node 22.24.0、npm 10.9.8 執行 `VITEST_MAX_WORKERS=4 npm run check`：型別檢查、lint、54 個測試檔共 449 項測試與正式建置全部通過，數字與 1.1.19 相同。
- 隔離的 Compose 專案（`-p notes-image-update-check`，加 HTTPS overlay 與自簽憑證，埠 18090／18443）執行 `docker compose up -d --build --wait`：兩個容器 healthy。
  - 容器內版本：Node 22.24.0（SQLite 3.54.1、OpenSSL 3.5.10、llhttp 9.5.0）、Debian 12.15；nginx 1.30.9、Alpine 3.24.4。
  - `/healthz` 經 HTTP 與 HTTPS 都回 200，`/api/version` 回報 1.1.19。
  - 經 nginx 以 TLS 1.2 與 TLS 1.3 各連線一次都回 200，TLS 1.1 被拒絕。
  - 以合成的 token 請求 `/s/<token>/page`、`/api/public/<token>` 與帶內容的 `POST /api/public/<token>/thing`，nginx 的紀錄只有 `/s/-`、`/api/public/-`，找不到 token。
  - `npm run test:app -- http://127.0.0.1:18090` 通過全部 40 項。
  - 完成後以 `down -v --rmi local` 移除該專案的容器、volume 與映像，沒有動到 `notes_notes-data`。
- 更新後重新比對：app 映像的 Debian 套件已沒有「已有修正而未套用」的項目（原為 49 筆），剩下 109 筆是 Debian 尚未發布修正的。nginx 映像由 151 筆降為 7 筆：6 筆在 busybox 1.37.0-r31，1 筆在 zlib（公告針對的是 gdal 內附的模組）。
- 已知而未處理：`compose.https.yaml` 的紀錄過濾程式用的是 busybox 的 `sh` 與 `awk`。busybox 那 6 筆之中，CVE-2026-38753 位於 `awk` 的 `sub`／`gsub`，公告描述的觸發條件是攻擊者提供 awk 腳本；這裡的腳本是固定的，只有輸入的紀錄行來自外部，判斷為不受影響，沒有實測。這幾筆在更新前的映像就存在，nginx 官方映像目前沒有帶修正後的 busybox。
- 映像更新當下未驗證的部分：沒有重跑瀏覽器驗收腳本（綁定裝置、離線同步、分享、手機導覽），依據是伺服器測試在新的 Node 與 SQLite 下全部通過；沒有對新的 nginx 嘗試觸發上述漏洞。正式環境尚未部署。
- npm 套件更新（同日，使用者在映像更新後指示處理 npm 的通報）：
  - 以 Node 22.24.0、npm 10.9.8 執行 `npm install --save-exact hono@4.13.26`、`npm install --save-exact --save-dev vite@8.3.7 typescript-eslint@8.77.0`、`npm update cross-spawn`。`package.json` 只有這三個直接依賴的版本改變，專案版號沒有動。
  - lock 的變動：hono 4.13.17 → 4.13.26；vite 8.3.6 → 8.3.7 連帶 rolldown 與各平台的 binding 1.2.16 → 1.2.19；typescript-eslint 與 `@typescript-eslint/*` 8.72.1 → 8.77.0，其下的 minimatch 10.2.6 → 11.0.22、brace-expansion 5.0.12 → 5.1.6、ignore 7.0.14 → 7.0.18；cross-spawn 7.0.6 → 7.1.2（eslint 的間接依賴，取範圍內最新）。新增 7 個套件，全部是開發用依賴：minimatch 11 需要的 `@isaacs/nonrecursive-glob-match`；rolldown 新增的選用 wasm 版 binding `@rolldown/binding-wasm32-wasi` 與它帶入的 5 個套件（`@napi-rs/wasm-runtime`、`@emnapi/core`、`@emnapi/runtime`、`@emnapi/wasi-threads`、`@tybys/wasm-util`，其中 `@emnapi/core` 與 `@emnapi/runtime` 是 2.0.0-beta.2）。wasm 這一組只在 wasm32 平台安裝，本機沒有裝。其他套件版本不變。
  - `npm audit` 由 10 筆變為 0 筆。
  - `VITEST_MAX_WORKERS=4 npm run check`：型別檢查、lint、54 個測試檔共 449 項測試與正式建置全部通過，建置顯示 vite v8.3.7。
  - 隔離的 Compose 專案（`-p notes-npm-update-check`，埠 18090）執行 `docker compose up -d --build --wait`：容器 healthy，`/healthz` 回 200，`/api/version` 回報 1.1.19，容器內 Node 22.24.0。`scripts/check-mobile-nav.mjs`（playwright-core 驅動系統 Chrome）對該容器 8 項全部通過；重置資料後 `npm run test:app -- http://127.0.0.1:18090` 通過全部 40 項。完成後以 `down -v --rmi local` 移除。
  - 開發伺服器：`npx vite --port 15173 --strictPort` 啟動後只在 `localhost`（`[::1]`）監聽，首頁與 `/src/client/main.tsx` 都回 200，測完即停止。沒有嘗試重現 CVE-2026-140097。
  - 未驗證的部分：瀏覽器驗收腳本只跑了手機導覽一支，綁定裝置、離線同步與分享沒有重跑；這一輪沒有再啟動 HTTPS overlay（nginx 與其設定在這一步沒有變動）。
- 發布前檢查（使用者指定版號 1.1.20 並指示 commit、push、release；這一版沒有送外部審查，使用者沒有要求）：`npm version 1.1.20 --no-git-tag-version` 只更新 `package.json` 與 `package-lock.json` 的版號；`src/shared/releases.ts` 與 `docs/releases/1.1.20.md` 加入更新資訊。Node 22.24.0、npm 10.9.8 執行 `VITEST_MAX_WORKERS=4 npm run check`：型別檢查、lint、54 個測試檔共 449 項測試與正式建置全部通過，建置出的 `sw.js` 版號為 1.1.20。隔離的 Compose 專案（`-p notes-release-1120-check`，加 HTTPS overlay 與自簽憑證，埠 18090／18443）執行 `docker compose up -d --build --wait`：兩個容器 healthy，容器內為 Node 22.24.0 與 nginx 1.30.9；`/healthz` 經 HTTP 與 HTTPS 都回 200 與 `ok`；`/api/version` 的版本與更新紀錄首筆皆為 `1.1.20`；經 nginx 的 TLS 1.2 與 TLS 1.3 都回 200，TLS 1.1 被拒絕；`scripts/check-mobile-nav.mjs` 對該容器 8 項全部通過；重置資料後 `npm run test:app -- http://127.0.0.1:18090` 通過全部 40 項。完成後以 `down -v --rmi local` 移除該專案的容器、volume 與映像，沒有動到 `notes_notes-data`。第一次執行這組命令時，指令稿在 zsh 下把整段 `docker compose …` 當成單一命令名稱而沒有啟動任何容器，改寫後重跑，上面是重跑的結果。

## 1.1.19：手機導覽——側邊欄關閉鈕與「回到筆記」（2026-12-07）

使用者回報兩個問題並要求找出同類的頁面：手機上打開側邊欄後只能點選某個頁面才關得掉；手機進入垃圾桶與設定後沒有回到筆記的方法，只能一直按上一頁。

- 原因：手機寬度下側邊欄蓋滿整個畫面，連同頂列的漢堡一起蓋住，側邊欄本身沒有關閉鈕。漢堡只存在於筆記頁的頂列，垃圾桶與設定沒有頂列，所以側邊欄打不開；設定頁每切換一次分頁又多一筆瀏覽紀錄，要按好幾次上一頁。安裝成 App 時沒有瀏覽器的上一頁按鈕，這些畫面就是死路。
- 修正：側邊欄在手機寬度下，帳號選單右邊多一個關閉鈕。新增 `ShellBar`（`src/client/features/shell/ShellBar.tsx`），在看不到側邊欄時（手機，或桌面收合側邊欄後）顯示漢堡；垃圾桶與設定另有「回到筆記」，回到最後開啟的頁面。桌面寬度且側邊欄展開時畫面不變。
- 同類問題一併修正：沒有任何頁面的歡迎畫面（新帳號在手機上到不了設定與登出）、頁面載入中、找不到頁面或頁面無法載入的畫面，都補上漢堡；已登入的帳號開啟失效的分享連結時（該畫面在應用程式外框之外），補上「回到我的筆記」。桌面收合側邊欄後進入垃圾桶或設定，原本也只能用 `Ctrl+\` 找回側邊欄，現在同樣有漢堡。
- 檢查過、不需要修改的畫面：資料列面板、頁面歷史、搜尋、分享、離線與同步等視窗都有關閉鈕；登入與註冊頁互有連結；路由錯誤畫面有「回到首頁」；未登入訪客看到的公開連結頁本來就不連到帳號。
- Node 22.23.1、npm 10.9.8 執行 `VITEST_MAX_WORKERS=4 npm run check`：型別檢查、lint、54 個測試檔共 448 項測試與正式建置全部通過（原為 53 檔 443 項）。新增 `tests/client/shellBar.test.tsx`（4 項），`tests/client/sharing.test.tsx` 加 1 項。這是送審前的數字，審查後的修正與最終結果見本段最後兩點。
- 新增 `scripts/check-mobile-nav.mjs`，以 playwright-core 驅動系統 Chrome（390×844、觸控），對建置結果直接啟動的全新本機實例（`node dist/server/index.js`，空的資料目錄，埠 18091）執行，8 項全部通過：歡迎畫面有漢堡且側邊欄可開可關；側邊欄蓋滿畫面時按關閉鈕後留在原頁面；帳號選單仍可開啟；垃圾桶有漢堡與「回到筆記」並一次回到剛才的頁面；設定頁切換三個分頁後同樣一次回到；設定頁的漢堡可開側邊欄並前往其他頁面；找不到頁面的畫面有漢堡；1280 寬度下側邊欄展開時不多出一列、收合後垃圾桶與設定有漢堡與「回到筆記」。另擷取畫面目視檢查側邊欄、垃圾桶與設定。完成後已停止該實例並刪除資料目錄。
- 外部審查：依使用者指示送到使用者開著的 Grok session（`hc` 終端機）。第一輪回報 1 項 P2，其餘面向（既有行為、「回到筆記」的轉頁、載入中換成頂列、其他畫面、無障礙、測試）未發現問題。對照程式後成立並修正：
  - P2：分享已停止或頁面已刪除時，伺服器在判斷是否為登入帳號之前就回 404，已登入的人看到的是訪客的錯誤畫面，原本只加在帳號那條路徑上的「回到我的筆記」不會出現。改為兩種錯誤畫面都一定帶一個連結：帳號路徑是「回到我的筆記」；公開路徑是「前往 Notes」（連到 `/`，已登入進自己的筆記、未登入到登入頁，畫面本身不查詢登入狀態）。
  - 另外補上：分享本身正常、只有其中一頁打不開時，連結是「回到分享的第一頁」。
  - `tests/client/sharing.test.tsx` 對應調整：失效連結的一項改為斷言「前往 Notes」連到 `/` 且只送出公開端點的請求，新增「分享正常但其中一頁打不開」一項，帳號路徑的一項保留。
- 第二輪（複審上述修正）：回覆可以發布，確認分享的第一頁自己載入失敗時不會連回自己，沒有新的問題。
- 發布前檢查（使用者指定版號 1.1.19 並指示審查沒問題就 commit、push、release）：`npm version 1.1.19 --no-git-tag-version` 只更新 `package.json` 與 `package-lock.json` 的版號，沒有調整任何依賴；`src/shared/releases.ts` 與 `docs/releases/1.1.19.md` 加入更新資訊。Node 22.23.1、npm 10.9.8 執行 `VITEST_MAX_WORKERS=4 npm run check`：型別檢查、lint、54 個測試檔共 449 項測試與正式建置全部通過（1.1.18 為 53 檔 443 項），建置出的 `sw.js` 版號為 1.1.19。隔離的 Compose 專案（`-p notes-release-1119-check`，加 HTTPS overlay 與自簽憑證，埠 18090／18443）執行 `docker compose up -d --build --wait`：兩個容器 healthy，`/healthz` 經 HTTP 與 HTTPS 都回應 `ok`，`/api/version` 的版本與更新紀錄首筆皆為 `1.1.19`；`scripts/check-mobile-nav.mjs` 對該容器 8 項全部通過；重置資料後 `npm run test:app -- http://127.0.0.1:18090` 通過全部 40 項。完成後以 `down -v --rmi local` 移除該專案的容器、volume 與映像，`notes_notes-data` 未變動。
- 未驗證的部分：只測了桌面 Chrome 模擬的手機寬度，沒有在實體手機或安裝成 App 的狀態下操作；分享連結錯誤畫面的三種連結只有元件測試，沒有在瀏覽器實際開啟失效的連結；這一版沒有重跑綁定裝置、離線同步與分享的瀏覽器驗收腳本（改動只在導覽列與分享連結的錯誤畫面）。正式環境尚未部署。
- 發布時的失誤：寫入上面幾點的編輯步驟失敗而沒有被察覺，版本的 commit（`ac5aad0`）因此在這個位置留下一行佔位字串就被 push；隨後以另一個只改本檔的 commit 補上，沒有改寫已 push 的歷史。`v1.1.19` 標籤指向補正後的 commit，兩個 commit 的程式與建置結果相同。

## 1.1.18：綁定裝置、PIN 鎖定與管理操作的密碼確認（2026-12-07）

使用者要求：綁定的裝置不再被要求重新登入，最多 5 個，可在自己的設定頁解除。實作前與使用者確認三項：變更密碼時其他已綁定的裝置一併登出、只在設定頁綁定、只允許 HTTPS。之後使用者問到 cookie 被拿走的情況，依序再要求三項加強：讓盜用看得見（使用紀錄）、管理操作要再輸入密碼、每個已綁定裝置設定自己的 6 位數 PIN（閒置期限可選每次開啟時、5／10／30 分鐘、1 小時，沒有連線時也能解鎖）。本機筆記的加密這一版不做。設計與限制見 ARCHITECTURE 的「綁定裝置」「綁定裝置的 PIN 鎖定」「管理操作的密碼確認」。

- Node 22.23.1、npm 10.9.8 執行 `VITEST_MAX_WORKERS=4 npm run check`：型別檢查、lint、53 個測試檔共 443 項測試與正式建置全部通過（原為 47 檔 393 項）。Vite 提示部分打包檔案超過 500 kB，與先前相同。
- 新增測試檔：`tests/server/devices.test.ts`（16 項）、`tests/client/devicesPanel.test.tsx`（7 項）、`tests/client/deviceLock.test.ts`（14 項）、`tests/client/deviceLockGate.test.tsx`（5 項）、`tests/client/passwordConfirm.test.tsx`（3 項）、`tests/shared/userAgent.test.ts`（3 項），並在 `tests/server/auth.test.ts` 與 `tests/client/apiClient.test.ts` 各加 1 項。
- 綁定（伺服器測試，可調時鐘）：明文 HTTP 在讀取密碼前即拒絕；需要 session、CSRF、同源、正確密碼、6 位數且不是相同或連續數字的 PIN、合法的閒置期限，密碼錯誤回 400 且第 6 次回 429；綁定後舊 token 回 401、CSRF token 不變，PIN 以 scrypt 雜湊儲存且不出現在任何回應；91 天與再過 399 天仍有效，閒置滿 400 天失效；順延時重發 400 天的 `Secure` cookie，附件回應不重發；第 6 台回 409，已過期的不計入名額，不同帳號各有 5 個；清單只含自己的裝置，解除別人的回 404；解除其他裝置後對方 401，解除自己後仍登入、沒有 PIN、回到 30／90 天，且 cookie 換發、解除前的 cookie 回 401；變更密碼的瀏覽器同樣換發 cookie，變更前的那一份回 401；變更密碼、管理者停用、登出與在同一瀏覽器重新登入都會移除對應的綁定；定期清理不刪超過 90 天的已綁定 session。
- PIN 與解鎖權杖（伺服器測試）：只有 cookie 的請求對頁面樹、裝置清單、搜尋、離線清單、管理端點、建立頁面、變更密碼、解除綁定都回 423 `device_locked`，`/api/auth/me` 仍回 200 並附鎖定狀態；帶錯誤權杖同樣被拒；附件 GET 在解鎖期間不需要標頭、鎖定後回 423；同帳號以密碼登入的一般 session 不受影響。閒置期限加 2 分鐘後伺服器端到期；帶權杖的請求與 `devices/active` 會順延，`/api/auth/me` 不會；解鎖期間再次解鎖回傳同一個權杖；鎖定不需要 PIN 也不需要權杖，鎖定後舊權杖失效；`lockAfter` 可改為五個合法值、其他值回 400、非綁定 session 回 409；鎖定的裝置仍可登出。錯誤的 PIN（含格式不對的）每次回 400 並附剩餘次數，正確後歸零，連續第 5 次回 401 並刪除 session 與使用紀錄；沒有 CSRF token 的嘗試不計數；同時送達的猜測依序逐一驗證：先錯 4 次後兩個正確的 PIN 同時送出都回 200 且拿到同一個權杖；正確與錯誤同時送出時正確的回 200、錯誤的回 400 且剩 4 次；13 個同時送達（12 錯 1 對）恰好四個 400（剩餘 4、3、2、1）與九個 401，session 被刪除，另一個裝置不受影響。
- 使用紀錄（伺服器測試）：記下綁定當下的位址與瀏覽器；同一組 10 分鐘內不重複更新，瀏覽器版本更新視為同一個瀏覽器；換位址但瀏覽器相同只列出不標示；以同一個 cookie 從另一個位址、另一個瀏覽器請求後 `agentChanged` 為真；每個裝置只留最近 20 組；解除綁定、登出、變更密碼、清理過期 session 後 `device_activity` 的對應列都已刪除。
- 管理操作的密碼確認（伺服器測試）：登入後 10 分鐘內可直接產生邀請碼；滿 10 分鐘後產生邀請碼、變更角色、停用帳號都回 403 `reauth_required` 且資料未變；讀取清單與撤銷邀請碼不受影響；非管理者確認密碼後仍回 `forbidden`；確認需要 session 與 CSRF，密碼錯誤回 400、第 6 次回 429；確認只對輸入密碼的那個 session 有效。
- 瀏覽器端鎖定模組（jsdom 測試，使用 Node 的 WebCrypto）：非綁定瀏覽器完全不受影響；綁定後每個請求帶權杖，公開連結的請求不帶，`localStorage` 裡找不到 PIN 明文；有時間限制時期限內重新載入不鎖、超過即鎖，「每次開啟時」不保存權杖且每次載入都鎖；鎖定時除鎖定本身需要的端點外不送出任何請求；離線時以本機雜湊解鎖並標示為離線，恢復連線後以同一個 PIN 取得伺服器的解鎖；離線連錯 5 次後必須連線；沒有本機紀錄的瀏覽器不能離線解鎖；伺服器拒絕權杖、閒置逾時、其他分頁鎖定時都會鎖定，其他分頁解鎖或綁定時跟著更新。鎖定畫面的元件測試：載入即鎖定時不掛載任何內容；鎖定時原本的畫面保留在底下且輸入中的內容還在；錯誤的 PIN 顯示伺服器的訊息；忘記 PIN 可登出改用密碼。
- 既有測試的調整：`tests/helpers/app.ts` 的測試用戶端會帶上解鎖權杖；`tests/server/search.test.ts` 與 `tests/server/databaseMigration.test.ts` 列舉 migration 的預期值加上 `0013_bound_devices`、`0014_password_confirmation`；`tests/server/auth.test.ts` 的邀請碼測試在時鐘前進 61 分鐘後先確認密碼。
- 不加 `VITEST_MAX_WORKERS=4` 直接執行 `npx vitest run` 時，`tests/server/hardening.test.ts` 的「per-account backstop」一項在這台機器上逾時（5 秒內要完成 30 次密碼驗證）。暫存本次改動後在原本的程式碼上重跑，同樣逾時；單獨執行該檔通過。這是既有的負載問題，本次未處理。
- 隔離的 Compose 專案（`-p notes-devices-check`，`-f compose.yaml -f compose.https.yaml`，一次性自簽憑證，埠 18090／18443）執行 `docker compose up -d --build --wait`：兩個容器 healthy，`/healthz` 經 HTTP 與 HTTPS 都回應 `ok`。
- 新增 `scripts/check-devices.mjs`，以 playwright-core 驅動系統 Chrome，對該容器的 `https://127.0.0.1:18443` 與 `http://127.0.0.1:18090` 執行，最終版 14 項全部通過：
  - 密碼錯誤時拒絕綁定並留在原畫面。
  - 綁定後清單正確、cookie 為 400 天且 `Secure`／`HttpOnly`／`SameSite=Lax`、綁定前的 token 回 401。
  - 同一個瀏覽器先開好的另一個分頁在綁定後仍可儲存，沒有被導回登入頁。
  - 只帶 cookie 的請求回 423，加上解鎖權杖後回 200。
  - 立即鎖定後出現鎖定畫面且看不到原本的內容，錯的 PIN 不解鎖、對的解鎖；另一個分頁同步鎖定與解鎖；一小時期限內重新整理不再詢問。
  - 改為「每次開啟時」後瀏覽器不保存權杖，重新整理就要輸入 PIN。
  - 把一個分頁的時鐘撥快 59 分鐘不鎖定，再 2 分鐘後自動鎖定，其他分頁一起鎖定。
  - 切斷網路後鎖定，鎖定畫面提示沒有連線；錯的 PIN 顯示離線的剩餘次數，對的 PIN 解鎖；恢復網路後自動取得伺服器的解鎖，沒有再詢問。
  - 把 cookie 帶到另一個 User-Agent 的連線使用後，清單出現紅色警示，使用紀錄列出「Linux 上的 Firefox」並標為不同的瀏覽器。
  - 從一台解除另一台後，後者 401 並回到登入頁。
  - 變更密碼後另一台已綁定的裝置 401、本機維持綁定且 cookie 換發，變更前複製的 cookie 回 401。
  - PIN 連續錯 5 次後回到登入頁，該 session 401，清單少一個。
  - 解除本機前，複製的 cookie 讀頁面樹回 423；解除後本機仍登入、cookie 換發且回到 90 天，複製的那一份回 401；一直開著沒有重新載入的另一個分頁仍可儲存。
  - 明文 HTTP 下按鈕停用且 API 回 400。
- 管理操作的密碼確認在加入 PIN 之前的版本，以 `NOTES_CHECK_CONFIRM=1` 實際等滿 10 分鐘測過一次（只帶 cookie 與 CSRF token 產生邀請碼回 403 `reauth_required`；介面出現密碼視窗，密碼錯誤時不產生，正確後產生，接著再按一次不再詢問）。加入 PIN 之後沒有重跑這一項；這段期間管理端點與確認端點的程式沒有再修改，伺服器測試與元件測試仍通過。
- 另以一次性腳本（未納入版本庫）擷取 1280 與 390 寬度的畫面目視檢查綁定視窗、裝置清單、使用紀錄、鎖定畫面。發現並修正兩處：390 寬度下裝置表格被擠壓、右側被裁掉，改為可橫向捲動；表格變窄時標籤蓋到隔壁欄位，改為把標籤文字計入欄寬。
- 撰寫瀏覽器驗收腳本時發現並修正一個錯誤：在一個分頁綁定後，同瀏覽器先開著的另一個分頁不知道自己已是綁定裝置，請求不帶權杖而被拒。現在該分頁會從 `localStorage` 的變更得知；沒收到變更時，伺服器回 `device_locked` 也會讓它重新查詢登入狀態。
- 重置該專案的資料後 `npm run test:app -- http://127.0.0.1:18090` 通過全部 40 項；既有的 `scripts/check-offline-sync.mjs` 與 `scripts/check-share.mjs` 各自在重置後的實例上全部通過，確認離線同步與分享沒有被這次改動影響。完成後以 `down -v --rmi local` 移除該專案的容器、volume 與映像；既有的 `notes_notes-data` volume 未變動。
- 未驗證的部分：
  - 30、90、400 天的期限只以伺服器測試的可調時鐘驗證。
  - 瀏覽器只測了桌面 Chrome，未在 Safari、Firefox 或實體手機上操作；手機瀏覽器回到前景時的鎖定時機沒有實測。
  - 離線解鎖只測了「頁面已開啟時切斷網路」；「沒有網路時重新載入頁面再解鎖」需要 Service Worker，自簽憑證的測試環境沒有測。
  - 已綁定且解鎖的裝置上，離線編輯後恢復連線的完整同步流程沒有另外以瀏覽器實測（既有的離線腳本是在未綁定的 session 上執行）。
  - 測試容器裡所有連線的來源位址都是 Docker 的閘道位址，「不同位址」只在伺服器測試以轉送標頭驗證。
  - 變更角色與停用帳號的密碼視窗只有元件測試，瀏覽器實測的是產生邀請碼。
- 已知而未處理：見 ARCHITECTURE「綁定裝置的 PIN 鎖定」的「擋得住與擋不住的」；另外，一般使用者層級的長期影響（例如替頁面開啟公開連結）不需要密碼，只能從「設定 → 分享」看到。
- 外部審查：依使用者指示，把全部改動送到使用者開著的 Grok session（`hc` 終端機）審查。第一輪回報 1 項 P1、3 項 P2、2 項 P3，逐項對照程式後全部成立並修正：
  - P1：解除「目前這個裝置」只清掉 PIN、cookie 不變，先前被複製走而一直被 PIN 擋住的 cookie 會變成完全可用。改為解除時換發 token；變更密碼時也對執行變更的 session 換發。
  - P2：瀏覽器鎖定後要求伺服器鎖定的請求若沒送到，或離線解鎖後向伺服器取得解鎖的回應在使用者再次鎖定之後才到，伺服器端仍是解鎖狀態，只有 cookie 的人可讀附件。改為鎖定請求在伺服器確認前持續重送，遲到的解鎖回應會立刻再鎖一次。
  - P2：第 5 次 PIN 還在驗證時到達的請求因為沒有名額而刪除 session，即使第 5 次是正確的 PIN。改為同一個裝置的 PIN 逐一驗證。
  - P2：綁定換發 cookie 時，途中帶著舊 cookie 的請求收到 401，用戶端把它當成登出並清掉剛寫好的鎖定狀態。改為收到 401 先確認是否仍登入，是的話重送一次。
  - P3：同步途中鎖定被記成同步失敗並進入退避；改為還原原本的狀態。這一項沒有對應的測試。
  - P3：並行猜測的測試在所有請求都被拒時也會通過；改為斷言確切的結果。
  - 既有測試的調整：`tests/client/weakConnection.test.tsx` 有兩項配合新行為修改。「伺服器拒絕恢復後的 session」改為連續兩次 401；「401 的內容停住時仍能辨識」改為 400 毫秒後才發出登出事件。原因是曾登入的分頁收到單次 401 會先再確認一次。
  - 撰寫對應測試時另外發現並修正：離線驗證 PIN 時，背景剛好寫入新的本機雜湊會造成比對失敗。
- 第二輪（複審上述修正）：確認六項修正都對得上，另外回報 1 項 P2、2 項 P3，同樣成立並修正：
  - P2：鎖定請求還在途中時解鎖又再鎖定，回應回來會把「還欠伺服器一次鎖定」清掉，伺服器可能維持解鎖；遲到的鎖定也會關掉之後才發生的解鎖。改為解鎖先等進行中的鎖定結束、鎖定請求帶上它要關閉的權杖、回應只對送出它的那一次鎖定有效。
  - P3：確認登入狀態的請求若比新 cookie 早出發仍會誤判為登出；改為第一次得到 401 時隔 400 毫秒再確認一次。
  - P3：重送沿用原本的逾時計時、鎖定請求沒有逾時；改為重送時重新計時，鎖定請求 5 秒逾時。
- 第三輪：確認第二輪的修正沒有死結或重送迴圈，再回報 1 項 P2 與兩個不擋發布的殘留，三項都修正：
  - P2：伺服器端的解鎖到期後由另一個分頁重新解鎖，還沒鎖定的分頁不會換成新權杖；它之後鎖定時送出的是舊權杖，伺服器不關閉卻回成功，結果畫面已鎖、伺服器仍解鎖。改為未鎖定的分頁也採用新權杖、鎖定端點回報是否真的鎖上、沒鎖上就不帶權杖再送、收到其他分頁的鎖定訊號時也自己送一次。
  - 殘留：確認登入狀態的請求加上 3 秒逾時；`/api/auth/me` 自己的 401 也延後 400 毫秒再確認，但只限曾登入的分頁。
- 三輪修正後重跑：`VITEST_MAX_WORKERS=4 npm run check` 通過；重建容器後 `scripts/check-devices.mjs` 14 項、`npm run test:app` 40 項、`scripts/check-offline-sync.mjs` 與 `scripts/check-share.mjs` 全部通過。這些競態修正以伺服器與 jsdom 測試驗證，沒有在瀏覽器實際製造對應的時序。第三輪的修正送回 Grok 確認，回覆是可以發布，沒有阻擋發布的問題。
- 沒有開著的 Codex session（`hc ls` 沒有 `codex` 終端機），未送 Codex。
- 發布前檢查（使用者指定版號 1.1.18 並指示 commit 與 push 之後）：`npm version 1.1.18 --no-git-tag-version` 只更新 `package.json` 與 `package-lock.json` 的版號，沒有調整任何依賴；`src/shared/releases.ts` 與 `docs/releases/1.1.18.md` 加入更新資訊。Node 22.23.1、npm 10.9.8 執行 `VITEST_MAX_WORKERS=4 npm run check`：型別檢查、lint、53 個測試檔共 443 項測試與正式建置全部通過，建置出的 `sw.js` 版號為 1.1.18。隔離的 Compose 專案（`-p notes-release-1118-check`，加 HTTPS overlay 與自簽憑證，埠 18090／18443）執行 `docker compose up -d --build --wait`：兩個容器 healthy，`/healthz` 經 HTTP 與 HTTPS 都回應 `ok`，`/api/version` 的版本與更新紀錄首筆皆為 `1.1.18`；`scripts/check-devices.mjs` 14 項全部通過；重置資料後 `npm run test:app -- http://127.0.0.1:18090` 通過全部 40 項。完成後以 `down -v --rmi local` 移除該專案的容器、volume 與映像，`notes_notes-data` 未變動。這一步沒有重跑 `scripts/check-offline-sync.mjs`、`scripts/check-share.mjs` 與 10 分鐘的管理操作確認；自上次通過後只改了版號、更新紀錄與文件。正式環境尚未部署。

## 1.1.17 發布前檢查（2026-11-26）

1.1.16 發布後請 Codex 審查離線筆記的同步佇列（範圍限於 `sendNote`、`resolveLocalNote`、`updateLocalWith` 與對應測試）。它回報 5 項，都有實際重現；本版修正其中 4 項，1 項以文件說明。

- 修正：（一）離線新建、尚未送到伺服器的頁面遇到附件衝突提示時，伺服器沒有該頁面，兩個選項都失敗；現在選覆蓋會以目前草稿建立頁面，選載入會說明沒有線上版本且不動草稿。這是 1.1.16 造成的。（二）處理衝突時帶上編輯器所顯示的草稿修訂，顯示較舊內容的分頁不能覆蓋或捨棄另一個分頁的草稿；另一個分頁處理完之後，沒有未儲存修改的分頁會離開衝突畫面並載入結果。（三）按下覆蓋後等待伺服器回應期間輸入的文字不再被載回的內容取代。（四）捨棄附件時，若有已固定的內文仍引用它而草稿已不引用，先改為衝突提示。其中（二）（三）在 1.1.15 就存在。
- 未修正：仍在執行舊版介面的分頁已送出、傳送中的請求，可能在新版分頁處理完衝突後才送達伺服器。新版無法收回舊分頁的請求，已在 OFFLINE.md 與發布說明註明升級後更新所有分頁。
- Node 22.23.1 執行 `VITEST_MAX_WORKERS=4 npm run check`，型別檢查、lint、47 個測試檔共 393 項測試及正式建置全部通過。新增 5 項測試；同時暫時還原這四處修正後，5 項全部失敗。
- 新舊版並存實測（一次性腳本，未納入版本庫）重跑「覆蓋時含被拒絕的附件、之後移除」的五種同步順序，結果與 1.1.16 相同：最新草稿都保留，每個操作識別碼只對應一份內文。
- 在獨立 Compose 專案執行 `docker compose up -d --build --wait`，容器健康檢查通過。`/healthz` 回應 `ok`，`/api/version` 的版本與更新紀錄首筆皆為 `1.1.17`。`npm run test:app -- http://127.0.0.1:18090` 通過全部 40 項檢查，完成後已清除該次測試的容器、volume 與映像。
- 本版的修正未再送 Codex 複審。衝突處理的畫面流程以 hook 層級的測試驗證，未在瀏覽器以兩個分頁實際操作。Codex 這次的審查沒有涵蓋備份、垃圾桶與分享（第一次送審被其內容過濾中斷，重送時縮小了範圍）；這些部分以 1.1.16 之前各輪的複審為準。

## 1.1.16 發布前檢查（2026-11-26）

- Node 22.23.1 執行 `VITEST_MAX_WORKERS=4 npm run check`，型別檢查、lint、47 個測試檔共 388 項測試及正式建置全部通過。
- 在獨立 Compose 專案執行 `docker compose up -d --build --wait`，容器健康檢查通過。`/healthz` 回應 `ok`，`/api/version` 的版本與更新紀錄首筆皆為 `1.1.16`。
- `npm run test:app -- http://127.0.0.1:18090` 通過全部 40 項檢查，完成後已清除該次測試的容器、volume 與映像。
- 本版內容與各輪驗證見下一節。其中離線同步送出邏輯的最後一版未經 Codex 複審（其用量額度用完），以自行執行的新舊版並存實測為準。

## 審查發現修正（2026-11-26）

Codex 對 1.1.15 提出 11 項發現，逐項對照程式碼確認成立後修正。修正當時尚未指定版號，之後以 1.1.16 發布。

- Node 22.23.1、npm 10.9.8 執行 `VITEST_MAX_WORKERS=4 npm run check`：型別檢查、lint、47 個測試檔共 364 項測試與正式建置全部通過（原為 45 檔 346 項）。Vite 提示部分打包檔案超過 500 kB。
- 新增 `tests/server/integrity.test.ts`（12 項）、`tests/client/plainHttp.test.ts`（1 項），並在 `tests/client/outbox.test.ts`、`tests/client/reviewFixes.test.tsx` 各補測試。暫時還原修正後重跑：伺服器端 7 項、用戶端 5 項失敗，失敗內容即各項發現（父頁刪除帶走獨立的垃圾桶項目、清空垃圾桶回報筆數、還原列內文覆寫列名、過期邀請碼仍可兌換、第 64 層頁面列得出卻打不開、重疊分享的資料庫不在清單、`crypto.randomUUID is not a function`、附件先於建列送出、上傳後未整理快取、本機存檔失敗仍放行還原）。資料庫列表不讀內文屬效能修正，以「快照與列表不含列內文、摘要與列頁面一致」的測試涵蓋，未量測記憶體用量。
- 隔離的 Compose 專案（`-p notes-review-check`、埠 18090）執行 `docker compose up -d --build --wait`，容器 healthy，`/healthz` 回應 `ok`；`npm run test:app -- http://127.0.0.1:18090` 40 項通過。
- 備份還原實際演練（同一個隔離專案、合成帳號）：上傳一張圖片 → `cli backup` 回報 `files: 1, missingFiles: 0` → 透過 API 刪除該附件（`files/` 內 0 個檔案、再讀取為 404）→ 依 DEPLOY.md 的指令打包 `files` 與 `backups` → `down -v` 清空 → 依 DEPLOY.md 的指令還原並啟動 → 登入後讀取同一個附件網址回 200，sha256 與上傳時相同。另確認新備份的附件與 `files/` 是同一個 inode（硬連結數 2），tar 內只存一份內容。
- 明文 HTTP：headless Chrome 以非 localhost 的 HTTP 主機名（`--host-resolver-rules` 對應到 127.0.0.1）開啟該容器，`isSecureContext` 為 false、`crypto.randomUUID` 不存在，登入畫面正常顯示；登入後開啟新頁面輸入文字，內容存到伺服器，全程沒有未捕捉的前端錯誤。未在實體區網裝置或手機上操作。
- 完成後移除該專案的容器、volume 與映像；既有的 `notes` 專案與 `notes_notes-data` volume 未變動。

### 第二輪：Codex 複審後的修正

Codex 複審上述修正後提出 10 項（2 項 P1、4 項 P2、4 項 P3），其中 9 項已修正，1 項（明文 HTTP 下剪貼簿複製無聲失敗）是既有且已寫在 DEPLOY.md 的限制，未在這次處理。上面第一輪紀錄中的還原指令已由本輪取代。

- 備份：快照與附件改以 `.partial` 暫存名稱準備、完整後才換成正式名稱；附件在快照期間被上傳又刪除時自動重拍；有附件遺失時結束碼為 1 且不淘汰舊備份；殘留清理只處理本指令自己的命名且超過一小時者。
- 還原指令：在 Alpine（BusyBox 1.37）實測原本的 `cp -R` 遇到與 `files/` 硬連結的附件會回報 `are the same file` 並以結束碼 1 中斷，改為 `tar` 管線後結束碼 0，重複執行結果相同。
- 其他：垃圾桶的「另外列出」只計獨立項目；最深一層資料庫的資料列可列出也可開啟；資料列底下頁面的直接分享不再被併掉；離線附件等所屬資料列建立後才送出、資料列的留言同樣等待；大於裝置快取上限的附件上傳後不寫入快取；還原歷史完成時若這裡已有新的輸入或其他分頁的草稿，不載入還原後的內容而走版本衝突流程。
- Node 22.23.1 執行 `VITEST_MAX_WORKERS=4 npm run check`：47 個測試檔共 375 項測試、型別檢查、lint 與建置全部通過。暫時還原本輪 5 處修正（分享深度、分享去重、垃圾桶計數、附件等待與容量、留言等待）後，8 項測試失敗；備份的新行為（重拍、不輪替、暫存名稱、殘留清理）以新增測試涵蓋，未另做還原對照。
- 隔離容器重新演練（合成帳號）：上傳兩個附件 → `cli backup` 回報 `files: 2, missingFiles: 0, attempts: 1` → 刪除其中一個 → 依 DEPLOY.md 打包（壓縮檔內仍存在的附件以硬連結記錄）→ `down -v` → 依 DEPLOY.md 還原（結束碼 0）並啟動，`/healthz` 回應 `ok` → 兩個附件都讀得到且 sha256 相同。接著在容器內手動移除一個附件檔再備份：輸出 `missingFiles: 1` 與警告，結束碼 1，舊備份未被淘汰，沒有殘留 `.partial`。`npm run test:app -- http://127.0.0.1:18090` 40 項通過。完成後移除該專案的容器、volume 與映像。
- 還原歷史後保留新輸入的行為以 `restoreBase.ts` 的單元測試驗證，未在瀏覽器實際操作整個流程。

### 第三輪：Codex 再次複審後的修正

Codex 第三輪提出 1 項 P1、5 項 P2，全部已修正。第二輪紀錄中「有附件遺失時不淘汰舊備份」「殘留超過一小時才清理」兩點已由本輪的做法取代。

- 備份：缺附件的快照改以 `notes-<時間>.incomplete.sqlite` 發布，與完整備份分開計算保留份數，不會擠掉完整的舊備份；不完整的快照最多 7 份，並在比它新的完整備份滿 7 份後移除。同一時間只允許一個備份（以 `tmp/backup.lock` 上的 SQLite 寫入交易互斥，程序結束時由系統釋放），因此殘留的暫存檔可在下一次備份直接清除，不再依賴檔案時間；同名備份已存在時直接報錯，不覆寫。
- 還原歷史：完成時由 `adoptServerVersion()` 在同一筆 IndexedDB 交易內確認此裝置沒有待同步草稿，才把伺服器版本寫成本機副本；編輯器沿用既有的本機副本通知機制載入，期間若有新輸入則回報版本衝突，不覆寫。
- 離線：連線中若資料列仍只存在此裝置，新加的附件直接排入佇列而不即時上傳；筆記送出前以「實際要送出的內文」檢查是否引用仍待上傳的附件，同步中途才加入的附件不會晚於引用它的筆記。
- 共用清單：側欄可達節點每棵樹只計算一次，合併後才重算。未重新量測 Codex 提出的 5,000 頁情境耗時。
- Node 22.23.1 執行 `VITEST_MAX_WORKERS=4 npm run check`：47 個測試檔共 381 項測試、型別檢查、lint 與建置全部通過。暫時還原其中 3 處用戶端修正後，「即時上傳等待資料列」與「保留其他分頁草稿」2 項測試失敗；「同步中途加入附件」的測試在只移除送出前第二次檢查時仍通過（第一次檢查已涵蓋該情境），第二次檢查針對的更短空檔沒有獨立測試。
- 隔離容器（埠 18090）：`docker compose up -d --build --wait` healthy，`/healthz` 回應 `ok`，`npm run test:app` 40 項通過。`cli backup` 正常時輸出 `kept: 1, keptIncomplete: 0`、結束碼 0；同時啟動兩個備份時只多出一份快照；手動移除一個附件檔後再備份，產生 `.incomplete.sqlite` 與 `.incomplete.files/`，輸出 `kept: 2, keptIncomplete: 1, missingFiles: 1` 並印出警告，備份資料夾內沒有暫存檔。完成後移除該專案的容器、volume 與映像。
- 還原歷史後的整個流程仍只有單元測試，未在瀏覽器實際操作。

### 第四輪：Codex 第三次複審後的修正

Codex 確認上一輪的 P1 已排除，另提出 4 項 P2、1 項 P3，全部已修正。

- 還原指令開頭加上 `set -o pipefail`（在 Alpine 的 BusyBox ash 實測支援），`tar` 管線任一端失敗都會中斷整條指令。
- 備份鎖：只有 SQLite 回報忙碌時才提示「另一個備份正在執行」，鎖檔無法開啟時回報原本的錯誤；清除暫存檔失敗也一定會釋放鎖。
- 筆記送出：每次送出前都檢查實際 payload 是否引用仍待上傳的附件，包含先前已固定的內容（例如「以我的內容覆蓋」）；這種情況保留原本的操作識別碼並等待附件。檢查之後、送出之前再核對一次登入帳號。
- 還原歷史後採用伺服器版本時，本機副本的版本相同或更新就不取代，不會被延遲抵達的較舊回應蓋回去。
- Node 22.23.1 執行 `VITEST_MAX_WORKERS=4 npm run check`：47 個測試檔共 384 項測試、型別檢查、lint 與建置全部通過。暫時還原其中 3 處修正後，對應的 3 項新測試失敗。帳號切換的再次核對沒有獨立測試。
- 隔離容器（埠 18090）重新建置，healthy、`/healthz` 回應 `ok`。以更新後的還原指令重做演練：上傳兩個附件、備份、刪除其中一個、打包、`down -v`、還原（結束碼 0）、啟動後兩個附件都讀得到且 sha256 相同；`npm run test:app` 40 項通過。完成後移除該專案的容器、volume 與映像。

### 第五輪：Codex 第四次複審後的修正

Codex 確認備份與還原一側沒有阻擋交付的問題，另提出 2 項 P2，都在「筆記等待附件」的送出邏輯，已修正。上一輪「命中時釋放 sending」的做法已由本輪取代。

- 是否送出改在同一筆本機儲存交易內決定：交易同時讀取待上傳附件清單與筆記，內文引用仍待上傳的附件時不建立任何待送內容，因此不再有「建立後又收回」的狀態，其他分頁也讀不到會被收回的操作。
- 使用者選「以我的內容覆蓋」所準備的操作在第一次送出前標記為 `prepared`，送出時改用當下的草稿內文（保留覆蓋旗標、基準版本與操作識別碼）。附件一直被拒絕時，把它從內文移除後即可送出，不會卡在舊內容。已送出過、結果未知的操作維持原樣重送。
- Node 22.23.1 執行 `VITEST_MAX_WORKERS=4 npm run check`：47 個測試檔共 386 項測試、型別檢查、lint 與建置全部通過。暫時把 `prepared` 的操作當成已送出處理後，對應的新測試失敗。「等待附件的筆記不會留下待送內容」的測試在目前做法下通過，沒有另外還原成上一輪的做法對照。
- 隔離容器（埠 18090）重新建置，healthy、`/healthz` 回應 `ok`，`npm run test:app` 40 項通過，完成後移除。

### 第六輪：Codex 第五次複審後的修正

Codex 確認同版本分頁之間的問題已排除，另指出升級期間新舊分頁並存的 1 項 P1 與 1 項 P2。修正後送回的第六次複審因 Codex 帳號用量額度用完而中斷，沒有產生結論；以下做法尚未經 Codex 複審。

- 中斷前 Codex 已跑出一個實測結果，顯示當時的做法（把覆蓋的選擇存在獨立欄位、送出時才固定內容）在舊版分頁先送出時，會以一般儲存送出，被覆蓋的線上版本因此沒有留在頁面歷史。據此改回與 1.1.15 相同的方式：選擇「以我的內容覆蓋」時當場固定操作（識別碼、內文、覆蓋旗標），之後不再改寫或收回，任何版本的分頁送出的都是同一個操作。上一輪的 `prepared` 標記與該獨立欄位都已移除。
- 固定的內文引用仍待上傳的附件時不送出。草稿同樣引用待上傳附件時繼續等待；草稿已不再引用（例如把被拒絕的附件從內文移除）時，不送出舊內文也不改寫該操作，改以版本衝突提示，由使用者選擇以目前草稿覆蓋或載入線上版本。1.1.15 留下的同類操作走同一條路徑。
- 是否建立新的待送操作仍在同一筆本機儲存交易內、連同待上傳附件清單一起決定。
- 新舊版並存實測（一次性腳本，未納入版本庫；Node 24.22.1）：以 `git show 9351780` 取得 1.1.15 的整組用戶端離線模組（同步、佇列、上傳、本機儲存），與目前版本共用記憶體 IndexedDB，伺服器端使用實際的頁面服務與記憶體 SQLite。新版分頁選擇覆蓋後繼續輸入，再依五種順序同步（舊版先、新版先、兩者同時、只有新版、只有舊版），各跑三種情境，共 15 種組合；每一種組合下最新草稿都保留、每個操作識別碼只對應一份內文。（一）內文不含附件：都是先送出選擇時固定的覆蓋操作，再送出之後輸入的內文，被覆蓋的線上版本留在頁面歷史。（二）覆蓋時內文含被拒絕的附件、之後把附件從草稿移除：新版分頁先同步或只有新版時，不送出任何請求並提示使用者重新選擇，之後舊版分頁也不會送出；舊版分頁先同步、同時同步或只有舊版時，舊版會把含缺檔附件的固定內文送出一次，再送出最新草稿，這與只有 1.1.15 時的行為相同。（三）草稿仍含該附件：任何順序都不送出，持續等待。
- Node 22.23.1 執行 `VITEST_MAX_WORKERS=4 npm run check`：47 個測試檔共 388 項測試、型別檢查、lint 與建置全部通過。分別暫時還原「改以衝突提示」與「固定內文引用待上傳附件時不送出」後，各有 2 項與 3 項測試失敗。
- 隔離容器（埠 18090）重新建置，healthy、`/healthz` 回應 `ok`，`npm run test:app` 40 項通過，完成後移除。

## 1.1.15 發布前檢查（2026-11-26）

- Node 22.23.1 執行 `VITEST_MAX_WORKERS=4 npm run check`，型別檢查、lint、45 個測試檔共 346 項測試及正式建置全部通過。
- 在獨立 Compose 專案執行 `docker compose up --build --wait`，容器健康檢查通過。`/healthz` 回應 `ok`，`/api/version` 的版本與更新紀錄首筆皆為 `1.1.15`。
- `npm run test:app -- http://127.0.0.1:18435` 通過全部 40 項檢查，完成後已清除該次測試的容器、volume 與映像。

## 站內共用邀請（2026-11-26）

- Node 22.23.1 執行 `VITEST_MAX_WORKERS=4 npm run check` 通過型別檢查、lint、45 個測試檔共 346 項測試與正式建置。Vite 提示部分打包檔案超過 500 kB。
- API 測試涵蓋收件人限定、CSRF、撤回、婉拒、重新邀請、變更邀請權限後舊邀請失效，以及接受前後的頁面、附件與離線清單。升級測試保留既有成員與角色，重跑 migration 無待執行項目。
- 在全新的暫存資料庫以桌面 Chrome 執行 `node scripts/check-share.mjs http://127.0.0.1:18429`。唯讀與可編輯帳號在接受前直接開頁面均收到 404，經側欄接受後各自取得指定權限。後續公開連結、離線編輯與回連同步、離線期間撤權的檢查通過，全程無未捕捉的前端錯誤。

## 資料庫視圖自動儲存（2026-11-26）

- `npm run typecheck`、`npm run lint`、`npm test`、`npm run build` 全部通過。共 45 個測試檔、345 項測試。Vite 提示部分打包檔案超過 500 kB。
- `tests/client/databaseViews.test.tsx` 使用模擬網路與 IndexedDB，驗證擁有者套用篩選及調整顯示欄位後自動儲存、共用者調整欄位只影響自己的畫面，以及舊網址的篩選不會隨欄位修改一併寫回。
- 離線連續調整欄位與排序後，以新的查詢快取重新開啟元件，仍顯示兩項修改。恢復連線後執行同步，兩項修改依序以版本 5、6 送出，待同步清單清空。本次驗證使用自動化測試，未在實體手機操作。

## 1.1.14 發布前檢查（2026-11-25）

- `VITEST_MAX_WORKERS=4 npm run check` 通過型別檢查、lint、45 檔共 344 項測試與正式建置。
- 以隔離的 Compose 專案執行 `docker compose up --build --wait` 通過，`/healthz` 回應 `ok`。`/api/version` 與更新紀錄首筆皆為 `1.1.14`。
- `npm run test:app` 的 40 項容器檢查通過，結束後移除該專案的容器、volume 與映像。

## 開啟頁面時自動展開子頁面（2026-11-25）

- Node 22.23.1、npm 10.9.8 下執行 `VITEST_MAX_WORKERS=4 npm run check`，型別檢查、lint、45 檔共 344 項測試與正式建置全部通過。新增的 `tests/client/pageTree.test.tsx` 6 項測試在停用展開邏輯時全部失敗，確認測試有效。
- 使用獨立暫存資料庫與 Chrome 驗證：1440 像素寬在側欄點選有子頁面的頁面，側欄展開它的下一層子頁面（更深的層級維持收合）；開啟沒有子頁面的頁面時側欄不變；手動收合後停留在同一頁不會再被展開，點選該頁的列或離開後再開啟才會重新展開；直接以網址開啟、從麵包屑回到上層頁面同樣展開。390 像素寬清除瀏覽器記憶後，在側欄點選頁面，重新打開側欄可看到子頁面。
- 這項修改只在瀏覽器端，未涉及容器與伺服器，沒有另外執行 Compose 檢查。

## 1.1.13 發布前檢查（2026-11-25）

- `VITEST_MAX_WORKERS=4 npm run check` 通過型別檢查、lint、44 檔共 338 項測試與正式建置。
- 以隔離的 Compose 專案執行 `docker compose up --build --wait` 通過，`/healthz` 回應 `ok`。`/api/version` 與更新紀錄首筆皆為 `1.1.13`。
- `npm run test:app` 的 40 項容器檢查通過。

## 調整欄位順序（2026-11-25）

- Node 22.23.1、npm 10.9.8 下執行 `VITEST_MAX_WORKERS=4 npm run check`，型別檢查、lint、44 檔共 338 項測試與正式建置全部通過。
- 使用獨立暫存資料庫與 Chrome 驗證：1440 像素寬以滑鼠拖曳表頭欄名到另一欄，該欄取代目標欄的位置，資料格跟著換位，伺服器讀回的順序一致；拖曳不會打開欄位選單，單純點選仍會打開；拖到名稱欄上方會排到第一個屬性欄，名稱欄維持最前；欄寬調整不受影響；重載後順序保留。390 像素寬、觸控模式下點欄名，選單出現「向左移動」「向右移動」，第一欄的「向左移動」停用，點選後順序改變並由伺服器讀回確認。
- 以隔離的 Compose 專案執行 `docker compose up --build --wait` 通過，`/healthz` 回應 `ok`，`npm run test:app` 的 40 項容器檢查通過，結束後移除該專案的容器、volume 與映像。

## 1.1.12 發布前檢查（2026-11-25）

- `VITEST_MAX_WORKERS=4 npm run check` 通過型別檢查、lint、44 檔共 334 項測試與正式建置。
- 以隔離的 Compose 專案執行 `docker compose up --build --wait` 通過，`/healthz` 回應 `ok`。`/api/version` 與更新紀錄首筆皆為 `1.1.12`。
- `npm run test:app` 的 40 項容器檢查通過。

## 幣別欄位與自動幣值換算（2026-11-25）

- Node 22.23.1、npm 10.9.8 下執行 `VITEST_MAX_WORKERS=4 npm run check`，型別檢查、lint、44 檔共 334 項測試與正式建置全部通過。
- 使用獨立暫存資料庫與 Chrome 驗證：把已有資料的單選欄改為「幣別」並加選美元後，各列仍顯示原本的 TWD／JPY；幣別資料格以單選方式選取後立即儲存；在「幣值換算」指定金額欄位時自動帶入唯一的幣別欄位；換算格依每列幣別顯示另一種幣別的金額且無法編輯，修改金額後立即重算，重載後結果相同；金額欄位仍被換算使用時無法刪除；390 像素寬的資料列面板顯示相同結果。
- 以隔離的 Compose 專案執行 `docker compose up --build --wait` 通過，`/healthz` 回應 `ok`，`npm run test:app` 的容器檢查通過，結束後移除該專案的容器、volume 與映像。
- 檢查 1.1.10 與 1.1.11 在共用邏輯、離線與伺服器的變更：`PATCH /api/databases/:id/properties/:pid` 只送部分欄位（例如只改名稱）時，會連帶送出空的選項清單，未使用的單選選項被清空，使用中的則回 409。已改為只變更請求指定的欄位，並補上測試。網頁介面一律送出完整設定，不受此問題影響。其餘項目（加總的精確度與篩選範圍、加總欄位隨欄位型別變更而移除、換算欄位基準幣別保護、離線副本與伺服器的一致性、1.1.10 視圖設定在 1.1.11 的讀取）未發現錯誤。

## 1.1.11 發布前檢查（2026-11-25）

- `VITEST_MAX_WORKERS=4 npm run check` 通過型別檢查、lint、323 項測試與正式建置。
- `docker compose up --build --wait` 通過，`/healthz` 回應 `ok`。`/api/version` 與更新紀錄首筆皆為 `1.1.11`。
- `npm run test:app -- http://127.0.0.1:8080` 的 40 項容器檢查通過。

## 幣值換算與欄位加總（2026-11-25）

- `npm run typecheck`、`npm run lint`、`VITEST_MAX_WORKERS=4 npm test`、`npm run build` 通過。共 43 檔、323 項測試。
- 使用獨立暫存資料庫與 Chrome 確認兩種幣別及有效匯率均必填、匯率反向換算、輸入日圓金額後反算新台幣、101 列跨分頁加總，以及 API 依篩選條件計算合計。
- 在 Chrome 量測最後一筆資料列與合計列相接。在 390 像素寬度從表格下方按「新增頁面」後，新資料列出現在合計上方。
- `docker compose up --build --wait` 通過，`curl -fsS http://127.0.0.1:8080/healthz` 回應 `ok`。

## 1.1.10 發布前檢查（2026-11-25）

- `VITEST_MAX_WORKERS=4 npm run check` 通過型別檢查、lint、全套 327 項測試與正式建置。
- `docker compose up --build --wait` 通過，`/healthz` 回應 `ok`，`/api/version` 與更新紀錄首筆皆為 `1.1.10`。
- `npm run test:app -- http://127.0.0.1:8080` 的 40 項容器檢查通過。

## 費用試算與側欄頁面搬移（2026-11-25）

- Chrome 使用暫存資料庫驗證兩種幣別換算、勾選與取消、修改人數後即時重算，以及重載後保留設定。兩筆合成費用的每人合計依序為 NT$15,605、NT$13,999，取消其中一筆後為 NT$1,606。
- 在 390 像素寬的側欄用「移動到…」將資料庫移入一般頁面。在 1440 像素寬的側欄移回最上層，再拖曳到同一個上層頁面。從 API 確認搬移結果，重載後兩筆資料仍在。
- `npm run typecheck`、`npm run lint`、`npm run build` 通過。一般平行度的 `npm test` 有一輪既有登入限流測試逾時，使用 `VITEST_MAX_WORKERS=4 npm test` 全套 43 檔、327 項通過。
- `docker compose up --build --wait` 通過，`curl -fsS http://127.0.0.1:8080/healthz` 回應 `ok`。

## 資料庫金額、單選與資料列側窗（2026-11-25）

- `npm run typecheck`、`npm run lint`、`npm test` 與 `npm run build` 通過，42 檔共 320 項測試。
- 使用獨立暫存資料庫與 Chrome 驗證欄名、將已填值的數字欄切換為金額、單選後儲存與關閉。分別以 1440 與 390 像素寬度開啟資料列，驗證右側與全寬面板、編輯金額與內文、關閉後表格顯示新值，並透過 API 讀回內文。
- `docker compose up --build --wait` 建置並啟動本機容器，`curl -fsS http://127.0.0.1:8080/healthz` 回應 `ok`。

## 弱網離線切換（2026-11-24）

- 兩次連續的網路失敗會暫停同步。前景每 5 秒檢查一次 `/healthz`，連續 3 次在 2 秒內成功，再以 `/api/auth/me` 驗證原帳號並取得 CSRF，才恢復既有同步佇列。健康檢查使用同源、無憑證且不走快取的請求。
- 資安評估：弱網會延長已下載內容可讀的時間。應用程式由瀏覽器保管本機副本，裝置離線時無法即時得知登入失效或撤權。快取先顯示只套用個人筆記與個人資料庫；共用頁面在連線逾時或弱網期間，開啟仍須伺服器驗權。已收到的 `401` 會關閉離線入口，頁面 `403`／`404` 會停止顯示舊副本。共用草稿依原帳號保留供匯出。伺服器端寫入仍依原有的 session、CSRF、存取權限與版本檢查判定。
- Chrome 驗收發現既有的登入閘門會先移除帳號查詢，導致已掛載的頁面有時收不到登入失效通知。修正為先更新仍在使用中的帳號查詢，再移除筆記等私有資料，並補測 `401` 會關閉編輯畫面、導向登入頁。
- Node 22.23.1、npm 10.9.8 下執行 `VITEST_MAX_WORKERS=4 npm run check`，包含 `npm run typecheck`、`npm run lint`、`npm test` 與 `npm run build`，全部通過（42 檔、318 項測試）。預設平行度有一輪既有登入限流測試超過 5 秒，限制平行度後全套通過。Vite 仍提示主 bundle 超過 500 kB。
- `NOTES_PORT=18195 docker compose -p notes-weak-network-browser up -d --build --wait` 在獨立容器與暫用資料卷成功建置，`curl -fsS http://127.0.0.1:18195/healthz` 回 HTTP 200。
- 使用手機尺寸的 Chrome 與本機代理模擬一般筆記請求卡住、弱網和登入失效。已確認本機筆記先顯示，弱網編輯先保存至此裝置，連線穩定後自動同步。清除登入 Cookie 後，網站在恢復連線時轉到登入頁，原帳號重新登入後可將弱網草稿同步至伺服器。
- 1.1.9 發布前，以 Node 22.23.1、npm 10.9.8 執行 `VITEST_MAX_WORKERS=4 npm run check`，42 檔、318 項測試與正式建置通過。以 `NOTES_PORT=18197 docker compose -p notes-release-119-check up -d --build --wait` 重新建置隔離容器，`/healthz` 回 HTTP 200，`node scripts/check-app.mjs http://127.0.0.1:18197` 的 40 項檢查通過。`/api/version`、更新紀錄首筆與 `/sw.js` 均為 1.1.9。
- 使用 1.1.9 容器重跑 Chrome 驗收，弱網讀寫、連線恢復後同步、登入失效跳轉與重新登入後同步草稿均通過。

## Code review 與資安加強審查後的修正（2026-11-13，版本 1.1.8）

- 起因：使用者請 codex 與 Claude 各做一次全專案 code review（加強資安），再要求修正 Claude 核對與新發現的所有問題，並請 codex 複核。修正與複核完成時都在 `main` 的工作目錄、版號未動；使用者隨後指示「commit+push+release 1.1.8+移除未使用依賴」，才更新 `package.json`／lock、`src/shared/releases.ts` 與 `docs/releases/1.1.8.md` 並移除依賴（見本段最後的「發布前檢查」）。沒有 migration，沒有新增或升級依賴。
- 修正內容（協定細節見 ARCHITECTURE「授權時點與同步協定補充」）：
  1. **離線重送靜默覆寫**（codex Spec-1）：`PUT /api/offline/pages/:id` 回應加 `applied`；用戶端在重送的回應顯示別人已儲存新版時，有新內容就列為衝突，沒有新內容就以伺服器版本取代本機副本並讓編輯器重新載入。
  2. **授權在讀取請求內容前判定、之後不重驗**（codex Std-3 與其通用情形）：`parseBody` 讀完內容後重驗 session；頁面內文／標題、留言、附件上傳在讀完內容後重新判定存取權；管理端點重新確認管理者；變更密碼在寫入交易內再確認 session 與密碼雜湊；登入時的自動重算雜湊改為條件寫入。
  3. **未登入即可讓伺服器緩衝 chunked 內容**（含 codex Std-1）：`requestBodyLimit` 改為不預讀、邊讀邊計數；未登入或超過限流的請求不再被讀入。
  4. **降為唯讀後資料庫與資料列仍顯示可編輯**（codex Spec-2）：成員的資料庫 stamp 附上角色；有待同步草稿的資料列也更新 `access`。
  5. **nginx 錯誤紀錄可能含公開連結 token**（codex Std-2）：nginx 的標準錯誤輸出先經過濾程式遮蔽 token 再寫出（各等級皆然），等級維持 `warn`。
  6. 其他：變更密碼的「目前密碼」每帳號 15 分鐘 5 次；scrypt 參數改為 N=2^15、r=8、p=3（舊雜湊登入時自動重算）；HTTPS overlay 下 app 的連接埠固定綁 loopback；nginx 每來源位址同時 100 條連線；成員讀不到未分享頁面在提及中的標題（成員儲存時伺服器補回）；同時處理的上傳上限 4 個（每帳號 2 個，其餘排隊）；選用的每帳號附件總容量 `NOTES_MAX_ACCOUNT_STORAGE_MB` 與容器記憶體上限 `NOTES_MEMORY_LIMIT`（預設皆不限制）；登入、密碼、管理與分享動作的安全事件紀錄。
- 留給使用者決定的項目：`fflate`、`markdown-it`、`tar` 三個未使用的依賴（ARCHITECTURE 原記載 M6 取消時「依賴保留但未使用」，修正當時沒有動；使用者之後指示移除，已在發布前移除，`MAX_IMPORT_MB` 設定與 `import_jobs` 表仍保留）。每帳號容量與容器記憶體上限只加了設定，預設不限制：數值要看實際使用量，而且目前沒有讓使用者刪除附件的介面，預設開啟會讓帳號卡在上限。
- 修正前的重現（Node 24.22.1，真實 HTTP 伺服器＋記憶體資料庫，腳本在工作階段暫存目錄，未加入專案）：未登入的 chunked `POST /api/pages` 被讀入 7.0 MiB 才回 401；上傳額度用盡後 chunked 上傳讀入 4.0 MiB 才回 429；延遲的改密碼請求在本人改密碼、攻擊者 session 已 401 之後仍回 204 並奪回帳號；被移出共用名單的成員延遲中的 `PUT content` 回 200、留言回 201；A 重送操作拿到 B 的 v3 當基準後把 B 的內容覆蓋成 v4；降為唯讀前後資料庫 stamp 相同。同帳號另一裝置走同一條同步路徑時原本就會正確回 409（收據被取代），這一點與 codex 報告的描述不同。修正後同一份腳本九項都不再重現。
- 自動化測試：新增 `tests/server/lateBody.test.ts`（9 項，含 codex 複核後補的「驗證期間密碼被變更或帳號被停用的登入」；其餘 8 項：未登入與超過限流時不讀內容、延遲的改密碼、兩個並行的改密碼只成功一個、目前密碼限流與登入失敗不記錄輸入內容、成員被移除／降級後延遲的內文／改名／留言、被停用帳號與被降級管理者的延遲請求、並行上傳與容量上限）、`tests/server/shareSync.test.ts`（3 項：`applied` 與標題變更、stamp 含角色、提及標題的隱藏與補回）；`tests/client/offline.test.ts` 加 2 項（重送後列為衝突、重送後取代本機副本）、`tests/client/outbox.test.ts` 加 1 項（只有角色改變時更新資料庫、資料列與待同步草稿的權限）。既有測試配合修改：`tests/server/auth.test.ts` 的雜湊前綴、`tests/server/shares.test.ts` 兩處同步回應多了 `applied`、`tests/server/offline.test.ts` 的輔助函式帶上 `repeatAware`。
- 實際命令（Node 22.23.1／npm 10.9.8，裝在工作階段暫存目錄）：`npm run check`（typecheck、lint、**41 檔／311 tests**、build）全部通過，exit 0（codex 複核後的修正完成後重跑的結果；第一輪修正完成時為 310 tests）。
- 容器（獨立專案與暫用 volume，自簽憑證，不動 `notes_notes-data`）：`NOTES_PORT=18090 NOTES_HTTPS_PORT=18443 NOTES_TLS_CERT_FILE=… NOTES_TLS_KEY_FILE=… docker compose -p notes-review-fix-check -f compose.yaml -f compose.https.yaml up -d --build --wait`，app 與 nginx 皆 healthy，`/healthz` 兩端 200。
  - `docker compose … config`：加上 overlay 後即使 `NOTES_BIND=0.0.0.0`，app 的連接埠仍是 `127.0.0.1`；不加 overlay 時照 `NOTES_BIND`；`NOTES_MEMORY_LIMIT=2g` 轉成 `mem_limit`，預設 0 時不產生限制。
  - `node scripts/check-app.mjs http://127.0.0.1:18090`：40 項檢查通過（exit 0）。
  - 經 nginx 的未登入 chunked 6 MB `POST /api/pages`：回 401，只上傳了約 256 KB 就結束。
  - 暫存的功能腳本（經 HTTPS）9 項全過：註冊且 cookie 帶 `Secure`／`HttpOnly`；上傳 20 MB；同時 8 個上傳全部 201；下載為 attachment＋`sandbox`＋`nosniff`；已登入的 chunked 10 MB JSON 回 413；延遲的改密碼請求回 401、本人新密碼可登入、攻擊者指定的密碼不能；公開連結可讀；同一來源保留 110 條連線時有 10 條與之後的請求回 429，釋放後恢復 200。
  - 停掉 app 後請求 `/s/<token>/x`（帶含 token 的 `Referer`）與 `/api/public/<token>/pages/abc` 得到 504／502。nginx 寫出 `[error]` 等級的訊息，其中請求行、上游網址與 referrer 都顯示為 `/s/-`、`/api/public/-`；nginx 與 app 的紀錄中都找不到該 token。app 紀錄有 `user registered`、`login`、`login failed`、`password changed`、`public link enabled`。
  - 過濾程式啟用後 nginx 仍是容器的主程序（PID 1），`docker compose stop https` 立即結束、exit code 0。
  - 補充（codex 第三次複核後）：app 運作時 `/%73/<token>` 與 `/api/%70ublic/<token>` 都回 200（前綴以百分比編碼書寫仍到得了同一頁）。停掉 app 後依序請求 `/%73/<token>`、`/api/%70ublic/<token>`、`/%61pi/public/<token>/pages/x`、token 第一個字元編碼的 `/s/…/x`、一般的 `/s/<token>` 與 `/api/public/<token>`，每個都帶含 `/%73/<token>` 的 `Referer`：nginx 的 `[error]` 行中，含 `%` 的請求行、上游網址與 referrer 都只剩 `-`，其餘顯示為 `/s/-`、`/api/public/-`；nginx 與 app 的紀錄都找不到 token 或其片段，存取紀錄（nginx 正規化後的路徑）也都已遮蔽。
  - 驗證後 `down -v --rmi local` 移除。
- 沒有驗證的部分：沒有真實瀏覽器實測（重送後的衝突畫面、編輯器重新載入、成員看到的提及標記都只有單元測試與 API 層測試）；既有的瀏覽器腳本（`check-share.mjs`、`check-offline-*.mjs` 等）這次沒有重跑；上傳排隊只測到 8 個並行的小／中型檔案，沒有量測 90 MB 檔案並行時的記憶體用量；`NOTES_MEMORY_LIMIT` 只確認設定有轉成容器限制，沒有在限制下跑過上傳；nginx 的連線上限在 Docker Desktop 上所有連線都來自同一個閘道位址，沒有驗證多個真實來源的情形；實體手機、Safari、Firefox 與正式環境沒有驗收。
- **codex 複核（同日）**：codex 重跑 typecheck、lint、test 皆通過，確認原五項中上傳預讀、延遲改密碼、資料庫降權已解決，並提出四點，全部已修正：(1) 改密碼撤銷 session 後，進行中的舊密碼登入仍會簽發 session → 登入改為在最後一次等待之後、於交易內確認密碼雜湊未變且帳號未停用才簽發；(2) `error_log crit` 仍可能在 `alert` 等級記下請求行 → 改為過濾 nginx 的標準錯誤輸出，各等級都遮蔽（上面的容器實測是這個做法的結果）；(3) 舊版前端忽略 `applied`，仍會覆寫 → 前端以 `repeatAware` 表明支援，未表明者在「重送且頁面已前進」時回 409；(4) 成員存回時提及標題被改成目標頁現在的名稱、目標頁刪除後變成空白 → 改從該頁目前儲存的內文補回原本的標題快照。對應測試已加入 `lateBody.test.ts` 與 `shareSync.test.ts`。
- **codex 第二次複核（同日）**：確認上述 (1)(3) 已解決，再提出三點，全部已修正：(a) token 以百分比編碼書寫時過濾程式遮蔽不到 → 改為遮蔽 `/s/` 與 `/api/public/` 後面整個路徑片段；容器實測：以 `%HH` 改寫 token 第一個字元的網址在 app 運作時公開 API 回 200，停掉 app 後 nginx 的 `[error]` 行與存取紀錄都只有 `/s/-`、`/api/public/-`，紀錄中找不到 token 的其餘部分；(b) 舊雜湊升級期間兩個同時進行的正確登入有一個誤回 401 → 雜湊不同時改以輸入的密碼對新雜湊再驗證後重新確認；(c) 同一頁面的多個提及被補成同一個標題快照 → 改為逐一配對（依區塊與位置，其次取未被認領的快照），測試涵蓋同段兩個不同快照、區塊重排、刪除與提及被移到別的區塊。修正後 Node 22.23.1 的 `npm run check` 再次通過（41 檔／311 tests）。
- **codex 第三次複核（同日）**：確認登入與提及快照已通過，提及配對的剩餘限制（見 ARCHITECTURE）可以接受；再提出一點：路由前綴本身以百分比編碼書寫（`/%73/<token>`）仍可避開過濾 → 過濾程式改為凡含 `%` 的字詞整個不寫出。容器實測結果見本段容器項目的補充。
- **發布前檢查（使用者指定 1.1.8 並指示移除未使用依賴之後）**：以 npm 10.9.8 執行 `npm uninstall fflate markdown-it tar @types/markdown-it`，lock 只減少這四個套件與它們獨有的 12 個相依套件，其他套件版本不變；`npm version 1.1.8 --no-git-tag-version`；`src/shared/releases.ts` 與 `docs/releases/1.1.8.md` 加入更新資訊。Node 22.23.1 下 `npm run check` 通過（41 檔／311 tests、build），`npm audit --omit=dev` 0 項。容器：`docker compose -p notes-release-118-check -f compose.yaml -f compose.https.yaml up -d --build --wait`（映像內 `npm ci` 依新的 lock 安裝並建置）兩個容器皆 healthy，`/healthz` 兩端 200，`GET /api/version` 回報 1.1.8 且第一筆更新資訊是 1.1.8；`node scripts/check-app.mjs http://127.0.0.1:18090` 40 項通過；暫存的功能腳本 9 項全過。驗證後 `down -v --rmi local` 移除。這一步沒有重跑百分比編碼的紀錄遮蔽實測（`compose.https.yaml` 自上次實測後沒有再改）。正式環境尚未部署。

## 強制更新（先儲存再出現、不能延後）與更新紀錄視窗（2026-11-11，版本 1.1.7）

- 使用者要求：(1) 更新公告改成先強制儲存使用者尚未儲存的內容，再出現更新視窗，取消「暫不更新」，一律都要更新；(2) 左下角版號原本點擊是檢查更新，改成以 Modal 顯示更新紀錄，讓使用者知道哪個版本更新了什麼。
- 範圍：`src/client/updates/AppUpdates.tsx` 重寫流程；更新資訊清單由 `src/server/releases.ts` 搬到 `src/shared/releases.ts`（伺服器與前端共用，`versionInfo` 仍在 `src/server/releases.ts`，`/api/version` 的回應不變）。沒有 migration，沒有新增或升級任何依賴。以下實測在版號仍為 1.1.6 時完成；使用者指定 1.1.7 後只改了版號、更新資訊與文件，並重跑本機檢查與容器檢查（見本段最後的「發布前檢查」）。
- 行為：發現新版 → 執行 update guards（保存筆記標題／內文）、等候 mutations 與附件上傳 → 全部通過才顯示更新視窗；視窗只有「立即更新」，沒有關閉按鈕，Esc 與點擊外側無效。無法代為儲存的內容（未送出的留言、開著的設定表單、編輯中的資料格、衝突、輸入法組字）存在時，視窗先不出現、每 2 秒重試，更新紀錄視窗說明原因。按「立即更新」時再儲存一次；離線時視窗暫時退下。這兩點（等待而不強制送出、離線退下）是實作時的判斷，已向使用者說明。
- 自動化測試：`tests/client/appUpdates.test.tsx` 改寫為 9 項（先儲存再出現並帶更新資訊；視窗只有一個按鈕、Esc 與重新檢查都關不掉；有未完成內容時不出現、更新紀錄說明原因、完成後自動出現；視窗開啟後又有未完成內容時退下再回來；輸入法組字結束後才儲存與出現；離線退下、連線回來；版號按鈕顯示本介面的更新紀錄、標示目前版本、不含更新的版本、不要求更新；伺服器連不上仍能看更新紀錄；啟用失敗可重試）。`tests/server/health.test.ts` 的版本資訊測試不變並通過。
- 實際命令（Node 22.23.1）：`npm run check`（typecheck、lint、**39 檔／296 tests**、build）全部通過。
- 瀏覽器實測：改寫既有的 `scripts/check-app-update.mjs`（playwright-core 驅動系統 Chrome，headless，macOS；另建高一個 patch 版本的前端與本機代理，模擬伺服器升級），對「建置後以空資料目錄啟動的 `dist/server/index.js`」與下述容器各跑一次，皆 **6 項 PASS**、沒有頁面錯誤：點左下角版號出現「更新紀錄」，列出目前版本（有標示）與先前版本，沒有更新視窗；輸入草稿後發布新版，更新視窗出現時草稿已保存在此裝置（IndexedDB）；視窗只有「立即更新」，Esc、點擊外側、再過一分鐘都仍在；新版下載失敗時顯示錯誤、可重試，成功後切到新版並保留登入、待同步草稿與附件快取；另一個分頁不會被自動重新載入，出現自己的更新視窗後按更新才切換，舊版介面快取之後才清理；手機寬度側欄顯示版號。截圖（更新視窗、更新紀錄）已人工檢視。
- 容器：`NOTES_PORT=18090 docker compose -p notes-update-check up -d --build --wait`（獨立專案與暫用 volume，不動 `notes_notes-data`）healthy，`/healthz` 200，`GET /api/version` 回報 1.1.6 與更新資訊（搬移後內容相同）；`node scripts/check-app-update.mjs http://127.0.0.1:18090` 6 項 PASS；`node scripts/check-app.mjs http://127.0.0.1:18090` 40 項檢查通過（exit 0）。驗證後 `down -v --rmi local` 移除。
- 沒有驗證的部分：瀏覽器實測裡草稿在視窗出現前已保存，但該流程中一般的自動保存也會先發生，「由更新流程觸發儲存」的先後順序是由單元測試確認的；有未完成內容時的等待、離線退下只有單元測試，沒有瀏覽器實測；真實輸入法只以模擬事件測試；實體手機、Safari、Firefox 與正式環境沒有驗收；正式環境的第一次強制更新要等部署下一個版本時才會發生；其他既有瀏覽器腳本（`check-find.mjs`、`check-share.mjs` 等）這次沒有重跑。正式環境尚未部署。
- 發布前檢查（版號 1.1.7，Node 22.23.1，含下一段的右鍵調整）：`package.json` 與 `package-lock.json` 以 `npm version 1.1.7 --no-git-tag-version` 更新，沒有調整任何依賴版本；`src/shared/releases.ts` 新增 1.1.7 的更新資訊，發布說明見 `docs/releases/1.1.7.md`。`npm run check`（typecheck、lint、39 檔／296 tests、build）全部通過，建置出的 `sw.js` 版號為 1.1.7。容器：`NOTES_PORT=18090 docker compose -p notes-release-check up -d --build --wait`（獨立專案，不動 `notes_notes-data`）healthy，`/healthz` 200，`GET /api/version` 回報 1.1.7 與本版更新資訊，`scripts/check-app-update.mjs` 6 項 PASS；移除後重建一個全新的實例，`scripts/check-selection-context.mjs` 5 項通過、`scripts/check-app.mjs` 40 項檢查通過；驗證後已移除。

## 選取文字後右鍵恢復瀏覽器選單（2026-11-11，版本 1.1.7）

- 背景：使用者發現電腦上選取文字、格式面板出現後，右鍵沒有反應。原因是 1.0.2（commit `46ecfa5`）加入的攔截：桌面、可編輯頁面、內文有選取時，右鍵被取消並改為開啟格式面板；面板在選取時本來就已顯示，所以看起來像右鍵失效（當時要按 Shift+右鍵才有瀏覽器選單）。手機、唯讀頁面、沒有選取時原本就不攔截。使用者選擇直接拿掉攔截。
- 範圍：只改前端，`src/client/features/editor/SelectionTools.tsx` 移除 `contextmenu` 監聽；選取時自動出現的格式面板、點擊標記開啟討論、頁面其他地方的自訂右鍵選單（`ContextMenu.tsx`）都不變。沒有 API、migration，沒有新增或升級任何依賴。實測在版號仍為 1.1.6 時完成，與上一段的強制更新一起以 1.1.7 發布（發布前檢查見上一段）。
- 自動化測試：`tests/client/selectionTools.test.tsx` 既有的一項由「桌面選取右鍵被攔截」改為「不被攔截（有沒有按 Shift 都一樣）」。
- 實際命令（Node 22.23.1）：`npm run check`（typecheck、lint、**39 檔／293 tests**、build）全部通過。
- 瀏覽器實測：新增 `scripts/check-selection-context.mjs`（playwright-core 驅動系統 Chrome，headless，macOS），對「建置後以空資料目錄啟動的 `dist/server/index.js`」與下述容器各跑一次，皆 **5 項通過**、沒有頁面錯誤：雙擊選取文字後格式面板照常出現；對選取的文字按右鍵，`contextmenu` 事件沒有被取消、選取與格式面板仍在、頁面的自訂右鍵選單沒有出現；Shift+右鍵相同；沒有選取時在內文按右鍵不被攔截；內文以外的空白處按右鍵仍是頁面的自訂選單。先以修改前的程式建置跑同一支腳本，在「對選取的文字按右鍵」那一步失敗（事件被攔下），確認腳本測得到這個行為。
- 容器：`NOTES_PORT=18090 docker compose -p notes-context-check up -d --build --wait`（獨立專案與暫用 volume，不動 `notes_notes-data`）healthy，`/healthz` 200；`node scripts/check-selection-context.mjs http://127.0.0.1:18090` 5 項通過；`node scripts/check-app.mjs http://127.0.0.1:18090` 40 項檢查通過（exit 0）。驗證後 `down -v --rmi local` 移除。
- 行為上的取捨：格式面板被關掉（例如按 Esc）而文字仍選取時，原本可以用右鍵把面板叫回來，現在要重新選取。
- 沒有驗證的部分：headless 看不到瀏覽器自己的右鍵選單，只確認事件沒有被取消；Windows／Linux、Safari、Firefox 與正式環境沒有驗收；其他既有瀏覽器腳本（`check-find.mjs`、`check-share.mjs` 等）這次沒有重跑。

## 瀏覽器分頁的標題與圖示跟著頁面（2026-11-11，版本 1.1.6）

- 範圍：只改前端（新增 `src/client/app/documentHead.ts`，接入 `PageRoute.tsx` 與 `PublicView.tsx`）。沒有 API、migration，沒有新增或升級任何依賴，CSP 不變。以下實測在版號仍為 1.1.5 時完成；使用者指定 1.1.6 後只改了版號、更新資訊與文件，並重跑本機檢查與容器檢查（見本段最後的「發布前檢查」）。
- 自動化測試：新增 `tests/client/documentHead.test.tsx` 6 項（標題的寫法與空標題；表情圖示的 SVG 可解析、圖示文字中的標記符號當成文字；標題與圖示跟著變、移除圖示回到 LOGO 且不動 manifest 連結；沒有圖示時保留原本的 LOGO 連結；載入中不動；離開後還原）。
- 實際命令（Node 22.23.1）：`npm run check`（typecheck、lint、**39 檔／293 tests**、build）全部通過。
- 瀏覽器實測：新增 `scripts/check-tab-title.mjs`（playwright-core 驅動系統 Chrome，headless，macOS），對「建置後以空資料目錄啟動的 `dist/server/index.js`」與下述容器各跑一次，皆 **11 項通過**、沒有頁面錯誤：首頁是「Notes」與 LOGO；有圖示的頁面是「Welcome to Notes | Notes」與 👋，圖示連結只有一個、瀏覽器可以解碼；在頁面上改標題後分頁標題跟著變；用圖示選擇器換圖示、移除圖示（回到 LOGO）、再新增圖示都跟著變；從側邊欄切到沒有圖示的頁面是「TEST | Notes」與 LOGO；清空標題是「無標題 | Notes」；資料庫頁面相同；進垃圾桶後還原為「Notes」與 LOGO；公開連結頁相同。headless 沒有分頁列，另把圖示以 16／32／64 px 與 LOGO 並排畫出來截圖，已人工檢視。既有的 `scripts/check-edited-time.mjs`（7 項）與 `scripts/check-find.mjs`（11 項）對本機建置重跑通過。
- 實測中調整：表情符號原本畫得比 LOGO 小一圈，比較幾種排法後改為置中並放大到接近填滿（`font-size` 96、`dominant-baseline="central"`）。
- 容器：`NOTES_PORT=18090 docker compose -p notes-tab-check up -d --build --wait`（獨立專案與暫用 volume，不動 `notes_notes-data`）healthy，`/healthz` 200；`node scripts/check-tab-title.mjs http://127.0.0.1:18090` 11 項通過；`node scripts/check-app.mjs http://127.0.0.1:18090` 40 項檢查通過（exit 0）。驗證後 `down -v --rmi local` 移除。
- 沒有驗證的部分：真正的分頁列外觀（headless 沒有分頁列，只確認標題、圖示連結與圖示可以畫出來）；表情符號在 Windows／Linux／Android 字型下的大小與位置（實測機為 macOS）；Safari、Firefox、實體手機與正式環境；別人共用的頁面（站內成員）沒有另外跑瀏覽器實測（與自己的頁面同一個元件）；其他既有瀏覽器腳本（`check-share.mjs` 等）這次沒有重跑。正式環境尚未部署。
- 發布前檢查（版號 1.1.6，Node 22.23.1）：`package.json` 與 `package-lock.json` 以 `npm version 1.1.6 --no-git-tag-version` 更新，沒有調整任何依賴版本；`src/server/releases.ts` 新增 1.1.6 的更新資訊，發布說明見 `docs/releases/1.1.6.md`。`npm run check`（typecheck、lint、39 檔／293 tests、build）全部通過，建置出的 `sw.js` 版號為 1.1.6。容器：`NOTES_PORT=18090 docker compose -p notes-release-check up -d --build --wait`（獨立專案，不動 `notes_notes-data`）healthy，`/healthz` 200，`GET /api/version` 回報 1.1.6 與本版更新資訊，`scripts/check-tab-title.mjs` 11 項通過，`scripts/check-app.mjs` 40 項檢查通過；驗證後已移除。

## 頂列顯示最後編輯時間（2026-11-11，版本 1.1.5）

- 範圍：只改前端（新增 `src/client/features/page/relativeTime.ts`、`EditedTime.tsx`，接入 `PageRoute.tsx`、`TopBar.tsx`，樣式在 `editor.css`）。沒有 API、migration，沒有新增或升級任何依賴。以下實測在版號仍為 1.1.4 時完成；使用者指定 1.1.5 後只改了版號、更新資訊與文件，並重跑本機檢查與容器檢查（見本段最後的「發布前檢查」）。
- 自動化測試：新增 `tests/client/editedTime.test.tsx` 4 項（分鐘／小時／天的邊界與無條件捨去、滿 7 天顯示日期與跨年、時間比裝置時鐘晚視為剛剛；元件每 30 秒重算並跟著新的編輯時間更新）。
- 實際命令（Node 22.23.1）：`npm run check`（typecheck、lint、**38 檔／287 tests**、build）全部通過。
- 瀏覽器實測：新增 `scripts/check-edited-time.mjs`（playwright-core 驅動系統 Chrome，headless，macOS；把瀏覽器時鐘撥快 4 小時 5 分來模擬舊筆記），對「建置後以空資料目錄啟動的 `dist/server/index.js`」與下述容器各跑一次，皆 **7 項通過**、沒有頁面錯誤：頂列在「已同步」左邊同一列顯示「已於 4 小時前 編輯」，滑鼠停留有完整時間；頁面開著一小時後自動變成「已於 5 小時前 編輯」；在內文打字後立刻變成「剛剛編輯」，保存完成後仍與「已同步」並列；三分鐘後變成「已於 3 分鐘前 編輯」；資料庫頁面不顯示；390 寬的頂列不顯示、改列在頁面選單底部；電腦寬度的頁面選單不重複顯示。截圖（淺色、深色、手機選單）已人工檢視。既有的 `scripts/check-find.mjs` 對本機建置重跑，11 項 PASS（尋找列仍掛在頂列下方）。
- 容器：`NOTES_PORT=18090 docker compose -p notes-edited-check up -d --build --wait`（獨立專案與暫用 volume，不動 `notes_notes-data`）healthy，`/healthz` 200；`node scripts/check-edited-time.mjs http://127.0.0.1:18090` 7 項通過；`node scripts/check-app.mjs http://127.0.0.1:18090` 40 項檢查通過（exit 0）。驗證後 `down -v --rmi local` 移除。
- 已知限制：時間取自頁面的 `updatedAt`，改圖示、封面、全寬、搬移、加入或移除最愛也會讓它變新，不只內文與標題。
- 沒有驗證的部分：別人或其他分頁修改後由版本輪詢帶來的時間更新沒有另外跑瀏覽器實測（與既有的載入新內容同一條路徑）；唯讀共用成員與離線狀態下的顯示沒有另外實測；背景分頁回到前景時的重算只有程式邏輯，沒有實測；沒有在 Safari、Firefox、實體手機或正式環境驗收；其他既有瀏覽器腳本（`check-share.mjs` 等）這次沒有重跑。正式環境尚未部署。
- 發布前檢查（版號 1.1.5，Node 22.23.1）：`package.json` 與 `package-lock.json` 以 `npm version 1.1.5 --no-git-tag-version` 更新，沒有調整任何依賴版本；`src/server/releases.ts` 新增 1.1.5 的更新資訊，發布說明見 `docs/releases/1.1.5.md`。`npm run check`（typecheck、lint、38 檔／287 tests、build）全部通過，建置出的 `sw.js` 版號為 1.1.5。容器：`NOTES_PORT=18090 docker compose -p notes-release-check up -d --build --wait`（獨立專案，不動 `notes_notes-data`）healthy，`/healthz` 200，`GET /api/version` 回報 1.1.5 與本版更新資訊，`scripts/check-edited-time.mjs` 7 項通過，`scripts/check-app.mjs` 40 項檢查通過；驗證後已移除。

## 頁面內尋找與取代（2026-11-11，版本 1.1.4）

- 範圍：只改前端（新增 `src/client/features/editor/findReplace.ts`、`FindBar.tsx`，接入 `PageRoute.tsx`、`TopBar.tsx`、`PageMenuItems.tsx`、`PublicView.tsx`，樣式在 `editor.css`）。沒有 API、migration，沒有新增或升級任何依賴。以下實測在版號仍為 1.1.3 時完成；使用者指定 1.1.4 後只改了版號、更新資訊與文件，並重跑本機檢查與容器檢查（見本段最後的「發布前檢查」）。
- 自動化測試：新增 `tests/client/findReplace.test.tsx` 12 項（比對：不分大小寫、跨樣式、不跨區塊與頁面連結、表格／巢狀／程式碼區塊；高亮與上下一個、搜尋不改動筆記 JSON；從指定位置開始與編輯後重算；單筆取代保留樣式並前進、取代文字含搜尋文字不重複取代、全部取代一次復原、唯讀不取代；尋找列的 Ctrl+F、Enter、取代、Esc、重新開啟保留搜尋文字、唯讀不顯示取代、輸入法組字中不動作、第二次 Ctrl+F 與對話框開啟時不攔截）。
- 實際命令（Node 22.23.1）：`npm run check`（typecheck、lint、**37 檔／283 tests**、build）全部通過。
- 瀏覽器實測：新增 `scripts/check-find.mjs`（playwright-core 驅動系統 Chrome，headless，macOS），對「建置後以空資料目錄啟動的 `dist/server/index.js`」與下述容器各跑一次，皆 **11 項 PASS**、沒有頁面錯誤：⌘F 開啟並聚焦、5 筆結果與計數、尋找列在頂列下方（頁面頂端與捲動後）；Enter／Shift+Enter／箭頭／⌘G 切換，跨粗體的結果、目前結果捲入畫面、收合的折疊列表自動展開、最後一筆回到第一筆；「取代」只改一筆並由自動保存送到伺服器（以 API 讀回內容確認）；「全部取代」改掉其餘 4 筆、顯示「已取代 4 處」、粗體樣式保留；Esc 關閉、高亮清除、焦點回內文，⌘Z 一次還原全部取代並保存；頁面選單「尋找與取代」可開啟且保留上次搜尋文字，在尋找欄位再按 ⌘F 會關閉；雙擊選取文字後開啟會帶入並從該處開始；390 寬不超出畫面；資料庫頁面不出現尋找列；深色模式；公開連結可尋找、沒有取代按鈕。截圖（淺色、深色、手機、公開連結）已人工檢視，與使用者提供的 Notion 截圖版面相符。
- 實測中發現並修正：(1) 雙擊選字後數十毫秒內按 ⌘F 時，編輯器內部的選取狀態尚未同步，帶不到選取文字；改為直接讀畫面上的選取範圍，唯讀頁面也因此可帶入。(2) 頁面在最上方時（上方有離線狀態列）尋找列蓋住頂列右側按鈕；改為掛在頂列下方。
- 容器：`NOTES_PORT=18090 docker compose -p notes-find-check up -d --build --wait`（獨立專案與暫用 volume，不動 `notes_notes-data`）healthy，`/healthz` 200；`node scripts/check-find.mjs http://127.0.0.1:18090` 11 項 PASS；`node scripts/check-app.mjs http://127.0.0.1:18090` 40 項檢查通過（exit 0）。驗證後 `down -v --rmi local` 移除。
- 沒有驗證的部分：真實輸入法（注音等）在尋找欄位的組字只以 jsdom 模擬事件測試；瀏覽器「交還內建尋找」只確認尋找列關閉且事件未被攔截，headless 無法觀察瀏覽器自己的尋找介面；Windows／Linux 的 Ctrl+F 只有 jsdom 測試（實測機為 macOS）；沒有在 Safari、Firefox、實體手機或正式環境驗收；唯讀共用成員（站內帳號）的頁面沒有另外跑瀏覽器實測（與公開連結共用同一個 `canReplace=false` 路徑，另有單元測試）；其他既有瀏覽器腳本（`check-share.mjs` 等）這次沒有重跑。正式環境尚未部署。
- 發布前檢查（版號 1.1.4，Node 22.23.1）：`package.json` 與 `package-lock.json` 以 `npm version 1.1.4 --no-git-tag-version` 更新，沒有調整任何依賴版本；`src/server/releases.ts` 新增 1.1.4 的更新資訊，發布說明見 `docs/releases/1.1.4.md`。`npm run check`（typecheck、lint、37 檔／283 tests、build）全部通過，建置出的 `sw.js` 版號為 1.1.4。容器：`NOTES_PORT=18090 docker compose -p notes-find-check up -d --build --wait`（獨立專案，不動 `notes_notes-data`）healthy，`/healthz` 200，`GET /api/version` 回報 1.1.4 與本版更新資訊，`scripts/check-find.mjs` 11 項 PASS，`scripts/check-app.mjs` 40 項檢查通過；驗證後已移除。

## 封面與標題間距、桌面封面撐滿內容區（2026-11-11，版本 1.1.3）

- 範圍：只改前端版面（`PageHeader.tsx`、`PublicView.tsx`、`editor.css`、`database.css`）。沒有 migration，沒有新增或升級任何依賴。以下實測在版號仍為 1.1.2 時完成；使用者指定 1.1.3 後只改了版號、更新資訊與文件，並重跑本機檢查與容器檢查。
- 標題間距：使用者截圖顯示有封面、沒有圖示的頁面，標題貼在封面下緣。原因是標題區只要有封面就上移 36px（原意是讓圖示壓在封面邊緣），沒有圖示時連標題一起上移。改為只有設定圖示時才上移；沒有圖示時標題距封面 40px。
- 圖示與讀者視圖：同時發現有圖示時，圖示壓在封面上的上半部被封面蓋住（封面是定位元素），改為圖示顯示在封面之上。唯讀與共用編輯的讀者沒有「新增圖示」那一列，有封面時保留同樣高度，標題位置與擁有者一致。手機的圖示較小，上移量改為 28px（圖示高度的一半）。
- 標題間距實測（Node 22.23.1 建置後以空資料目錄啟動 `dist/server/index.js`，playwright-core 驅動系統 Chrome，深色模式，1280 與 390 寬）：擁有者頁面與公開連結頁面，一般筆記與資料庫，沒有圖示時標題距封面皆 40px；有圖示時圖示與封面重疊 36px（手機 28px）、圖示到標題 36px；沒有封面的頁面位置不變；沒有頁面錯誤。截圖確認圖示完整顯示。
- 封面撐滿：依使用者指示，桌面（≥768px）的封面撐滿整個內容區（側邊欄右側到視窗右緣；公開連結頁為導覽欄右側），不再只有 900px 閱讀欄寬；手機維持原本的滿版寬、160px 高。封面高度不變（30vh，200–320px）。
- 撐滿的做法：桌面的封面脫離文字流，左右貼齊已定位的頁面容器，標頭以等高的 padding 保留位置；公開連結頁的內文外多一層 `public-main` 作為容器。資料庫頁原本的封面負 margin 規則已不需要，移除。
- 小圖片：圖片比封面窄時（`background-size: cover`）等比例放大到填滿寬度、上下裁切，不留空白也不變形；放大倍數大時會變模糊。「調整位置」仍可上下移動要顯示的部分。
- 撐滿實測（方式同上，1280、1920 與 390 寬）：擁有者與公開連結頁的一般筆記、全寬筆記、資料庫、上傳 600×300 圖片的封面（含有導覽欄的公開頁），封面左右皆與內容區邊緣相同、緊接頂列、沒有水平捲動；標題與圖示間距與上述相同；手機封面仍為 390×160。互動：滑到封面按「調整位置」拖曳後儲存，API 的 coverPosition 由 50 變為 25；圖示選擇器可開啟；編輯器的區塊把手仍貼齊區塊左側；沒有頁面錯誤。
- 發布前檢查（版號 1.1.3，Node 22.23.1）：`npm run check`（typecheck、lint、**36 檔／271 tests**、build）全部通過。容器：`NOTES_PORT=18090 docker compose -p notes-cover-check up -d --build --wait`（獨立專案，不動 `notes_notes-data`），容器 healthy，`/healthz` 200，`GET /api/version` 回報 1.1.3 與本版更新資訊；`node scripts/check-app.mjs http://127.0.0.1:18090`：**40 項 PASS**。完成後以 `down -v --rmi local` 移除。
- 沒有驗證的部分：量測用的瀏覽器腳本是臨時寫的，沒有加入 `scripts/`；沒有新增自動化測試（jsdom 不計算版面）。沒有在 Safari、Firefox、實體手機或正式環境驗收；既有的瀏覽器腳本（`check-share.mjs` 等）這一版沒有重跑。正式環境尚未部署。

## 公開連結與「知道連結的本站帳號」共用一個連結（2026-11-11，版本 1.1.2）

- 範圍：公開連結成為主開關，開啟後才能設定登入的本站帳號開啟同一個連結時的權限；頁面網址本身不再給任何權限；未登入者的行為不變。migration `0011_share_single_link`。沒有新增或升級任何依賴。以下檢查在版號仍為 1.1.1 時完成；使用者指定 1.1.2 後只改了版號、更新資訊與文件，並重跑本機檢查與容器檢查（`/api/version` 回報 1.1.2）。
- 本機檢查（Node 22.23.1）：`npm run typecheck`、`npm run lint`、`npm test`（**36 檔／271 tests**）、`npm run build` 全部通過。
- 測試：`tests/server/shares.test.ts` 的「what the public link gives a signed-in account」三項——公開連結關閉時設定帳號角色得 400；只有擁有者能設定；設定後只知道頁面網址仍是 404，未登入者照舊讀到公開內容且不能呼叫開啟端點（401）；登入的帳號查詢連結得到 `{ account: true }` 但不因此取得權限，開啟端點缺 CSRF 得 403、錯誤 token 得 404，開啟後取得角色（範圍照舊、唯讀不能寫、可留言），列入「與我共用」與 manifest，擁有者看得到開啟過的帳號；可編輯時能改內文與資料列但不能改結構、新增子頁、刪除或管理分享，與個別成員角色取較高者，檔案要開啟連結後才可讀；自行移除後失去存取，再開啟連結才回來；改回 null、關閉公開連結、移至垃圾桶都立即失效並清空開啟紀錄，重新開啟為新網址且帳號設定歸零；沒有帳號角色時，名單外的登入帳號讀到公開內容，擁有者與個別成員被帶到頁面；已停用帳號的 session 不改變公開回應。`tests/server/databaseMigration.test.ts` 驗證 0011：有公開連結者不變，沒有公開連結者清除帳號設定與開啟紀錄，個別成員保留，可重複執行。`tests/client/sharing.test.tsx`：公開連結關閉時沒有帳號選項，開啟後才出現，只有一個連結且不顯示頁面網址，關閉後設定歸零；登入帳號被帶入時依序呼叫公開端點、`/api/auth/me`、`POST /api/shares/open` 並導向 `/p/<id>`。
- 容器：`NOTES_PORT=18090 docker compose -p notes-m10-check up -d --build --wait`（獨立專案，不動 `notes_notes-data`），容器 healthy，`/healthz` 200；`node scripts/check-app.mjs`：**40 項 PASS**。完成後以 `down -v --rmi local` 移除。
- 真實 Chrome（本機 dist 伺服器、全新資料目錄）：`scripts/check-share.mjs` 9 段全部 PASS，其中改寫的一段：未設定帳號權限時登入的名單外帳號開啟公開連結看到唯讀公開頁；擁有者在公開連結下方選「皆可編輯」，視窗只有一個連結且沒有頁面網址；只知道頁面網址仍 404，開啟公開連結後被導向 `/p/<id>` 並可編輯，修改同步到擁有者，列在「與我共用」；子頁連結導向對應頁面；未登入者用同一連結仍只能閱讀；擁有者看到 2 個帳號開啟過；改回「與未登入相同」後立即 404、只能看公開頁；關閉公開連結後帳號選項消失、存取與舊網址失效，重新開啟為新網址且設定歸零；個別成員不受影響。既有 5 支瀏覽器腳本（`check-offline-m9`、`check-offline-sync`、`check-annotation-removal`、`check-sidebar-menu`、`check-app-update`）回歸全部 PASS。
- 沒有驗證的部分：同 M10 段落（實機、行動裝置、反向代理後的限流等）；這一項沒有做獨立審查；沒有以真實的 1.1.1 資料庫檔案做升級演練（只有測試中的合成資料）。正式環境尚未部署。

## 知道連結的本站帳號可唯讀或編輯（2026-11-10，版本 1.1.1）

- 範圍：使用者在 1.1.0 發布後要求於「與本站帳號共用」新增「知道連結的人皆可編輯／唯讀」。實作為已登入本站帳號的連結存取（`page_shares.account_role`、`share_visitors`，migration `0010_share_account_link`）；未登入的公開連結不變。沒有新增或升級任何依賴。
- 本機檢查（Node 22.23.1／npm 10.9.8，做法同下一段）：`npm run typecheck`、`npm run lint`、`npm test`（**36 檔／268 tests**）、`npm run build` 全部通過；`git diff --check` 無問題。
- 新增測試：`tests/server/shares.test.ts` 兩項——開放為唯讀後，名單以外的帳號開啟網址即取得唯讀權限（範圍照舊、不能寫入、可留言），開啟前不出現在任何清單，開啟後列入「與我共用」與 manifest 且摘要與頁面回應相等，擁有者看得到開啟過的帳號，未登入仍 401，只有擁有者能設定；開放為可編輯後任何帳號可改內文與資料列但仍不能改結構、新增子頁、刪除或管理分享，與個別成員的角色取較高者，檔案要先開過頁面才可讀，自行移除後再開啟會回到清單，關閉後透過連結進來的帳號立即失效而個別成員不受影響、開啟紀錄清空。`tests/client/sharing.test.tsx` 的分享視窗測試增加選擇「皆可編輯」、顯示頁面網址與開啟過的帳號、改回「不開放」。
- 容器：`NOTES_PORT=18090 docker compose -p notes-m10-check up -d --build --wait`（獨立專案，不動 `notes_notes-data`），容器 healthy，`/healthz` 200，`/api/version` 回報 1.1.1；`node scripts/check-app.mjs`：**40 項 PASS**。
- 真實 Chrome：`scripts/check-share.mjs` 增加一段（共 9 段，全部 PASS）：開放前名單以外的帳號得到 404；擁有者在分享視窗選「知道連結的人皆可編輯」並看到頁面網址；第四個帳號登入後開啟網址，頁面標示可編輯，修改同步到擁有者，重新載入後列在「與我共用」；未登入仍 401；擁有者看到「1 個帳號開啟過」；改為「不開放」後該帳號立即 404 且清單清空。既有 5 支瀏覽器腳本回歸全部 PASS。
- 沒有驗證的部分：同 M10 段落；另外這一項沒有做獨立審查。正式環境尚未部署。

## M10 分享：公開連結與站內帳號共用（2026-11-10，版本 1.1.0）

- 範圍：使用者以 plan 模式確認並核可的 M10：公開連結（唯讀、無留言、可停用）、以 email 與站內帳號共用（唯讀／可編輯，皆可留言與表情）、可選範圍、可編輯者只改內容、共用筆記也可離線。新增 migration `0009_shares`；沒有新增或升級任何依賴。
- 本機檢查（Node 22.23.1／npm 10.9.8，安裝於暫存目錄後以 `PATH=<暫存>/node_modules/node/bin:<暫存>/node_modules/.bin:$PATH npm run check` 執行）：`npm run typecheck`、`npm run lint`、`npm test`（**36 檔／266 tests**）、`npm run build` 全部通過；`git diff --check` 無問題。開發期間另以本機預設的 Node 24.22.1 反覆執行，結果相同。保留既有的 SQLite experimental 與 Vite 大 bundle 提示。
- 新增伺服器測試 `tests/server/shares.test.ts`：分享管理只限擁有者；以 email 加成員的 404 與限流；我分享的與分享給我的清單；成員看到的頁面不含擁有者的組織資訊；三種範圍對頁面、資料庫與資料列；巢狀分享取最高角色；以隨機樹檢查權限解析與範圍列舉一致；可編輯與唯讀各自能做的事，其餘一律 404；垃圾桶、擁有者停用、移除後失效；資料庫讀取與 `row.*`／`property.*`／`view.*` 操作的權限；留言作者與每人表情；刪除討論的權限；唯讀成員的討論不改動頁面內容與版本（夾帶的區塊內容被忽略）、不能解決別人的討論、每人表情與每頁討論數有上限、時間不能任意回溯；成員存檔 130 次後擁有者的版本仍在頁面歷史；垃圾桶中可移除成員；降級後重送草稿只得到目前可見的狀態；附件歸屬與引用檢查；manifest 與頁面回應的摘要相等；成員草稿的同步與衝突；撤銷後重送 `operationId` 不回任何資料；公開連結的內容清理、檔案標頭、404 一致性、唯讀、停用與換網址、垃圾桶清除、限流。
- 其他新增測試：`tests/shared/shares.test.ts`（範圍規則、公開內容清理含一般連結與表格內的頁面提及、每人表情與舊紀錄、摘要含角色）；`tests/client/sharing.test.tsx`（分享視窗、公開頁面不查詢登入狀態、公開的資料庫唯讀、成員的資料庫權限、共用筆記的離線下載、不可新增子頁、草稿不混入自己的頁面樹、降級與撤銷、與我共用清單）；`tests/client/selectionTools.test.tsx` 增加唯讀成員選字留言：只送出引文與區塊識別碼、編輯器文件不變、畫面在被留言的區塊標示引文。`tests/client/offlineStatus.test.tsx` 修正既有的時序競賽（平行執行時偶發失敗），改為等 manifest 請求送出後再回應。
- 容器：以獨立專案執行 `NOTES_PORT=18090 docker compose -p notes-m10-check up -d --build --wait`（不動本機既有的 `notes_notes-data` volume），容器 healthy；`curl http://127.0.0.1:18090/healthz` 回 200，`/api/version` 回報 1.1.0。`node scripts/check-app.mjs http://127.0.0.1:18090`：**40 項 PASS**（新增 9 項：分享端點需登入、未知公開連結一律 404 且唯讀、公開頁面與公開 API 標示不索引、一般頁面不受影響）。每支瀏覽器腳本前都以 `docker compose -p notes-m10-check down -v` 重建全新資料。
- 真實 Chrome（桌面 1280×900、localhost；`NOTES_PLAYWRIGHT_MODULE=<暫存>/node_modules/playwright-core/index.mjs NOTES_CHROME_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' node scripts/check-share.mjs http://127.0.0.1:18090`）。新腳本以四個互相隔離的瀏覽器情境（擁有者、可編輯者、唯讀者、匿名訪客）執行，8 段全部 PASS：
  1. 擁有者在分享視窗設定範圍、開啟公開連結、加入兩位成員；不存在的帳號被拒絕。
  2. 可編輯者從「與我共用」開啟，修改內文、儲存格並新增資料列；擁有者開著的頁面自動出現修改；成員看不到分享按鈕、新增欄位與編輯視圖。
  3. 唯讀者的編輯器與標題不可輸入；選字後以浮動工具列留言並加表情；頁面的內容與版本都沒有改變（內文沒有任何標記），唯讀者與擁有者的畫面都依引文標示出被留言的文字；唯讀者直接寫入內文回 403；擁有者看到作者，兩人的表情合計為 2。
  4. 匿名訪客開啟公開連結：文件帶 `X-Robots-Tag`；圖片經公開檔案端點載入；沒有留言與標記；私人頁面的標題不在送出的內容中；範圍內連結可前往子頁與資料庫；只使用 `/api/public/…`（與 `/api/version`）；需登入的端點一律 401。
  5. 關閉公開連結後舊網址失效；重新開啟為新網址。
  6. 可編輯者離線編輯共用子頁，離線重新載入後仍在，恢復連線後同步到擁有者。
  7. 可編輯者離線期間被移除：修改沒有寫入擁有者的頁面，草稿留在「離線與同步」可匯出，頁面與附件不再可讀，「與我共用」不再列出。
  8. 全程沒有未捕捉的前端錯誤。
- 回歸（同一映像、各自全新資料）：`scripts/check-offline-m9.mjs`（8 段）、`scripts/check-offline-sync.mjs`（3 段）、`scripts/check-annotation-removal.mjs`（3 段）、`scripts/check-sidebar-menu.mjs`、`scripts/check-app-update.mjs`（4 段，1.1.0 → 暫存測試版 1.1.1）全部 PASS。
- HTTPS overlay：以暫存的自簽憑證執行 `docker compose -p notes-m10-check -f compose.yaml -f compose.https.yaml up -d --build --wait`，兩個容器 healthy；以 `curl -k` 請求 `/s/<43 字元>`、`/api/public/<43 字元>/pages/…` 等位址後，`docker compose logs https` 的存取紀錄顯示為 `/s/-`、`/api/public/-/pages/…`，其他路徑照常記錄。
- 獨立審查：實作完成後由另一個 Claude 工作階段唯讀審查整份差異，並以自行撰寫的測試（放在暫存目錄）實際執行驗證。結論：陌生人、匿名訪客、公開連結持有者與前成員沒有任何可讀寫規則以外內容的途徑；範圍判定、SQL、DTO、生命週期、公開 API 都符合規則。指出兩項高風險、三項中風險與數項低風險，都是「成員對擁有者的頁面能做超出規則的事」，已全部修正並補測試後重跑上述所有檢查：(高) 唯讀成員可藉留言標記把任意內容寫進頁面並使頁面無法開啟——改為唯讀成員完全不寫入頁面，標示改由畫面依引文定位，並為編輯器加上錯誤邊界；(高) 可編輯者可用大量存檔擠掉擁有者的歷史版本——擁有者與成員的版本分開保留；(中) 唯讀留言使正在編輯的人遇到版本衝突——隨第一項消失；(中) 內建 nginx 的存取紀錄含公開連結 token——已遮蔽並實測；(中) 唯讀成員可解決他人的討論、無上限加表情、佔滿討論額度、回溯時間——已限制；(低) 公開內容中連到範圍外頁面的一般連結帶有頁面 id、降級後重送草稿得到當時的回應、垃圾桶中無法移除成員、附件清單連結未限制來源——已修正。未修正而列為已知限制：成員看得到共用頁內頁面提及的標題快照；檔案引用檢查沒有索引（每次讀檔掃描分享範圍內的內文）。
- 沒有驗證的部分：iOS Safari／Android 實體手機與觸控選字（唯讀成員的工具列在觸控裝置上停靠於底部，只有桌面 Chrome 實測）、手機 HTTPS、真實輸入法；大範圍分享（數百頁以上）下檔案引用檢查與 manifest 的耗時；多位成員同時編輯只以版本衝突的單元測試涵蓋，沒有瀏覽器實測；公開頁面的看板與清單視圖只有元件測試，瀏覽器實測的是表格；放在反向代理後面的來源位址限流沒有以實際代理驗證。正式環境尚未部署，migration 只在測試資料庫與可拋棄容器套用過。

## M9 離線擴充：資料庫、留言與附件（2026-11-10，版本 1.0.8，未單獨發布，併入 1.1.0）

- 範圍：使用者指示將新附件上傳、留言與反應、資料庫離線閱讀、資料列離線編輯（值、新增列、列內文）與資料庫結構／視圖離線修改全部列入 M9。新增 migration `0008_offline_receipts`；沒有新增或升級任何依賴。
- 本機檢查（Node 22.23.1／npm 10.9.8，安裝於暫存目錄後以 `PATH=<暫存>/node_modules/node/bin:<暫存>/node_modules/.bin:$PATH npm run check` 執行）：`npm run typecheck`、`npm run lint`、`npm test`（**33 檔／231 tests**）、`npm run build` 全部通過。開發期間另以本機預設的 Node 24.22.1 反覆執行同一組命令，結果相同。保留既有的 SQLite experimental 與 Vite 大 bundle 提示。
- 新增測試：`tests/server/offlineOps.test.ts`（操作只執行一次與重送、逐格合併與衝突、`force`、結構版本、留言附加／表情開關／重複刪除、驗證與 CSRF、他人帳號一律 404、manifest stamp、資料庫快照與批次頁面、附件自選 ID 重送）；`tests/shared/offlineOps.test.ts`（裝置畫面的套用規則可重複套用且與伺服器的視圖修剪一致、操作格式驗證、檔案類型判定與標頭）；`tests/client/outbox.test.ts`（連線直接送出並併入裝置副本、拒絕不保留、離線入列與畫面顯示、斷線以同一 operationId 入列、同範圍排隊、拒絕後擋住同範圍而其他範圍照常、覆蓋與捨棄、結構版本接續且不越過他處的修改、離線新增頁面上的留言等頁面上傳、stamp 變動才下載、線上刪除的處理、有未同步內文的列頁面不被覆蓋、附件先存裝置再上傳一次、不安全類型以沙箱下載、內容遺失會回報、換帳號保留他人未同步的修改）；`tests/client/databaseViews.test.tsx` 增加離線開啟資料庫並修改、新增列與欄位的元件測試。既有測試依新行為更新：儲存格改回報「開始編輯時的值」、留言改送操作、資料列頁面內文改存本機。
- 容器：為了不動到本機既有的 `notes_notes-data` volume，以獨立專案執行 `NOTES_PORT=18090 docker compose -p notes-m9-check up -d --build --wait`（映像以 Dockerfile 的 Node 22.23.1 建置），容器 healthy；`curl http://127.0.0.1:18090/healthz` 回 200，`/api/version` 回報 1.0.8 與更新說明。`node scripts/check-app.mjs http://127.0.0.1:18090`：**31 項 PASS**。每支瀏覽器腳本前都以 `docker compose -p notes-m9-check down -v` 重建全新資料。
- 真實 Chrome（桌面 1280×900、localhost 安全環境例外；`NOTES_PLAYWRIGHT_MODULE=<暫存>/node_modules/playwright-core/index.mjs NOTES_CHROME_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' node scripts/check-offline-m9.mjs http://127.0.0.1:18090`），新腳本 8 段全部 PASS：(1) 首次同步自動下載資料庫結構、資料列與列頁面；(2) 離線開啟資料庫、修改儲存格、新增資料列與欄位，顯示「3 項修改待同步」；(3) 離線開啟此裝置新增的資料列頁面，編輯列內文與屬性；(4) 離線新增留言與表情並標記原文，離線貼上圖片後由 Service Worker 以正式網址顯示（此時伺服器回 404）；(5) 離線重新載入後修改、標記與附件仍在，伺服器資料未變；(6) 恢復連線自動同步，以 API 核對資料列（沿用裝置產生的 ID）、欄位、列內文、留言、反應、筆記內的標記與附件網址、附件 200 `image/png`，佇列清空；(7) 同一格在兩邊都被修改時伺服器保留另一台的值並列為衝突，確認「以我的修改覆蓋」後才寫入；(8) 再次離線修改後恢復連線自動送出，全程沒有未捕捉的前端錯誤。
- 回歸（同一映像、各自全新資料）：`scripts/check-offline-sync.mjs`（3 段）、`scripts/check-annotation-removal.mjs`（3 段，刪除討論的等待條件改為新端點）、`scripts/check-sidebar-menu.mjs`、`scripts/check-app-update.mjs`（4 段，1.0.8 → 暫存測試版 1.0.9）全部 PASS。
- 獨立審查：實作完成後由另一個 Claude 工作階段唯讀審查整份差異（未執行測試，以閱讀程式路徑為準）。結論是沒有重大缺陷；提出六項中低風險與數項小問題，其中會影響資料的都已修正並補測試：刪除討論改為比對留言數（有沒看過的回覆則 409）、斷線後對剛顯示的討論留言不再誤報失敗、捨棄新增列的確認與匯出涵蓋列內文與留言、新列的本機頁面改在入列前建立且下載時會解除卡住的標記、附件被拒時引用它的筆記留在裝置、401／CSRF 中止整輪同步而不記為個別錯誤、核取方塊 false 與空值視為相同、舊版離線介面下離線加入附件會明確拒絕。修正後重新建置映像，上述瀏覽器腳本與 `check-app.mjs` 全部重跑通過，測試數由 228 增為 231。審查未涵蓋：資料格與視圖對話框的介面接線差異、測試與腳本本身、更新過程中新舊離線介面並存、快取媒體的 Range 請求。
- 沒有驗證的部分：iOS Safari／Android 實體手機、手機 HTTPS、真實鍵盤與輸入法；看板拖曳與 5,000 列等級資料庫的離線效能；大檔（數十 MB）附件的離線保存與上傳只有單元測試與極小圖片的瀏覽器實測；多分頁同時同步只做了程式路徑檢查，沒有瀏覽器實測。正式環境尚未部署，migration 只在測試資料庫與可拋棄容器套用過。

## 1.0.6 正式發布前檢查（2026-11-09）

- 使用者指定發布 1.0.6，將未發布工作版 1.0.7 的版號／更新功能與留言修正整併為同一正式版本。package.json、lockfile 根版本、版本 API、更新說明與正式發布文件統一為 **1.0.6**；不建立 v1.0.7 Release。下方工作紀錄中的 1.0.7／1.0.8 保留為當時實測數據，不代表正式發布。
- 在 Node 22.23.1／npm 10.9.8 下重新執行 `PATH=/tmp/notes-node22/node_modules/node/bin:/tmp/notes-node22/node_modules/.bin:$PATH npm run check`：`npm run typecheck`、`npm run lint`、`npm test`（**28 檔／167 tests**）、`npm run build` 全部通過。沒有資料庫 migration；`@tiptap/pm` 直接依賴 exact 3.33.0 與原間接版本一致，沒有升級 BlockNote。保留已知 SQLite experimental 與 Vite 大 bundle 提示。
- `docker compose exec -T app node dist/server/cli.js backup` 成功產生 SQLite 線上備份；`docker compose up --build --wait` 最終容器 healthy。`npm run test:app -- http://127.0.0.1:8080`：**31 項 PASS**，含 `/healthz` 200。`curl -fsS http://127.0.0.1:8080/api/version` 回報 **1.0.6**，且該版本更新資訊同時包含留言修正與版號／更新功能。
- 以最終 1.0.6 production 映像與兩個全新 `/data` tmpfs 容器，重新執行 `scripts/check-annotation-removal.mjs http://127.0.0.1:18084` 與 `scripts/check-app-update.mjs http://127.0.0.1:18085`（Node 22、`NOTES_PLAYWRIGHT_MODULE=/tmp/notes-offline-browser/node_modules/playwright/index.mjs`、`NOTES_CHROME_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'`）。涵蓋留言解決／刪除／最後反應取消、文字／粗體／重疊討論保留、離線重開，以及 1.0.6 → 暫存測試版 1.0.7 的實際兩版升級、失敗重試、待同步草稿／附件／登入保留、多分頁資源與手機側欄版號，全部 PASS。測試版只存在暫存資料，不會發布或修改正式版號；合成帳密未進版本控制或正式 volume。
- `git diff --check` 通過。首次從 1.0.5 或更早版升級，及曾開啟未發布工作版 1.0.7 的本機分頁，均需手動連線重新載入一次，左下角應顯示 v1.0.6。尚未有手機實機、外部 Cloudflare Tunnel 部署切換或真實手機 HTTPS 驗收；詳細範圍沿用下方各功能紀錄。

## 1.0.7 工作版：左下角版號與新版更新 Modal（2026-11-09，最終併入 1.0.6）

- 左下角以 Vite 建置版號標示目前介面；`GET /api/version` 供應已部署版號與繁體中文更新說明，維持 no-store。新版比較採數值比較，同版、較舊版或無效版號不誤報。新版 Modal 自動開啟，中文組字期間延後；同一分頁對相同新版只自動提醒一次，仍可手動重新開啟或檢查。
- 更新前透過 update guards 保存一般筆記標題／內文，阻止無法保存的輸入、未送出留言、資料格、設定表單與附件上傳被重載丟棄；待同步草稿可以持續保留。核對已安裝 worker 的目標版本後才 skipWaiting、等 controllerchange 並重新核對，再只重新載入發起更新的分頁。不清除 IndexedDB、cookie 或附件快取。其他舊分頁保留自己的資源，所有分頁完成更新後才清理舊 shell。
- `PATH=/tmp/notes-node22/node_modules/node/bin:/tmp/notes-node22/node_modules/.bin:$PATH npm run check`：Node 22.23.1／npm 10.9.8 下，`npm run typecheck`、`npm run lint`、`npm test`（**28 檔／167 tests**）及 `npm run build` 全通過；驗收腳本最後補強手機動畫完成與可視範圍斷言後，再執行 `npm run lint` 通過。測試涵蓋版號數值比較、Modal 更新資訊、同版／回滾、稍後與重新開啟、IME、未送出內容阻止更新、真正 autosave 在更新前寫入 IndexedDB、worker 版本不符／下載失敗／另一分頁已啟用新版、舊資源保留與清理。沒有新增依賴或 migration；保留既有 SQLite experimental 與 Vite 大 bundle 提示。
- 真實 Chrome：`NOTES_PLAYWRIGHT_MODULE=/tmp/notes-offline-browser/node_modules/playwright/index.mjs NOTES_CHROME_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' /tmp/notes-node22/node_modules/node/bin/node scripts/check-app-update.mjs http://127.0.0.1:18085` 全數 PASS。腳本複製當前前端來源至暫存目錄，實際另建測試版 1.0.8，透過本機代理切換兩份前端，後端為全新 `/data` tmpfs 容器。1.0.8 僅為驗收用，正式容器／工作版本仍是 1.0.7，沒有發布測試版或修改工作區版號。
- 瀏覽器驗證：① 桌面側欄左下角是目前版號，透過前景定期檢查自動開啟新版 Modal 及更新內容；② 模擬 worker 503 時留在舊版並顯示可重試錯誤，恢復供應後按立即更新確實載入新 build；③ 刻意阻斷草稿上傳，更新後未同步內容仍在 IndexedDB 且畫面可讀，登入與附件快取保留；④ 另一舊分頁未被重載，仍能讀到自己的舊資源及草稿，主動更新後才移除舊 shell；⑤ 390×844 手機視口開啟側欄後，版號座標確實在可視範圍，沒有未捕捉前端錯誤。合成帳密只存記憶體，測試資料未寫入正式 volume；暫存前端與代理會自動清理。截圖存於 gitignored `.local/validation/app-version-mobile.png`。
- 部署前 `docker compose exec -T app node dist/server/cli.js backup` 線上備份成功。`docker compose up --build --wait` 最終容器 healthy；`npm run test:app -- http://127.0.0.1:8080` **31 項 PASS**，含 `/healthz` 200。`curl -fsS http://127.0.0.1:8080/api/version` 實測回報 1.0.7 及更新內容。`git diff --check` 通過。
- 限制：未做 iPhone Safari／Android 實機、手機 HTTPS 或外部 Cloudflare Tunnel 的部署切換驗收。一般明文 HTTP 不啟用 PWA，會以重新載入更新；關閉網站後不保證即時通知。首次從尚無偵測程式的舊介面升級，需手動連線重載一次；後續版本才會自動提示。只發布 GitHub Release 不會更新伺服器容器。

## 1.0.6 留言取消與黃色標記修正（2026-11-09）

- 重現：對獨立暫存容器執行 `scripts/check-annotation-removal.mjs`，點「標示為已解決」後確認伺服器 `resolved=true`，但實際 Chrome 背景仍為 `rgb(255, 240, 181)`，斷言「已解決的留言不應繼續顯示黃色標記」失敗。新增的刪除 API／介面測試也在修正前分別以 404／找不到「刪除整則討論」失敗。原因為 annotation 樣式無條件著色，未依討論狀態顯示，且沒有刪除入口。
- 修正：改以 ProseMirror decorations 顯示未解決且仍有內容的討論，背景狀態刷新不改寫筆記 JSON；刪除成功才從目前編輯器移除該討論 anchor，保留文字、其他格式與重疊討論。已解決與空反應討論可由「包含已解決／已取消」查看。按帳號／頁面保存最後讀取過的 active IDs，供離線重開使用；不新增討論離線寫入功能。版本更新至 1.0.6，直接宣告 exact `@tiptap/pm@3.33.0`（原間接依賴已是相同版本），沒有升級 BlockNote 或新增 migration。
- `PATH=/tmp/notes-node22/node_modules/node/bin:/tmp/notes-node22/node_modules/.bin:$PATH npm run check`：Node 22.23.1／npm 10.9.8，`npm run typecheck`、`npm run lint`、`npm test`（**25 檔／148 tests**）與 `npm run build` 全通過。新增刪除確認／取消、409 保留留言與草稿、移除 anchor 不損文字／粗體／重疊標記的測試，以及刪除 API 的登入、擁有者、CSRF、If-Match 與版本衝突測試。既有手機顏色、連結、格式與選取範圍測試均通過。直接修改編輯區 DOM 屬性的試驗曾造成手機顏色測試失敗，已撤除並改用 decorations；沒有留下 `[DEBUG-...]` 探針。保留既有 SQLite experimental 與 Vite 大 bundle 提示。
- 真實 Chrome：`NOTES_PLAYWRIGHT_MODULE=/tmp/notes-offline-browser/node_modules/playwright/index.mjs NOTES_CHROME_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' /tmp/notes-node22/node_modules/node/bin/node scripts/check-annotation-removal.mjs http://127.0.0.1:18084`，使用全新測試容器及 `/data` tmpfs：① 解決後取消黃色，連線／離線重載維持取消，重新開啟恢復；② 取消刪除確認不刪資料，確認後刪除，保留文字／粗體／重疊討論，且伺服器內容不再含已刪 anchor；③ 移除唯一表情且沒有留言後取消黃色，連線／離線重載不復發，沒有未捕捉前端錯誤。全部 PASS；合成帳密僅存程序記憶體，沒有使用正式資料。
- 更新前 `docker compose exec -T app node dist/server/cli.js backup` 線上備份成功。`docker compose up --build --wait` 建置完成且 healthy；`curl -fsS http://127.0.0.1:8080/api/version` 回報 `1.0.6`。`npm run test:app -- http://127.0.0.1:8080`：**31 項 PASS**，含 `/healthz` 200。`git diff --check` 通過。
- 限制：沒有 iPhone Safari／Android 實體手機與真實 IME／鍵盤驗收；Chrome 使用 localhost 的安全環境例外。離線只沿用此裝置最後讀取過的標記狀態，無法離線取得其他裝置新改動的討論。更新後需關閉所有舊分頁／網站 App 再連線開啟，讓新 Service Worker 接手。

## 1.0.5 自動下載、同步提示與附件容量（2026-11-09）

- 版本更新為 1.0.5；沒有新增依賴、沒有資料庫 migration。新增 `/api/offline/manifest`，依帳號提供不含內文的版本與頁面資訊，支援一般筆記增量下載、遠端刪除標記、衝突草稿保留與同步完成時間。附件上傳預設改為 90 MB，離線附件預設 500 MB 總容量、可設定 100–10,000 MB。
- `PATH=/tmp/notes-node22/node_modules/node/bin:/tmp/notes-node22/node_modules/.bin:$PATH npm run check`：Node 22.23.1／npm 10.9.8 下，`npm run typecheck`、`npm run lint`、`npm test`（**25 檔／142 tests**）、`npm run build` 通過。仍有既有 SQLite experimental 與主 bundle 超過 500 kB 提示。
- 測試涵蓋：只下載新增或 metadata／版本變動的筆記；失敗退避與手動重試；部分下載失敗不宣稱完成；跨帳號 manifest／下載途中切換帳號；pending 衝突草稿不被下載覆蓋；刪除的乾淨副本不可離線開啟、後續本機救援草稿仍可讀；處理衝突時另一分頁改動草稿不被捨棄。伺服器驗證 ancestor 改名、搬移、刪除與帳號隔離，明確覆蓋仍核對 title baseline。Service Worker 驗證超過 20 MB、超過 100 個附件、依總容量淘汰、並行寫入與降低容量清理；狀態 UI 驗證傳輸中／失敗不冒稱完成，成功有完成提示與時間。
- 升級前執行 `docker compose exec -T app node dist/server/cli.js backup`，SQLite 線上備份成功。`docker compose up --build --wait` 完成並 healthy；`docker compose exec -T app printenv MAX_UPLOAD_MB` 實際回報 90。沒有輸出其他環境設定，沒有直接複製使用中的 SQLite。
- `npm run test:app -- http://127.0.0.1:8080`：**31 項 PASS**，包含 `/healthz` 200、PWA 資源、安全標頭與新增 manifest 的未登入 401。
- 真實 Chrome 手機視口（390×844、觸控、localhost 安全環境例外），對 production 映像的獨立容器與 `/data` tmpfs 執行 `NOTES_PLAYWRIGHT_MODULE=/tmp/notes-offline-browser/node_modules/playwright/index.mjs NOTES_CHROME_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' /tmp/notes-node22/node_modules/node/bin/node scripts/check-offline-sync.mjs http://127.0.0.1:18083`：首次自動下載、切回前景下載遠端新增與修改、未造訪筆記離線開啟、本機草稿重載、恢復連線衝突保留／匯出、明確覆蓋及歷史保存、明確載入線上版本、**21 MB 真實附件上傳與 Service Worker 快取**、容量設定改為 700 MB，皆 PASS，沒有未捕捉的前端錯誤。合成帳密僅存在程序記憶體，沒有寫入正式 volume 或文件。
- 驗收腳本初輪最後一項曾因全形「／」選取條件寫成半形而逾時；修正選取條件、使用全新測試實例後全數通過。新增腳本的瀏覽器 globals lint 問題已改為 globalThis 存取並重跑完整檢查。
- 限制：沒有 iPhone Safari／Android 實體手機、手機 HTTPS、真實鍵盤／IME、OS 背景終止與儲存回收實測；也沒有從外部 Cloudflare Tunnel 實傳 90 MB 或測量瀏覽器可用的最大快取容量。大檔實測為本機 21 MB，Cloudflare 部署仍受其帳號與代理設定限制。手機關閉後不保證背景同步。升級後關閉所有舊分頁／網站 App 再連線開啟，讓新的 Service Worker 接手。

## 1.0.4 發布前檢查（2026-11-09）

- package.json 與 package-lock.json 根套件版本同步為 1.0.4；本版新增的測試依賴 `fake-indexeddb` 固定為 6.2.8，其餘依賴版本未變更。
- 以 Node 22.23.1／npm 10.9.8 執行 `npm run check`：`npm run typecheck`、`npm run lint`、`npm test`（24 檔／129 tests）、`npm run build` 全過。
- 升級前執行 `docker compose exec -T app node dist/server/cli.js backup`，SQLite 線上備份成功；沒有直接複製使用中的資料庫。
- `docker compose up --build --wait`：1.0.4 建置成功、容器 healthy。`npm run test:app -- http://127.0.0.1:8080` 30 項 PASS，包含 `/healthz` 200。`curl -fsS http://127.0.0.1:8080/api/version` 實測回報 `{"version":"1.0.4"}`。
- 本輪功能與真正瀏覽器驗收結果見下方 M8 及桌面選單段落；版本更新只調整套件版本與文件，未把先前沒有執行的手機實機驗收記為通過。發布說明見 [releases/1.0.4.md](releases/1.0.4.md)。

## 桌面側欄「…」選單移入後消失修正（2026-11-09）

- 重現：在真實 Chrome 的桌面視口，對一列一般筆記點「…」，再將滑鼠移入「加入最愛」。`scripts/check-sidebar-menu.mjs` 在修正前穩定失敗，訊息為「滑鼠從『…』移入選單後，選單必須保持開啟」。右鍵選單沒有相同定位按鈕問題。
- 原因：側欄按鈕原本只在頁面列 hover／focus-within 時顯示。選單透過 Portal 顯示於列外，滑鼠與焦點移入後，按鈕父容器變成 `display: none`；Menu 的 `aria-expanded` 仍為 true，但 Mantine 的 hideDetached 將選單也隱藏。僅在測試瀏覽器暫時固定按鈕顯示，即可讓移入檢查通過，確認是定位按鈕的可見性問題。
- 修正：`PageTreeItem` 明確追蹤目前選單開啟狀態，列上加入 `data-menu-open`；CSS 在開啟期間保留動作按鈕。保留正常的定位／關閉機制，不把整個側欄按鈕永久顯示。
- 保留真實瀏覽器迴歸腳本 `scripts/check-sidebar-menu.mjs`，只對一次性測試容器執行；合成帳號隨機產生，憑證僅留暫存檔，不輸出或提交。驗證滑鼠移入後持續可見、加入最愛確實送達伺服器、右鍵選單、Escape、鍵盤 Enter 開啟及點外關閉。修正後結果：`PASS 桌面「…」移入選單、選單操作、右鍵、Escape、鍵盤開啟與點外關閉`。測試會等待選單關閉動畫及 API 回應，避免把動畫中的兩個選單誤判為重複元素。
- 本輪命令：以 Node 22.23.1／npm 10.9.8 執行 `npm run check`，其中 `npm run typecheck`、`npm run lint`、`npm test`（24 檔／129 tests）與 `npm run build` 全通過；瀏覽器腳本最後調整後再跑 `npm run lint` 通過。`docker compose up --build --wait` healthy；`npm run test:app -- http://127.0.0.1:8080`（含 `/healthz` 200）30 項 PASS。
- 瀏覽器執行方式（需先啟動資料可拋棄的測試實例）：`NOTES_PLAYWRIGHT_MODULE=/tmp/notes-offline-browser/node_modules/playwright/index.mjs NOTES_CHROME_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' node scripts/check-sidebar-menu.mjs http://127.0.0.1:18082`。也可在已安裝 Playwright／Chromium 的環境省略這兩個環境變數。Playwright 沒有加入正式依賴。
- 預防：使用 hover 顯示的按鈕作為 Portal 選單定位點時，開啟狀態也必須維持定位點可見。這類 CSS 與浮動定位交互作用需用真實瀏覽器驗證；jsdom 的 Mantine test 環境會略過 hideDetached，不能單獨涵蓋本次症狀。暫時 CSS／除錯輸出均已移除，沒有更動資料庫或同步協定。

## M8 離線筆記（2026-11-09）

- 環境：macOS；最終檢查使用暫存安裝的 Node **22.23.1**、npm **10.9.8**，符合專案 engines。正式容器也使用鎖定的 Node 22.23.1 映像。最初本機預設 Node 24 的試跑不作為唯一驗收依據。
- `PATH=/tmp/notes-node22/node_modules/node/bin:/tmp/notes-node22/node_modules/.bin:$PATH npm run check`：依序執行 `npm run typecheck`、`npm run lint`、`npm test`、`npm run build`，全數通過；**24 檔／129 tests**。最後補上 PWA 靜態檢查後再執行 `npm run lint`，通過。建置仍有既有主 bundle 超過 500 kB 提示；Node 22 的 node:sqlite experimental 提示保留，沒有隱藏測試失敗。
- 新增 `tests/server/offline.test.ts`：同操作重送不重複建頁／增版；內文與標題基準衝突；明確覆蓋保存快照；登入、CSRF、If-Match、跨帳號 404、無效內容交易回退、拒絕資料庫離線同步。既有 migration 測試確認新 migration 只跑一次；搜尋 migration 的預期清單加入 0007。
- 新增 `tests/client/offline.test.ts`，使用 exact `fake-indexeddb@6.2.8`：持久草稿與新頁、重新載入模組後從 IndexedDB 讀回、未持久保存 CSRF、回應遺失時固定 operationId、送出期間繼續輸入不被舊回應清除、409 保留草稿與明確覆蓋、另一分頁草稿比較、404 不回退、不同登入不重播、失效登入保留草稿、登出清除及父頁先於子頁同步。
- 新增 `tests/client/offlineAutosave.test.ts`：真正 autosave hook 與 IndexedDB 整合，驗證本機保存後顯示待同步；載入另一分頁草稿不會刪掉該分頁尚未同步的內容。新增 `tests/server/offlineShell.test.ts`：以 Service Worker 事件模擬器確認離線深連結回介面、JSON／寫入不攔截、附件帳號隔離、401 不回退快取及下載／sandbox 標頭保留。這些模擬不等同手機實機。
- `docker compose up --build --wait`：最終映像建置成功，`notes-app-1` healthy。`curl -fsS http://127.0.0.1:8080/healthz` 回 `ok`、HTTP 200。`npm run test:app -- http://127.0.0.1:8080`：**30 項 PASS**，含新增 manifest、Service Worker JavaScript／重新驗證標頭、已替換的離線資源清單與圖示。
- 真正 Chrome（無頭模式，390×844、觸控手機視口）對最終 production 映像的隔離容器實測：① 連線建立筆記後切斷網路，編輯並確認 IndexedDB 寫入，離線重新載入仍有標題與內文；② 離線新增另一篇，完成保存後重新載入仍有內容；③ 恢復連線後自動同步，直接從伺服器 API 回讀兩篇內容均正確；④ 手機離線修改，同時透過另一 HTTP 請求修改伺服器，再連線會顯示衝突並保留手機草稿；點選明確覆蓋後，手機內容同步成功，遠端被覆蓋內容可從歷史 API 回讀。四組流程全部通過。
- 瀏覽器使用本機 `.local/validation/offline-smoke.mjs`，Playwright **1.65.0** 裝在 `/tmp/notes-offline-browser`，未加入正式依賴；合成帳號與密碼皆隨機產生，不輸出到紀錄。測試使用 `notes-offline-smoke` 一次性容器與 `/data` tmpfs，沒有把合成帳號寫進正式 volume。手機版截圖存於 gitignored `.local/validation/offline-mobile.png`。
- 瀏覽器腳本初版曾在新頁面導向前輸入舊頁面，及以未完成的 UI 狀態作為保存完成依據；已修正為等待新 URL，並核對當前頁面的 IndexedDB 內容後才重載，最終重跑通過。另補強標題編輯期間不被背景載入清除、按 Enter／失焦完成標題保存。
- 限制：尚未用 iPhone Safari、Android 實體手機、真實 IME／鍵盤、手機 HTTPS、OS 背景終止／空間回收驗收。本次 Chrome 使用 localhost 的安全環境例外，不能把它當成手機明文 HTTP 也支援。PWA 附件有 20 MB／檔及最近 100 檔限制；資料庫、留言、新附件上傳與其他頁面設定不納入離線修改。操作說明見 [OFFLINE.md](OFFLINE.md)。

每個里程碑記錄實際執行的命令、結果、限制與人工測試方式。

最新結果（2026-11-08）：M0–M5／M7 與後續追加功能完成；文字選取面板、留言與表情反應已驗證。最終 `npm run check` 全通過（97 tests／17 個測試檔），Docker healthy、`/healthz` 200，`test:app` 25 項 PASS。以下保留各次實際紀錄，最新內容在末段。

## M0 骨架與容器（2026-11-08）

- 命令：`npm run typecheck`、`npm run lint`、`npm test`（bootstrap 測試：健康檢查、安全標頭、API 404、migration 冪等、FTS5 trigram 中文查詢）、`npm run build`（Vite 客戶端 + esbuild 伺服器單檔）皆通過。
- 本機執行 `node dist/server/index.js`：`/healthz` 200 並帶 CSP／COOP／nosniff 等標頭，`/api/version` 回版本，SPA fallback 200，`/api/*` 未知路由 JSON 404。
- Docker：`docker compose up -d --build --wait` healthy（本機以 `.env` 的 `NOTES_PORT=8081`，因 8080 被舊專案佔用）；容器內 `touch /app/x` 回 Read-only file system；程序以 uid 101 執行，`/data` 建立 `files`、`tmp`、`backups` 與 `notes.sqlite`；`docker compose restart` 後資料仍在、`/healthz` 200、migration 回報已套用為空。
- 限制：`node:sqlite` 為 experimental（以 `NODE_OPTIONS=--disable-warning=ExperimentalWarning` 抑制警告）；尚未做 HTTPS overlay 實測（M7）。

## M1 帳號（2026-11-08）

- `tests/server/auth.test.ts`：密碼雜湊往返與參數、速率限制、第一人成管理者、邀請碼單次／過期／撤銷、重複 email 409、以 email 或 username 登入、錯誤密碼與不存在帳號回同一訊息、五次失敗後 429 帶 `Retry-After`、CSRF 缺 header／錯 token／跨 Origin 403、session 30 天滑動過期、改密碼讓其他 session 失效、管理者不能停用自己或最後一位管理者、停用立即踢掉 session。
- 容器（`http://127.0.0.1:8081`）以 curl：登入 200、無 CSRF header 403、建立邀請碼、成員以邀請碼註冊 201、重用同一邀請碼 400、成員存取管理 API 403。
- 瀏覽器（Claude 內建瀏覽器）：首次開站導到「建立管理者帳號」，填表送出後進首頁；修正了註冊表單在 React 函式式更新中讀取 `currentTarget` 為 null 的錯誤。

## M2 頁面與編輯器（2026-11-08）

- `tests/server/pages.test.ts`：建立／巢狀／排序／搬移與循環拒絕、位置重編號、`If-Match` 保存與 409、快照間隔與版本還原、PATCH 不動內容版本、最愛、垃圾桶子樹／還原／永久刪除／清空、複製子樹、跨使用者 404。`tests/client/tree.test.ts`：樹索引、樂觀更新、拖曳投影。`tests/client/autosave.test.ts`：狀態機。
- 隔離 Chrome（CDP）：登入 → 新增頁面 → 打標題（側邊欄即時更新）→ 打內文 → 狀態「已儲存」→ API 回讀 version 2 → 重載內容仍在 → `/` 選單 25 項 → 插入一級標題。發現連續存檔用舊版本號造成「有衝突」，已修正 `useAutosave.ts`（版本以 ref 為準），**瀏覽器重測未完成**。

## M3 檔案（2026-11-08，部分）

- `tests/server/files.test.ts`：嗅探優先於宣告型別、PNG 去重（同 sha256 只存一份、tmp 清空）、inline 與快取標頭、304、非媒體 attachment＋`CSP: sandbox`、空檔 400、超過上限 413、跨使用者 404、刪除時只在無引用才刪 blob。封面預設／檔案／清除在 `pages.test.ts`。
- 前端圖示選擇器、封面、上傳尚未在瀏覽器驗證。

## M2／M3 接續驗收與修正（2026-11-08）

- 容器：反覆以 `docker compose up -d --build --wait` 重建修正版本，最終 healthy；`(Invoke-WebRequest -Uri http://127.0.0.1:8081/healthz).StatusCode` 回 200。沿用現有 volume，未複製使用中的 SQLite 檔。
- 使用內建瀏覽器與 `.local/dev-accounts.json` 內的合成開發帳號登入。新增合成驗收頁，沒有修改原本筆記內容。
- 連續自動保存：輸入一般段落 → Enter → `/` 選「引用」 → 輸入 → 下一段再輸入；各次停在「已儲存」，重載後三段都在。最終版本又重跑兩次連續輸入及衝突載入。`autosaveHook.test.ts` 直接驗證後續寫入的 If-Match 是上一個回應版本。
- 雙分頁：兩頁先載入同一版本，A 保存後 B 編輯，B 出現「有衝突」。分別實測「載入最新版本」與「以我的內容覆蓋」，重載回讀符合選擇。原本遠端 replaceBlocks 會誤標 dirty，已修正；等待遠端 GET 時不提前更新 If-Match，若期間再輸入，就保留本地草稿。遠端載入錯誤有提示。
- 明確覆蓋現在帶 `overwrite: true`，仍受 If-Match 保護。新增 API 回歸測試：過期覆蓋回 409、成功覆蓋即使仍在十分鐘快照間隔內也留歷史。容器實測在 version 20 回讀到 version 19、reason `overwrite` 的快照，內含「覆蓋前保留快照」。
- 圖示：原本 frimousse 預設連外部 CDN，載入失敗。改用固定版 BlockNote 隨附 `zh-hant` 資料後，表情符號網格、選取與重載均成功，無須放寬 CSP。
- 封面：新增漸層、上傳合成 PNG。發現調整位置的父層 pointer capture 會攔住儲存按鈕；修正後實測背景位置 50% → 22%，按儲存後重載，DOM 樣式與 API 的 coverPosition 都是 22。上傳失敗現在會顯示錯誤。
- 編輯器圖片：以剪貼簿 `image/png` 貼上 160×120 合成圖片，自動上傳；保存、重載後圖片 complete=true、naturalWidth=160，src 為本站 `/api/files/.../clipboard.png`。
- 附件：透過檔案區塊上傳合成 PDF，保存後重載仍顯示。原本 PDF 被 inline 提供，已修正為只有 PNG／JPEG／GIF／WebP inline；PDF、音訊、影片等非圖片回 attachment＋`CSP: sandbox`。新增 PDF／WAV／MP4 測試；容器 PDF GET 回 200、attachment＋sandbox，回應位元組與原檔一致。
- 頁面提及：輸入 `@`、選取頁面、保存與重載後連結仍在，點擊可導覽到目標頁。
- 限制：瀏覽器的「下載檔案」按鈕確實開啟檔案 URL；BlockNote 使用 window.open，新分頁的下載未由內建瀏覽器回報為原分頁 download event。已驗證 HTTP 提供與檔案內容，尚未觀測 OS 的最終存檔。真實中文輸入法與完整手機／觸控驗收留 M7；本次只做小視口側欄、建頁與搜尋的基本操作。
- 驗收圖與合成檔放 `.local/validation/`（gitignored），不提交帳密或附件。

## M4 搜尋（2026-11-08）

- `tests/server/search.test.ts`：中英文標題／內文子字串、大小寫、單字／兩字、麵包屑、長內文片段、空查詢、SQL 萬用字元與 FTS 引號／運算子採字面查詢、未登入 401、其他使用者資料排除、垃圾桶排除、改名／還原／永久刪除即時反映、標題權重、總筆數／limit／offset 與參數範圍。
- 既有索引 migration：先只套用 `0001_init`、`0002_cover_preset` 並寫入筆記，再套用 `0003_search_content`。確認筆記仍在、以正確 external-content 欄名讀得到內文，重跑 migration 回空陣列。正式容器升級後，原有驗收頁可立即搜尋，未修改正式 BlockNote JSON。
- `tests/client/search.test.tsx`：方向鍵＋Enter 執行動作、200ms debounce、輸入改變立即隱藏舊結果、IME 組字期間不搜尋／不送出、HTML 以文字呈現、含 regex 符號的關鍵字照字面高亮。
- 內建瀏覽器：Ctrl+K 打開面板，空查詢顯示最近開啟與常用動作；「引用」兩字查詢命中內文，高亮正確；`ATTACHMENT` 命中附件名稱（英文不分大小寫）；無命中顯示「沒有符合的頁面。」；從另一頁搜尋後 Enter 導覽到結果頁，Esc 關閉；小視口先打開側欄再按「搜尋」也能開啟面板。
- 最終容器 API 冒煙：以隨機標題建合成頁，本人搜尋 200／1 筆、另一合成帳號 0 筆、移入垃圾桶後 0 筆、還原後 1 筆；測試頁最後移回垃圾桶。持續開啟雙分頁驗證後，驗收頁維持 version 22，沒有因遠端回填繼續增版。
- 面板每頁 20 筆，有上一頁／下一頁；API 每次最多 50 筆。片段以純文字回傳、React text node 與 mark 呈現，不使用 innerHTML。搜尋 query key 包含 user id，最近開啟只保存按帳號區分的 ID，顯示時再對照自己的活動頁面樹。

## 本次最終命令與限制（2026-11-08）

- `npm run check` 最終成功，依序實際執行 `npm run typecheck`、`npm run lint`、`npm test`（55 tests，10 個檔案）、`npm run build`（Vite 客戶端＋esbuild 伺服器）。
- `docker compose up -d --build --wait` 最終成功，容器 healthy；`/healthz` 200。
- 初次沙箱內 Docker named pipe 回 permission denied；Vitest 在 Vite 載入設定時遭 `spawn EPERM`。使用執行權限提升重跑同一專案命令後成功。中途新增客戶端測試的 mock 型別曾使 typecheck 回 TS2352，已修正並通過最終完整檢查。
- 仍有既有 `node:sqlite` experimental 提示與 Vite 主 bundle 大於 500 kB 警告；不影響本次成功結果。沒有新增／升級依賴。未執行不存在的 `npm run test:app`。
- 本次未重新做 HTTPS overlay、真實手機鍵盤或 OS 下載落地測試；未把它們記為通過。
- 驗收結束已關閉本次建立的測試與檔案下載分頁，容器維持運行；最後搜尋畫面保存在 `.local/validation/m4-search.png`。

## M5 資料庫表格視圖（2026-11-08）

- 開始 M5 前已依使用者要求提交並推送 M2–M4：`git commit -m "完成 M2/M3 驗收修正與 M4 全文搜尋"` → `a2e5d27`，`git push origin main` 成功。M5 修改另留工作區，未混入此前 checkpoint。
- `tests/server/databases.test.ts`（14 項）：預設視圖、七種屬性往返、名稱／值更新、獨立結構／屬性／區塊版本、If-Match 缺失 428／過期 409、交易失敗不留下部分資料、錯誤型別、無效日期／不安全網址／未知選項拒絕、typed sorting／AND filters／分頁、視圖保存、被使用型別與選項保護、刪欄位清理視圖、跨使用者 404／未登入 401／CSRF 403、列與資料庫垃圾桶還原／級聯刪除，以及包含垃圾桶的 5,000 列上限。
- `tests/client/database.test.tsx`（7 項）：編輯器開啟時固定基準版本，背景刷新不採新版本號；409 保留草稿、明確捨棄才重載；巢狀選項不關掉編輯器；未完成數字不會 NaN → null 清空儲存格；網址參數往返與無效欄位；選項依標籤排序且空值最後；多選 membership 與日期比較組合。既有 migration 測試包含 `0004_database_versions` 並驗證重跑無變動。
- 瀏覽器從側欄建立資料庫，新增數字欄位與單選選項（藍色「進行中」）；建立「實作 API」列，保存 12.5。其餘合成欄位由容器 API 補上後，透過列頁面的介面分別編輯文字、多選（前端＋重要）、日期（繁體日曆 2026-11-20）、核取方塊與 http(s) 網址，重載確認七種值都在。
- 列頁面：麵包屑、返回資料庫與開啟為頁面正常；BlockNote 輸入列內文，自動保存並重載仍在。容器回讀區塊 version 2、屬性 version 9，兩者獨立。
- 排序／篩選：數字遞增時「撰寫文件」（2）在「實作 API」（12.5）前；設定時數 > 10 後只剩後者。儲存視圖並清除網址 override，重載仍保留。欄標頭「依此欄篩選」能預填對應欄位；改名「預估工時」→「預估時數」後值 12.5 與已儲存條件仍在。
- 顯示／鍵盤：隱藏五個欄位並儲存，重載只顯示名稱／時數／狀態；欄寬用方向鍵從 180 調到 190，重載仍是 190。儲存格 ArrowRight 正確移到下一欄，Alt+Enter 開啟列頁面。
- 220 列虛擬捲動：初始 aria-rowcount=221（含標頭）、DOM 22 個資料列；捲到底能依序載入 100＋100＋20 筆，最後看得到第 220 列，而 DOM 仍約 22 列。效能合成資料庫驗完已移入垃圾桶，主驗收資料庫保留。
- 雙分頁：B 先打開摘要並寫草稿，A 保存不同內容；B 儲存得到衝突訊息，原草稿仍在。按「重新載入並捨棄草稿」才換成 A 的版本。截圖保存在 `.local/validation/m5-conflict.png`。
- 實測修正：Select／MultiSelect 預設 Portal 使外層 Popover 判定為點擊外部，導致選取時編輯器關閉；改 withinPortal:false 並補測。日期亦採同樣設定。數字草稿中間態保留為字串，提交前驗證有限數字，避免 NaN JSON 化變 null。多選開著時選項可能蓋住保存按鈕，驗收用 Tab 收起選項後保存。
- 最終容器 API 冒煙：`/healthz` 200；七種屬性／7 個已保存值、2 列；外人讀資料庫與列各 404；舊列版本寫入 409、舊視圖版本 409、缺 CSRF 403；220 列的 offset=200 回 20 列。未輸出帳密或 session。
- 最終 `npm run check` 成功：typecheck、lint、76 tests／12 files、build。`docker compose up -d --build --wait` 成功、容器 healthy。沒有更動依賴版本；仍有已知 SQLite experimental 與 Vite bundle >500 kB 提示。
- 中途測試環境錯誤：Testing Library 的 ByRoleOptions 不支援 `exact`，已改正；jsdom 沒有 ResizeObserver，以測試用替身補足後通過。這些失敗均已在最終完整檢查中重跑。
- 最後數字防護重測發現，NumberInput 在真實瀏覽器失焦時仍會把不完整值清成空白，原先未模擬失焦的測試不足。已改成 TextInput＋decimal inputMode、保存前驗證數字，並讓測試包含 blur。容器重建後，實測輸入 `-`、點儲存得到錯誤且草稿仍是 `-`；取消、重載後原值仍是 12.5。受影響的合成驗收數值已還原，最終屬性版為 11，區塊版仍為 2。此修正後再次完整 `npm run check`（76 tests）及容器驗證成功。
- 限制：只有一個預設表格視圖；多視圖、OR、公式／關聯與刪除屬性回收不在 M5。真實中文輸入法、觸控裝置與完整手機表格體驗仍留 M7，未宣稱通過。驗收截圖／合成資料皆在 gitignored 的 `.local/validation/`。

## M7 收尾（2026-11-08）

決定：M6 Joplin 匯入取消，不再列入範圍。

- **帳號稽核修正**（接手文件列出的三項）：改密碼時目前密碼錯誤改回 400（原 401 會被客戶端當成登入失效而登出）；速率限制器改為每個 key 記住自己的時間窗，sweep 不再用其他 key 的短時間窗清掉長時間窗的紀錄（新增測試）；session cookie 的 `Max-Age` 改為 90 天絕對上限，以資料庫的 30 天滑動過期為準，瀏覽器不會先於伺服器丟掉 cookie。
- **頁面歷史 UI**（`HistoryDrawer.tsx`）：頁面選單「頁面歷史」開啟右側抽屜，列出快照（版本、原因、時間、大小），選取後顯示純文字預覽，「還原此版本」走原本的 `If-Match` 還原 API，成功後以遠端重載流程替換編輯器內容。瀏覽器實測：還原到版本 1（空白頁）→ 版本清單出現 `[4, restore]`（被覆蓋的內容先存成快照）→ 再從該快照還原回「這是第一段文字。」，狀態皆為「已儲存」。
- **快捷鍵與版面**：`Ctrl/⌘ + \` 收合或展開側邊欄（桌面記在 localStorage，收合時上方列出現漢堡鈕）、`Ctrl/⌘ + Alt + N` 新增頁面（瀏覽器保留 Ctrl+N，不能攔截）、頁面選單「小字體」（本機偏好，編輯器 16px → 14px、標題 32px）。瀏覽器實測三者。
- **手機版**（CDP 模擬 390×844、觸控）：上方列 sticky、側邊欄預設隱藏並以漢堡鈕開啟為抽屜、點選頁面後抽屜關閉並顯示編輯器、內文邊距 16px、標題 30px、搜尋面板可開啟。截圖留在本機 scratch，未提交。未以實體手機與行動鍵盤驗收。
- **CSP／主控台稽核**：以 CDP `Log` 走首頁、頁面、頁面歷史、搜尋、設定、垃圾桶與手機版流程，沒有任何 CSP 違規、例外或錯誤訊息。
- **靜態檢查** `npm run test:app -- <origin>`（`scripts/check-app.mjs`，25 項）：health、CSP／COOP／nosniff／Referrer、無 inline script、SPA fallback 與 no-cache、未登入 API 401、跨來源 POST 拒絕、錯誤登入 401 且不設 cookie、API `no-store`、`.env`／原始碼／資料庫路徑不外露、靜態路徑拒絕 POST。對 `http://127.0.0.1:8081` 與 HTTPS overlay 皆 PASS。
- **HTTPS overlay 冒煙**：以自簽憑證（只存在本機 scratch）執行 `docker compose -f compose.yaml -f compose.https.yaml up -d --wait`（`NOTES_HTTPS_PORT=8444`）：`https` 容器 healthy；`/healthz`、`/`、`/api/auth/status` 200、`/api/pages/tree` 401；回應帶 HSTS；app 的 `TRUST_PROXY=1`；成功登入的 cookie 帶 `Secure; HttpOnly; SameSite=Lax; Max-Age=7776000`。驗完已移除 overlay 容器並以基本 compose 重建 app（`TRUST_PROXY=0`）。尚未以可信憑證做真實網域部署。
- **備份**：`cli backup` 使用 `node:sqlite` 線上備份並保留 7 份；還原與 Cloudflare 部署步驟寫在 [DEPLOY.md](DEPLOY.md)。本輪未實際演練整個還原流程。
- 檢查：`npm run check` 全過（typecheck、lint、12 檔／77 tests、build）；容器重建 healthy。
- 未做：Playwright 端到端套件（改以 `test:app` 靜態檢查＋CDP 冒煙腳本，腳本在 scratch 未納入專案）、真實手機與輸入法、附件 Range 請求、未引用 blob 回收。

## 右鍵選單、反向代理 CSRF、登出與記住帳號（2026-11-08 稍後）

- **右鍵選單**（`src/client/features/shell/ContextMenu.tsx`、`PageMenuItems.tsx`）：頁面本體、側邊欄頁面、資料庫欄位標頭、資料列四種表面；桌面指標才啟用，輸入框、文字區、連結、`contenteditable`、BlockNote 編輯器、對話框與 Shift+右鍵保留瀏覽器原生選單；`Shift+F10` 與選單鍵以鍵盤開啟；捲動、縮放或 Esc 關閉；巢狀表面只開最近的一層。`tests/client/contextMenu.test.tsx` 覆蓋以上行為。隔離 Chrome（CDP）實測：頁面選單 8 項、側欄選單 6 項、欄位選單（標題欄 3 項）、資料列選單 3 項，各自 Esc 可關；在編輯器內右鍵沒有自訂選單；側欄項目 `Shift+F10` 開啟；從選單「加入最愛」後側欄出現「最愛」區塊。
- **反向代理下的 CSRF 403**（使用者回報 `https://notebook.yshongcode.com` 產生邀請碼 403 `csrf`）：原本比對完整 origin，代理或 tunnel 未轉送 `X-Forwarded-Proto` 時 `https` 對 `http` 不符而全部寫入被拒，登出也因此失敗並跳回原頁。改為只比對主機名（`Origin` 的 host 等於請求的 `Host`，`NOTES_TRUST_PROXY=1` 時改看 `X-Forwarded-Host`），或等於新設定 `NOTES_PUBLIC_ORIGIN`；不同主機仍 403，`Origin: null` 403。`compose.yaml` 新增 `PUBLIC_ORIGIN`。測試：同主機不同 scheme 201、不同主機與不同埠 403、`PUBLIC_ORIGIN` 與 `X-Forwarded-Host` 情境、代理下 cookie 帶 `Secure`。容器 curl：`Origin https://127.0.0.1:8081` 對 http 站 201，`https://evil.example` 與 `https://127.0.0.1:9999` 403，登出 204。
- **登出回跳**：根因同上（登出 403 後客戶端仍導向 `/login`，而 session 仍有效，登入頁又導回）。客戶端改為只在伺服器確認登出後清除本機狀態並導向；失敗時留在原頁並以警示顯示原因。瀏覽器實測登出後停在 `/login`。
- **記住帳號**：登入頁新增「記住帳號」核取方塊，只把帳號名稱存在 `localStorage`，不存密碼；勾選登入後登出，登入頁預填帳號並把焦點放在密碼欄；取消勾選再登入即忘記。瀏覽器實測三種情況。
- 檢查：typecheck、lint、13 檔／85 tests、build 通過；容器重建 healthy。

## 桌面版表格寬度（2026-11-08 稍後）

問題：頁面文字欄最大 900px（左右各留 96px），表格被限制在同一欄，寬視窗下右側欄位被切掉、只能在欄內橫捲。

變更：`useTableBleed.ts` 量測文字欄右緣到頁面區域右緣的距離（扣 24px 留白），寫入 `--table-bleed`；桌面（≥768px）CSS 讓表格區塊寬度為 `100% + --table-bleed`，一般文字維持閱讀寬度。視窗縮放、側邊欄收合、全寬切換由 ResizeObserver 重新計算；手機為 0，維持原本行為；表格仍比可用空間寬時在表格內橫捲。

驗證（隔離 Chrome，合成 7 欄表格頁，驗完已永久刪除）：1529px 視窗段落寬 654px 不變，表格外框延伸到距右緣 23px，7 欄全部可見、無橫捲；全寬頁面延伸 72px；1000px 視窗延伸 72px；390px 手機延伸 0，整頁無橫向捲軸。`tests/client/tableBleed.test.ts` 覆蓋計算。typecheck、lint、14 檔／87 tests、build 通過。

## 文字選取面板、留言與表情反應（2026-11-08 稍後）

- 依使用者截圖改成緊湊面板：段落類型向右展開、顏色／粗斜體／底線／刪除線／行內程式碼／連結／清除格式、留言與表情反應。不加入 Skills／AI。段落選單只列目前 schema 支援的類型，包含一至六級標題、可摺疊標題、清單、引用與程式碼；不放無法執行的假選項。檔案區塊保留原有格式工具。
- `tests/server/annotations.test.ts`（5 項）：原文摘要與純文字留言保存、回覆、完整 emoji（含 ZWJ）往返／切換、解決／重開；未登入 401、他人 GET／POST／PATCH 404、缺 CSRF／跨來源 403、垃圾桶禁止操作與還原、永久刪頁級聯清除；過期 If-Match 409／缺少 428 且先前回覆不遺失；輸入上限與無效 emoji 拒絕；複製頁面保留文字格式但不帶原頁討論標記。
- 客戶端測試（5 項）：重疊範圍標記在正式 JSON 中保留、文字編輯／序列化後仍在；加反應不清掉未送出的回覆、409 顯示錯誤並保留草稿；同一段完整標記文字再次操作時重用討論；編輯器掛載後點原文可開啟討論、桌面選取右鍵攔截與 Shift+右鍵原生行為。
- 內建瀏覽器以既有合成帳號新增「選取面板驗收」頁：輸入文字、選取顯示面板、段落轉為檢查清單，再改二級標題；粗體操作成功且原文標記仍在；對選取文字右鍵可開啟面板與右側類型子選單。留言送出、加 👍、重載後摘要／留言／反應與標記均在。另從完整本機 emoji 網格選 🥰 成功；同範圍再次加反應時開啟既有討論。回覆草稿中先加 🎉 再送出，文字仍保留且成功保存；標示解決／重新開啟成功；直接點擊標記文字能開啟討論。
- 實測修正：段落子選單放在 toolbar 的 DOM 內，避免 Portal 失焦使整個面板關閉；標記點擊使用 DOM 已折疊的選取狀態，並在 editor mount 後綁定捕獲事件。自動化對多行 inline span 的 bounding-box 中央可能點到行間空白，改以畫面上實際文字位置驗證。客戶端測試補齊 jsdom 的 `document.fonts` 替身。
- 檢查：`npm run check` 實際依序通過 typecheck、lint、17 檔／97 tests、client＋server build；`docker compose up -d --build --wait` 成功且 healthy；`(Invoke-WebRequest -Uri http://127.0.0.1:8081/healthz).StatusCode` 為 200；`npm run test:app -- http://127.0.0.1:8081` 25 項 PASS；`git diff --check` 通過。沒有新增或升級依賴。
- 限制：本輪是桌面驗收，未重新做實體手機、真實 IME、HTTPS 或完整備份還原；SQLite experimental、Vite 大 bundle 提示仍在。瀏覽器沒有 error，仍有既有 BlockNote viewport meta 缺少 `interactive-widget=resizes-content` 的手機相容性 warning。討論與頁面內容分別保存、分別版本控制；頁面歷史不回退留言或反應。只有自己的頁面可留言，沒有新增分享或多人協作。
- 截圖：`.local/validation/selection-panel-types.png`、`selection-comments.png`（gitignored）。合成驗收頁保留供使用者查看，測試分頁已關閉。

## 資料庫直接編輯與表格／清單／看板（2026-11-08 稍後）

- 依使用者追加授權實作三種視圖的新增、切換、重新命名、設定與確認刪除；上限 20 個且最後一個不可刪除。共用資料列，各自保存排序、AND 篩選、顯示欄位與看板分組；網址保存視圖 ID，分頁支援鍵盤方向鍵與 Home／End。沒有新增其他視圖類型或依賴。
- 空表格顯示兩列空白輸入位置，空白位置不寫入正式資料；可從名稱或屬性開始輸入。名稱／文字／數字／網址在格內編輯，Enter／失焦儲存、Escape 取消，中文組字不誤送；核取方塊直接切換。底部「新增頁面」與工具列「新增」直接輸入，失敗保留名稱或草稿並可重試，409 保留原版本與草稿、不靜默覆寫。
- 看板依單選欄位分組，沒有時自動建立「狀態」與三個繁中選項；既有資料留在「未設定」，不自動改值。支援群組內新增、拖曳把手移組與卡片選單移組。拖曳保留開始時的列版本，不在成功前搬移資料。清單可直接編輯名稱／屬性。清單與看板仍分批載入，每批 100 列，群組計數為已載入數量，介面明示未載入完整資料；未實作卡片手動排序。
- migration `0006_database_views` 在交易中保留舊視圖所有欄位並放寬類型 CHECK；測試既有 ID／config／順序／時間保留、重跑冪等、刪頁級聯及外鍵完整性。新 API 繼續驗證 user_id、CSRF、Origin 與 If-Match，測試他人 404、缺 CSRF／外站 403、缺 If-Match 428、舊版 409；分組只接受本資料庫單選欄位，刪欄或變更型別清除失效分組。
- 客戶端測試覆蓋：兩列空白不預建紀錄、先填屬性建列、Enter＋blur 不重複送出、IME Enter、Escape、未完成數字、409 保留草稿、核取方塊防重複、清單改名、看板選單帶原版本移組。整合測試使用真正 API hooks 與模擬 fetch，驗證三視圖共用資料、視圖新增／改名／刪除、各自欄位設定、看板 groupBy 不被 URL override 清掉及鍵盤切換。
- 命令與結果：`npm run typecheck`、`npm run lint`、`npm test -- --reporter=dot`（19 檔／107 tests）、`npm run build` 全部通過；`git diff --check` 通過。沙箱內 Vitest／Vite 首次因 `spawn EPERM` 無法啟動，依批准在沙箱外重跑後通過。SQLite experimental 與 Vite 大 bundle 提示仍在。
- 容器：先執行 `docker compose exec -T app node dist/server/cli.js backup` 線上備份，再執行 `docker compose up -d --build --wait`，最終 healthy。`(Invoke-WebRequest -Uri http://127.0.0.1:8081/healthz).StatusCode` 為 200；`npm run test:app -- http://127.0.0.1:8081` 25 項 PASS。
- 實際 HTTP 冒煙：`node .local/database-smoke.mjs`（本機合成帳號、憑證不輸出）13 個主要請求通過，確認建立三種類型、正式空表沒有空白紀錄、自動狀態欄位、資料列直接改名／移組、過期版本拒絕、視圖改名保留類型、刪視圖不刪列；合成資料庫已清除並登出。第一次清理步驟將永久刪除的 204 誤判為 200，已修正驗收腳本並完整重跑通過，應用 API 本身正常。
- 限制：瀏覽器 inventory 回報 access host unavailable；Windows CUA 隨後因無法可靠辨識當前瀏覽器網址而停止。本輪沒有實際瀏覽器目視／截圖驗收、拖曳手勢驗收、實體手機或真實輸入法測試，未改用 CDP 繞過工具限制。以上元件與 HTTP 測試不等同瀏覽器端到端驗收。

## 桌面資料庫寬度修正（2026-11-08）

- 使用者截圖顯示桌面看板仍被筆記的 900px 閱讀欄與左右留白壓縮，需要橫捲才能看到所有群組。資料庫頁新增專用 class，桌面（≥768px）使用主內容區寬度、左右留 32px，移除資料庫本身額外的水平 margin；封面負 margin 同步調整。一般筆記與列頁面維持原閱讀欄。
- 桌面看板改用 grid，每欄在 220–280px 之間分配可用空間；空間足夠時完整呈現群組，群組太多或視窗太窄時才橫捲。手機保留原本 280px 固定欄寬與橫向捲動。
- `npm run typecheck`、`npm run lint`、`npm test -- --reporter=dot`（19 檔／107 tests）、`npm run build` 全過；`docker compose up -d --build --wait` healthy，`/healthz` 200；`git diff --check` 通過。這次是版面修正，沒有新增對應 CSS 的實作鏡像測試。
- 瀏覽器工具再次回報 access host unavailable，已停止 UI 驗收；本輪未取得修正後的實際瀏覽器截圖或量測結果。

## 1.0.2 發布前檢查（2026-11-08）

- `package.json` 與 `package-lock.json` 根套件版本同步更新為 1.0.2，沒有調整任何依賴版本。
- 再次執行 `npm run typecheck`、`npm run lint`、`npm test -- --reporter=dot`（19 檔／107 tests）、`npm run build`：全部通過。`docker compose up -d --build --wait` 成功、容器 healthy，`/healthz` 200；`GET /api/version` 實測回 `{ "version": "1.0.2" }`。
- `npm run test:app -- http://127.0.0.1:8081` 25 項 PASS。瀏覽器驗收限制沿用前述紀錄；發布說明包含線上備份、自動 migration、回退需還原備份及已知限制。

## 手機選取面板、鍵盤遮擋與段落類型選單修正（2026-11-09）

- 問題：BlockNote 的 FormattingToolbarController 在觸控裝置鍵盤開啟／編輯器聚焦時，即使沒有文字選取也會顯示手機工具列；自訂的桌面縱向面板因此遮擋輸入，並與原生選取選單同時出現。自訂段落類型 Menu 沒有關閉焦點攔截，點第一項展開時可能讓外層工具列消失。
- 修正：手機／粗指標裝置不掛載自動工具列，保留原生 contextmenu，只顯示主動操作的「格式與段落」入口；中文組字期間隱藏入口。點擊後開獨立的底部 Drawer，段落類型改在面板內切換，保留格式、顏色、連結、留言／反應及既有檔案工具。桌面使用專用控制器，段落 Menu 關閉 trapFocus／returnFocus 並保存原選取範圍。
- 選取保存：useSavedSelection 將 bookmark 隨文件變更映射，格式或留言操作前還原；不因焦點轉移改到其他段落。原範圍已刪除時顯示錯誤；相同 selection 不重設，避免粗體後切斜體把 stored marks 清掉。面板關閉後還原原位置與焦點。
- 鍵盤避讓：工具入口／底部面板依 VisualViewport 的 top／left／width／height 定位，兼顧鍵盤、畫面方向與安全區域，編輯器預留底部高度並捲動游標到入口上方。HTML viewport 加入 interactive-widget=resizes-content；容器回傳 HTML 已確認包含該設定。
- 新增 `tests/client/mobileSelection.test.tsx` 9 項，使用真正的 BlockNoteView、手機面板、桌面工具列及 Mantine 選單，只模擬網路與裝置／視口能力：輸入／選取／鍵盤縮放不自動開啟面板、原生 contextmenu 未攔截、鍵盤與焦點變化不關閉段落頁、對原選取的多段落轉換後繼續加粗、留言摘要保留範圍、游標處多重樣式與關閉後恢復、組字時隱藏入口、鍵盤高度與位移下的游標避讓、顏色／連結與清除格式保留 annotation、插入文件後範圍映射、刪除範圍後拒絕格式化鄰段，以及桌面第一項子選單真實點擊流程（部分情境合併於同一測試）。既有留言測試更新為模擬桌面專用控制器。
- 實際命令：`npm run typecheck`、`npm run lint`、`npm test -- --reporter=dot`（20 檔／116 tests）、`npm run build` 全部通過；`docker compose up -d --build --wait` 成功且 healthy；`(Invoke-WebRequest -Uri http://127.0.0.1:8081/healthz).StatusCode` 為 200；`npm run test:app -- http://127.0.0.1:8081` 25 項 PASS；`git diff --check` 通過。Vitest／Vite 子程序及 Docker API 因沙箱限制，依批准在沙箱外執行。未新增依賴、未改資料庫或認證協定。
- 限制：瀏覽器工具回報 access host unavailable，隨後使用者明確指示可略過瀏覽器測試，因此未繼續 UI 自動化。以上為 jsdom 元件／整合與 HTTP 檢查，沒有實際瀏覽器版面量測、手機原生選取選單、軟鍵盤或真實輸入法的實機驗收；不將模擬測試當成實機已驗證。

## 1.0.3 發布前檢查（2026-11-09）

- package.json 與 package-lock.json 根套件版本同步更新為 1.0.3，依賴版本維持不變。
- `npm run typecheck`、`npm run lint`、`npm test -- --reporter=dot`（20 檔／116 tests）、`npm run build` 全部通過；`docker compose up -d --build --wait` 成功且 healthy，`/healthz` 200；`GET /api/version` 實測回 `{ "version": "1.0.3" }`。
- `npm run test:app -- http://127.0.0.1:8081` 25 項 PASS。發布說明列出手機格式面板、段落類型與選取範圍修正，並明示依使用者指示略過瀏覽器／實體手機驗收。

## Code review 與資安修正（2026-11-10）

- 範圍：對 1.0.6 做整體 code review 與資安檢查後的修正，之後以 1.0.7 發布（見下一段）。問題清單與逐項狀態在本機的 `.local/CODE_REVIEW_2026-11-10.md`（不進版本控制）。
- 資安：全站請求大小上限（帳號端點 64 KB、JSON 8 MB、附件依 `NOTES_MAX_UPLOAD_MB`，chunked 也計數）；來源位址改取 `X-Forwarded-For` 最後一段並新增 `NOTES_CLIENT_IP_HEADER`，nginx 改為覆寫該標頭；登入限制改為「來源＋帳號」5 次、帳號總計 30 次，他人猜錯不再鎖住本人；登入／註冊檢查同源 `Origin` 並要求 `application/json`；邀請碼先驗證再寫入使用者；新增選用的 `NOTES_SETUP_TOKEN` 保護第一個管理者帳號；每小時清除過期 session；登入後導向只接受站內路徑。
- 離線與自動保存：輸入法組字中離開頁面／切背景會保存已輸入內容，連續組字最久 5 秒保存一次；資料列頁面不再把自己的保存當成遠端更新；衝突中繼續輸入的一般筆記仍存入裝置，無法存入時離開前先詢問；只改圖示／封面／最愛／搬移不再重載編輯器；被拒絕的草稿重試時送出修改後的內容；線上已刪除的筆記清除本機內文；換帳號時不再刪除另一帳號的未同步草稿，並移除其已同步副本與附件快取；還原歷史前先保存並同步。
- Service Worker：舊版不再刪除等待中新版的離線快取，啟用時補回缺少的介面檔；附件先回應再背景快取、可用 ETag 重新驗證、相同內容不重寫；不把 HTML 回應快取成資產。伺服器對不存在的 `/assets/*` 回 404。
- 其他：修改選項只移除指向已刪除選項的篩選，保留排序；資料庫仍在垃圾桶時拒絕單獨還原其資料列；標題輸入後立即離開仍會送出；斜線選單的子頁面可離線建立，失敗時顯示錯誤。
- 驗證中另外發現並修正：HTTPS overlay 的 nginx 把請求內容暫存到 16 MB 的 tmpfs，超過約 16 MB 的附件上傳回 500（`pwrite() ... No space left on device`）。改為串流轉送（`proxy_request_buffering off`、`proxy_max_temp_file_size 0`）。
- 實際命令：`npm run check`（typecheck、lint、test、build）全部通過，測試 30 檔／198 tests（新增 `tests/server/hardening.test.ts` 14 項、`tests/client/reviewFixes.test.tsx` 12 項、`tests/server/offlineShell.test.ts` 新增 5 項）。新增的客戶端測試在還原 `useAutosave.ts` 與 `offline/notes.ts` 後有 10 項失敗，確認能擋住回歸。`npm audit --omit=dev` 0 個漏洞。
- 容器：以獨立專案名稱與埠啟動（`docker compose -p notes-review -f compose.yaml -f compose.https.yaml up -d --build --wait`，自簽憑證、暫用 volume，未動到正式的 `notes_notes-data`），app 與 nginx 皆 healthy，`/healthz` 兩端 200，`node scripts/check-app.mjs http://127.0.0.1:18480` 31 項 PASS。經 nginx 實測：未登入送 300 MB（含 chunked）到登入端點 413 且記憶體維持約 29 MiB；輪替偽造 `X-Forwarded-For` 仍在額度用完後回 429；跨站 `Origin` 登入 403、`text/plain` 登入 415 且不設 cookie；已註冊與未註冊 email 搭配無效邀請碼回應相同；150 MB 上傳（上限 90 MB）413；50 MB 上傳 201 且下載回來內容相同。驗證後已 `down -v --rmi local` 移除。
- 限制：沒有實際瀏覽器、實體手機或真實輸入法的驗收；輸入法、離頁攔截與 Service Worker 行為以 jsdom／模擬環境測試為準。正式環境尚未重新部署。

## 1.0.7 發布前檢查（2026-11-10）

- `package.json` 與 `package-lock.json` 根套件版本同步更新為 1.0.7（`npm version 1.0.7 --no-git-tag-version`），沒有調整任何依賴版本；`src/server/releases.ts` 新增 1.0.7 的更新資訊，發布說明見 `docs/releases/1.0.7.md`。
- `npm run check`（typecheck、lint、30 檔／198 tests、build）全部通過；建置出的 `sw.js` 版號為 1.0.7。
- 容器：`docker compose -p notes-review up -d --build --wait`（獨立專案名稱、埠 18480、暫用 volume）healthy，`/healthz` 200，`GET /api/version` 實測回 1.0.7 與本版更新資訊，`node scripts/check-app.mjs http://127.0.0.1:18480` 31 項 PASS；驗證後已移除，未動到正式的 `notes_notes-data`。HTTPS overlay 的實測沿用上一段（程式碼相同，只差版號）。
- 限制沿用上一段：沒有實際瀏覽器、實體手機或真實輸入法的驗收；正式環境需另行重新部署。
