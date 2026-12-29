import type { Dict } from "..";

// 한국어
const ko: Dict = {
	" (default)": " (기본값)",
	"({count} errors)": "({count}개의 오류)",
	"...": "...",
	'... "{name}" ...': '"{name}" ...',
	"1 vault, 2 devices": "1개의 보관함, 2개의 기기",
	"1. Make an account": "1. 계정 만들기",
	"10 GB attachments": "10GB 첨부 파일",
	"10 vaults, unlimited devices": "10개의 보관함, 기기 수 제한 없음",
	"2. Connect your vault to Engram": "2. 보관함을 Engram에 연결하세요",
	"3. Connect your AI": "3. AI 연결",
	"50 GB attachments": "50GB 첨부 파일",
	"A browser window has opened. Sign in and enter this code to link your vault.":
		"브라우저 창이 열렸습니다. 로그인 후 이 코드를 입력하여 보관함을 연결하세요.",
	"A folder named {path} already exists on the server, so this folder's notes were moved into it":
		"서버에 {path}이라는 이름의 폴더가 이미 존재하므로, 해당 폴더의 노트는 그 폴더 안으로 이동되었습니다",
	"A frontmatter key could not be parsed as YAML.": "Frontmatter 키를 YAML로 파싱할 수 없습니다.",
	"A note with that name already exists: {path}": "해당 이름의 노트가 이미 존재합니다: {path}",
	"A temporary server problem — retrying automatically.":
		"일시적인 서버 문제 - 자동으로 재시도 중입니다.",
	"A tool made this folder. It syncs because you chose to sync it.":
		"이 폴더는 도구에 의해 생성되었습니다. 사용자가 동기화를 선택했기 때문에 동기화됩니다.",
	"AI / MCP setup guide": "AI / MCP 설정 가이드",
	"AI searches": "AI 검색",
	"API key": "API 키",
	"API key access is turned off for this account. Sign in with your Engram account instead.":
		"이 계정의 API 키 사용이 중단되었습니다. Engram 계정으로 로그인하세요.",
	About: "정보",
	"Accept it to keep syncing.": "동기화를 계속하려면 수락하세요.",
	"Access token": "접근 토큰",
	"Account paused: Engram is not syncing": "계정 일시 중지: Engram은 동기화되지 않습니다",
	"Account setup incomplete.": "계정 설정이 완료되지 않았습니다.",
	"Account suspended. Contact support.": "계정이 정지되었습니다. 지원팀에 문의하세요.",
	"Activity ({count})": "활동 ({count})",
	"Add to ignores": "제외 목록에 추가",
	"Added {pattern} to ignore patterns": "{pattern}을 제외 목록에 추가했습니다",
	"Advanced sync options": "고급 동기화 옵션",
	"All synced. Your vault and the cloud now match.":
		"모두 동기화되었습니다. 보관함과 클라우드가 이제 동일합니다.",
	"Already in sync. Nothing is deleted.": "이미 동기화되었습니다. 삭제되는 항목은 없습니다.",
	"Already up to date. Nothing needed syncing.":
		"이미 최신 상태입니다. 동기화할 필요가 없습니다.",
	"An unexpected error — retrying automatically.": "예상치 못한 오류 - 자동으로 재시도 중입니다.",
	"Another note on the server already has this name. Rename this note and it will sync.":
		"서버에 동일한 이름의 노트가 이미 있습니다. 이 노트의 이름을 변경하면 동기화됩니다.",
	"Attachment not accepted": "첨부 파일이 허용되지 않습니다",
	"Attachment storage full": "첨부 파일 저장 공간 부족",
	"Attachment storage is full — upgrade for more.":
		"저장 공간이 가득합니다. 더 많은 용량을 확보하려면 업그레이드하세요.",
	"Attachment sync is disabled for this account.":
		"이 계정의 첨부 파일 동기화가 비활성화되었습니다.",
	Attachments: "첨부 파일",
	"Attachments on this device": "이 기기의 첨부 파일",
	"Authenticated via Engram account (OAuth).": "Engram 계정(OAuth)을 통해 인증됨.",
	"Authenticated via manual API key.": "수동 API 키를 통해 인증됨.",
	Authentication: "인증",
	Back: "뒤로",
	"Bearer token from your Engram account.": "Engram 계정의 Bearer 토큰입니다.",
	Both: "모두",
	Bug: "버그",
	"Build output": "빌드 결과",
	"Can't reach the server — retrying automatically.":
		"서버에 연결할 수 없음 - 자동으로 재시도 중입니다.",
	Cancel: "취소",
	Change: "변경",
	"Change vault": "보관함 변경",
	"Check again": "다시 확인",
	"Check sync status": "동기화 상태 확인",
	"Checking for changes.": "변경 사항을 확인 중입니다.",
	"Checking server…": "서버 확인 중…",
	"Checking...": "확인 중입니다...",
	"Choose sync direction": "동기화 방향 선택",
	Clear: "지우기",
	"Clear all": "모두 지우기",
	"Clear key": "키 삭제",
	"Clear search": "검색 결과 지우기",
	"Click to copy": "복사하기 클릭",
	"Click to sync": "동기화하려면 클릭하세요",
	Close: "닫기",
	"Cloud server": "클라우드 서버",
	"Code copied!": "코드 복사 완료!",
	"Comparing your vault with the cloud…": "보관함과 클라우드를 비교 중…",
	Complete: "완료",
	Confirm: "확인",
	"Confirm destructive sync": "파괴적인 동기화 확인",
	Conflict: "충돌",
	Confusing: "혼란스러움",
	"Connect any AI (MCP)": "모든 AI (MCP) 연결",
	"Connect to Engram first to send feedback.": "피드백을 보내려면 먼저 Engram에 연결하세요.",
	"Connected — live sync active": "연결됨 — 실시간 동기화 활성",
	"Connected — polling": "연결됨 — 폴링 중",
	"Connected — waiting for first sync decision": "연결됨 — 첫 번째 동기화 결정 대기 중",
	"Connection failed": "연결에 실패했습니다",
	"Could not compare with the cloud. Check your connection.":
		"클라우드와 비교할 수 없습니다. 연결 상태를 확인하세요.",
	"Could not create the vault — check your connection and try again.":
		"보관함 생성에 실패했습니다. 연결 상태를 확인하고 다시 시도하세요.",
	"Could not load vaults: {error}": "보관함 로드 실패: {error}",
	"Could not reach Engram — check connection": "Engram 연결 오류 - 연결 상태를 확인하세요",
	"Could not reach Engram. Check your connection, then check again.":
		"Engram에 연결할 수 없습니다. 연결 상태를 확인한 후 다시 시도해주세요.",
	"Couldn't create vault — the name may be invalid or already in use.":
		"보관함 생성에 실패했습니다. 이름이 유효하지 않거나 이미 사용 중일 수 있습니다.",
	"Couldn't save a second copy": "두 번째 복사본을 저장할 수 없습니다",
	"Couldn't send your feedback, please try again.":
		"의견 전송에 실패했습니다. 다시 시도해주세요.",
	Create: "만들기",
	"Create a hosted account at {signup}, or self-host the server ({guide}).":
		"{signup}에서 호스팅 계정을 만들거나, 서버를 직접 호스팅합니다 ({guide}).",
	"Create a new empty vault on the server, then sync this Obsidian vault into it.":
		"서버에 새 보관함을 만들고, 이 Obsidian 보관함을 동기화합니다.",
	"Custom patterns": "사용자 정의 패턴",
	"Daily AI search limit reached. Free searches are shared across Obsidian, the web app and MCP. Upgrade for unlimited.":
		"일일 AI 검색 제한에 도달했습니다. 무료 검색 횟수는 Obsidian, 웹 앱 및 MCP에서 공유됩니다. 더 많은 검색을 원하시면 유료 플랜으로 업그레이드하세요.",
	"Debug (verbose)": "디버그 (상세)",
	"Delete all local files, then download from remote":
		"모든 로컬 파일을 삭제한 후, 원격에서 다운로드합니다",
	"Delete all on remote, then upload local files":
		"원격 파일을 모두 삭제한 후 로컬 파일을 업로드합니다",
	"Delete all {count} files currently on the server":
		"서버에 있는 {count}개의 파일을 모두 삭제합니다",
	"Delete all {count} files in this vault": "이 보관함의 {count}개 파일을 모두 삭제합니다",
	Deleted: "삭제됨",
	Deleting: "삭제 중",
	"Deleting {count} local files.": "{count}개의 로컬 파일을 삭제합니다.",
	"Deleting {count} on the cloud.": "클라우드에서 {count}개를 삭제 중입니다.",
	"Deletion not delivered yet, retrying":
		"삭제 요청이 아직 완료되지 않았습니다. 다시 시도 중입니다",
	"Device limit reached. Disconnect a device or upgrade.":
		"장치 수 제한에 도달했습니다. 장치를 분리하거나 업그레이드하세요.",
	"Device swap cooldown active. Wait or upgrade.":
		"기기 전환 대기 시간이 활성화되었습니다. 기다리거나 업그레이드하세요.",
	Diagnostics: "진단",
	"Diagnostics detail": "진단 상세 정보",
	"Disconnect (clear login)": "연결 해제 (로그인 정보 삭제)",
	Disconnected: "연결 해제됨",
	Dismiss: "닫기",
	Documentation: "설명서",
	Done: "완료",
	"Download everything": "모두 다운로드",
	"Download remote files without uploading the local":
		"로컬 파일을 업로드하지 않고 원격 파일을 다운로드합니다",
	"Download {count} files from the server": "서버에서 {count}개의 파일을 다운로드합니다",
	Downloading: "다운로드 중",
	"Downloading {count}.": "다운로드 중 {count}.",
	"Engram Cloud": "Engram 클라우드",
	"Engram Sync: new notes in {folder} are not uploaded, because {file} shows that a tool made this folder. To sync them, choose Sync anyway in the Advanced settings.":
		'Engram 동기화: {folder}의 새 노트가 업로드되지 않습니다. {file}에서 해당 폴더가 특정 도구에 의해 생성되었음을 나타냅니다. 동기화하려면 고급 설정에서 "그래도 동기화"를 선택하세요.',
	"Engram Sync: pulled {count} changes": "Engram 동기화: {count}개의 변경 사항을 가져왔습니다",
	"Engram Sync: pulled {count} files from server":
		"Engram 동기화: 서버에서 {count}개의 파일을 가져왔습니다",
	"Engram Sync: pulled {pulled}": "Engram 동기화: {pulled} 가져오기 완료",
	"Engram Sync: pulled {pulled} (local extras deleted)":
		"Engram 동기화: {pulled} 가져오기 완료 (로컬 추가 파일 삭제)",
	"Engram Sync: pulled {pulled}, but {count} files could not be pulled. Open the sync log for details.":
		"Engram 동기화: {pulled}개의 파일은 동기화되었지만, {count}개의 파일은 동기화되지 않았습니다. 자세한 내용은 동기화 로그를 확인하세요.",
	"Engram Sync: pulled {pulled}, but {count} local extras could not be deleted. Open the sync log for details.":
		"Engram 동기화: {pulled}개 가져왔지만, {count}개의 로컬 추가 파일은 삭제할 수 없습니다. 자세한 내용은 동기화 로그를 확인하세요.",
	"Engram Sync: pulled {pulled}, pushed {pushed}":
		"Engram 동기화: {pulled} 다운로드, {pushed} 업로드",
	"Engram Sync: pushed {count} files": "Engram 동기화: {count}개의 파일 전송 완료",
	"Engram Sync: pushed {pushed}": "Engram 동기화: {pushed} 푸시됨",
	'Engram Sync: renamed "{name}" (unsupported characters)':
		'Engram 동기화: "{name}" 이름 변경 (지원되지 않는 문자)',
	"Engram Sync: replaced remote with local ({pushed} uploaded)":
		"Engram 동기화: 원격 파일을 로컬 파일로 대체 ({pushed} 업로드됨)",
	'Engram Sync: sync state for "{name}" was unreadable — using the on-disk copy.':
		'Engram 동기화: "{name}"의 동기화 상태를 읽을 수 없음 - 디스크 복사본 사용.',
	"Engram Sync: {count} items on the server were kept because they may have changed on this device during the sync. Delete the ones you do not want.":
		"Engram 동기화: 서버에 {count}개의 항목이 보관되었습니다. 이는 동기화 과정에서 이 장치에서 변경되었을 수 있기 때문입니다. 원치 않는 항목은 삭제하세요.",
	"Engram Sync: {count} notes on the server could not be deleted. Run it again.":
		"Engram 동기화: 서버에 있는 {count} 노트 삭제에 실패했습니다. 다시 실행해 주세요.",
	"Engram Sync: {details}": "Engram 동기화: {details}",
	"Engram URL": "Engram URL",
	"Engram Vault Sync {version} is available. {link}.":
		"Engram Vault Sync {version}이 사용 가능합니다. {link}.",
	"Engram could not check where this file is on your disk, so it did not move or delete it.":
		"Engram에서 이 파일이 디스크의 어디에 있는지 확인할 수 없었으므로, 이동하거나 삭제하지 않았습니다.",
	"Engram found {count} files that were imported from outside your vault into the {folders} folder by a sync bug, now fixed.":
		"Engram에서 {folders} 폴더로 동기화 오류로 인해 외부에서 가져온 {count}개의 파일이 발견되었습니다. 이제 해당 오류는 수정되었습니다.",
	"Engram is the backend that powers sync and semantic search.":
		"Engram은 동기화 및 의미 검색 기능을 제공하는 백엔드입니다.",
	"Engram search": "Engram 검색",
	"Engram server changed — sign in again to continue.":
		"Engram 서버가 변경되었습니다. 계속하려면 다시 로그인하세요.",
	"Engram sync: checking...": "Engram 동기화: 확인 중...",
	"Engram sync: everything in sync": "Engram 동기화: 모든 내용이 동기화되었습니다",
	"Engram sync: live sync requires a plugin update — please update the Engram vault sync plugin.":
		"Engram 동기화: 실시간 동기화를 사용하려면 플러그인 업데이트가 필요합니다. Engram 보관함 동기화 플러그인을 업데이트하세요.",
	"Engram sync: pulling all from server...": "Engram 동기화: 서버에서 모든 내용 가져오는 중...",
	"Engram sync: server does not support reconciliation (update backend)":
		"Engram 동기화: 서버에서 조정 기능을 지원하지 않습니다 (백엔드 업데이트)",
	"Engram sync: sync failed": "Engram 동기화: 동기화 실패",
	"Engram sync: syncing...": "Engram 동기화: 동기화 중...",
	"Engram unreachable. Showing matches from this device only.":
		"Engram에 연결할 수 없습니다. 이 기기에서만 검색 결과를 보여줍니다.",
	"Engram's {document} update, effective {date}.":
		"Engram의 {document} 업데이트, 적용일자: {date}.",
	"Engram: account paused": "Engram: 계정 일시 중지됨",
	"Engram: checked a moment ago. Try again in a few seconds.":
		"Engram: 잠시 전에 확인했습니다. 몇 초 후에 다시 시도하세요.",
	"Engram: could not reach the server. We will keep checking automatically.":
		"Engram: 서버에 연결할 수 없습니다. 자동으로 계속 확인하겠습니다.",
	"Engram: disconnected. Open Engram settings to reconnect.":
		"Engram: 연결 해제됨. 다시 연결하려면 Engram 설정으로 이동하세요.",
	"Engram: error": "Engram: 오류",
	"Engram: finish setup": "Engram: 설정 완료",
	'Engram: frontmatter problem in "{name}"': 'Engram: "{name}"에 메타데이터 문제가 있습니다',
	"Engram: live": "Engram: 연결됨",
	"Engram: not connected": "Engram: 연결되지 않음",
	"Engram: offline": "Engram: 오프라인",
	"Engram: offline ({count} queued)": "Engram: 오프라인 ({count}개 대기 중)",
	"Engram: pending ({count})": "Engram: 대기 중 ({count})",
	"Engram: plan upgraded — syncing {count} attachments…":
		"Engram: 요금제 업그레이드 – {count}개의 첨부 파일을 동기화 중…",
	"Engram: plugin settings file was corrupted and could not be recovered. You may need to reconnect in settings.":
		"Engram: 플러그인 설정 파일이 손상되어 복구할 수 없습니다. 설정에서 다시 연결해야 할 수 있습니다.",
	"Engram: ready": "Engram: 준비 완료",
	"Engram: recovered plugin settings from a backup after a corrupted save.":
		"Engram: 저장 오류로 인해 설정 파일이 손상되었지만, 백업 파일에서 복구되었습니다.",
	"Engram: settings tab failed to render ({error})": "Engram: 설정 탭 로딩 실패 ({error})",
	"Engram: sign in again on this device. Engram now keeps your login in this device's secure storage instead of the synced plugin settings.":
		"Engram: 이 기기에서 다시 로그인하세요. Engram은 이제 동기화된 플러그인 설정 대신, 이 기기의 안전한 저장소에 로그인 정보를 보관합니다.",
	"Engram: sign-in failed ({error})": "Engram: 로그인 실패 ({error})",
	"Engram: signed out": "Engram: 로그아웃됨",
	"Engram: still checking your last sign-in. Try again in a few seconds.":
		"Engram: 마지막 로그인 정보를 확인 중입니다. 잠시 후 다시 시도해주세요.",
	"Engram: still refused by the server. We will keep checking automatically.":
		"Engram: 서버에서 여전히 거부되었습니다. 자동으로 계속 확인하겠습니다.",
	"Engram: sync conflict on {path} — your local edit was saved as {copy}":
		"Engram: {path}에서 동기화 충돌이 발생했습니다. 로컬 편집 내용은 {copy}으로 저장되었습니다",
	"Engram: sync failed. Open the sync log for details.":
		"Engram: 동기화 실패. 자세한 내용은 동기화 로그를 확인하세요.",
	"Engram: sync is not set up yet, so nothing in this vault will sync.":
		"Engram: 아직 동기화 설정이 완료되지 않았으므로 이 보관함의 내용은 동기화되지 않습니다.",
	"Engram: sync is paused. This edit was not synced. Choose a sync direction to resume.":
		"Engram: 동기화가 일시 중지되었습니다. 이 변경 사항은 동기화되지 않았습니다. 동기화 방향을 선택하여 다시 시작하세요.",
	"Engram: sync paused": "Engram: 동기화 일시 중지",
	"Engram: syncing": "Engram: 동기화 중",
	"Engram: syncing ({count})": "Engram: 동기화 중 ({count})",
	"Engram: the server accepts this device again. Sync is resuming.":
		"Engram: 서버가 이 장치를 다시 허용합니다. 동기화가 재개됩니다.",
	"Engram: the server answered for a different account, so sync is paused. Your sign-in was kept. To fix this, sign out and sign in again in Engram settings.":
		"Engram: 서버가 다른 계정으로 응답하여 동기화가 일시 중지되었습니다. 로그인 정보는 그대로 유지됩니다. 해결하려면 Engram 설정에서 로그아웃한 후 다시 로그인하세요.",
	'Engram: the server had a different version of {count} files. Your versions are in "{folder}".':
		'Engram: 서버에 {count} 파일의 다른 버전이 있습니다. 고객님의 버전은 "{folder}"에 있습니다.',
	'Engram: the server had a different version of {count} notes. Your versions are in "{folder}".':
		'Engram: 서버에 {count} 노트의 다른 버전이 있습니다. 고객님의 버전은 "{folder}"에 있습니다.',
	"Engram: the server sent a sign-in link that is not https, so it was not opened.":
		"Engram: 서버에서 전송된 로그인 링크가 https가 아니어서 열리지 않았습니다.",
	"Engram: this account is paused, so syncing is off. Your changes stay on this device. Contact {email} to get it restored.":
		"Engram: 이 계정은 일시 중지되어 동기화가 꺼져 있습니다. 변경 내용은 이 기기에만 저장됩니다. 복구를 원하시면 {email}에게 문의하세요.",
	"Engram: this plugin is too old to sync (needs {version} or newer). Update it to continue.":
		"Engram: 이 플러그인은 너무 오래되어 동기화할 수 없습니다 (최소 {version} 이상 필요). 계속하려면 업데이트하세요.",
	"Engram: this plugin is too old to sync. Update it to continue.":
		"Engram: 이 플러그인은 너무 오래되어 동기화할 수 없습니다. 계속하려면 업데이트하세요.",
	"Engram: this plugin is too old to sync. {versions}":
		"Engram: 이 플러그인은 너무 오래되어 동기화할 수 없습니다. {versions}",
	"Engram: this vault no longer exists on the server. Pick or create a vault to continue.":
		"Engram: 이 보관함은 더 이상 서버에 존재하지 않습니다. 계속하려면 보관함을 선택하거나 새로 만드세요.",
	"Engram: this version of Obsidian cannot store your sign-in securely, so it is saved in the vault's plugin settings. Update Obsidian to keep it out of the vault folder.":
		"Engram: Obsidian의 이 버전은 로그인 정보를 안전하게 저장할 수 없습니다. 따라서 보관함의 플러그인 설정에 저장됩니다. Obsidian을 업데이트하여 보관함 폴더에 저장되지 않도록 하세요.",
	"Engram: update required": "Engram: 업데이트 필요",
	"Engram: your login expired — open Engram settings to reconnect.":
		"Engram: 로그인 만료되었습니다. 다시 연결하려면 Engram 설정으로 이동하세요.",
	"Engram: your server address uses http://, so your sign-in token travels unencrypted over the internet. Change it to https:// in Engram settings.":
		"Engram: 서버 주소가 http://를 사용하는 경우, 인증 토큰이 암호화되지 않은 상태로 인터넷을 통해 전송됩니다. Engram 설정에서 https://로 변경하세요.",
	"Engram: your server or login changed, so the last sign-in was not used. Sign in again if you still need it.":
		"Engram: 서버 또는 로그인 정보가 변경되어, 마지막 로그인 정보가 사용되지 않았습니다. 필요한 경우 다시 로그인하세요.",
	"Engram: your server runs version {version}, which is too old for this plugin, so sync cannot connect. Update the server to {min} or newer.":
		"Engram: 서버가 버전 {version}을 실행 중인데, 이 플러그인은 이보다 최신 버전이 필요합니다. 서버를 {min} 이상으로 업데이트하세요.",
	"Engram: {count} attachments skipped. See Sync Center for why.":
		"Engram: {count}개의 첨부 파일이 건너뜬. 이유는 동기화 센터에서 확인하세요.",
	"Engram: {count} files failed to sync{detail} — open Sync Center":
		"Engram: {count}개의 파일 동기화 실패{detail} — 동기화 센터 열기",
	"Engram: {count} notes have frontmatter problems. Open Sync Center to fix.":
		"Engram: {count}개의 노트에 메타데이터 문제가 있습니다. 동기화 센터에서 수정하세요.",
	"Engram: ⚠ {count} sync errors": "Engram: ⚠ {count}개의 동기화 오류",
	"Enter a name for the new vault": "새 보관함 이름을 입력하세요",
	"Enter an API key first": "먼저 API 키를 입력하세요",
	Error: "오류",
	"Error: {error}": "오류: {error}",
	"Errors only": "오류만",
	"Everything is in sync": "모두 동기화 완료",
	"Failed to start device flow. Check your Engram URL and try again.":
		"장치 연결 시작에 실패했습니다. Engram URL을 확인하고 다시 시도하세요.",
	"Failed to switch vault: {error}": "보관함 전환 실패: {error}",
	"File exceeds the {limit} limit": "파일 크기가 {limit} 제한을 초과합니다",
	"File not found locally: {path}": "로컬에서 파일을 찾을 수 없습니다: {path}",
	"File too large for your plan.": "파일 크기가 구독 한도를 초과합니다.",
	"File type not accepted": "지원하지 않는 파일 형식입니다",
	"Files that will be deleted:": "삭제될 파일:",
	"Filter by folder…": "폴더로 필터링…",
	"Filter by tags…": "태그로 필터링…",
	"Finish setting up your account at app.engram.page to start syncing.":
		"동기화를 시작하려면 app.engram.page에서 계정 설정을 완료하세요.",
	"Finish sync setup": "동기화 설정 완료",
	"Finished with some errors. Open the sync log to see what failed.":
		"오류와 함께 완료되었습니다. 실패 원인을 보려면 동기화 로그를 확인하세요.",
	"First sync, this may take a moment.": "첫 번째 동기화, 잠시 시간이 걸릴 수 있습니다.",
	"Folder limit reached": "폴더 제한에 도달했습니다",
	"Folder limit reached. New empty folders stay on this device. Delete folders or upgrade.":
		"폴더 제한에 도달했습니다. 새 빈 폴더는 기기에 남아 있습니다. 폴더를 삭제하거나 업그레이드하세요.",
	"Folder limit reached. Notes and files in new folders stay on this device. Delete folders or upgrade.":
		"폴더 제한에 도달했습니다. 새 폴더의 노트와 파일은 기기에 남아 있습니다. 폴더를 삭제하거나 업그레이드하세요.",
	Free: "무료",
	"From {path}": "{path}에서 가져옴",
	"Frontmatter could not be parsed": "frontmatter 분석 실패",
	"Frontmatter isn't valid YAML.": "Frontmatter가 유효한 YAML 형식이 아닙니다.",
	'Frontmatter key "{key}" could not be parsed as YAML.':
		'Frontmatter 키 "{key}"을 YAML로 파싱할 수 없습니다.',
	"Frontmatter needs a fix": "Frontmatter 수정 필요",
	"Generate new code": "새 코드 생성",
	"Getting set up": "설정하기",
	"Getting started…": "시작합니다…",
	"GitHub Sponsors": "GitHub Sponsors",
	"How do you feel about Engram?": "Engram에 대해 어떻게 생각하시나요?",
	Idea: "아이디어",
	"If this plugin saves you time, consider supporting development.":
		"이 플러그인이 시간을 절약해 준다면, 개발을 지원해주세요.",
	Ignore: "무시",
	"Ignore patterns": "제외 패턴",
	"Ignored ({count})": "제외됨 ({count})",
	"Ignored {path} — won't sync until restored from Sync Center.":
		"{path}을 무시함 — 동기화 센터에서 복원할 때까지 동기화되지 않습니다.",
	"Imported from outside your vault": "보관함 외부에서 가져옴",
	Info: "정보",
	"Invalid API key": "잘못된 API 키입니다",
	"It's OK to email me about this": "이 문제에 대해 이메일로 문의하셔도 괜찮습니다",
	"Join our Discord": "저희 Discord에 참여하세요",
	Keyword: "키워드",
	"Last sync: {when}": "마지막 동기화: {when}",
	"Learn more": "자세히 알아보기",
	"License: {name}": "라이선스: {name}",
	"Limit reached. Upgrade to continue.":
		"제한에 도달했습니다. 업그레이드를 통해 계속 사용하세요.",
	"Link Claude, Cursor, ChatGPT, or any MCP app so it can read and write your notes. ":
		"Claude, Cursor, ChatGPT 또는 다른 MCP 앱을 연결하여 노트 읽기 및 쓰기를 가능하게 합니다 ",
	"Link Obsidian to Engram": "Obsidian을 Engram에 연결합니다",
	"Live sync did not connect in time. Try again in a moment.":
		"실시간 동기화 연결이 제시간에 이루어지지 않았습니다. 잠시 후 다시 시도하세요.",
	"Live sync was refused for this account, so the comparison can't run. Check your plan or update the plugin.":
		"이 계정의 실시간 동기화는 거부되었으므로 비교 작업을 수행할 수 없습니다. 요금제를 확인하거나 플러그인을 업데이트하세요.",
	"Loading vaults…": "보관함 로딩 중…",
	"Love it": "매우 만족",
	"Make new vault": "새 보관함 만들기",
	"Manage account": "계정 관리",
	"Minimum severity that ships while diagnostics are on. Higher levels send fewer lines. Default: Warnings and errors.":
		"진단 기능이 활성화된 상태에서 기본적으로 표시되는 심각도 수준입니다. 높은 수준일수록 전송되는 정보가 줄어듭니다. 기본값: 경고 및 오류.",
	"Missing on the server": "서버에서 찾을 수 없음",
	"Name already taken": "이름이 이미 사용되었습니다",
	"Needs attention ({count})": "확인 필요 ({count})",
	"Network unavailable": "네트워크 연결 안됨",
	"New files here are not uploaded: only tools use this folder name. Files already synced keep syncing.":
		"여기의 새 파일은 업로드되지 않습니다: 이 폴더 이름은 도구에서만 사용합니다. 이미 동기화된 파일은 계속 동기화됩니다.",
	"New files here are not uploaded: {file} shows that a tool made this folder. Files already synced keep syncing.":
		"여기의 새 파일은 업로드되지 않습니다: {file}은 이 폴더가 도구에 의해 생성되었음을 나타냅니다. 이미 동기화된 파일은 계속 동기화됩니다.",
	"New here? Watch the setup video": "처음이신가요? 설정 안내 영상을 보세요",
	"New vault": "새 보관함",
	"No activity yet. Push or pull to see entries here.":
		"아직 활동 없음. 항목을 보려면 동기화 또는 업데이트를 진행하세요.",
	"No files ignored. Use the ignore button on a failure row to stop syncing it.":
		"무시된 파일이 없습니다. 실패한 항목에 대해 동기화를 중단하려면 무시 버튼을 사용하세요.",
	"No other vaults available.": "다른 보관함이 없습니다.",
	"No results found": "결과 없음",
	"No source path for this result": "이 결과에 대한 원본 경로가 없습니다",
	"No sync activity this session.": "이번 세션 동안 동기화 활동이 없습니다.",
	"No vault is selected. Pick a vault in Engram settings.":
		"보관함이 선택되지 않았습니다. Engram 설정에서 보관함을 선택하세요.",
	"No vaults found — first sync will create one":
		"보관함이 없습니다 — 첫 동기화 시 하나가 생성됩니다",
	"Not approved yet. Approve the link in your browser, then check again.":
		"아직 승인되지 않았습니다. 브라우저에서 링크를 승인한 후 다시 확인해주세요.",
	"Not configured": "설정되지 않음",
	"Not connected yet. Click to open settings and link this vault.":
		"아직 연결되지 않았습니다. 설정을 클릭하여 연결하고 이 보관함을 링크하세요.",
	"Not connected. Enter your Engram server URL below to start syncing.":
		"연결되지 않았습니다. 동기화를 시작하려면 Engram 서버 URL을 아래에 입력하세요.",
	"Not now": "지금은 안 함",
	"Not signed in, or the session expired. Sign in again in Engram settings.":
		"로그인하지 않았거나, 세션이 만료되었습니다. Engram 설정에서 다시 로그인하세요.",
	"Not signed in. Click to open settings and reconnect.":
		"아직 로그인하지 않았습니다. 설정을 클릭하여 다시 연결하세요.",
	"Not synced on your plan ({count})": "구독 플랜에 포함되지 않아 동기화되지 않음 ({count})",
	"Not syncing: this account is paused. Contact {email}.":
		"동기화 중지: 이 계정은 일시 중지되었습니다. {email}에게 문의하세요.",
	"Not syncing: this plugin version is too old (needs {version} or newer). Click to update.":
		"동기화 중지: 이 플러그인 버전이 너무 낮습니다 (최소 {version} 이상 필요). 업데이트하려면 클릭하세요.",
	"Not syncing: this plugin version is too old. Click to update.":
		"동기화 중지: 이 플러그인 버전이 너무 낮습니다. 업데이트하려면 클릭하세요.",
	"Note couldn't be processed": "노트 처리 실패",
	"Note limit reached. Upgrade to keep adding notes.":
		"노트 제한에 도달했습니다. 더 많은 노트를 추가하려면 업그레이드하세요.",
	"Note not synced locally": "노트가 로컬에 동기화되지 않았습니다",
	"Notes on this device": "이 기기의 노트",
	"Notes stored": "저장된 노트",
	"Nothing in this vault syncs until you choose how to merge it with the server.":
		"이 보관함의 내용은 서버와 병합하는 방법을 선택할 때까지 동기화되지 않습니다.",
	"Nothing is deleted.": "삭제되는 항목은 없습니다.",
	"Nothing needs your attention. 🎉": "특별한 조치가 필요 없습니다. 🎉",
	"Nothing to sync yet — this vault is empty on both sides. Start syncing and everything you write appears on your other devices.":
		"아직 동기화할 내용이 없습니다. 이 보관함은 양쪽 모두 비어 있습니다. 동기화를 시작하면 작성하는 모든 내용이 다른 기기에 표시됩니다.",
	"Nothing to sync yet: every file here is on your ignore list. Start syncing and everything you write appears on your other devices.":
		"아직 동기화할 내용이 없습니다: 여기의 모든 파일은 제외 목록에 있습니다. 동기화를 시작하면 작성하신 모든 내용이 다른 기기에 표시됩니다.",
	"Nothing was deleted: another sync is still running. Try again when it finishes.":
		"삭제된 항목 없음: 다른 동기화가 진행 중입니다. 완료되면 다시 시도하세요.",
	"Nothing was deleted: the full list of notes could not be read from the server. Try again.":
		"삭제된 항목 없음: 서버에서 노트 목록을 읽을 수 없습니다. 다시 시도하세요.",
	"Nothing will be deleted.": "삭제되는 항목은 없습니다.",
	"Nothing will be removed from this device.": "이 기기에서 파일은 삭제되지 않습니다.",
	"Only part of the vault was pulled: the full list could not be read from the server. Try again.":
		"보관함의 일부만 동기화되었습니다. 서버에서 전체 목록을 읽을 수 없었습니다. 다시 시도해 주세요.",
	Open: "열기",
	"Open Connection": "연결 열기",
	"Open Engram": "Engram 열기",
	"Open Engram settings": "Engram 설정 열기",
	"Open Engram to check your vault and confirm everything synced.":
		"Engram을 열어 보관함 상태를 확인하고 동기화가 완료되었는지 확인하세요.",
	"Open connection tab": "연결 탭 열기",
	"Open note": "노트 열기",
	"Open search sidebar": "검색 사이드바 열기",
	"Open sync center": "동기화 센터 열기",
	"Open sync setup": "동기화 설정 열기",
	"Open the file to resolve the conflict, then sync again.":
		"충돌을 해결할 파일을 열고 다시 동기화합니다.",
	"Opens your browser to sign in, or create an account if you don't have one yet, then links this vault.":
		"브라우저를 열어 로그인하거나, 계정이 없다면 새로 만들고, 이 보관함을 연결합니다.",
	"Or authenticate with a token instead of signing in.": "또는 토큰을 사용하여 인증합니다.",
	"Paths to skip (one per line). Folder patterns end with /. Built-in: {configDir}/, .trash/, .git/":
		"건너뛸 경로 (한 줄에 하나). 폴더 패턴은 /로 끝납니다. 내장: {configDir}/, .trash/, .git/",
	"Pick a vault": "보관함 선택",
	"Pick a vault (previous: '{name}' not found)": "보관함 선택 (이전: '{name}'을 찾을 수 없음)",
	"Pick a vault (previous: id {id} not found)": "보관함 선택 (이전: ID {id}을 찾을 수 없음)",
	"Pick a vault to sync with. We will recalculate the sync preview after you choose.":
		"동기화할 보관함을 선택하세요. 선택 후 동기화 미리보기를 다시 계산합니다.",
	"Plan usage": "사용량 확인",
	Plans: "요금제",
	"Privacy Policy": "개인정보 처리방침",
	Pro: "Pro",
	"Pull all aborted: another sync is running. Try again when it finishes.":
		"다운로드 중단: 다른 동기화가 진행 중입니다. 완료되면 다시 시도하세요.",
	"Pull all failed: {error}": "모든 항목 가져오기 실패: {error}",
	"Pull all from server (force overwrite)": "서버에서 모든 내용 가져오기 (강제 덮어쓰기)",
	Pulled: "풀됨",
	"Push entire vault": "전체 보관함 동기화",
	Pushed: "푸시됨",
	"Python virtual environment": "Python 가상 환경",
	"Read it": "확인해 보세요",
	"Real-time sync": "실시간 동기화",
	"Reconnect your account to resume syncing.": "계정을 다시 연결하면 동기화를 이어갑니다.",
	Refresh: "새로 고침",
	"Remote vault": "원격 보관함",
	"Remove tag {tag}": "태그 {tag} 삭제",
	"Replacing the remote stopped early: the ignore list changed during sync. Some remote notes were not removed; run it again.":
		"원격 보관함 업데이트가 조기에 중단되었습니다. 동기화 중 제외 목록이 변경되었기 때문입니다. 일부 원격 노트가 삭제되지 않았으므로 다시 실행해 주세요.",
	"Report an issue": "문제 신고",
	"Report an issue on GitHub": "GitHub에서 문제 보고",
	"Request failed ({status})": "요청 실패 ({status})",
	Restore: "복원",
	"Restored {path} — will sync on next push.": "{path} 복원 완료 – 다음 동기화 시 적용됩니다.",
	"Retry all now": "지금 모두 다시 시도",
	"Retrying automatically ({count})": "자동 재시도 ({count})",
	"Review and accept": "확인 후 수락",
	"Run in background": "백그라운드에서 실행",
	"Run your own Engram server": "자체 Engram 서버 실행",
	"Safe choice: combines both sides, nothing is deleted.":
		"안전한 선택: 양쪽을 모두 사용하며, 삭제되는 항목은 없습니다.",
	Save: "저장",
	"Search across all vaults at once": "모든 보관함에서 한 번에 검색",
	"Search all your notes": "모든 노트 검색",
	"Search failed — check connection": "검색 실패 – 연결 상태 확인",
	"Search settings": "검색 설정",
	"Search your vault…": "보관함에서 검색…",
	"See full pricing": "가격 정보 보기",
	"See the AI setup guide": "AI 설정 가이드 보기",
	"Select which vault this plugin syncs with.": "이 플러그인이 동기화할 보관함을 선택하세요.",
	"Self-hosted": "자체 호스팅",
	Semantic: "의미 검색",
	"Semantic search": "의미 검색",
	Send: "보내기",
	"Send debug logs. Note content stays private.": "디버그 로그 전송. 노트 내용은 비공개입니다.",
	"Send detailed sync, vault, and connection activity to the server for troubleshooting, with distributed tracing on requests. Metadata only, never note content. Turns itself off after 24 hours.":
		"문제 해결을 위해 상세한 동기화, 보관함, 연결 정보를 서버로 전송합니다. 요청에 대한 분산 추적 기능이 포함됩니다. 메타데이터만 전송하며, 노트 내용은 전송하지 않습니다. 24시간 후 자동으로 꺼집니다.",
	"Send feedback": "피드백 보내기",
	"Sending…": "보내는 중…",
	"Server error": "서버 오류",
	"Server error ({status}) — check Engram logs":
		"서버 오류 ({status}) — Engram 로그를 확인하세요",
	"Server unreachable — changes will sync when connected":
		"서버 연결 안됨 — 연결되면 변경 사항이 동기화됩니다",
	"Set up sync for this vault": "이 보관함의 동기화를 설정합니다",
	"Setup is not finished — nothing will sync until you choose a sync direction. Click to finish.":
		"설정이 완료되지 않았습니다. 동기화 방향을 선택할 때까지 아무 것도 동기화되지 않습니다. 완료하려면 클릭하세요.",
	"Show files ({count}) ▾": "파일 표시 ({count}) ▾",
	"Show sync log": "동기화 로그 보기",
	"Showing {count} entries": "{count}개의 항목을 표시합니다",
	"Sign in": "로그인",
	"Sign in (or enter your server URL and key) on the connection tab, then run your first sync.":
		"연결 탭 열기",
	"Sign in or create an account": "로그인 또는 계정 생성",
	"Sign out": "로그아웃",
	"Sign-in expired": "로그인 만료",
	"Sign-in required to load vaults": "보관함을 로드하려면 로그인 필요합니다",
	"Signed in as {email}": "{email}으로 로그인됨",
	"Skip new files": "새 파일 건너뛰기",
	Skipped: "건너뜀",
	"Some may be originals that were moved there. Open the folder to check them and move any back where they belong. Engram will not change them.":
		"일부는 이동된 원본 파일일 수 있습니다. 폴더를 열어 확인하고, 필요한 파일을 원래 위치로 옮기세요. Engram은 파일을 변경하지 않습니다.",
	"Source: {link}": "출처: {link}",
	"Start syncing": "동기화 시작",
	Starter: "Starter",
	"Starting...": "시작 중...",
	Stats: "통계",
	"Support development": "개발 지원",
	"Switch to sign in": "로그인으로 전환",
	"Switch vault": "보관함 변경",
	"Switched to {mode}.": "{mode}으로 전환했습니다.",
	Sync: "동기화",
	"Sync anyway": "그래도 동기화",
	"Sync complete": "동기화 완료",
	"Sync failed": "동기화 실패",
	"Sync in progress...": "동기화 진행 중...",
	"Sync log": "동기화 기록",
	"Sync now": "지금 동기화",
	"Sync paused — click to choose a sync direction":
		"동기화 중지됨 — 동기화 방향을 선택하려면 클릭하세요",
	"Sync preview": "동기화 미리보기",
	"Sync server": "동기화 서버",
	"Sync these now": "지금 동기화",
	"Sync...": "동기화 중...",
	"Synced. Some attachments were skipped (see below).":
		"동기화 완료. 일부 첨부 파일은 건너뜬 (아래 내용 참조).",
	"Syncing attachments": "첨부 파일 동기화 중",
	"Syncing your vault": "보관함 동기화 중",
	"Syncing...": "동기화 중...",
	"Syncing…": "동기화 중…",
	"Tell us anything": "자유롭게 의견을 말씀해주세요",
	"Temporary errors. These clear themselves once the server recovers.":
		"일시적인 오류입니다. 서버가 정상화되면 자동으로 해결됩니다.",
	"Terms of Service": "서비스 약관",
	"Thanks, we read every message.": "감사합니다. 모든 메시지를 확인합니다.",
	"That does not look like a complete server address. Include the scheme, for example http://127.0.0.1:4000":
		"서버 주소가 올바르지 않습니다. 스키마를 포함해주세요. 예: http://127.0.0.1:4000",
	"That does not look like an Engram API key (expected {prefix}…).":
		"이것은 Engram API 키처럼 보이지 않습니다 (예상 값: {prefix}…).",
	"The Engram server no longer accepts this plugin version (it needs {version} or newer), so notes are not being sent or received. Changes made on this device stay here until you update.":
		"Engram 서버는 더 이상 이 플러그인 버전을 지원하지 않습니다 (최소 {version} 이상 필요). 따라서 노트가 전송되거나 수신되지 않습니다. 이 장치에서 변경한 내용은 업데이트할 때까지 여기에 보관됩니다.",
	"The Engram server no longer accepts this plugin version, so notes are not being sent or received. Changes made on this device stay here until you update.":
		"Engram 서버는 더 이상 이 플러그인 버전을 지원하지 않습니다. 따라서 노트가 전송되거나 수신되지 않습니다. 이 장치에서 변경한 내용은 업데이트할 때까지 여기에 보관됩니다.",
	"The Engram server no longer accepts this plugin version. {versions} Changes made on this device stay here until you update.":
		"Engram 서버는 더 이상 이 플러그인 버전을 지원하지 않습니다. {versions} 이 장치에서 변경한 내용은 업데이트할 때까지 여기에서 유지됩니다.",
	"The download failed. Edits to this file stay on this device until it works.":
		"다운로드에 실패했습니다. 이 파일의 수정 사항은 문제가 해결될 때까지 이 장치에만 저장됩니다.",
	"The file is over the server's size limit. Compress or split it, then it will sync.":
		"파일 크기가 서버 제한을 초과합니다. 압축하거나 분할한 후 동기화됩니다.",
	"The file is too large for the server.": "파일 크기가 서버 용량을 초과합니다.",
	"The note synced, but its frontmatter could not be fully parsed. Open it to fix the highlighted line.":
		"노트는 동기화되었지만, frontmatter를 완전히 분석하지 못했습니다. 강조 표시된 줄을 수정하려면 파일을 엽니다.",
	"The server couldn't process this note. Check its contents, then edit and save to try again.":
		"서버에서 이 노트를 처리할 수 없습니다. 내용을 확인한 후 편집하고 저장하여 다시 시도해 주세요.",
	"The server does not accept this type of file. It will retry if the file changes.":
		"서버에서 해당 파일 형식을 받지 않습니다. 파일이 변경되면 다시 시도합니다.",
	"The server lost this file's stored content and will try to restore it. Nothing on this device was changed.":
		"서버에서 해당 파일의 내용이 삭제되었으며, 복구를 시도합니다. 이 장치에는 변경 사항이 없습니다.",
	"The server took too long to respond. Try again.":
		"서버 응답 시간이 너무 오래 걸렸습니다. 다시 시도해 주세요.",
	"The sync stopped because you switched to another vault. Run it again if you still want it.":
		"동기화가 중단되었습니다. 다른 보관함으로 전환했기 때문입니다. 원하시면 다시 실행하세요.",
	"The vault changed while loading. Close this and try again.":
		"로드 중 보관함이 변경되었습니다. 닫고 다시 시도하세요.",
	"These files are fine. Each card below says why they did not sync.":
		"이 파일들은 문제가 없습니다. 아래 각 항목에서 동기화되지 않은 이유를 확인하세요.",
	"These files are in new folders. They stay on this device and sync once there is room. Delete folders or upgrade.":
		"이 파일들은 새 폴더에 있습니다. 기기에 남아 있으며, 공간이 생기면 동기화됩니다. 폴더를 삭제하거나 업그레이드하세요.",
	"They came from:": "다음 위치에서 가져옴:",
	"This account is paused, so notes are not being sent or received. Changes made on this device stay here. Contact {email} to get it restored. Syncing resumes by itself once it is.":
		"이 계정은 일시 중지되어 노트를 보내거나 받을 수 없습니다. 이 기기에서 변경한 내용은 여기에만 저장됩니다. 복구를 원하시면 {email}에게 문의하세요. 계정이 복구되면 자동으로 동기화가 재개됩니다.",
	"This account was deleted. Contact support if that is wrong.":
		"이 계정이 삭제되었습니다. 오류인 경우 지원팀에 문의하세요.",
	"This address uses http://, so your sign-in token travels unencrypted. Only use it on a network you trust, or switch to https://.":
		"이 주소는 http://를 사용하므로, 인증 토큰이 암호화되지 않은 상태로 전송됩니다. 신뢰할 수 있는 네트워크에서만 사용하거나 https://로 변경하세요.",
	"This cannot be undone.": "이 작업은 되돌릴 수 없습니다.",
	"This code expired before the link finished. Generate a new code to try again.":
		"이 코드는 링크 완료 전에 만료되었습니다. 다시 시도하려면 새 코드를 생성하세요.",
	"This device blocks the storage Engram needs to sync. On iPhone and iPad, Lockdown Mode does this: turn it off for Obsidian, then restart Obsidian.":
		"이 장치는 Engram의 동기화에 필요한 저장 공간을 차단합니다. iPhone 및 iPad의 경우, Lockdown Mode가 이 기능을 수행합니다. Lockdown Mode를 끄고 Obsidian을 재시동하세요.",
	"This device's vault is empty. Download {what} from the server?":
		"이 기기의 보관함이 비어 있습니다. 서버에서 {what}을 다운로드하시겠습니까?",
	"This file is outside your vault, so Engram did not rename it. Rename it to {path} yourself and it will sync again.":
		"이 파일은 보관함 밖에 위치하여 Engram에서 이름을 변경하지 않았습니다. 직접 {path}로 이름을 변경하면 다시 동기화됩니다.",
	"This file type isn't accepted by this server.": "이 파일 형식은 서버에서 지원하지 않습니다.",
	"This note could not be processed and was skipped.":
		"이 노트를 처리할 수 없었으며, 건너뜁니다.",
	"This note differs from the one on the server, and saving a copy of your version failed. Nothing was overwritten. Free up some space or shorten the note's name, then sync again.":
		"이 노트는 서버에 있는 것과 다릅니다. 귀하의 버전 복사본 저장이 실패했습니다. 데이터는 덮어쓰여지지 않았습니다. 저장 공간을 확보하거나 노트 이름을 줄인 후 다시 동기화하십시오.",
	"This server is self-hosted, so feedback is not collected here. ":
		"이 서버는 자체 호스팅 서버이므로, 피드백은 이곳에서 수집되지 않습니다. ",
	"This server isn't accepting this attachment for your account.":
		"이 서버는 귀하의 계정에 이 첨부 파일을 허용하지 않습니다.",
	"This vault": "이 보관함",
	"This vault is empty on the server. Upload your {what}?":
		"이 보관함은 서버에 비어 있습니다. {what}을 업로드하시겠습니까?",
	"Too large for the server": "서버 용량 초과",
	"Too many connected Obsidian vaults. Disconnect one or upgrade.":
		"연결된 Obsidian 보관함이 너무 많습니다. 하나를 연결 해제하거나 업그레이드하세요.",
	"Too many requests. Wait a moment and try again.":
		"요청이 너무 많습니다. 잠시 기다린 후 다시 시도해 주세요.",
	"Type {keyword} to confirm:": "확인을 위해 {keyword}을 입력하세요:",
	"Unknown error": "알 수 없는 오류",
	"Unlimited AI searches": "AI 검색 제한 없음",
	"Unlimited vaults": "보관함 제한 없음",
	"Unresolved conflict": "충돌 해결 불가",
	Untitled: "제목 없음",
	Update: "업데이트",
	"Update in settings": "설정에서 업데이트",
	"Update required, not syncing": "업데이트 필요, 동기화 중지",
	"Update required: Engram is not syncing": "업데이트 필요: Engram이(가) 동기화되지 않음",
	Upgrade: "업그레이드",
	"Upload everything": "모두 업로드",
	"Upload local files without downloading the remote":
		"원격 파일을 다운로드하지 않고 로컬 파일을 업로드합니다",
	"Upload {count} files from this vault": "이 보관함에서 {count}개의 파일을 업로드합니다",
	Uploading: "업로드 중",
	"Uploading {count}.": "업로드 중 {count}.",
	"Uploads {up}, downloads {down}.": "업로드 {up}, 다운로드 {down}.",
	"Use https:// for this server. Plain http:// would send your sign-in token unencrypted over the internet, so it is only allowed for localhost and private network addresses.":
		"이 서버는 https://를 사용해야 합니다. 일반적인 http://는 로그인 토큰을 암호화하지 않고 인터넷으로 전송하므로, 로컬 호스트 및 사설 네트워크 주소에서만 허용됩니다.",
	"Using API key": "API 키 사용 중",
	Vault: "보관함",
	"Vault ID: {id}": "보관함 ID: {id}",
	"Vault limit reached. Upgrade for more vaults.":
		"보관함 제한에 도달했습니다. 더 많은 보관함을 사용하려면 업그레이드하세요.",
	"Vault name": "보관함 이름",
	"Vault selection": "보관함 선택",
	"Vendored dependencies": "포함된 종속성",
	"Version: {version}": "버전: {version}",
	"Waiting for authorization — connected, this will complete instantly.":
		"인증 대기 중 – 연결됨, 즉시 완료됩니다.",
	"Waiting for authorization — no live connection, checking every 30s.":
		"인증 대기 중 – 연결 없음, 30초마다 확인합니다.",
	"Warnings and errors (default)": "경고 및 오류 (기본값)",
	"WebSocket connected — live sync active": "WebSocket 연결됨 — 실시간 동기화 활성화됨",
	"What Engram does, and how to connect your vault, start to finish.":
		"Engram이 무엇을 하는지, 그리고 보관함을 연결하는 방법을 처음부터 끝까지 알려드립니다.",
	"What kind of feedback?": "어떤 종류의 피드백인가요?",
	"What's working, what's frustrating, what do you wish Engram did?":
		"어떤 점이 잘 되고, 어떤 점이 답답하며, Engram가 무엇을 해주기를 바라시나요?",
	'When a sync replaces a note with a different version from the server, your version is saved in the folder "{folder}" at the top of your vault. Engram never syncs that folder, and you can delete it when you no longer need it. Move a file out of it to sync it as a new note.':
		'동기화 과정에서 서버의 다른 버전으로 노트가 대체되면, 사용자의 버전은 보관함 최상위 폴더 "{folder}"에 저장됩니다. Engram은 해당 폴더를 동기화하지 않으며, 필요 없으면 삭제할 수 있습니다. 파일을 해당 폴더에서 이동하면 새로운 노트로 동기화됩니다.',
	"Where this vault syncs to. Each backend keeps its own sign-in.":
		"이 보관함이 동기화되는 위치입니다. 각 백엔드는 자체 로그인 정보를 사용합니다.",
	"Will download {count} files.": "{count}개의 파일을 다운로드합니다.",
	"Will upload {count} files.": "{count}개의 파일을 업로드합니다.",
	"You are about to:": "다음 작업을 수행합니다:",
	"You are now pointing at a different cloud vault": "현재 다른 클라우드 보관함을 사용 중입니다",
	"You can close this and the sync keeps running in the background.":
		"이 창을 닫아도 동기화는 백그라운드에서 계속됩니다.",
	"You have {current}. Update to {target} or newer to keep syncing.":
		"{current}이 있습니다. 동기화를 계속하려면 {target} 이상으로 업데이트하세요.",
	"You've used all the attachment storage on your plan. Upgrade for more.":
		"플랜에서 제공하는 첨부 파일 저장 공간을 모두 사용하셨습니다. 더 많은 저장 공간을 원하시면 업그레이드하세요.",
	"Your code:": "코드:",
	"Your feedback": "사용자 의견",
	"Your files were uploaded, but nothing was deleted on the server because its full list could not be read. Run it again.":
		"파일은 업로드되었지만, 서버에서 노트 목록을 읽을 수 없으므로 삭제된 항목은 없습니다. 다시 실행하세요.",
	"Your login expired. Sign in again in Engram settings to continue.":
		"로그인 세션이 만료되었습니다. Engram 설정에서 다시 로그인하여 계속하세요.",
	"Your plan's file limit is {limit}. Compress or split the file, then it will sync.":
		"계획의 파일 제한은 {limit}입니다. 파일을 압축하거나 분할한 후 동기화됩니다.",
	"Your vault shares {percent} of its data with Engram":
		"귀하의 보관함 데이터 중 {percent}이 Engram과 동기화됩니다",
	attachments: "첨부 파일",
	exact: "정확히",
	files: "파일",
	folders: "폴더",
	"match strength: {pct}%": "일치 강도: {pct}%",
	"matches meaning. Finds notes that never use the words you typed.":
		"의미를 기반으로 검색합니다. 입력하신 단어를 사용하지 않는 노트도 찾습니다.",
	"matches words and meaning together, plus this device. Widest results.":
		"단어와 의미를 함께 검색하며, 이 기기에서만 검색합니다. 가장 광범위한 검색 결과를 제공합니다.",
	"matches your words and their other forms — 'run' finds 'running' — plus this device.":
		"입력하신 단어와 관련된 다른 형태의 단어를 찾습니다. 예를 들어 'run'을 검색하면 'running'도 찾습니다. 또한 이 기기에서만 검색합니다.",
	meaning: "의미",
	"meaning + exact": "의미 + 정확히 일치",
	"not linked": "연결되지 않음",
	notes: "노트",
	"setup guide": "2. Engram에 보관함 연결하기",
	"sync is paused": "동기화 일시 중지됨",
	"syncing now": "현재 동기화 중",
	unknown: "알 수 없음",
	"waiting for a connection": "연결 대기 중",
	"waiting for a plugin update": "플러그인 업데이트를 기다 중입니다",
	"waiting to retry": "재시도 대기 중",
	"{count} attachments": "{count}개의 첨부 파일",
	"{count} attachments skipped. See Sync Center.":
		"{count}개의 첨부 파일이 건너뜬되었습니다. 동기화 센터에서 확인하세요.",
	"{count} attachments will be skipped: this server only accepts text files.":
		"{count}개의 첨부 파일은 건너뜁니다: 이 서버는 텍스트 파일만 허용합니다.",
	"{count} attempts": "{count}회 시도",
	"{count} conflicts need resolution": "{count}개의 충돌이 해결되어야 합니다",
	"{count} conflicts to resolve.": "해결해야 할 충돌이 {count}개 있습니다.",
	"{count} diverged": "{count}개 항목이 다름",
	'{count} failed. Run "{command}" for details.':
		'{count}건 실패했습니다. 자세한 내용은 "{command}"을 확인하세요.',
	"{count} files": "{count} 개의 파일",
	"{count} files already up to date": "{count} 파일은 이미 최신 상태입니다",
	"{count} files are outside your vault, so Engram did not rename them. See the Sync Center.":
		"{count}개의 파일은 보관함 밖에 있으므로, Engram에서 이름을 변경하지 않았습니다. 동기화 센터를 확인하세요.",
	"{count} files are outside your vault, so they stay on this device and no longer sync. You can restore them in the Sync Center.":
		"{count}개의 파일은 보관함 밖에 있으므로, 이 장치에만 저장되며 더 이상 동기화되지 않습니다. 동기화 센터에서 복원할 수 있습니다.",
	"{count} files could not be placed here: this device already has files with the same names, apart from upper and lower case letters. See the Sync Center.":
		"{count}개의 파일은 이곳에 저장할 수 없습니다. 이 장치에는 이미 동일한 이름의 파일이 존재합니다 (대소문자 구분). 동기화 센터를 확인하세요.",
	"{count} files not included in your plan": "{count} 파일은 구독 플랜에 포함되지 않습니다",
	"{count} files queued": "{count}개의 파일 대기 중",
	"{count} ignored": "{count}개 제외됨",
	"{count} missing on server": "서버에 {count}이 없습니다",
	"{count} need attention": "{count} 건 확인이 필요합니다",
	"{count} notes": "{count}개의 노트",
	"{count} only on server": "{count}이(가) 서버에만 있습니다",
	"{count} queued — {reason}": "{count}개 대기 중 — {reason}",
	"{count} retrying": "{count} 재시도 중",
	"{desc} — should not be synced": "{desc} — 동기화 대상이 아닙니다",
	"{first} and {second}": "{first} 및 {second}",
	"{formatted} per day": "{formatted}개/일",
	"{label} ({count} queued)": "{label} ({count}개 대기 중)",
	"{n} of 5": "5개 중 {n}개",
	"{path} is outside your vault, so it stays on this device and no longer syncs. You can restore it in the Sync Center.":
		"{path}은 보관함 밖에 위치하므로, 이 장치에 남아 동기화되지 않습니다. 동기화 센터에서 복원할 수 있습니다.",
	"▶ Watch on YouTube": "▶ 유튜브에서 보기",
	"⚙️ Advanced": "⚙️ 고급 설정",
	"⚠ Detected: {label}/ ({formatted} files)": "⚠ 감지됨: {label}개 ({formatted} 파일)",
	"✓ Engram server reachable (v{version})": "✓ Engram 서버 연결됨 (v{version})",
	"✓ {count} synced": "✓ {count}개 동기화 완료",
	"✕ {count} failed": "✕ {count} 실패",
	"✗ couldn't reach a server at this URL": "✗ 해당 URL의 서버에 연결할 수 없습니다",
	"✗ server responded but isn't an Engram server":
		"✗ 서버 응답은 받았지만, Engram 서버가 아닙니다",
	"⤳ {count} skipped": "⤳ {count} 건 건너뜀",
	"👋 Welcome": "👋 안녕하세요",
	"💬 Feedback": "💬 피드백",
	"🔄 Sync Center": "🔄 동기화 센터",
	"🔌 Connection": "🔌 연결",
};

export default ko;
