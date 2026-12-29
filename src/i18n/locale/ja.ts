import type { Dict } from "..";

// 日本語
const ja: Dict = {
	" (default)": "(デフォルト)",
	"({count} errors)": "({count}件のエラー)",
	"...": "...",
	'... "{name}" ...': '... "{name}" ...',
	"1 vault, 2 devices": "1つの保管庫、2つのデバイス",
	"1. Make an account": "1. アカウントを作成",
	"10 GB attachments": "10 GB 添付ファイル",
	"10 vaults, unlimited devices": "10個の保管庫、デバイス数無制限",
	"2. Connect your vault to Engram": "2. 保管庫をEngramに接続します",
	"3. Connect your AI": "3. AIとの接続",
	"50 GB attachments": "50 GB 添付ファイル",
	"A browser window has opened. Sign in and enter this code to link your vault.":
		"ブラウザウィンドウが開きました。サインインし、このコードを入力して保管庫を連携してください。",
	"A folder named {path} already exists on the server, so this folder's notes were moved into it":
		"サーバー上に{path}という名前のフォルダが既に存在するため、このフォルダ内のノートは、そのフォルダ内に移動されました",
	"A frontmatter key could not be parsed as YAML.":
		"YAML として解析できない Frontmatter キーがあります。",
	"A note with that name already exists: {path}": "同じ名前のノートが既に存在します: {path}",
	"A temporary server problem — retrying automatically.":
		"一時的なサーバーの問題です。自動的に再試行します。",
	"A tool made this folder. It syncs because you chose to sync it.":
		"ツールがこのフォルダを作成しました。選択したため、同期されます。",
	"AI / MCP setup guide": "AI / MCP 設定ガイド",
	"AI searches": "AI検索",
	"API key": "APIキー",
	"API key access is turned off for this account. Sign in with your Engram account instead.":
		"このアカウントのAPIキーの利用は停止されています。Engramアカウントでサインインしてください。",
	About: "概要",
	"Accept it to keep syncing.": "同期を続ける場合は、同意してください。",
	"Access token": "アクセストークン",
	"Account paused: Engram is not syncing": "アカウント一時停止: Engram は同期されていません",
	"Account setup incomplete.": "アカウントの設定が完了していません。",
	"Account suspended. Contact support.":
		"アカウントが停止されています。サポートにお問い合わせください。",
	"Activity ({count})": "アクティビティ ({count})",
	"Add to ignores": "除外リストに追加",
	"Added {pattern} to ignore patterns": "{pattern} を除外リストに追加しました",
	"Advanced sync options": "詳細な同期オプション",
	"All synced. Your vault and the cloud now match.":
		"すべて同期されました。保管庫とクラウドが一致しました。",
	"Already in sync. Nothing is deleted.": "すでに同期されています。何も削除しません。",
	"Already up to date. Nothing needed syncing.":
		"すでに最新の状態です。同期する必要はありません。",
	"An unexpected error — retrying automatically.":
		"予期しないエラーが発生しました。自動的に再試行します。",
	"Another note on the server already has this name. Rename this note and it will sync.":
		"サーバー上の別のノートに同じ名前が登録されています。ノートの名前を変更すると同期されます。",
	"Attachment not accepted": "添付ファイルは受け付けられません",
	"Attachment storage full": "添付ファイルの保存容量上限",
	"Attachment storage is full — upgrade for more.":
		"添付ファイルの保存容量がいっぱいです。より多くの容量のためにアップグレードしてください。",
	"Attachment sync is disabled for this account.":
		"このアカウントでは添付ファイルの同期が無効になっています。",
	Attachments: "添付ファイル",
	"Attachments on this device": "このデバイス上の添付ファイル",
	"Authenticated via Engram account (OAuth).": "Engramアカウント（OAuth）で認証済み",
	"Authenticated via manual API key.": "手動で入力したAPIキーで認証済み",
	Authentication: "認証",
	Back: "戻る",
	"Bearer token from your Engram account.": "Engramアカウントのベアラートークン。",
	Both: "両方",
	Bug: "バグ",
	"Build output": "ビルド出力",
	"Can't reach the server — retrying automatically.":
		"サーバーに接続できません。自動的に再試行します。",
	Cancel: "キャンセル",
	Change: "変更",
	"Change vault": "保管庫を変更",
	"Check again": "再度確認",
	"Check sync status": "同期状況を確認",
	"Checking for changes.": "変更をチェックしています。",
	"Checking server…": "サーバーの確認中…",
	"Checking...": "状態を確認しています...",
	"Choose sync direction": "同期方向を選択してください",
	Clear: "クリア",
	"Clear all": "すべてをクリア",
	"Clear key": "キーをクリア",
	"Clear search": "検索をクリア",
	"Click to copy": "コピー",
	"Click to sync": "同期を開始",
	Close: "閉じる",
	"Cloud server": "クラウドサーバー",
	"Code copied!": "コードをコピーしました！",
	"Comparing your vault with the cloud…": "保管庫とクラウドを比較しています…",
	Complete: "完了",
	Confirm: "確認",
	"Confirm destructive sync": "破壊的な同期を確認",
	Conflict: "競合",
	Confusing: "わかりにくい",
	"Connect any AI (MCP)": "任意のAI（MCP）を連携",
	"Connect to Engram first to send feedback.":
		"フィードバックを送信するには、まずEngramに接続してください。",
	"Connected — live sync active": "接続済み - ライブ同期中",
	"Connected — polling": "接続済み - ポーリング中",
	"Connected — waiting for first sync decision": "接続済み - 最初の同期待ち",
	"Connection failed": "接続エラー",
	"Could not compare with the cloud. Check your connection.":
		"クラウドとの比較に失敗しました。接続を確認してください。",
	"Could not create the vault — check your connection and try again.":
		"保管庫の作成に失敗しました。接続を確認し、再度お試しください。",
	"Could not load vaults: {error}": "保管庫の読み込みに失敗しました: {error}",
	"Could not reach Engram — check connection": "Engramに接続できません。接続を確認してください",
	"Could not reach Engram. Check your connection, then check again.":
		"Engram に接続できませんでした。接続を確認後、再度お試しください。",
	"Couldn't create vault — the name may be invalid or already in use.":
		"保管庫の作成に失敗しました。名前が無効であるか、すでに使用されている可能性があります。",
	"Couldn't save a second copy": "二番目のコピーを保存できませんでした",
	"Couldn't send your feedback, please try again.":
		"フィードバックの送信に失敗しました。再度お試しください。",
	Create: "作成",
	"Create a hosted account at {signup}, or self-host the server ({guide}).":
		"{signup} でホストされたアカウントを作成するか、サーバーを自社でホストします ({guide})。",
	"Create a new empty vault on the server, then sync this Obsidian vault into it.":
		"サーバー上に新しい空の保管庫を作成し、このObsidian保管庫をそこに同期します。",
	"Custom patterns": "カスタムパターン",
	"Daily AI search limit reached. Free searches are shared across Obsidian, the web app and MCP. Upgrade for unlimited.":
		"AI検索の無料利用上限に達しました。無料検索はObsidian、ウェブアプリ、およびMCPで共有されます。無制限の利用にはアップグレードが必要です。",
	"Debug (verbose)": "デバッグ（詳細）",
	"Delete all local files, then download from remote":
		"ローカルファイルをすべて削除し、リモートからダウンロードします",
	"Delete all on remote, then upload local files":
		"リモート上のファイルをすべて削除し、その後ローカルファイルをアップロードします",
	"Delete all {count} files currently on the server":
		"サーバー上の{count}つのファイルをすべて削除します",
	"Delete all {count} files in this vault": "この保管庫内の{count}つのファイルをすべて削除します",
	Deleted: "削除",
	Deleting: "削除中",
	"Deleting {count} local files.": "{count}つのローカルファイルを削除しています。",
	"Deleting {count} on the cloud.": "クラウドから{count}つを削除中。",
	"Deletion not delivered yet, retrying": "削除処理中です。再試行します",
	"Device limit reached. Disconnect a device or upgrade.":
		"デバイスの接続数制限に達しました。デバイスを切断するか、アップグレードしてください。",
	"Device swap cooldown active. Wait or upgrade.":
		"デバイスの切り替え制限中です。しばらく待つか、アップグレードしてください。",
	Diagnostics: "診断",
	"Diagnostics detail": "診断の詳細",
	"Disconnect (clear login)": "接続解除 (ログイン情報を削除)",
	Disconnected: "接続解除",
	Dismiss: "閉じる",
	Documentation: "ドキュメント",
	Done: "完了",
	"Download everything": "すべてをダウンロード",
	"Download remote files without uploading the local":
		"リモートファイルをダウンロードする際に、ローカルファイルのアップロードは行いません",
	"Download {count} files from the server": "サーバーから{count}つのファイルをダウンロードします",
	Downloading: "ダウンロード中",
	"Downloading {count}.": "ダウンロード中 {count}.",
	"Engram Cloud": "Engram クラウド",
	"Engram Sync: new notes in {folder} are not uploaded, because {file} shows that a tool made this folder. To sync them, choose Sync anyway in the Advanced settings.":
		"Engram 同期: {folder}内の新しいノートはアップロードされません。{file}が、このフォルダはツールによって作成されたことを示しています。同期する場合は、詳細設定で「強制的に同期」を選択してください。",
	"Engram Sync: pulled {count} changes": "Engram 同期: {count}つの変更を適用しました",
	"Engram Sync: pulled {count} files from server":
		"Engram 同期: サーバーから{count}つのファイルを取得しました",
	"Engram Sync: pulled {pulled}": "Engram 同期: {pulled} を取得しました",
	"Engram Sync: pulled {pulled} (local extras deleted)":
		"Engram 同期: {pulled} を取得しました (ローカルの追加ファイルを削除)",
	"Engram Sync: pulled {pulled}, but {count} files could not be pulled. Open the sync log for details.":
		"Engram 同期: {pulled} 件を同期しましたが、{count} 件は同期できませんでした。詳細については、同期ログをご確認ください。",
	"Engram Sync: pulled {pulled}, but {count} local extras could not be deleted. Open the sync log for details.":
		"Engram 同期: {pulled} を取得しました。ただし、{count} 個のローカル追加ファイルは削除できませんでした。詳細については、同期ログを開いてください。",
	"Engram Sync: pulled {pulled}, pushed {pushed}":
		"Engram 同期: {pulled} を取得、{pushed} を送信",
	"Engram Sync: pushed {count} files": "Engram 同期: {count}つのファイルを送信しました",
	"Engram Sync: pushed {pushed}": "Engram 同期: {pushed} をプッシュしました",
	'Engram Sync: renamed "{name}" (unsupported characters)':
		'Engram Sync："{name}" という名前を変更しました（サポートされていない文字）',
	"Engram Sync: replaced remote with local ({pushed} uploaded)":
		"Engram 同期: リモートをローカルで置き換えました ({pushed} をアップロード)",
	'Engram Sync: sync state for "{name}" was unreadable — using the on-disk copy.':
		'Engram 同期: "{name}" の同期状態が読み込めませんでした。ディスク上のコピーを使用しています。',
	"Engram Sync: {count} items on the server were kept because they may have changed on this device during the sync. Delete the ones you do not want.":
		"Engram 同期: サーバー上の{count}個の項目は、同期中にこのデバイスで変更された可能性があるため、保持されています。不要なものは削除してください。",
	"Engram Sync: {count} notes on the server could not be deleted. Run it again.":
		"Engram 同期: サーバー上の {count} ノートを削除できませんでした。再実行してください。",
	"Engram Sync: {details}": "Engram 同期: {details}",
	"Engram URL": "EngramのURL",
	"Engram Vault Sync {version} is available. {link}.":
		"Engram Vault Sync {version} が利用可能です。{link}.",
	"Engram could not check where this file is on your disk, so it did not move or delete it.":
		"Engram は、このファイルがディスクのどこにあるかを確認できませんでした。そのため、移動も削除も行いません。",
	"Engram found {count} files that were imported from outside your vault into the {folders} folder by a sync bug, now fixed.":
		"Engram が、同期の不具合により、お客様の保管庫外から {folders} フォルダにインポートされた {count} 個のファイルを検出しました。この不具合は修正済みです。",
	"Engram is the backend that powers sync and semantic search.":
		"Engramは、同期とセマンティック検索を支えるバックエンドです。",
	"Engram search": "Engram 検索",
	"Engram server changed — sign in again to continue.":
		"Engram サーバーに変更がありました。続行するには、再度サインインしてください。",
	"Engram sync: checking...": "Engram 同期: 確認中...",
	"Engram sync: everything in sync": "Engram 同期: 全てが同期済み",
	"Engram sync: live sync requires a plugin update — please update the Engram vault sync plugin.":
		"Engram 同期: リアルタイム同期にはプラグインのアップデートが必要です。Engram vault sync プラグインをアップデートしてください。",
	"Engram sync: pulling all from server...": "Engram 同期: サーバーから全てをダウンロード中...",
	"Engram sync: server does not support reconciliation (update backend)":
		"Engram 同期: サーバーがリコンシリエーションに対応していません (バックエンドを更新)",
	"Engram sync: sync failed": "Engram 同期: 同期に失敗しました",
	"Engram sync: syncing...": "Engram 同期: 同期中...",
	"Engram unreachable. Showing matches from this device only.":
		"Engram に接続できません。このデバイスでのみ検索結果を表示しています。",
	"Engram's {document} update, effective {date}.":
		"Engramの{document}アップデート、適用日{date}.",
	"Engram: account paused": "Engram: アカウント一時停止",
	"Engram: checked a moment ago. Try again in a few seconds.":
		"Engram: 直前に確認しました。数秒後に再度お試しください。",
	"Engram: could not reach the server. We will keep checking automatically.":
		"Engram: サーバーに接続できませんでした。自動的に再試行します。",
	"Engram: disconnected. Open Engram settings to reconnect.":
		"Engram: 接続解除。再接続するには、Engram の設定を開いてください。",
	"Engram: error": "Engram: エラー",
	"Engram: finish setup": "Engram: 設定を完了",
	'Engram: frontmatter problem in "{name}"': 'Engram："{name}" にフロントマターの問題があります',
	"Engram: live": "Engram: 接続中",
	"Engram: not connected": "Engram: 接続されていません",
	"Engram: offline": "Engram: オフライン",
	"Engram: offline ({count} queued)": "Engram: オフライン ({count}件キュー)",
	"Engram: pending ({count})": "Engram: 待機中 ({count})",
	"Engram: plan upgraded — syncing {count} attachments…":
		"Engram: プランがアップグレードされました — {count}つの添付ファイルを同期中…",
	"Engram: plugin settings file was corrupted and could not be recovered. You may need to reconnect in settings.":
		"Engram: プラグイン設定ファイルが破損し、復元できませんでした。設定で再接続が必要になる場合があります。",
	"Engram: ready": "Engram: 準備完了",
	"Engram: recovered plugin settings from a backup after a corrupted save.":
		"Engram: 保存中にエラーが発生したため、バックアップから設定を復元しました。",
	"Engram: settings tab failed to render ({error})":
		"Engram: 設定タブの表示に失敗しました ({error})",
	"Engram: sign in again on this device. Engram now keeps your login in this device's secure storage instead of the synced plugin settings.":
		"Engram: このデバイスで再度サインインしてください。Engram は、以前は同期されたプラグイン設定に保存していたログイン情報を、このデバイスの安全なストレージに保存するようになりました。",
	"Engram: sign-in failed ({error})": "Engram: ログインに失敗しました ({error})",
	"Engram: signed out": "Engram: ログアウトされています",
	"Engram: still checking your last sign-in. Try again in a few seconds.":
		"Engram: 最終ログイン情報を確認しています。数秒後に再度お試しください。",
	"Engram: still refused by the server. We will keep checking automatically.":
		"Engram: サーバーからの拒否が続いています。自動的に再試行します。",
	"Engram: sync conflict on {path} — your local edit was saved as {copy}":
		"Engram：{path} での同期競合が発生しました。ローカルの編集内容は {copy} として保存されました",
	"Engram: sync failed. Open the sync log for details.":
		"Engram: 同期に失敗しました。詳細については、同期ログを開いてください。",
	"Engram: sync is not set up yet, so nothing in this vault will sync.":
		"Engram: まだ同期の設定が完了していません。この保管庫内のファイルは同期されません。",
	"Engram: sync is paused. This edit was not synced. Choose a sync direction to resume.":
		"Engram: 同期が一時停止中です。この編集は同期されていません。同期方向を選択して再開してください。",
	"Engram: sync paused": "Engram: 同期を一時停止",
	"Engram: syncing": "Engram: 同期中",
	"Engram: syncing ({count})": "Engram: 同期中 ({count})",
	"Engram: the server accepts this device again. Sync is resuming.":
		"Engram: サーバーがこのデバイスを再度許可しました。同期を再開します。",
	"Engram: the server answered for a different account, so sync is paused. Your sign-in was kept. To fix this, sign out and sign in again in Engram settings.":
		"Engram: サーバーが別のアカウントとして応答したため、同期を一時停止しています。ログイン情報はそのまま保持されています。解決するには、Engram の設定でサインアウトしてから、もう一度サインインしてください。",
	'Engram: the server had a different version of {count} files. Your versions are in "{folder}".':
		'Engram: サーバーが {count} ファイルの異なるバージョンを持っていました。お客様のバージョンは "{folder}" にあります。',
	'Engram: the server had a different version of {count} notes. Your versions are in "{folder}".':
		'Engram: サーバーが {count} ノートの異なるバージョンを持っていました。お客様のバージョンは "{folder}" にあります。',
	"Engram: the server sent a sign-in link that is not https, so it was not opened.":
		"Engram: サーバーから送信されたサインインリンクがhttpsでないため、開けませんでした。",
	"Engram: this account is paused, so syncing is off. Your changes stay on this device. Contact {email} to get it restored.":
		"Engram: このアカウントは一時停止されており、同期はオフになっています。変更内容は、このデバイスに保存されます。復旧のためは {email} までご連絡ください。",
	"Engram: this plugin is too old to sync (needs {version} or newer). Update it to continue.":
		"Engram：このプラグインは古く、同期できません（{version} 以降が必要です）。続行するには更新してください。",
	"Engram: this plugin is too old to sync. Update it to continue.":
		"Engram：このプラグインは古く、同期できません。続行するには更新してください。",
	"Engram: this plugin is too old to sync. {versions}":
		"Engram: このプラグインは古く、同期できません。{versions}",
	"Engram: this vault no longer exists on the server. Pick or create a vault to continue.":
		"Engram: この保管庫はサーバー上に存在しません。利用可能な保管庫を選択するか、新規作成して続行してください。",
	"Engram: this version of Obsidian cannot store your sign-in securely, so it is saved in the vault's plugin settings. Update Obsidian to keep it out of the vault folder.":
		"Engram: このバージョンのObsidianでは、サインイン情報を安全に保存できません。保管庫のプラグイン設定に保存されます。Obsidianをアップデートして、保管庫のフォルダから取り出してください。",
	"Engram: update required": "Engram: 更新が必要です",
	"Engram: your login expired — open Engram settings to reconnect.":
		"Engram: ログインが期限切れです。Engram の設定を開いて再接続してください。",
	"Engram: your server address uses http://, so your sign-in token travels unencrypted over the internet. Change it to https:// in Engram settings.":
		"Engram: サーバーアドレスがhttp://を使用しているため、サインイントークンが暗号化されずにインターネット上で送信されます。Engramの設定でhttps://に変更してください。",
	"Engram: your server or login changed, so the last sign-in was not used. Sign in again if you still need it.":
		"Engram: サーバーまたはログイン情報が変更されたため、前回サインインの情報は使用できません。必要であれば、再度サインインしてください。",
	"Engram: your server runs version {version}, which is too old for this plugin, so sync cannot connect. Update the server to {min} or newer.":
		"Engram: サーバーのバージョンが{version}であり、これはこのプラグインに対して古すぎます。そのため、同期できません。サーバーを{min}以降にアップデートしてください。",
	"Engram: {count} attachments skipped. See Sync Center for why.":
		"Engram: {count}個の添付ファイルをスキップしました。理由は同期センターでご確認ください。",
	"Engram: {count} files failed to sync{detail} — open Sync Center":
		"Engram: 同期に失敗したファイルが{count}件あります{detail} — 同期センターを開く",
	"Engram: {count} notes have frontmatter problems. Open Sync Center to fix.":
		"Engram: {count}つのノートにフロントマターの問題があります。同期センターを開いて修正してください。",
	"Engram: ⚠ {count} sync errors": "Engram: ⚠ 同期エラー {count}件",
	"Enter a name for the new vault": "新しい保管庫の名前を入力してください",
	"Enter an API key first": "まずAPIキーを入力してください",
	Error: "エラー",
	"Error: {error}": "エラー: {error}",
	"Errors only": "エラーのみ",
	"Everything is in sync": "すべて同期済み",
	"Failed to start device flow. Check your Engram URL and try again.":
		"デバイスフローの開始に失敗しました。EngramのURLを確認し、再度お試しください。",
	"Failed to switch vault: {error}": "保管庫の切り替えに失敗しました: {error}",
	"File exceeds the {limit} limit": "ファイルが{limit}の制限を超えています",
	"File not found locally: {path}": "ローカルにファイルが見つかりません: {path}",
	"File too large for your plan.": "ファイルサイズがプランの制限を超えています。",
	"File type not accepted": "ファイル形式がサポートされていません",
	"Files that will be deleted:": "削除されるファイル:",
	"Filter by folder…": "フォルダで絞り込み…",
	"Filter by tags…": "タグで絞り込み…",
	"Finish setting up your account at app.engram.page to start syncing.":
		"同期を開始するには、app.engram.page でアカウントの設定を完了してください。",
	"Finish sync setup": "同期設定を完了",
	"Finished with some errors. Open the sync log to see what failed.":
		"一部のエラーで完了しました。エラーの詳細については、同期ログをご確認ください。",
	"First sync, this may take a moment.": "初回同期のため、しばらく時間がかかる場合があります。",
	"Folder limit reached": "フォルダ数制限に達しました",
	"Folder limit reached. New empty folders stay on this device. Delete folders or upgrade.":
		"フォルダ数制限に達しました。新しい空のフォルダは、このデバイスに残ります。フォルダを削除するか、アップグレードしてください。",
	"Folder limit reached. Notes and files in new folders stay on this device. Delete folders or upgrade.":
		"フォルダ数制限に達しました。新しいフォルダ内のノートとファイルは、このデバイスに残ります。フォルダを削除するか、アップグレードしてください。",
	Free: "無料",
	"From {path}": "{path} から",
	"Frontmatter could not be parsed": "フロントマターを解析できませんでした",
	"Frontmatter isn't valid YAML.": "YAML として無効な Frontmatter です。",
	'Frontmatter key "{key}" could not be parsed as YAML.':
		'YAML として解析できない Frontmatter キー "{key}" があります。',
	"Frontmatter needs a fix": "フロントマターに修正が必要です",
	"Generate new code": "新しいコードを生成",
	"Getting set up": "セットアップ",
	"Getting started…": "開始します…",
	"GitHub Sponsors": "GitHub Sponsors",
	"How do you feel about Engram?": "Engramについて、どう感じますか？",
	Idea: "アイデア",
	"If this plugin saves you time, consider supporting development.":
		"このプラグインが時間を節約できた場合、開発を支援をご検討ください。",
	Ignore: "除外",
	"Ignore patterns": "除外パターン",
	"Ignored ({count})": "除外 ({count})",
	"Ignored {path} — won't sync until restored from Sync Center.":
		"{path} を除外しました。同期センターから復元するまで同期されません。",
	"Imported from outside your vault": "保管庫外からインポートされたもの",
	Info: "情報",
	"Invalid API key": "無効なAPIキー",
	"It's OK to email me about this": "この件について、メールでご連絡いただいても構いません",
	"Join our Discord": "Discordに参加",
	Keyword: "キーワード",
	"Last sync: {when}": "最終同期: {when}",
	"Learn more": "詳細はこちら",
	"License: {name}": "ライセンス: {name}",
	"Limit reached. Upgrade to continue.":
		"制限に達しました。継続するには、アップグレードが必要です。",
	"Link Claude, Cursor, ChatGPT, or any MCP app so it can read and write your notes. ":
		"Claude、Cursor、ChatGPT、またはその他のMCPアプリを連携させて、ノートの読み書きを可能にします",
	"Link Obsidian to Engram": "EngramへのObsidian連携",
	"Live sync did not connect in time. Try again in a moment.":
		"ライブ同期が間に合いませんでした。しばらくしてから再度お試しください。",
	"Live sync was refused for this account, so the comparison can't run. Check your plan or update the plugin.":
		"このアカウントでのライブ同期は拒否されました。比較処理は実行できません。プランを確認するか、プラグインを更新してください。",
	"Loading vaults…": "保管庫を読み込み中…",
	"Love it": "素晴らしい",
	"Make new vault": "新しい保管庫を作成",
	"Manage account": "アカウントの管理",
	"Minimum severity that ships while diagnostics are on. Higher levels send fewer lines. Default: Warnings and errors.":
		"診断が有効な場合の、最低限の重要度。より高いレベルでは、送信される行数が少なくなります。デフォルト：警告とエラー。",
	"Missing on the server": "サーバーに存在しません",
	"Name already taken": "その名前は既に使用されています",
	"Needs attention ({count})": "注意が必要です ({count})",
	"Network unavailable": "ネットワークに接続できません",
	"New files here are not uploaded: only tools use this folder name. Files already synced keep syncing.":
		"ここにある新しいファイルはアップロードされません: このフォルダ名はツールのみが使用します。すでに同期されているファイルは引き続き同期されます。",
	"New files here are not uploaded: {file} shows that a tool made this folder. Files already synced keep syncing.":
		"ここにある新しいファイルはアップロードされません:{file}は、ツールが作成したフォルダであることを示しています。すでに同期されているファイルは引き続き同期されます。",
	"New here? Watch the setup video": "初めての方はこちら。セットアップ動画をご覧ください",
	"New vault": "新しい保管庫",
	"No activity yet. Push or pull to see entries here.":
		"まだ何もありません。プッシュまたはプルでエントリを表示します。",
	"No files ignored. Use the ignore button on a failure row to stop syncing it.":
		"除外されているファイルはありません。エラーが発生した行の除外ボタンを使用して、そのファイルの同期を停止します。",
	"No other vaults available.": "他の保管庫は利用できません。",
	"No results found": "結果が見つかりませんでした",
	"No source path for this result": "この結果にソースパスがありません",
	"No sync activity this session.": "このセッションでは同期の履歴がありません。",
	"No vault is selected. Pick a vault in Engram settings.":
		"保管庫が選択されていません。Engram の設定で保管庫を選択してください。",
	"No vaults found — first sync will create one":
		"保管庫が見つかりません。初回同期時に作成されます",
	"Not approved yet. Approve the link in your browser, then check again.":
		"まだ承認されていません。ブラウザでリンクを承認後、再度確認してください。",
	"Not configured": "設定されていません",
	"Not connected yet. Click to open settings and link this vault.":
		"まだ接続されていません。設定を開いて、この保管庫をリンクしてください。",
	"Not connected. Enter your Engram server URL below to start syncing.":
		"接続されていません。同期を開始するには、EngramサーバーのURLを入力してください。",
	"Not now": "今は不要",
	"Not signed in, or the session expired. Sign in again in Engram settings.":
		"ログインしていません、またはセッションが期限切れです。Engram の設定で再度ログインしてください。",
	"Not signed in. Click to open settings and reconnect.":
		"まだログインされていません。設定を開いて、再接続してください。",
	"Not synced on your plan ({count})": "プランでは同期できません ({count})",
	"Not syncing: this account is paused. Contact {email}.":
		"同期していません: このアカウントは一時停止中です。{email} までご連絡ください。",
	"Not syncing: this plugin version is too old (needs {version} or newer). Click to update.":
		"同期していません: このプラグインのバージョンが古すぎます (バージョン {version} 以上が必要です)。更新するにはクリックしてください。",
	"Not syncing: this plugin version is too old. Click to update.":
		"同期していません: このプラグインのバージョンが古すぎます。更新するにはクリックしてください。",
	"Note couldn't be processed": "ノートの処理に失敗しました",
	"Note limit reached. Upgrade to keep adding notes.":
		"ノートの制限に達しました。ノートを追加するには、アップグレードしてください。",
	"Note not synced locally": "ノートがローカルに同期されていません",
	"Notes on this device": "このデバイス上のノート",
	"Notes stored": "ノートを保存",
	"Nothing in this vault syncs until you choose how to merge it with the server.":
		"この保管庫の内容は、サーバーとの連携方法を選択するまで同期されません。",
	"Nothing is deleted.": "何も削除しません。",
	"Nothing needs your attention. 🎉": "問題ありません。🎉",
	"Nothing to sync yet — this vault is empty on both sides. Start syncing and everything you write appears on your other devices.":
		"まだ同期するものがありません。この保管庫は両方で空です。同期を開始すると、書いたものが他のデバイスにも表示されます。",
	"Nothing to sync yet: every file here is on your ignore list. Start syncing and everything you write appears on your other devices.":
		"まだ同期するものがありません：ここに表示されているファイルはすべて除外リストに含まれています。同期を開始すると、書いたものが他のデバイスにも表示されます。",
	"Nothing was deleted: another sync is still running. Try again when it finishes.":
		"データは削除されませんでした：別の同期が実行中です。完了後に再度お試しください。",
	"Nothing was deleted: the full list of notes could not be read from the server. Try again.":
		"データは削除されませんでした：サーバーからノートの一覧を読み込めませんでした。再度お試しください。",
	"Nothing will be deleted.": "データは削除されません。",
	"Nothing will be removed from this device.": "このデバイスからファイルは削除されません。",
	"Only part of the vault was pulled: the full list could not be read from the server. Try again.":
		"保管庫の一部しか同期されませんでした。サーバーから完全なリストを読み込めませんでした。再試行してください。",
	Open: "開く",
	"Open Connection": "接続を開く",
	"Open Engram": "Engramを開く",
	"Open Engram settings": "Engramの設定を開く",
	"Open Engram to check your vault and confirm everything synced.":
		"Engramを開いて、保管庫の内容を確認し、すべてが同期されていることを確認してください。",
	"Open connection tab": "接続タブを開く",
	"Open note": "ノートを開く",
	"Open search sidebar": "検索サイドバーを開く",
	"Open sync center": "同期センターを開く",
	"Open sync setup": "同期設定を開く",
	"Open the file to resolve the conflict, then sync again.":
		"競合を解決するファイルを開き、再度同期します。",
	"Opens your browser to sign in, or create an account if you don't have one yet, then links this vault.":
		"ブラウザを開き、ログインするか、アカウントを作成して、この保管庫をリンクします。",
	"Or authenticate with a token instead of signing in.":
		"または、サインインの代わりにトークンで認証します。",
	"Paths to skip (one per line). Folder patterns end with /. Built-in: {configDir}/, .trash/, .git/":
		'除外するパス（1行に1つ）。フォルダのパターンは"/"で終わります。内蔵: {configDir}/, .trash/, .git/',
	"Pick a vault": "保管庫を選択",
	"Pick a vault (previous: '{name}' not found)": "保管庫を選択 (以前: '{name}' が見つかりません)",
	"Pick a vault (previous: id {id} not found)": "保管庫を選択 (以前: ID {id} が見つかりません)",
	"Pick a vault to sync with. We will recalculate the sync preview after you choose.":
		"同期する保管庫を選択してください。選択後、同期プレビューを再計算します。",
	"Plan usage": "利用状況",
	Plans: "料金プラン",
	"Privacy Policy": "プライバシーポリシー",
	Pro: "Pro",
	"Pull all aborted: another sync is running. Try again when it finishes.":
		"ダウンロードが中断されました：別の同期が実行中です。完了後に再度お試しください。",
	"Pull all failed: {error}": "全件取得に失敗しました：{error}",
	"Pull all from server (force overwrite)": "サーバーから全てをダウンロード (強制上書き)",
	Pulled: "取得",
	"Push entire vault": "保管庫全体を送信",
	Pushed: "推送",
	"Python virtual environment": "Python仮想環境",
	"Read it": "詳しくはこちら",
	"Real-time sync": "リアルタイム同期",
	"Reconnect your account to resume syncing.": "アカウントを再接続すると同期を再開できます。",
	Refresh: "更新",
	"Remote vault": "リモート保管庫",
	"Remove tag {tag}": "タグ {tag} を削除",
	"Replacing the remote stopped early: the ignore list changed during sync. Some remote notes were not removed; run it again.":
		"リモートの更新が途中で停止しました：同期中に除外リストが変更されました。一部のリモートノートが削除されませんでした。再度実行してください。",
	"Report an issue": "問題を報告する",
	"Report an issue on GitHub": "GitHubで問題を報告",
	"Request failed ({status})": "リクエストに失敗しました ({status})",
	Restore: "復元",
	"Restored {path} — will sync on next push.":
		"{path} を復元しました。次回の同期で反映されます。",
	"Retry all now": "今すぐすべてを再試行",
	"Retrying automatically ({count})": "自動再試行 ({count})",
	"Review and accept": "確認と同意",
	"Run in background": "バックグラウンドで実行",
	"Run your own Engram server": "独自のEngramサーバーを構築",
	"Safe choice: combines both sides, nothing is deleted.":
		"安全な選択肢：両方を組み合わせ、何も削除しません。",
	Save: "保存",
	"Search across all vaults at once": "全ての保管庫をまとめて検索",
	"Search all your notes": "全てのノートを検索可能",
	"Search failed — check connection": "検索に失敗しました。接続を確認してください",
	"Search settings": "検索設定",
	"Search your vault…": "保管庫を検索…",
	"See full pricing": "詳細な料金を見る",
	"See the AI setup guide": "AIの設定ガイドを見る",
	"Select which vault this plugin syncs with.": "このプラグインで同期する保管庫を選択します。",
	"Self-hosted": "ローカル環境",
	Semantic: "セマンティック",
	"Semantic search": "セマンティック検索",
	Send: "送信する",
	"Send debug logs. Note content stays private.":
		"デバッグログを送信します。ノートの内容は非公開です。",
	"Send detailed sync, vault, and connection activity to the server for troubleshooting, with distributed tracing on requests. Metadata only, never note content. Turns itself off after 24 hours.":
		"トラブルシューティングのため、詳細な同期、保管庫、接続情報をサーバーに送信します。リクエストには分散トレーシングを使用します。メタデータのみを送信し、ノートの内容は送信しません。24時間後に自動的に停止します。",
	"Send feedback": "フィードバックを送信",
	"Sending…": "送信中…",
	"Server error": "サーバーエラー",
	"Server error ({status}) — check Engram logs":
		"サーバーエラー ({status}) – Engram のログを確認してください",
	"Server unreachable — changes will sync when connected":
		"サーバーに接続できません — 接続すると変更が同期されます",
	"Set up sync for this vault": "この保管庫の同期を設定します",
	"Setup is not finished — nothing will sync until you choose a sync direction. Click to finish.":
		"設定は完了していません。同期方向を選択するまで、何も同期されません。完了するにはクリックしてください。",
	"Show files ({count}) ▾": "ファイルを表示 ({count}) ▾",
	"Show sync log": "同期ログを表示",
	"Showing {count} entries": "{count}件を表示中",
	"Sign in": "ログイン",
	"Sign in (or enter your server URL and key) on the connection tab, then run your first sync.":
		"接続タブを開く",
	"Sign in or create an account": "ログインまたはアカウントを作成",
	"Sign out": "サインアウト",
	"Sign-in expired": "ログインセッションが切れました",
	"Sign-in required to load vaults": "保管庫を読み込むにはサインインが必要です",
	"Signed in as {email}": "{email} としてサインインしました",
	"Skip new files": "新しいファイルをスキップ",
	Skipped: "スキップ",
	"Some may be originals that were moved there. Open the folder to check them and move any back where they belong. Engram will not change them.":
		"一部は、移動された元のファイルである可能性があります。フォルダを開いて確認し、必要に応じて元の場所に移動してください。Engram は変更しません。",
	"Source: {link}": "情報源: {link}",
	"Start syncing": "同期を開始します",
	Starter: "Starter",
	"Starting...": "開始しています...",
	Stats: "統計",
	"Support development": "開発を支援",
	"Switch to sign in": "サインインに切り替え",
	"Switch vault": "保管庫を切り替え",
	"Switched to {mode}.": "{mode} に切り替えました。",
	Sync: "同期",
	"Sync anyway": "同期を実行",
	"Sync complete": "同期完了",
	"Sync failed": "同期に失敗しました",
	"Sync in progress...": "同期処理中...",
	"Sync log": "同期ログ",
	"Sync now": "今すぐ同期",
	"Sync paused — click to choose a sync direction":
		"同期を一時停止 — 同期方向を選択するにはクリック",
	"Sync preview": "同期プレビュー",
	"Sync server": "同期サーバー",
	"Sync these now": "今すぐ同期",
	"Sync...": "同期中...",
	"Synced. Some attachments were skipped (see below).":
		"同期完了。一部の添付ファイルはスキップされました（下記参照）。",
	"Syncing attachments": "添付ファイルの同期",
	"Syncing your vault": "保管庫の同期",
	"Syncing...": "同期中...",
	"Syncing…": "同期中…",
	"Tell us anything": "何でもお気軽にお知らせください",
	"Temporary errors. These clear themselves once the server recovers.":
		"一時的なエラーです。サーバーが復旧すると解消されます。",
	"Terms of Service": "利用規約",
	"Thanks, we read every message.": "ありがとうございます。すべてのメッセージを拝見します。",
	"That does not look like a complete server address. Include the scheme, for example http://127.0.0.1:4000":
		"これは完全なサーバーアドレスのように見えません。スキームを含めてください。例: http://127.0.0.1:4000",
	"That does not look like an Engram API key (expected {prefix}…).":
		"これはEngramのAPIキーのように見えません (期待されるのは {prefix}…)",
	"The Engram server no longer accepts this plugin version (it needs {version} or newer), so notes are not being sent or received. Changes made on this device stay here until you update.":
		"Engramサーバーは、このプラグインのバージョンに対応していません（{version}以上が必要です）。そのため、ノートの送受信ができません。このデバイスで行った変更は、アップデートするまでここで保存されます。",
	"The Engram server no longer accepts this plugin version, so notes are not being sent or received. Changes made on this device stay here until you update.":
		"Engramサーバーは、このプラグインのバージョンに対応していません。そのため、ノートの送受信ができません。このデバイスで行った変更は、アップデートするまでここで保存されます。",
	"The Engram server no longer accepts this plugin version. {versions} Changes made on this device stay here until you update.":
		"Engram サーバーは、このプラグインのバージョンをサポートしていません。{versions} このデバイスで行った変更は、アップデートするまでここで保持されます。",
	"The download failed. Edits to this file stay on this device until it works.":
		"ダウンロードに失敗しました。このファイルの編集内容は、正常に完了するまでこのデバイスに保存されます。",
	"The file is over the server's size limit. Compress or split it, then it will sync.":
		"ファイルがサーバーのサイズ制限を超えています。圧縮するか分割し、再度同期してください。",
	"The file is too large for the server.": "ファイルがサーバーの許容量を超えています。",
	"The note synced, but its frontmatter could not be fully parsed. Open it to fix the highlighted line.":
		"ノートは同期されましたが、フロントマターを完全に解析できませんでした。ハイライトされた行を修正するために開いてください。",
	"The server couldn't process this note. Check its contents, then edit and save to try again.":
		"サーバーでこのノートの処理に失敗しました。内容を確認し、編集して保存してから再度お試しください。",
	"The server does not accept this type of file. It will retry if the file changes.":
		"サーバーがこの種類のファイルを許可していません。ファイルが変更された場合、再試行します。",
	"The server lost this file's stored content and will try to restore it. Nothing on this device was changed.":
		"サーバーがこのファイルのデータを失い、復元を試みます。このデバイスの内容は変更されていません。",
	"The server took too long to respond. Try again.":
		"サーバーの応答が遅すぎます。もう一度お試しください。",
	"The sync stopped because you switched to another vault. Run it again if you still want it.":
		"同期が停止しました。別の保管庫に切り替えたためです。再度実行して、同期を再開してください。",
	"The vault changed while loading. Close this and try again.":
		"保管庫が読み込み中に変更されました。閉じ、再度お試しください。",
	"These files are fine. Each card below says why they did not sync.":
		"これらのファイルは問題ありません。各カードには、同期されなかった理由が記載されています。",
	"These files are in new folders. They stay on this device and sync once there is room. Delete folders or upgrade.":
		"これらのファイルは新しいフォルダ内にあります。このデバイスに残り、空き容量ができたら同期されます。フォルダを削除するか、アップグレードしてください。",
	"They came from:": "以下の場所から:",
	"This account is paused, so notes are not being sent or received. Changes made on this device stay here. Contact {email} to get it restored. Syncing resumes by itself once it is.":
		"このアカウントは一時停止されているため、ノートの送受信が行われません。このデバイス上で行った変更は、ここで保持されます。復旧のためは {email} までご連絡ください。自動的に同期が再開されます。",
	"This account was deleted. Contact support if that is wrong.":
		"このアカウントは削除されました。もし誤りがあれば、サポートまでご連絡ください。",
	"This address uses http://, so your sign-in token travels unencrypted. Only use it on a network you trust, or switch to https://.":
		"このアドレスはhttp://を使用しているため、サインイントークンが暗号化されずに送信されます。信頼できるネットワークでのみ使用するか、https://に切り替えてください。",
	"This cannot be undone.": "この操作は取り消せません。",
	"This code expired before the link finished. Generate a new code to try again.":
		"このコードはリンクが完了する前に期限切れになりました。再試行するには、新しいコードを生成してください。",
	"This device blocks the storage Engram needs to sync. On iPhone and iPad, Lockdown Mode does this: turn it off for Obsidian, then restart Obsidian.":
		"このデバイスは、Engram が同期するために必要なストレージをブロックしています。iPhone および iPad の場合、ロックダウンモードが原因です。ロックダウンモードをオフにして、Obsidian を再起動してください。",
	"This device's vault is empty. Download {what} from the server?":
		"このデバイスの保管庫が空です。サーバーから {what} をダウンロードしますか？",
	"This file is outside your vault, so Engram did not rename it. Rename it to {path} yourself and it will sync again.":
		"このファイルは保管庫の外にあるため、Engram は名前を変更しませんでした。ご自身で {path} に変更し、再度同期してください。",
	"This file type isn't accepted by this server.":
		"このファイル形式はサーバーでサポートされていません。",
	"This note could not be processed and was skipped.":
		"このノートの処理に失敗し、スキップされました。",
	"This note differs from the one on the server, and saving a copy of your version failed. Nothing was overwritten. Free up some space or shorten the note's name, then sync again.":
		"このノートはサーバー上のものと異なり、お客様のバージョンのコピーを保存できませんでした。内容は上書きされませんでした。空き容量を増やしたり、ノートの名前を短くしたりして、再度同期してください。",
	"This server is self-hosted, so feedback is not collected here. ":
		"このサーバーは自己ホスト型なので、フィードバックはここで収集されません。",
	"This server isn't accepting this attachment for your account.":
		"このサーバーは、お客様のアカウントでこの添付ファイルを受け付けていません。",
	"This vault": "この保管庫",
	"This vault is empty on the server. Upload your {what}?":
		"この保管庫はサーバー上で空です。{what} をアップロードしますか？",
	"Too large for the server": "ファイルサイズが大きすぎます",
	"Too many connected Obsidian vaults. Disconnect one or upgrade.":
		"接続されているObsidianの保管庫が多すぎます。いずれかを解除するか、アップグレードしてください。",
	"Too many requests. Wait a moment and try again.":
		"リクエストが多すぎます。しばらく待ってから、もう一度お試しください。",
	"Type {keyword} to confirm:": "確認のため、{keyword}を入力してください:",
	"Unknown error": "不明なエラー",
	"Unlimited AI searches": "AI検索 無制限",
	"Unlimited vaults": "保管庫 無制限",
	"Unresolved conflict": "競合が解決されていません",
	Untitled: "タイトルなし",
	Update: "更新",
	"Update in settings": "設定で更新",
	"Update required, not syncing": "更新が必要です。同期していません",
	"Update required: Engram is not syncing": "更新が必要です: Engram は同期されていません",
	Upgrade: "アップグレード",
	"Upload everything": "すべてをアップロード",
	"Upload local files without downloading the remote":
		"ローカルファイルをアップロードする際に、リモートからのダウンロードは行いません",
	"Upload {count} files from this vault": "この保管庫から{count}つのファイルをアップロードします",
	Uploading: "アップロード中",
	"Uploading {count}.": "アップロード中 {count}.",
	"Uploads {up}, downloads {down}.": "アップロード {up}、ダウンロード {down}.",
	"Use https:// for this server. Plain http:// would send your sign-in token unencrypted over the internet, so it is only allowed for localhost and private network addresses.":
		"このサーバーでは https:// を使用してください。http:// を使用すると、サインイントークンが暗号化されずにインターネット上で送信されるため、localhost とプライベートネットワークのアドレスでのみ許可されています。",
	"Using API key": "APIキーを使用中",
	Vault: "保管庫",
	"Vault ID: {id}": "保管庫ID: {id}",
	"Vault limit reached. Upgrade for more vaults.":
		"保管庫の制限に達しました。より多くの保管庫を使用するには、アップグレードしてください。",
	"Vault name": "保管庫名",
	"Vault selection": "保管庫の選択",
	"Vendored dependencies": "組み込みの依存関係",
	"Version: {version}": "バージョン: {version}",
	"Waiting for authorization — connected, this will complete instantly.":
		"認証待ち — 接続済み。すぐに完了します。",
	"Waiting for authorization — no live connection, checking every 30s.":
		"認証待ち — ライブ接続なし。30秒ごとに確認しています。",
	"Warnings and errors (default)": "警告とエラー（デフォルト）",
	"WebSocket connected — live sync active": "WebSocket 接続済み — リアルタイム同期中",
	"What Engram does, and how to connect your vault, start to finish.":
		"Engramの機能と、保管庫の接続方法を最初から最後まで説明します。",
	"What kind of feedback?": "どのようなフィードバックですか？",
	"What's working, what's frustrating, what do you wish Engram did?":
		"何がうまくいっていて、何がストレスで、Engramにはどのような機能が欲しいですか？",
	'When a sync replaces a note with a different version from the server, your version is saved in the folder "{folder}" at the top of your vault. Engram never syncs that folder, and you can delete it when you no longer need it. Move a file out of it to sync it as a new note.':
		'同期中にサーバーと異なるバージョンのノートで置き換えられた場合、お客様のバージョンは保管庫の一番上のフォルダ"{folder}"に保存されます。Engramは、このフォルダを同期しません。不要になったら削除できます。ファイルをこのフォルダから移動すると、新しいノートとして同期されます。',
	"Where this vault syncs to. Each backend keeps its own sign-in.":
		"この保管庫が同期される場所。各バックエンドは個別のサインインが必要です。",
	"Will download {count} files.": "{count} 個のファイルをダウンロードします。",
	"Will upload {count} files.": "{count} 個のファイルをアップロードします。",
	"You are about to:": "以下の操作を行います:",
	"You are now pointing at a different cloud vault": "現在、別のクラウド保管庫を参照しています",
	"You can close this and the sync keeps running in the background.":
		"このウィンドウを閉じても、同期はバックグラウンドで続行されます。",
	"You have {current}. Update to {target} or newer to keep syncing.":
		"{current} 個あります。同期を継続するには、{target} 以降のバージョンにアップデートしてください。",
	"You've used all the attachment storage on your plan. Upgrade for more.":
		"プランの添付ファイル保存容量上限に達しました。より多くの容量が必要な場合は、アップグレードしてください。",
	"Your code:": "コード：",
	"Your feedback": "お客様からのフィードバック",
	"Your files were uploaded, but nothing was deleted on the server because its full list could not be read. Run it again.":
		"ファイルはアップロードされましたが、サーバーの一覧を読み込めなかったため、データは削除されませんでした。再度お試しください。",
	"Your login expired. Sign in again in Engram settings to continue.":
		"ログインが期限切れです。Engramの設定で再度ログインしてください。",
	"Your plan's file limit is {limit}. Compress or split the file, then it will sync.":
		"プランのファイル制限は{limit}です。圧縮するか分割し、再度同期してください。",
	"Your vault shares {percent} of its data with Engram":
		"あなたの保管庫のデータの一部({percent})がEngramと共有されています",
	attachments: "添付ファイル",
	exact: "完全一致",
	files: "ファイル",
	folders: "フォルダ",
	"match strength: {pct}%": "一致度: {pct}%",
	"matches meaning. Finds notes that never use the words you typed.":
		"意味に一致するものを検索します。入力した単語を使わないノートもヒットします。",
	"matches words and meaning together, plus this device. Widest results.":
		"単語と意味の両方に一致するものを検索します。このデバイスも検索対象です。最も広範囲な検索結果が得られます。",
	"matches your words and their other forms — 'run' finds 'running' — plus this device.":
		'入力された単語と、その関連語形に一致します。例: "run" で "running" もヒットします。また、このデバイスも検索対象です。',
	meaning: "意味",
	"meaning + exact": "意味 + 完全一致",
	"not linked": "未連携",
	notes: "ノート",
	"setup guide": "2. Engramに保管庫を接続",
	"sync is paused": "同期を一時停止",
	"syncing now": "同期中",
	unknown: "不明",
	"waiting for a connection": "接続待ち",
	"waiting for a plugin update": "プラグインのアップデートを待っています",
	"waiting to retry": "再試行待ち",
	"{count} attachments": "{count}つの添付ファイル",
	"{count} attachments skipped. See Sync Center.":
		"{count}個の添付ファイルをスキップしました。同期センターでご確認ください。",
	"{count} attachments will be skipped: this server only accepts text files.":
		"{count} 個の添付ファイルはスキップされます。このサーバーはテキストファイルのみを受け付けます。",
	"{count} attempts": "{count}回試行しました",
	"{count} conflicts need resolution": "{count}つの競合を解決する必要があります",
	"{count} conflicts to resolve.": "解決すべき競合が{count}件あります。",
	"{count} diverged": "{count}つが異なる",
	'{count} failed. Run "{command}" for details.':
		'{count}件失敗しました。詳細は "{command}" をご確認ください。',
	"{count} files": "{count} 個のファイル",
	"{count} files already up to date": "{count} 個のファイルはすでに最新です",
	"{count} files are outside your vault, so Engram did not rename them. See the Sync Center.":
		"{count} 個のファイルは保管庫の外にあるため、Engram はそれらをリネームしませんでした。同期センターをご確認ください。",
	"{count} files are outside your vault, so they stay on this device and no longer sync. You can restore them in the Sync Center.":
		"{count}個のファイルは保管庫の外にあるため、このデバイスに残ります。同期は解除されます。同期センターで復元できます。",
	"{count} files could not be placed here: this device already has files with the same names, apart from upper and lower case letters. See the Sync Center.":
		"{count} 個のファイルはここに配置できません。このデバイスには、大文字と小文字の違いを除き、同じ名前のファイルが既に存在します。詳細については、同期センターをご確認ください。",
	"{count} files not included in your plan": "{count} 個のファイルはプランに含まれていません",
	"{count} files queued": "{count}つのファイルが処理待ちです",
	"{count} ignored": "{count}件を除外中",
	"{count} missing on server": "サーバーに{count}がありません",
	"{count} need attention": "{count} の注意が必要です",
	"{count} notes": "{count} ノート",
	"{count} only on server": "{count} はサーバーにのみ存在します",
	"{count} queued — {reason}": "{count}件待ち — {reason}",
	"{count} retrying": "{count} 再試行中",
	"{desc} — should not be synced": "{desc} — 同期対象外",
	"{first} and {second}": "{first} と {second}",
	"{formatted} per day": "{formatted} /日",
	"{label} ({count} queued)": "{label} ({count}件待ち)",
	"{n} of 5": "5つ中{n}",
	"{path} is outside your vault, so it stays on this device and no longer syncs. You can restore it in the Sync Center.":
		"{path} は保管庫の外にあるため、このデバイスに残ります。同期は停止します。同期センターで復元できます。",
	"▶ Watch on YouTube": "▶ YouTubeで見る",
	"⚙️ Advanced": "⚙️ 詳細設定",
	"⚠ Detected: {label}/ ({formatted} files)": "⚠ 検出: {label} 個 ({formatted} ファイル)",
	"✓ Engram server reachable (v{version})": "✓ Engramサーバーに接続可能 (v{version})",
	"✓ {count} synced": "✓ {count}件 同期済み",
	"✕ {count} failed": "✕ {count}回失敗",
	"✗ couldn't reach a server at this URL": "✗ このURLのサーバーに接続できませんでした",
	"✗ server responded but isn't an Engram server":
		"✗ サーバーからの応答ありましたが、Engram サーバーではありません",
	"⤳ {count} skipped": "⤳ {count} はスキップされました",
	"👋 Welcome": "👋 ようこそ",
	"💬 Feedback": "💬 フィードバック",
	"🔄 Sync Center": "🔄 同期センター",
	"🔌 Connection": "🔌 接続",
};

export default ja;
