# 🎨 雲巔畫坊 (AI Painting Studio)

張文華醫師 (Famidoc Chang) 專屬的 **AI 繪圖美學基因庫 × 雙模型 PK 畫廊 × 創作副駕 × 學習活字典**。  
完整串接 Google Drive `[AI painting]` 創作筆記與 **My AI Island（雲巔美術館）**，並支援「全頁 Web App / PWA」＋「Chrome Side Panel 側邊欄」雙入口模式。

> 📘 **完整操作教學與對外分享指南**：請參閱 **[《雲巔畫坊完整使用手冊》](./USER_MANUAL.md)**（包含三大工作區實戰、每週自動同步 SOP、以及切換公開展示或分享給朋友自架時的完整處置步驟）。

---

## 🧩 系統四大組件

1. **Google Apps Script 私人資料庫引擎 (`gas/`)**
   - 直接在雲端增量讀取 `[AI painting]` 資料夾內的所有 `.gdoc`（保留兩段 Prompt、`💡 為什麼這樣下指令？`、特殊修飾詞說明與 `(Gemini)` / `(ChatGPT)` 成品圖）。
   - 將文字索引存入綁定試算表 `雲巔畫坊 AI Painting Studio DB`（`Works`、`Glossary`、`Config` 三張工作表），成品圖則提取至私人 Drive 資料夾 `雲巔畫坊_Images_Private`。
2. **核心 Web App / PWA (`web/` ＋ 線上版 `docs/`)**
   - **線上全頁 / PWA 網址**：[https://famidoc.github.io/ai-painting-studio/](https://famidoc.github.io/ai-painting-studio/)（電腦、手機皆可直接開啟或安裝為 PWA；程式與資料徹底分離，私人鎖定模式下外人無法讀取任何作品或草稿）。
   - 純原生 HTML/CSS/ES-JS，支援「曜石畫坊（深色）」與「宣紙晨光（淺色）」雙主題、IndexedDB 私人縮圖快取。
   - 內含三大工作區：**🎨 畫廊與積木**（雙圖 PK 與紅綠 Diff 對照）、**⚡ 創作副駕**（免 API Key 一鍵複製大師指令包給 Gemini App，亦預留 Gemini API Key 站內直出）、**📚 學習室與活字典**（雙模型實戰勝率雷達與可展開作品實例的雙語詞典）。
3. **Chrome Side Panel 擴充功能 (`chrome-extension/`)**
   - 直接內嵌 `web/` 介面，免啟動本機伺服器即可在 Chrome 開著 Gemini App 時右側滑出使用。
   - 工具列配有 **`⛶`（在新分頁開啟全頁大視窗）** 按鈕，想放大賞圖比對或研讀活字典時一鍵展開全螢幕分頁，並與側邊欄共用快取免重複登入；另支援網頁反白右鍵「⚡ 送進『雲巔畫坊』創作副駕」。
4. **每週增量同步管線 (`scripts/weekly_sync.py` ＋ Antigravity Skill `ai-painting-studio-sync`)**
   - 每週新增 3–4 份 `.gdoc` 後，一鍵增量同步並自動重新配對雲巔美術館、拆解積木與更新活字典。

---

## 🧩 安裝 Chrome Side Panel 擴充功能（約 30 秒）

1. 在 Chrome 網址列輸入並開啟：`chrome://extensions`
2. 開啟右上角的 **「開發人員模式」**。
3. 點擊左上角 **「載入未封裝項目」**，選擇資料夾：  
   `D:\antigravity\ai-painting-studio\chrome-extension`
4. 建議點擊瀏覽器右上角的拼圖圖示 📌 將 **「雲巔畫坊」** 固定到工具列。
5. 以後在 Chrome 開啟 Gemini App 作畫時：
   - 點擊工具列圖示，或按快捷鍵 **`Alt + Shift + P`** 即可在右側滑出畫坊！
   - 網頁上看到喜歡的一段描述，**反白選取 → 按滑鼠右鍵 →「⚡ 送進『雲巔畫坊』創作副駕」** 就會自動帶入發想框！

---

## 🔐 首次解鎖與未來切換公開模式

- **首次登入**：打開 Web App 或 Chrome Side Panel 時，輸入您本機 `secrets.local.json` 內的 `webAppUrl` 與 `token` 即可解鎖（只儲存於您的本機瀏覽器 `localStorage`）。
  - 本機快速啟動免打密碼版：執行 `python "D:\antigravity\ai-painting-studio\scripts\launch_studio.py"` 會自動開啟瀏覽器並帶入設定後立刻清除網址列。
- **未來想公開時如何切換？**
  - 開啟綁定的 Google 試算表 `Config` 工作表（或透過 GAS Script Properties）修改 `ACCESS_MODE`（並透過 `setConfig` API 同步更新）：
    - `private`（預設）：需要通關密鑰才能讀取所有作品與原稿。
    - `gallery_only`：只公開含 `(V)` 入選雲巔美術館的作品，自動隱藏未公開草稿、原版逆向 Prompt 與改寫分析。
    - `public`：完全公開模式。

---

## 🔄 日常使用與全自動更新（免開終端機）

1. **平時作畫**：照原本習慣在 Chrome Gemini App 創作並存入 Google Drive `[AI painting]`。
2. **站內一鍵雲端同步**：只要在畫坊或側邊欄右上角點擊 **`☁️ 同步新圖`**，即直接由雲端 Apps Script 自動掃描新增或修改的 `.gdoc`、提取雙圖、重新比對雲巔美術館並更新活字典，完成後立即刷新畫面。
3. **每週一自動更新（雙重機制）**：
   - **App 自動檢查（預設開啟）**：每週一過後第一次打開畫坊或側邊欄時，會在背景自動檢查並同步本週新作品（可在 `⚙️ 設定` 開關）。
   - **純雲端定時排程（選配）**：打開 Apps Script 專案左側「⏰ 觸發條件」→「新增觸發條件」→ 函式選 **`weeklyMondayAutoSync`** → 時間驅動 → 週計時器 → 每週一早上 8:00–9:00，即可連瀏覽器都免開、週週自動同步！
4. **若在 Antigravity 同步**：依然可直接說 **「同步新的 AI painting」**（呼叫 `scripts/weekly_sync.py`）。
5. **若更新過網頁程式**：執行 `python "D:\antigravity\ai-painting-studio\scripts\build_extension.py"` 同步更新 Side Panel 與 `docs/`，再到 `chrome://extensions` 點重新整理即可。
