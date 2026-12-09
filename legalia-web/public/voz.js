// Legal.ia: dictado por voz que funciona en cualquier teléfono.
// Graba el audio con el micrófono, lo manda al servidor de Legal.ia para
// convertirlo en texto y lo entrega al botón de dictado de la app como si
// fuera el reconocimiento de voz del navegador.
(function () {
  "use strict";
  if (typeof window === "undefined" || !window.MediaRecorder) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;

  var ua = navigator.userAgent || "";
  var esIOS = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
  var instalada = navigator.standalone === true ||
    (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches);
  var nativo = window.SpeechRecognition || window.webkitSpeechRecognition;
  var forzado = false;
  try { forzado = localStorage.getItem("legalia_voz") === "grabar"; } catch (e) {}

  // Donde el dictado del navegador sí funciona, se deja tal cual.
  var esBrave = !!navigator.brave;
  if (nativo && !(esIOS && instalada) && !esBrave && !forzado) return;

  var MAX_SEG = 300; // 5 minutos por grabación

  function evento(texto, final) {
    var alt = { transcript: texto, confidence: 1 };
    var res = [alt];
    res.isFinal = !!final;
    res.item = function (i) { return res[i]; };
    var lista = [res];
    lista.item = function (i) { return lista[i]; };
    return { resultIndex: 0, results: lista };
  }

  function tipoAudio() {
    var tipos = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
    for (var i = 0; i < tipos.length; i++) {
      try { if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(tipos[i])) return tipos[i]; } catch (e) {}
    }
    return "";
  }

  function mmss(s) {
    var m = Math.floor(s / 60), r = s % 60;
    return m + ":" + (r < 10 ? "0" : "") + r;
  }

  function DictadoLegalia() {
    this.lang = "es-VE";
    this.continuous = true;
    this.interimResults = true;
    this.maxAlternatives = 1;
    this.onresult = null;
    this.onerror = null;
    this.onend = null;
    this.onstart = null;
    this._rec = null;
    this._flujo = null;
    this._partes = [];
    this._inicio = 0;
    this._reloj = null;
    this._limite = null;
    this._cancelado = false;
    this._terminado = false;
  }

  DictadoLegalia.prototype._emitir = function (nombre, dato) {
    var f = this[nombre];
    if (typeof f === "function") { try { f.call(this, dato); } catch (e) { /* la app maneja sus errores */ } }
  };

  DictadoLegalia.prototype._aviso = function (texto) {
    if (this.interimResults) this._emitir("onresult", evento(texto, false));
  };

  DictadoLegalia.prototype._fin = function () {
    if (this._terminado) return;
    this._terminado = true;
    clearInterval(this._reloj);
    clearTimeout(this._limite);
    if (this._flujo) { this._flujo.getTracks().forEach(function (t) { t.stop(); }); this._flujo = null; }
    this._emitir("onend", {});
  };

  DictadoLegalia.prototype._error = function (codigo) {
    this._aviso("");
    this._emitir("onerror", { error: codigo });
    this._fin();
  };

  DictadoLegalia.prototype.start = function () {
    var yo = this;
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (flujo) {
      if (yo._cancelado) { flujo.getTracks().forEach(function (t) { t.stop(); }); yo._fin(); return; }
      yo._flujo = flujo;
      var tipo = tipoAudio();
      var rec;
      try {
        rec = new MediaRecorder(flujo, tipo ? { mimeType: tipo, audioBitsPerSecond: 32000 } : { audioBitsPerSecond: 32000 });
      } catch (e) {
        rec = new MediaRecorder(flujo);
      }
      yo._rec = rec;
      rec.ondataavailable = function (e) { if (e.data && e.data.size) yo._partes.push(e.data); };
      rec.onstop = function () { yo._procesar(rec.mimeType || tipo || "audio/webm"); };
      rec.start(1000);
      yo._inicio = Date.now();
      yo._emitir("onstart", {});
      yo._aviso("Grabando 0:00 · toca el micrófono para terminar");
      yo._reloj = setInterval(function () {
        var s = Math.floor((Date.now() - yo._inicio) / 1000);
        yo._aviso("Grabando " + mmss(s) + " · toca el micrófono para terminar");
      }, 1000);
      yo._limite = setTimeout(function () { yo.stop(); }, MAX_SEG * 1000);
    }).catch(function (e) {
      var n = e && e.name;
      yo._error(n === "NotAllowedError" || n === "SecurityError" ? "not-allowed" : "audio-capture");
    });
  };

  DictadoLegalia.prototype.stop = function () {
    clearInterval(this._reloj);
    clearTimeout(this._limite);
    if (this._rec && this._rec.state !== "inactive") {
      try { this._rec.stop(); return; } catch (e) {}
    }
    if (!this._rec) this._cancelado = true;
    this._aviso("");
    this._fin();
  };

  DictadoLegalia.prototype.abort = function () {
    this._cancelado = true;
    this.stop();
  };

  DictadoLegalia.prototype._procesar = function (tipo) {
    var yo = this;
    var duracion = (Date.now() - yo._inicio) / 1000;
    if (yo._flujo) { yo._flujo.getTracks().forEach(function (t) { t.stop(); }); yo._flujo = null; }
    if (yo._cancelado || duracion < 1 || !yo._partes.length) { yo._aviso(""); yo._fin(); return; }
    var audio = new Blob(yo._partes, { type: tipo.split(";")[0] });
    yo._partes = [];
    yo._aviso("Convirtiendo tu audio en texto…");
    var token = null;
    try { token = localStorage.getItem("legalia_token"); } catch (e) {}
    var cabeceras = { "Content-Type": audio.type || "audio/webm", "X-Duracion": String(Math.round(duracion)) };
    if (token) cabeceras.Authorization = "Bearer " + token;
    fetch("/voz/transcribir", { method: "POST", headers: cabeceras, body: audio })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, status: r.status, d: d }; });
      })
      .then(function (x) {
        if (!x.ok) {
          if (x.status === 503) { yo._error("service-not-allowed"); return; }
          mostrarAviso((x.d && x.d.detail) || "No se pudo convertir el audio en texto. Inténtalo de nuevo.");
          yo._error("servidor");
          return;
        }
        var texto = (x.d && x.d.texto || "").trim();
        if (texto) yo._emitir("onresult", evento(texto, true));
        else { yo._aviso(""); mostrarAviso("No se entendió el audio. Intenta hablar más cerca del micrófono."); }
        yo._fin();
      })
      .catch(function () { yo._error("network"); });
  };

  // Aviso breve para mensajes que el botón de la app no muestra por sí solo.
  function mostrarAviso(texto) {
    try {
      var p = document.createElement("div");
      p.textContent = texto;
      p.setAttribute("role", "status");
      p.style.cssText = "position:fixed;left:50%;top:16px;transform:translateX(-50%);max-width:88vw;" +
        "background:#fff;color:#7a1f2b;padding:10px 14px;border-radius:10px;font:14px Inter,system-ui,sans-serif;" +
        "box-shadow:0 4px 16px rgba(0,0,0,.18);z-index:9999";
      document.body.appendChild(p);
      setTimeout(function () { p.remove(); }, 7000);
    } catch (e) {}
  }

  window.SpeechRecognition = DictadoLegalia;
  window.webkitSpeechRecognition = DictadoLegalia;
  window.__legaliaVoz = true;
})();
