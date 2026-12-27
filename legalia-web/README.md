# legalia-web

Web de Legal.ia (servicio `web` del proyecto Railway `legal-ingesta`), con dictado por voz.

- `public/`: la app compilada (copia exacta de lo publicado el 05-11-2026) + `voz.js`.
- `public/voz.js`: graba audio en el teléfono y lo manda a `/voz/transcribir`. Reemplaza el
  dictado del navegador solo donde no funciona (iPhone con la app instalada, Firefox, Brave).
  Para probarlo en cualquier navegador: `localStorage.setItem("legalia_voz","grabar")`.
- `server.js`: sirve la app con las mismas cabeceras de seguridad y convierte el audio en texto
  con OpenAI (`gpt-4o-mini-transcribe`). Verifica la sesión del usuario contra `/yo` de la API.

Variables (en Railway, servicio `web`):
- `OPENAI_API_KEY` (obligatoria para activar el dictado; sin ella la app funciona igual que antes)
- `VOZ_MINUTOS_DIA` (tope global diario, 180 por defecto) y `VOZ_MINUTOS_USUARIO` (30 por defecto)

Publicar: `railway up --service web` desde esta carpeta (Dockerfile).
