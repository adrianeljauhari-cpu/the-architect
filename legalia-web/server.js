// Servidor de la web de Legal.ia: sirve la app y convierte en texto los audios del dictado por voz.
"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const PUERTO = Number(process.env.PORT || 8080);
const PUBLICO = path.join(__dirname, "public");
const API = process.env.LEGALIA_API || "https://api.legalia.com.ve";
const OPENAI_KEY = process.env.OPENAI_API_KEY || "";
const OPENAI_URL = process.env.OPENAI_URL || "https://api.openai.com/v1/audio/transcriptions";
const MODELO = process.env.VOZ_MODELO || "gpt-4o-mini-transcribe";
const MIN_DIA_GLOBAL = Number(process.env.VOZ_MINUTOS_DIA || 180);
const MIN_DIA_USUARIO = Number(process.env.VOZ_MINUTOS_USUARIO || 30);
const MAX_BYTES = 12 * 1024 * 1024;

const SEGURIDAD = {
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    "font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; " +
    "connect-src 'self' https://api-production-b6263.up.railway.app https://api.legalia.com.ve; " +
    "manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
  "permissions-policy": "microphone=(self), camera=(), geolocation=(), payment=()",
  "referrer-policy": "strict-origin-when-cross-origin",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

const TIPOS = {
  ".html": "text/html", ".js": "application/javascript", ".css": "text/css",
  ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".txt": "text/plain", ".json": "application/json",
  ".ico": "image/x-icon",
};

function responder(res, estado, cuerpo, extra) {
  res.writeHead(estado, Object.assign({}, SEGURIDAD, extra || {}));
  res.end(cuerpo);
}

function json(res, estado, obj) {
  responder(res, estado, JSON.stringify(obj), { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
}

// ---------- archivos de la app ----------
const INDEX = fs.readFileSync(path.join(PUBLICO, "index.html"));

function servirArchivo(req, res) {
  let ruta;
  try { ruta = decodeURIComponent(new URL(req.url, "http://x").pathname); } catch { ruta = "/"; }
  const archivo = path.normalize(path.join(PUBLICO, ruta));
  if (archivo.startsWith(PUBLICO + path.sep) && ruta !== "/" ) {
    let st = null;
    try { st = fs.statSync(archivo); } catch {}
    if (st && st.isFile()) {
      const ext = path.extname(archivo).toLowerCase();
      const cache = ruta.startsWith("/assets/") ? "public, max-age=31536000, immutable"
        : (ext === ".webmanifest" || ext === ".html" || ruta === "/voz.js") ? "no-cache" : "max-age=14400";
      res.writeHead(200, Object.assign({}, SEGURIDAD, {
        "content-type": TIPOS[ext] || "application/octet-stream",
        "content-length": st.size,
        "cache-control": cache,
      }));
      if (req.method === "HEAD") return res.end();
      return fs.createReadStream(archivo).pipe(res);
    }
  }
  // Cualquier otra ruta es la app (React decide qué pantalla mostrar).
  responder(res, 200, req.method === "HEAD" ? undefined : INDEX, { "content-type": "text/html", "cache-control": "no-cache" });
}

// ---------- dictado por voz ----------
const cacheSesion = new Map(); // hash del token -> vence (ms)
let dia = "";
let minutosHoy = 0;
const minutosUsuario = new Map();

function hoy() {
  const d = new Date(Date.now() - 4 * 3600 * 1000).toISOString().slice(0, 10); // hora de Caracas
  if (d !== dia) { dia = d; minutosHoy = 0; minutosUsuario.clear(); }
  return d;
}

async function sesionValida(token) {
  const clave = crypto.createHash("sha256").update(token).digest("hex");
  const vence = cacheSesion.get(clave);
  if (vence && vence > Date.now()) return clave;
  const r = await fetch(API + "/yo", { headers: { Authorization: "Bearer " + token, "User-Agent": "legalia-web" } });
  if (!r.ok) return null;
  cacheSesion.set(clave, Date.now() + 5 * 60 * 1000);
  if (cacheSesion.size > 5000) cacheSesion.clear();
  return clave;
}

function leerCuerpo(req) {
  return new Promise((ok, mal) => {
    const partes = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > MAX_BYTES) { mal(Object.assign(new Error("grande"), { codigo: 413 })); req.destroy(); return; }
      partes.push(c);
    });
    req.on("end", () => ok(Buffer.concat(partes)));
    req.on("error", mal);
  });
}

function extension(tipo) {
  if (/mp4|m4a|aac/.test(tipo)) return "mp4";
  if (/ogg/.test(tipo)) return "ogg";
  if (/mpeg|mp3/.test(tipo)) return "mp3";
  if (/wav/.test(tipo)) return "wav";
  return "webm";
}

async function transcribir(req, res) {
  if (!OPENAI_KEY) return json(res, 503, { detail: "El dictado por voz todavía no está activado." });
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) return json(res, 401, { detail: "Inicia sesión para dictar por voz." });

  let usuario;
  try { usuario = await sesionValida(token); }
  catch { return json(res, 502, { detail: "No se pudo verificar tu sesión. Inténtalo de nuevo." }); }
  if (!usuario) return json(res, 401, { detail: "Tu sesión terminó. Vuelve a ingresar para dictar por voz." });

  hoy();
  const usados = minutosUsuario.get(usuario) || 0;
  if (minutosHoy >= MIN_DIA_GLOBAL) return json(res, 429, { detail: "El dictado por voz llegó a su límite de hoy. Escribe tu mensaje o usa el micrófono del teclado." });
  if (usados >= MIN_DIA_USUARIO) return json(res, 429, { detail: "Llegaste al límite de dictado por voz de hoy. Mañana se renueva." });

  let audio;
  try { audio = await leerCuerpo(req); }
  catch (e) { return json(res, e.codigo || 400, { detail: "El audio es demasiado largo. Graba partes de máximo 5 minutos." }); }
  if (audio.length < 1000) return json(res, 400, { detail: "El audio salió vacío. Inténtalo de nuevo." });

  const tipo = String(req.headers["content-type"] || "audio/webm").split(";")[0];
  const segundos = Math.min(Math.max(Number(req.headers["x-duracion"]) || 0, audio.length / 8000), 330);
  const minutos = Math.max(segundos / 60, 0.1);

  const form = new FormData();
  form.append("file", new Blob([audio], { type: tipo }), "audio." + extension(tipo));
  form.append("model", MODELO);
  form.append("language", "es");
  form.append("response_format", "json");
  form.append("prompt", "Consulta legal en español de Venezuela para un abogado. Puede mencionar leyes, artículos, montos en bolívares, fechas y nombres.");

  let r, d;
  try {
    r = await fetch(OPENAI_URL, {
      method: "POST",
      headers: { Authorization: "Bearer " + OPENAI_KEY },
      body: form,
      signal: AbortSignal.timeout(90000),
    });
    d = await r.json().catch(() => ({}));
  } catch {
    return json(res, 502, { detail: "No se pudo convertir el audio en texto. Revisa tu conexión e inténtalo de nuevo." });
  }
  if (!r.ok) {
    console.error("transcripcion fallo", r.status, JSON.stringify(d).slice(0, 300));
    return json(res, 502, { detail: "No se pudo convertir el audio en texto. Inténtalo de nuevo en un momento." });
  }
  minutosHoy += minutos;
  minutosUsuario.set(usuario, usados + minutos);
  console.log("voz ok", dia, segundos.toFixed(0) + "s", "hoy " + minutosHoy.toFixed(1) + " min");
  json(res, 200, { texto: String(d.text || "").trim() });
}

const servidor = http.createServer((req, res) => {
  const ruta = (req.url || "/").split("?")[0];
  if (ruta === "/voz/transcribir") {
    if (req.method !== "POST") return json(res, 405, { detail: "Método no permitido." });
    return transcribir(req, res).catch((e) => {
      console.error("voz error", e && e.message);
      if (!res.headersSent) json(res, 500, { detail: "No se pudo convertir el audio en texto." });
    });
  }
  if (ruta === "/voz/estado") return json(res, 200, { activo: !!OPENAI_KEY });
  if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { detail: "Método no permitido." });
  servirArchivo(req, res);
});

servidor.listen(PUERTO, () => console.log("legalia-web escuchando en", PUERTO, "voz", OPENAI_KEY ? "activa" : "sin clave"));
