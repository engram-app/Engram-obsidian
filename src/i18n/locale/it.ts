import type { Dict } from "..";

// Italiano
const it: Dict = {
	" (default)": " (predefinito)",
	"({count} errors)": {
		one: "({count} errore)",
		many: "({count} errori)",
		other: "({count} errori)",
	},
	"...": "...",
	'... "{name}" ...': '... "{name}" ...',
	"1 vault, 2 devices": "1 Vault, 2 dispositivi",
	"1. Make an account": "1. Crea un account",
	"10 GB attachments": "10 GB di allegati",
	"10 vaults, unlimited devices": "10 archivi, dispositivi illimitati",
	"2. Connect your vault to Engram": "2. Collega il tuo Vault a Engram",
	"3. Connect your AI": "3. Collega la tua AI",
	"50 GB attachments": "50 GB di allegati",
	"A browser window has opened. Sign in and enter this code to link your vault.":
		"Si è aperta una finestra del browser. Accedi e inserisci questo codice per collegare il tuo Vault.",
	"A folder named {path} already exists on the server, so this folder's notes were moved into it":
		"Una cartella chiamata {path} esiste già sul server, quindi le note di questa cartella sono state spostate al suo interno",
	"A frontmatter key could not be parsed as YAML.":
		"Una chiave del frontmatter non può essere interpretata come YAML.",
	"A note with that name already exists: {path}": "Esiste già una nota con quel nome: {path}",
	"A temporary server problem — retrying automatically.":
		"Un problema temporaneo del server — riprova automaticamente.",
	"A tool made this folder. It syncs because you chose to sync it.":
		"Uno strumento ha creato questa cartella. Si sincronizza perché hai scelto di sincronizzarla.",
	"AI / MCP setup guide": "Guida all'installazione AI / MCP",
	"AI searches": "Ricerche AI",
	"API key": "Chiave API",
	"API key access is turned off for this account. Sign in with your Engram account instead.":
		"L'accesso alla chiave API è disabilitato per questo account. Accedi con il tuo account Engram invece.",
	About: "Informazioni",
	"Accept it to keep syncing.": "Accettalo per continuare la sincronizzazione.",
	"Access token": "Token di accesso",
	"Account paused: Engram is not syncing": "Accounto in pausa: Engram non sta sincronizzando",
	"Account setup incomplete.": "Configurazione dell'account incompleta.",
	"Account suspended. Contact support.": "Account sospeso. Contatta l'assistenza.",
	"Activity ({count})": "Attività ({count})",
	"Add to ignores": "Aggiungi agli ignorati",
	"Added {pattern} to ignore patterns": "Aggiunto {pattern} ai modelli da ignorare",
	"Advanced sync options": "Opzioni di sincronizzazione avanzate",
	"All synced. Your vault and the cloud now match.":
		"Sincronizzazione completata. Il tuo vault e il cloud ora corrispondono.",
	"Already in sync. Nothing is deleted.": "Già sincronizzato. Niente viene eliminato.",
	"Already up to date. Nothing needed syncing.":
		"Già aggiornato. Non è necessario sincronizzare nulla.",
	"An unexpected error — retrying automatically.":
		"Si è verificato un errore inatteso — riprova automaticamente.",
	"Another note on the server already has this name. Rename this note and it will sync.":
		"Un'altra nota sul server ha già questo nome. Rinomina questa nota e si sincronizzerà.",
	"Attachment not accepted": "Allegato non accettato",
	"Attachment storage full": "Spazio di archiviazione degli allegati esaurito",
	"Attachment storage is full — upgrade for more.":
		"Lo spazio di archiviazione degli allegati è pieno, effettua l'upgrade per averne di più.",
	"Attachment sync is disabled for this account.":
		"La sincronizzazione degli allegati è disabilitata per questo account.",
	Attachments: "Allegati",
	"Attachments on this device": "Allegati su questo dispositivo",
	"Authenticated via Engram account (OAuth).": "Autenticato tramite account Engram (OAuth).",
	"Authenticated via manual API key.": "Autenticato tramite chiave API manuale.",
	Authentication: "Autenticazione",
	Back: "Indietro",
	"Bearer token from your Engram account.": "Token di accesso dal tuo account Engram.",
	Both: "Entrambe",
	Bug: "Bug",
	"Build output": "Output della build",
	"Can't reach the server — retrying automatically.":
		"Impossibile raggiungere il server — riprova automaticamente.",
	Cancel: "Annulla",
	Change: "Cambia",
	"Change vault": "Cambia Vault",
	"Check again": "Controlla di nuovo",
	"Check sync status": "Controlla lo stato della sincronizzazione",
	"Checking for changes.": "Controllo delle modifiche.",
	"Checking server…": "Controllo del server…",
	"Checking...": "Controllo in corso...",
	"Choose sync direction": "Scegli la direzione della sincronizzazione",
	Clear: "Cancella",
	"Clear all": "Pulisci tutto",
	"Clear key": "Cancella la chiave",
	"Clear search": "Cancella la ricerca",
	"Click to copy": "Clicca per copiare",
	"Click to sync": "Clicca per sincronizzare",
	Close: "Chiudi",
	"Cloud server": "Server cloud",
	"Code copied!": "Codice copiato!",
	"Comparing your vault with the cloud…": "Confronto del tuo Vault con il cloud…",
	Complete: "Completato",
	Confirm: "Conferma",
	"Confirm destructive sync": "Conferma sincronizzazione distruttiva",
	Conflict: "Conflitto",
	Confusing: "Confuso",
	"Connect any AI (MCP)": "Collega qualsiasi AI (MCP)",
	"Connect to Engram first to send feedback.":
		"Connettiti a Engram prima di inviare un feedback.",
	"Connected — live sync active": "Connesso — sincronizzazione attiva",
	"Connected — polling": "Connesso — in attesa",
	"Connected — waiting for first sync decision":
		"Connesso — in attesa della prima decisione di sincronizzazione",
	"Connection failed": "Connessione fallita",
	"Could not compare with the cloud. Check your connection.":
		"Impossibile confrontare con il cloud. Controlla la connessione.",
	"Could not create the vault — check your connection and try again.":
		"Impossibile creare il Vault — controlla la tua connessione e riprova.",
	"Could not load vaults: {error}": "Impossibile caricare gli archivi: {error}",
	"Could not reach Engram — check connection":
		"Impossibile raggiungere Engram — controlla la connessione",
	"Could not reach Engram. Check your connection, then check again.":
		"Impossibile raggiungere Engram. Controlla la tua connessione, poi riprova.",
	"Couldn't create vault — the name may be invalid or already in use.":
		"Impossibile creare il Vault — il nome potrebbe essere non valido o già in uso.",
	"Couldn't save a second copy": "Impossibile salvare una seconda copia",
	"Couldn't send your feedback, please try again.":
		"Impossibile inviare il tuo feedback, riprova.",
	Create: "Crea",
	"Create a hosted account at {signup}, or self-host the server ({guide}).":
		"Crea un account ospitato su {signup}, oppure ospita tu stesso il server ({guide}).",
	"Create a new empty vault on the server, then sync this Obsidian vault into it.":
		"Crea un nuovo vault vuoto sul server, quindi sincronizza questo vault Obsidian con esso.",
	"Custom patterns": "Modelli personalizzati",
	"Daily AI search limit reached. Free searches are shared across Obsidian, the web app and MCP. Upgrade for unlimited.":
		"Limite di ricerche AI giornaliere raggiunto. Le ricerche gratuite sono condivise tra Obsidian, l'app web e MCP. Aggiorna per ricerche illimitate.",
	"Debug (verbose)": "Debug (dettagliato)",
	"Delete all local files, then download from remote":
		"Elimina tutti i file locali, poi scaricali dal server",
	"Delete all on remote, then upload local files":
		"Elimina tutto sul server, poi carica i file locali",
	"Delete all {count} files currently on the server": {
		one: "Elimina tutti e {count} i file attualmente sul server",
		many: "Elimina tutti i file {count} attualmente sul server",
		other: "Elimina tutti e {count} i file attualmente sul server",
	},
	"Delete all {count} files in this vault": {
		one: "Elimina tutti i {count} file in questo Vault",
		many: "Elimina tutti i {count} file in questo Vault",
		other: "Elimina tutti i {count} file in questo Vault",
	},
	Deleted: "Eliminato",
	Deleting: "Eliminando",
	"Deleting {count} local files.": {
		one: "Eliminando {count} file locale.",
		many: "Eliminando {count} file locali.",
		other: "Eliminando {count} file locali.",
	},
	"Deleting {count} on the cloud.": {
		one: "Eliminando {count} dal cloud.",
		many: "Eliminando la versione {count} nel cloud.",
		other: "Eliminando {count} dal cloud.",
	},
	"Deletion not delivered yet, retrying": "Eliminazione non ancora eseguita, riprova",
	"Device limit reached. Disconnect a device or upgrade.":
		"Numero massimo di dispositivi raggiunto. Disconnetti un dispositivo o effettua l'upgrade.",
	"Device swap cooldown active. Wait or upgrade.":
		"Periodo di attesa per il cambio dispositivo attivo. Attendi o effettua l'upgrade.",
	Diagnostics: "Diagnostica",
	"Diagnostics detail": "Dettagli diagnostica",
	"Disconnect (clear login)": "Disconnetti (cancella l'accesso)",
	Disconnected: "Disconnesso",
	Dismiss: "Chiudi",
	Documentation: "Documentazione",
	Done: "Fatto",
	"Download everything": "Scarica tutto",
	"Download remote files without uploading the local":
		"Scarica i file remoti senza caricare quelli locali",
	"Download {count} files from the server": {
		one: "Scarica {count} file dal server",
		many: "Scarica {count} file dal server",
		other: "Scarica {count} file dal server",
	},
	Downloading: "Scaricando",
	"Downloading {count}.": {
		one: "Scaricamento {count}.",
		many: "Scaricamento {count}.",
		other: "Scaricamento {count}.",
	},
	"Engram Cloud": "Cloud Engram",
	"Engram Sync: new notes in {folder} are not uploaded, because {file} shows that a tool made this folder. To sync them, choose Sync anyway in the Advanced settings.":
		'Engram Sincronizzazione: le nuove {folder} non vengono caricate, perché {file} indica che uno strumento ha creato questa cartella. Per sincronizzarle, scegli "Sincronizza comunque" nelle impostazioni avanzate.',
	"Engram Sync: pulled {count} changes": {
		one: "Engram Sync: aggiornate {count} modifica",
		many: "Engram Sync: aggiornate le modifiche {count}",
		other: "Engram Sync: aggiornate {count} modifiche",
	},
	"Engram Sync: pulled {count} files from server": {
		one: "Engram Sync: scaricato {count} file dal server",
		many: "Engram Sync: scaricati {count} file dal server",
		other: "Engram Sync: scaricati {count} file dal server",
	},
	"Engram Sync: pulled {pulled}": "Engram Sync: scaricati {pulled}",
	"Engram Sync: pulled {pulled} (local extras deleted)":
		"Engram Sync: scaricati {pulled} (file extra locali eliminati)",
	"Engram Sync: pulled {pulled}, but {count} files could not be pulled. Open the sync log for details.":
		{
			one: "Engram Sincronizzazione: scaricati {pulled} file, ma non è stato possibile scaricare {count} file. Apri il registro di sincronizzazione per i dettagli.",
			many: "Engram Sincronizzazione: trasferiti {pulled}, ma {count} file non sono stati trasferiti. Apri il registro di sincronizzazione per i dettagli.",
			other: "Engram Sincronizzazione: scaricati {pulled}, ma {count} file non sono stati scaricati. Apri il registro di sincronizzazione per i dettagli.",
		},
	"Engram Sync: pulled {pulled}, but {count} local extras could not be deleted. Open the sync log for details.":
		{
			one: "Engram Sincronizzazione: scaricati {pulled}, ma {count} file locale non può essere eliminato. Apri il registro di sincronizzazione per i dettagli.",
			many: "Engram Sincronizzazione: scaricati {pulled}, ma {count} allegati locali non sono stati eliminati. Apri il registro di sincronizzazione per i dettagli.",
			other: "Engram Sincronizzazione: scaricati {pulled}, ma {count} allegati locali non sono stati eliminati. Apri il registro di sincronizzazione per i dettagli.",
		},
	"Engram Sync: pulled {pulled}, pushed {pushed}":
		"Engram Sync: scaricati {pulled}, inviati {pushed}",
	"Engram Sync: pushed {count} files": {
		one: "Engram Sync: inviato {count} file",
		many: "Engram Sync: sincronizzati {count} file",
		other: "Engram Sync: inviati {count} file",
	},
	"Engram Sync: pushed {pushed}": "Engram Sync: inviati {pushed}",
	'Engram Sync: renamed "{name}" (unsupported characters)':
		'Engram Sync: rinominato "{name}" (caratteri non supportati)',
	"Engram Sync: replaced remote with local ({pushed} uploaded)":
		"Engram Sync: sostituito il file remoto con quello locale ({pushed} caricati)",
	'Engram Sync: sync state for "{name}" was unreadable — using the on-disk copy.':
		'Engram Sync: lo stato di sincronizzazione di "{name}" non è leggibile, si sta usando la copia locale.',
	"Engram Sync: {count} items on the server were kept because they may have changed on this device during the sync. Delete the ones you do not want.":
		{
			one: "Engram Sincronizzazione: {count} elemento sul server è stato mantenuto perché potrebbe essere cambiato su questo dispositivo durante la sincronizzazione. Eliminalo se non lo vuoi.",
			many: "Engram Sincronizzazione: {count} elementi sono stati conservati sul server perché potrebbero essere cambiati su questo dispositivo durante la sincronizzazione. Elimina quelli che non ti servono.",
			other: "Engram Sincronizzazione: {count} elementi sul server sono stati mantenuti perché potrebbero essere cambiati su questo dispositivo durante la sincronizzazione. Elimina quelli che non vuoi.",
		},
	"Engram Sync: {count} notes on the server could not be deleted. Run it again.": {
		one: "Engram Sincronizzazione: {count} nota sul server non può essere eliminata. Riprova.",
		many: "Engram Sincronizzazione: {count} note sul server non possono essere eliminate. Riprova.",
		other: "Engram Sincronizzazione: {count} note sul server non possono essere eliminate. Riprova.",
	},
	"Engram Sync: {details}": "Sincronizzazione Engram: {details}",
	"Engram URL": "URL di Engram",
	"Engram Vault Sync {version} is available. {link}.":
		"Engram Vault Sync {version} disponibile. {link}.",
	"Engram could not check where this file is on your disk, so it did not move or delete it.":
		"Engram non è riuscito a verificare dove si trova questo file sul tuo disco, quindi non l'ha spostato né eliminato.",
	"Engram found {count} files that were imported from outside your vault into the {folders} folder by a sync bug, now fixed.":
		{
			one: "Engram ha trovato {count} file importato da fuori dal tuo Vault nella cartella {folders} a causa di un bug di sincronizzazione, ora corretto.",
			many: "Engram ha trovato {count} file importati da fuori dal tuo Vault nella cartella {folders} a causa di un bug di sincronizzazione, ora corretto.",
			other: "Engram ha trovato {count} file importati da fuori dal tuo Vault nella cartella {folders} a causa di un bug di sincronizzazione, ora corretto.",
		},
	"Engram is the backend that powers sync and semantic search.":
		"Engram è il backend che alimenta la sincronizzazione e la ricerca semantica.",
	"Engram search": "Ricerca Engram",
	"Engram server changed — sign in again to continue.":
		"Il server Engram è cambiato: accedi di nuovo per continuare.",
	"Engram sync: checking...": "Sincronizzazione Engram: in verifica...",
	"Engram sync: everything in sync": "Sincronizzazione Engram: tutto sincronizzato",
	"Engram sync: live sync requires a plugin update — please update the Engram vault sync plugin.":
		"Engram sincronizzazione: la sincronizzazione in tempo reale richiede un aggiornamento del plugin — aggiorna il plugin di sincronizzazione Engram.",
	"Engram sync: pulling all from server...":
		"Sincronizzazione Engram: scaricamento di tutto dal server...",
	"Engram sync: server does not support reconciliation (update backend)":
		"Sincronizzazione Engram: il server non supporta la riconciliazione (aggiorna il backend)",
	"Engram sync: sync failed": "Sincronizzazione Engram: errore",
	"Engram sync: syncing...": "Sincronizzazione Engram: in corso...",
	"Engram unreachable. Showing matches from this device only.":
		"Engram non raggiungibile. Mostra i risultati solo da questo dispositivo.",
	"Engram's {document} update, effective {date}.":
		"Aggiornamento di Engram per {document}, valido dal {date}.",
	"Engram: account paused": "Engram: accounto in pausa",
	"Engram: checked a moment ago. Try again in a few seconds.":
		"Engram: controllato un momento fa. Riprova tra qualche secondo.",
	"Engram: could not reach the server. We will keep checking automatically.":
		"Engram: impossibile raggiungere il server. Continueremo a controllare automaticamente.",
	"Engram: disconnected. Open Engram settings to reconnect.":
		"Engram: disconnesso. Apri le impostazioni di Engram per riconnetterti.",
	"Engram: error": "Engram: errore",
	"Engram: finish setup": "Engram: completa la configurazione",
	'Engram: frontmatter problem in "{name}"': 'Engram: problema con il frontmatter in "{name}"',
	"Engram: live": "Engram: attivo",
	"Engram: not connected": "Engram: non connesso",
	"Engram: offline": "Engram: offline",
	"Engram: offline ({count} queued)": {
		one: "Engram: offline ({count} in coda)",
		many: "Engram: offline ({count} in coda)",
		other: "Engram: offline ({count} in coda)",
	},
	"Engram: pending ({count})": "Engram: in attesa ({count})",
	"Engram: plan upgraded — syncing {count} attachments…": {
		one: "Engram: piano aggiornato — sincronizzando {count} allegato…",
		many: "Engram: piano aggiornato — sincronizzando {count} allegati…",
		other: "Engram: piano aggiornato — sincronizzando {count} allegati…",
	},
	"Engram: plugin settings file was corrupted and could not be recovered. You may need to reconnect in settings.":
		"Engram: il file delle impostazioni del plugin è corrotto e non può essere ripristinato. Potrebbe essere necessario ricollegare l'account nelle impostazioni.",
	"Engram: ready": "Engram: pronto",
	"Engram: recovered plugin settings from a backup after a corrupted save.":
		"Engram: ripristinate le impostazioni del plugin da una copia di backup dopo un salvataggio corrotto.",
	"Engram: settings tab failed to render ({error})":
		"Engram: impossibile visualizzare la scheda delle impostazioni ({error})",
	"Engram: sign in again on this device. Engram now keeps your login in this device's secure storage instead of the synced plugin settings.":
		"Engram: accedi di nuovo su questo dispositivo. Engram ora memorizza le tue credenziali nella memoria sicura di questo dispositivo, invece delle impostazioni del plugin sincronizzato.",
	"Engram: sign-in failed ({error})": "Engram: impossibile accedere ({error})",
	"Engram: signed out": "Engram: disconnesso",
	"Engram: still checking your last sign-in. Try again in a few seconds.":
		"Engram: controllo ancora la tua ultima sessione. Riprova tra qualche secondo.",
	"Engram: still refused by the server. We will keep checking automatically.":
		"Engram: ancora rifiutato dal server. Continueremo a controllare automaticamente.",
	"Engram: sync conflict on {path} — your local edit was saved as {copy}":
		"Engram: conflitto di sincronizzazione su {path} — la tua modifica locale è stata salvata come {copy}",
	"Engram: sync failed. Open the sync log for details.":
		"Engram: la sincronizzazione è fallita. Apri il registro di sincronizzazione per i dettagli.",
	"Engram: sync is not set up yet, so nothing in this vault will sync.":
		"Engram: la sincronizzazione non è ancora configurata, quindi nulla in questo Vault verrà sincronizzato.",
	"Engram: sync is paused. This edit was not synced. Choose a sync direction to resume.":
		"Engram: la sincronizzazione è in pausa. Questa modifica non è stata sincronizzata. Scegli una direzione di sincronizzazione per riprendere.",
	"Engram: sync paused": "Engram: sincronizzazione in pausa",
	"Engram: syncing": "Engram: sincronizzando",
	"Engram: syncing ({count})": "Engram: sincronizzando ({count})",
	"Engram: the server accepts this device again. Sync is resuming.":
		"Engram: il server accetta di nuovo questo dispositivo. La sincronizzazione è in ripresa.",
	"Engram: the server answered for a different account, so sync is paused. Your sign-in was kept. To fix this, sign out and sign in again in Engram settings.":
		"Engram: il server ha risposto per un altro account, quindi la sincronizzazione è in pausa. Il tuo accesso è stato mantenuto. Per risolvere, disconnettiti e accedi di nuovo nelle impostazioni di Engram.",
	'Engram: the server had a different version of {count} files. Your versions are in "{folder}".':
		{
			one: 'Engram: il server aveva una versione diversa di {count} file. La tua versione è in "{folder}".',
			many: 'Engram: il server aveva una versione diversa di {count} file. Le tue versioni sono in "{folder}".',
			other: 'Engram: il server aveva una versione diversa di {count} file. Le tue versioni sono in "{folder}".',
		},
	'Engram: the server had a different version of {count} notes. Your versions are in "{folder}".':
		{
			one: 'Engram: il server aveva una versione diversa di {count} nota. La tua versione è in "{folder}".',
			many: 'Engram: il server aveva una versione diversa di {count} note. Le tue versioni sono in "{folder}".',
			other: 'Engram: il server aveva una versione diversa di {count} note. Le tue versioni sono in "{folder}".',
		},
	"Engram: the server sent a sign-in link that is not https, so it was not opened.":
		"Engram: il server ha inviato un link di accesso non https, quindi non è stato aperto.",
	"Engram: this account is paused, so syncing is off. Your changes stay on this device. Contact {email} to get it restored.":
		"Engram: questo accounto è in pausa, quindi la sincronizzazione è disattivata. Le tue modifiche rimangono su questo dispositivo. Contatta {email} per riattivarlo.",
	"Engram: this plugin is too old to sync (needs {version} or newer). Update it to continue.":
		"Engram: questo plugin è troppo vecchio per sincronizzare (richiede {version} o versione successiva). Aggiornalo per continuare.",
	"Engram: this plugin is too old to sync. Update it to continue.":
		"Engram: questo plugin è troppo vecchio per sincronizzare. Aggiornalo per continuare.",
	"Engram: this plugin is too old to sync. {versions}":
		"Engram: questo plugin è troppo vecchio per la sincronizzazione. {versions}",
	"Engram: this vault no longer exists on the server. Pick or create a vault to continue.":
		"Engram: questo Vault non esiste più sul server. Seleziona o crea un Vault per continuare.",
	"Engram: this version of Obsidian cannot store your sign-in securely, so it is saved in the vault's plugin settings. Update Obsidian to keep it out of the vault folder.":
		"Engram: questa versione di Obsidian non può memorizzare in modo sicuro le tue credenziali, quindi vengono salvate nelle impostazioni del plugin nel Vault. Aggiorna Obsidian per evitare che finisca nella cartella del Vault.",
	"Engram: update required": "Engram: aggiornamento necessario",
	"Engram: your login expired — open Engram settings to reconnect.":
		"Engram: la tua sessione è scaduta: apri le impostazioni di Engram per ricollegarti.",
	"Engram: your server address uses http://, so your sign-in token travels unencrypted over the internet. Change it to https:// in Engram settings.":
		"Engram: l'indirizzo del tuo server utilizza http://, quindi il tuo token di accesso viene trasmesso non crittografato su internet. Modificalo in https:// nelle impostazioni di Engram.",
	"Engram: your server or login changed, so the last sign-in was not used. Sign in again if you still need it.":
		"Engram: il tuo server o l'accesso sono cambiati, quindi l'ultimo accesso non è stato utilizzato. Accedi di nuovo se necessario.",
	"Engram: your server runs version {version}, which is too old for this plugin, so sync cannot connect. Update the server to {min} or newer.":
		"Engram: il tuo server utilizza la versione {version}, che è troppo vecchia per questo plugin, quindi la sincronizzazione non può connettersi. Aggiorna il server alla versione {min} o successiva.",
	"Engram: {count} attachments skipped. See Sync Center for why.": {
		one: "Engram: {count} allegato saltato. Consulta il Centro di sincronizzazione per il motivo.",
		many: "Engram: {count} allegati saltati. Consulta il Centro di sincronizzazione per i dettagli.",
		other: "Engram: {count} allegati saltati. Consulta il Centro di sincronizzazione per il motivo.",
	},
	"Engram: {count} files failed to sync{detail} — open Sync Center": {
		one: "Engram: impossibile sincronizzare {count} file{detail} — apri il Centro di sincronizzazione",
		many: "Engram: impossibile sincronizzare {count} file{detail} — apri il Centro di sincronizzazione",
		other: "Engram: impossibile sincronizzare {count} file{detail} — apri il Centro di sincronizzazione",
	},
	"Engram: {count} notes have frontmatter problems. Open Sync Center to fix.": {
		one: "Engram: {count} nota presenta problemi nel frontmatter. Apri il Centro di sincronizzazione per risolverli.",
		many: "Engram: {count} note presentano problemi nel frontmatter. Apri il Centro di sincronizzazione per risolverli.",
		other: "Engram: {count} note hanno problemi nel frontmatter. Apri il Centro di sincronizzazione per risolverli.",
	},
	"Engram: ⚠ {count} sync errors": {
		one: "Engram: ⚠ {count} errore di sincronizzazione",
		many: "Engram: ⚠ {count} errori di sincronizzazione",
		other: "Engram: ⚠ {count} errori di sincronizzazione",
	},
	"Enter a name for the new vault": "Inserisci un nome per il nuovo vault",
	"Enter an API key first": "Inserisci prima una chiave API",
	Error: "Errore",
	"Error: {error}": "Errore: {error}",
	"Errors only": "Errori",
	"Everything is in sync": "Tutto è sincronizzato",
	"Failed to start device flow. Check your Engram URL and try again.":
		"Impossibile avviare il processo di autorizzazione. Controlla l'URL di Engram e riprova.",
	"Failed to switch vault: {error}": "Impossibile passare al vault: {error}",
	"File exceeds the {limit} limit": "Il file supera il limite di {limit}",
	"File not found locally: {path}": "File non trovato localmente: {path}",
	"File too large for your plan.": "File troppo grande per il tuo piano.",
	"File type not accepted": "Tipo di file non accettato",
	"Files that will be deleted:": "File che verranno eliminati:",
	"Filter by folder…": "Filtra per cartella…",
	"Filter by tags…": "Filtra per tag…",
	"Finish setting up your account at app.engram.page to start syncing.":
		"Completa la configurazione del tuo account su app.engram.page per iniziare la sincronizzazione.",
	"Finish sync setup": "Completa la configurazione della sincronizzazione",
	"Finished with some errors. Open the sync log to see what failed.":
		"Completata con alcuni errori. Apri il registro di sincronizzazione per vedere cosa è fallito.",
	"First sync, this may take a moment.":
		"Prima sincronizzazione, potrebbe richiedere un momento.",
	"Folder limit reached": "Limite di cartelle raggiunto",
	"Folder limit reached. New empty folders stay on this device. Delete folders or upgrade.":
		"Limite di cartelle raggiunto. Le nuove cartelle vuote rimangono su questo dispositivo. Elimina cartelle o effettua l'upgrade.",
	"Folder limit reached. Notes and files in new folders stay on this device. Delete folders or upgrade.":
		"Limite di cartelle raggiunto. Note e file in nuove cartelle rimangono su questo dispositivo. Elimina cartelle o effettua l'upgrade.",
	Free: "Gratuito",
	"From {path}": "Da {path}",
	"Frontmatter could not be parsed": "Impossibile analizzare il frontmatter",
	"Frontmatter isn't valid YAML.": "Il frontmatter non è un YAML valido.",
	'Frontmatter key "{key}" could not be parsed as YAML.':
		'La chiave del frontmatter "{key}" non può essere interpretata come YAML.',
	"Frontmatter needs a fix": "Il frontmatter necessita di una correzione",
	"Generate new code": "Genera un nuovo codice",
	"Getting set up": "Configurazione",
	"Getting started…": "Inizializzazione…",
	"GitHub Sponsors": "GitHub Sponsors",
	"How do you feel about Engram?": "Cosa ne pensi di Engram?",
	Idea: "Idea",
	"If this plugin saves you time, consider supporting development.":
		"Se questo plugin ti fa risparmiare tempo, considera di supportare lo sviluppo.",
	Ignore: "Ignora",
	"Ignore patterns": "Modelli da ignorare",
	"Ignored ({count})": "Ignorato ({count})",
	"Ignored {path} — won't sync until restored from Sync Center.":
		"Ignorato {path} — non verrà sincronizzato finché non verrà ripristinato dal Centro di sincronizzazione.",
	"Imported from outside your vault": "Importati dall'esterno del tuo Vault",
	Info: "Informazioni",
	"Invalid API key": "Chiave API non valida",
	"It's OK to email me about this": "Puoi scrivermi via email a riguardo",
	"Join our Discord": "Unisciti al nostro Discord",
	Keyword: "Parola chiave",
	"Last sync: {when}": "Ultima sincronizzazione: {when}",
	"Learn more": "Scopri di più",
	"License: {name}": "Licenza: {name}",
	"Limit reached. Upgrade to continue.": "Limite raggiunto. Aggiorna per continuare.",
	"Link Claude, Cursor, ChatGPT, or any MCP app so it can read and write your notes. ":
		"Collega Claude, Cursor, ChatGPT o qualsiasi app MCP per permettergli di leggere e scrivere le tue note ",
	"Link Obsidian to Engram": "Collega Obsidian a Engram",
	"Live sync did not connect in time. Try again in a moment.":
		"La sincronizzazione in tempo reale non si è connessa in tempo. Riprova tra un momento.",
	"Live sync was refused for this account, so the comparison can't run. Check your plan or update the plugin.":
		"La sincronizzazione in tempo reale è stata rifiutata per questo account, quindi il confronto non può essere eseguito. Controlla il tuo piano o aggiorna il plugin.",
	"Loading vaults…": "Caricamento archivi…",
	"Love it": "Mi piace",
	"Make new vault": "Crea un nuovo Vault",
	"Manage account": "Gestisci l'account",
	"Minimum severity that ships while diagnostics are on. Higher levels send fewer lines. Default: Warnings and errors.":
		"Livello minimo di gravità quando le diagnostiche sono attive. Livelli superiori inviano meno informazioni. Predefinito: Avvisi ed errori.",
	"Missing on the server": "Non presente sul server",
	"Name already taken": "Nome già utilizzato",
	"Needs attention ({count})": "Richiede attenzione ({count})",
	"Network unavailable": "Rete non disponibile",
	"New files here are not uploaded: only tools use this folder name. Files already synced keep syncing.":
		"I nuovi file qui non vengono caricati: solo gli strumenti utilizzano questo nome di cartella. I file già sincronizzati continuano a sincronizzarsi.",
	"New files here are not uploaded: {file} shows that a tool made this folder. Files already synced keep syncing.":
		"I nuovi file qui non vengono caricati: {file} indica che uno strumento ha creato questa cartella. I file già sincronizzati continuano a sincronizzarsi.",
	"New here? Watch the setup video": "Sei nuovo qui? Guarda il video di configurazione",
	"New vault": "Nuovo Vault",
	"No activity yet. Push or pull to see entries here.":
		"Nessuna attività ancora. Effettua una sincronizzazione per vedere le voci.",
	"No files ignored. Use the ignore button on a failure row to stop syncing it.":
		'Nessun file ignorato. Usa il pulsante "ignora" su una riga con errori per interrompere la sincronizzazione.',
	"No other vaults available.": "Nessun altro archivio disponibile.",
	"No results found": "Nessun risultato trovato",
	"No source path for this result": "Nessun percorso di origine per questo risultato",
	"No sync activity this session.": "Nessuna attività di sincronizzazione in questa sessione.",
	"No vault is selected. Pick a vault in Engram settings.":
		"Nessun Vault è selezionato. Scegli un Vault nelle impostazioni di Engram.",
	"No vaults found — first sync will create one":
		"Nessun archivio trovato — la prima sincronizzazione ne creerà uno",
	"Not approved yet. Approve the link in your browser, then check again.":
		"Non ancora approvato. Approva il link nel tuo browser, poi controlla di nuovo.",
	"Not configured": "Non configurato",
	"Not connected yet. Click to open settings and link this vault.":
		"Non ancora connesso. Clicca per aprire le impostazioni e collegare questo Vault.",
	"Not connected. Enter your Engram server URL below to start syncing.":
		"Non connesso. Inserisci l'URL del tuo server Engram qui sotto per iniziare la sincronizzazione.",
	"Not now": "Non ora",
	"Not signed in, or the session expired. Sign in again in Engram settings.":
		"Non sei autenticato, oppure la sessione è scaduta. Effettua nuovamente l'accesso nelle impostazioni di Engram.",
	"Not signed in. Click to open settings and reconnect.":
		"Non ancora connesso. Clicca per aprire le impostazioni e riconnetterti.",
	"Not synced on your plan ({count})": "Non sincronizzato nel tuo piano ({count})",
	"Not syncing: this account is paused. Contact {email}.":
		"Non sincronizzando: questo accounto è in pausa. Contatta {email}.",
	"Not syncing: this plugin version is too old (needs {version} or newer). Click to update.":
		"Non in sincronizzazione: questa versione del plugin è troppo vecchia (richiede {version} o superiore). Clicca per aggiornare.",
	"Not syncing: this plugin version is too old. Click to update.":
		"Non in sincronizzazione: questa versione del plugin è troppo vecchia. Clicca per aggiornare.",
	"Note couldn't be processed": "Impossibile elaborare la nota",
	"Note limit reached. Upgrade to keep adding notes.":
		"Numero massimo di note raggiunto. Aggiorna per continuare ad aggiungere note.",
	"Note not synced locally": "La nota non è sincronizzata localmente",
	"Notes on this device": "Note su questo dispositivo",
	"Notes stored": "Note salvate",
	"Nothing in this vault syncs until you choose how to merge it with the server.":
		"Nessuna nota in questo Vault viene sincronizzata finché non scegli come fonderla con il server.",
	"Nothing is deleted.": "Niente viene eliminato.",
	"Nothing needs your attention. 🎉": "Non ci sono problemi da risolvere. 🎉",
	"Nothing to sync yet — this vault is empty on both sides. Start syncing and everything you write appears on your other devices.":
		"Al momento non c'è nulla da sincronizzare: questo Vault è vuoto su entrambi i lati. Inizia la sincronizzazione e tutto ciò che scrivi apparirà sui tuoi altri dispositivi.",
	"Nothing to sync yet: every file here is on your ignore list. Start syncing and everything you write appears on your other devices.":
		"Nessun file da sincronizzare: ogni file qui è nella tua lista di esclusione. Inizia la sincronizzazione e tutto ciò che scrivi apparirà sui tuoi altri dispositivi.",
	"Nothing was deleted: another sync is still running. Try again when it finishes.":
		"Nessun elemento è stato eliminato: un'altra sincronizzazione è ancora in corso. Riprova quando termina.",
	"Nothing was deleted: the full list of notes could not be read from the server. Try again.":
		"Nessun elemento è stato eliminato: non è stato possibile leggere l'elenco completo delle note dal server. Riprova.",
	"Nothing will be deleted.": "Nulla verrà eliminato.",
	"Nothing will be removed from this device.": "Nulla verrà eliminato da questo dispositivo.",
	"Only part of the vault was pulled: the full list could not be read from the server. Try again.":
		"Solo una parte del Vault è stata scaricata: non è stato possibile leggere l'elenco completo dal server. Riprova.",
	Open: "Apri",
	"Open Connection": "Apri la connessione",
	"Open Engram": "Apri Engram",
	"Open Engram settings": "Apri le impostazioni di Engram",
	"Open Engram to check your vault and confirm everything synced.":
		"Apri Engram per controllare il tuo vault e confermare che tutto sia stato sincronizzato.",
	"Open connection tab": "Apri la scheda connessione",
	"Open note": "Apri la nota",
	"Open search sidebar": "Apri la barra laterale di ricerca",
	"Open sync center": "Apri il Centro di sincronizzazione",
	"Open sync setup": "Apri la configurazione di sincronizzazione",
	"Open the file to resolve the conflict, then sync again.":
		"Apri il file per risolvere il conflitto, poi sincronizza di nuovo.",
	"Opens your browser to sign in, or create an account if you don't have one yet, then links this vault.":
		"Apre il tuo browser per accedere, oppure crea un account se non ne hai ancora uno, quindi collega questo vault.",
	"Or authenticate with a token instead of signing in.":
		"Oppure autenticati con un token invece di accedere.",
	"Paths to skip (one per line). Folder patterns end with /. Built-in: {configDir}/, .trash/, .git/":
		"Percorsi da escludere (uno per riga). I modelli di cartella terminano con /. Predefiniti: {configDir}/, .trash/, .git/",
	"Pick a vault": "Scegli un Vault",
	"Pick a vault (previous: '{name}' not found)":
		"Scegli un Vault (precedente: '{name}' non trovato)",
	"Pick a vault (previous: id {id} not found)":
		"Scegli un Vault (precedente: id {id} non trovato)",
	"Pick a vault to sync with. We will recalculate the sync preview after you choose.":
		"Scegli un Vault da sincronizzare. Ricalcoleremo l'anteprima della sincronizzazione dopo la tua scelta.",
	"Plan usage": "Utilizzo del piano",
	Plans: "Piani",
	"Privacy Policy": "Informativa sulla privacy",
	Pro: "Pro",
	"Pull all aborted: another sync is running. Try again when it finishes.":
		"Download interrotto: un'altra sincronizzazione è in corso. Riprova quando termina.",
	"Pull all failed: {error}": "Pull di tutti i file fallito: {error}",
	"Pull all from server (force overwrite)": "Scarica tutto dal server (sovrascrivi forzatamente)",
	Pulled: "Ricevuto",
	"Push entire vault": "Sincronizza l'intero Vault",
	Pushed: "Inviato",
	"Python virtual environment": "Ambiente virtuale Python",
	"Read it": "Leggilo",
	"Real-time sync": "Sincronizzazione in tempo reale",
	"Reconnect your account to resume syncing.":
		"Ricollega il tuo account per riprendere la sincronizzazione.",
	Refresh: "Aggiorna",
	"Remote vault": "Vault remoto",
	"Remove tag {tag}": "Rimuovi il tag {tag}",
	"Replacing the remote stopped early: the ignore list changed during sync. Some remote notes were not removed; run it again.":
		"Sostituzione remota interrotta prematuramente: la lista di ignorati è cambiata durante la sincronizzazione. Alcune note remote non sono state eliminate; riprova.",
	"Report an issue": "Segnala un problema",
	"Report an issue on GitHub": "Segnala un problema su GitHub",
	"Request failed ({status})": "Richiesta fallita ({status})",
	Restore: "Ripristina",
	"Restored {path} — will sync on next push.":
		"Ripristinato {path} — verrà sincronizzato al prossimo aggiornamento.",
	"Retry all now": "Riprova tutto adesso",
	"Retrying automatically ({count})": "Tentativo automatico ({count})",
	"Review and accept": "Esamina e accetta",
	"Run in background": "Esegui in background",
	"Run your own Engram server": "Gestisci il tuo server Engram",
	"Safe choice: combines both sides, nothing is deleted.":
		"Scelta sicura: combina entrambe le parti, niente viene eliminato.",
	Save: "Salva",
	"Search across all vaults at once": "Cerca in tutti gli archivi contemporaneamente",
	"Search all your notes": "Cerca tutte le tue note",
	"Search failed — check connection": "Ricerca fallita — controlla la connessione",
	"Search settings": "Impostazioni di ricerca",
	"Search your vault…": "Cerca nel tuo Vault…",
	"See full pricing": "Vedi i prezzi completi",
	"See the AI setup guide": "Consulta la guida per la configurazione dell'AI",
	"Select which vault this plugin syncs with.":
		"Seleziona il Vault con cui questo plugin si sincronizza.",
	"Self-hosted": "Autogestito",
	Semantic: "Semantica",
	"Semantic search": "Ricerca semantica",
	Send: "Invia",
	"Send debug logs. Note content stays private.":
		"Invia i log di debug. Il contenuto delle note rimane privato.",
	"Send detailed sync, vault, and connection activity to the server for troubleshooting, with distributed tracing on requests. Metadata only, never note content. Turns itself off after 24 hours.":
		"Invia al server informazioni dettagliate sulla sincronizzazione, sul Vault e sull'attività di connessione per la risoluzione dei problemi, con tracciamento distribuito delle richieste. Solo metadati, mai il contenuto delle note. Si disattiva dopo 24 ore.",
	"Send feedback": "Invia un feedback",
	"Sending…": "Invio…",
	"Server error": "Errore del server",
	"Server error ({status}) — check Engram logs":
		"Errore del server ({status}) — controlla i log di Engram",
	"Server unreachable — changes will sync when connected":
		"Server non raggiungibile — le modifiche verranno sincronizzate quando connesso",
	"Set up sync for this vault": "Configura la sincronizzazione per questo Vault",
	"Setup is not finished — nothing will sync until you choose a sync direction. Click to finish.":
		"La configurazione non è completa: nulla verrà sincronizzato finché non scegli una direzione di sincronizzazione. Clicca per completare.",
	"Show files ({count}) ▾": "Mostra file ({count}) ▾",
	"Show sync log": "Mostra il registro di sincronizzazione",
	"Showing {count} entries": {
		one: "Mostrando {count} elemento",
		many: "Mostrando {count} elementi",
		other: "Mostrando {count} elementi",
	},
	"Sign in": "Accedi",
	"Sign in (or enter your server URL and key) on the connection tab, then run your first sync.":
		"Apri la scheda connessione.",
	"Sign in or create an account": "Accedi o crea un account",
	"Sign out": "Disconnetti",
	"Sign-in expired": "Sessione scaduta",
	"Sign-in required to load vaults": "Richiede l'accesso per caricare gli archivi",
	"Signed in as {email}": "Accesso come {email}",
	"Skip new files": "Salta i nuovi file",
	Skipped: "Saltato",
	"Some may be originals that were moved there. Open the folder to check them and move any back where they belong. Engram will not change them.":
		"Alcuni potrebbero essere originali spostati lì. Apri la cartella per controllarli e spostali dove devono essere. Engram non li modificherà.",
	"Source: {link}": "Sorgente: {link}",
	"Start syncing": "Inizia la sincronizzazione",
	Starter: "Starter",
	"Starting...": "Inizio...",
	Stats: "Statistiche",
	"Support development": "Supporta lo sviluppo",
	"Switch to sign in": "Passa all'accesso",
	"Switch vault": "Passa a un altro Vault",
	"Switched to {mode}.": "Passato a {mode}.",
	Sync: "Sincronizza",
	"Sync anyway": "Sincronizza comunque",
	"Sync complete": "Sincronizzazione completata",
	"Sync failed": "Sincronizzazione fallita",
	"Sync in progress...": "Sincronizzazione in corso...",
	"Sync log": "Registro sincronizzazioni",
	"Sync now": "Sincronizza adesso",
	"Sync paused — click to choose a sync direction":
		"Sincronizzazione in pausa — clicca per scegliere la direzione della sincronizzazione",
	"Sync preview": "Anteprima della sincronizzazione",
	"Sync server": "Server di sincronizzazione",
	"Sync these now": "Sincronizza ora",
	"Sync...": "Sincronizza...",
	"Synced. Some attachments were skipped (see below).":
		"Sincronizzato. Alcuni allegati sono stati saltati (vedi sotto).",
	"Syncing attachments": "Sincronizzazione degli allegati",
	"Syncing your vault": "Sincronizzazione del tuo vault",
	"Syncing...": "Sincronizzazione in corso...",
	"Syncing…": "Sincronizzazione in corso…",
	"Tell us anything": "Dicci qualsiasi cosa",
	"Temporary errors. These clear themselves once the server recovers.":
		"Errori temporanei. Spariranno quando il server tornerà operativo.",
	"Terms of Service": "Termini di servizio",
	"Thanks, we read every message.": "Grazie, leggiamo ogni messaggio.",
	"That does not look like a complete server address. Include the scheme, for example http://127.0.0.1:4000":
		"Sembra che l'indirizzo del server sia incompleto. Includi lo schema, ad esempio http://127.0.0.1:4000",
	"That does not look like an Engram API key (expected {prefix}…).":
		"Non sembra una chiave API di Engram (previsto {prefix}…).",
	"The Engram server no longer accepts this plugin version (it needs {version} or newer), so notes are not being sent or received. Changes made on this device stay here until you update.":
		"Il server Engram non accetta più questa versione del plugin (è necessaria la versione {version} o successiva), quindi le note non vengono inviate o ricevute. Le modifiche apportate su questo dispositivo rimangono qui finché non aggiorni.",
	"The Engram server no longer accepts this plugin version, so notes are not being sent or received. Changes made on this device stay here until you update.":
		"Il server Engram non accetta più questa versione del plugin, quindi le note non vengono inviate o ricevute. Le modifiche apportate su questo dispositivo rimangono qui finché non aggiorni.",
	"The Engram server no longer accepts this plugin version. {versions} Changes made on this device stay here until you update.":
		"Il server Engram non accetta più questa versione del plugin. {versions} Le modifiche apportate su questo dispositivo rimangono qui finché non aggiorni.",
	"The download failed. Edits to this file stay on this device until it works.":
		"Il download è fallito. Le modifiche a questo file rimangono su questo dispositivo finché non funziona.",
	"The file is over the server's size limit. Compress or split it, then it will sync.":
		"Il file supera il limite di dimensione del server. Comprimilo o dividilo, poi verrà sincronizzato.",
	"The file is too large for the server.": "Il file è troppo grande per il server.",
	"The note synced, but its frontmatter could not be fully parsed. Open it to fix the highlighted line.":
		"La nota è stata sincronizzata, ma il suo frontmatter non è stato completamente analizzato. Aprila per correggere la riga evidenziata.",
	"The server couldn't process this note. Check its contents, then edit and save to try again.":
		"Il server non è riuscito a elaborare questa nota. Controlla il contenuto, poi modificala e salvala per riprovare.",
	"The server does not accept this type of file. It will retry if the file changes.":
		"Il server non accetta questo tipo di file. Riproverà se il file cambia.",
	"The server lost this file's stored content and will try to restore it. Nothing on this device was changed.":
		"Il server ha perso il contenuto di questo file e tenterà di ripristinarlo. Nulla è cambiato su questo dispositivo.",
	"The server took too long to respond. Try again.":
		"Il server ha impiegato troppo tempo per rispondere. Riprova.",
	"The sync stopped because you switched to another vault. Run it again if you still want it.":
		"La sincronizzazione si è interrotta perché hai cambiato Vault. Riavvia se vuoi continuare.",
	"The vault changed while loading. Close this and try again.":
		"Il Vault è cambiato durante il caricamento. Chiudi e riprova.",
	"These files are fine. Each card below says why they did not sync.":
		"Questi file sono corretti. Ogni scheda qui sotto spiega perché non sono stati sincronizzati.",
	"These files are in new folders. They stay on this device and sync once there is room. Delete folders or upgrade.":
		"Questi file sono in nuove cartelle. Rimangono su questo dispositivo e vengono sincronizzati quando c'è spazio. Elimina cartelle o effettua l'upgrade.",
	"They came from:": "Provengono da:",
	"This account is paused, so notes are not being sent or received. Changes made on this device stay here. Contact {email} to get it restored. Syncing resumes by itself once it is.":
		"Questo accounto è in pausa, quindi le note non vengono inviate o ricevute. Le modifiche effettuate su questo dispositivo rimangono qui. Contatta {email} per riattivarlo. La sincronizzazione riprenderà automaticamente quando sarà attivo.",
	"This account was deleted. Contact support if that is wrong.":
		"Questo account è stato eliminato. Contatta l'assistenza se non è corretto.",
	"This address uses http://, so your sign-in token travels unencrypted. Only use it on a network you trust, or switch to https://.":
		"Questo indirizzo utilizza http://, quindi il tuo token di accesso viene trasmesso non crittografato. Usalo solo su una rete di cui ti fidi, oppure passa a https://.",
	"This cannot be undone.": "Questa operazione non è annullabile.",
	"This code expired before the link finished. Generate a new code to try again.":
		"Questo codice è scaduto prima che il collegamento fosse completato. Genera un nuovo codice per riprovare.",
	"This device blocks the storage Engram needs to sync. On iPhone and iPad, Lockdown Mode does this: turn it off for Obsidian, then restart Obsidian.":
		"Questo dispositivo blocca lo spazio di archiviazione necessario a Engram per la sincronizzazione. Su iPhone e iPad, la modalità Lockdown lo fa: disattivala per Obsidian, poi riavvia Obsidian.",
	"This device's vault is empty. Download {what} from the server?":
		"Il Vault di questo dispositivo è vuoto. Vuoi scaricare {what} dal server?",
	"This file is outside your vault, so Engram did not rename it. Rename it to {path} yourself and it will sync again.":
		"Questo file è al di fuori del tuo Vault, quindi Engram non l'ha rinominato. Rinominarlo tu stesso con {path} e si sincronizzerà di nuovo.",
	"This file type isn't accepted by this server.":
		"Questo tipo di file non è accettato da questo server.",
	"This note could not be processed and was skipped.":
		"Questa nota non può essere elaborata ed è stata saltata.",
	"This note differs from the one on the server, and saving a copy of your version failed. Nothing was overwritten. Free up some space or shorten the note's name, then sync again.":
		"Questa nota è diversa da quella sul server, e il salvataggio di una copia della tua versione è fallito. Nulla è stato sovrascritto. Libera spazio o accorcia il nome della nota, quindi sincronizza di nuovo.",
	"This server is self-hosted, so feedback is not collected here. ":
		"Questo server è ospitato privatamente, quindi il feedback non viene raccolto qui. ",
	"This server isn't accepting this attachment for your account.":
		"Questo server non accetta questo allegato per il tuo account.",
	"This vault": "Questo Vault",
	"This vault is empty on the server. Upload your {what}?":
		"Questo Vault è vuoto sul server. Vuoi caricare {what}?",
	"Too large for the server": "Troppo grande per il server",
	"Too many connected Obsidian vaults. Disconnect one or upgrade.":
		"Troppi archivi Obsidian collegati. Disconnetti uno o effettua l'upgrade.",
	"Too many requests. Wait a moment and try again.":
		"Troppe richieste. Attendi un momento e riprova.",
	"Type {keyword} to confirm:": "Digita {keyword} per confermare:",
	"Unknown error": "Errore sconosciuto",
	"Unlimited AI searches": "Ricerche AI illimitate",
	"Unlimited vaults": "Archivi illimitati",
	"Unresolved conflict": "Conflitto non risolto",
	Untitled: "Senza titolo",
	Update: "Aggiorna",
	"Update in settings": "Aggiorna nelle impostazioni",
	"Update required, not syncing": "Aggiornamento necessario, non in sincronizzazione",
	"Update required: Engram is not syncing":
		"Aggiornamento necessario: Engram non è in sincronizzazione",
	Upgrade: "Aggiorna",
	"Upload everything": "Carica tutto",
	"Upload local files without downloading the remote":
		"Carica i file locali senza scaricare quelli remoti",
	"Upload {count} files from this vault": {
		one: "Carica {count} file da questo Vault",
		many: "Carica {count} file da questo Vault",
		other: "Carica {count} file da questo Vault",
	},
	Uploading: "Caricamento",
	"Uploading {count}.": {
		one: "Caricamento {count}.",
		many: "Caricamento {count}.",
		other: "Caricamento {count}.",
	},
	"Uploads {up}, downloads {down}.": "Upload {up}, download {down}.",
	"Use https:// for this server. Plain http:// would send your sign-in token unencrypted over the internet, so it is only allowed for localhost and private network addresses.":
		"Usa https:// per questo server. L'utilizzo di http:// invierebbe il tuo token di accesso non crittografato su internet, quindi è consentito solo per localhost e indirizzi di rete privata.",
	"Using API key": "Utilizzo della chiave API",
	Vault: "Vault",
	"Vault ID: {id}": "ID del Vault: {id}",
	"Vault limit reached. Upgrade for more vaults.":
		"Limite di Vault raggiunto. Aggiorna per avere più Vault.",
	"Vault name": "Nome del vault",
	"Vault selection": "Selezione del vault",
	"Vendored dependencies": "Dipendenze incluse",
	"Version: {version}": "Versione: {version}",
	"Waiting for authorization — connected, this will complete instantly.":
		"In attesa di autorizzazione — connesso, il processo si completerà immediatamente.",
	"Waiting for authorization — no live connection, checking every 30s.":
		"In attesa di autorizzazione — nessuna connessione attiva, controllo ogni 30 secondi.",
	"Warnings and errors (default)": "Avvisi ed errori (predefinito)",
	"WebSocket connected — live sync active":
		"WebSocket connesso — sincronizzazione in tempo reale attiva",
	"What Engram does, and how to connect your vault, start to finish.":
		"Cosa fa Engram e come collegare il tuo Vault, dall'inizio alla fine.",
	"What kind of feedback?": "Che tipo di feedback?",
	"What's working, what's frustrating, what do you wish Engram did?":
		"Cosa funziona, cosa frustra, cosa vorresti che Engram facesse?",
	'When a sync replaces a note with a different version from the server, your version is saved in the folder "{folder}" at the top of your vault. Engram never syncs that folder, and you can delete it when you no longer need it. Move a file out of it to sync it as a new note.':
		'Quando una sincronizzazione sostituisce una nota con una versione diversa dal server, la tua versione viene salvata nella cartella "{folder}" nella parte superiore del tuo Vault. Engram non sincronizza mai quella cartella, e puoi eliminarla quando non ti serve più. Sposta un file fuori da essa per sincronizzarlo come una nuova nota.',
	"Where this vault syncs to. Each backend keeps its own sign-in.":
		"Dove questo Vault viene sincronizzato. Ogni backend ha il suo sistema di accesso.",
	"Will download {count} files.": {
		one: "Scaricherà {count} file.",
		many: "Scaricherà {count} file.",
		other: "Scaricherà {count} file.",
	},
	"Will upload {count} files.": {
		one: "Caricherà {count} file.",
		many: "Caricherà {count} di file.",
		other: "Caricherà {count} file.",
	},
	"You are about to:": "Stai per:",
	"You are now pointing at a different cloud vault":
		"Attualmente stai puntando a un Vault cloud diverso",
	"You can close this and the sync keeps running in the background.":
		"Puoi chiudere questa finestra e la sincronizzazione continuerà in background.",
	"You have {current}. Update to {target} or newer to keep syncing.":
		"Hai la versione {current}. Aggiorna alla versione {target} o successiva per continuare la sincronizzazione.",
	"You've used all the attachment storage on your plan. Upgrade for more.":
		"Hai esaurito lo spazio di archiviazione degli allegati del tuo piano. Aggiorna per averne di più.",
	"Your code:": "Il tuo codice:",
	"Your feedback": "Il tuo feedback",
	"Your files were uploaded, but nothing was deleted on the server because its full list could not be read. Run it again.":
		"I tuoi file sono stati caricati, ma nulla è stato eliminato sul server perché non è stato possibile leggere l'elenco completo. Riprova.",
	"Your login expired. Sign in again in Engram settings to continue.":
		"La tua sessione è scaduta. Accedi di nuovo nelle impostazioni di Engram per continuare.",
	"Your plan's file limit is {limit}. Compress or split the file, then it will sync.":
		"Il limite di file del tuo piano è {limit}. Comprimi o dividi il file, poi verrà sincronizzato.",
	"Your vault shares {percent} of its data with Engram":
		"Il tuo vault condivide {percent} dei suoi dati con Engram",
	attachments: "allegati",
	exact: "esatto",
	files: "file",
	folders: "cartelle",
	"match strength: {pct}%": "livello di corrispondenza: {pct}%",
	"matches meaning. Finds notes that never use the words you typed.":
		"corrisponde al significato. Trova note che non usano le parole che hai digitato.",
	"matches words and meaning together, plus this device. Widest results.":
		"corrisponde a parole e significato insieme, più questo dispositivo. Risultati più ampi.",
	"matches your words and their other forms — 'run' finds 'running' — plus this device.":
		'corrisponde alle tue parole e alle loro altre forme – "run" trova "running" – più questo dispositivo.',
	meaning: "significato",
	"meaning + exact": "significato + esatto",
	"not linked": "non collegato",
	notes: "note",
	"setup guide": "2. Collega il tuo archivio a Engram",
	"sync is paused": "la sincronizzazione è in pausa",
	"syncing now": "sincronizzando",
	unknown: "sconosciuto",
	"waiting for a connection": "in attesa di connessione",
	"waiting for a plugin update": "in attesa di un aggiornamento del plugin",
	"waiting to retry": "in attesa di riprovare",
	"{count} attachments": {
		one: "{count} allegato",
		many: "{count} allegati",
		other: "{count} allegati",
	},
	"{count} attachments skipped. See Sync Center.": {
		one: "{count} allegato saltato. Vedi Centro di sincronizzazione.",
		many: "{count} allegati saltati. Vedi il Centro di sincronizzazione.",
		other: "{count} allegati saltati. Vedi il Centro di sincronizzazione.",
	},
	"{count} attachments will be skipped: this server only accepts text files.": {
		one: "{count} allegato verrà saltato: questo server accetta solo file di testo.",
		many: "{count} allegati verranno saltati: questo server accetta solo file di testo.",
		other: "{count} allegati verranno saltati: questo server accetta solo file di testo.",
	},
	"{count} attempts": {
		one: "{count} tentativo",
		many: "{count} tentativi",
		other: "{count} tentativi",
	},
	"{count} conflicts need resolution": {
		one: "{count} conflitto da risolvere",
		many: "{count} conflitti da risolvere",
		other: "{count} conflitti da risolvere",
	},
	"{count} conflicts to resolve.": {
		one: "{count} conflitto da risolvere.",
		many: "{count} conflitti da risolvere.",
		other: "{count} conflitti da risolvere.",
	},
	"{count} diverged": {
		one: "{count} divergente",
		many: "{count} diverso",
		other: "{count} divergenti",
	},
	'{count} failed. Run "{command}" for details.': {
		one: '{count} fallito. Esegui "{command}" per i dettagli.',
		many: '{count} fallito. Consulta "{command}" per i dettagli.',
		other: '{count} falliti. Consulta "{command}" per i dettagli.',
	},
	"{count} files": { one: "{count} file", many: "{count} file", other: "{count} file" },
	"{count} files already up to date": {
		one: "{count} file già aggiornato",
		many: "{count} file già aggiornati",
		other: "{count} file già aggiornati",
	},
	"{count} files are outside your vault, so Engram did not rename them. See the Sync Center.": {
		one: "{count} file è al di fuori del tuo Vault, quindi Engram non l'ha rinominato. Vedi il Centro di sincronizzazione.",
		many: "{count} file sono al di fuori del tuo Vault, quindi Engram non li ha rinominati. Vedi il Centro di sincronizzazione.",
		other: "{count} file sono al di fuori del tuo Vault, quindi Engram non li ha rinominati. Vedi il Centro di sincronizzazione.",
	},
	"{count} files are outside your vault, so they stay on this device and no longer sync. You can restore them in the Sync Center.":
		{
			one: "{count} file è al di fuori del tuo Vault, quindi rimane su questo dispositivo e non viene più sincronizzato. Puoi ripristinarlo nel Centro di sincronizzazione.",
			many: "{count} file sono al di fuori del tuo Vault, quindi rimangono su questo dispositivo e non vengono più sincronizzati. Puoi ripristinarli nel Centro di sincronizzazione.",
			other: "{count} file sono al di fuori del tuo Vault, quindi rimangono su questo dispositivo e non vengono più sincronizzati. Puoi ripristinarli nel Centro di sincronizzazione.",
		},
	"{count} files could not be placed here: this device already has files with the same names, apart from upper and lower case letters. See the Sync Center.":
		{
			one: "Un file non può essere salvato qui: questo dispositivo ha già un file con lo stesso nome (ma con lettere maiuscole/minuscole diverse). Vedi il Centro di sincronizzazione.",
			many: "{count} file non possono essere salvati qui: questo dispositivo ha già file con lo stesso nome (ma con lettere maiuscole o minuscole diverse). Vedi il Centro di sincronizzazione.",
			other: "{count} file non possono essere salvati qui: questo dispositivo ha già file con lo stesso nome (ma con lettere maiuscole/minuscole diverse). Vedi il Centro di sincronizzazione.",
		},
	"{count} files not included in your plan": {
		one: "{count} file non incluso nel tuo piano",
		many: "{count} file non inclusi nel tuo piano",
		other: "{count} file non inclusi nel tuo piano",
	},
	"{count} files queued": {
		one: "{count} file in coda",
		many: "{count} file in coda",
		other: "{count} file in coda",
	},
	"{count} ignored": {
		one: "{count} ignorato",
		many: "{count} ignorati",
		other: "{count} ignorati",
	},
	"{count} missing on server": {
		one: "{count} mancante sul server",
		many: "{count} mancanti sul server",
		other: "{count} mancanti sul server",
	},
	"{count} need attention": {
		one: "{count} richiede attenzione",
		many: "{count} richiedono attenzione",
		other: "{count} richiedono attenzione",
	},
	"{count} notes": { one: "{count} nota", many: "{count} note", other: "{count} note" },
	"{count} only on server": {
		one: "{count} solo sul server",
		many: "{count} solo sul server",
		other: "{count} solo sul server",
	},
	"{count} queued — {reason}": {
		one: "{count} in coda — {reason}",
		many: "{count} in coda — {reason}",
		other: "{count} in coda — {reason}",
	},
	"{count} retrying": {
		one: "{count} tentativo in corso",
		many: "{count} tentativo",
		other: "{count} in riprova",
	},
	"{desc} — should not be synced": "{desc} — non deve essere sincronizzato",
	"{first} and {second}": "{first} e {second}",
	"{formatted} per day": "{formatted} al giorno",
	"{label} ({count} queued)": {
		one: "{label} ({count} in coda)",
		many: "{label} ({count} in coda)",
		other: "{label} ({count} in coda)",
	},
	"{n} of 5": "{n} su 5",
	"{path} is outside your vault, so it stays on this device and no longer syncs. You can restore it in the Sync Center.":
		"{path} è al di fuori del tuo Vault, quindi rimane su questo dispositivo e non si sincronizza più. Puoi ripristinarlo nel Centro di sincronizzazione.",
	"▶ Watch on YouTube": "▶ Guarda su YouTube",
	"⚙️ Advanced": "⚙️ Avanzate",
	"⚠ Detected: {label}/ ({formatted} files)": "⚠ Rilevato: {label} ({formatted} file)",
	"✓ Engram server reachable (v{version})": "✓ Server Engram raggiungibile (v{version})",
	"✓ {count} synced": {
		one: "✓ {count} archivio sincronizzato",
		many: "✓ {count} sincronizzati",
		other: "✓ {count} sincronizzati",
	},
	"✕ {count} failed": {
		one: "✕ {count} fallito",
		many: "✕ {count} fallito",
		other: "✕ {count} falliti",
	},
	"✗ couldn't reach a server at this URL": "✗ Impossibile raggiungere un server a questo URL",
	"✗ server responded but isn't an Engram server":
		"✗ Il server ha risposto, ma non è un server Engram",
	"⤳ {count} skipped": {
		one: "⤳ {count} saltato",
		many: "⤳ {count} saltati",
		other: "⤳ {count} saltati",
	},
	"👋 Welcome": "👋 Benvenuto",
	"💬 Feedback": "💬 Feedback",
	"🔄 Sync Center": "🔄 Centro di sincronizzazione",
	"🔌 Connection": "🔌 Connessione",
};

export default it;
