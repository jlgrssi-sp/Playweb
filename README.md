# PlayWeb — Centro Multimedia Web

Versión web desplegable de **PlayWeb**, diseñada para alojarse en Internet (Render, Railway, Fly.io, Docker o VPS) o incrustarse en cualquier página web.

## Qué incluye

1. **Radios de España**: Emisoras curadas por música y programas + directorio España (+300 emisoras vía Radio Browser).
2. **TV Española en Directo**: Canales TDT en abierto (TDTChannels + respaldo integrado) con proxy HLS integrado para evitar bloqueos CORS.
3. **IPTV Smarters Player**: Xtream Codes (Directo, Películas VOD y Series), detección automática de URL completa y listas `.m3u` / `.m3u8`.
4. **Buscador de Vídeos y Música**: Búsqueda directa en YouTube (sin API Key), reproducción en segundo plano, mini-reproductor y cola.
5. **Mis Listas y Favoritos privados por navegador**:
   - Cada visitante guarda sus propios favoritos, listas de música y perfiles IPTV únicamente en su navegador (`localStorage`), sin mezclarse con otros usuarios ni guardar contraseñas IPTV en el servidor.
   - Incluye botón **💾 Copia de seguridad** para exportar/importar todo en un archivo `.json`.
6. **Seguridad web**:
   - Sin rutas locales de apagado ni exposición de IP interna.
   - Protección SSRF integrada en el proxy para impedir acceso a redes privadas o metadatos del servidor.
   - Cabeceras CORS habilitadas y compatibilidad con `<iframe>` y PWA móvil/tablet.

---

## Cómo probarlo en local

```bash
python3 server.py
```

Abre `http://localhost:8080` en tu navegador (puedes cambiar el puerto con `PORT=9000 python3 server.py`).

---

## Cómo publicarlo en Internet

> **Nota sobre plataformas**: Para streaming en directo (radios MP3/AAC y canales HLS de TV/IPTV), usa un servicio con proceso persistente como **Render**, **Railway**, **Fly.io** o un **VPS/Docker**. (Las funciones serverless puras con límite de 10 s como Vercel Hobby cortan los streams continuos).

### Opción 1: Render (recomendado, gratuito)
1. Sube la carpeta `playweb` a un repositorio de GitHub.
2. En [Render.com](https://render.com), pulsa **New → Blueprint** (o **Web Service**) y conecta el repositorio.
3. Render detectará automáticamente `render.yaml` (`python3 server.py` y healthcheck `/api/health`).
4. En ~1 minuto tendrás tu URL pública `https://playweb-xxxx.onrender.com` con HTTPS automático.

#### Persistencia permanente en la nube (Render gratuito)
El disco gratuito de Render es temporal y se borra al reiniciar o redesplegar. Para que tus **listas públicas, compartidas y la clave de sincronización** permanezcan siempre visibles en cualquier dispositivo nuevo, añade **una** de estas opciones en **Render → Environment → Environment Variables**:
- **Opción A (GitHub Gist automático, 1 minuto):** crea un Personal Access Token clásico en GitHub con el permiso `gist` y añádelo como `GITHUB_TOKEN`. PlayWeb creará y actualizará automáticamente un Gist privado con todas tus listas.
- **Opción B (Firebase Realtime Database):** crea una base en Firebase y añade `FIREBASE_DB_URL` (y opcionalmente `FIREBASE_DB_SECRET`).
- **Opción C (Upstash Redis):** añade `UPSTASH_REDIS_REST_URL` y `UPSTASH_REDIS_REST_TOKEN`.

#### Acceso privado opcional para compartir solo con amigos
Si quieres que solo tú y tus amigos podáis usar la web y su proxy:
- Añade la variable de entorno `ACCESS_CODE` con el código secreto que prefieras (ej. `ACCESS_CODE=mi-clave-amigos`).
- Al activar `ACCESS_CODE`, PlayWeb pedirá el código al entrar o permitirá desbloquear directamente mediante enlace/QR de invitación (`?invite=TU_CODIGO`).

### Opción 2: Railway
1. Sube la carpeta `playweb` a GitHub.
2. En [Railway.app](https://railway.app), crea un proyecto desde el repositorio.
3. Usará automáticamente `Procfile` (`web: python3 server.py`) y asignará `PORT`.

### Opción 3: Docker / VPS propio
```bash
docker build -t playweb .
docker run -d --name playweb -p 8080:8080 --restart unless-stopped playweb
```
Después puedes apuntar un subdominio (por ejemplo `play.tudominio.com`) con Nginx o Caddy (HTTPS automático) hacia `127.0.0.1:8080`.

---

## Cómo incrustar PlayWeb en tu página web

Una vez desplegado en tu dominio o en Render/Railway, puedes integrarlo en cualquier página web con un `<iframe>`:

```html
<iframe
  src="https://tu-playweb.onrender.com"
  title="PlayWeb"
  style="width:100%;height:85vh;min-height:680px;border:0;border-radius:14px;overflow:hidden;"
  allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
  allowfullscreen
></iframe>
```

O enlazarlo directamente desde un subdominio propio (`https://play.tudominio.com`) para que además los usuarios puedan instalarlo como **App (PWA)** en iPhone, iPad y Android.
