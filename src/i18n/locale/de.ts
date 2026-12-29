import type { Dict } from "..";

// Deutsch
const de: Dict = {
	" (default)": " (Standard)",
	"({count} errors)": { one: "({count} Fehler)", other: "({count} Fehler)" },
	"...": "...",
	'... "{name}" ...': '... "{name}" ...',
	"1 vault, 2 devices": "1 Vault, 2 Geräte",
	"1. Make an account": "1. Erstelle ein Konto",
	"10 GB attachments": "10 GB Anhänge",
	"10 vaults, unlimited devices": "10 Vaults, unbegrenzte Geräte",
	"2. Connect your vault to Engram": "2. Verbinde deinen Vault mit Engram",
	"3. Connect your AI": "3. Verbinde deine KI",
	"50 GB attachments": "50 GB Anhänge",
	"A browser window has opened. Sign in and enter this code to link your vault.":
		"Ein Browserfenster wurde geöffnet. Melde dich an und gib diesen Code ein, um dein Vault zu verknüpfen.",
	"A folder named {path} already exists on the server, so this folder's notes were moved into it":
		"Ein Ordner mit dem Namen {path} existiert bereits auf dem Server, daher wurden die Notizen dieses Ordners dorthin verschoben",
	"A frontmatter key could not be parsed as YAML.":
		"Ein Frontmatter-Schlüssel konnte nicht als YAML geparst werden.",
	"A note with that name already exists: {path}":
		"Eine Notiz mit diesem Namen existiert bereits: {path}",
	"A temporary server problem — retrying automatically.":
		"Ein vorübergehendes Serverproblem – wird automatisch erneut versucht.",
	"A tool made this folder. It syncs because you chose to sync it.":
		"Ein Tool hat diesen Ordner erstellt. Er wird synchronisiert, weil du dies gewählt hast.",
	"AI / MCP setup guide": "Anleitung zur AI / MCP-Einrichtung",
	"AI searches": "KI-Suchen",
	"API key": "API-Schlüssel",
	"API key access is turned off for this account. Sign in with your Engram account instead.":
		"Der API-Schlüsselzugriff ist für dieses Konto deaktiviert. Melde dich stattdessen mit deinem Engram-Konto an.",
	About: "Über",
	"Accept it to keep syncing.": "Akzeptiere es, um die Synchronisierung fortzusetzen.",
	"Access token": "Zugriffstoken",
	"Account paused: Engram is not syncing": "Konto pausiert: Engram wird nicht synchronisiert",
	"Account setup incomplete.": "Kontoeinrichtung nicht abgeschlossen.",
	"Account suspended. Contact support.": "Konto gesperrt. Kontaktiere den Support.",
	"Activity ({count})": "Aktivität ({count})",
	"Add to ignores": "Zu den Ignorier-Mustern hinzufügen",
	"Added {pattern} to ignore patterns": "{pattern} zu den Ignorier-Mustern hinzugefügt",
	"Advanced sync options": "Erweiterte Synchronisierungsoptionen",
	"All synced. Your vault and the cloud now match.":
		"Alles synchronisiert. Dein Vault und die Cloud sind jetzt identisch.",
	"Already in sync. Nothing is deleted.": "Bereits synchronisiert. Nichts wird gelöscht.",
	"Already up to date. Nothing needed syncing.":
		"Bereits auf dem neuesten Stand. Nichts musste synchronisiert werden.",
	"An unexpected error — retrying automatically.":
		"Ein unerwarteter Fehler – wird automatisch erneut versucht.",
	"Another note on the server already has this name. Rename this note and it will sync.":
		"Eine andere Notiz auf dem Server hat bereits diesen Namen. Benenne diese Notiz um, dann wird sie synchronisiert.",
	"Attachment not accepted": "Anhänge werden nicht akzeptiert",
	"Attachment storage full": "Speicherplatz für Anhänge voll",
	"Attachment storage is full — upgrade for more.":
		"Der Speicher für Anhänge ist voll — upgrade für mehr Speicher.",
	"Attachment sync is disabled for this account.":
		"Die Synchronisierung von Anhängen ist für dieses Konto deaktiviert.",
	Attachments: "Anhänge",
	"Attachments on this device": "Anhänge auf diesem Gerät",
	"Authenticated via Engram account (OAuth).": "Authentifizierung über Engram-Konto (OAuth).",
	"Authenticated via manual API key.": "Authentifizierung über manuellen API-Schlüssel.",
	Authentication: "Authentifizierung",
	Back: "Zurück",
	"Bearer token from your Engram account.": "Bearer-Token von deinem Engram-Konto.",
	Both: "Beide",
	Bug: "Fehler",
	"Build output": "Build-Ausgabe",
	"Can't reach the server — retrying automatically.":
		"Verbindung zum Server konnte nicht hergestellt werden – wird automatisch erneut versucht.",
	Cancel: "Abbrechen",
	Change: "Ändern",
	"Change vault": "Vault ändern",
	"Check again": "Nochmal prüfen",
	"Check sync status": "Synchronisierungsstatus prüfen",
	"Checking for changes.": "Überprüfe auf Änderungen.",
	"Checking server…": "Server wird geprüft…",
	"Checking...": "Überprüfe...",
	"Choose sync direction": "Synchronisationsrichtung wählen",
	Clear: "Löschen",
	"Clear all": "Alles löschen",
	"Clear key": "Schlüssel löschen",
	"Clear search": "Suche löschen",
	"Click to copy": "Zum Kopieren klicken",
	"Click to sync": "Zum Synchronisieren klicken",
	Close: "Schließen",
	"Cloud server": "Cloud-Server",
	"Code copied!": "Code kopiert!",
	"Comparing your vault with the cloud…": "Dein Vault wird mit dem Cloud-Server verglichen…",
	Complete: "Fertig",
	Confirm: "Bestätigen",
	"Confirm destructive sync": "Destruktive Synchronisierung bestätigen",
	Conflict: "Konflikt",
	Confusing: "Verwirrend",
	"Connect any AI (MCP)": "Verbinde jede KI (MCP)",
	"Connect to Engram first to send feedback.":
		"Verbinde dich zuerst mit Engram, um Feedback zu senden.",
	"Connected — live sync active": "Verbunden — Live-Synchronisierung aktiv",
	"Connected — polling": "Verbunden — Abfrage läuft",
	"Connected — waiting for first sync decision":
		"Verbunden — wartet auf die erste Synchronisierungsentscheidung",
	"Connection failed": "Verbindung fehlgeschlagen",
	"Could not compare with the cloud. Check your connection.":
		"Vergleich mit der Cloud fehlgeschlagen. Überprüfe deine Verbindung.",
	"Could not create the vault — check your connection and try again.":
		"Vault konnte nicht erstellt werden – überprüfe deine Verbindung und versuche es erneut.",
	"Could not load vaults: {error}": "Vaults konnten nicht geladen werden: {error}",
	"Could not reach Engram — check connection": "Engram nicht erreichbar – Verbindung prüfen",
	"Could not reach Engram. Check your connection, then check again.":
		"Engram konnte nicht erreicht werden. Überprüfe deine Verbindung und versuche es erneut.",
	"Couldn't create vault — the name may be invalid or already in use.":
		"Vault konnte nicht erstellt werden – der Name ist möglicherweise ungültig oder bereits verwendet.",
	"Couldn't save a second copy": "Konnte eine zweite Kopie nicht speichern",
	"Couldn't send your feedback, please try again.":
		"Dein Feedback konnte nicht gesendet werden, bitte versuche es erneut.",
	Create: "Erstellen",
	"Create a hosted account at {signup}, or self-host the server ({guide}).":
		"Erstelle ein Konto bei {signup} oder hoste den Server selbst ({guide}).",
	"Create a new empty vault on the server, then sync this Obsidian vault into it.":
		"Erstelle ein neues, leeres Vault auf dem Server und synchronisiere dann dieses Obsidian-Vault damit.",
	"Custom patterns": "Benutzerdefinierte Muster",
	"Daily AI search limit reached. Free searches are shared across Obsidian, the web app and MCP. Upgrade for unlimited.":
		"Tägliches Limit für KI-Suchen erreicht. Kostenlose Suchvorgänge werden zwischen Obsidian, der Web-App und MCP geteilt. Upgrade für unbegrenzte Nutzung.",
	"Debug (verbose)": "Debug (ausführlich)",
	"Delete all local files, then download from remote":
		"Lösche alle lokalen Dateien und lade sie dann von der Ferne herunter",
	"Delete all on remote, then upload local files":
		"Lösche alle Dateien auf dem Remote-Server und lade dann die lokalen Dateien hoch",
	"Delete all {count} files currently on the server": {
		one: "Lösche alle {count} Dateien, die sich aktuell auf dem Server befinden",
		other: "Lösche alle {count} Dateien, die sich aktuell auf dem Server befinden",
	},
	"Delete all {count} files in this vault": {
		one: "Lösche alle {count} Datei in diesem Vault",
		other: "Lösche alle {count} Dateien in diesem Vault",
	},
	Deleted: "Gelöscht",
	Deleting: "Löschen",
	"Deleting {count} local files.": {
		one: "{count} lokale Datei wird gelöscht.",
		other: "{count} lokale Dateien werden gelöscht.",
	},
	"Deleting {count} on the cloud.": {
		one: "{count} wird im Cloud-Speicher gelöscht.",
		other: "{count} werden im Cloud-Speicher gelöscht.",
	},
	"Deletion not delivered yet, retrying": "Löschung noch nicht abgeschlossen, erneuter Versuch",
	"Device limit reached. Disconnect a device or upgrade.":
		"Geräte-Limit erreicht. Trenne ein Gerät oder upgrade.",
	"Device swap cooldown active. Wait or upgrade.": "Geräteschaltzeit aktiv. Warte oder upgrade.",
	Diagnostics: "Diagnose",
	"Diagnostics detail": "Diagnose-Details",
	"Disconnect (clear login)": "Verbindung trennen (Login löschen)",
	Disconnected: "Getrennt",
	Dismiss: "Schließen",
	Documentation: "Dokumentation",
	Done: "Fertig",
	"Download everything": "Alles herunterladen",
	"Download remote files without uploading the local":
		"Lade Remote-Dateien herunter, ohne die lokalen Dateien hochzuladen",
	"Download {count} files from the server": {
		one: "Lade {count} Datei vom Server herunter",
		other: "Lade {count} Dateien vom Server herunter",
	},
	Downloading: "Herunterladen",
	"Downloading {count}.": { one: "Herunterladen {count}.", other: "Herunterladen {count}." },
	"Engram Cloud": "Engram Cloud",
	"Engram Sync: new notes in {folder} are not uploaded, because {file} shows that a tool made this folder. To sync them, choose Sync anyway in the Advanced settings.":
		'Engram Synchronisierung: Neue Notizen in {folder} werden nicht hochgeladen, weil {file} anzeigt, dass ein Tool diesen Ordner erstellt hat. Um sie zu synchronisieren, wähle "Trotzdem synchronisieren" in den erweiterten Einstellungen.',
	"Engram Sync: pulled {count} changes": {
		one: "Engram Sync: {count} Änderung synchronisiert",
		other: "Engram Sync: {count} Änderungen wurden übertragen",
	},
	"Engram Sync: pulled {count} files from server": {
		one: "Engram Sync: {count} Datei vom Server heruntergeladen",
		other: "Engram Sync: {count} Dateien vom Server heruntergeladen",
	},
	"Engram Sync: pulled {pulled}": "Engram Sync: heruntergeladen {pulled}",
	"Engram Sync: pulled {pulled} (local extras deleted)":
		"Engram Sync: heruntergeladen {pulled} (lokale Extras gelöscht)",
	"Engram Sync: pulled {pulled}, but {count} files could not be pulled. Open the sync log for details.":
		{
			one: "Engram Synchronisieren: {pulled} Dateien heruntergeladen, aber {count} Datei konnte nicht heruntergeladen werden. Öffne das Synchronisationsprotokoll für Details.",
			other: "Engram Synchronisieren: {pulled} Dateien heruntergeladen, aber {count} Dateien konnten nicht heruntergeladen werden. Öffne das Synchronisationsprotokoll für Details.",
		},
	"Engram Sync: pulled {pulled}, but {count} local extras could not be deleted. Open the sync log for details.":
		{
			one: "Engram Synchronisierung: {pulled} heruntergeladen, aber {count} lokale Datei konnte nicht gelöscht werden. Öffne das Synchronisierungsprotokoll für Details.",
			other: "Engram Synchronisierung: {pulled} heruntergeladen, aber {count} lokale Dateien konnten nicht gelöscht werden. Öffne das Synchronisierungsprotokoll für Details.",
		},
	"Engram Sync: pulled {pulled}, pushed {pushed}":
		"Engram-Synchronisierung: {pulled} heruntergeladen, {pushed} hochgeladen",
	"Engram Sync: pushed {count} files": {
		one: "Engram Sync: {count} Datei hochgeladen",
		other: "Engram Sync: {count} Dateien hochgeladen",
	},
	"Engram Sync: pushed {pushed}": "Engram Sync: hochgeladen {pushed}",
	'Engram Sync: renamed "{name}" (unsupported characters)':
		'Engram Sync: "{name}" umbenannt (nicht unterstützte Zeichen)',
	"Engram Sync: replaced remote with local ({pushed} uploaded)":
		"Engram Sync: Remote durch lokale Version ersetzt ({pushed} hochgeladen)",
	'Engram Sync: sync state for "{name}" was unreadable — using the on-disk copy.':
		'Engram Sync: Der Synchronisierungsstatus für "{name}" konnte nicht gelesen werden – es wird die lokale Kopie verwendet.',
	"Engram Sync: {count} items on the server were kept because they may have changed on this device during the sync. Delete the ones you do not want.":
		{
			one: "Engram Synchronisierung: {count} Element auf dem Server wurde beibehalten, da es möglicherweise sich während der Synchronisierung auf diesem Gerät geändert hat. Lösche es, wenn du es nicht möchtest.",
			other: "Engram Synchronisierung: {count} Elemente auf dem Server wurden beibehalten, da sie möglicherweise während der Synchronisierung auf diesem Gerät geändert wurden. Lösche die, die du nicht benötigst.",
		},
	"Engram Sync: {count} notes on the server could not be deleted. Run it again.": {
		one: "Engram Synchronisieren: {count} Notiz konnte auf dem Server nicht gelöscht werden. Versuche es erneut.",
		other: "Engram Synchronisieren: {count} Notizen auf dem Server konnten nicht gelöscht werden. Starte es erneut.",
	},
	"Engram Sync: {details}": "Engram-Synchronisierung: {details}",
	"Engram URL": "Engram-URL",
	"Engram Vault Sync {version} is available. {link}.":
		"Engram Vault Sync {version} verfügbar. {link}.",
	"Engram could not check where this file is on your disk, so it did not move or delete it.":
		"Engram konnte nicht überprüfen, wo sich diese Datei auf deiner Festplatte befindet, daher wurde sie nicht verschoben oder gelöscht.",
	"Engram found {count} files that were imported from outside your vault into the {folders} folder by a sync bug, now fixed.":
		{
			one: "Engram hat {count} Datei gefunden, die aufgrund eines Synchronisierungsfehlers von außerhalb deines Vaults in den Ordner {folders} importiert wurde. Dieser Fehler wurde jetzt behoben.",
			other: "Engram hat {count} Dateien gefunden, die aufgrund eines Synchronisierungsfehlers ausserhalb deines Vaults in den Ordner {folders} importiert wurden. Dieser Fehler wurde behoben.",
		},
	"Engram is the backend that powers sync and semantic search.":
		"Engram ist das Backend, das die Synchronisierung und die semantische Suche ermöglicht.",
	"Engram search": "Engram-Suche",
	"Engram server changed — sign in again to continue.":
		"Engram-Server geändert – melde dich erneut an, um fortzufahren.",
	"Engram sync: checking...": "Engram-Synchronisierung: Überprüfe...",
	"Engram sync: everything in sync": "Engram-Synchronisierung: Alles ist synchron",
	"Engram sync: live sync requires a plugin update — please update the Engram vault sync plugin.":
		"Engram-Synchronisierung: Live-Synchronisierung erfordert ein Plugin-Update – bitte aktualisiere das Engram-Vault-Sync-Plugin.",
	"Engram sync: pulling all from server...":
		"Engram-Synchronisierung: Lade alles vom Server herunter...",
	"Engram sync: server does not support reconciliation (update backend)":
		"Engram-Synchronisierung: Der Server unterstützt keine Synchronisation (Backend aktualisieren)",
	"Engram sync: sync failed": "Engram-Synchronisierung: Fehler",
	"Engram sync: syncing...": "Engram-Synchronisierung: Synchronisiert...",
	"Engram unreachable. Showing matches from this device only.":
		"Engram nicht erreichbar. Zeigt nur Ergebnisse von diesem Gerät.",
	"Engram's {document} update, effective {date}.":
		"Engrams Update für {document}, gültig ab {date}.",
	"Engram: account paused": "Engram: Konto pausiert",
	"Engram: checked a moment ago. Try again in a few seconds.":
		"Engram: Vor kurzem überprüft. Versuche es in ein paar Sekunden erneut.",
	"Engram: could not reach the server. We will keep checking automatically.":
		"Engram: Der Server ist nicht erreichbar. Wir prüfen dies automatisch weiter.",
	"Engram: disconnected. Open Engram settings to reconnect.":
		"Engram: Verbindung getrennt. Öffne die Engram-Einstellungen, um die Verbindung wiederherzustellen.",
	"Engram: error": "Engram: Fehler",
	"Engram: finish setup": "Engram: Einrichtung abschließen",
	'Engram: frontmatter problem in "{name}"': 'Engram: Problem mit dem Frontmatter in "{name}"',
	"Engram: live": "Engram: aktiv",
	"Engram: not connected": "Engram: Keine Verbindung",
	"Engram: offline": "Engram: offline",
	"Engram: offline ({count} queued)": {
		one: "Engram: offline ({count} in der Warteschlange)",
		other: "Engram: offline ({count} in der Warteschlange)",
	},
	"Engram: pending ({count})": "Engram: Ausstehend ({count})",
	"Engram: plan upgraded — syncing {count} attachments…": {
		one: "Engram: Upgrade geplant — {count} Anhang wird synchronisiert…",
		other: "Engram: Upgrade geplant — {count} Anhänge werden synchronisiert…",
	},
	"Engram: plugin settings file was corrupted and could not be recovered. You may need to reconnect in settings.":
		"Engram: Die Plugin-Einstellungsdatei ist beschädigt und konnte nicht wiederhergestellt werden. Möglicherweise musst du die Verbindung in den Einstellungen neu herstellen.",
	"Engram: ready": "Engram: bereit",
	"Engram: recovered plugin settings from a backup after a corrupted save.":
		"Engram: Plugin-Einstellungen wurden aus einer Sicherungskopie wiederhergestellt, nachdem beim Speichern ein Fehler aufgetreten war.",
	"Engram: settings tab failed to render ({error})":
		"Engram: Einstellungstab konnte nicht geladen werden ({error})",
	"Engram: sign in again on this device. Engram now keeps your login in this device's secure storage instead of the synced plugin settings.":
		"Engram: Melde dich erneut auf diesem Gerät an. Engram speichert jetzt deine Anmeldedaten im sicheren Speicher deines Geräts, anstatt in den synchronisierten Plugin-Einstellungen.",
	"Engram: sign-in failed ({error})": "Engram: Anmeldung fehlgeschlagen ({error})",
	"Engram: signed out": "Engram: Abgemeldet",
	"Engram: still checking your last sign-in. Try again in a few seconds.":
		"Engram: Überprüft noch deine letzte Anmeldung. Versuche es in ein paar Sekunden erneut.",
	"Engram: still refused by the server. We will keep checking automatically.":
		"Engram: Immer noch vom Server abgelehnt. Wir prüfen dies automatisch weiter.",
	"Engram: sync conflict on {path} — your local edit was saved as {copy}":
		"Engram: Synchronisierungskonflikt bei {path} – deine lokale Änderung wurde als {copy} gespeichert",
	"Engram: sync failed. Open the sync log for details.":
		"Engram: Synchronisierung fehlgeschlagen. Öffne das Synchronisierungsprotokoll für Details.",
	"Engram: sync is not set up yet, so nothing in this vault will sync.":
		"Engram: Die Synchronisierung ist noch nicht eingerichtet, daher werden keine Notizen in diesem Vault synchronisiert.",
	"Engram: sync is paused. This edit was not synced. Choose a sync direction to resume.":
		"Engram: Synchronisierung angehalten. Diese Änderung wurde nicht synchronisiert. Wähle eine Synchronisationsrichtung, um fortzufahren.",
	"Engram: sync paused": "Engram: Synchronisierung angehalten",
	"Engram: syncing": "Engram: Synchronisieren",
	"Engram: syncing ({count})": "Engram: Synchronisieren ({count})",
	"Engram: the server accepts this device again. Sync is resuming.":
		"Engram: Der Server akzeptiert dieses Gerät wieder. Die Synchronisierung wird fortgesetzt.",
	"Engram: the server answered for a different account, so sync is paused. Your sign-in was kept. To fix this, sign out and sign in again in Engram settings.":
		"Engram: Der Server hat für ein anderes Konto geantwortet, daher ist die Synchronisierung pausiert. Deine Anmeldung wurde beibehalten. Um das zu beheben, melde dich in den Engram-Einstellungen ab und wieder an.",
	'Engram: the server had a different version of {count} files. Your versions are in "{folder}".':
		{
			one: 'Engram: Der Server hatte eine andere Version von {count} Datei. Deine Version ist in "{folder}".',
			other: 'Engram: Der Server hatte eine andere Version von {count} Dateien. Deine Versionen sind in "{folder}".',
		},
	'Engram: the server had a different version of {count} notes. Your versions are in "{folder}".':
		{
			one: 'Engram: Der Server hatte eine andere Version von {count} Notiz. Deine Version ist in "{folder}".',
			other: 'Engram: Der Server hatte eine andere Version von {count} Notizen. Deine Versionen sind in "{folder}".',
		},
	"Engram: the server sent a sign-in link that is not https, so it was not opened.":
		"Engram: Der Server hat einen Anmelde-Link gesendet, der kein https-Link war, daher wurde er nicht geöffnet.",
	"Engram: this account is paused, so syncing is off. Your changes stay on this device. Contact {email} to get it restored.":
		"Engram: Dieses Konto ist pausiert, daher ist die Synchronisierung deaktiviert. Deine Änderungen bleiben auf diesem Gerät. Kontaktiere {email}, um es wieder zu aktivieren.",
	"Engram: this plugin is too old to sync (needs {version} or newer). Update it to continue.":
		"Engram: Dieses Plugin ist zu alt, um synchronisiert zu werden (benötigt {version} oder neuer). Aktualisiere es, um fortzufahren.",
	"Engram: this plugin is too old to sync. Update it to continue.":
		"Engram: Dieses Plugin ist zu alt, um synchronisiert zu werden. Aktualisiere es, um fortzufahren.",
	"Engram: this plugin is too old to sync. {versions}":
		"Engram: Dieses Plugin ist zu alt, um synchronisiert zu werden. {versions}",
	"Engram: this vault no longer exists on the server. Pick or create a vault to continue.":
		"Engram: Dieses Vault existiert nicht mehr auf dem Server. Wähle ein Vault aus oder erstelle eines, um fortzufahren.",
	"Engram: this version of Obsidian cannot store your sign-in securely, so it is saved in the vault's plugin settings. Update Obsidian to keep it out of the vault folder.":
		"Engram: Diese Version von Obsidian kann deine Anmeldedaten nicht sicher speichern, daher werden sie in den Plugin-Einstellungen deines Vaults gespeichert. Aktualisiere Obsidian, um es außerhalb des Vault-Ordners zu halten.",
	"Engram: update required": "Engram: Update erforderlich",
	"Engram: your login expired — open Engram settings to reconnect.":
		"Engram: Deine Anmeldung ist abgelaufen – öffne die Engram-Einstellungen, um die Verbindung wiederherzustellen.",
	"Engram: your server address uses http://, so your sign-in token travels unencrypted over the internet. Change it to https:// in Engram settings.":
		"Engram: Die Adresse deines Servers verwendet http://, sodass dein Anmelde-Token unverschlüsselt über das Internet übertragen wird. Ändere dies in den Engram-Einstellungen zu https://.",
	"Engram: your server or login changed, so the last sign-in was not used. Sign in again if you still need it.":
		"Engram: Dein Server oder Login hat sich geändert, daher wurde die letzte Anmeldung nicht verwendet. Melde dich erneut an, falls du es noch benötigst.",
	"Engram: your server runs version {version}, which is too old for this plugin, so sync cannot connect. Update the server to {min} or newer.":
		"Engram: Dein Server läuft in Version {version}, was zu alt für dieses Plugin ist, daher kann die Synchronisierung nicht hergestellt werden. Aktualisiere den Server auf {min} oder neuer.",
	"Engram: {count} attachments skipped. See Sync Center for why.": {
		one: "Engram: {count} Anhang übersprungen. Siehe Sync-Zentrale, um den Grund zu erfahren.",
		other: "Engram: {count} Anhänge übersprungen. Siehe Sync-Zentrale, um den Grund zu erfahren.",
	},
	"Engram: {count} files failed to sync{detail} — open Sync Center": {
		one: "Engram: {count} Datei konnte nicht synchronisiert werden{detail} — Öffne die Sync-Zentrale",
		other: "Engram: {count} Dateien konnten nicht synchronisiert werden{detail} – Sync-Zentrale öffnen",
	},
	"Engram: {count} notes have frontmatter problems. Open Sync Center to fix.": {
		one: "Engram: {count} Notiz hat Probleme mit der Kopfzeile. Öffne die Sync-Zentrale, um das zu beheben.",
		other: "Engram: {count} Notizen haben Probleme mit der Frontmatter. Öffne die Sync-Zentrale, um sie zu beheben.",
	},
	"Engram: ⚠ {count} sync errors": {
		one: "Engram: ⚠ {count} Synchronisierungsfehler",
		other: "Engram: ⚠ {count} Synchronisierungsfehler",
	},
	"Enter a name for the new vault": "Gib einen Namen für das neue Vault ein",
	"Enter an API key first": "Gib zuerst einen API-Schlüssel ein",
	Error: "Fehler",
	"Error: {error}": "Fehler: {error}",
	"Errors only": "Nur Fehler",
	"Everything is in sync": "Alles ist synchronisiert",
	"Failed to start device flow. Check your Engram URL and try again.":
		"Fehler beim Start des Geräte-Flows. Überprüfe deine Engram-URL und versuche es erneut.",
	"Failed to switch vault: {error}": "Fehler beim Wechsel des Vaults: {error}",
	"File exceeds the {limit} limit": "Datei überschreitet das Limit von {limit}",
	"File not found locally: {path}": "Datei nicht lokal gefunden: {path}",
	"File too large for your plan.": "Datei ist zu groß für dein Abo.",
	"File type not accepted": "Dateityp nicht akzeptiert",
	"Files that will be deleted:": "Dateien, die gelöscht werden:",
	"Filter by folder…": "Nach Ordner filtern…",
	"Filter by tags…": "Nach Tags filtern…",
	"Finish setting up your account at app.engram.page to start syncing.":
		"Schließe die Einrichtung deines Kontos unter app.engram.page ab, um mit der Synchronisierung zu beginnen.",
	"Finish sync setup": "Synchronisierung einrichten",
	"Finished with some errors. Open the sync log to see what failed.":
		"Beendet mit Fehlern. Öffne das Synchronprotokoll, um zu sehen, was fehlgeschlagen ist.",
	"First sync, this may take a moment.": "Erste Synchronisierung, das kann einen Moment dauern.",
	"Folder limit reached": "Ordnerlimit erreicht",
	"Folder limit reached. New empty folders stay on this device. Delete folders or upgrade.":
		"Ordnerlimit erreicht. Neue, leere Ordner bleiben auf diesem Gerät. Lösche Ordner oder erweitere.",
	"Folder limit reached. Notes and files in new folders stay on this device. Delete folders or upgrade.":
		"Ordnerlimit erreicht. Notizen und Dateien in neuen Ordnern bleiben auf diesem Gerät. Lösche Ordner oder erweitere.",
	Free: "Kostenlos",
	"From {path}": "Von {path}",
	"Frontmatter could not be parsed": "Frontmatter konnte nicht analysiert werden",
	"Frontmatter isn't valid YAML.": "Das Frontmatter ist kein gültiges YAML.",
	'Frontmatter key "{key}" could not be parsed as YAML.':
		'Der Frontmatter-Schlüssel "{key}" konnte nicht als YAML geparst werden.',
	"Frontmatter needs a fix": "Frontmatter benötigt eine Korrektur",
	"Generate new code": "Neuen Code generieren",
	"Getting set up": "Einrichtung",
	"Getting started…": "Starte…",
	"GitHub Sponsors": "GitHub Sponsors",
	"How do you feel about Engram?": "Wie findest du Engram?",
	Idea: "Idee",
	"If this plugin saves you time, consider supporting development.":
		"Wenn dieses Plugin dir Zeit spart, unterstütze die Entwicklung.",
	Ignore: "Ignorieren",
	"Ignore patterns": "Ignorier-Muster",
	"Ignored ({count})": "Ignoriert ({count})",
	"Ignored {path} — won't sync until restored from Sync Center.":
		"Ignoriert {path} – wird erst wieder synchronisiert, wenn du sie in der Sync-Zentrale wiederherstellst.",
	"Imported from outside your vault": "Importiert von außerhalb deines Vaults",
	Info: "Informationen",
	"Invalid API key": "Ungültiger API-Schlüssel",
	"It's OK to email me about this": "Du kannst mir gerne eine E-Mail dazu schreiben",
	"Join our Discord": "Tritt unserem Discord bei",
	Keyword: "Schlüsselwort",
	"Last sync: {when}": "Letzte Synchronisierung: {when}",
	"Learn more": "Mehr erfahren",
	"License: {name}": "Lizenz: {name}",
	"Limit reached. Upgrade to continue.": "Limit erreicht. Upgrade erforderlich, um fortzufahren.",
	"Link Claude, Cursor, ChatGPT, or any MCP app so it can read and write your notes. ":
		"Verbinde Claude, Cursor, ChatGPT oder jede andere MCP-App, damit sie deine Notizen lesen und schreiben kann ",
	"Link Obsidian to Engram": "Verbinde Obsidian mit Engram",
	"Live sync did not connect in time. Try again in a moment.":
		"Die Live-Synchronisierung konnte nicht rechtzeitig hergestellt werden. Versuche es in einem Moment erneut.",
	"Live sync was refused for this account, so the comparison can't run. Check your plan or update the plugin.":
		"Die Live-Synchronisierung wurde für dieses Konto abgelehnt, daher kann der Vergleich nicht ausgeführt werden. Überprüfe deinen Plan oder aktualisiere das Plugin.",
	"Loading vaults…": "Lade Vaults…",
	"Love it": "Gefällt mir sehr",
	"Make new vault": "Neuen Vault erstellen",
	"Manage account": "Konto verwalten",
	"Minimum severity that ships while diagnostics are on. Higher levels send fewer lines. Default: Warnings and errors.":
		"Mindestschweregrad, wenn die Diagnose aktiviert ist. Höhere Stufen senden weniger Informationen. Standard: Warnungen und Fehler.",
	"Missing on the server": "Fehlend auf dem Server",
	"Name already taken": "Name bereits vergeben",
	"Needs attention ({count})": "Benötigt Aufmerksamkeit ({count})",
	"Network unavailable": "Netzwerk nicht verfügbar",
	"New files here are not uploaded: only tools use this folder name. Files already synced keep syncing.":
		"Neue Dateien hier werden nicht hochgeladen: Nur Tools verwenden diesen Ordnernamen. Bereits synchronisierte Dateien bleiben synchron.",
	"New files here are not uploaded: {file} shows that a tool made this folder. Files already synced keep syncing.":
		"Neue Dateien hier werden nicht hochgeladen: {file} zeigt, dass ein Tool diesen Ordner erstellt hat. Bereits synchronisierte Dateien bleiben synchron.",
	"New here? Watch the setup video": "Neu hier? Sieh dir das Einrichtungs-Video an",
	"New vault": "Neues Vault",
	"No activity yet. Push or pull to see entries here.":
		'Noch keine Aktivitäten. Drücke "Push" oder "Pull", um Einträge anzuzeigen.',
	"No files ignored. Use the ignore button on a failure row to stop syncing it.":
		"Keine Dateien ignoriert. Verwende den Ignorier-Button in einer Zeile mit Fehlern, um die Synchronisierung zu stoppen.",
	"No other vaults available.": "Keine anderen Vaults verfügbar.",
	"No results found": "Keine Ergebnisse gefunden",
	"No source path for this result": "Kein Quellpfad für dieses Ergebnis",
	"No sync activity this session.": "Keine Synchronisierungsaktivität in dieser Sitzung.",
	"No vault is selected. Pick a vault in Engram settings.":
		"Es wurde kein Vault ausgewählt. Wähle einen Vault in den Engram-Einstellungen.",
	"No vaults found — first sync will create one":
		"Keine Vaults gefunden – die erste Synchronisierung erstellt eines",
	"Not approved yet. Approve the link in your browser, then check again.":
		"Noch nicht genehmigt. Bestätige den Link in deinem Browser und überprüfe dann erneut.",
	"Not configured": "Nicht konfiguriert",
	"Not connected yet. Click to open settings and link this vault.":
		"Noch keine Verbindung. Klicke, um die Einstellungen zu öffnen und dieses Vault zu verknüpfen.",
	"Not connected. Enter your Engram server URL below to start syncing.":
		"Nicht verbunden. Gib unten die URL deines Engram-Servers ein, um die Synchronisierung zu starten.",
	"Not now": "Nicht jetzt",
	"Not signed in, or the session expired. Sign in again in Engram settings.":
		"Nicht angemeldet oder die Sitzung ist abgelaufen. Melde dich erneut in den Engram-Einstellungen an.",
	"Not signed in. Click to open settings and reconnect.":
		"Noch nicht angemeldet. Klicke, um die Einstellungen zu öffnen und dich erneut zu verbinden.",
	"Not synced on your plan ({count})": "Nicht im Rahmen deines Plans synchronisiert ({count})",
	"Not syncing: this account is paused. Contact {email}.":
		"Wird nicht synchronisiert: Dieses Konto ist pausiert. Kontaktiere {email}.",
	"Not syncing: this plugin version is too old (needs {version} or newer). Click to update.":
		"Wird nicht synchronisiert: Diese Plugin-Version ist zu alt (benötigt {version} oder neuer). Klicke zum Aktualisieren.",
	"Not syncing: this plugin version is too old. Click to update.":
		"Wird nicht synchronisiert: Diese Plugin-Version ist zu alt. Klicke zum Aktualisieren.",
	"Note couldn't be processed": "Notiz konnte nicht verarbeitet werden",
	"Note limit reached. Upgrade to keep adding notes.":
		"Notizen-Limit erreicht. Upgrade, um weitere Notizen hinzufügen zu können.",
	"Note not synced locally": "Notiz nicht lokal synchronisiert",
	"Notes on this device": "Notizen auf diesem Gerät",
	"Notes stored": "Notizen gespeichert",
	"Nothing in this vault syncs until you choose how to merge it with the server.":
		"Nichts in diesem Vault wird synchronisiert, bis du entscheidest, wie es mit dem Server zusammengeführt werden soll.",
	"Nothing is deleted.": "Nichts wird gelöscht.",
	"Nothing needs your attention. 🎉": "Nichts erfordert deine Aufmerksamkeit. 🎉",
	"Nothing to sync yet — this vault is empty on both sides. Start syncing and everything you write appears on your other devices.":
		"Noch nichts zu synchronisieren – dieser Vault ist auf beiden Seiten leer. Starte die Synchronisierung, und alles, was du schreibst, erscheint auf deinen anderen Geräten.",
	"Nothing to sync yet: every file here is on your ignore list. Start syncing and everything you write appears on your other devices.":
		"Noch nichts zu synchronisieren: jede Datei hier steht auf deiner Ignorierliste. Starte die Synchronisierung, und alles, was du schreibst, erscheint auf deinen anderen Geräten.",
	"Nothing was deleted: another sync is still running. Try again when it finishes.":
		"Nichts wurde gelöscht: Eine weitere Synchronisierung läuft noch. Versuche es später erneut.",
	"Nothing was deleted: the full list of notes could not be read from the server. Try again.":
		"Nichts wurde gelöscht: Die vollständige Liste der Notizen konnte nicht vom Server gelesen werden. Versuche es erneut.",
	"Nothing will be deleted.": "Nichts wird gelöscht.",
	"Nothing will be removed from this device.": "Nichts wird von diesem Gerät entfernt.",
	"Only part of the vault was pulled: the full list could not be read from the server. Try again.":
		"Nur ein Teil des Vault wurde übertragen: Die vollständige Liste konnte nicht vom Server gelesen werden. Versuche es erneut.",
	Open: "Öffnen",
	"Open Connection": "Verbindung öffnen",
	"Open Engram": "Engram öffnen",
	"Open Engram settings": "Engram-Einstellungen öffnen",
	"Open Engram to check your vault and confirm everything synced.":
		"Öffne Engram, um dein Vault zu prüfen und sicherzustellen, dass alles synchronisiert wurde.",
	"Open connection tab": "Verbindungs-Tab öffnen",
	"Open note": "Notiz öffnen",
	"Open search sidebar": "Suchleiste öffnen",
	"Open sync center": "Sync-Zentrale öffnen",
	"Open sync setup": "Synchronisierung einrichten",
	"Open the file to resolve the conflict, then sync again.":
		"Öffne die Datei, um den Konflikt zu beheben, und synchronisiere dann erneut.",
	"Opens your browser to sign in, or create an account if you don't have one yet, then links this vault.":
		"Öffnet deinen Browser, um dich anzumelden oder ein Konto zu erstellen, falls du noch keins hast, und verknüpft dann diesen Vault.",
	"Or authenticate with a token instead of signing in.":
		"Oder authentifiziere dich mit einem Token anstelle der Anmeldung.",
	"Paths to skip (one per line). Folder patterns end with /. Built-in: {configDir}/, .trash/, .git/":
		"Pfade, die übersprungen werden sollen (einer pro Zeile). Ordnernamen enden mit /. Voreinstellungen: {configDir}/, .trash/, .git/",
	"Pick a vault": "Wähle ein Vault",
	"Pick a vault (previous: '{name}' not found)":
		"Wähle ein Vault (vorherige: '{name}' nicht gefunden)",
	"Pick a vault (previous: id {id} not found)":
		"Wähle ein Vault (vorherige: ID {id} nicht gefunden)",
	"Pick a vault to sync with. We will recalculate the sync preview after you choose.":
		"Wähle einen Vault aus, mit dem du synchronisieren möchtest. Wir berechnen dann die Synchronisierungs-Vorschau neu.",
	"Plan usage": "Nutzungsübersicht",
	Plans: "Pläne",
	"Privacy Policy": "Datenschutzrichtlinie",
	Pro: "Pro",
	"Pull all aborted: another sync is running. Try again when it finishes.":
		"Der Download wurde abgebrochen: Eine weitere Synchronisierung läuft. Versuche es später erneut.",
	"Pull all failed: {error}": "Fehler beim Herunterladen aller Notizen: {error}",
	"Pull all from server (force overwrite)":
		"Alles vom Server herunterladen (erzwungene Überschreibung)",
	Pulled: "Empfangen",
	"Push entire vault": "Gesamten Vault synchronisieren",
	Pushed: "Gesendet",
	"Python virtual environment": "Python-virtuelle Umgebung",
	"Read it": "Lies es",
	"Real-time sync": "Echtzeit-Synchronisierung",
	"Reconnect your account to resume syncing.":
		"Verbinde dein Konto neu, dann läuft die Synchronisierung weiter.",
	Refresh: "Aktualisieren",
	"Remote vault": "Remote-Vault",
	"Remove tag {tag}": "Tag {tag} entfernen",
	"Replacing the remote stopped early: the ignore list changed during sync. Some remote notes were not removed; run it again.":
		"Die Synchronisierung wurde abgebrochen: Die Ignorierliste hat sich während der Synchronisierung geändert. Einige Notizen wurden nicht entfernt; starte sie erneut.",
	"Report an issue": "Problem melden",
	"Report an issue on GitHub": "Fehlerbericht zu GitHub senden",
	"Request failed ({status})": "Anfrage fehlgeschlagen ({status})",
	Restore: "Wiederherstellen",
	"Restored {path} — will sync on next push.":
		"{path} wiederhergestellt – wird beim nächsten Synchronisieren aktualisiert.",
	"Retry all now": "Alle jetzt wiederholen",
	"Retrying automatically ({count})": "Automatischer Wiederversuch ({count})",
	"Review and accept": "Überprüfen und akzeptieren",
	"Run in background": "Im Hintergrund ausführen",
	"Run your own Engram server": "Betreibe deinen eigenen Engram-Server",
	"Safe choice: combines both sides, nothing is deleted.":
		"Sichere Wahl: Kombiniert beide Seiten, nichts wird gelöscht.",
	Save: "Speichern",
	"Search across all vaults at once": "Suche in allen Vaults gleichzeitig",
	"Search all your notes": "Durchsuche alle deine Notizen",
	"Search failed — check connection": "Suche fehlgeschlagen – Verbindung prüfen",
	"Search settings": "Such-Einstellungen",
	"Search your vault…": "Suche in deinem Vault…",
	"See full pricing": "Siehe vollständige Preisübersicht",
	"See the AI setup guide": "Sieh dir die Anleitung zur KI-Einrichtung an",
	"Select which vault this plugin syncs with.":
		"Wähle das Vault aus, mit dem dieses Plugin synchronisiert.",
	"Self-hosted": "Selbst gehostet",
	Semantic: "Semantisch",
	"Semantic search": "Semantische Suche",
	Send: "Senden",
	"Send debug logs. Note content stays private.":
		"Debug-Protokolle senden. Der Inhalt deiner Notizen bleibt privat.",
	"Send detailed sync, vault, and connection activity to the server for troubleshooting, with distributed tracing on requests. Metadata only, never note content. Turns itself off after 24 hours.":
		"Sende detaillierte Informationen über die Synchronisierung, den Vault und die Verbindung an den Server zur Fehlerbehebung, mit verteilter Tracing für Anfragen. Nur Metadaten, niemals Notizeninhalte. Schaltet sich nach 24 Stunden automatisch ab.",
	"Send feedback": "Feedback senden",
	"Sending…": "Sende…",
	"Server error": "Serverfehler",
	"Server error ({status}) — check Engram logs":
		"Serverfehler ({status}) – prüfe die Engram-Protokolle",
	"Server unreachable — changes will sync when connected":
		"Server nicht erreichbar – Änderungen werden synchronisiert, sobald eine Verbindung besteht",
	"Set up sync for this vault": "Synchronisierung für diesen Vault einrichten",
	"Setup is not finished — nothing will sync until you choose a sync direction. Click to finish.":
		"Einrichtung nicht abgeschlossen — nichts wird synchronisiert, bis du eine Synchronisationsrichtung wählst. Klicke, um fortzufahren.",
	"Show files ({count}) ▾": "Dateien anzeigen ({count}) ▾",
	"Show sync log": "Synchronisationsprotokoll anzeigen",
	"Showing {count} entries": { one: "Zeigt {count} Eintrag", other: "Zeigt {count} Einträge" },
	"Sign in": "Anmelden",
	"Sign in (or enter your server URL and key) on the connection tab, then run your first sync.":
		"Verbindungstab öffnen.",
	"Sign in or create an account": "Anmelden oder ein Konto erstellen",
	"Sign out": "Abmelden",
	"Sign-in expired": "Anmeldung abgelaufen",
	"Sign-in required to load vaults": "Anmeldung erforderlich, um Vaults zu laden",
	"Signed in as {email}": "Angemeldet als {email}",
	"Skip new files": "Neue Dateien überspringen",
	Skipped: "Übersprungen",
	"Some may be originals that were moved there. Open the folder to check them and move any back where they belong. Engram will not change them.":
		"Einige könnten Originale sein, die dorthin verschoben wurden. Öffne den Ordner, um sie zu prüfen und verschiebe sie gegebenenfalls zurück an ihren ursprünglichen Ort. Engram ändert sie nicht.",
	"Source: {link}": "Quelle: {link}",
	"Start syncing": "Synchronisierung starten",
	Starter: "Starter",
	"Starting...": "Starte...",
	Stats: "Statistiken",
	"Support development": "Entwicklung unterstützen",
	"Switch to sign in": "Zur Anmeldung wechseln",
	"Switch vault": "Vault wechseln",
	"Switched to {mode}.": "Umgestellt auf {mode}.",
	Sync: "Synchronisieren",
	"Sync anyway": "Trotzdem synchronisieren",
	"Sync complete": "Synchronisierung abgeschlossen",
	"Sync failed": "Synchronisierung fehlgeschlagen",
	"Sync in progress...": "Synchronisierung läuft...",
	"Sync log": "Synchronisierungs-Protokoll",
	"Sync now": "Jetzt synchronisieren",
	"Sync paused — click to choose a sync direction":
		"Synchronisierung angehalten – klicke, um eine Synchronisationsrichtung auszuwählen",
	"Sync preview": "Synchronisierungsvorschau",
	"Sync server": "Synchronisierungsserver",
	"Sync these now": "Jetzt synchronisieren",
	"Sync...": "Synchronisieren...",
	"Synced. Some attachments were skipped (see below).":
		"Synchronisiert. Einige Anhänge wurden übersprungen (siehe unten).",
	"Syncing attachments": "Anhänge synchronisieren",
	"Syncing your vault": "Synchronisiere dein Vault",
	"Syncing...": "Synchronisieren...",
	"Syncing…": "Synchronisieren…",
	"Tell us anything": "Erzähl uns alles",
	"Temporary errors. These clear themselves once the server recovers.":
		"Vorübergehende Fehler. Diese werden behoben, sobald der Server wieder normal läuft.",
	"Terms of Service": "Nutzungsbedingungen",
	"Thanks, we read every message.": "Danke, wir lesen jede Nachricht.",
	"That does not look like a complete server address. Include the scheme, for example http://127.0.0.1:4000":
		"Das sieht nicht nach einer vollständigen Serveradresse aus. Gib das Schema mit an, z.B. http://127.0.0.1:4000",
	"That does not look like an Engram API key (expected {prefix}…).":
		"Das sieht nicht nach einem Engram API-Schlüssel aus (erwartet {prefix}…).",
	"The Engram server no longer accepts this plugin version (it needs {version} or newer), so notes are not being sent or received. Changes made on this device stay here until you update.":
		"Der Engram-Server akzeptiert diese Plugin-Version nicht (er benötigt {version} oder neuer), daher werden keine Notizen gesendet oder empfangen. Änderungen, die du hier vornimmst, bleiben lokal, bis du aktualisierst.",
	"The Engram server no longer accepts this plugin version, so notes are not being sent or received. Changes made on this device stay here until you update.":
		"Der Engram-Server akzeptiert diese Plugin-Version nicht, daher werden keine Notizen gesendet oder empfangen. Änderungen, die du hier vornimmst, bleiben lokal, bis du aktualisierst.",
	"The Engram server no longer accepts this plugin version. {versions} Changes made on this device stay here until you update.":
		"Der Engram-Server akzeptiert diese Plugin-Version nicht mehr. {versions} Änderungen, die du auf diesem Gerät vornimmst, bleiben hier, bis du aktualisierst.",
	"The download failed. Edits to this file stay on this device until it works.":
		"Der Download ist fehlgeschlagen. Änderungen an dieser Datei bleiben auf diesem Gerät, bis es funktioniert.",
	"The file is over the server's size limit. Compress or split it, then it will sync.":
		"Die Datei ist größer als die Server-Größenbeschränkung. Komprimiere oder teile sie, dann wird sie synchronisiert.",
	"The file is too large for the server.": "Die Datei ist zu groß für den Server.",
	"The note synced, but its frontmatter could not be fully parsed. Open it to fix the highlighted line.":
		"Die Notiz wurde synchronisiert, aber ihr Frontmatter konnte nicht vollständig analysiert werden. Öffne sie, um die hervorgehobene Zeile zu korrigieren.",
	"The server couldn't process this note. Check its contents, then edit and save to try again.":
		"Der Server konnte diese Notiz nicht verarbeiten. Überprüfe den Inhalt, bearbeite sie und speichere sie, um es erneut zu versuchen.",
	"The server does not accept this type of file. It will retry if the file changes.":
		"Der Server akzeptiert diesen Dateityp nicht. Er wird es erneut versuchen, wenn sich die Datei ändert.",
	"The server lost this file's stored content and will try to restore it. Nothing on this device was changed.":
		"Der Server hat den Inhalt dieser Datei verloren und versucht, ihn wiederherzustellen. Auf diesem Gerät wurden keine Änderungen vorgenommen.",
	"The server took too long to respond. Try again.":
		"Der Server hat zu lange zum Antworten gebraucht. Versuche es erneut.",
	"The sync stopped because you switched to another vault. Run it again if you still want it.":
		"Die Synchronisierung wurde gestoppt, weil du zu einem anderen Vault gewechselt bist. Starte sie erneut, wenn du sie noch brauchst.",
	"The vault changed while loading. Close this and try again.":
		"Der Vault hat sich während des Ladens geändert. Schließe das Fenster und versuche es erneut.",
	"These files are fine. Each card below says why they did not sync.":
		"Diese Dateien sind in Ordnung. Jede Karte unten erklärt, warum sie nicht synchronisiert wurden.",
	"These files are in new folders. They stay on this device and sync once there is room. Delete folders or upgrade.":
		"Diese Dateien befinden sich in neuen Ordnern. Sie bleiben auf diesem Gerät und werden synchronisiert, sobald Platz vorhanden ist. Lösche Ordner oder erweitere.",
	"They came from:": "Sie stammen von:",
	"This account is paused, so notes are not being sent or received. Changes made on this device stay here. Contact {email} to get it restored. Syncing resumes by itself once it is.":
		"Dieses Konto ist pausiert, daher werden keine Notizen gesendet oder empfangen. Änderungen, die du auf diesem Gerät vornimmst, bleiben hier. Kontaktiere {email}, um es wieder zu aktivieren. Die Synchronisierung wird automatisch fortgesetzt, sobald dies geschehen ist.",
	"This account was deleted. Contact support if that is wrong.":
		"Dieses Konto wurde gelöscht. Kontaktiere den Support, falls das falsch ist.",
	"This address uses http://, so your sign-in token travels unencrypted. Only use it on a network you trust, or switch to https://.":
		"Diese Adresse verwendet http://, sodass dein Anmelde-Token unverschlüsselt übertragen wird. Verwende sie nur in einem Netzwerk, dem du vertraust, oder wechsle zu https://.",
	"This cannot be undone.": "Das kann nicht rückgängig gemacht werden.",
	"This code expired before the link finished. Generate a new code to try again.":
		"Dieser Code ist abgelaufen, bevor der Link fertig war. Generiere einen neuen Code und versuche es erneut.",
	"This device blocks the storage Engram needs to sync. On iPhone and iPad, Lockdown Mode does this: turn it off for Obsidian, then restart Obsidian.":
		"Dieses Gerät blockiert den Speicher, den Engram zum Synchronisieren benötigt. Bei iPhone und iPad bewirkt der Lockdown-Modus dies: Schalte ihn für Obsidian aus und starte Obsidian neu.",
	"This device's vault is empty. Download {what} from the server?":
		"Der Vault dieses Geräts ist leer. Möchtest du {what} vom Server herunterladen?",
	"This file is outside your vault, so Engram did not rename it. Rename it to {path} yourself and it will sync again.":
		"Diese Datei liegt außerhalb deines Vaults, daher hat Engram sie nicht umbenannt. Benenne sie selbst in {path} um, dann wird sie wieder synchronisiert.",
	"This file type isn't accepted by this server.":
		"Dieser Dateityp wird von diesem Server nicht akzeptiert.",
	"This note could not be processed and was skipped.":
		"Diese Notiz konnte nicht verarbeitet und wurde übersprungen.",
	"This note differs from the one on the server, and saving a copy of your version failed. Nothing was overwritten. Free up some space or shorten the note's name, then sync again.":
		"Diese Notiz unterscheidet sich von der auf dem Server, und das Speichern einer Kopie deiner Version ist fehlgeschlagen. Nichts wurde überschrieben. Schaffe etwas Speicherplatz oder verkürze den Namen der Notiz, dann synchronisiere erneut.",
	"This server is self-hosted, so feedback is not collected here. ":
		"Dieser Server ist selbst gehostet, daher werden hier keine Daten gesammelt. ",
	"This server isn't accepting this attachment for your account.":
		"Dieser Server akzeptiert diesen Anhang nicht für dein Konto.",
	"This vault": "Dieser Vault",
	"This vault is empty on the server. Upload your {what}?":
		"Dieser Vault ist auf dem Server leer. Möchtest du deine {what} hochladen?",
	"Too large for the server": "Zu groß für den Server",
	"Too many connected Obsidian vaults. Disconnect one or upgrade.":
		"Zu viele verbundene Obsidian-Vaults. Trenne eine oder upgrade.",
	"Too many requests. Wait a moment and try again.":
		"Zu viele Anfragen. Warte einen Moment und versuche es erneut.",
	"Type {keyword} to confirm:": "Gib {keyword} ein, um zu bestätigen:",
	"Unknown error": "Unbekannter Fehler",
	"Unlimited AI searches": "Unbegrenzte KI-Suchen",
	"Unlimited vaults": "Unbegrenzte Vaults",
	"Unresolved conflict": "Konflikt konnte nicht gelöst werden",
	Untitled: "Ohne Titel",
	Update: "Aktualisieren",
	"Update in settings": "In den Einstellungen aktualisieren",
	"Update required, not syncing": "Update erforderlich, nicht synchronisiert",
	"Update required: Engram is not syncing":
		"Update erforderlich: Engram wird nicht synchronisiert",
	Upgrade: "Upgrade",
	"Upload everything": "Alles hochladen",
	"Upload local files without downloading the remote":
		"Lade lokale Dateien hoch, ohne die Remote-Dateien herunterzuladen",
	"Upload {count} files from this vault": {
		one: "Lade {count} Datei von diesem Vault hoch",
		other: "Lade {count} Dateien von diesem Vault hoch",
	},
	Uploading: "Hochladen",
	"Uploading {count}.": { one: "Hochladen {count}.", other: "Hochladen {count}." },
	"Uploads {up}, downloads {down}.": "Hochgeladen: {up}, heruntergeladen: {down}.",
	"Use https:// for this server. Plain http:// would send your sign-in token unencrypted over the internet, so it is only allowed for localhost and private network addresses.":
		"Verwende https:// für diesen Server. Eine einfache http://-Adresse würde dein Anmelde-Token unverschlüsselt über das Internet übertragen, daher ist sie nur für localhost und private Netzwerkadressen erlaubt.",
	"Using API key": "API-Schlüssel verwenden",
	Vault: "Vault",
	"Vault ID: {id}": "Vault-ID: {id}",
	"Vault limit reached. Upgrade for more vaults.":
		"Vault-Limit erreicht. Upgrade für mehr Vaults.",
	"Vault name": "Vault-Name",
	"Vault selection": "Vault-Auswahl",
	"Vendored dependencies": "Integrierte Abhängigkeiten",
	"Version: {version}": "Version: {version}",
	"Waiting for authorization — connected, this will complete instantly.":
		"Warte auf Autorisierung — verbunden, dies dauert nur einen Moment.",
	"Waiting for authorization — no live connection, checking every 30s.":
		"Warte auf Autorisierung — keine aktive Verbindung, Überprüfung alle 30 Sekunden.",
	"Warnings and errors (default)": "Warnungen und Fehler (Standard)",
	"WebSocket connected — live sync active": "WebSocket verbunden – Live-Synchronisierung aktiv",
	"What Engram does, and how to connect your vault, start to finish.":
		"Was Engram macht und wie du dein Vault verbindest, von Anfang bis Ende.",
	"What kind of feedback?": "Welche Art von Feedback?",
	"What's working, what's frustrating, what do you wish Engram did?":
		"Was funktioniert, was ist frustrierend, was wünschst du dir von Engram?",
	'When a sync replaces a note with a different version from the server, your version is saved in the folder "{folder}" at the top of your vault. Engram never syncs that folder, and you can delete it when you no longer need it. Move a file out of it to sync it as a new note.':
		'Wenn eine Synchronisierung eine Notiz durch eine andere Version vom Server ersetzt, wird deine Version im Ordner "{folder}" am Anfang deines Vaults gespeichert. Engram synchronisiert diesen Ordner nie, und du kannst ihn löschen, wenn du ihn nicht mehr brauchst. Bewege eine Datei aus diesem Ordner, um sie als neue Notiz zu synchronisieren.',
	"Where this vault syncs to. Each backend keeps its own sign-in.":
		"Wohin dieser Vault synchronisiert wird. Jedes Backend hat seine eigene Anmeldung.",
	"Will download {count} files.": {
		one: "Lädt {count} Datei herunter.",
		other: "Lädt {count} Dateien herunter.",
	},
	"Will upload {count} files.": {
		one: "Lädt {count} Datei hoch.",
		other: "Ladet {count} Dateien hoch.",
	},
	"You are about to:": "Du wirst folgendes tun:",
	"You are now pointing at a different cloud vault":
		"Du zeigst jetzt auf einen anderen Cloud-Vault",
	"You can close this and the sync keeps running in the background.":
		"Du kannst das Fenster schließen, die Synchronisierung läuft im Hintergrund weiter.",
	"You have {current}. Update to {target} or newer to keep syncing.":
		"Du hast {current}. Aktualisiere auf {target} oder neuer, um die Synchronisierung fortzusetzen.",
	"You've used all the attachment storage on your plan. Upgrade for more.":
		"Du hast den gesamten Speicherplatz für Anhänge in deinem Abonnement genutzt. Upgrade für mehr Speicher.",
	"Your code:": "Dein Code:",
	"Your feedback": "Dein Feedback",
	"Your files were uploaded, but nothing was deleted on the server because its full list could not be read. Run it again.":
		"Deine Dateien wurden hochgeladen, aber nichts wurde auf dem Server gelöscht, da die vollständige Liste nicht gelesen werden konnte. Starte es erneut.",
	"Your login expired. Sign in again in Engram settings to continue.":
		"Dein Login ist abgelaufen. Melde dich erneut in den Engram-Einstellungen an, um fortzufahren.",
	"Your plan's file limit is {limit}. Compress or split the file, then it will sync.":
		"Dein Plan hat eine Dateigrößenbeschränkung von {limit}. Komprimiere oder teile die Datei, dann wird sie synchronisiert.",
	"Your vault shares {percent} of its data with Engram":
		"Dein Vault teilt {percent} seiner Daten mit Engram",
	attachments: "Anhänge",
	exact: "exakt",
	files: "Dateien",
	folders: "Ordner",
	"match strength: {pct}%": "Übereinstimmungsstärke: {pct}%",
	"matches meaning. Finds notes that never use the words you typed.":
		"findet die Bedeutung. Findet Notizen, die die eingegebenen Wörter nicht verwenden.",
	"matches words and meaning together, plus this device. Widest results.":
		"findet Wörter und Bedeutung zusammen, plus dieses Gerät. Umfassendste Ergebnisse.",
	"matches your words and their other forms — 'run' finds 'running' — plus this device.":
		"findet deine Wörter und ihre anderen Formen – 'run' findet 'running' – plus dieses Gerät.",
	meaning: "Bedeutung",
	"meaning + exact": "Bedeutung + exakt",
	"not linked": "nicht verbunden",
	notes: "Notizen",
	"setup guide": "2. Verbinde dein Vault mit Engram",
	"sync is paused": "Synchronisierung pausiert",
	"syncing now": "Synchronisiert",
	unknown: "unbekannt",
	"waiting for a connection": "wartet auf eine Verbindung",
	"waiting for a plugin update": "Wartet auf ein Plugin-Update",
	"waiting to retry": "wartet auf Wiederholung",
	"{count} attachments": { one: "{count} Anhang", other: "{count} Anhänge" },
	"{count} attachments skipped. See Sync Center.": {
		one: "{count} Anhang übersprungen. Siehe Sync-Zentrale.",
		other: "{count} Anhänge übersprungen. Siehe Sync-Zentrale.",
	},
	"{count} attachments will be skipped: this server only accepts text files.": {
		one: "{count} Anhang wird übersprungen: dieser Server akzeptiert nur Textdateien.",
		other: "{count} Anhänge werden übersprungen: Dieser Server akzeptiert nur Textdateien.",
	},
	"{count} attempts": { one: "{count} Versuch", other: "{count} Versuche" },
	"{count} conflicts need resolution": {
		one: "{count} Konflikt muss gelöst werden",
		other: "{count} Konflikte müssen gelöst werden",
	},
	"{count} conflicts to resolve.": {
		one: "{count} Konflikt, der behoben werden muss.",
		other: "{count} Konflikte müssen gelöst werden.",
	},
	"{count} diverged": { one: "{count} abweichend", other: "{count} abweichend" },
	'{count} failed. Run "{command}" for details.': {
		one: '{count} fehlgeschlagen. Starte "{command}", um Details zu sehen.',
		other: '{count} fehlgeschlagen. Starte "{command}", um Details zu sehen.',
	},
	"{count} files": { one: "{count} Datei", other: "{count} Dateien" },
	"{count} files already up to date": {
		one: "{count} Datei ist bereits aktuell",
		other: "{count} Dateien sind bereits aktuell",
	},
	"{count} files are outside your vault, so Engram did not rename them. See the Sync Center.": {
		one: "Eine Datei liegt außerhalb deines Vaults, daher hat Engram sie nicht umbenannt. Sieh dir die Sync-Zentrale an.",
		other: "{count} Dateien liegen außerhalb deines Vaults, daher hat Engram sie nicht umbenannt. Sieh dir die Sync-Zentrale an.",
	},
	"{count} files are outside your vault, so they stay on this device and no longer sync. You can restore them in the Sync Center.":
		{
			one: "Eine Datei befindet sich außerhalb deines Vaults. Sie bleibt auf diesem Gerät und wird nicht mehr synchronisiert. Du kannst sie in der Sync-Zentrale wiederherstellen.",
			other: "{count} Dateien liegen außerhalb deines Vaults. Sie bleiben auf diesem Gerät und werden nicht mehr synchronisiert. Du kannst sie in der Sync-Zentrale wiederherstellen.",
		},
	"{count} files could not be placed here: this device already has files with the same names, apart from upper and lower case letters. See the Sync Center.":
		{
			one: "Eine Datei konnte hier nicht gespeichert werden: Dieses Gerät hat bereits eine Datei mit demselben Namen (Groß-/Kleinschreibung außer Acht genommen). Siehe die Sync-Zentrale.",
			other: "{count} Dateien konnten hier nicht gespeichert werden: Dieses Gerät hat bereits Dateien mit gleichen Namen (Groß-/Kleinschreibung außer Acht gelassen). Siehe die Sync-Zentrale.",
		},
	"{count} files not included in your plan": {
		one: "{count} Datei nicht in deinem Plan enthalten",
		other: "{count} Dateien nicht in deinem Plan enthalten",
	},
	"{count} files queued": {
		one: "{count} Datei in der Warteschlange",
		other: "{count} Dateien in der Warteschlange",
	},
	"{count} ignored": { one: "{count} ignoriert", other: "{count} ignoriert" },
	"{count} missing on server": {
		one: "{count} fehlt auf dem Server",
		other: "{count} fehlen auf dem Server",
	},
	"{count} need attention": {
		one: "{count} erfordert deine Aufmerksamkeit",
		other: "{count} erfordern deine Aufmerksamkeit",
	},
	"{count} notes": { one: "{count} Notiz", other: "{count} Notizen" },
	"{count} only on server": {
		one: "{count} nur auf dem Server",
		other: "{count} nur auf dem Server",
	},
	"{count} queued — {reason}": {
		one: "{count} in der Warteschlange — {reason}",
		other: "{count} in der Warteschlange — {reason}",
	},
	"{count} retrying": { one: "{count} Wiederholung", other: "{count} Wiederholungsversuche" },
	"{desc} — should not be synced": "{desc} — soll nicht synchronisiert werden",
	"{first} and {second}": "{first} und {second}",
	"{formatted} per day": "{formatted} pro Tag",
	"{label} ({count} queued)": {
		one: "{label} ({count} in der Warteschlange)",
		other: "{label} ({count} in der Warteschlange)",
	},
	"{n} of 5": "{n} von 5",
	"{path} is outside your vault, so it stays on this device and no longer syncs. You can restore it in the Sync Center.":
		"{path} liegt außerhalb deines Vaults, daher bleibt sie auf diesem Gerät und wird nicht mehr synchronisiert. Du kannst sie in der Sync-Zentrale wiederherstellen.",
	"▶ Watch on YouTube": "▶ Auf YouTube ansehen",
	"⚙️ Advanced": "⚙️ Erweitert",
	"⚠ Detected: {label}/ ({formatted} files)": "⚠ Erkannt: {label} ({formatted} Dateien)",
	"✓ Engram server reachable (v{version})": "✓ Engram-Server erreichbar (v{version})",
	"✓ {count} synced": { one: "✓ {count} synchronisiert", other: "✓ {count} synchronisiert" },
	"✕ {count} failed": { one: "✕ {count} fehlgeschlagen", other: "✕ {count} fehlgeschlagen" },
	"✗ couldn't reach a server at this URL": "✗ Kein Server unter dieser URL erreichbar",
	"✗ server responded but isn't an Engram server":
		"✗ Der Server antwortet, ist aber kein Engram-Server",
	"⤳ {count} skipped": { one: "⤳ {count} übersprungen", other: "⤳ {count} übersprungen" },
	"👋 Welcome": "👋 Willkommen",
	"💬 Feedback": "💬 Feedback",
	"🔄 Sync Center": "🔄 Sync-Zentrale",
	"🔌 Connection": "🔌 Verbindung",
};

export default de;
