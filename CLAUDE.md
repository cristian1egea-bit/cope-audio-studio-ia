# CLAUDE.md · COPE Audio Studio IA

Instrucciones permanentes del proyecto. Léelas antes de cualquier cambio.

## Qué es
PWA para crear **cuñas de radio** para los clientes de Cristian Egea que se emiten en **COPE Elche**.
Voces de **ElevenLabs**, textos de **ChatGPT (API de OpenAI)** y música de **AudioJungle** (con derechos) o libre de derechos.
Se usa **solo en iPhone y iPad**, instalada desde Safari en la pantalla de inicio. **No hay servidor propio ni NAS**: todo funciona dentro del aparato.

## Reglas fijas
- Idioma: **español**. Voces: **acento peninsular** (filtro activado por defecto, con selector de género).
- Los textos de las cuñas los genera **ChatGPT con la API de OpenAI**, no Claude. Claude solo programa la app.
- Entrega siempre en **MP3** (44,1 kHz, 128 kbps).
- **Etiquetado automático** (botón ✨, como "Enhance" de la web de ElevenLabs): ChatGPT inserta etiquetas de audio en inglés (`[excited]`, `[short pause]`…) sin cambiar ninguna palabra; si cambia palabras, se rechaza. Las etiquetas solo funcionan con `eleven_v4`/`eleven_v3`: si el texto lleva etiquetas y el modelo elegido es otro, se genera con `eleven_v4`. El medidor de duración no cuenta las etiquetas.
- Modelo de ChatGPT: automático (elige el más económico disponible en la cuenta, lista `GPT_PREF` en `app.js`) o el que se elija en Ajustes.
- La duración se elige en la app (5–120 s, atajos 10/15/20/30/45/60) y un medidor estima si el texto cabe.
- Cada cambio (texto, voz o música) crea una **edición nueva**; las anteriores se conservan.
- **Guardar**: botones "Guardar edición en Archivos" y "Guardar como definitiva" → hoja de Compartir de iOS → "Guardar en Archivos", y el usuario elige la carpeta. Nombres `cliente_titulo_vN.mp3` y `cliente_titulo_DEFINITIVA.mp3`. Las cuñas no se publican en ningún sitio.
- No usar el NAS ni ningún servidor propio (decisión del 9-12-2026).
- Estética: fondo oscuro `#0a1020` y azul corporativo COPE (`--cope` en `styles.css`, valor aproximado hasta tener el manual de marca). No usar el logotipo de COPE.
- Todas las rutas relativas (la app se sirve desde una subcarpeta, p. ej. GitHub Pages).

## Seguridad
- Primera apertura: se crea una contraseña. Las claves (ElevenLabs, OpenAI, Envato) se cifran con AES-GCM 256 con una clave derivada por PBKDF2-SHA256 (310.000 iteraciones) y se guardan en IndexedDB. La clave derivada solo vive en memoria.
- Bloqueo automático tras 15 min en segundo plano y botón "Bloquear". Espera creciente tras 5 intentos fallidos.
- Las claves nunca van en el código, en el repositorio, en la URL ni en mensajes. Solo se envían al servicio que corresponde.
- CSP en `index.html`: solo scripts propios y `connect-src` limitado a api.elevenlabs.io, api.openai.com y api.envato.com. Si añades un servicio, añádelo ahí.
- Límite asumido: en una app sin servidor la clave tiene que llegar al aparato. Usar claves con permisos mínimos y límite de gasto.

## Datos en el aparato
- IndexedDB `cope-audio-studio`: `kv` (vault cifrado y borrador), `projects`, `versions`, `audio` (blobs MP3), `jobs`.
- Cola de trabajos persistente: al abrir la app o volver de segundo plano, lo que quedó "running" vuelve a "queued"; hasta 3 intentos con espera ante 429, 5xx o falta de red.
- `navigator.storage.persist()` al crear la cuenta. iOS puede borrar datos si falta espacio: las definitivas deben guardarse en Archivos.
- El iPhone y el iPad **no comparten** cuñas (cada aparato tiene las suyas).

## Particularidades de Safari en iOS/iPadOS (comprobar en cada cambio)
- **Audio**: `play()` solo dentro de un toque. Un único `<audio id="player" playsinline>`; `unlockAudio()` en el toque antes de cualquier `await`.
- **Guardar/exportar**: no existe `showSaveFilePicker` en iOS. `navigator.share({ files })` debe llamarse en el mismo toque, sin `await` previo (el blob ya está cargado en `blobs`). Respaldo: `<a download>`.
- **Instalación**: no hay `beforeinstallprompt`; se muestra la pista "Compartir → Añadir a pantalla de inicio". `apple-touch-icon` 180×180 opaco. Requiere HTTPS.
- **Suspensión**: iOS congela la app y corta las descargas; ver cola y `visibilitychange`.
- **Táctil**: inputs a 16 px, `touch-action: manipulation`, objetivos de 44 px o más, `safe-area-inset-*`.
- **Service worker**: solo guarda los archivos de la app; nunca llamadas a APIs.

## Fases
1. **PWA + ElevenLabs** (hecha): bloqueo y claves cifradas, voces reales (mis voces + biblioteca, género, peninsular), escucha, prueba con texto propio, locución MP3, ediciones, guardar en Archivos.
2. **Textos con ChatGPT**: briefing + varias ideas/URLs → OpenAI → 2-3 propuestas ajustadas a la duración. Leer webs desde Safari puede chocar con CORS: pasar las URLs a OpenAI (herramienta de búsqueda web) en vez de descargarlas.
3. **Música y mezcla en el aparato**: Web Audio (OfflineAudioContext) para ducking, fundidos y ajuste a la duración; codificar a MP3 en el navegador. AudioJungle con la API de Envato (buscar y descargar compras propias). Comprobar CORS de api.envato.com en un iPhone real antes de construir.
4. **Pulido**: comentarios del cliente, copia de seguridad/importación entre iPhone y iPad, avisos de créditos.

## AudioJungle / Envato: limitaciones conocidas
- La API permite **buscar** y **descargar compras propias**; **no compra ni licencia** pistas.
- Para radio hace falta licencia **Music Broadcast** o superior, no "Music Standard".
- Las previews llevan marca de agua: no usarlas en cuñas emitidas.
- Términos: caché ≤ 6 h, mostrar "Powered by Envato API", no usar "Envato" en el nombre de la app.

## Cómo probar
Servir la carpeta por HTTPS o en `http://localhost` (`python3 -m http.server`) y probar siempre en un iPhone y un iPad reales antes de dar una pantalla por buena.
