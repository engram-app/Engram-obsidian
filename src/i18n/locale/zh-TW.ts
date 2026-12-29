import type { Dict } from "..";

// 繁體中文
const zhTW: Dict = {
	" (default)": "(預設)",
	"({count} errors)": "({count} 錯誤)",
	"...": "...",
	'... "{name}" ...': '... "{name}" ...',
	"1 vault, 2 devices": "1 個儲存庫，2 個裝置",
	"1. Make an account": "1. 建立帳號",
	"10 GB attachments": "10 GB 附件",
	"10 vaults, unlimited devices": "10 個知識庫，無限部裝置",
	"2. Connect your vault to Engram": "2. 將您的儲存庫連接到 Engram",
	"3. Connect your AI": "3. 連接您的 AI",
	"50 GB attachments": "50 GB 附件",
	"A browser window has opened. Sign in and enter this code to link your vault.":
		"已開啟瀏覽器視窗。登入並輸入此碼以連結您的儲存庫。",
	"A folder named {path} already exists on the server, so this folder's notes were moved into it":
		"伺服器上已存在名為 {path} 的資料夾，因此該資料夾中的筆記已移至其中",
	"A frontmatter key could not be parsed as YAML.": "無法將前置區塊中的鍵解析為 YAML。",
	"A note with that name already exists: {path}": "已存在同名的筆記：{path}",
	"A temporary server problem — retrying automatically.": "暫時的伺服器問題，正在自動重試。",
	"A tool made this folder. It syncs because you chose to sync it.":
		"這個資料夾是由工具建立的。它因為您選擇同步它而進行同步。",
	"AI / MCP setup guide": "AI / MCP 設定指南",
	"AI searches": "AI 搜尋",
	"API key": "API 金鑰",
	"API key access is turned off for this account. Sign in with your Engram account instead.":
		"此帳戶已關閉 API 金鑰訪問。請使用您的 Engram 帳號登入。",
	About: "關於",
	"Accept it to keep syncing.": "同意以繼續同步。",
	"Access token": "訪問令牌",
	"Account paused: Engram is not syncing": "帳戶已暫停：Engram 尚未同步",
	"Account setup incomplete.": "帳戶設定尚未完成。",
	"Account suspended. Contact support.": "帳戶已停用。請聯絡客服。",
	"Activity ({count})": "活動 ({count})",
	"Add to ignores": "加入忽略",
	"Added {pattern} to ignore patterns": "已將 {pattern} 加入忽略規則",
	"Advanced sync options": "進階同步選項",
	"All synced. Your vault and the cloud now match.": "已全部同步。您的儲存庫和雲端現在已同步。",
	"Already in sync. Nothing is deleted.": "已同步。不會刪除任何內容。",
	"Already up to date. Nothing needed syncing.": "已是最新的。無需同步任何內容。",
	"An unexpected error — retrying automatically.": "發生未預期的錯誤，正在自動重試。",
	"Another note on the server already has this name. Rename this note and it will sync.":
		"伺服器上已有同名的筆記。重新命名此筆記即可同步。",
	"Attachment not accepted": "附件未被接受",
	"Attachment storage full": "附件儲存空間已滿",
	"Attachment storage is full — upgrade for more.": "儲存空間已滿，升級以獲得更多空間。",
	"Attachment sync is disabled for this account.": "此帳戶已停用附件同步。",
	Attachments: "附件",
	"Attachments on this device": "此裝置上的附件",
	"Authenticated via Engram account (OAuth).": "透過 Engram 帳戶 (OAuth) 驗證。",
	"Authenticated via manual API key.": "透過手動 API 金鑰驗證。",
	Authentication: "驗證",
	Back: "返回",
	"Bearer token from your Engram account.": "來自您 Engram 帳戶的 Bearer Token。",
	Both: "兩者",
	Bug: "錯誤",
	"Build output": "建置輸出",
	"Can't reach the server — retrying automatically.": "無法連線伺服器，正在自動重試。",
	Cancel: "取消",
	Change: "變更",
	"Change vault": "變更儲存庫",
	"Check again": "重新檢查",
	"Check sync status": "檢查同步狀態",
	"Checking for changes.": "正在檢查變更。",
	"Checking server…": "正在檢查伺服器…",
	"Checking...": "正在檢查...",
	"Choose sync direction": "選擇同步方向",
	Clear: "清除",
	"Clear all": "清除全部",
	"Clear key": "清除金鑰",
	"Clear search": "清除搜尋",
	"Click to copy": "點擊複製",
	"Click to sync": "點擊以同步",
	Close: "關閉",
	"Cloud server": "雲端伺服器",
	"Code copied!": "驗證碼已複製！",
	"Comparing your vault with the cloud…": "正在比較您的儲存庫與雲端…",
	Complete: "完成",
	Confirm: "確認",
	"Confirm destructive sync": "確認覆寫同步",
	Conflict: "衝突",
	Confusing: "困惑",
	"Connect any AI (MCP)": "連接任何 AI (MCP)",
	"Connect to Engram first to send feedback.": "請先連接到 Engram 才能提供回饋。",
	"Connected — live sync active": "已連接 — 正在進行即時同步",
	"Connected — polling": "已連接 — 正在輪詢",
	"Connected — waiting for first sync decision": "已連接 — 正在等待首次同步決定",
	"Connection failed": "連線失敗",
	"Could not compare with the cloud. Check your connection.": "無法與雲端比較。請檢查您的連線。",
	"Could not create the vault — check your connection and try again.":
		"無法建立儲存庫 — 請檢查您的連線並重試。",
	"Could not load vaults: {error}": "無法載入知識庫：{error}",
	"Could not reach Engram — check connection": "無法連線到 Engram，請檢查連線",
	"Could not reach Engram. Check your connection, then check again.":
		"無法連線到 Engram。請檢查您的連線，然後再次檢查。",
	"Couldn't create vault — the name may be invalid or already in use.":
		"無法建立儲存庫 — 名稱可能無效或已被使用。",
	"Couldn't save a second copy": "無法儲存第二個副本",
	"Couldn't send your feedback, please try again.": "回饋傳送失敗，請再試一次。",
	Create: "建立",
	"Create a hosted account at {signup}, or self-host the server ({guide}).":
		"在 {signup} 建立帳戶，或自行架設伺服器 ({guide})。",
	"Create a new empty vault on the server, then sync this Obsidian vault into it.":
		"在伺服器上建立一個新的空白儲存庫，然後將此 Obsidian 儲存庫同步到其中。",
	"Custom patterns": "自訂規則",
	"Daily AI search limit reached. Free searches are shared across Obsidian, the web app and MCP. Upgrade for unlimited.":
		"每日 AI 搜尋次數已達上限。免費搜尋次數在 Obsidian、網頁應用程式和 MCP 之間共享。升級以獲得無限次數。",
	"Debug (verbose)": "偵錯 (詳細)",
	"Delete all local files, then download from remote": "刪除所有本地檔案，然後從遠端下載",
	"Delete all on remote, then upload local files": "刪除遠端所有檔案，然後上傳本地檔案",
	"Delete all {count} files currently on the server": "刪除伺服器上目前的所有 {count} 個檔案",
	"Delete all {count} files in this vault": "刪除此儲存庫中的所有 {count} 檔案",
	Deleted: "已刪除",
	Deleting: "正在刪除",
	"Deleting {count} local files.": "刪除 {count} 個本地檔案。",
	"Deleting {count} on the cloud.": "正在從雲端刪除 {count} 個檔案。",
	"Deletion not delivered yet, retrying": "刪除尚未完成，正在重試",
	"Device limit reached. Disconnect a device or upgrade.":
		"已達到裝置數量上限。請斷開一個裝置或升級。",
	"Device swap cooldown active. Wait or upgrade.": "裝置切換暫停中。請稍候或升級。",
	Diagnostics: "診斷",
	"Diagnostics detail": "診斷詳情",
	"Disconnect (clear login)": "斷線 (清除登入)",
	Disconnected: "已斷線",
	Dismiss: "關閉",
	Documentation: "文件",
	Done: "完成",
	"Download everything": "下載所有內容",
	"Download remote files without uploading the local": "下載遠端檔案，不上傳本地檔案",
	"Download {count} files from the server": "從伺服器下載 {count} 個檔案",
	Downloading: "正在下載",
	"Downloading {count}.": "下載中 {count}.",
	"Engram Cloud": "Engram 雲端",
	"Engram Sync: new notes in {folder} are not uploaded, because {file} shows that a tool made this folder. To sync them, choose Sync anyway in the Advanced settings.":
		"Engram 同步：{folder} 中的新筆記未上傳，因為 {file} 顯示一個工具建立了此資料夾。若要同步這些筆記，請在「進階」設定中選擇「強制同步」。",
	"Engram Sync: pulled {count} changes": "Engram 同步：已同步 {count} 項變更",
	"Engram Sync: pulled {count} files from server": "Engram 同步：已從伺服器讀取 {count} 個檔案",
	"Engram Sync: pulled {pulled}": "Engram 同步：已下載 {pulled}",
	"Engram Sync: pulled {pulled} (local extras deleted)":
		"Engram 同步：已下載 {pulled} (已刪除本地額外檔案)",
	"Engram Sync: pulled {pulled}, but {count} files could not be pulled. Open the sync log for details.":
		"Engram 同步：已同步 {pulled}，但 {count} 個檔案同步失敗。點擊查看同步記錄以了解詳細資訊。",
	"Engram Sync: pulled {pulled}, but {count} local extras could not be deleted. Open the sync log for details.":
		"Engram 同步：已同步 {pulled}，但 {count} 本地額外資料無法刪除。點擊同步記錄查看詳細資訊。",
	"Engram Sync: pulled {pulled}, pushed {pushed}":
		"Engram 同步：已讀取 {pulled}，已推送 {pushed}",
	"Engram Sync: pushed {count} files": "Engram 同步：已推送 {count} 個檔案",
	"Engram Sync: pushed {pushed}": "Engram 同步：已推送 {pushed}",
	'Engram Sync: renamed "{name}" (unsupported characters)':
		'Engram 同步：已將 "{name}" 重新命名（包含不受支援的字元）',
	"Engram Sync: replaced remote with local ({pushed} uploaded)":
		"Engram 同步：已用本地檔案取代遠端檔案 ({pushed} 已上傳)",
	'Engram Sync: sync state for "{name}" was unreadable — using the on-disk copy.':
		'Engram 同步：無法讀取 "{name}" 的同步狀態，正在使用本地副本。',
	"Engram Sync: {count} items on the server were kept because they may have changed on this device during the sync. Delete the ones you do not want.":
		"Engram 同步：伺服器上 {count} 筆資料被保留，因為它們可能在同步期間在本裝置上被修改。刪除您不需要的資料。",
	"Engram Sync: {count} notes on the server could not be deleted. Run it again.":
		"Engram 同步：伺服器上 {count} 筆記無法刪除。請再次執行。",
	"Engram Sync: {details}": "Engram 同步：{details}",
	"Engram URL": "Engram 位址",
	"Engram Vault Sync {version} is available. {link}.":
		"Engram Vault Sync {version} 可用。{link}。",
	"Engram could not check where this file is on your disk, so it did not move or delete it.":
		"Engram 無法檢查此檔案在您磁碟上的位置，因此未移動或刪除它。",
	"Engram found {count} files that were imported from outside your vault into the {folders} folder by a sync bug, now fixed.":
		"Engram 發現 {count} 個檔案，這些檔案因為同步錯誤，從儲存庫外部被導入到 {folders} 資料夾，此問題已修正。",
	"Engram is the backend that powers sync and semantic search.":
		"Engram 是提供同步和語意搜尋功能的後端。",
	"Engram search": "Engram 搜尋",
	"Engram server changed — sign in again to continue.":
		"Engram 伺服器已變更 — 請重新登入以繼續。",
	"Engram sync: checking...": "Engram 同步：正在檢查...",
	"Engram sync: everything in sync": "Engram 同步：所有內容已同步",
	"Engram sync: live sync requires a plugin update — please update the Engram vault sync plugin.":
		"Engram 同步：即時同步需要插件更新 — 請更新 Engram 儲存庫同步插件。",
	"Engram sync: pulling all from server...": "Engram 同步：正在從伺服器拉取所有內容...",
	"Engram sync: server does not support reconciliation (update backend)":
		"Engram 同步：伺服器不支援資料比對 (更新後端)",
	"Engram sync: sync failed": "Engram 同步：同步失敗",
	"Engram sync: syncing...": "Engram 同步：正在同步...",
	"Engram unreachable. Showing matches from this device only.":
		"Engram 無法連線。僅顯示此設備上的匹配結果。",
	"Engram's {document} update, effective {date}.":
		"Engram 的 {document} 更新，自 {date} 起生效。",
	"Engram: account paused": "Engram: 帳戶已暫停",
	"Engram: checked a moment ago. Try again in a few seconds.":
		"Engram: 剛剛檢查過。請稍後幾秒鐘再試一次。",
	"Engram: could not reach the server. We will keep checking automatically.":
		"Engram: 無法連線到伺服器。我們將自動持續檢查。",
	"Engram: disconnected. Open Engram settings to reconnect.":
		"Engram：已斷線。前往 Engram 設定重新連接。",
	"Engram: error": "Engram：錯誤",
	"Engram: finish setup": "Engram：完成設定",
	'Engram: frontmatter problem in "{name}"': 'Engram："{name}" 存在前置資料問題',
	"Engram: live": "Engram：已連線",
	"Engram: not connected": "Engram：未連接",
	"Engram: offline": "Engram：離線",
	"Engram: offline ({count} queued)": "Engram: 離線 (已排隊 {count} 項)",
	"Engram: pending ({count})": "Engram：待處理 ({count})",
	"Engram: plan upgraded — syncing {count} attachments…":
		"Engram：方案升級中 — 同步 {count} 個附件…",
	"Engram: plugin settings file was corrupted and could not be recovered. You may need to reconnect in settings.":
		"Engram：插件設定檔案已損毀，無法恢復。您可能需要在設定中重新連接。",
	"Engram: ready": "Engram：已就緒",
	"Engram: recovered plugin settings from a backup after a corrupted save.":
		"Engram: 從備份恢復插件設定，因為儲存時發生錯誤。",
	"Engram: settings tab failed to render ({error})": "Engram：設定標籤載入失敗 ({error})",
	"Engram: sign in again on this device. Engram now keeps your login in this device's secure storage instead of the synced plugin settings.":
		"Engram: 請再次在本裝置上登入。Engram 現在會將您的登入資訊儲存在本裝置的安全儲存空間，而不是同步的插件設定中。",
	"Engram: sign-in failed ({error})": "Engram：登入失敗 ({error})",
	"Engram: signed out": "Engram：已登出",
	"Engram: still checking your last sign-in. Try again in a few seconds.":
		"Engram: 仍在驗證您上次的登入狀態。請稍後幾秒鐘再次嘗試。",
	"Engram: still refused by the server. We will keep checking automatically.":
		"Engram: 仍然被伺服器拒絕。我們將自動持續檢查。",
	"Engram: sync conflict on {path} — your local edit was saved as {copy}":
		"Engram：{path} 同步衝突 — 您的本地修改已儲存為 {copy}",
	"Engram: sync failed. Open the sync log for details.":
		"Engram：同步失敗。點擊查看同步記錄以取得詳細資訊。",
	"Engram: sync is not set up yet, so nothing in this vault will sync.":
		"Engram: 尚未設定同步，因此此儲存庫中的內容不會同步。",
	"Engram: sync is paused. This edit was not synced. Choose a sync direction to resume.":
		"Engram：同步已暫停。此編輯尚未同步。選擇同步方向以繼續。",
	"Engram: sync paused": "Engram：同步暫停",
	"Engram: syncing": "Engram：同步中",
	"Engram: syncing ({count})": "Engram：同步中 ({count})",
	"Engram: the server accepts this device again. Sync is resuming.":
		"Engram: 伺服器已重新允許此設備。同步正在恢復。",
	"Engram: the server answered for a different account, so sync is paused. Your sign-in was kept. To fix this, sign out and sign in again in Engram settings.":
		"Engram：伺服器回應了另一個帳戶，因此同步已暫停。您的登入資訊已保留。若要解決此問題，請在 Engram 設定中登出並重新登入。",
	'Engram: the server had a different version of {count} files. Your versions are in "{folder}".':
		'Engram: 伺服器擁有 {count} 檔案的不同版本。您的版本位於 "{folder}"。',
	'Engram: the server had a different version of {count} notes. Your versions are in "{folder}".':
		'Engram: 伺服器有不同版本的 {count} 筆記。您的版本在 "{folder}"。',
	"Engram: the server sent a sign-in link that is not https, so it was not opened.":
		"Engram: 伺服器發送的登入連結不是 https，因此未開啟。",
	"Engram: this account is paused, so syncing is off. Your changes stay on this device. Contact {email} to get it restored.":
		"Engram: 此帳戶已暫停，因此同步已關閉。您的變更會保留在本裝置上。請聯絡 {email} 以恢復同步。",
	"Engram: this plugin is too old to sync (needs {version} or newer). Update it to continue.":
		"Engram：此插件版本過舊，無法同步（需要 {version} 或更新版本）。更新後才能繼續。",
	"Engram: this plugin is too old to sync. Update it to continue.":
		"Engram：此插件版本過舊，無法同步。更新後才能繼續。",
	"Engram: this plugin is too old to sync. {versions}":
		"Engram: 此插件版本過舊，無法同步。{versions}",
	"Engram: this vault no longer exists on the server. Pick or create a vault to continue.":
		"Engram: 此儲存庫不再存在於伺服器上。請選擇或建立一個儲存庫以繼續。",
	"Engram: this version of Obsidian cannot store your sign-in securely, so it is saved in the vault's plugin settings. Update Obsidian to keep it out of the vault folder.":
		"Engram: Obsidian 的這個版本無法安全地儲存您的登入資訊，因此已儲存在儲存庫的插件設定中。更新 Obsidian 以使其不在儲存庫資料夾中。",
	"Engram: update required": "Engram: 需要更新",
	"Engram: your login expired — open Engram settings to reconnect.":
		"Engram：您的登入已過期 — 請在 Engram 設定中重新連接。",
	"Engram: your server address uses http://, so your sign-in token travels unencrypted over the internet. Change it to https:// in Engram settings.":
		"Engram: 您的伺服器位址使用 http://，您的登入憑證將以未加密的方式在網路上傳輸。請在 Engram 的設定中將其變更為 https://。",
	"Engram: your server or login changed, so the last sign-in was not used. Sign in again if you still need it.":
		"Engram: 您的伺服器或登入資訊已變更，因此上次登入的資訊無效。如果仍需要，請重新登入。",
	"Engram: your server runs version {version}, which is too old for this plugin, so sync cannot connect. Update the server to {min} or newer.":
		"Engram: 您的伺服器運行版本 {version}，該版本過於舊，此插件無法連接。請將伺服器更新至 {min} 或更新版本。",
	"Engram: {count} attachments skipped. See Sync Center for why.":
		"Engram: 由於 {count}，已略過這些附件。請查看同步中心了解原因。",
	"Engram: {count} files failed to sync{detail} — open Sync Center":
		"Engram：{count} 個檔案同步失敗{detail} — 開啟同步中心",
	"Engram: {count} notes have frontmatter problems. Open Sync Center to fix.":
		"Engram: {count} 筆記存在前置元資料問題。開啟同步中心以修正。",
	"Engram: ⚠ {count} sync errors": "Engram：⚠ {count} 個同步錯誤",
	"Enter a name for the new vault": "輸入新儲存庫的名稱",
	"Enter an API key first": "先輸入 API 金鑰",
	Error: "錯誤",
	"Error: {error}": "錯誤：{error}",
	"Errors only": "僅限錯誤",
	"Everything is in sync": "所有內容已同步",
	"Failed to start device flow. Check your Engram URL and try again.":
		"啟動裝置流程失敗。請檢查您的 Engram 位址並重試。",
	"Failed to switch vault: {error}": "切換儲存庫失敗：{error}",
	"File exceeds the {limit} limit": "檔案超過 {limit} 限制",
	"File not found locally: {path}": "找不到本地檔案：{path}",
	"File too large for your plan.": "檔案太大，超出您的方案限制。",
	"File type not accepted": "檔案類型不受支援",
	"Files that will be deleted:": "將刪除的檔案：",
	"Filter by folder…": "依資料夾篩選…",
	"Filter by tags…": "依標籤篩選…",
	"Finish setting up your account at app.engram.page to start syncing.":
		"前往 app.engram.page 完成帳戶設定，以開始同步。",
	"Finish sync setup": "完成同步設定",
	"Finished with some errors. Open the sync log to see what failed.":
		"已完成，但有部分錯誤。開啟同步記錄以查看失敗的原因。",
	"First sync, this may take a moment.": "首次同步，可能需要一些時間。",
	"Folder limit reached": "資料夾數量已達上限",
	"Folder limit reached. New empty folders stay on this device. Delete folders or upgrade.":
		"資料夾數量已達上限。新的空資料夾會保留在本機。刪除資料夾或升級。",
	"Folder limit reached. Notes and files in new folders stay on this device. Delete folders or upgrade.":
		"資料夾數量已達上限。新資料夾中的筆記和檔案會保留在本機。刪除資料夾或升級。",
	Free: "免费",
	"From {path}": "來自 {path}",
	"Frontmatter could not be parsed": "無法解析 Frontmatter",
	"Frontmatter isn't valid YAML.": "YAML 前置區塊格式無效。",
	'Frontmatter key "{key}" could not be parsed as YAML.':
		'無法將前置區塊中的鍵 "{key}" 解析為 YAML。',
	"Frontmatter needs a fix": "Frontmatter 需要修正",
	"Generate new code": "重新生成驗證碼",
	"Getting set up": "開始設定",
	"Getting started…": "正在開始…",
	"GitHub Sponsors": "GitHub Sponsors",
	"How do you feel about Engram?": "您對 Engram 的感受如何？",
	Idea: "建議",
	"If this plugin saves you time, consider supporting development.":
		"如果此插件能節省您的時間，請考慮贊助開發。",
	Ignore: "忽略",
	"Ignore patterns": "忽略規則",
	"Ignored ({count})": "已忽略 ({count})",
	"Ignored {path} — won't sync until restored from Sync Center.":
		"已忽略 {path} — 除非從同步中心恢復，否則不會同步。",
	"Imported from outside your vault": "從儲存庫外部匯入",
	Info: "資訊",
	"Invalid API key": "API 金鑰無效",
	"It's OK to email me about this": "您可以透過電子郵件與我聯繫",
	"Join our Discord": "加入我們的 Discord",
	Keyword: "關鍵字",
	"Last sync: {when}": "上次同步：{when}",
	"Learn more": "了解更多",
	"License: {name}": "授權：{name}",
	"Limit reached. Upgrade to continue.": "已達上限。升級以繼續。",
	"Link Claude, Cursor, ChatGPT, or any MCP app so it can read and write your notes. ":
		"連接 Claude、Cursor、ChatGPT 或任何 MCP 應用程式，讓它們可以讀取和寫入您的筆記",
	"Link Obsidian to Engram": "將 Obsidian 連結至 Engram",
	"Live sync did not connect in time. Try again in a moment.": "即時同步未及時連接。請稍後再試。",
	"Live sync was refused for this account, so the comparison can't run. Check your plan or update the plugin.":
		"此帳戶的即時同步已拒絕，因此無法進行比較。請檢查您的方案或更新此插件。",
	"Loading vaults…": "正在載入知識庫…",
	"Love it": "非常喜歡",
	"Make new vault": "建立新的儲存庫",
	"Manage account": "管理帳戶",
	"Minimum severity that ships while diagnostics are on. Higher levels send fewer lines. Default: Warnings and errors.":
		"診斷功能啟用時，顯示的最低嚴重程度。較高的等級會傳送較少的資訊。預設：警告和錯誤。",
	"Missing on the server": "伺服器上遺失",
	"Name already taken": "名稱已被使用",
	"Needs attention ({count})": "需要注意 ({count})",
	"Network unavailable": "無法連線網路",
	"New files here are not uploaded: only tools use this folder name. Files already synced keep syncing.":
		"這裡的新檔案不會上傳：只有工具會使用這個資料夾名稱。已同步的檔案將繼續同步。",
	"New files here are not uploaded: {file} shows that a tool made this folder. Files already synced keep syncing.":
		"這裡的新檔案不會上傳：{file} 顯示是由工具建立的資料夾。已同步的檔案將繼續同步。",
	"New here? Watch the setup video": "第一次使用？觀看設定影片",
	"New vault": "新儲存庫",
	"No activity yet. Push or pull to see entries here.":
		"尚未有任何活動。推送或拉取以查看這裡的記錄。",
	"No files ignored. Use the ignore button on a failure row to stop syncing it.":
		"沒有忽略任何檔案。點擊失敗項目的「忽略」按鈕，停止同步它。",
	"No other vaults available.": "無法使用其他知識庫。",
	"No results found": "未找到結果",
	"No source path for this result": "此結果沒有來源路徑",
	"No sync activity this session.": "此階段沒有同步活動。",
	"No vault is selected. Pick a vault in Engram settings.":
		"尚未選擇儲存庫。在 Engram 設定中選擇一個儲存庫。",
	"No vaults found — first sync will create one": "未找到任何知識庫 — 首次同步會建立一個",
	"Not approved yet. Approve the link in your browser, then check again.":
		"尚未通過驗證。請在瀏覽器中批准連結，然後再次檢查。",
	"Not configured": "未配置",
	"Not connected yet. Click to open settings and link this vault.":
		"尚未連接。點擊以開啟設定並連結此儲存庫。",
	"Not connected. Enter your Engram server URL below to start syncing.":
		"未連線。請在下方輸入您的 Engram 伺服器網址以開始同步。",
	"Not now": "稍後",
	"Not signed in, or the session expired. Sign in again in Engram settings.":
		"未登入，或會話已過期。請在 Engram 設定中重新登入。",
	"Not signed in. Click to open settings and reconnect.": "未登入。點擊開啟設定並重新連接。",
	"Not synced on your plan ({count})": "您的方案未包含此同步 ({count})",
	"Not syncing: this account is paused. Contact {email}.":
		"尚未同步：此帳戶已暫停。請聯絡 {email}。",
	"Not syncing: this plugin version is too old (needs {version} or newer). Click to update.":
		"尚未同步：此插件版本過舊（需要 {version} 或更新版本）。點擊以更新。",
	"Not syncing: this plugin version is too old. Click to update.":
		"尚未同步：此插件版本過舊。點擊以更新。",
	"Note couldn't be processed": "筆記處理失敗",
	"Note limit reached. Upgrade to keep adding notes.": "筆記數量已達上限。升級以繼續新增筆記。",
	"Note not synced locally": "筆記尚未本地同步",
	"Notes on this device": "此裝置上的筆記",
	"Notes stored": "筆記已儲存",
	"Nothing in this vault syncs until you choose how to merge it with the server.":
		"在您選擇如何將此儲存庫與伺服器合併之前，不會進行任何同步。",
	"Nothing is deleted.": "不會刪除任何內容。",
	"Nothing needs your attention. 🎉": "目前沒有需要您關注的項目。🎉",
	"Nothing to sync yet — this vault is empty on both sides. Start syncing and everything you write appears on your other devices.":
		"目前沒有任何內容需要同步 — 此儲存庫在兩端都是空的。開始同步，您寫下的所有內容都會顯示在其他裝置上。",
	"Nothing to sync yet: every file here is on your ignore list. Start syncing and everything you write appears on your other devices.":
		"尚未有任何內容可同步：這裡的所有檔案都在您的忽略列表中。開始同步，您寫下的所有內容都會顯示在其他裝置上。",
	"Nothing was deleted: another sync is still running. Try again when it finishes.":
		"沒有刪除任何內容：另一個同步正在進行中。完成後再試。",
	"Nothing was deleted: the full list of notes could not be read from the server. Try again.":
		"沒有刪除任何內容：無法從伺服器讀取所有筆記的完整列表。請再次嘗試。",
	"Nothing will be deleted.": "不會刪除任何內容。",
	"Nothing will be removed from this device.": "此裝置上的內容不會被刪除。",
	"Only part of the vault was pulled: the full list could not be read from the server. Try again.":
		"僅同步了部分儲存庫：無法從伺服器讀取完整清單。請再試一次。",
	Open: "開啟",
	"Open Connection": "開啟連線",
	"Open Engram": "開啟 Engram",
	"Open Engram settings": "開啟 Engram 設定",
	"Open Engram to check your vault and confirm everything synced.":
		"開啟 Engram 以檢查您的儲存庫，並確認所有內容已同步。",
	"Open connection tab": "開啟連線標籤",
	"Open note": "開啟筆記",
	"Open search sidebar": "開啟搜尋側邊欄",
	"Open sync center": "開啟同步中心",
	"Open sync setup": "開啟同步設定",
	"Open the file to resolve the conflict, then sync again.": "開啟檔案以解決衝突，然後再次同步。",
	"Opens your browser to sign in, or create an account if you don't have one yet, then links this vault.":
		"開啟您的瀏覽器以登入，或如果您還沒有帳號，請建立一個帳號，然後將此儲存庫連結到您的帳號。",
	"Or authenticate with a token instead of signing in.": "或使用 Token 進行驗證，而非登入。",
	"Paths to skip (one per line). Folder patterns end with /. Built-in: {configDir}/, .trash/, .git/":
		'需忽略的路徑 (每行一個)。資料夾路徑以 "/" 結尾。內建：{configDir}/, .trash/, .git/',
	"Pick a vault": "選擇一個儲存庫",
	"Pick a vault (previous: '{name}' not found)": "選擇一個儲存庫 (上次：{name} 未找到)",
	"Pick a vault (previous: id {id} not found)": "選擇一個儲存庫 (上次：ID {id} 未找到)",
	"Pick a vault to sync with. We will recalculate the sync preview after you choose.":
		"選擇一個要同步的儲存庫。您選擇後，我們會重新計算同步預覽。",
	"Plan usage": "使用情況",
	Plans: "方案",
	"Privacy Policy": "隱私權政策",
	Pro: "Pro 版",
	"Pull all aborted: another sync is running. Try again when it finishes.":
		"讀取失敗：另一個同步正在進行中。完成後再試。",
	"Pull all failed: {error}": "全部同步失敗：{error}",
	"Pull all from server (force overwrite)": "從伺服器拉取所有內容 (強制覆蓋)",
	Pulled: "已拉取",
	"Push entire vault": "完整同步儲存庫",
	Pushed: "已推送",
	"Python virtual environment": "Python 虛擬環境",
	"Read it": "閱讀內容",
	"Real-time sync": "即時同步",
	"Reconnect your account to resume syncing.": "重新連接帳號即可繼續同步。",
	Refresh: "重新整理",
	"Remote vault": "遠端儲存庫",
	"Remove tag {tag}": "移除標籤 {tag}",
	"Replacing the remote stopped early: the ignore list changed during sync. Some remote notes were not removed; run it again.":
		"遠端同步中斷：忽略列表在同步期間已變更。部分遠端筆記未被移除；請再次執行。",
	"Report an issue": "回報問題",
	"Report an issue on GitHub": "在 GitHub 上回報問題",
	"Request failed ({status})": "請求失敗 ({status})",
	Restore: "恢復",
	"Restored {path} — will sync on next push.": "已還原 {path} — 下次推送時會同步。",
	"Retry all now": "立即重試全部",
	"Retrying automatically ({count})": "自動重試 ({count})",
	"Review and accept": "檢閱並同意",
	"Run in background": "在背景執行",
	"Run your own Engram server": "運行您自己的 Engram 伺服器",
	"Safe choice: combines both sides, nothing is deleted.":
		"安全選項：合併兩邊，不會刪除任何內容。",
	Save: "儲存",
	"Search across all vaults at once": "一次搜尋所有知識庫",
	"Search all your notes": "搜尋所有筆記",
	"Search failed — check connection": "搜尋失敗 — 檢查連線",
	"Search settings": "搜尋設定",
	"Search your vault…": "搜尋您的儲存庫…",
	"See full pricing": "詳閱價格",
	"See the AI setup guide": "參閱 AI 設定指南",
	"Select which vault this plugin syncs with.": "選擇此插件要同步的儲存庫。",
	"Self-hosted": "自行託管",
	Semantic: "語意",
	"Semantic search": "語意搜尋",
	Send: "傳送",
	"Send debug logs. Note content stays private.": "發送除錯日誌。筆記內容保持私有。",
	"Send detailed sync, vault, and connection activity to the server for troubleshooting, with distributed tracing on requests. Metadata only, never note content. Turns itself off after 24 hours.":
		"將詳細的同步、儲存庫和連線資訊發送到伺服器以供除錯，並對請求進行分散式追蹤。僅傳送元數據，絕不傳送筆記內容。啟用後 24 小時自動關閉。",
	"Send feedback": "提供回饋",
	"Sending…": "傳送中…",
	"Server error": "伺服器錯誤",
	"Server error ({status}) — check Engram logs": "伺服器錯誤 ({status}) — 請檢查 Engram 日誌",
	"Server unreachable — changes will sync when connected": "伺服器無法連線 — 連線時會同步變更",
	"Set up sync for this vault": "設定此儲存庫的同步",
	"Setup is not finished — nothing will sync until you choose a sync direction. Click to finish.":
		"設定尚未完成—在您選擇同步方向之前，不會進行任何同步。點擊以完成。",
	"Show files ({count}) ▾": "顯示檔案 ({count}) ▾",
	"Show sync log": "顯示同步記錄",
	"Showing {count} entries": "顯示 {count} 筆資料",
	"Sign in": "登入",
	"Sign in (or enter your server URL and key) on the connection tab, then run your first sync.":
		"開啟「連接」標籤",
	"Sign in or create an account": "登入或建立帳號",
	"Sign out": "登出",
	"Sign-in expired": "登入逾時",
	"Sign-in required to load vaults": "登入後才能載入知識庫",
	"Signed in as {email}": "已登入：{email}",
	"Skip new files": "略過新檔案",
	Skipped: "已跳過",
	"Some may be originals that were moved there. Open the folder to check them and move any back where they belong. Engram will not change them.":
		"其中一些可能是被移動到那裡的原始檔案。開啟資料夾檢查它們，並將任何檔案移回其應在的位置。Engram 不會更改它們。",
	"Source: {link}": "來源：{link}",
	"Start syncing": "開始同步",
	Starter: "Starter",
	"Starting...": "正在啟動...",
	Stats: "統計",
	"Support development": "贊助開發",
	"Switch to sign in": "切換至登入模式",
	"Switch vault": "切換儲存庫",
	"Switched to {mode}.": "已切換至 {mode}。",
	Sync: "同步",
	"Sync anyway": "強制同步",
	"Sync complete": "同步完成",
	"Sync failed": "同步失敗",
	"Sync in progress...": "正在同步...",
	"Sync log": "同步記錄",
	"Sync now": "立即同步",
	"Sync paused — click to choose a sync direction": "同步已暫停 — 點擊選擇同步方向",
	"Sync preview": "同步預覽",
	"Sync server": "同步伺服器",
	"Sync these now": "立即同步這些",
	"Sync...": "同步中...",
	"Synced. Some attachments were skipped (see below).": "已同步。部分附件已略過 (請參閱下方)。",
	"Syncing attachments": "同步附件",
	"Syncing your vault": "同步您的儲存庫",
	"Syncing...": "同步中...",
	"Syncing…": "同步中…",
	"Tell us anything": "隨時告訴我們",
	"Temporary errors. These clear themselves once the server recovers.":
		"暫時錯誤。伺服器恢復後會自動消失。",
	"Terms of Service": "服務條款",
	"Thanks, we read every message.": "感謝您，我們會閱讀每一則訊息。",
	"That does not look like a complete server address. Include the scheme, for example http://127.0.0.1:4000":
		"這看起來不是完整的伺服器位址。請包含 schema，例如 http://127.0.0.1:4000",
	"That does not look like an Engram API key (expected {prefix}…).":
		"這看起來不像 Engram API 金鑰（預期為 {prefix}…）。",
	"The Engram server no longer accepts this plugin version (it needs {version} or newer), so notes are not being sent or received. Changes made on this device stay here until you update.":
		"Engram伺服器不再接受此插件版本（需要{version}或更新版本），因此筆記無法傳送或接收。在此設備上所做的變更會暫時保留，直到您更新。",
	"The Engram server no longer accepts this plugin version, so notes are not being sent or received. Changes made on this device stay here until you update.":
		"Engram伺服器不再接受此插件版本，因此筆記無法傳送或接收。在此設備上所做的變更會暫時保留，直到您更新。",
	"The Engram server no longer accepts this plugin version. {versions} Changes made on this device stay here until you update.":
		"Engram伺服器不再支援此插件版本。{versions} 此設備上的變更會暫時保留，直到您更新。",
	"The download failed. Edits to this file stay on this device until it works.":
		"下載失敗。此檔案的修改內容會暫存在本機，直到下載成功。",
	"The file is over the server's size limit. Compress or split it, then it will sync.":
		"檔案超過伺服器大小限制。壓縮或分割後，即可同步。",
	"The file is too large for the server.": "檔案太大，伺服器無法處理。",
	"The note synced, but its frontmatter could not be fully parsed. Open it to fix the highlighted line.":
		"筆記已同步，但其 Frontmatter 無法完全解析。開啟它以修正標示的行。",
	"The server couldn't process this note. Check its contents, then edit and save to try again.":
		"伺服器無法處理此筆記。請檢查內容，編輯並儲存後再次嘗試。",
	"The server does not accept this type of file. It will retry if the file changes.":
		"伺服器不接受此類檔案。檔案變更時會再次嘗試。",
	"The server lost this file's stored content and will try to restore it. Nothing on this device was changed.":
		"伺服器已遺失此檔案的內容，將嘗試恢復。此設備上的內容未變更。",
	"The server took too long to respond. Try again.": "伺服器回應時間過長。請重試。",
	"The sync stopped because you switched to another vault. Run it again if you still want it.":
		"同步已停止，因為您切換了儲存庫。如果仍想使用，請再次執行。",
	"The vault changed while loading. Close this and try again.":
		"載入期間，儲存庫發生變更。請關閉並重新嘗試。",
	"These files are fine. Each card below says why they did not sync.":
		"這些檔案沒有問題。下方卡片說明了為何未同步。",
	"These files are in new folders. They stay on this device and sync once there is room. Delete folders or upgrade.":
		"這些檔案位於新資料夾中。它們會保留在本機，並在有可用空間時同步。刪除資料夾或升級。",
	"They came from:": "來源：",
	"This account is paused, so notes are not being sent or received. Changes made on this device stay here. Contact {email} to get it restored. Syncing resumes by itself once it is.":
		"此帳戶已暫停，因此筆記不會傳送或接收。在本裝置上做的變更會保留在此處。請聯絡 {email} 以恢復同步。當帳戶恢復正常後，同步將自動恢復。",
	"This account was deleted. Contact support if that is wrong.":
		"該帳戶已刪除。若有誤，請聯繫客服。",
	"This address uses http://, so your sign-in token travels unencrypted. Only use it on a network you trust, or switch to https://.":
		"此位址使用 http://，您的登入憑證將以未加密的方式傳輸。僅在您信任的網路中使用，或切換至 https://。",
	"This cannot be undone.": "此動作無法撤銷。",
	"This code expired before the link finished. Generate a new code to try again.":
		"此驗證碼已過期。請重新生成驗證碼後再試。",
	"This device blocks the storage Engram needs to sync. On iPhone and iPad, Lockdown Mode does this: turn it off for Obsidian, then restart Obsidian.":
		"此設備阻止了 Engram 同步所需的儲存空間。在 iPhone 和 iPad 上，安全鎖定模式會執行此操作：關閉安全鎖定模式，然後重新啟動 Obsidian。",
	"This device's vault is empty. Download {what} from the server?":
		"此裝置的儲存庫是空的。要從伺服器下載 {what} 嗎？",
	"This file is outside your vault, so Engram did not rename it. Rename it to {path} yourself and it will sync again.":
		"此檔案不在您的儲存庫內，因此 Engram 未重新命名它。請自行將其重新命名為 {path}，它將再次同步。",
	"This file type isn't accepted by this server.": "此檔案類型本伺服器不支援。",
	"This note could not be processed and was skipped.": "該筆記無法處理，已跳過。",
	"This note differs from the one on the server, and saving a copy of your version failed. Nothing was overwritten. Free up some space or shorten the note's name, then sync again.":
		"該筆記與伺服器上的版本不同，儲存您的版本時發生錯誤。沒有任何內容被覆蓋。請釋放一些空間或縮短筆記的名稱，然後再次同步。",
	"This server is self-hosted, so feedback is not collected here. ":
		"此伺服器為自行託管，因此不在此處收集回饋。",
	"This server isn't accepting this attachment for your account.":
		"此伺服器不接受您帳戶的此附件。",
	"This vault": "此儲存庫",
	"This vault is empty on the server. Upload your {what}?":
		"此儲存庫在伺服器上是空的。要上傳 {what} 嗎？",
	"Too large for the server": "檔案過大",
	"Too many connected Obsidian vaults. Disconnect one or upgrade.":
		"已連接過多個 Obsidian 知識庫。請斷開一個或升級。",
	"Too many requests. Wait a moment and try again.": "請求次數過多。請稍後再試。",
	"Type {keyword} to confirm:": "輸入 {keyword} 以確認：",
	"Unknown error": "發生未知錯誤",
	"Unlimited AI searches": "無限制的 AI 搜尋",
	"Unlimited vaults": "無限制的知識庫",
	"Unresolved conflict": "衝突未解決",
	Untitled: "尚未命名",
	Update: "更新",
	"Update in settings": "在設定中更新",
	"Update required, not syncing": "需要更新，尚未同步",
	"Update required: Engram is not syncing": "需要更新：Engram 尚未同步",
	Upgrade: "升級",
	"Upload everything": "上傳全部",
	"Upload local files without downloading the remote": "上傳本地檔案，不下載遠端檔案",
	"Upload {count} files from this vault": "從此儲存庫上傳 {count} 個檔案",
	Uploading: "上傳中",
	"Uploading {count}.": "正在上傳 {count}。",
	"Uploads {up}, downloads {down}.": "上傳 {up}，下載 {down}。",
	"Use https:// for this server. Plain http:// would send your sign-in token unencrypted over the internet, so it is only allowed for localhost and private network addresses.":
		"請使用 https:// 進行此伺服器的連線。使用 http:// 將會以未加密的方式在網路上傳輸您的登入憑證，因此僅允許用於 localhost 和私有網路位址。",
	"Using API key": "使用 API 金鑰",
	Vault: "儲存庫",
	"Vault ID: {id}": "儲存庫 ID：{id}",
	"Vault limit reached. Upgrade for more vaults.": "儲存庫數量已達上限。升級以獲得更多儲存庫。",
	"Vault name": "儲存庫名稱",
	"Vault selection": "儲存庫選擇",
	"Vendored dependencies": "內嵌依賴",
	"Version: {version}": "版本：{version}",
	"Waiting for authorization — connected, this will complete instantly.":
		"等待授權 — 已連線，將立即完成。",
	"Waiting for authorization — no live connection, checking every 30s.":
		"等待授權 — 未建立連線，每 30 秒檢查一次。",
	"Warnings and errors (default)": "警告和錯誤 (預設)",
	"WebSocket connected — live sync active": "WebSocket 連線成功 — 啟用即時同步",
	"What Engram does, and how to connect your vault, start to finish.":
		"Engram 的功能，以及如何連接您的儲存庫，從頭到尾的說明。",
	"What kind of feedback?": "哪種類型的回饋？",
	"What's working, what's frustrating, what do you wish Engram did?":
		"哪些功能正常，哪些令人沮喪，您希望 Engram 具備哪些功能？",
	'When a sync replaces a note with a different version from the server, your version is saved in the folder "{folder}" at the top of your vault. Engram never syncs that folder, and you can delete it when you no longer need it. Move a file out of it to sync it as a new note.':
		'當同步將筆記替換為來自伺服器的不同版本時，您的版本會儲存在您的儲存庫頂層的資料夾 "{folder}" 中。Engram 永遠不會同步該資料夾，您可以在不再需要時刪除它。將檔案移出該資料夾以將其作為新的筆記同步。',
	"Where this vault syncs to. Each backend keeps its own sign-in.":
		"此儲存庫同步至此位置。每個後端有自己的登入方式。",
	"Will download {count} files.": "將下載 {count} 個檔案。",
	"Will upload {count} files.": "將上傳 {count} 個檔案。",
	"You are about to:": "您即將：",
	"You are now pointing at a different cloud vault": "您目前指向的是另一個雲端儲存庫",
	"You can close this and the sync keeps running in the background.":
		"您可以關閉此視窗，同步會在背景持續進行。",
	"You have {current}. Update to {target} or newer to keep syncing.":
		"您有 {current} 版本。更新至 {target} 或更新版本以繼續同步。",
	"You've used all the attachment storage on your plan. Upgrade for more.":
		"您已用完方案中的所有附件儲存空間。升級以獲得更多空間。",
	"Your code:": "您的驗證碼：",
	"Your feedback": "您的回饋",
	"Your files were uploaded, but nothing was deleted on the server because its full list could not be read. Run it again.":
		"您的檔案已上傳，但伺服器上沒有刪除任何內容，因為無法讀取完整列表。請再次執行。",
	"Your login expired. Sign in again in Engram settings to continue.":
		"您的登入已過期。請在 Engram 設定中重新登入以繼續。",
	"Your plan's file limit is {limit}. Compress or split the file, then it will sync.":
		"您的方案檔案大小限制為 {limit}。壓縮或分割檔案後，即可同步。",
	"Your vault shares {percent} of its data with Engram":
		"您的儲存庫已將 {percent} 的資料同步到 Engram",
	attachments: "附件",
	exact: "精確",
	files: "檔案",
	folders: "資料夾",
	"match strength: {pct}%": "匹配強度：{pct}%",
	"matches meaning. Finds notes that never use the words you typed.":
		"匹配語意。找到從未使用您輸入的單字的筆記。",
	"matches words and meaning together, plus this device. Widest results.":
		"匹配單字和語意，以及此設備。範圍最廣的結果。",
	"matches your words and their other forms — 'run' finds 'running' — plus this device.":
		"匹配您的文字及其其他形式 — 'run' 也能找到 'running' — 以及此設備。",
	meaning: "意義",
	"meaning + exact": "意義 + 精確",
	"not linked": "未連結",
	notes: "筆記",
	"setup guide": "2. 將您的知識庫連接到 Engram",
	"sync is paused": "同步已暫停",
	"syncing now": "正在同步",
	unknown: "未知",
	"waiting for a connection": "正在等待連接",
	"waiting for a plugin update": "等待插件更新",
	"waiting to retry": "正在等待重試",
	"{count} attachments": "{count} 個附件",
	"{count} attachments skipped. See Sync Center.": "{count} 個 附件 已跳過。請查看 同步中心。",
	"{count} attachments will be skipped: this server only accepts text files.":
		"{count} 個附件將被跳過：此伺服器僅接受文字檔案。",
	"{count} attempts": "{count} 次嘗試",
	"{count} conflicts need resolution": "{count} 個衝突需要解決",
	"{count} conflicts to resolve.": "有 {count} 個衝突需要解決。",
	"{count} diverged": "{count} 發生分歧",
	'{count} failed. Run "{command}" for details.': '{count} 次失敗。詳情請查看 "{command}"。',
	"{count} files": "{count} 個檔案",
	"{count} files already up to date": "{count} 檔案已是最新的",
	"{count} files are outside your vault, so Engram did not rename them. See the Sync Center.":
		"{count} 個檔案不在您的儲存庫內，因此 Engram 未重新命名它們。請查看同步中心。",
	"{count} files are outside your vault, so they stay on this device and no longer sync. You can restore them in the Sync Center.":
		"{count} 個檔案不在您的儲存庫內，因此它們會保留在本機，不再同步。您可以在同步中心恢復它們。",
	"{count} files could not be placed here: this device already has files with the same names, apart from upper and lower case letters. See the Sync Center.":
		"{count} 個檔案無法放置在此處：此裝置已存在相同名稱的檔案（僅大小寫不同）。請參閱同步中心。",
	"{count} files not included in your plan": "{count} 個檔案未包含在您的方案中",
	"{count} files queued": "{count} 個檔案排隊中",
	"{count} ignored": "已忽略 {count} 個",
	"{count} missing on server": "伺服器上缺少 {count}",
	"{count} need attention": "{count} 需注意",
	"{count} notes": "{count} 筆記",
	"{count} only on server": "{count} 僅存在於伺服器上",
	"{count} queued — {reason}": "{count} 正在排隊 — {reason}",
	"{count} retrying": "{count} 重新嘗試",
	"{desc} — should not be synced": "{desc} — 不應同步",
	"{first} and {second}": "{first} 和 {second}",
	"{formatted} per day": "{formatted} 每天",
	"{label} ({count} queued)": "{label} (已排隊 {count} 項)",
	"{n} of 5": "{n} / 5",
	"{path} is outside your vault, so it stays on this device and no longer syncs. You can restore it in the Sync Center.":
		"{path} 不在您的儲存庫內，因此它會保留在本裝置上，不再同步。您可以在同步中心恢復它。",
	"▶ Watch on YouTube": "▶ 在 YouTube 觀看",
	"⚙️ Advanced": "⚙️ 進階設定",
	"⚠ Detected: {label}/ ({formatted} files)": "⚠ 偵測到：{label} / ({formatted} 檔案)",
	"✓ Engram server reachable (v{version})": "✓ Engram 伺服器可連線 (v{version})",
	"✓ {count} synced": "✓ 已同步 {count} 個",
	"✕ {count} failed": "✕ {count} 失敗",
	"✗ couldn't reach a server at this URL": "✗ 無法連線到此位址的伺服器",
	"✗ server responded but isn't an Engram server": "✗ 伺服器已回應，但不是 Engram 伺服器",
	"⤳ {count} skipped": "⤳ {count} 已跳過",
	"👋 Welcome": "👋 歡迎",
	"💬 Feedback": "💬 回饋",
	"🔄 Sync Center": "🔄 同步中心",
	"🔌 Connection": "🔌 連線",
};

export default zhTW;
