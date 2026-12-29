import type { Dict } from "..";

// Español
const es: Dict = {
	" (default)": " (por defecto)",
	"({count} errors)": {
		one: "({count} error)",
		many: "({count} errores)",
		other: "({count} errores)",
	},
	"...": "...",
	'... "{name}" ...': '... "{name}" ...',
	"1 vault, 2 devices": "1 bóveda, 2 dispositivos",
	"1. Make an account": "1. Crea una cuenta",
	"10 GB attachments": "10 GB de adjuntos",
	"10 vaults, unlimited devices": "10 bóvedas, dispositivos ilimitados",
	"2. Connect your vault to Engram": "2. Conecta tu bóveda a Engram",
	"3. Connect your AI": "3. Conecta tu IA",
	"50 GB attachments": "50 GB de adjuntos",
	"A browser window has opened. Sign in and enter this code to link your vault.":
		"Se ha abierto una ventana del navegador. Inicia sesión e introduce este código para conectar tu bóveda.",
	"A folder named {path} already exists on the server, so this folder's notes were moved into it":
		"Ya existe una carpeta llamada {path} en el servidor, así que las notas de esta carpeta se movieron a ella",
	"A frontmatter key could not be parsed as YAML.":
		"No se pudo analizar una clave del frontmatter como YAML.",
	"A note with that name already exists: {path}": "Ya existe una nota con ese nombre: {path}",
	"A temporary server problem — retrying automatically.":
		"Un problema temporal del servidor, se está reintentando automáticamente.",
	"A tool made this folder. It syncs because you chose to sync it.":
		"Una herramienta creó esta carpeta. Se sincroniza porque tú elegiste sincronizarla.",
	"AI / MCP setup guide": "Guía de configuración de IA / MCP",
	"AI searches": "Búsquedas con IA",
	"API key": "Clave API",
	"API key access is turned off for this account. Sign in with your Engram account instead.":
		"El acceso a la clave API está desactivado para esta cuenta. Inicia sesión con tu cuenta de Engram en su lugar.",
	About: "Acerca de",
	"Accept it to keep syncing.": "Acepta para continuar sincronizando.",
	"Access token": "Token de acceso",
	"Account paused: Engram is not syncing": "Cuenta pausada: Engram no se está sincronizando",
	"Account setup incomplete.": "Configuración de la cuenta incompleta.",
	"Account suspended. Contact support.": "Cuenta suspendida. Contacta con soporte.",
	"Activity ({count})": "Actividad ({count})",
	"Add to ignores": "Añadir a los ignorados",
	"Added {pattern} to ignore patterns": "Añadido {pattern} a los patrones ignorados",
	"Advanced sync options": "Opciones de sincronización avanzadas",
	"All synced. Your vault and the cloud now match.":
		"Todo sincronizado. Tu bóveda y la nube ahora coinciden.",
	"Already in sync. Nothing is deleted.": "Ya está sincronizado. Nada se elimina.",
	"Already up to date. Nothing needed syncing.":
		"Ya está actualizado. No es necesario sincronizar nada.",
	"An unexpected error — retrying automatically.":
		"Un error inesperado, se está reintentando automáticamente.",
	"Another note on the server already has this name. Rename this note and it will sync.":
		"Otra nota en el servidor ya tiene este nombre. Cambia el nombre de esta nota y se sincronizará.",
	"Attachment not accepted": "Archivo no aceptado",
	"Attachment storage full": "Almacenamiento de adjuntos lleno",
	"Attachment storage is full — upgrade for more.":
		"El almacenamiento de adjuntos está lleno. Actualiza para obtener más espacio.",
	"Attachment sync is disabled for this account.":
		"La sincronización de adjuntos está desactivada para esta cuenta.",
	Attachments: "Adjuntos",
	"Attachments on this device": "Adjuntos en este dispositivo",
	"Authenticated via Engram account (OAuth).":
		"Autenticado a través de la cuenta de Engram (OAuth).",
	"Authenticated via manual API key.": "Autenticado a través de una clave API manual.",
	Authentication: "Autenticación",
	Back: "Atrás",
	"Bearer token from your Engram account.": "Token de tu cuenta de Engram.",
	Both: "Ambos",
	Bug: "Error",
	"Build output": "Salida de compilación",
	"Can't reach the server — retrying automatically.":
		"No se puede acceder al servidor, se está reintentando automáticamente.",
	Cancel: "Cancelar",
	Change: "Cambiar",
	"Change vault": "Cambiar bóveda",
	"Check again": "Comprobar de nuevo",
	"Check sync status": "Comprobar el estado de la sincronización",
	"Checking for changes.": "Comprobando cambios.",
	"Checking server…": "Verificando el servidor…",
	"Checking...": "Verificando...",
	"Choose sync direction": "Elige la dirección de sincronización",
	Clear: "Borrar",
	"Clear all": "Borrar todo",
	"Clear key": "Borrar clave",
	"Clear search": "Borrar búsqueda",
	"Click to copy": "Haz clic para copiar",
	"Click to sync": "Haz clic para sincronizar",
	Close: "Cerrar",
	"Cloud server": "Servidor en la nube",
	"Code copied!": "¡Código copiado!",
	"Comparing your vault with the cloud…": "Comparando tu bóveda con la nube…",
	Complete: "Completado",
	Confirm: "Confirmar",
	"Confirm destructive sync": "Confirmar sincronización destructiva",
	Conflict: "Conflicto",
	Confusing: "Confuso",
	"Connect any AI (MCP)": "Conecta cualquier IA (MCP)",
	"Connect to Engram first to send feedback.":
		"Conéctate a Engram primero para enviar comentarios.",
	"Connected — live sync active": "Conectado — sincronización activa",
	"Connected — polling": "Conectado — verificando",
	"Connected — waiting for first sync decision":
		"Conectado — esperando la primera decisión de sincronización",
	"Connection failed": "Conexión fallida",
	"Could not compare with the cloud. Check your connection.":
		"No se pudo comparar con la nube. Verifica tu conexión.",
	"Could not create the vault — check your connection and try again.":
		"No se pudo crear la bóveda. Verifica tu conexión e inténtalo de nuevo.",
	"Could not load vaults: {error}": "No se pudieron cargar las bóvedas: {error}",
	"Could not reach Engram — check connection":
		"No se pudo conectar con Engram. Verifica la conexión",
	"Could not reach Engram. Check your connection, then check again.":
		"No se pudo acceder a Engram. Verifica tu conexión, luego verifica de nuevo.",
	"Couldn't create vault — the name may be invalid or already in use.":
		"No se pudo crear la bóveda. El nombre podría ser inválido o ya estar en uso.",
	"Couldn't save a second copy": "No se pudo guardar una segunda copia",
	"Couldn't send your feedback, please try again.":
		"No se pudo enviar tu opinión, por favor intenta de nuevo.",
	Create: "Crear",
	"Create a hosted account at {signup}, or self-host the server ({guide}).":
		"Crea una cuenta alojada en {signup}, o aloja el servidor tú mismo ({guide}).",
	"Create a new empty vault on the server, then sync this Obsidian vault into it.":
		"Crea una bóveda vacía en el servidor y luego sincroniza esta bóveda de Obsidian con ella.",
	"Custom patterns": "Patrones personalizados",
	"Daily AI search limit reached. Free searches are shared across Obsidian, the web app and MCP. Upgrade for unlimited.":
		"Límite diario de búsquedas con IA alcanzado. Las búsquedas gratuitas se comparten entre Obsidian, la aplicación web y MCP. Actualiza para búsquedas ilimitadas.",
	"Debug (verbose)": "Depuración (detallado)",
	"Delete all local files, then download from remote":
		"Borra todos los archivos locales y luego descárgalos desde el servidor",
	"Delete all on remote, then upload local files":
		"Elimina todo en el servidor, luego sube los archivos locales",
	"Delete all {count} files currently on the server": {
		one: "Eliminar todos los {count} archivos que están actualmente en el servidor",
		many: "Eliminar todos los archivos {count} que están actualmente en el servidor",
		other: "Eliminar los {count} archivos que están actualmente en el servidor",
	},
	"Delete all {count} files in this vault": {
		one: "Eliminar todos los {count} archivo en esta bóveda",
		many: "Eliminar todos los archivos {count} en esta bóveda",
		other: "Eliminar los {count} archivos de esta bóveda",
	},
	Deleted: "Eliminado",
	Deleting: "Borrando",
	"Deleting {count} local files.": {
		one: "Eliminando {count} archivo local.",
		many: "Eliminando {count} archivos locales.",
		other: "Eliminando {count} archivos locales.",
	},
	"Deleting {count} on the cloud.": {
		one: "Eliminando {count} en la nube.",
		many: "Eliminando la versión {count} en la nube.",
		other: "Eliminando {count} en la nube.",
	},
	"Deletion not delivered yet, retrying": "Eliminación no completada, reintentando",
	"Device limit reached. Disconnect a device or upgrade.":
		"Límite de dispositivos alcanzado. Desconecta un dispositivo o actualiza.",
	"Device swap cooldown active. Wait or upgrade.":
		"Periodo de espera para cambio de dispositivo activo. Espera o actualiza.",
	Diagnostics: "Diagnósticos",
	"Diagnostics detail": "Detalles de los diagnósticos",
	"Disconnect (clear login)": "Desconectar (borrar inicio de sesión)",
	Disconnected: "Desconectado",
	Dismiss: "Descartar",
	Documentation: "Documentación",
	Done: "Hecho",
	"Download everything": "Descargar todo",
	"Download remote files without uploading the local":
		"Descarga archivos remotos sin subir los locales",
	"Download {count} files from the server": {
		one: "Descargar {count} archivo del servidor",
		many: "Descargar {count} archivos del servidor",
		other: "Descarga {count} archivos del servidor",
	},
	Downloading: "Descargando",
	"Downloading {count}.": {
		one: "Descargando {count}.",
		many: "Descargando {count}.",
		other: "Descargando {count}.",
	},
	"Engram Cloud": "Nube de Engram",
	"Engram Sync: new notes in {folder} are not uploaded, because {file} shows that a tool made this folder. To sync them, choose Sync anyway in the Advanced settings.":
		'Engram Sincronización: las nuevas notas en {folder} no se están subiendo, porque {file} indica que una herramienta creó esta carpeta. Para sincronizarlas, elige "Sincronizar de todos modos" en la configuración avanzada.',
	"Engram Sync: pulled {count} changes": {
		one: "Engram Sync: se aplicó {count} cambio",
		many: "Engram Sync: se aplicaron {count} cambios",
		other: "Engram Sync: se aplicaron {count} cambios",
	},
	"Engram Sync: pulled {count} files from server": {
		one: "Engram Sync: se descargó {count} archivo del servidor",
		many: "Engram Sync: se descargaron {count} archivos del servidor",
		other: "Engram Sync: se descargaron {count} archivos del servidor",
	},
	"Engram Sync: pulled {pulled}": "Engram Sync: descargados {pulled}",
	"Engram Sync: pulled {pulled} (local extras deleted)":
		"Engram Sync: descargados {pulled} (se eliminaron extras locales)",
	"Engram Sync: pulled {pulled}, but {count} files could not be pulled. Open the sync log for details.":
		{
			one: "Engram Sincronización: descargados {pulled}, pero no se pudo descargar {count} archivo. Abre el registro de sincronización para más detalles.",
			many: "Engram Sincronización: descargados {pulled}, pero no se pudieron descargar {count} archivos. Abre el registro de sincronización para más detalles.",
			other: "Engram Sincronización: descargados {pulled}, pero no se pudieron descargar {count} archivos. Abre el registro de sincronización para más detalles.",
		},
	"Engram Sync: pulled {pulled}, but {count} local extras could not be deleted. Open the sync log for details.":
		{
			one: "Engram Sincronización: se descargaron {pulled}, pero no se pudo eliminar {count} archivo local adicional. Abre el registro de sincronización para más detalles.",
			many: "Engram Sincronización: se descargaron {pulled}, pero no se pudieron eliminar {count} archivos locales adicionales. Abre el registro de sincronización para más detalles.",
			other: "Engram Sincronización: descargados {pulled}, pero no se pudieron eliminar {count} archivos adjuntos locales. Abre el registro de sincronización para más detalles.",
		},
	"Engram Sync: pulled {pulled}, pushed {pushed}":
		"Engram: descargados {pulled}, enviados {pushed}",
	"Engram Sync: pushed {count} files": {
		one: "Engram Sync: se enviaron {count} archivo",
		many: "Engram Sync: se enviaron {count} archivos",
		other: "Engram Sync: se enviaron {count} archivos",
	},
	"Engram Sync: pushed {pushed}": "Engram Sync: enviados {pushed}",
	'Engram Sync: renamed "{name}" (unsupported characters)':
		'Engram Sync: se renombró "{name}" (caracteres no admitidos)',
	"Engram Sync: replaced remote with local ({pushed} uploaded)":
		"Engram Sync: reemplazado el remoto con el local ({pushed} subidos)",
	'Engram Sync: sync state for "{name}" was unreadable — using the on-disk copy.':
		'Engram Sync: el estado de sincronización de "{name}" no se pudo leer; se está utilizando la copia en el disco.',
	"Engram Sync: {count} items on the server were kept because they may have changed on this device during the sync. Delete the ones you do not want.":
		{
			one: "Engram Sincronización: {count} elemento en el servidor se mantuvo porque pudo haber cambiado en este dispositivo durante la sincronización. Bórralo si no lo quieres.",
			many: "Engram Sincronización: {count} elementos en el servidor se mantuvieron porque podrían haber cambiado en este dispositivo durante la sincronización. Elimina los que no quieras.",
			other: "Engram Sincronización: {count} elementos en el servidor se mantuvieron porque podrían haber cambiado en este dispositivo durante la sincronización. Elimina los que no quieras.",
		},
	"Engram Sync: {details}": "Sincronización de Engram: {details}",
	"Engram URL": "URL de Engram",
	"Engram Vault Sync {version} is available. {link}.":
		"Engram Vault Sync {version} está disponible. {link}.",
	"Engram could not check where this file is on your disk, so it did not move or delete it.":
		"Engram no pudo verificar dónde está este archivo en tu disco, por lo que no lo movió ni lo eliminó.",
	"Engram found {count} files that were imported from outside your vault into the {folders} folder by a sync bug, now fixed.":
		{
			one: "Engram encontró {count} archivo que fue importado desde fuera de tu bóveda a la carpeta {folders} debido a un error de sincronización, ahora corregido.",
			many: "Engram encontró {count} archivos que fueron importados desde fuera de tu bóveda a la carpeta {folders} debido a un error de sincronización, ahora corregido.",
			other: "Engram encontró {count} archivos que fueron importados desde fuera de tu bóveda a la carpeta {folders} debido a un error de sincronización, ahora corregido.",
		},
	"Engram is the backend that powers sync and semantic search.":
		"Engram es el servidor que permite la sincronización y la búsqueda semántica.",
	"Engram search": "Búsqueda en Engram",
	"Engram server changed — sign in again to continue.":
		"El servidor de Engram ha cambiado; inicia sesión de nuevo para continuar.",
	"Engram sync: checking...": "Sincronización de Engram: comprobando...",
	"Engram sync: everything in sync": "Sincronización de Engram: todo está sincronizado",
	"Engram sync: live sync requires a plugin update — please update the Engram vault sync plugin.":
		"Engram: la sincronización en tiempo real requiere una actualización del plugin — actualiza el plugin de sincronización de la bóveda de Engram.",
	"Engram sync: pulling all from server...":
		"Sincronización de Engram: descargando todo desde el servidor...",
	"Engram sync: server does not support reconciliation (update backend)":
		"Sincronización de Engram: el servidor no admite la reconciliación (actualizar el backend)",
	"Engram sync: sync failed": "Engram: la sincronización falló",
	"Engram sync: syncing...": "Sincronización de Engram: sincronizando...",
	"Engram unreachable. Showing matches from this device only.":
		"Engram no está disponible. Mostrando coincidencias solo de este dispositivo.",
	"Engram's {document} update, effective {date}.":
		"Actualización de Engram {document}, vigente a partir del {date}.",
	"Engram: account paused": "Engram: cuenta pausada",
	"Engram: checked a moment ago. Try again in a few seconds.":
		"Engram: se comprobó hace un momento. Inténtalo de nuevo en unos segundos.",
	"Engram: could not reach the server. We will keep checking automatically.":
		"Engram: no se pudo alcanzar el servidor. Seguiremos comprobando automáticamente.",
	"Engram: disconnected. Open Engram settings to reconnect.":
		"Engram: desconectado. Abre la configuración de Engram para volver a conectar.",
	"Engram: error": "Engram: error",
	"Engram: finish setup": "Engram: finalizar la configuración",
	'Engram: frontmatter problem in "{name}"': 'Engram: problema en el frontmatter de "{name}"',
	"Engram: live": "Engram: en línea",
	"Engram: not connected": "Engram: no conectado",
	"Engram: offline": "Engram: sin conexión",
	"Engram: offline ({count} queued)": {
		one: "Engram: sin conexión ({count} en cola)",
		many: "Engram: sin conexión ({count} en cola)",
		other: "Engram: sin conexión ({count} en cola)",
	},
	"Engram: pending ({count})": "Engram: pendiente ({count})",
	"Engram: plan upgraded — syncing {count} attachments…": {
		one: "Engram: plan mejorado — sincronizando {count} adjunto…",
		many: "Engram: plan mejorado — sincronizando {count} adjuntos…",
		other: "Engram: plan mejorado — sincronizando {count} adjuntos…",
	},
	"Engram: plugin settings file was corrupted and could not be recovered. You may need to reconnect in settings.":
		"Engram: el archivo de configuración del plugin está dañado y no se pudo recuperar. Es posible que debas volver a conectar en la configuración.",
	"Engram: ready": "Engram: listo",
	"Engram: recovered plugin settings from a backup after a corrupted save.":
		"Engram: se recuperaron la configuración del plugin de una copia de seguridad tras un error al guardar.",
	"Engram: settings tab failed to render ({error})":
		"Engram: la pestaña de configuración no se pudo mostrar ({error})",
	"Engram: sign in again on this device. Engram now keeps your login in this device's secure storage instead of the synced plugin settings.":
		"Engram: inicia sesión de nuevo en este dispositivo. Engram ahora guarda tu inicio de sesión en el almacenamiento seguro de este dispositivo, en lugar de en la configuración sincronizada del plugin.",
	"Engram: sign-in failed ({error})": "Engram: inicio de sesión fallido ({error})",
	"Engram: signed out": "Engram: desconectado",
	"Engram: still checking your last sign-in. Try again in a few seconds.":
		"Engram: aún verificando tu última sesión. Intenta de nuevo en unos segundos.",
	"Engram: still refused by the server. We will keep checking automatically.":
		"Engram: sigue siendo rechazado por el servidor. Seguiremos comprobando automáticamente.",
	"Engram: sync conflict on {path} — your local edit was saved as {copy}":
		"Engram: conflicto de sincronización en {path} — tu edición local se guardó como {copy}",
	"Engram: sync failed. Open the sync log for details.":
		"Engram: la sincronización falló. Abre el registro de sincronización para más detalles.",
	"Engram: sync is not set up yet, so nothing in this vault will sync.":
		"Engram: la sincronización no está configurada todavía, así que nada en esta bóveda se sincronizará.",
	"Engram: sync is paused. This edit was not synced. Choose a sync direction to resume.":
		"Engram: la sincronización está pausada. Esta edición no se sincronizó. Elige una dirección de sincronización para reanudar.",
	"Engram: sync paused": "Engram: sincronización pausada",
	"Engram: syncing": "Engram: sincronizando",
	"Engram: syncing ({count})": "Engram: sincronizando ({count})",
	"Engram: the server accepts this device again. Sync is resuming.":
		"Engram: el servidor acepta este dispositivo de nuevo. La sincronización se está reanudando.",
	"Engram: the server answered for a different account, so sync is paused. Your sign-in was kept. To fix this, sign out and sign in again in Engram settings.":
		"Engram: el servidor respondió para otra cuenta, así que la sincronización está en pausa. Tu sesión se ha conservado. Para solucionarlo, cierra sesión y vuelve a iniciarla en la configuración de Engram.",
	'Engram: the server had a different version of {count} files. Your versions are in "{folder}".':
		{
			one: 'Engram: el servidor tenía una versión diferente de {count} archivo. Tu versión está en "{folder}".',
			many: 'Engram: el servidor tenía una versión diferente de {count} archivos. Tus versiones están en "{folder}".',
			other: 'Engram: el servidor tenía una versión diferente de {count} archivos. Tus versiones están en "{folder}".',
		},
	'Engram: the server had a different version of {count} notes. Your versions are in "{folder}".':
		{
			one: 'Engram: el servidor tenía una versión diferente de {count} nota. Tu versión está en "{folder}".',
			many: 'Engram: el servidor tenía una versión diferente de {count} de notas. Tus versiones están en "{folder}".',
			other: 'Engram: el servidor tenía una versión diferente de {count} notas. Tus versiones están en "{folder}".',
		},
	"Engram: the server sent a sign-in link that is not https, so it was not opened.":
		"Engram: el servidor envió un enlace de inicio de sesión que no es https, por lo que no se abrió.",
	"Engram: this account is paused, so syncing is off. Your changes stay on this device. Contact {email} to get it restored.":
		"Engram: esta cuenta está pausada, por lo que la sincronización está desactivada. Tus cambios permanecen en este dispositivo. Contacta a {email} para que la reactiven.",
	"Engram: this plugin is too old to sync (needs {version} or newer). Update it to continue.":
		"Engram: este plugin es demasiado antiguo para sincronizar (necesita {version} o superior). Actualízalo para continuar.",
	"Engram: this plugin is too old to sync. Update it to continue.":
		"Engram: este plugin es demasiado antiguo para sincronizar. Actualízalo para continuar.",
	"Engram: this plugin is too old to sync. {versions}":
		"Engram: este plugin es demasiado antiguo para sincronizar. {versions}",
	"Engram: this vault no longer exists on the server. Pick or create a vault to continue.":
		"Engram: esta bóveda ya no existe en el servidor. Elige o crea una bóveda para continuar.",
	"Engram: this version of Obsidian cannot store your sign-in securely, so it is saved in the vault's plugin settings. Update Obsidian to keep it out of the vault folder.":
		"Engram: esta versión de Obsidian no puede guardar tu inicio de sesión de forma segura, así que se guarda en la configuración del plugin de la bóveda. Actualiza Obsidian para mantenerlo fuera de la carpeta de la bóveda.",
	"Engram: update required": "Engram: actualización necesaria",
	"Engram: your login expired — open Engram settings to reconnect.":
		"Engram: tu sesión ha expirado — abre la configuración de Engram para volver a conectar.",
	"Engram: your server address uses http://, so your sign-in token travels unencrypted over the internet. Change it to https:// in Engram settings.":
		"Engram: la dirección de tu servidor usa http://, por lo que tu token de inicio de sesión viaja sin cifrar por internet. Cámbialo a https:// en la configuración de Engram.",
	"Engram: your server or login changed, so the last sign-in was not used. Sign in again if you still need it.":
		"Engram: tu servidor o inicio de sesión cambió, por lo que no se usó la última conexión. Inicia sesión de nuevo si lo necesitas.",
	"Engram: your server runs version {version}, which is too old for this plugin, so sync cannot connect. Update the server to {min} or newer.":
		"Engram: tu servidor tiene la versión {version}, que es demasiado antigua para este plugin, por lo que la sincronización no puede conectarse. Actualiza el servidor a la versión {min} o superior.",
	"Engram: {count} attachments skipped. See Sync Center for why.": {
		one: "Engram: Se omitió {count} adjunto. Consulta el Centro de sincronización para saber por qué.",
		many: "Engram: Se omitieron {count} adjuntos. Consulta el Centro de sincronización para saber por qué.",
		other: "Engram: Se omitieron {count} adjuntos. Consulta el Centro de sincronización para ver el motivo.",
	},
	"Engram: {count} files failed to sync{detail} — open Sync Center": {
		one: "Engram: {count} archivo no se pudo sincronizar{detail} — abre el Centro de sincronización",
		many: "Engram: Fallaron {count} archivos al sincronizarse{detail} — abre el Centro de sincronización",
		other: "Engram: Fallaron {count} archivos al sincronizarse{detail} — abre el Centro de sincronización",
	},
	"Engram: {count} notes have frontmatter problems. Open Sync Center to fix.": {
		one: "Engram: {count} nota tiene problemas en el frontmatter. Abre el Centro de sincronización para corregir.",
		many: "Engram: {count} notas tienen problemas en el frontmatter. Abre el Centro de sincronización para solucionarlos.",
		other: "Engram: {count} notas tienen problemas en el frontmatter. Abre el Centro de sincronización para corregir.",
	},
	"Engram: ⚠ {count} sync errors": {
		one: "Engram: ⚠ {count} error de sincronización",
		many: "Engram: ⚠ {count} errores de sincronización",
		other: "Engram: ⚠ {count} errores de sincronización",
	},
	"Enter a name for the new vault": "Introduce un nombre para la nueva bóveda",
	"Enter an API key first": "Introduce una clave API primero",
	Error: "Error",
	"Error: {error}": "Error: {error}",
	"Errors only": "Errores solamente",
	"Everything is in sync": "Todo está sincronizado",
	"Failed to start device flow. Check your Engram URL and try again.":
		"No se pudo iniciar el proceso de autenticación. Verifica tu URL de Engram e inténtalo de nuevo.",
	"Failed to switch vault: {error}": "No se pudo cambiar la bóveda: {error}",
	"File exceeds the {limit} limit": "El archivo excede el límite de {limit}",
	"File not found locally: {path}": "Archivo no encontrado localmente: {path}",
	"File too large for your plan.": "El archivo es demasiado grande para tu plan.",
	"File type not accepted": "Tipo de archivo no aceptado",
	"Files that will be deleted:": "Archivos que se eliminarán:",
	"Filter by folder…": "Filtrar por carpeta…",
	"Filter by tags…": "Filtrar por etiquetas…",
	"Finish setting up your account at app.engram.page to start syncing.":
		"Finaliza la configuración de tu cuenta en app.engram.page para empezar a sincronizar.",
	"Finish sync setup": "Finalizar la configuración de sincronización",
	"Finished with some errors. Open the sync log to see what failed.":
		"Finalizado con algunos errores. Abre el registro de sincronización para ver qué falló.",
	"First sync, this may take a moment.": "Primer sincronización, esto puede tardar un momento.",
	"Folder limit reached": "Límite de carpetas alcanzado",
	"Folder limit reached. New empty folders stay on this device. Delete folders or upgrade.":
		"Límite de carpetas alcanzado. Carpetas vacías nuevas permanecen en este dispositivo. Elimina carpetas o actualiza.",
	"Folder limit reached. Notes and files in new folders stay on this device. Delete folders or upgrade.":
		"Límite de carpetas alcanzado. Notas y archivos en carpetas nuevas permanecen en este dispositivo. Elimina carpetas o actualiza.",
	Free: "Gratuito",
	"From {path}": "Desde {path}",
	"Frontmatter could not be parsed": "No se pudo analizar el frontmatter",
	"Frontmatter isn't valid YAML.": "El frontmatter no es un YAML válido.",
	'Frontmatter key "{key}" could not be parsed as YAML.':
		'No se pudo analizar la clave del frontmatter "{key}" como YAML.',
	"Frontmatter needs a fix": "El frontmatter necesita una corrección",
	"Generate new code": "Generar nuevo código",
	"Getting set up": "Configuración",
	"Getting started…": "Empezando…",
	"GitHub Sponsors": "GitHub Sponsors",
	"How do you feel about Engram?": "¿Qué te parece Engram?",
	Idea: "Idea",
	"If this plugin saves you time, consider supporting development.":
		"Si este plugin te ahorra tiempo, considera apoyar el desarrollo.",
	Ignore: "Ignorar",
	"Ignore patterns": "Patrones ignorados",
	"Ignored ({count})": "Ignorados ({count})",
	"Ignored {path} — won't sync until restored from Sync Center.":
		"Ignorado {path} — no se sincronizará hasta que se restaure desde el Centro de sincronización.",
	"Imported from outside your vault": "Importados desde fuera de tu bóveda",
	Info: "Información",
	"Invalid API key": "Clave API inválida",
	"It's OK to email me about this": "Puedes enviarme un correo electrónico sobre esto",
	"Join our Discord": "Únete a nuestro Discord",
	Keyword: "Palabra clave",
	"Last sync: {when}": "Última sincronización: {when}",
	"Learn more": "Más información",
	"License: {name}": "Licencia: {name}",
	"Limit reached. Upgrade to continue.": "Límite alcanzado. Actualiza para continuar.",
	"Link Claude, Cursor, ChatGPT, or any MCP app so it can read and write your notes. ":
		"Vincula Claude, Cursor, ChatGPT o cualquier aplicación MCP para que pueda leer y escribir tus notas ",
	"Link Obsidian to Engram": "Conecta Obsidian a Engram",
	"Live sync did not connect in time. Try again in a moment.":
		"La sincronización en tiempo real no se conectó a tiempo. Inténtalo de nuevo en un momento.",
	"Live sync was refused for this account, so the comparison can't run. Check your plan or update the plugin.":
		"La sincronización en tiempo real fue rechazada para esta cuenta, por lo que la comparación no se puede ejecutar. Verifica tu plan o actualiza el plugin.",
	"Loading vaults…": "Cargando bóvedas…",
	"Love it": "Me encanta",
	"Make new vault": "Crear nueva bóveda",
	"Manage account": "Administrar cuenta",
	"Minimum severity that ships while diagnostics are on. Higher levels send fewer lines. Default: Warnings and errors.":
		"Nivel de severidad mínimo cuando los diagnósticos están activados. Los niveles más altos envían menos líneas. Predeterminado: Advertencias y errores.",
	"Missing on the server": "No encontrado en el servidor",
	"Name already taken": "El nombre ya está en uso",
	"Needs attention ({count})": "Requiere atención ({count})",
	"Network unavailable": "Red no disponible",
	"New files here are not uploaded: only tools use this folder name. Files already synced keep syncing.":
		"Los archivos nuevos aquí no se suben: solo las herramientas usan este nombre de carpeta. Los archivos ya sincronizados siguen sincronizándose.",
	"New files here are not uploaded: {file} shows that a tool made this folder. Files already synced keep syncing.":
		"Los archivos nuevos aquí no se suben: {file} indica que una herramienta creó esta carpeta. Los archivos ya sincronizados siguen sincronizándose.",
	"New here? Watch the setup video": "¿Eres nuevo aquí? Mira el video de configuración",
	"New vault": "Bóveda nueva",
	"No activity yet. Push or pull to see entries here.":
		"Aún no hay actividad. Envía o recibe para ver las entradas aquí.",
	"No files ignored. Use the ignore button on a failure row to stop syncing it.":
		"No hay archivos ignorados. Usa el botón de ignorar en una fila de error para detener su sincronización.",
	"No other vaults available.": "No hay otras bóvedas disponibles.",
	"No results found": "No se encontraron resultados",
	"No source path for this result": "No hay ruta de origen para este resultado",
	"No sync activity this session.": "No hay actividad de sincronización en esta sesión.",
	"No vault is selected. Pick a vault in Engram settings.":
		"No se ha seleccionado ninguna bóveda. Elige una bóveda en la configuración de Engram.",
	"No vaults found — first sync will create one":
		"No se encontraron bóvedas — la primera sincronización creará una",
	"Not approved yet. Approve the link in your browser, then check again.":
		"Aún no aprobado. Aprueba el enlace en tu navegador, luego verifica de nuevo.",
	"Not configured": "No configurado",
	"Not connected yet. Click to open settings and link this vault.":
		"Aún no está conectado. Haz clic para abrir la configuración y vincular esta bóveda.",
	"Not connected. Enter your Engram server URL below to start syncing.":
		"No conectado. Introduce la URL de tu servidor de Engram para empezar a sincronizar.",
	"Not now": "No ahora",
	"Not signed in, or the session expired. Sign in again in Engram settings.":
		"No has iniciado sesión, o la sesión ha expirado. Inicia sesión de nuevo en la configuración de Engram.",
	"Not signed in. Click to open settings and reconnect.":
		"No has iniciado sesión. Haz clic para abrir la configuración y volver a conectar.",
	"Not synced on your plan ({count})": "No se sincroniza en tu plan ({count})",
	"Not syncing: this account is paused. Contact {email}.":
		"No se está sincronizando: esta cuenta está pausada. Contacta a {email}.",
	"Not syncing: this plugin version is too old (needs {version} or newer). Click to update.":
		"No se está sincronizando: esta versión del plugin es demasiado antigua (necesita {version} o superior). Haz clic para actualizar.",
	"Not syncing: this plugin version is too old. Click to update.":
		"No se está sincronizando: esta versión del plugin es demasiado antigua. Haz clic para actualizar.",
	"Note couldn't be processed": "No se pudo procesar la nota",
	"Note limit reached. Upgrade to keep adding notes.":
		"Se ha alcanzado el límite de notas. Actualiza para seguir añadiendo notas.",
	"Note not synced locally": "Nota no sincronizada localmente",
	"Notes on this device": "Notas en este dispositivo",
	"Notes stored": "Notas almacenadas",
	"Nothing in this vault syncs until you choose how to merge it with the server.":
		"Nada de esta bóveda se sincroniza hasta que elijas cómo fusionarla con el servidor.",
	"Nothing is deleted.": "Nada se elimina.",
	"Nothing needs your attention. 🎉": "No hay nada que requiera tu atención. 🎉",
	"Nothing to sync yet — this vault is empty on both sides. Start syncing and everything you write appears on your other devices.":
		"Aún no hay nada que sincronizar: esta bóveda está vacía en ambos lados. Empieza a sincronizar y todo lo que escribas aparecerá en tus otros dispositivos.",
	"Nothing to sync yet: every file here is on your ignore list. Start syncing and everything you write appears on your other devices.":
		"Aún no hay nada que sincronizar: cada archivo aquí está en tu lista de ignorados. Empieza a sincronizar y todo lo que escribas aparecerá en tus otros dispositivos.",
	"Nothing was deleted: another sync is still running. Try again when it finishes.":
		"Nada se borró: otra sincronización está en curso. Inténtalo de nuevo cuando termine.",
	"Nothing was deleted: the full list of notes could not be read from the server. Try again.":
		"Nada se borró: no se pudo leer la lista completa de notas del servidor. Inténtalo de nuevo.",
	"Nothing will be deleted.": "Nada se borrará.",
	"Nothing will be removed from this device.": "Nada se eliminará de este dispositivo.",
	"Only part of the vault was pulled: the full list could not be read from the server. Try again.":
		"Solo se sincronizó parte de la bóveda: no se pudo leer la lista completa del servidor. Inténtalo de nuevo.",
	Open: "Abrir",
	"Open Connection": "Abrir conexión",
	"Open Engram": "Abrir Engram",
	"Open Engram settings": "Abrir la configuración de Engram",
	"Open Engram to check your vault and confirm everything synced.":
		"Abre Engram para revisar tu bóveda y confirmar que todo se sincronizó.",
	"Open connection tab": "Abrir pestaña de conexión",
	"Open note": "Abrir nota",
	"Open search sidebar": "Abrir la barra lateral de búsqueda",
	"Open sync center": "Abrir el Centro de sincronización",
	"Open sync setup": "Abrir configuración de sincronización",
	"Open the file to resolve the conflict, then sync again.":
		"Abre el archivo para resolver el conflicto, luego sincroniza de nuevo.",
	"Opens your browser to sign in, or create an account if you don't have one yet, then links this vault.":
		"Abre tu navegador para iniciar sesión o crear una cuenta si no la tienes, y luego vincula esta bóveda.",
	"Or authenticate with a token instead of signing in.":
		"O autentícate con un token en lugar de iniciar sesión.",
	"Paths to skip (one per line). Folder patterns end with /. Built-in: {configDir}/, .trash/, .git/":
		"Rutas a omitir (una por línea). Los patrones de carpeta terminan con /. Incorporados: {configDir}/, .trash/, .git/",
	"Pick a vault": "Elige una bóveda",
	"Pick a vault (previous: '{name}' not found)":
		"Elige una bóveda (anterior: '{name}' no encontrado)",
	"Pick a vault (previous: id {id} not found)":
		"Elige una bóveda (anterior: id {id} no encontrado)",
	"Pick a vault to sync with. We will recalculate the sync preview after you choose.":
		"Elige una bóveda para sincronizar. Recalcularemos la vista previa de la sincronización después de que la elijas.",
	"Plan usage": "Uso del plan",
	Plans: "Planes",
	"Privacy Policy": "Política de privacidad",
	Pro: "Pro",
	"Pull all aborted: another sync is running. Try again when it finishes.":
		"La descarga se interrumpió: otra sincronización está en curso. Inténtalo de nuevo cuando termine.",
	"Pull all failed: {error}": "La descarga de todo falló: {error}",
	"Pull all from server (force overwrite)": "Descargar todo desde el servidor (sobrescribir)",
	Pulled: "Recibido",
	"Push entire vault": "Enviar toda la bóveda",
	Pushed: "Enviado",
	"Python virtual environment": "Entorno virtual de Python",
	"Read it": "Léelo",
	"Real-time sync": "Sincronización en tiempo real",
	"Reconnect your account to resume syncing.":
		"Vuelve a conectar tu cuenta para reanudar la sincronización.",
	Refresh: "Actualizar",
	"Remote vault": "Bóveda remota",
	"Remove tag {tag}": "Eliminar etiqueta {tag}",
	"Replacing the remote stopped early: the ignore list changed during sync. Some remote notes were not removed; run it again.":
		"La sincronización remota se detuvo antes de tiempo: la lista de ignorados cambió durante la sincronización. Algunas notas remotas no se eliminaron; inténtalo de nuevo.",
	"Report an issue": "Reportar un problema",
	"Report an issue on GitHub": "Reporta un problema en GitHub",
	"Request failed ({status})": "La solicitud falló ({status})",
	Restore: "Restaurar",
	"Restored {path} — will sync on next push.":
		"Restaurado {path} — se sincronizará en el próximo envío.",
	"Retry all now": "Reintentar todo ahora",
	"Retrying automatically ({count})": "Reintentando automáticamente ({count})",
	"Review and accept": "Revisar y aceptar",
	"Run in background": "Ejecutar en segundo plano",
	"Run your own Engram server": "Ejecuta tu propio servidor de Engram",
	"Safe choice: combines both sides, nothing is deleted.":
		"Opción segura: combina ambos lados, nada se elimina.",
	Save: "Guardar",
	"Search across all vaults at once": "Busca en todas las bóvedas a la vez",
	"Search all your notes": "Busca todas tus notas",
	"Search failed — check connection": "Búsqueda fallida — verifica la conexión",
	"Search settings": "Configuración de búsqueda",
	"Search your vault…": "Busca en tu bóveda…",
	"See full pricing": "Ver precios completos",
	"See the AI setup guide": "Consulta la guía de configuración de la IA",
	"Select which vault this plugin syncs with.":
		"Selecciona la bóveda con la que este plugin se sincroniza.",
	"Self-hosted": "Autohospedado",
	Semantic: "Semántica",
	"Semantic search": "Búsqueda semántica",
	Send: "Enviar",
	"Send debug logs. Note content stays private.":
		"Enviar registros de depuración. El contenido de las notas se mantiene privado.",
	"Send detailed sync, vault, and connection activity to the server for troubleshooting, with distributed tracing on requests. Metadata only, never note content. Turns itself off after 24 hours.":
		"Envía información detallada de la sincronización, la bóveda y la conexión al servidor para solucionar problemas, con trazado distribuido en las solicitudes. Solo metadatos, nunca contenido de las notas. Se desactiva después de 24 horas.",
	"Send feedback": "Enviar comentarios",
	"Sending…": "Enviando…",
	"Server error": "Error del servidor",
	"Server error ({status}) — check Engram logs":
		"Error del servidor ({status}) — revisa los registros de Engram",
	"Server unreachable — changes will sync when connected":
		"Servidor inaccesible — los cambios se sincronizarán al conectarse",
	"Set up sync for this vault": "Configura la sincronización para esta bóveda",
	"Setup is not finished — nothing will sync until you choose a sync direction. Click to finish.":
		"La configuración no está finalizada; nada se sincronizará hasta que elijas una dirección de sincronización. Haz clic para finalizar.",
	"Show files ({count}) ▾": "Mostrar archivos ({count}) ▾",
	"Show sync log": "Mostrar registro de sincronización",
	"Showing {count} entries": {
		one: "Mostrando {count} entrada",
		many: "Mostrando {count} entradas",
		other: "Mostrando {count} entradas",
	},
	"Sign in": "Iniciar sesión",
	"Sign in (or enter your server URL and key) on the connection tab, then run your first sync.":
		"Inicia sesión (o introduce la URL de tu servidor y la clave) en la pestaña de conexión, y luego realiza tu primera sincronización.",
	"Sign in or create an account": "Inicia sesión o crea una cuenta",
	"Sign out": "Cerrar sesión",
	"Sign-in expired": "Sesión expirada",
	"Sign-in required to load vaults": "Inicio de sesión requerido para cargar las bóvedas",
	"Signed in as {email}": "Iniciado sesión como {email}",
	"Skip new files": "Omitir archivos nuevos",
	Skipped: "Omitido",
	"Some may be originals that were moved there. Open the folder to check them and move any back where they belong. Engram will not change them.":
		"Algunos podrían ser originales que fueron movidos allí. Abre la carpeta para revisarlos y mueve los que correspondan a su lugar. Engram no los modificará.",
	"Source: {link}": "Origen: {link}",
	"Start syncing": "Empezar la sincronización",
	Starter: "Starter",
	"Starting...": "Iniciando...",
	Stats: "Estadísticas",
	"Support development": "Apoya el desarrollo",
	"Switch to sign in": "Cambiar a iniciar sesión",
	"Switch vault": "Cambiar bóveda",
	"Switched to {mode}.": "Cambiado a {mode}.",
	Sync: "Sincronizar",
	"Sync anyway": "Sincronizar de todos modos",
	"Sync complete": "Sincronización completa",
	"Sync failed": "Sincronización fallida",
	"Sync in progress...": "Sincronización en curso...",
	"Sync log": "Registro de sincronización",
	"Sync now": "Sincronizar ahora",
	"Sync paused — click to choose a sync direction":
		"Sincronización pausada — haz clic para elegir la dirección de la sincronización",
	"Sync preview": "Vista previa de la sincronización",
	"Sync server": "Servidor de sincronización",
	"Sync these now": "Sincronizar ahora",
	"Sync...": "Sincronizando...",
	"Synced. Some attachments were skipped (see below).":
		"Sincronizado. Algunos adjuntos fueron omitidos (ver abajo).",
	"Syncing attachments": "Sincronizando adjuntos",
	"Syncing your vault": "Sincronizando tu bóveda",
	"Syncing...": "Sincronizando...",
	"Syncing…": "Sincronizando…",
	"Tell us anything": "Cuéntanos cualquier cosa",
	"Temporary errors. These clear themselves once the server recovers.":
		"Errores temporales. Se solucionan solos cuando el servidor vuelve a funcionar.",
	"Terms of Service": "Términos del servicio",
	"Thanks, we read every message.": "Gracias, leemos cada mensaje.",
	"That does not look like a complete server address. Include the scheme, for example http://127.0.0.1:4000":
		"Eso no parece una dirección de servidor completa. Incluye el esquema, por ejemplo http://127.0.0.1:4000",
	"That does not look like an Engram API key (expected {prefix}…).":
		"Eso no parece una clave API de Engram (se espera {prefix}…).",
	"The Engram server no longer accepts this plugin version (it needs {version} or newer), so notes are not being sent or received. Changes made on this device stay here until you update.":
		"El servidor de Engram ya no acepta esta versión del plugin (necesita {version} o superior), por lo que las notas no se están enviando ni recibiendo. Los cambios realizados en este dispositivo permanecen aquí hasta que actualices.",
	"The Engram server no longer accepts this plugin version, so notes are not being sent or received. Changes made on this device stay here until you update.":
		"El servidor de Engram ya no acepta esta versión del plugin, por lo que las notas no se están enviando ni recibiendo. Los cambios realizados en este dispositivo permanecen aquí hasta que actualices.",
	"The Engram server no longer accepts this plugin version. {versions} Changes made on this device stay here until you update.":
		"El servidor de Engram ya no acepta esta versión del plugin. {versions} Los cambios realizados en este dispositivo permanecen aquí hasta que actualices.",
	"The download failed. Edits to this file stay on this device until it works.":
		"La descarga falló. Los cambios en este archivo se guardan en este dispositivo hasta que funcione.",
	"The file is over the server's size limit. Compress or split it, then it will sync.":
		"El archivo supera el límite de tamaño del servidor. Comprime o divídelo, luego se sincronizará.",
	"The file is too large for the server.": "El archivo es demasiado grande para el servidor.",
	"The note synced, but its frontmatter could not be fully parsed. Open it to fix the highlighted line.":
		"La nota se sincronizó, pero no se pudo analizar completamente su frontmatter. Ábrela para corregir la línea resaltada.",
	"The server couldn't process this note. Check its contents, then edit and save to try again.":
		"El servidor no pudo procesar esta nota. Revisa su contenido, luego edita y guarda para intentarlo de nuevo.",
	"The server does not accept this type of file. It will retry if the file changes.":
		"El servidor no acepta este tipo de archivo. Lo volverá a intentar si el archivo cambia.",
	"The server lost this file's stored content and will try to restore it. Nothing on this device was changed.":
		"El servidor perdió el contenido almacenado de este archivo e intentará restaurarlo. Nada se modificó en este dispositivo.",
	"The server took too long to respond. Try again.":
		"El servidor tardó demasiado en responder. Inténtalo de nuevo.",
	"The sync stopped because you switched to another vault. Run it again if you still want it.":
		"La sincronización se detuvo porque cambiaste a otra bóveda. Ejecútala de nuevo si aún quieres sincronizar.",
	"The vault changed while loading. Close this and try again.":
		"La bóveda cambió mientras se cargaba. Cierra esto e inténtalo de nuevo.",
	"These files are fine. Each card below says why they did not sync.":
		"Estos archivos están bien. Cada tarjeta a continuación explica por qué no se sincronizaron.",
	"These files are in new folders. They stay on this device and sync once there is room. Delete folders or upgrade.":
		"Estos archivos están en carpetas nuevas. Permanecen en este dispositivo y se sincronizan cuando haya espacio. Elimina carpetas o actualiza.",
	"They came from:": "Provienen de:",
	"This account is paused, so notes are not being sent or received. Changes made on this device stay here. Contact {email} to get it restored. Syncing resumes by itself once it is.":
		"Esta cuenta está pausada, por lo que las notas no se están enviando ni recibiendo. Los cambios realizados en este dispositivo permanecen aquí. Contacta a {email} para que la reactiven. La sincronización se reanudará automáticamente cuando se reactive.",
	"This account was deleted. Contact support if that is wrong.":
		"Esta cuenta fue eliminada. Contacta con soporte si es incorrecto.",
	"This address uses http://, so your sign-in token travels unencrypted. Only use it on a network you trust, or switch to https://.":
		"Esta dirección usa http://, por lo que tu token de inicio de sesión viaja sin cifrar. Úsala solo en una red en la que confíes, o cambia a https://.",
	"This cannot be undone.": "Esto no se puede deshacer.",
	"This code expired before the link finished. Generate a new code to try again.":
		"Este código ha expirado antes de que se completara la conexión. Genera un nuevo código para intentarlo de nuevo.",
	"This device blocks the storage Engram needs to sync. On iPhone and iPad, Lockdown Mode does this: turn it off for Obsidian, then restart Obsidian.":
		"Este dispositivo bloquea el almacenamiento que Engram necesita para sincronizar. En iPhone y iPad, el Modo de Bloqueo hace esto: desactívalo para Obsidian, luego reinicia Obsidian.",
	"This device's vault is empty. Download {what} from the server?":
		"La bóveda de este dispositivo está vacía. ¿Descargar {what} del servidor?",
	"This file is outside your vault, so Engram did not rename it. Rename it to {path} yourself and it will sync again.":
		"Este archivo está fuera de tu bóveda, por lo que Engram no lo renombró. Renómbralo tú mismo a {path} y se sincronizará de nuevo.",
	"This file type isn't accepted by this server.":
		"Este tipo de archivo no es aceptado por este servidor.",
	"This note could not be processed and was skipped.":
		"Esta nota no se pudo procesar y se omitió.",
	"This note differs from the one on the server, and saving a copy of your version failed. Nothing was overwritten. Free up some space or shorten the note's name, then sync again.":
		"Esta nota es diferente a la que está en el servidor, y guardar una copia de tu versión falló. Nada se sobrescribió. Libera espacio o acorta el nombre de la nota, y luego sincroniza de nuevo.",
	"This server is self-hosted, so feedback is not collected here. ":
		"Este servidor es autohospedado, por lo que los comentarios no se recopilan aquí. ",
	"This server isn't accepting this attachment for your account.":
		"Este servidor no acepta este archivo adjunto para tu cuenta.",
	"This vault": "Esta bóveda",
	"This vault is empty on the server. Upload your {what}?":
		"Esta bóveda está vacía en el servidor. ¿Quieres subir tus {what}?",
	"Too large for the server": "Demasiado grande para el servidor",
	"Too many connected Obsidian vaults. Disconnect one or upgrade.":
		"Demasiadas bóvedas de Obsidian conectadas. Desconecta una o actualiza.",
	"Too many requests. Wait a moment and try again.":
		"Demasiadas solicitudes. Espera un momento e inténtalo de nuevo.",
	"Type {keyword} to confirm:": "Escribe {keyword} para confirmar:",
	"Unknown error": "Error desconocido",
	"Unlimited AI searches": "Búsquedas ilimitadas con IA",
	"Unlimited vaults": "Bóvedas ilimitadas",
	"Unresolved conflict": "Conflicto sin resolver",
	Untitled: "Sin título",
	Update: "Actualizar",
	"Update in settings": "Actualizar en la configuración",
	"Update required, not syncing": "Actualización necesaria, no se está sincronizando",
	"Update required: Engram is not syncing":
		"Actualización necesaria: Engram no se está sincronizando",
	Upgrade: "Actualizar",
	"Upload everything": "Subir todo",
	"Upload local files without downloading the remote":
		"Sube archivos locales sin descargar los remotos",
	"Upload {count} files from this vault": {
		one: "Subir {count} archivo de esta bóveda",
		many: "Cargar {count} archivos de esta bóveda",
		other: "Cargar {count} archivos de esta bóveda",
	},
	Uploading: "Subiendo",
	"Uploading {count}.": {
		one: "Subiendo {count}.",
		many: "Subiendo {count}.",
		other: "Subiendo {count}.",
	},
	"Uploads {up}, downloads {down}.": "Subidas {up}, descargas {down}.",
	"Use https:// for this server. Plain http:// would send your sign-in token unencrypted over the internet, so it is only allowed for localhost and private network addresses.":
		"Usa https:// para este servidor. El protocolo http:// enviaría tu token de inicio de sesión sin cifrar por internet, por lo que solo está permitido para localhost y direcciones de red privada.",
	"Using API key": "Usando clave API",
	Vault: "Bóveda",
	"Vault ID: {id}": "ID de la bóveda: {id}",
	"Vault limit reached. Upgrade for more vaults.":
		"Se ha alcanzado el límite de bóvedas. Actualiza para tener más bóvedas.",
	"Vault name": "Nombre de la bóveda",
	"Vault selection": "Selección de bóveda",
	"Vendored dependencies": "Dependencias incluidas",
	"Version: {version}": "Versión: {version}",
	"Waiting for authorization — connected, this will complete instantly.":
		"Esperando autorización — conectado, esto se completará al instante.",
	"Waiting for authorization — no live connection, checking every 30s.":
		"Esperando autorización — sin conexión activa, verificando cada 30 segundos.",
	"Warnings and errors (default)": "Advertencias y errores (predeterminado)",
	"WebSocket connected — live sync active": "WebSocket conectado — sincronización en vivo activa",
	"What Engram does, and how to connect your vault, start to finish.":
		"¿Qué hace Engram y cómo conectar tu bóveda, de principio a fin.",
	"What kind of feedback?": "¿Qué tipo de comentario?",
	"What's working, what's frustrating, what do you wish Engram did?":
		"¿Qué funciona, qué frustra, qué te gustaría que Engram hiciera?",
	'When a sync replaces a note with a different version from the server, your version is saved in the folder "{folder}" at the top of your vault. Engram never syncs that folder, and you can delete it when you no longer need it. Move a file out of it to sync it as a new note.':
		'Cuando una sincronización reemplaza una nota con una versión diferente del servidor, tu versión se guarda en la carpeta "{folder}" en la parte superior de tu bóveda. Engram nunca sincroniza esa carpeta, y puedes borrarla cuando ya no la necesites. Mueve un archivo fuera de ella para sincronizarlo como una nueva nota.',
	"Where this vault syncs to. Each backend keeps its own sign-in.":
		"Dónde se sincroniza esta bóveda. Cada servidor tiene su propio inicio de sesión.",
	"Will download {count} files.": {
		one: "Descargará {count} archivo.",
		many: "Descargará {count} de archivos.",
		other: "Descargará {count} archivos.",
	},
	"Will upload {count} files.": {
		one: "Subirá {count} archivo.",
		many: "Subirá {count} de archivos.",
		other: "Subirá {count} archivos.",
	},
	"You are about to:": "Estás a punto de:",
	"You are now pointing at a different cloud vault":
		"Ahora estás apuntando a una bóveda en la nube diferente",
	"You can close this and the sync keeps running in the background.":
		"Puedes cerrar esto y la sincronización continúa en segundo plano.",
	"You have {current}. Update to {target} or newer to keep syncing.":
		"Tienes {current}. Actualiza a {target} o superior para seguir sincronizando.",
	"You've used all the attachment storage on your plan. Upgrade for more.":
		"Has utilizado todo el almacenamiento de adjuntos de tu plan. Actualiza para obtener más.",
	"Your code:": "Tu código:",
	"Your feedback": "Tu opinión",
	"Your files were uploaded, but nothing was deleted on the server because its full list could not be read. Run it again.":
		"Tus archivos se subieron, pero nada se borró en el servidor porque no se pudo leer la lista completa. Ejecútala de nuevo.",
	"Your login expired. Sign in again in Engram settings to continue.":
		"Tu sesión ha expirado. Inicia sesión de nuevo en la configuración de Engram para continuar.",
	"Your plan's file limit is {limit}. Compress or split the file, then it will sync.":
		"El límite de archivos de tu plan es {limit}. Comprime o divide el archivo, luego se sincronizará.",
	"Your vault shares {percent} of its data with Engram":
		"Tu bóveda comparte {percent} de sus datos con Engram",
	attachments: "adjuntos",
	exact: "exacto",
	files: "archivos",
	folders: "carpetas",
	"match strength: {pct}%": "nivel de coincidencia: {pct}%",
	"matches meaning. Finds notes that never use the words you typed.":
		"coincide con el significado. Encuentra notas que nunca usan las palabras que escribiste.",
	"matches words and meaning together, plus this device. Widest results.":
		"coincide con las palabras y el significado, además de este dispositivo. Resultados más amplios.",
	"matches your words and their other forms — 'run' finds 'running' — plus this device.":
		"coincide con tus palabras y sus otras formas — 'run' encuentra 'running' — además de este dispositivo.",
	meaning: "significado",
	"meaning + exact": "significado + exacto",
	"not linked": "no enlazada",
	notes: "notas",
	"setup guide": "guía de configuración",
	"sync is paused": "la sincronización está pausada",
	"syncing now": "sincronizando ahora",
	unknown: "desconocido",
	"waiting for a connection": "esperando conexión",
	"waiting for a plugin update": "esperando una actualización del plugin",
	"waiting to retry": "esperando reintentar",
	"{count} attachments": {
		one: "{count} adjunto",
		many: "{count} adjuntos",
		other: "{count} adjuntos",
	},
	"{count} attachments skipped. See Sync Center.": {
		one: "{count} adjunto omitido. Consulta el Centro de sincronización.",
		many: "{count} adjuntos omitidos. Consulta el Centro de sincronización.",
		other: "{count} adjuntos omitidos. Consulta el Centro de sincronización.",
	},
	"{count} attachments will be skipped: this server only accepts text files.": {
		one: "Se omitirá {count} adjunto: este servidor solo acepta archivos de texto.",
		many: "Se omitirán {count} de adjuntos: este servidor solo acepta archivos de texto.",
		other: "Se omitirán {count} adjuntos: este servidor solo acepta archivos de texto.",
	},
	"{count} attempts": {
		one: "{count} intento",
		many: "{count} intentos",
		other: "{count} intentos",
	},
	"{count} conflicts need resolution": {
		one: "{count} conflicto necesita solución",
		many: "{count} conflictos que requieren solución",
		other: "{count} conflictos que resolver",
	},
	"{count} conflicts to resolve.": {
		one: "{count} conflicto a resolver.",
		many: "{count} conflictos a resolver.",
		other: "{count} conflictos a resolver.",
	},
	"{count} diverged": {
		one: "{count} divergente",
		many: "{count} divergido",
		other: "{count} divergieron",
	},
	'{count} failed. Run "{command}" for details.': {
		one: '{count} fallido. Ejecuta "{command}" para más detalles.',
		many: '{count} fallido. Ejecuta "{command}" para más detalles.',
		other: '{count} fallidos. Ejecuta "{command}" para más detalles.',
	},
	"{count} files": {
		one: "{count} archivo",
		many: "{count} archivos",
		other: "{count} archivos",
	},
	"{count} files already up to date": {
		one: "{count} archivo ya está actualizado",
		many: "{count} archivos ya están actualizados",
		other: "{count} archivos ya están actualizados",
	},
	"{count} files are outside your vault, so Engram did not rename them. See the Sync Center.": {
		one: "{count} archivo está fuera de tu bóveda, así que Engram no lo renombró. Consulta el Centro de sincronización.",
		many: "{count} archivos están fuera de tu bóveda, por lo que Engram no los renombró. Consulta el Centro de sincronización.",
		other: "{count} archivos están fuera de tu bóveda, así que Engram no los renombró. Consulta el Centro de sincronización.",
	},
	"{count} files are outside your vault, so they stay on this device and no longer sync. You can restore them in the Sync Center.":
		{
			one: "{count} archivo está fuera de tu bóveda, así que permanece en este dispositivo y ya no se sincroniza. Puedes restaurarlo en el Centro de sincronización.",
			many: "{count} archivos están fuera de tu bóveda, así que permanecen en este dispositivo y ya no se sincronizan. Puedes restaurarlos en el Centro de sincronización.",
			other: "{count} archivos están fuera de tu bóveda, así que permanecen en este dispositivo y ya no se sincronizan. Puedes restaurarlos en el Centro de sincronización.",
		},
	"{count} files could not be placed here: this device already has files with the same names, apart from upper and lower case letters. See the Sync Center.":
		{
			one: "Un archivo no se pudo colocar aquí: este dispositivo ya tiene un archivo con el mismo nombre (ignorando mayúsculas y minúsculas). Consulta el Centro de sincronización.",
			many: "{count} archivos no se pudieron colocar aquí: este dispositivo ya tiene archivos con los mismos nombres, ignorando mayúsculas y minúsculas. Consulta el Centro de sincronización.",
			other: "{count} archivos no se pudieron colocar aquí: este dispositivo ya tiene archivos con los mismos nombres (ignorando mayúsculas y minúsculas). Consulta el Centro de sincronización.",
		},
	"{count} files not included in your plan": {
		one: "{count} archivo no incluido en tu plan",
		many: "{count} archivos no incluidos en tu plan",
		other: "{count} archivos no incluidos en tu plan",
	},
	"{count} files queued": {
		one: "{count} archivo en cola",
		many: "{count} archivos en cola",
		other: "{count} archivos en cola",
	},
	"{count} ignored": {
		one: "{count} ignorado",
		many: "{count} ignorados",
		other: "{count} patrones ignorados",
	},
	"{count} missing on server": {
		one: "{count} falta en el servidor",
		many: "{count} faltantes en el servidor",
		other: "{count} faltantes en el servidor",
	},
	"{count} need attention": {
		one: "{count} requiere atención",
		many: "{count} requieren atención",
		other: "{count} requieren atención",
	},
	"{count} notes": { one: "{count} nota", many: "{count} notas", other: "{count} notas" },
	"{count} only on server": {
		one: "{count} solo en el servidor",
		many: "{count} solo en servidor",
		other: "{count} solo en el servidor",
	},
	"{count} queued — {reason}": {
		one: "{count} en cola — {reason}",
		many: "{count} en cola — {reason}",
		other: "{count} en cola — {reason}",
	},
	"{count} retrying": {
		one: "{count} reintentando",
		many: "{count} reintentando",
		other: "{count} reintentando",
	},
	"{desc} — should not be synced": "{desc} — no debe sincronizarse",
	"{first} and {second}": "{first} y {second}",
	"{formatted} per day": "{formatted} por día",
	"{label} ({count} queued)": {
		one: "{label} ({count} en cola)",
		many: "{label} ({count} en cola)",
		other: "{label} ({count} en cola)",
	},
	"{n} of 5": "{n} de 5",
	"{path} is outside your vault, so it stays on this device and no longer syncs. You can restore it in the Sync Center.":
		"{path} está fuera de tu bóveda, por lo que permanece en este dispositivo y ya no se sincroniza. Puedes restaurarlo en el Centro de sincronización.",
	"▶ Watch on YouTube": "▶ Ver en YouTube",
	"⚙️ Advanced": "⚙️ Avanzado",
	"⚠ Detected: {label}/ ({formatted} files)": "⚠ Detectado: {label} / ({formatted} archivos)",
	"✓ Engram server reachable (v{version})": "✓ Servidor de Engram accesible (v{version})",
	"✓ {count} synced": {
		one: "✓ {count} bóveda sincronizada",
		many: "✓ {count} sincronizado",
		other: "✓ {count} sincronizados",
	},
	"✕ {count} failed": {
		one: "✕ {count} fallido",
		many: "✕ {count} fallido",
		other: "✕ {count} fallidos",
	},
	"✗ couldn't reach a server at this URL": "✗ No se pudo acceder a un servidor en esta URL",
	"✗ server responded but isn't an Engram server":
		"✗ El servidor respondió, pero no es un servidor de Engram",
	"⤳ {count} skipped": {
		one: "⤳ {count} omitido",
		many: "⤳ {count} omitidos",
		other: "⤳ {count} omitidos",
	},
	"👋 Welcome": "👋 Bienvenido/a",
	"💬 Feedback": "💬 Comentarios",
	"🔄 Sync Center": "🔄 Centro de sincronización",
	"🔌 Connection": "🔌 Conexión",
};

export default es;
