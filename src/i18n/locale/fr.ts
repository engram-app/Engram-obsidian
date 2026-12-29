import type { Dict } from "..";

// Français
const fr: Dict = {
	" (default)": " (par défaut)",
	"({count} errors)": {
		one: "({count} erreur)",
		many: "({count} erreurs)",
		other: "({count} erreurs)",
	},
	"...": "...",
	'... "{name}" ...': '... "{name}" ...',
	"1 vault, 2 devices": "1 coffre, 2 appareils",
	"1. Make an account": "1. Crée un compte",
	"10 GB attachments": "10 Go de pièces jointes",
	"10 vaults, unlimited devices": "10 coffres, nombre illimité d'appareils",
	"2. Connect your vault to Engram": "2. Connecte ton coffre à Engram",
	"3. Connect your AI": "3. Connecte ton IA",
	"50 GB attachments": "50 Go de pièces jointes",
	"A browser window has opened. Sign in and enter this code to link your vault.":
		"Une fenêtre de navigateur s'est ouverte. Connecte-toi et entre ce code pour associer ton coffre.",
	"A folder named {path} already exists on the server, so this folder's notes were moved into it":
		"Un dossier nommé {path} existe déjà sur le serveur, donc les notes de ce dossier ont été déplacées dedans",
	"A frontmatter key could not be parsed as YAML.":
		"Une clé du frontmatter n'a pas pu être interprétée comme du YAML.",
	"A note with that name already exists: {path}": "Une note avec ce nom existe déjà : {path}",
	"A temporary server problem — retrying automatically.":
		"Un problème temporaire du serveur — nouvelle tentative automatique.",
	"A tool made this folder. It syncs because you chose to sync it.":
		"Un outil a créé ce dossier. Il se synchronise parce que tu as choisi de le synchroniser.",
	"AI / MCP setup guide": "Guide de configuration IA / MCP",
	"AI searches": "Recherches IA",
	"API key": "Clé API",
	"API key access is turned off for this account. Sign in with your Engram account instead.":
		"L'accès à la clé API est désactivé pour ce compte. Connecte-toi avec ton compte Engram à la place.",
	About: "À propos",
	"Accept it to keep syncing.": "Accepte-la pour continuer la synchronisation.",
	"Access token": "Jeton d'accès",
	"Account paused: Engram is not syncing": "Compte suspendu: Engram n'est pas synchronisé",
	"Account setup incomplete.": "Configuration du compte incomplète.",
	"Account suspended. Contact support.": "Compte suspendu. Contacte le support.",
	"Activity ({count})": "Activité ({count})",
	"Add to ignores": "Ajouter aux ignorés",
	"Added {pattern} to ignore patterns": "Ajouté {pattern} aux motifs à ignorer",
	"Advanced sync options": "Options de synchronisation avancées",
	"All synced. Your vault and the cloud now match.":
		"Tout est synchronisé. Ton coffre et le cloud sont maintenant identiques.",
	"Already in sync. Nothing is deleted.": "Déjà synchronisé. Rien n'est supprimé.",
	"Already up to date. Nothing needed syncing.": "Déjà à jour. Rien à synchroniser.",
	"An unexpected error — retrying automatically.":
		"Une erreur inattendue — nouvelle tentative automatique.",
	"Another note on the server already has this name. Rename this note and it will sync.":
		"Une autre note sur le serveur a déjà ce nom. Renomme cette note et elle sera synchronisée.",
	"Attachment not accepted": "Pièce jointe non acceptée",
	"Attachment storage full": "Espace de stockage des pièces jointes saturé",
	"Attachment storage is full — upgrade for more.":
		"L'espace de stockage des pièces jointes est plein — passe à un abonnement supérieur pour plus d'espace.",
	"Attachment sync is disabled for this account.":
		"La synchronisation des pièces jointes est désactivée pour ce compte.",
	Attachments: "Pièces jointes",
	"Attachments on this device": "Pièces jointes sur cet appareil",
	"Authenticated via Engram account (OAuth).": "Authentifié via ton compte Engram (OAuth).",
	"Authenticated via manual API key.": "Authentifié via une clé API manuelle.",
	Authentication: "Authentification",
	Back: "Retour",
	"Bearer token from your Engram account.": "Token d'accès de ton compte Engram.",
	Both: "Les deux",
	Bug: "Bogue",
	"Build output": "Sortie de build",
	"Can't reach the server — retrying automatically.":
		"Impossible de contacter le serveur — nouvelle tentative automatique.",
	Cancel: "Annuler",
	Change: "Modifier",
	"Change vault": "Changer de coffre",
	"Check again": "Vérifier à nouveau",
	"Check sync status": "Vérifier le statut de la synchronisation",
	"Checking for changes.": "Vérification des modifications.",
	"Checking server…": "Vérification du serveur…",
	"Checking...": "Vérification en cours...",
	"Choose sync direction": "Choisis le sens de la synchronisation",
	Clear: "Effacer",
	"Clear all": "Effacer tout",
	"Clear key": "Effacer la clé",
	"Clear search": "Effacer la recherche",
	"Click to copy": "Cliquer pour copier",
	"Click to sync": "Cliquer pour synchroniser",
	Close: "Fermer",
	"Cloud server": "Serveur cloud",
	"Code copied!": "Code copié !",
	"Comparing your vault with the cloud…": "Comparaison de ton coffre avec le cloud…",
	Complete: "Terminé",
	Confirm: "Confirmer",
	"Confirm destructive sync": "Confirmer la synchronisation destructive",
	Conflict: "Conflit",
	Confusing: "Confus",
	"Connect any AI (MCP)": "Connecte n'importe quelle IA (MCP)",
	"Connect to Engram first to send feedback.": "Connecte-toi à Engram pour envoyer un retour.",
	"Connected — live sync active": "Connecté — synchronisation active",
	"Connected — polling": "Connecté — en cours de vérification",
	"Connected — waiting for first sync decision":
		"Connecté — en attente de la première décision de synchronisation",
	"Connection failed": "Connexion échouée",
	"Could not compare with the cloud. Check your connection.":
		"Impossible de comparer avec le cloud. Vérifie ta connexion.",
	"Could not create the vault — check your connection and try again.":
		"Impossible de créer le coffre — vérifie ta connexion et réessaie.",
	"Could not load vaults: {error}": "Impossible de charger les coffres : {error}",
	"Could not reach Engram — check connection":
		"Impossible de contacter Engram — vérifie ta connexion",
	"Could not reach Engram. Check your connection, then check again.":
		"Impossible de contacter Engram. Vérifie ta connexion, puis vérifie à nouveau.",
	"Couldn't create vault — the name may be invalid or already in use.":
		"Impossible de créer le coffre — le nom est peut-être invalide ou déjà utilisé.",
	"Couldn't save a second copy": "Impossible de sauvegarder une deuxième copie",
	"Couldn't send your feedback, please try again.":
		"Impossible d'envoyer ton feedback, essaie à nouveau.",
	Create: "Créer",
	"Create a hosted account at {signup}, or self-host the server ({guide}).":
		"Crée un compte chez {signup}, ou héberge le serveur toi-même ({guide}).",
	"Create a new empty vault on the server, then sync this Obsidian vault into it.":
		"Crée un nouveau coffre vide sur le serveur, puis synchronise ce coffre Obsidian avec lui.",
	"Custom patterns": "Motifs personnalisés",
	"Daily AI search limit reached. Free searches are shared across Obsidian, the web app and MCP. Upgrade for unlimited.":
		"La limite de recherche IA quotidienne est atteinte. Les recherches gratuites sont partagées entre Obsidian, l'application web et MCP. Passe à la version payante pour un nombre illimité.",
	"Debug (verbose)": "Débogage (détaillé)",
	"Delete all local files, then download from remote":
		"Supprimer tous les fichiers locaux, puis télécharger depuis le serveur",
	"Delete all on remote, then upload local files":
		"Supprime tout sur le serveur, puis télécharge les fichiers locaux",
	"Delete all {count} files currently on the server": {
		one: "Supprimer tous les {count} fichiers actuellement sur le serveur",
		many: "Supprimer tous les fichiers {count} actuellement sur le serveur",
		other: "Supprimer les {count} fichiers actuellement sur le serveur",
	},
	"Delete all {count} files in this vault": {
		one: "Supprimer tous les {count} fichier dans ce coffre",
		many: "Supprimer tous les fichiers {count} dans ce coffre",
		other: "Supprimer les {count} fichiers de ce coffre",
	},
	Deleted: "Supprimé",
	Deleting: "Suppression",
	"Deleting {count} local files.": {
		one: "Suppression de {count} fichier local.",
		many: "Suppression de {count} Mo de fichiers locaux.",
		other: "Suppression de {count} fichiers locaux.",
	},
	"Deleting {count} on the cloud.": {
		one: "Suppression de {count} sur le cloud.",
		many: "Suppression de la version {count} sur le cloud.",
		other: "Suppression de {count} éléments dans le cloud.",
	},
	"Deletion not delivered yet, retrying": "Suppression non effectuée, nouvelle tentative",
	"Device limit reached. Disconnect a device or upgrade.":
		"Limite de périphériques atteinte. Déconnecte un appareil ou passe à une offre supérieure.",
	"Device swap cooldown active. Wait or upgrade.":
		"Période de refroidissement pour le changement d'appareil active. Attends ou passe à un abonnement supérieur.",
	Diagnostics: "Diagnostics",
	"Diagnostics detail": "Détails des diagnostics",
	"Disconnect (clear login)": "Déconnecter (effacer la connexion)",
	Disconnected: "Déconnecté",
	Dismiss: "Fermer",
	Documentation: "Documentation",
	Done: "Terminé",
	"Download everything": "Télécharger tout",
	"Download remote files without uploading the local":
		"Télécharge les fichiers distants sans télécharger les fichiers locaux",
	"Download {count} files from the server": {
		one: "Télécharger {count} fichier du serveur",
		many: "Télécharge {count} fichiers depuis le serveur",
		other: "Télécharge {count} fichiers du serveur",
	},
	Downloading: "Téléchargement",
	"Downloading {count}.": {
		one: "Téléchargement {count}.",
		many: "Téléchargement {count}.",
		other: "Téléchargement {count}.",
	},
	"Engram Cloud": "Serveur Engram",
	"Engram Sync: new notes in {folder} are not uploaded, because {file} shows that a tool made this folder. To sync them, choose Sync anyway in the Advanced settings.":
		'Engram Synchronisation : les nouvelles notes dans {folder} ne sont pas synchronisées, car {file} indique qu\'un outil a créé ce dossier. Pour les synchroniser, choisis "Synchroniser quand même" dans les paramètres avancés.',
	"Engram Sync: pulled {count} changes": {
		one: "Engram Sync : {count} modification synchronisée",
		many: "Engram Sync : {count} modifications récupérées",
		other: "Engram Sync : {count} modifications synchronisées",
	},
	"Engram Sync: pulled {count} files from server": {
		one: "Engram Sync : {count} fichier téléchargé depuis le serveur",
		many: "Engram Sync : {count} fichiers récupérés du serveur",
		other: "Engram Sync : {count} fichiers téléchargés depuis le serveur",
	},
	"Engram Sync: pulled {pulled}": "Engram Sync : synchronisation reçue ({pulled})",
	"Engram Sync: pulled {pulled} (local extras deleted)":
		"Engram Sync : synchronisation reçue ({pulled}) (fichiers supplémentaires locaux supprimés)",
	"Engram Sync: pulled {pulled}, but {count} files could not be pulled. Open the sync log for details.":
		{
			one: "Engram Synchronisation : {pulled} fichiers récupérés, mais {count} fichier n'a pas pu être récupéré. Ouvre le journal de synchronisation pour plus de détails.",
			many: "Engram Synchronisation : {pulled} fichiers récupérés, mais {count} fichiers n'ont pas pu l'être. Ouvre le journal de synchronisation pour plus de détails.",
			other: "Engram Synchronisation : {pulled} fichiers récupérés, mais {count} fichiers n'ont pas pu l'être. Ouvre le journal de synchronisation pour plus de détails.",
		},
	"Engram Sync: pulled {pulled}, but {count} local extras could not be deleted. Open the sync log for details.":
		{
			one: "Engram Synchronisation : {pulled} éléments téléchargés, mais {count} élément local ne peut pas être supprimé. Ouvre le journal de synchronisation pour plus de détails.",
			many: "Engram Synchronisation : {pulled} éléments récupérés, mais {count} éléments locaux n'ont pas pu être supprimés. Ouvre le journal de synchronisation pour plus de détails.",
			other: "Engram Synchronisation : {pulled} éléments récupérés, mais {count} pièces jointes locales n'ont pas pu être supprimées. Ouvre le journal de synchronisation pour plus de détails.",
		},
	"Engram Sync: pulled {pulled}, pushed {pushed}":
		"Engram : téléchargé {pulled}, envoyé {pushed}",
	"Engram Sync: pushed {count} files": {
		one: "Engram Sync : {count} fichier synchronisé",
		many: "Engram Sync : {count} fichiers synchronisés",
		other: "Engram Sync : {count} fichiers synchronisés",
	},
	"Engram Sync: pushed {pushed}": "Engram Sync : synchronisation envoyée ({pushed})",
	'Engram Sync: renamed "{name}" (unsupported characters)':
		'Engram Sync : renommé "{name}" (caractères non pris en charge)',
	"Engram Sync: replaced remote with local ({pushed} uploaded)":
		"Engram Sync : fichier distant remplacé par le fichier local ({pushed} téléchargé)",
	'Engram Sync: sync state for "{name}" was unreadable — using the on-disk copy.':
		"Engram Sync : l'état de synchronisation de \"{name}\" n'a pas pu être lu — copie utilisée depuis le disque.",
	"Engram Sync: {count} items on the server were kept because they may have changed on this device during the sync. Delete the ones you do not want.":
		{
			one: "Engram Synchronisation : {count} élément sur le serveur a été conservé car il a peut-être été modifié sur cet appareil pendant la synchronisation. Supprime ceux que tu ne veux pas.",
			many: "Engram Synchronisation : {count} éléments sur le serveur ont été conservés car ils ont peut-être été modifiés sur cet appareil pendant la synchronisation. Supprime ceux que tu ne veux pas.",
			other: "Engram Synchronisation : {count} éléments sur le serveur ont été conservés car ils ont peut-être été modifiés sur cet appareil pendant la synchronisation. Supprime ceux que tu ne veux pas.",
		},
	"Engram Sync: {count} notes on the server could not be deleted. Run it again.": {
		one: "Engram Synchronisation : {count} note sur le serveur n'a pas pu être supprimée. Relance la synchronisation.",
		many: "Engram Synchronisation : {count} notes sur le serveur n'ont pas pu être supprimées. Relance-la.",
		other: "Engram Synchronisation : {count} notes sur le serveur n'ont pas pu être supprimées. Relance la synchronisation.",
	},
	"Engram Sync: {details}": "Synchronisation Engram : {details}",
	"Engram URL": "URL Engram",
	"Engram Vault Sync {version} is available. {link}.":
		"Engram Vault Sync {version} est disponible. {link}.",
	"Engram could not check where this file is on your disk, so it did not move or delete it.":
		"Engram n'a pas pu vérifier où se trouve ce fichier sur ton disque, il ne l'a donc pas déplacé ni supprimé.",
	"Engram found {count} files that were imported from outside your vault into the {folders} folder by a sync bug, now fixed.":
		{
			one: "Engram a trouvé {count} fichier qui a été importé de l'extérieur de ton coffre dans le dossier {folders} à cause d'un bug de synchronisation, maintenant corrigé.",
			many: "Engram a trouvé {count} fichiers qui ont été importés depuis l'extérieur de ton coffre dans le dossier {folders} à cause d'un bug de synchronisation, maintenant corrigé.",
			other: "Engram a trouvé {count} fichiers qui ont été importés de l'extérieur de ton coffre dans le dossier {folders} à cause d'un bug de synchronisation, maintenant corrigé.",
		},
	"Engram is the backend that powers sync and semantic search.":
		"Engram est le serveur qui gère la synchronisation et la recherche sémantique.",
	"Engram search": "Recherche Engram",
	"Engram server changed — sign in again to continue.":
		"Le serveur Engram a changé — reconnecte-toi pour continuer.",
	"Engram sync: checking...": "Synchronisation Engram : vérification en cours...",
	"Engram sync: everything in sync": "Synchronisation Engram : tout est synchronisé",
	"Engram sync: live sync requires a plugin update — please update the Engram vault sync plugin.":
		"Engram : la synchronisation en temps réel nécessite une mise à jour du plugin — mets à jour le plugin Engram Vault Sync.",
	"Engram sync: pulling all from server...":
		"Synchronisation Engram : téléchargement de tout depuis le serveur...",
	"Engram sync: server does not support reconciliation (update backend)":
		"Synchronisation Engram : le serveur ne prend pas en charge la réconciliation (mettre à jour le serveur)",
	"Engram sync: sync failed": "Engram : la synchronisation a échoué",
	"Engram sync: syncing...": "Synchronisation Engram : synchronisation en cours...",
	"Engram unreachable. Showing matches from this device only.":
		"Engram inaccessible. Affiche les correspondances de ce périphérique uniquement.",
	"Engram's {document} update, effective {date}.":
		"Mise à jour de Engram pour {document}, entrée en vigueur le {date}.",
	"Engram: account paused": "Engram: compte suspendu",
	"Engram: checked a moment ago. Try again in a few seconds.":
		"Engram: vérifié il y a un instant. Réessaie dans quelques secondes.",
	"Engram: could not reach the server. We will keep checking automatically.":
		"Engram: impossible de contacter le serveur. Nous continuerons à vérifier automatiquement.",
	"Engram: disconnected. Open Engram settings to reconnect.":
		"Engram : déconnecté. Ouvre les paramètres Engram pour te reconnecter.",
	"Engram: error": "Engram : erreur",
	"Engram: finish setup": "Engram : terminer la configuration",
	'Engram: frontmatter problem in "{name}"': 'Engram : problème de frontmatter dans "{name}"',
	"Engram: live": "Engram : actif",
	"Engram: not connected": "Engram : non connecté",
	"Engram: offline": "Engram : hors ligne",
	"Engram: offline ({count} queued)": {
		one: "Engram : hors ligne ({count} en attente)",
		many: "Engram: hors ligne ({count} en attente)",
		other: "Engram: hors ligne ({count} en attente)",
	},
	"Engram: pending ({count})": "Engram : en attente ({count})",
	"Engram: plan upgraded — syncing {count} attachments…": {
		one: "Engram : plan amélioré — synchronisation de {count} pièce jointe…",
		many: "Engram : plan amélioré — synchronisation de {count} pièces jointes…",
		other: "Engram : plan amélioré — synchronisation de {count} pièces jointes…",
	},
	"Engram: plugin settings file was corrupted and could not be recovered. You may need to reconnect in settings.":
		"Engram : le fichier de paramètres du plugin est corrompu et ne peut pas être restauré. Tu devras peut-être te reconnecter dans les paramètres.",
	"Engram: ready": "Engram : prêt",
	"Engram: recovered plugin settings from a backup after a corrupted save.":
		"Engram: paramètres du plugin restaurés à partir d'une sauvegarde après une sauvegarde corrompue.",
	"Engram: settings tab failed to render ({error})":
		"Engram : l'onglet des paramètres n'a pas pu être affiché ({error})",
	"Engram: sign in again on this device. Engram now keeps your login in this device's secure storage instead of the synced plugin settings.":
		"Engram : connecte-toi à nouveau sur cet appareil. Engram conserve maintenant tes informations de connexion dans le stockage sécurisé de cet appareil, au lieu des paramètres du plugin synchronisé.",
	"Engram: sign-in failed ({error})": "Engram : échec de la connexion ({error})",
	"Engram: signed out": "Engram : déconnecté",
	"Engram: still checking your last sign-in. Try again in a few seconds.":
		"Engram: vérification de ta dernière connexion. Réessaie dans quelques secondes.",
	"Engram: still refused by the server. We will keep checking automatically.":
		"Engram: toujours refusé par le serveur. Nous continuerons à vérifier automatiquement.",
	"Engram: sync conflict on {path} — your local edit was saved as {copy}":
		"Engram : conflit de synchronisation sur {path} — ta modification locale a été enregistrée sous le nom {copy}",
	"Engram: sync failed. Open the sync log for details.":
		"Engram : la synchronisation a échoué. Ouvre le journal de synchronisation pour plus de détails.",
	"Engram: sync is not set up yet, so nothing in this vault will sync.":
		"Engram : la synchronisation n'est pas encore configurée, donc rien dans ce coffre ne sera synchronisé.",
	"Engram: sync is paused. This edit was not synced. Choose a sync direction to resume.":
		"Engram : la synchronisation est interrompue. Cette modification n'a pas été synchronisée. Choisis un sens de synchronisation pour reprendre.",
	"Engram: sync paused": "Engram : synchronisation interrompue",
	"Engram: syncing": "Engram : synchronisation",
	"Engram: syncing ({count})": "Engram : synchronisation ({count})",
	"Engram: the server accepts this device again. Sync is resuming.":
		"Engram: le serveur accepte à nouveau cet appareil. La synchronisation reprend.",
	"Engram: the server answered for a different account, so sync is paused. Your sign-in was kept. To fix this, sign out and sign in again in Engram settings.":
		"Engram : le serveur a répondu pour un autre compte, la synchronisation est donc en pause. Ta connexion a été conservée. Pour corriger cela, déconnecte-toi puis reconnecte-toi dans les paramètres Engram.",
	'Engram: the server had a different version of {count} files. Your versions are in "{folder}".':
		{
			one: 'Engram : le serveur avait une version différente de {count} fichier. Tes versions sont dans "{folder}".',
			many: 'Engram : le serveur avait une version différente de {count} de fichiers. Tes versions sont dans "{folder}".',
			other: 'Engram : le serveur avait une version différente de {count} fichiers. Tes versions sont dans "{folder}".',
		},
	'Engram: the server had a different version of {count} notes. Your versions are in "{folder}".':
		{
			one: 'Engram : le serveur avait une version différente de {count} note. Tes versions sont dans "{folder}".',
			many: 'Engram : le serveur avait une version différente de {count} de notes. Tes versions se trouvent dans "{folder}".',
			other: 'Engram : le serveur avait une version différente de {count} notes. Tes versions sont dans "{folder}".',
		},
	"Engram: the server sent a sign-in link that is not https, so it was not opened.":
		"Engram: le serveur a envoyé un lien de connexion qui n'est pas HTTPS, il n'a donc pas été ouvert.",
	"Engram: this account is paused, so syncing is off. Your changes stay on this device. Contact {email} to get it restored.":
		"Engram: ce compte est suspendu, donc la synchronisation est désactivée. Tes modifications restent sur cet appareil. Contacte {email} pour le réactiver.",
	"Engram: this plugin is too old to sync (needs {version} or newer). Update it to continue.":
		"Engram : ce plugin est trop ancien pour synchroniser (nécessite {version} ou une version ultérieure). Mets-le à jour pour continuer.",
	"Engram: this plugin is too old to sync. Update it to continue.":
		"Engram : ce plugin est trop ancien pour synchroniser. Mets-le à jour pour continuer.",
	"Engram: this plugin is too old to sync. {versions}":
		"Engram: ce plugin est trop ancien pour la synchronisation. {versions}",
	"Engram: this vault no longer exists on the server. Pick or create a vault to continue.":
		"Engram : ce coffre n'existe plus sur le serveur. Choisis ou crée un coffre pour continuer.",
	"Engram: this version of Obsidian cannot store your sign-in securely, so it is saved in the vault's plugin settings. Update Obsidian to keep it out of the vault folder.":
		"Engram: cette version de Obsidian ne peut pas stocker ton identifiant de manière sécurisée, il est donc enregistré dans les paramètres du plugin du coffre. Mets à jour Obsidian pour éviter qu'il ne soit stocké dans le dossier du coffre.",
	"Engram: update required": "Engram: mise à jour requise",
	"Engram: your login expired — open Engram settings to reconnect.":
		"Engram : ton identifiant a expiré — ouvre les paramètres Engram pour te reconnecter.",
	"Engram: your server address uses http://, so your sign-in token travels unencrypted over the internet. Change it to https:// in Engram settings.":
		"Engram : l'adresse de ton serveur utilise http://, donc ton jeton de connexion est transmis non chiffré sur Internet. Change-la en https:// dans les paramètres de Engram.",
	"Engram: your server or login changed, so the last sign-in was not used. Sign in again if you still need it.":
		"Engram: ton serveur ou ton identifiant a changé, donc la dernière connexion n'a pas été utilisée. Connecte-toi à nouveau si tu en as encore besoin.",
	"Engram: your server runs version {version}, which is too old for this plugin, so sync cannot connect. Update the server to {min} or newer.":
		"Engram: ton serveur utilise la version {version}, qui est trop ancienne pour ce plugin, donc la synchronisation ne peut pas se connecter. Mets à jour le serveur vers la version {min} ou supérieure.",
	"Engram: {count} attachments skipped. See Sync Center for why.": {
		one: "Engram: {count} pièce jointe ignorée. Consulte le Centre de synchronisation pour plus de détails.",
		many: "Engram: {count} pièces jointes ignorées. Consulte le Centre de synchronisation pour plus de détails.",
		other: "Engram: {count} pièces jointes ignorées. Consulte le Centre de synchronisation pour plus de détails.",
	},
	"Engram: {count} files failed to sync{detail} — open Sync Center": {
		one: "Engram : {count} fichier n'a pas pu être synchronisé{detail} — ouvre le Centre de synchronisation",
		many: "Engram : {count} fichiers n'ont pas pu être synchronisés{detail} — ouvre le Centre de synchronisation",
		other: "Engram : {count} fichiers n'ont pas pu être synchronisés{detail} — ouvre le Centre de synchronisation",
	},
	"Engram: {count} notes have frontmatter problems. Open Sync Center to fix.": {
		one: "Engram: {count} note a des problèmes de frontmatter. Ouvre le Centre de synchronisation pour les corriger.",
		many: "Engram: {count} notes ont des problèmes de métadonnées. Ouvre le Centre de synchronisation pour les corriger.",
		other: "Engram: {count} notes ont des problèmes de frontmatter. Ouvre le Centre de synchronisation pour les corriger.",
	},
	"Engram: ⚠ {count} sync errors": {
		one: "Engram : ⚠ {count} erreur de synchronisation",
		many: "Engram : ⚠ {count} erreurs de synchronisation",
		other: "Engram : ⚠ {count} erreurs de synchronisation",
	},
	"Enter a name for the new vault": "Entrez un nom pour le nouveau coffre",
	"Enter an API key first": "Entre une clé API d'abord",
	Error: "Erreur",
	"Error: {error}": "Erreur : {error}",
	"Errors only": "Erreurs uniquement",
	"Everything is in sync": "Tout est synchronisé",
	"Failed to start device flow. Check your Engram URL and try again.":
		"Impossible de démarrer le processus. Vérifie ton URL Engram et réessaie.",
	"Failed to switch vault: {error}": "Échec du changement de coffre : {error}",
	"File exceeds the {limit} limit": "Le fichier dépasse la limite de {limit}",
	"File not found locally: {path}": "Fichier introuvable localement : {path}",
	"File too large for your plan.": "Le fichier est trop volumineux pour ton abonnement.",
	"File type not accepted": "Type de fichier non accepté",
	"Files that will be deleted:": "Fichiers qui seront supprimés :",
	"Filter by folder…": "Filtrer par dossier…",
	"Filter by tags…": "Filtrer par balises…",
	"Finish setting up your account at app.engram.page to start syncing.":
		"Termine la configuration de ton compte sur app.engram.page pour commencer la synchronisation.",
	"Finish sync setup": "Terminer la configuration de la synchronisation",
	"Finished with some errors. Open the sync log to see what failed.":
		"Terminé avec quelques erreurs. Ouvre le journal de synchronisation pour voir ce qui a échoué.",
	"First sync, this may take a moment.": "Première synchronisation, cela peut prendre un moment.",
	"Folder limit reached": "Limite de dossiers atteinte",
	"Folder limit reached. New empty folders stay on this device. Delete folders or upgrade.":
		"Limite de dossiers atteinte. Les nouveaux dossiers vides restent sur cet appareil. Supprime des dossiers ou passe à une version supérieure.",
	"Folder limit reached. Notes and files in new folders stay on this device. Delete folders or upgrade.":
		"Limite de dossiers atteinte. Les notes et les fichiers dans les nouveaux dossiers restent sur cet appareil. Supprime des dossiers ou passe à une version supérieure.",
	Free: "Gratuit",
	"From {path}": "Provenant de {path}",
	"Frontmatter could not be parsed": "Le frontmatter n'a pas pu être analysé",
	"Frontmatter isn't valid YAML.": "Le frontmatter n'est pas un YAML valide.",
	'Frontmatter key "{key}" could not be parsed as YAML.':
		'La clé du frontmatter "{key}" n\'a pas pu être interprétée comme du YAML.',
	"Frontmatter needs a fix": "Le frontmatter nécessite une correction",
	"Generate new code": "Générer un nouveau code",
	"Getting set up": "Installation",
	"Getting started…": "Démarrage…",
	"GitHub Sponsors": "GitHub Sponsors",
	"How do you feel about Engram?": "Qu'est-ce que tu penses de Engram ?",
	Idea: "Idée",
	"If this plugin saves you time, consider supporting development.":
		"Si ce plugin te fait gagner du temps, soutiens le développement.",
	Ignore: "Ignorer",
	"Ignore patterns": "Motifs à ignorer",
	"Ignored ({count})": "Ignoré ({count})",
	"Ignored {path} — won't sync until restored from Sync Center.":
		"Ignoré {path} — ne sera synchronisé qu'après restauration depuis le Centre de synchronisation.",
	"Imported from outside your vault": "Importés de l'extérieur de ton coffre",
	Info: "Informations",
	"Invalid API key": "Clé API invalide",
	"It's OK to email me about this": "Tu peux me contacter par email à ce sujet",
	"Join our Discord": "Rejoins notre serveur Discord",
	Keyword: "Mot-clé",
	"Last sync: {when}": "Dernière synchronisation : {when}",
	"Learn more": "En savoir plus",
	"License: {name}": "Licence : {name}",
	"Limit reached. Upgrade to continue.":
		"Limite atteinte. Passe à une version supérieure pour continuer.",
	"Link Claude, Cursor, ChatGPT, or any MCP app so it can read and write your notes. ":
		"Lie Claude, Cursor, ChatGPT ou n'importe quelle application MCP pour qu'elle puisse lire et écrire tes notes ",
	"Link Obsidian to Engram": "Associer Obsidian à Engram",
	"Live sync did not connect in time. Try again in a moment.":
		"La synchronisation en direct n'a pas pu se connecter à temps. Réessaie dans un moment.",
	"Live sync was refused for this account, so the comparison can't run. Check your plan or update the plugin.":
		"La synchronisation en direct a été refusée pour ce compte, donc la comparaison ne peut pas s'exécuter. Vérifie ton abonnement ou mets à jour le plugin.",
	"Loading vaults…": "Chargement des coffres…",
	"Love it": "J'adore",
	"Make new vault": "Créer un nouveau coffre",
	"Manage account": "Gérer le compte",
	"Minimum severity that ships while diagnostics are on. Higher levels send fewer lines. Default: Warnings and errors.":
		"Niveau de gravité minimum lorsque les diagnostics sont activés. Les niveaux supérieurs envoient moins de lignes. Par défaut : Avertissements et erreurs.",
	"Missing on the server": "Manquant sur le serveur",
	"Name already taken": "Ce nom est déjà utilisé",
	"Needs attention ({count})": "Nécessite ton attention ({count})",
	"Network unavailable": "Réseau indisponible",
	"New files here are not uploaded: only tools use this folder name. Files already synced keep syncing.":
		"Les nouveaux fichiers ici ne sont pas téléchargés : seuls les outils utilisent ce nom de dossier. Les fichiers déjà synchronisés continuent de l'être.",
	"New files here are not uploaded: {file} shows that a tool made this folder. Files already synced keep syncing.":
		"Les nouveaux fichiers ici ne sont pas téléchargés : {file} indique qu'un outil a créé ce dossier. Les fichiers déjà synchronisés continuent de l'être.",
	"New here? Watch the setup video": "Nouveau ici ? Regarde la vidéo d'installation",
	"New vault": "Nouveau coffre",
	"No activity yet. Push or pull to see entries here.":
		"Aucune activité pour l'instant. Enregistre ou télécharge pour voir les entrées.",
	"No files ignored. Use the ignore button on a failure row to stop syncing it.":
		'Aucun fichier ignoré. Utilise le bouton "ignorer" sur une ligne d\'erreur pour arrêter sa synchronisation.',
	"No other vaults available.": "Aucun autre coffre disponible.",
	"No results found": "Aucun résultat trouvé",
	"No source path for this result": "Aucun chemin de source pour ce résultat",
	"No sync activity this session.": "Aucune activité de synchronisation pendant cette session.",
	"No vault is selected. Pick a vault in Engram settings.":
		"Aucun coffre n'est sélectionné. Choisis un coffre dans les paramètres de Engram.",
	"No vaults found — first sync will create one":
		"Aucun coffre trouvé — la première synchronisation en créera un",
	"Not approved yet. Approve the link in your browser, then check again.":
		"Pas encore approuvé. Approuve le lien dans ton navigateur, puis vérifie à nouveau.",
	"Not configured": "Non configuré",
	"Not connected yet. Click to open settings and link this vault.":
		"Pas encore connecté. Clique pour ouvrir les paramètres et lier ce coffre.",
	"Not connected. Enter your Engram server URL below to start syncing.":
		"Non connecté. Entre l'URL de ton serveur Engram ci-dessous pour commencer la synchronisation.",
	"Not now": "Pas maintenant",
	"Not signed in, or the session expired. Sign in again in Engram settings.":
		"Non connecté, ou la session a expiré. Reconnecte-toi dans les paramètres de Engram.",
	"Not signed in. Click to open settings and reconnect.":
		"Pas connecté. Clique pour ouvrir les paramètres et te reconnecter.",
	"Not synced on your plan ({count})": "Non synchronisé dans ton abonnement ({count})",
	"Not syncing: this account is paused. Contact {email}.":
		"Synchronisation inactive: ce compte est suspendu. Contacte {email}.",
	"Not syncing: this plugin version is too old (needs {version} or newer). Click to update.":
		"Ne se synchronise pas : cette version du plugin est trop ancienne (nécessite {version} ou une version ultérieure). Clique pour mettre à jour.",
	"Not syncing: this plugin version is too old. Click to update.":
		"Ne se synchronise pas : cette version du plugin est trop ancienne. Clique pour mettre à jour.",
	"Note couldn't be processed": "La note n'a pas pu être traitée",
	"Note limit reached. Upgrade to keep adding notes.":
		"Limite de notes atteinte. Passe à un abonnement supérieur pour ajouter plus de notes.",
	"Note not synced locally": "Note non synchronisée localement",
	"Notes on this device": "Notes sur cet appareil",
	"Notes stored": "Notes stockées",
	"Nothing in this vault syncs until you choose how to merge it with the server.":
		"Rien dans ce coffre n'est synchronisé tant que tu n'as pas choisi comment le fusionner avec le serveur.",
	"Nothing is deleted.": "Rien n'est supprimé.",
	"Nothing needs your attention. 🎉": "Rien ne nécessite ton attention. 🎉",
	"Nothing to sync yet — this vault is empty on both sides. Start syncing and everything you write appears on your other devices.":
		"Rien à synchroniser pour l'instant — ce coffre est vide des deux côtés. Démarre la synchronisation et tout ce que tu écris apparaîtra sur tes autres appareils.",
	"Nothing to sync yet: every file here is on your ignore list. Start syncing and everything you write appears on your other devices.":
		"Rien à synchroniser pour l'instant : chaque fichier est dans ta liste d'exclusion. Démarre la synchronisation et tout ce que tu écris apparaît sur tes autres appareils.",
	"Nothing was deleted: another sync is still running. Try again when it finishes.":
		"Rien n'a été supprimé : une autre synchronisation est en cours. Réessaie quand elle sera terminée.",
	"Nothing was deleted: the full list of notes could not be read from the server. Try again.":
		"Rien n'a été supprimé : la liste complète des notes n'a pas pu être lue depuis le serveur. Réessaie.",
	"Nothing will be deleted.": "Rien ne sera supprimé.",
	"Nothing will be removed from this device.": "Rien ne sera supprimé de cet appareil.",
	"Only part of the vault was pulled: the full list could not be read from the server. Try again.":
		"Seule une partie du coffre a été synchronisée : la liste complète n'a pas pu être lue depuis le serveur. Réessaie.",
	Open: "Ouvrir",
	"Open Connection": "Ouvrir la connexion",
	"Open Engram": "Ouvrir Engram",
	"Open Engram settings": "Ouvrir les paramètres Engram",
	"Open Engram to check your vault and confirm everything synced.":
		"Ouvre Engram pour vérifier ton coffre et confirmer que tout s'est synchronisé.",
	"Open connection tab": "Ouvrir l'onglet de connexion",
	"Open note": "Ouvrir la note",
	"Open search sidebar": "Ouvrir la barre latérale de recherche",
	"Open sync center": "Ouvrir le Centre de synchronisation",
	"Open sync setup": "Ouvrir la configuration de la synchronisation",
	"Open the file to resolve the conflict, then sync again.":
		"Ouvre le fichier pour résoudre le conflit, puis synchronise à nouveau.",
	"Opens your browser to sign in, or create an account if you don't have one yet, then links this vault.":
		"Ouvre ton navigateur pour te connecter, ou créer un compte si tu n'en as pas, puis associe ce coffre.",
	"Or authenticate with a token instead of signing in.":
		"Ou authentifie-toi avec un token au lieu de te connecter.",
	"Paths to skip (one per line). Folder patterns end with /. Built-in: {configDir}/, .trash/, .git/":
		"Chemins à ignorer (un par ligne). Les motifs de dossiers se terminent par /. Intégrés : {configDir}/, .trash/, .git/",
	"Pick a vault": "Choisis un coffre",
	"Pick a vault (previous: '{name}' not found)":
		"Choisis un coffre (précédent : '{name}' introuvable)",
	"Pick a vault (previous: id {id} not found)":
		"Choisis un coffre (précédent : id {id} introuvable)",
	"Pick a vault to sync with. We will recalculate the sync preview after you choose.":
		"Choisis un coffre à synchroniser. Nous recalculerons l'aperçu de la synchronisation après ton choix.",
	"Plan usage": "Utilisation du plan",
	Plans: "Abonnements",
	"Privacy Policy": "Politique de confidentialité",
	Pro: "Version Pro",
	"Pull all aborted: another sync is running. Try again when it finishes.":
		"La synchronisation a été interrompue : une autre synchronisation est en cours. Réessaie quand elle sera terminée.",
	"Pull all failed: {error}": "Synchronisation complète échouée : {error}",
	"Pull all from server (force overwrite)":
		"Télécharger tout depuis le serveur (remplacement forcé)",
	Pulled: "Tiré",
	"Push entire vault": "Envoyer tout le coffre",
	Pushed: "Poussé",
	"Python virtual environment": "Environnement virtuel Python",
	"Read it": "Lire",
	"Real-time sync": "Synchronisation en temps réel",
	"Reconnect your account to resume syncing.":
		"Reconnecte ton compte pour reprendre la synchronisation.",
	Refresh: "Actualiser",
	"Remote vault": "Coffre distant",
	"Remove tag {tag}": "Supprimer la balise {tag}",
	"Replacing the remote stopped early: the ignore list changed during sync. Some remote notes were not removed; run it again.":
		"La synchronisation distante a été interrompue : la liste d'exclusion a été modifiée pendant la synchronisation. Certaines notes distantes n'ont pas été supprimées ; relance la synchronisation.",
	"Report an issue": "Signaler un problème",
	"Report an issue on GitHub": "Signaler un problème sur GitHub",
	"Request failed ({status})": "La requête a échoué ({status})",
	Restore: "Restaurer",
	"Restored {path} — will sync on next push.":
		"Restauré {path} — sera synchronisé lors du prochain enregistrement.",
	"Retry all now": "Retenter tout maintenant",
	"Retrying automatically ({count})": "Tentative automatique ({count})",
	"Review and accept": "Consulter et accepter",
	"Run in background": "Exécuter en arrière-plan",
	"Run your own Engram server": "Exécute ton propre serveur Engram",
	"Safe choice: combines both sides, nothing is deleted.":
		"Choix sûr : combine les deux, rien n'est supprimé.",
	Save: "Sauvegarder",
	"Search across all vaults at once": "Recherche dans tous les coffres",
	"Search all your notes": "Recherche dans toutes tes notes",
	"Search failed — check connection": "Recherche impossible — vérifie ta connexion",
	"Search settings": "Paramètres de recherche",
	"Search your vault…": "Recherche dans ton coffre…",
	"See full pricing": "Voir les tarifs complets",
	"See the AI setup guide": "Consulte le guide de configuration de l'IA",
	"Select which vault this plugin syncs with.": "Choisis le coffre que ce plugin synchronise.",
	"Self-hosted": "Auto-hébergé",
	Semantic: "Sémantique",
	"Semantic search": "Recherche sémantique",
	Send: "Envoyer",
	"Send debug logs. Note content stays private.":
		"Envoyer les journaux de débogage. Le contenu de tes notes reste privé.",
	"Send detailed sync, vault, and connection activity to the server for troubleshooting, with distributed tracing on requests. Metadata only, never note content. Turns itself off after 24 hours.":
		"Envoie des informations détaillées sur la synchronisation, le coffre et la connexion au serveur pour le dépannage, avec traçage distribué des requêtes. Uniquement des métadonnées, jamais le contenu des notes. Se désactive après 24 heures.",
	"Send feedback": "Envoyer un retour",
	"Sending…": "Envoi en cours…",
	"Server error": "Erreur serveur",
	"Server error ({status}) — check Engram logs":
		"Erreur serveur ({status}) — consulte les journaux d'Engram",
	"Server unreachable — changes will sync when connected":
		"Serveur inaccessible — les modifications seront synchronisées lorsque la connexion sera rétablie",
	"Set up sync for this vault": "Configurer la synchronisation pour ce coffre",
	"Setup is not finished — nothing will sync until you choose a sync direction. Click to finish.":
		"La configuration n'est pas terminée — rien ne sera synchronisé tant que tu n'auras pas choisi un sens de synchronisation. Clique pour terminer.",
	"Show files ({count}) ▾": "Afficher les fichiers ({count}) ▾",
	"Show sync log": "Afficher le journal de synchronisation",
	"Showing {count} entries": {
		one: "Affichage d'{count} entrée",
		many: "Affichage de {count} entrées",
		other: "Affichage de {count} entrées",
	},
	"Sign in": "Connecte-toi",
	"Sign in (or enter your server URL and key) on the connection tab, then run your first sync.":
		"Connecte-toi (ou entre l'URL de ton serveur et ta clé) dans l'onglet de connexion, puis lance ta première synchronisation.",
	"Sign in or create an account": "Connecte-toi ou crée un compte",
	"Sign out": "Déconnexion",
	"Sign-in expired": "Session expirée",
	"Sign-in required to load vaults": "Connexion requise pour charger les coffres",
	"Signed in as {email}": "Connecté en tant que {email}",
	"Skip new files": "Ignorer les nouveaux fichiers",
	Skipped: "Ignoré",
	"Some may be originals that were moved there. Open the folder to check them and move any back where they belong. Engram will not change them.":
		"Certains peuvent être des originaux qui ont été déplacés. Ouvre le dossier pour les vérifier et déplace ceux qui ne sont pas à leur place. Engram ne les modifiera pas.",
	"Source: {link}": "Source : {link}",
	"Start syncing": "Démarrer la synchronisation",
	Starter: "Starter",
	"Starting...": "Démarrage...",
	Stats: "Statistiques",
	"Support development": "Soutenir le développement",
	"Switch to sign in": "Passer à la connexion",
	"Switch vault": "Changer de coffre",
	"Switched to {mode}.": "Passé à {mode}.",
	Sync: "Synchroniser",
	"Sync anyway": "Synchroniser quand même",
	"Sync complete": "Synchronisation terminée",
	"Sync failed": "Synchronisation échouée",
	"Sync in progress...": "Synchronisation en cours...",
	"Sync log": "Journal de synchronisation",
	"Sync now": "Synchroniser maintenant",
	"Sync paused — click to choose a sync direction":
		"Synchronisation interrompue — clique pour choisir le sens de la synchronisation",
	"Sync preview": "Aperçu de la synchronisation",
	"Sync server": "Serveur de synchronisation",
	"Sync these now": "Synchroniser maintenant",
	"Sync...": "Synchronisation...",
	"Synced. Some attachments were skipped (see below).":
		"Synchronisé. Certaines pièces jointes ont été ignorées (voir ci-dessous).",
	"Syncing attachments": "Synchronisation des pièces jointes",
	"Syncing your vault": "Synchronisation de ton coffre",
	"Syncing...": "Synchronisation en cours...",
	"Syncing…": "Synchronisation…",
	"Tell us anything": "Dis-nous tout",
	"Temporary errors. These clear themselves once the server recovers.":
		"Erreurs temporaires. Elles disparaissent quand le serveur est remis en état.",
	"Terms of Service": "Conditions d'utilisation",
	"Thanks, we read every message.": "Merci, nous lisons chaque message.",
	"That does not look like a complete server address. Include the scheme, for example http://127.0.0.1:4000":
		"Ce n'est pas l'adresse complète du serveur. Inclue le protocole, par exemple http://127.0.0.1:4000",
	"That does not look like an Engram API key (expected {prefix}…).":
		"Cela ne ressemble pas à une clé API Engram (attendu {prefix}…).",
	"The Engram server no longer accepts this plugin version (it needs {version} or newer), so notes are not being sent or received. Changes made on this device stay here until you update.":
		"Le serveur Engram n'accepte plus cette version du plugin (il nécessite {version} ou une version ultérieure), donc les notes ne sont ni envoyées ni reçues. Les modifications effectuées sur cet appareil restent ici jusqu'à ce que tu mettes à jour.",
	"The Engram server no longer accepts this plugin version, so notes are not being sent or received. Changes made on this device stay here until you update.":
		"Le serveur Engram n'accepte plus cette version du plugin, donc les notes ne sont ni envoyées ni reçues. Les modifications effectuées sur cet appareil restent ici jusqu'à ce que tu mettes à jour.",
	"The Engram server no longer accepts this plugin version. {versions} Changes made on this device stay here until you update.":
		"Le serveur Engram n'accepte plus cette version du plugin. {versions} Les modifications effectuées sur cet appareil restent ici jusqu'à ce que tu mettes à jour.",
	"The download failed. Edits to this file stay on this device until it works.":
		"Le téléchargement a échoué. Tes modifications de ce fichier restent sur cet appareil jusqu'à ce que cela fonctionne.",
	"The file is over the server's size limit. Compress or split it, then it will sync.":
		"Le fichier dépasse la limite de taille du serveur. Compresse-le ou divise-le, puis il sera synchronisé.",
	"The file is too large for the server.": "Le fichier est trop volumineux pour le serveur.",
	"The note synced, but its frontmatter could not be fully parsed. Open it to fix the highlighted line.":
		"La note a été synchronisée, mais son frontmatter n'a pas pu être entièrement analysé. Ouvre-la pour corriger la ligne surlignée.",
	"The server couldn't process this note. Check its contents, then edit and save to try again.":
		"Le serveur n'a pas pu traiter cette note. Vérifie son contenu, puis modifie et enregistre pour réessayer.",
	"The server does not accept this type of file. It will retry if the file changes.":
		"Le serveur n'accepte pas ce type de fichier. Il retentera si le fichier change.",
	"The server lost this file's stored content and will try to restore it. Nothing on this device was changed.":
		"Le serveur a perdu le contenu de ce fichier et va essayer de le restaurer. Rien n'a été modifié sur cet appareil.",
	"The server took too long to respond. Try again.":
		"Le serveur a mis trop de temps à répondre. Réessaie.",
	"The sync stopped because you switched to another vault. Run it again if you still want it.":
		"La synchronisation s'est arrêtée car tu as changé de coffre. Relance-la si tu le souhaites.",
	"The vault changed while loading. Close this and try again.":
		"Le coffre a changé pendant le chargement. Ferme ceci et réessaie.",
	"These files are fine. Each card below says why they did not sync.":
		"Ces fichiers sont corrects. Chaque carte ci-dessous explique pourquoi ils n'ont pas été synchronisés.",
	"These files are in new folders. They stay on this device and sync once there is room. Delete folders or upgrade.":
		"Ces fichiers sont dans de nouveaux dossiers. Ils restent sur cet appareil et seront synchronisés quand il y aura de la place. Supprime des dossiers ou passe à une version supérieure.",
	"They came from:": "Ils proviennent de :",
	"This account is paused, so notes are not being sent or received. Changes made on this device stay here. Contact {email} to get it restored. Syncing resumes by itself once it is.":
		"Ce compte est suspendu, donc les notes ne sont ni envoyées ni reçues. Les modifications effectuées sur cet appareil restent ici. Contacte {email} pour le réactiver. La synchronisation reprend automatiquement une fois le compte réactivé.",
	"This account was deleted. Contact support if that is wrong.":
		"Ce compte a été supprimé. Contacte le support si c'est une erreur.",
	"This address uses http://, so your sign-in token travels unencrypted. Only use it on a network you trust, or switch to https://.":
		"Cette adresse utilise http://, donc ton jeton de connexion est transmis non chiffré. Utilise-la uniquement sur un réseau de confiance, ou passe à https://.",
	"This cannot be undone.": "Cela ne peut pas être annulé.",
	"This code expired before the link finished. Generate a new code to try again.":
		"Ce code a expiré avant que le lien ne soit terminé. Génère un nouveau code pour réessayer.",
	"This device blocks the storage Engram needs to sync. On iPhone and iPad, Lockdown Mode does this: turn it off for Obsidian, then restart Obsidian.":
		'Cet appareil bloque le stockage dont Engram a besoin pour synchroniser. Sur iPhone et iPad, le mode "Lockdown" fait cela : désactive-le pour Obsidian, puis redémarre Obsidian.',
	"This device's vault is empty. Download {what} from the server?":
		"Le coffre de cet appareil est vide. Souhaites-tu télécharger {what} depuis le serveur?",
	"This file is outside your vault, so Engram did not rename it. Rename it to {path} yourself and it will sync again.":
		"Ce fichier est en dehors de ton coffre, donc Engram ne l'a pas renommé. Renomme-le toi-même en {path} et il se synchronisera à nouveau.",
	"This file type isn't accepted by this server.":
		"Ce type de fichier n'est pas accepté par ce serveur.",
	"This note could not be processed and was skipped.":
		"Cette note n'a pas pu être traitée et a été ignorée.",
	"This note differs from the one on the server, and saving a copy of your version failed. Nothing was overwritten. Free up some space or shorten the note's name, then sync again.":
		"Cette note diffère de celle sur le serveur, et la sauvegarde de ta version a échoué. Rien n'a été écrasé. Libère de l'espace ou raccourcis le nom de la note, puis synchronise à nouveau.",
	"This server is self-hosted, so feedback is not collected here. ":
		"Ce serveur est auto-hébergé, donc les retours ne sont pas collectés ici. ",
	"This server isn't accepting this attachment for your account.":
		"Ce serveur n'accepte pas cette pièce jointe pour ton compte.",
	"This vault": "Ce coffre",
	"This vault is empty on the server. Upload your {what}?":
		"Ce coffre est vide sur le serveur. Souhaites-tu télécharger tes {what}?",
	"Too large for the server": "Trop volumineux pour le serveur",
	"Too many connected Obsidian vaults. Disconnect one or upgrade.":
		"Trop de coffres Obsidian connectés. Déconnecte-en un ou passe à un abonnement supérieur.",
	"Too many requests. Wait a moment and try again.":
		"Trop de requêtes. Attends un moment et réessaie.",
	"Type {keyword} to confirm:": "Tape {keyword} pour confirmer :",
	"Unknown error": "Erreur inconnue",
	"Unlimited AI searches": "Recherches IA illimitées",
	"Unlimited vaults": "Coffres illimités",
	"Unresolved conflict": "Conflit non résolu",
	Untitled: "Sans titre",
	Update: "Mettre à jour",
	"Update in settings": "Mettre à jour dans les paramètres",
	"Update required, not syncing": "Mise à jour requise, ne se synchronise pas",
	"Update required: Engram is not syncing": "Mise à jour requise : Engram ne se synchronise pas",
	Upgrade: "Mettre à niveau",
	"Upload everything": "Télécharger tout",
	"Upload local files without downloading the remote":
		"Télécharge les fichiers locaux sans télécharger les fichiers distants",
	"Upload {count} files from this vault": {
		one: "Téléverser {count} fichier de ce coffre",
		many: "Télécharge {count} fichiers de ce coffre",
		other: "Télécharge {count} fichiers de ce coffre",
	},
	Uploading: "Envoi en cours",
	"Uploading {count}.": {
		one: "Téléchargement {count}.",
		many: "Téléchargement {count}.",
		other: "Téléchargement {count}.",
	},
	"Uploads {up}, downloads {down}.": "Téléchargements {up}, téléchargements {down}.",
	"Use https:// for this server. Plain http:// would send your sign-in token unencrypted over the internet, so it is only allowed for localhost and private network addresses.":
		"Utilise https:// pour ce serveur. http:// en clair enverrait ton jeton de connexion non chiffré sur Internet, il est donc autorisé uniquement pour localhost et les adresses de réseaux privés.",
	"Using API key": "Utilisation d'une clé API",
	Vault: "Coffre",
	"Vault ID: {id}": "ID du coffre : {id}",
	"Vault limit reached. Upgrade for more vaults.":
		"Limite de coffres atteinte. Passe à un abonnement supérieur pour plus de coffres.",
	"Vault name": "Nom du coffre",
	"Vault selection": "Sélection du coffre",
	"Vendored dependencies": "Dépendances intégrées",
	"Version: {version}": "Version : {version}",
	"Waiting for authorization — connected, this will complete instantly.":
		"En attente d'autorisation — connecté, cela se terminera instantanément.",
	"Waiting for authorization — no live connection, checking every 30s.":
		"En attente d'autorisation — pas de connexion active, vérification toutes les 30 secondes.",
	"Warnings and errors (default)": "Avertissements et erreurs (par défaut)",
	"WebSocket connected — live sync active":
		"WebSocket connecté — synchronisation en direct active",
	"What Engram does, and how to connect your vault, start to finish.":
		"Ce qu'Engram fait, et comment connecter ton coffre, du début à la fin.",
	"What kind of feedback?": "Quel type de retour ?",
	"What's working, what's frustrating, what do you wish Engram did?":
		"Qu'est-ce qui fonctionne, qu'est-ce qui est frustrant, qu'est-ce que tu aimerais que Engram fasse ?",
	'When a sync replaces a note with a different version from the server, your version is saved in the folder "{folder}" at the top of your vault. Engram never syncs that folder, and you can delete it when you no longer need it. Move a file out of it to sync it as a new note.':
		"Lorsqu'une synchronisation remplace une note par une version différente du serveur, ta version est enregistrée dans le dossier \"{folder}\" en haut de ton coffre. Engram ne synchronise jamais ce dossier, et tu peux le supprimer quand tu n'en as plus besoin. Déplace un fichier hors de ce dossier pour le synchroniser en tant que nouvelle note.",
	"Where this vault syncs to. Each backend keeps its own sign-in.":
		"L'emplacement de la synchronisation de ce coffre. Chaque serveur possède sa propre connexion.",
	"Will download {count} files.": {
		one: "Téléchargera {count} fichier.",
		many: "Téléchargera {count} de fichiers.",
		other: "Téléchargera {count} fichiers.",
	},
	"Will upload {count} files.": {
		one: "Téléchargement de {count} fichier.",
		many: "Téléchargement de {count} fichiers.",
		other: "Téléchargera {count} fichiers.",
	},
	"You are about to:": "Tu vas :",
	"You are now pointing at a different cloud vault":
		"Tu utilises maintenant un autre coffre en ligne",
	"You can close this and the sync keeps running in the background.":
		"Tu peux fermer ceci et la synchronisation continue en arrière-plan.",
	"You have {current}. Update to {target} or newer to keep syncing.":
		"Tu as {current}. Mets à jour vers {target} ou une version plus récente pour continuer la synchronisation.",
	"You've used all the attachment storage on your plan. Upgrade for more.":
		"Tu as utilisé tout l'espace de stockage des pièces jointes de ton abonnement. Passe à un abonnement supérieur pour plus d'espace.",
	"Your code:": "Ton code :",
	"Your feedback": "Ton feedback",
	"Your files were uploaded, but nothing was deleted on the server because its full list could not be read. Run it again.":
		"Tes fichiers ont été téléchargés, mais rien n'a été supprimé sur le serveur car la liste complète n'a pas pu être lue. Relance-la.",
	"Your login expired. Sign in again in Engram settings to continue.":
		"Ton identifiant a expiré. Connecte-toi à nouveau dans les paramètres d'Engram pour continuer.",
	"Your plan's file limit is {limit}. Compress or split the file, then it will sync.":
		"La limite de fichiers de ton abonnement est de {limit}. Compresse ou divise le fichier, puis il sera synchronisé.",
	"Your vault shares {percent} of its data with Engram":
		"Ton coffre partage {percent} de ses données avec Engram",
	attachments: "pièces jointes",
	exact: "exact",
	files: "fichiers",
	folders: "dossiers",
	"match strength: {pct}%": "force de correspondance : {pct}%",
	"matches meaning. Finds notes that never use the words you typed.":
		"correspond au sens. Trouve les notes qui n'utilisent jamais les mots que tu as tapés.",
	"matches words and meaning together, plus this device. Widest results.":
		"correspond aux mots et au sens ensemble, plus ce périphérique. Résultats les plus larges.",
	"matches your words and their other forms — 'run' finds 'running' — plus this device.":
		"correspond à tes mots et à leurs autres formes — 'run' trouve 'running' — plus ce périphérique.",
	meaning: "sens",
	"meaning + exact": "sens + exact",
	"not linked": "non lié",
	notes: "notes",
	"setup guide": "guide d'installation",
	"sync is paused": "la synchronisation est suspendue",
	"syncing now": "synchronisation en cours",
	unknown: "inconnu",
	"waiting for a connection": "en attente de connexion",
	"waiting for a plugin update": "En attente d'une mise à jour du plugin",
	"waiting to retry": "en attente de reconnexion",
	"{count} attachments": {
		one: "{count} pièce jointe",
		many: "{count} pièces jointes",
		other: "{count} pièces jointes",
	},
	"{count} attachments skipped. See Sync Center.": {
		one: "{count} pièce jointe ignorée. Consulte le Centre de synchronisation.",
		many: "{count} pièces jointes ignorées. Consulte le Centre de synchronisation.",
		other: "{count} pièces jointes ignorées. Consulte le Centre de synchronisation.",
	},
	"{count} attachments will be skipped: this server only accepts text files.": {
		one: "{count} pièce jointe sera ignorée : ce serveur n'accepte que les fichiers texte.",
		many: "{count} pièces jointes seront ignorées : ce serveur n'accepte que les fichiers texte.",
		other: "{count} pièces jointes seront ignorées : ce serveur n'accepte que les fichiers texte.",
	},
	"{count} attempts": {
		one: "{count} tentative",
		many: "{count} tentatives",
		other: "{count} tentatives",
	},
	"{count} conflicts need resolution": {
		one: "{count} conflit à résoudre",
		many: "{count} conflits à résoudre",
		other: "{count} conflits à résoudre",
	},
	"{count} conflicts to resolve.": {
		one: "{count} conflit à résoudre.",
		many: "{count} conflits à résoudre.",
		other: "{count} conflits à résoudre.",
	},
	"{count} diverged": {
		one: "{count} divergent",
		many: "{count} divergent",
		other: "{count} divergents",
	},
	'{count} failed. Run "{command}" for details.': {
		one: '{count} échec. Exécute "{command}" pour plus de détails.',
		many: '{count} a échoué. Consulte "{command}" pour plus de détails.',
		other: '{count} échecs. Consulte "{command}" pour plus de détails.',
	},
	"{count} files": {
		one: "{count} fichier",
		many: "{count} fichiers",
		other: "{count} fichiers",
	},
	"{count} files already up to date": {
		one: "{count} fichier déjà à jour",
		many: "{count} fichiers déjà à jour",
		other: "{count} fichiers déjà à jour",
	},
	"{count} files are outside your vault, so Engram did not rename them. See the Sync Center.": {
		one: "{count} fichier est en dehors de ton coffre, donc Engram ne l'a pas renommé. Consulte le Centre de synchronisation.",
		many: "{count} fichiers sont en dehors de ton coffre, donc Engram ne les a pas renommés. Consulte le Centre de synchronisation.",
		other: "{count} fichiers sont en dehors de ton coffre, donc Engram ne les a pas renommés. Consulte le Centre de synchronisation.",
	},
	"{count} files are outside your vault, so they stay on this device and no longer sync. You can restore them in the Sync Center.":
		{
			one: "{count} fichier est en dehors de ton coffre. Il reste sur cet appareil et n'est plus synchronisé. Tu peux le restaurer dans le Centre de synchronisation.",
			many: "{count} fichiers sont en dehors de ton coffre. Ils restent sur cet appareil et ne sont plus synchronisés. Tu peux les restaurer dans le Centre de synchronisation.",
			other: "{count} fichiers sont en dehors de ton coffre. Ils restent sur cet appareil et ne sont plus synchronisés. Tu peux les restaurer dans le Centre de synchronisation.",
		},
	"{count} files could not be placed here: this device already has files with the same names, apart from upper and lower case letters. See the Sync Center.":
		{
			one: "{count} fichier n'a pas pu être placé ici : cet appareil contient déjà des fichiers avec les mêmes noms (en ignorant la casse). Consulte le Centre de synchronisation.",
			many: "{count} fichiers n'ont pas pu être placés ici : cet appareil contient déjà des fichiers avec les mêmes noms (en ignorant la casse). Consulte le Centre de synchronisation.",
			other: "{count} fichiers n'ont pas pu être placés ici : cet appareil contient déjà des fichiers avec les mêmes noms (en ignorant la casse). Consulte le Centre de synchronisation.",
		},
	"{count} files not included in your plan": {
		one: "{count} fichier non inclus dans ton abonnement",
		many: "{count} fichiers non inclus dans ton abonnement",
		other: "{count} fichiers non inclus dans ton abonnement",
	},
	"{count} files queued": {
		one: "{count} fichier en attente",
		many: "{count} fichiers en attente",
		other: "{count} fichiers en attente",
	},
	"{count} ignored": { one: "{count} ignoré", many: "{count} ignorés", other: "{count} ignorés" },
	"{count} missing on server": {
		one: "{count} manquant sur le serveur",
		many: "{count} manquants sur le serveur",
		other: "{count} manquants sur le serveur",
	},
	"{count} need attention": {
		one: "{count} demande ton attention",
		many: "{count} nécessitent ton attention",
		other: "{count} nécessitent ton attention",
	},
	"{count} notes": { one: "{count} note", many: "{count} notes", other: "{count} notes" },
	"{count} only on server": {
		one: "{count} uniquement sur serveur",
		many: "{count} uniquement sur serveur",
		other: "{count} uniquement sur serveur",
	},
	"{count} queued — {reason}": {
		one: "{count} en file d'attente — {reason}",
		many: "{count} en attente — {reason}",
		other: "{count} en file d'attente — {reason}",
	},
	"{count} retrying": {
		one: "{count} tentative de synchronisation",
		many: "{count} en cours de relecture",
		other: "{count} en cours de relecture",
	},
	"{desc} — should not be synced": "{desc} — ne doit pas être synchronisé",
	"{first} and {second}": "{first} et {second}",
	"{formatted} per day": "{formatted} par jour",
	"{label} ({count} queued)": {
		one: "{label} ({count} en attente)",
		many: "{label} ({count} en attente)",
		other: "{label} ({count} en attente)",
	},
	"{n} of 5": "{n} sur 5",
	"{path} is outside your vault, so it stays on this device and no longer syncs. You can restore it in the Sync Center.":
		"{path} est en dehors de ton coffre, il reste donc sur cet appareil et ne se synchronise plus. Tu peux le restaurer dans le Centre de synchronisation.",
	"▶ Watch on YouTube": "▶ Regarder sur YouTube",
	"⚙️ Advanced": "⚙️ Avancé",
	"⚠ Detected: {label}/ ({formatted} files)": "⚠ Détecté : {label} / ({formatted} fichiers)",
	"✓ Engram server reachable (v{version})": "✓ Serveur Engram accessible (v{version})",
	"✓ {count} synced": {
		one: "✓ {count} coffre synchronisé",
		many: "✓ {count} synchronisé",
		other: "✓ {count} synchronisés",
	},
	"✕ {count} failed": {
		one: "✕ {count} échec",
		many: "✕ {count} échec",
		other: "✕ {count} échecs",
	},
	"✗ couldn't reach a server at this URL": "✗ Impossible de contacter un serveur à cette URL",
	"✗ server responded but isn't an Engram server":
		"✗ Le serveur a répondu, mais ce n'est pas un serveur Engram",
	"⤳ {count} skipped": {
		one: "⤳ {count} ignoré",
		many: "⤳ {count} ignorés",
		other: "⤳ {count} ignorés",
	},
	"👋 Welcome": "👋 Bienvenue",
	"💬 Feedback": "💬 Retour",
	"🔄 Sync Center": "🔄 Centre de synchronisation",
	"🔌 Connection": "🔌 Connexion",
};

export default fr;
