import type { Dict } from "..";

// 简体中文
const zh: Dict = {
	" (default)": "(默认)",
	"({count} errors)": "({count}个错误)",
	"...": "...",
	'... "{name}" ...': '... "{name}" ...',
	"1 vault, 2 devices": "1 个仓库，2 个设备",
	"1. Make an account": "1. 创建账号",
	"10 GB attachments": "10 GB 附件",
	"10 vaults, unlimited devices": "10 个知识库，无限设备",
	"2. Connect your vault to Engram": "2. 将您的仓库连接到 Engram",
	"3. Connect your AI": "3. 连接您的 AI",
	"50 GB attachments": "50 GB 附件",
	"A browser window has opened. Sign in and enter this code to link your vault.":
		"已打开浏览器窗口。登录并输入此代码以链接您的仓库。",
	"A folder named {path} already exists on the server, so this folder's notes were moved into it":
		"服务器上已存在名为 {path} 的文件夹，因此该文件夹中的笔记已移动到其中",
	"A frontmatter key could not be parsed as YAML.": "无法将 YAML 格式解析为键值对。",
	"A note with that name already exists: {path}": "已存在同名笔记：{path}",
	"A temporary server problem — retrying automatically.": "临时服务器问题，正在自动重试。",
	"A tool made this folder. It syncs because you chose to sync it.":
		"该文件夹是由工具创建的。它同步是因为您选择了同步它。",
	"AI / MCP setup guide": "AI / MCP 设置指南",
	"AI searches": "AI 搜索",
	"API key": "API 密钥",
	"API key access is turned off for this account. Sign in with your Engram account instead.":
		"此账号的API密钥访问已关闭。请使用您的Engram账号登录。",
	About: "关于",
	"Accept it to keep syncing.": "同意以继续同步。",
	"Access token": "访问令牌",
	"Account paused: Engram is not syncing": "账户已暂停：Engram 正在暂停同步",
	"Account setup incomplete.": "账号设置未完成。",
	"Account suspended. Contact support.": "账号已暂停。请联系客服。",
	"Activity ({count})": "活动 ({count})",
	"Add to ignores": "添加到忽略列表",
	"Added {pattern} to ignore patterns": "已将 {pattern} 添加到忽略规则",
	"Advanced sync options": "高级同步选项",
	"All synced. Your vault and the cloud now match.": "已全部同步。您的仓库和云端现在已同步。",
	"Already in sync. Nothing is deleted.": "已同步。不会删除任何内容。",
	"Already up to date. Nothing needed syncing.": "已是最新的。无需同步任何内容。",
	"An unexpected error — retrying automatically.": "出现意外错误，正在自动重试。",
	"Another note on the server already has this name. Rename this note and it will sync.":
		"服务器上已有同名笔记。重命名此笔记即可同步。",
	"Attachment not accepted": "附件未被接受",
	"Attachment storage full": "附件存储已满",
	"Attachment storage is full — upgrade for more.": "存储空间已满，升级以获得更多空间。",
	"Attachment sync is disabled for this account.": "此账号已禁用附件同步。",
	Attachments: "附件",
	"Attachments on this device": "本设备上的附件",
	"Authenticated via Engram account (OAuth).": "通过 Engram 账号 (OAuth) 验证。",
	"Authenticated via manual API key.": "通过手动 API 密钥验证。",
	Authentication: "身份验证",
	Back: "返回",
	"Bearer token from your Engram account.": "来自您 Engram 账号的 Bearer 令牌。",
	Both: "均可",
	Bug: "Bug",
	"Build output": "构建输出",
	"Can't reach the server — retrying automatically.": "无法连接服务器，正在自动重试。",
	Cancel: "取消",
	Change: "更改",
	"Change vault": "更改仓库",
	"Check again": "重新检查",
	"Check sync status": "检查同步状态",
	"Checking for changes.": "正在检查更改。",
	"Checking server…": "正在检查服务器…",
	"Checking...": "正在检查...",
	"Choose sync direction": "选择同步方向",
	Clear: "清除",
	"Clear all": "清空所有",
	"Clear key": "清除密钥",
	"Clear search": "清除搜索",
	"Click to copy": "点击复制",
	"Click to sync": "点击同步",
	Close: "关闭",
	"Cloud server": "云服务器",
	"Code copied!": "代码已复制！",
	"Comparing your vault with the cloud…": "正在比较您的仓库和云端…",
	Complete: "完成",
	Confirm: "确认",
	"Confirm destructive sync": "确认危险同步",
	Conflict: "冲突",
	Confusing: "困惑",
	"Connect any AI (MCP)": "连接任何 AI (MCP)",
	"Connect to Engram first to send feedback.": "想要发送反馈，请先连接到 Engram。",
	"Connected — live sync active": "已连接 — 实时同步中",
	"Connected — polling": "已连接 — 正在轮询",
	"Connected — waiting for first sync decision": "已连接 — 正在等待首次同步决策",
	"Connection failed": "连接失败",
	"Could not compare with the cloud. Check your connection.": "无法与云端比较。检查您的连接。",
	"Could not create the vault — check your connection and try again.":
		"无法创建仓库 — 请检查您的连接并重试。",
	"Could not load vaults: {error}": "无法加载知识库: {error}",
	"Could not reach Engram — check connection": "无法连接到 Engram，请检查连接",
	"Could not reach Engram. Check your connection, then check again.":
		"无法连接到 Engram。请检查您的连接，然后再次检查。",
	"Couldn't create vault — the name may be invalid or already in use.":
		"无法创建仓库 — 可能是名称无效或已被使用。",
	"Couldn't save a second copy": "无法保存第二个副本",
	"Couldn't send your feedback, please try again.": "无法发送您的反馈，请重试。",
	Create: "创建",
	"Create a hosted account at {signup}, or self-host the server ({guide}).":
		"在 {signup} 创建托管账号，或自行搭建服务器 ({guide})。",
	"Create a new empty vault on the server, then sync this Obsidian vault into it.":
		"在服务器上创建一个新的空仓库，然后将此 Obsidian 仓库同步到其中。",
	"Custom patterns": "自定义规则",
	"Daily AI search limit reached. Free searches are shared across Obsidian, the web app and MCP. Upgrade for unlimited.":
		"每日AI搜索次数已达上限。免费搜索次数在Obsidian、网页应用和MCP中共享。升级以获得无限次数。",
	"Debug (verbose)": "调试 (详细)",
	"Delete all local files, then download from remote": "删除所有本地文件，然后从远程下载",
	"Delete all on remote, then upload local files": "删除远程所有文件，然后上传本地文件",
	"Delete all {count} files currently on the server": "删除服务器上所有{count}个文件",
	"Delete all {count} files in this vault": "删除此仓库中的所有 {count} 文件",
	Deleted: "已删除",
	Deleting: "删除中",
	"Deleting {count} local files.": "删除 {count} 个本地文件。",
	"Deleting {count} on the cloud.": "正在删除{count}个云端文件。",
	"Deletion not delivered yet, retrying": "删除未完成，正在重试",
	"Device limit reached. Disconnect a device or upgrade.":
		"设备数量已达上限。断开一个设备或升级。",
	"Device swap cooldown active. Wait or upgrade.": "设备切换冷却中。请等待或升级。",
	Diagnostics: "诊断",
	"Diagnostics detail": "诊断详情",
	"Disconnect (clear login)": "断开连接 (清除登录)",
	Disconnected: "已断开",
	Dismiss: "关闭",
	Documentation: "文档",
	Done: "完成",
	"Download everything": "下载全部",
	"Download remote files without uploading the local": "下载远程文件，不上传本地文件",
	"Download {count} files from the server": "从服务器下载{count}个文件",
	Downloading: "下载中",
	"Downloading {count}.": "正在下载 {count}.",
	"Engram Cloud": "Engram 云",
	"Engram Sync: new notes in {folder} are not uploaded, because {file} shows that a tool made this folder. To sync them, choose Sync anyway in the Advanced settings.":
		"Engram 同步：{folder} 中的新笔记未上传，因为 {file} 显示某个工具创建了此文件夹。要同步它们，请在高级设置中选择“强制同步”。",
	"Engram Sync: pulled {count} changes": "Engram 同步：已同步 {count} 个更改",
	"Engram Sync: pulled {count} files from server": "Engram 同步：已从服务器拉取 {count} 个文件",
	"Engram Sync: pulled {pulled}": "Engram 同步：已下载 {pulled}",
	"Engram Sync: pulled {pulled} (local extras deleted)":
		"Engram 同步：已下载 {pulled} (已删除本地额外文件)",
	"Engram Sync: pulled {pulled}, but {count} files could not be pulled. Open the sync log for details.":
		"Engram 同步：已同步 {pulled} 个文件，但 {count} 个文件同步失败。查看同步日志获取详情。",
	"Engram Sync: pulled {pulled}, but {count} local extras could not be deleted. Open the sync log for details.":
		"Engram 同步：已同步 {pulled}，但 {count} 本地文件删除失败。查看同步日志获取详情。",
	"Engram Sync: pulled {pulled}, pushed {pushed}":
		"Engram 同步：已下载 {pulled}，已上传 {pushed}",
	"Engram Sync: pushed {count} files": "Engram 同步：已推送 {count} 个文件",
	"Engram Sync: pushed {pushed}": "Engram 同步：已推送 {pushed}",
	'Engram Sync: renamed "{name}" (unsupported characters)':
		'Engram 同步：重命名为 "{name}"（不支持的字符）',
	"Engram Sync: replaced remote with local ({pushed} uploaded)":
		"Engram 同步：已用本地文件替换远程文件 ({pushed} 已上传)",
	'Engram Sync: sync state for "{name}" was unreadable — using the on-disk copy.':
		'Engram 同步：无法读取 "{name}" 的同步状态，正在使用本地副本。',
	"Engram Sync: {count} items on the server were kept because they may have changed on this device during the sync. Delete the ones you do not want.":
		"Engram 同步：服务器上保留了 {count} 个项目，因为它们可能在此设备上同步期间发生了更改。删除您不需要的项目。",
	"Engram Sync: {count} notes on the server could not be deleted. Run it again.":
		"Engram 同步：服务器上 {count} 笔记删除失败。请重试。",
	"Engram Sync: {details}": "Engram 同步：{details}",
	"Engram URL": "Engram 地址",
	"Engram Vault Sync {version} is available. {link}.":
		"Engram Vault Sync {version} 可用。{link}。",
	"Engram could not check where this file is on your disk, so it did not move or delete it.":
		"Engram 无法检查该文件在您磁盘上的位置，因此未移动或删除它。",
	"Engram found {count} files that were imported from outside your vault into the {folders} folder by a sync bug, now fixed.":
		"Engram 发现 {count} 个文件，这些文件由于同步错误被导入到 {folders} 文件夹，现在已修复。",
	"Engram is the backend that powers sync and semantic search.":
		"Engram 是提供同步和语义搜索的后端。",
	"Engram search": "Engram 搜索",
	"Engram server changed — sign in again to continue.": "Engram 服务器已更改，请重新登录以继续。",
	"Engram sync: checking...": "Engram 同步：正在检查...",
	"Engram sync: everything in sync": "Engram 同步：已全部同步",
	"Engram sync: live sync requires a plugin update — please update the Engram vault sync plugin.":
		"Engram 同步：实时同步需要插件更新 — 请更新 Engram 仓库同步插件。",
	"Engram sync: pulling all from server...": "Engram 同步：正在从服务器拉取所有内容...",
	"Engram sync: server does not support reconciliation (update backend)":
		"Engram 同步：服务器不支持同步",
	"Engram sync: sync failed": "Engram 同步：同步失败",
	"Engram sync: syncing...": "Engram 同步：同步中...",
	"Engram unreachable. Showing matches from this device only.":
		"Engram 无法访问。仅显示此设备上的匹配结果。",
	"Engram's {document} update, effective {date}.":
		"Engram 的 {document} 更新，自 {date} 起生效。",
	"Engram: account paused": "Engram: 账户已暂停",
	"Engram: checked a moment ago. Try again in a few seconds.":
		"Engram: 刚刚检查过。请在几秒钟后重试。",
	"Engram: could not reach the server. We will keep checking automatically.":
		"Engram: 无法连接到服务器。我们将自动持续检查。",
	"Engram: disconnected. Open Engram settings to reconnect.":
		"Engram：已断开连接。在 Engram 设置中重新连接。",
	"Engram: error": "Engram：错误",
	"Engram: finish setup": "Engram：完成设置",
	'Engram: frontmatter problem in "{name}"': 'Engram："{name}" 存在前置数据问题',
	"Engram: live": "Engram：在线",
	"Engram: not connected": "Engram：未连接",
	"Engram: offline": "Engram：离线",
	"Engram: offline ({count} queued)": "Engram: 离线 ({count}个待处理)",
	"Engram: pending ({count})": "Engram：待处理 ({count})",
	"Engram: plan upgraded — syncing {count} attachments…":
		"Engram: 计划升级中 — 同步 {count} 个附件…",
	"Engram: plugin settings file was corrupted and could not be recovered. You may need to reconnect in settings.":
		"Engram：插件设置文件已损坏，无法恢复。您可能需要在设置中重新连接。",
	"Engram: ready": "Engram：已就绪",
	"Engram: recovered plugin settings from a backup after a corrupted save.":
		"Engram: 从备份恢复了插件设置，因为保存时出现错误。",
	"Engram: settings tab failed to render ({error})": "Engram：设置选项卡加载失败 ({error})",
	"Engram: sign in again on this device. Engram now keeps your login in this device's secure storage instead of the synced plugin settings.":
		"Engram: 请在此设备上重新登录。Engram 现在将您的登录信息保存在此设备的安全存储中，而不是同步的插件设置。",
	"Engram: sign-in failed ({error})": "Engram: 登录失败 ({error})",
	"Engram: signed out": "Engram：已注销",
	"Engram: still checking your last sign-in. Try again in a few seconds.":
		"Engram: 正在检查您上次的登录状态。请稍后重试。",
	"Engram: still refused by the server. We will keep checking automatically.":
		"Engram: 仍然被服务器拒绝。我们将自动持续检查。",
	"Engram: sync conflict on {path} — your local edit was saved as {copy}":
		"Engram：{path}同步冲突，您的本地修改已保存为{copy}",
	"Engram: sync failed. Open the sync log for details.":
		"Engram：同步失败。查看同步日志以获取详细信息。",
	"Engram: sync is not set up yet, so nothing in this vault will sync.":
		"Engram: 尚未设置同步，因此此仓库中的内容将不会同步。",
	"Engram: sync is paused. This edit was not synced. Choose a sync direction to resume.":
		"Engram：同步已暂停。此编辑未同步。选择同步方向以继续。",
	"Engram: sync paused": "Engram：同步已暂停",
	"Engram: syncing": "Engram：同步中",
	"Engram: syncing ({count})": "Engram：同步中 ({count})",
	"Engram: the server accepts this device again. Sync is resuming.":
		"Engram: 服务器已重新接受此设备。同步正在恢复。",
	"Engram: the server answered for a different account, so sync is paused. Your sign-in was kept. To fix this, sign out and sign in again in Engram settings.":
		"Engram：服务器返回了另一个账户的响应，因此同步已暂停。您的登录信息已保留。要解决此问题，请在 Engram 设置中退出并重新登录。",
	'Engram: the server had a different version of {count} files. Your versions are in "{folder}".':
		'Engram: 服务器有不同版本的 {count} 文件。您的版本在 "{folder}"。',
	'Engram: the server had a different version of {count} notes. Your versions are in "{folder}".':
		'Engram: 服务器上的 {count} 笔记版本不同。您的版本在 "{folder}"。',
	"Engram: the server sent a sign-in link that is not https, so it was not opened.":
		"Engram: 服务器发送的登录链接不是 https，因此未打开。",
	"Engram: this account is paused, so syncing is off. Your changes stay on this device. Contact {email} to get it restored.":
		"Engram: 此账户已暂停，因此同步已关闭。您的更改将保留在此设备上。联系 {email} 以恢复。",
	"Engram: this plugin is too old to sync (needs {version} or newer). Update it to continue.":
		"Engram：此插件版本过旧，无法同步（需要 {version} 或更高版本）。更新后继续。",
	"Engram: this plugin is too old to sync. Update it to continue.":
		"Engram：此插件版本过旧，无法同步。更新后继续。",
	"Engram: this plugin is too old to sync. {versions}":
		"Engram: 此插件版本过旧，无法同步。{versions}",
	"Engram: this vault no longer exists on the server. Pick or create a vault to continue.":
		"Engram: 此仓库不再存在于服务器上。选择或创建仓库以继续。",
	"Engram: this version of Obsidian cannot store your sign-in securely, so it is saved in the vault's plugin settings. Update Obsidian to keep it out of the vault folder.":
		"Engram: 此版本的 Obsidian 无法安全存储您的登录信息，因此保存在仓库的插件设置中。更新 Obsidian 以将其移出仓库文件夹。",
	"Engram: update required": "Engram: 需要更新",
	"Engram: your login expired — open Engram settings to reconnect.":
		"Engram：您的登录已过期，请在 Engram 设置中重新连接。",
	"Engram: your server address uses http://, so your sign-in token travels unencrypted over the internet. Change it to https:// in Engram settings.":
		"Engram: 您的服务器地址使用 http://，您的登录令牌在互联网上传输时未加密。请在 Engram 的设置中将其更改为 https://。",
	"Engram: your server or login changed, so the last sign-in was not used. Sign in again if you still need it.":
		"Engram: 服务器或登录信息已更改，上次登录信息已失效。如果需要，请重新登录。",
	"Engram: your server runs version {version}, which is too old for this plugin, so sync cannot connect. Update the server to {min} or newer.":
		"Engram: 您的服务器运行版本 {version}，该版本过旧，此插件无法连接。请将服务器更新到 {min} 或更高版本。",
	"Engram: {count} attachments skipped. See Sync Center for why.":
		"Engram: 跳过 {count} 个 {count}。原因请查看同步中心。",
	"Engram: {count} files failed to sync{detail} — open Sync Center":
		"Engram：{count}个文件同步失败{detail} — 打开同步中心",
	"Engram: {count} notes have frontmatter problems. Open Sync Center to fix.":
		"Engram: {count}个笔记存在前置元数据问题。打开同步中心修复。",
	"Engram: ⚠ {count} sync errors": "Engram: ⚠ {count}个同步错误",
	"Enter a name for the new vault": "为新的仓库输入名称",
	"Enter an API key first": "请先输入 API 密钥",
	Error: "错误",
	"Error: {error}": "错误：{error}",
	"Errors only": "仅错误",
	"Everything is in sync": "已全部同步",
	"Failed to start device flow. Check your Engram URL and try again.":
		"启动设备流程失败。检查您的Engram网址并重试。",
	"Failed to switch vault: {error}": "切换仓库失败：{error}",
	"File exceeds the {limit} limit": "文件超过 {limit} 限制",
	"File not found locally: {path}": "找不到本地文件: {path}",
	"File too large for your plan.": "文件过大，超出您的套餐限制。",
	"File type not accepted": "文件类型不受支持",
	"Files that will be deleted:": "将删除的文件：",
	"Filter by folder…": "按文件夹过滤…",
	"Filter by tags…": "按标签过滤…",
	"Finish setting up your account at app.engram.page to start syncing.":
		"前往 app.engram.page 完成账号设置，开始同步。",
	"Finish sync setup": "完成同步设置",
	"Finished with some errors. Open the sync log to see what failed.":
		"完成，但有错误。打开同步日志查看失败原因。",
	"First sync, this may take a moment.": "首次同步，可能需要一些时间。",
	"Folder limit reached": "文件夹数量已达上限",
	"Folder limit reached. New empty folders stay on this device. Delete folders or upgrade.":
		"文件夹数量已达上限。新的空文件夹保留在本地。删除文件夹或升级。",
	"Folder limit reached. Notes and files in new folders stay on this device. Delete folders or upgrade.":
		"文件夹数量已达上限。新文件夹中的笔记和文件保留在本地。删除文件夹或升级。",
	Free: "免费",
	"From {path}": "来自 {path}",
	"Frontmatter could not be parsed": "无法解析前置信息",
	"Frontmatter isn't valid YAML.": "YAML 格式错误。",
	'Frontmatter key "{key}" could not be parsed as YAML.': '无法将 YAML 格式解析为键 "{key}"。',
	"Frontmatter needs a fix": "需要修复前置信息",
	"Generate new code": "重新生成验证码",
	"Getting set up": "开始设置",
	"Getting started…": "正在开始…",
	"GitHub Sponsors": "GitHub 赞助",
	"How do you feel about Engram?": "您对 Engram 感觉如何？",
	Idea: "建议",
	"If this plugin saves you time, consider supporting development.":
		"如果此插件节省了您的时间，请考虑赞助开发。",
	Ignore: "忽略",
	"Ignore patterns": "忽略规则",
	"Ignored ({count})": "忽略 ({count})",
	"Ignored {path} — won't sync until restored from Sync Center.":
		"已忽略 {path} — 在同步中心恢复后才会同步。",
	"Imported from outside your vault": "从仓库外部导入",
	Info: "信息",
	"Invalid API key": "API密钥无效",
	"It's OK to email me about this": "您可以通过邮件与我联系",
	"Join our Discord": "加入我们的 Discord",
	Keyword: "关键词",
	"Last sync: {when}": "上次同步：{when}",
	"Learn more": "了解更多",
	"License: {name}": "许可证: {name}",
	"Limit reached. Upgrade to continue.": "已达到限制。升级以继续。",
	"Link Claude, Cursor, ChatGPT, or any MCP app so it can read and write your notes. ":
		"连接 Claude、Cursor、ChatGPT 或任何 MCP 应用，使其可以读取和写入您的笔记",
	"Link Obsidian to Engram": "将Obsidian链接到Engram",
	"Live sync did not connect in time. Try again in a moment.": "实时同步未及时连接。请稍后重试。",
	"Live sync was refused for this account, so the comparison can't run. Check your plan or update the plugin.":
		"此账号的实时同步被拒绝，因此无法进行比较。请检查您的套餐或更新插件。",
	"Loading vaults…": "正在加载知识库…",
	"Love it": "喜欢",
	"Make new vault": "创建新仓库",
	"Manage account": "管理账号",
	"Minimum severity that ships while diagnostics are on. Higher levels send fewer lines. Default: Warnings and errors.":
		"启用诊断时，默认的最低严重级别。更高的级别发送的行数更少。默认：警告和错误。",
	"Missing on the server": "服务器未找到",
	"Name already taken": "名称已存在",
	"Needs attention ({count})": "需要注意 ({count})",
	"Network unavailable": "网络不可用",
	"New files here are not uploaded: only tools use this folder name. Files already synced keep syncing.":
		"此处的新的文件不会上传：只有工具会使用此文件夹名称。已同步的文件将继续同步。",
	"New files here are not uploaded: {file} shows that a tool made this folder. Files already synced keep syncing.":
		"此处的新的文件不会上传：{file} 显示该文件夹是由工具创建的。已同步的文件将继续同步。",
	"New here? Watch the setup video": "首次使用？观看设置视频",
	"New vault": "新仓库",
	"No activity yet. Push or pull to see entries here.": "暂无记录。推送或拉取以查看内容。",
	"No files ignored. Use the ignore button on a failure row to stop syncing it.":
		"没有忽略的文件。点击失败行的“忽略”按钮停止同步。",
	"No other vaults available.": "没有其他可用的知识库。",
	"No results found": "未找到结果",
	"No source path for this result": "此结果没有源路径",
	"No sync activity this session.": "本次会话无同步活动。",
	"No vault is selected. Pick a vault in Engram settings.":
		"未选择任何仓库。在 Engram 设置中选择一个仓库。",
	"No vaults found — first sync will create one": "未找到知识库 — 首次同步会创建",
	"Not approved yet. Approve the link in your browser, then check again.":
		"尚未批准。请在浏览器中批准链接，然后再次检查。",
	"Not configured": "未配置",
	"Not connected yet. Click to open settings and link this vault.":
		"尚未连接。点击打开设置并链接此仓库。",
	"Not connected. Enter your Engram server URL below to start syncing.":
		"未连接。在下方输入您的 Engram 服务器地址以开始同步。",
	"Not now": "稍后",
	"Not signed in, or the session expired. Sign in again in Engram settings.":
		"未登录，或会话已过期。请在 Engram 设置中重新登录。",
	"Not signed in. Click to open settings and reconnect.": "尚未登录。点击打开设置并重新连接。",
	"Not synced on your plan ({count})": "您的计划不支持同步 ({count})",
	"Not syncing: this account is paused. Contact {email}.":
		"暂停同步：此账户已暂停。联系 {email}。",
	"Not syncing: this plugin version is too old (needs {version} or newer). Click to update.":
		"暂未同步：此插件版本过旧（需要 {version} 或更高版本）。点击更新。",
	"Not syncing: this plugin version is too old. Click to update.":
		"暂未同步：此插件版本过旧。点击更新。",
	"Note couldn't be processed": "笔记处理失败",
	"Note limit reached. Upgrade to keep adding notes.": "笔记数量已达上限。升级以继续添加笔记。",
	"Note not synced locally": "笔记未本地同步",
	"Notes on this device": "本设备上的笔记",
	"Notes stored": "笔记已存储",
	"Nothing in this vault syncs until you choose how to merge it with the server.":
		"在您选择如何与服务器合并之前，此仓库的内容不会同步。",
	"Nothing is deleted.": "不会删除任何内容。",
	"Nothing needs your attention. 🎉": "无需您关注。🎉",
	"Nothing to sync yet — this vault is empty on both sides. Start syncing and everything you write appears on your other devices.":
		"暂无内容可同步 — 此仓库在两端都为空。开始同步，您所写的内容将出现在您的其他设备上。",
	"Nothing to sync yet: every file here is on your ignore list. Start syncing and everything you write appears on your other devices.":
		"暂无内容同步：这里的文件都在忽略列表中。开始同步，您的所有笔记都将出现在其他设备上。",
	"Nothing was deleted: another sync is still running. Try again when it finishes.":
		"未删除任何内容：另一个同步正在进行中。完成后再试。",
	"Nothing was deleted: the full list of notes could not be read from the server. Try again.":
		"未删除任何内容：无法从服务器读取所有笔记的列表。请再次尝试。",
	"Nothing will be deleted.": "不会删除任何内容。",
	"Nothing will be removed from this device.": "此设备上的内容不会被删除。",
	"Only part of the vault was pulled: the full list could not be read from the server. Try again.":
		"仅同步了部分仓库：无法从服务器读取完整列表。请重试。",
	Open: "打开",
	"Open Connection": "打开连接",
	"Open Engram": "打开 Engram",
	"Open Engram settings": "打开 Engram 设置",
	"Open Engram to check your vault and confirm everything synced.":
		"打开 Engram 以检查您的仓库，并确认所有内容已同步。",
	"Open connection tab": "打开连接选项卡",
	"Open note": "打开笔记",
	"Open search sidebar": "打开搜索侧边栏",
	"Open sync center": "打开同步中心",
	"Open sync setup": "打开同步设置",
	"Open the file to resolve the conflict, then sync again.": "打开文件解决冲突，然后再次同步。",
	"Opens your browser to sign in, or create an account if you don't have one yet, then links this vault.":
		"打开您的浏览器进行登录，或创建账号（如果还没有），然后将此仓库链接到账号。",
	"Or authenticate with a token instead of signing in.": "或者使用令牌进行身份验证，而不是登录。",
	"Paths to skip (one per line). Folder patterns end with /. Built-in: {configDir}/, .trash/, .git/":
		"跳过路径（每行一条）。文件夹规则以/结尾。内置：{configDir}/, .trash/, .git/",
	"Pick a vault": "选择一个仓库",
	"Pick a vault (previous: '{name}' not found)": "选择一个仓库（之前：未找到 '{name}'）",
	"Pick a vault (previous: id {id} not found)": "选择一个仓库（之前：未找到 ID {id}）",
	"Pick a vault to sync with. We will recalculate the sync preview after you choose.":
		"选择一个要同步的仓库。您选择后，我们会重新计算同步预览。",
	"Plan usage": "使用计划",
	Plans: "计划",
	"Privacy Policy": "隐私政策",
	Pro: "Pro",
	"Pull all aborted: another sync is running. Try again when it finishes.":
		"拉取已中断：另一个同步正在进行中。完成后再试。",
	"Pull all failed: {error}": "导入所有失败：{error}",
	"Pull all from server (force overwrite)": "从服务器拉取所有内容（强制覆盖）",
	Pulled: "已拉取",
	"Push entire vault": "推送整个仓库",
	Pushed: "已推送",
	"Python virtual environment": "Python 虚拟环境",
	"Read it": "阅读它",
	"Real-time sync": "实时同步",
	"Reconnect your account to resume syncing.": "重新连接账号即可继续同步。",
	Refresh: "刷新",
	"Remote vault": "远程仓库",
	"Remove tag {tag}": "移除标签 {tag}",
	"Replacing the remote stopped early: the ignore list changed during sync. Some remote notes were not removed; run it again.":
		"远程同步中断：同步过程中，忽略列表已更改。部分远程笔记未删除，请重新运行。",
	"Report an issue": "报告问题",
	"Report an issue on GitHub": "在 GitHub 上报告问题",
	"Request failed ({status})": "请求失败 ({status})",
	Restore: "恢复",
	"Restored {path} — will sync on next push.": "恢复 {path} — 下次推送时同步。",
	"Retry all now": "立即重试所有",
	"Retrying automatically ({count})": "自动重试 ({count})",
	"Review and accept": "审查并同意",
	"Run in background": "后台运行",
	"Run your own Engram server": "运行您自己的 Engram 服务器",
	"Safe choice: combines both sides, nothing is deleted.": "安全选项：合并两边，不删除任何内容。",
	Save: "保存",
	"Search across all vaults at once": "一次搜索所有知识库",
	"Search all your notes": "搜索所有笔记",
	"Search failed — check connection": "搜索失败，请检查连接",
	"Search settings": "搜索设置",
	"Search your vault…": "搜索您的仓库…",
	"See full pricing": "查看完整定价",
	"See the AI setup guide": "查看 AI 设置指南",
	"Select which vault this plugin syncs with.": "选择此插件要同步的仓库。",
	"Self-hosted": "自托管",
	Semantic: "语义",
	"Semantic search": "语义搜索",
	Send: "发送",
	"Send debug logs. Note content stays private.": "发送调试日志。笔记内容保持私有。",
	"Send detailed sync, vault, and connection activity to the server for troubleshooting, with distributed tracing on requests. Metadata only, never note content. Turns itself off after 24 hours.":
		"将详细的同步、仓库和连接活动发送到服务器以进行故障排除，请求使用分布式跟踪。仅发送元数据，绝不发送笔记内容。24小时后自动关闭。",
	"Send feedback": "提交反馈",
	"Sending…": "发送中…",
	"Server error": "服务器错误",
	"Server error ({status}) — check Engram logs": "服务器错误 ({status}) — 请查看 Engram 日志",
	"Server unreachable — changes will sync when connected": "服务器无法访问 — 连接后将同步更改",
	"Set up sync for this vault": "配置此仓库的同步",
	"Setup is not finished — nothing will sync until you choose a sync direction. Click to finish.":
		"设置未完成，除非您选择同步方向，否则将不会同步任何内容。点击完成。",
	"Show files ({count}) ▾": "显示文件 ({count}) ▾",
	"Show sync log": "显示同步日志",
	"Showing {count} entries": "显示 {count} 个条目",
	"Sign in": "登录",
	"Sign in (or enter your server URL and key) on the connection tab, then run your first sync.":
		"在连接选项卡中登录（或输入服务器URL和密钥），然后运行首次同步。",
	"Sign in or create an account": "登录或创建账号",
	"Sign out": "退出",
	"Sign-in expired": "登录已过期",
	"Sign-in required to load vaults": "登录后才能加载知识库",
	"Signed in as {email}": "已登录：{email}",
	"Skip new files": "跳过新的文件",
	Skipped: "已跳过",
	"Some may be originals that were moved there. Open the folder to check them and move any back where they belong. Engram will not change them.":
		"某些文件可能原本就位于那里。打开该文件夹检查它们，并将任何文件移回其应在的位置。Engram 不会更改它们。",
	"Source: {link}": "来源: {link}",
	"Start syncing": "开始同步",
	Starter: "Starter",
	"Starting...": "正在启动...",
	Stats: "统计",
	"Support development": "赞助开发",
	"Switch to sign in": "切换到登录",
	"Switch vault": "切换仓库",
	"Switched to {mode}.": "已切换到 {mode}。",
	Sync: "同步",
	"Sync anyway": "强制同步",
	"Sync complete": "同步完成",
	"Sync failed": "同步失败",
	"Sync in progress...": "正在同步...",
	"Sync log": "同步日志",
	"Sync now": "立即同步",
	"Sync paused — click to choose a sync direction": "同步已暂停 — 点击选择同步方向",
	"Sync preview": "同步预览",
	"Sync server": "同步服务器",
	"Sync these now": "立即同步这些",
	"Sync...": "同步中...",
	"Synced. Some attachments were skipped (see below).": "已同步。部分附件已跳过（见下方）。",
	"Syncing attachments": "同步附件",
	"Syncing your vault": "正在同步您的仓库",
	"Syncing...": "同步中...",
	"Syncing…": "同步中…",
	"Tell us anything": "告诉我们任何事",
	"Temporary errors. These clear themselves once the server recovers.":
		"临时错误。服务器恢复后会自动消失。",
	"Terms of Service": "服务条款",
	"Thanks, we read every message.": "感谢，我们会阅读每条消息。",
	"That does not look like a complete server address. Include the scheme, for example http://127.0.0.1:4000":
		"这看起来不是完整的服务器地址。请包含协议，例如 http://127.0.0.1:4000",
	"That does not look like an Engram API key (expected {prefix}…).":
		"这看起来不像一个 Engram API 密钥（预期为 {prefix}…）。",
	"The Engram server no longer accepts this plugin version (it needs {version} or newer), so notes are not being sent or received. Changes made on this device stay here until you update.":
		"Engram 服务器不再接受此插件版本（需要 {version} 或更高版本），因此笔记无法发送或接收。在此设备上进行的更改将在此处保留，直到您更新。",
	"The Engram server no longer accepts this plugin version, so notes are not being sent or received. Changes made on this device stay here until you update.":
		"Engram 服务器不再接受此插件版本，因此笔记无法发送或接收。在此设备上进行的更改将在此处保留，直到您更新。",
	"The Engram server no longer accepts this plugin version. {versions} Changes made on this device stay here until you update.":
		"Engram 服务器不再接受此插件版本。{versions} 在此设备上进行的更改将在此处保留，直到您更新。",
	"The download failed. Edits to this file stay on this device until it works.":
		"下载失败。此文件的修改保存在本地，直到下载成功。",
	"The file is over the server's size limit. Compress or split it, then it will sync.":
		"文件超过服务器大小限制。压缩或拆分后，即可同步。",
	"The file is too large for the server.": "文件过大，服务器无法处理。",
	"The note synced, but its frontmatter could not be fully parsed. Open it to fix the highlighted line.":
		"笔记已同步，但其前置信息无法完全解析。打开它以修复高亮显示的行。",
	"The server couldn't process this note. Check its contents, then edit and save to try again.":
		"服务器无法处理此笔记。检查内容，编辑并保存后再次尝试。",
	"The server does not accept this type of file. It will retry if the file changes.":
		"服务器不支持此文件类型。文件更改时将重试。",
	"The server lost this file's stored content and will try to restore it. Nothing on this device was changed.":
		"服务器丢失了该文件的内容，正在尝试恢复。本设备未做任何更改。",
	"The server took too long to respond. Try again.": "服务器响应时间过长。请重试。",
	"The sync stopped because you switched to another vault. Run it again if you still want it.":
		"同步已停止，因为您切换了仓库。如果仍然需要，请再次运行。",
	"The vault changed while loading. Close this and try again.":
		"加载时仓库发生变化。请关闭并重试。",
	"These files are fine. Each card below says why they did not sync.":
		"这些文件没问题。下方卡片说明了未同步的原因。",
	"These files are in new folders. They stay on this device and sync once there is room. Delete folders or upgrade.":
		"这些文件在新的文件夹中。它们保留在本地，并在有空间时同步。删除文件夹或升级。",
	"They came from:": "它们来自：",
	"This account is paused, so notes are not being sent or received. Changes made on this device stay here. Contact {email} to get it restored. Syncing resumes by itself once it is.":
		"此账户已暂停，因此笔记不会发送或接收。在此设备上进行的更改将保留在此处。联系 {email} 以恢复。恢复后，同步会自动继续。",
	"This account was deleted. Contact support if that is wrong.":
		"账号已删除。如果错误，请联系支持。",
	"This address uses http://, so your sign-in token travels unencrypted. Only use it on a network you trust, or switch to https://.":
		"此地址使用 http://，您的登录令牌未加密传输。仅在您信任的网络中使用，或切换到 https://。",
	"This cannot be undone.": "此操作不可撤销。",
	"This code expired before the link finished. Generate a new code to try again.":
		"此验证码已过期。请重新生成验证码后重试。",
	"This device blocks the storage Engram needs to sync. On iPhone and iPad, Lockdown Mode does this: turn it off for Obsidian, then restart Obsidian.":
		"此设备阻止了 Engram 同步所需的存储空间。在 iPhone 和 iPad 上，安全模式会执行此操作：关闭安全模式，然后重启 Obsidian。",
	"This device's vault is empty. Download {what} from the server?":
		"此设备的仓库为空。从服务器下载 {what} 吗？",
	"This file is outside your vault, so Engram did not rename it. Rename it to {path} yourself and it will sync again.":
		"该文件不在您的仓库内，因此 Engram 未重命名它。请您自行将其重命名为 {path}，以便再次同步。",
	"This file type isn't accepted by this server.": "此文件类型不受服务器支持。",
	"This note could not be processed and was skipped.": "无法处理此笔记，已跳过。",
	"This note differs from the one on the server, and saving a copy of your version failed. Nothing was overwritten. Free up some space or shorten the note's name, then sync again.":
		"此笔记与服务器上的版本不同，保存您的版本失败。未覆盖任何内容。释放一些空间或缩短笔记的名称，然后再次同步。",
	"This server is self-hosted, so feedback is not collected here. ":
		"此服务器为自托管，因此不收集反馈。",
	"This server isn't accepting this attachment for your account.":
		"此服务器未为您的账号接受此附件。",
	"This vault": "此仓库",
	"This vault is empty on the server. Upload your {what}?":
		"此仓库在服务器上为空。上传 {what} 吗？",
	"Too large for the server": "文件过大",
	"Too many connected Obsidian vaults. Disconnect one or upgrade.":
		"已连接过多个 Obsidian 知识库。断开一个或升级。",
	"Too many requests. Wait a moment and try again.": "请求过多。请稍等片刻后重试。",
	"Type {keyword} to confirm:": "输入{keyword}以确认：",
	"Unknown error": "未知错误",
	"Unlimited AI searches": "无限制的 AI 搜索",
	"Unlimited vaults": "无限制的知识库",
	"Unresolved conflict": "冲突未解决",
	Untitled: "未命名",
	Update: "更新",
	"Update in settings": "在设置中更新",
	"Update required, not syncing": "需要更新，暂未同步",
	"Update required: Engram is not syncing": "需要更新：Engram 暂未同步",
	Upgrade: "升级",
	"Upload everything": "上传全部",
	"Upload local files without downloading the remote": "上传本地文件，不下载远程文件",
	"Upload {count} files from this vault": "上传此仓库的 {count} 个文件",
	Uploading: "上传中",
	"Uploading {count}.": "上传中 {count}.",
	"Uploads {up}, downloads {down}.": "上传 {up}，下载 {down}。",
	"Use https:// for this server. Plain http:// would send your sign-in token unencrypted over the internet, so it is only allowed for localhost and private network addresses.":
		"请使用 https:// 访问此服务器。使用 http:// 会以未加密的方式通过互联网传输您的登录令牌，因此仅允许用于本地地址和私有网络地址。",
	"Using API key": "使用 API 密钥",
	Vault: "仓库",
	"Vault ID: {id}": "仓库 ID: {id}",
	"Vault limit reached. Upgrade for more vaults.": "仓库数量已达上限。升级以获得更多仓库。",
	"Vault name": "仓库名称",
	"Vault selection": "仓库选择",
	"Vendored dependencies": "依赖库",
	"Version: {version}": "版本: {version}",
	"Waiting for authorization — connected, this will complete instantly.":
		"等待授权 — 已连接，将立即完成。",
	"Waiting for authorization — no live connection, checking every 30s.":
		"等待授权 — 未连接，每30秒检查一次。",
	"Warnings and errors (default)": "警告和错误（默认）",
	"WebSocket connected — live sync active": "WebSocket 已连接 — 实时同步已启用",
	"What Engram does, and how to connect your vault, start to finish.":
		"Engram 的功能以及如何连接您的仓库，从头到尾。",
	"What kind of feedback?": "哪种类型的反馈？",
	"What's working, what's frustrating, what do you wish Engram did?":
		"哪些功能好用，哪些令人沮丧，你希望 Engram 具备什么功能？",
	'When a sync replaces a note with a different version from the server, your version is saved in the folder "{folder}" at the top of your vault. Engram never syncs that folder, and you can delete it when you no longer need it. Move a file out of it to sync it as a new note.':
		'当同步将笔记替换为服务器上的不同版本时，您的版本将保存在仓库顶部的文件夹 "{folder}" 中。Engram 永远不会同步该文件夹，您可以根据需要删除它。将文件移出该文件夹以将其作为新笔记同步。',
	"Where this vault syncs to. Each backend keeps its own sign-in.":
		"此仓库同步到的位置。每个后端有独立的登录。",
	"Will download {count} files.": "将下载 {count} 个文件。",
	"Will upload {count} files.": "将上传 {count} 个文件。",
	"You are about to:": "您将要：",
	"You are now pointing at a different cloud vault": "您当前指向的是另一个云端仓库",
	"You can close this and the sync keeps running in the background.":
		"您可以关闭此窗口，同步将在后台继续。",
	"You have {current}. Update to {target} or newer to keep syncing.":
		"您有 {current}。更新到 {target} 或更高版本以继续同步。",
	"You've used all the attachment storage on your plan. Upgrade for more.":
		"您已用完计划中的所有附件存储空间。升级以获得更多空间。",
	"Your code:": "您的代码：",
	"Your feedback": "您的反馈",
	"Your files were uploaded, but nothing was deleted on the server because its full list could not be read. Run it again.":
		"您的文件已上传，但服务器未删除任何内容，因为无法读取所有笔记的列表。请再次运行。",
	"Your login expired. Sign in again in Engram settings to continue.":
		"您的登录已过期。请在 Engram 设置中重新登录以继续。",
	"Your plan's file limit is {limit}. Compress or split the file, then it will sync.":
		"您的套餐文件限制为 {limit}。压缩或拆分文件后，即可同步。",
	"Your vault shares {percent} of its data with Engram":
		"您的仓库已与 Engram 共享 {percent} 的数据",
	attachments: "附件",
	exact: "精确",
	files: "文件",
	folders: "文件夹",
	"match strength: {pct}%": "匹配强度：{pct}%",
	"matches meaning. Finds notes that never use the words you typed.":
		"匹配含义。查找从未使用您输入的词语的笔记。",
	"matches words and meaning together, plus this device. Widest results.":
		"同时匹配词语和含义，以及此设备。结果最广泛。",
	"matches your words and their other forms — 'run' finds 'running' — plus this device.":
		"匹配您的词语及其其他形式，例如“run”匹配“running”，以及此设备。",
	meaning: "含义",
	"meaning + exact": "含义 + 精确",
	"not linked": "未连接",
	notes: "笔记",
	"setup guide": "设置指南",
	"sync is paused": "同步已暂停",
	"syncing now": "正在同步",
	unknown: "未知",
	"waiting for a connection": "正在等待连接",
	"waiting for a plugin update": "等待插件更新",
	"waiting to retry": "正在等待重试",
	"{count} attachments": "{count} 个附件",
	"{count} attachments skipped. See Sync Center.": "跳过 {count} 个附件。详情请看同步中心。",
	"{count} attachments will be skipped: this server only accepts text files.":
		"{count} 附件将被跳过：此服务器仅接受文本文件。",
	"{count} attempts": "{count} 次尝试",
	"{count} conflicts need resolution": "{count}个冲突需要解决",
	"{count} conflicts to resolve.": "{count}个冲突需要解决。",
	"{count} diverged": "{count} 发生分歧",
	'{count} failed. Run "{command}" for details.': '{count}次失败。详情请查看 "{command}"。',
	"{count} files": "{count} 个文件",
	"{count} files already up to date": "{count} 文件已是最新的",
	"{count} files are outside your vault, so Engram did not rename them. See the Sync Center.":
		"{count}个文件不在您的仓库内，因此 Engram 未重命名它们。请查看同步中心。",
	"{count} files are outside your vault, so they stay on this device and no longer sync. You can restore them in the Sync Center.":
		"{count} 个文件不在您的仓库内，因此它们仅保存在此设备上，不再同步。您可以在同步中心恢复它们。",
	"{count} files could not be placed here: this device already has files with the same names, apart from upper and lower case letters. See the Sync Center.":
		"{count} 文件无法放置于此：此设备已存在同名文件（忽略大小写）。请查看同步中心。",
	"{count} files not included in your plan": "{count} 文件未包含在您的计划中",
	"{count} files queued": "{count}个文件排队中",
	"{count} ignored": "已忽略 {count} 个",
	"{count} missing on server": "{count} 未在服务器上",
	"{count} need attention": "{count} 待处理",
	"{count} notes": "{count} 笔记",
	"{count} only on server": "{count} 仅在服务器上",
	"{count} queued — {reason}": "{count} 个待处理 — {reason}",
	"{count} retrying": "{count} 正在重试",
	"{desc} — should not be synced": "{desc} — 不应同步",
	"{first} and {second}": "{first} 和 {second}",
	"{formatted} per day": "{formatted} 条/天",
	"{label} ({count} queued)": "{label} (队列中{count}个)",
	"{n} of 5": "5 中的 {n}",
	"{path} is outside your vault, so it stays on this device and no longer syncs. You can restore it in the Sync Center.":
		"{path} 不在您的仓库内，因此它会保留在当前设备上，不再同步。您可以在同步中心恢复它。",
	"▶ Watch on YouTube": "▶ 在YouTube观看",
	"⚙️ Advanced": "⚙️ 高级设置",
	"⚠ Detected: {label}/ ({formatted} files)": "⚠ 发现: {label}/({formatted} 文件)",
	"✓ Engram server reachable (v{version})": "✓ Engram 服务器可访问 (v{version})",
	"✓ {count} synced": "✓ 已同步 {count} 个",
	"✕ {count} failed": "✕ {count} 失败",
	"✗ couldn't reach a server at this URL": "✗ 无法访问该 URL 的服务器",
	"✗ server responded but isn't an Engram server": "✗ 服务器响应，但不是 Engram 服务器",
	"⤳ {count} skipped": "⤳ {count} 已跳过",
	"👋 Welcome": "👋 欢迎",
	"💬 Feedback": "💬 反馈",
	"🔄 Sync Center": "🔄 同步中心",
	"🔌 Connection": "🔌 连接",
};

export default zh;
