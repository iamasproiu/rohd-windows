'use strict';
// Alege motorul de redare in functie de ce trimite panoul si tine redarea in viata:
// un supraveghetor verifica la 2 secunde daca imaginea avanseaza si, daca nu, sare peste
// gol sau reconecteaza sursa. Serverele IPTV inchid des conexiunea; VLC face la fel.

import { proxy } from './xtream.js';

const TICK_MS = 2000;
const NUDGE_MS = 6000;          // blocat atat, dar cu date in buffer -> sarim peste gol
const RESTART_LIVE_MS = 12000;  // blocat atat -> reconectam canalul
const RESTART_VOD_MS = 25000;   // la filme asteptam mai mult: reteaua poate fi doar lenta
const MAX_FAILS = 12;           // reconectari consecutive fara nicio imagine, apoi mesaj

let current = null;

async function probe(proxied) {
  try {
    const res = await fetch(proxied, { headers: { Range: 'bytes=0-1' } });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    // nu consumam corpul
    if (res.body) res.body.cancel().catch(() => {});
    return ct;
  } catch {
    return '';
  }
}

export function destroy() {
  if (!current) return;
  const c = current;
  current = null;
  c.stop();
}

/* ---------- motoare: fiecare intoarce o functie de oprire ---------- */

function startHls(video, src, live, ev, startAt) {
  const hls = new window.Hls({
    enableWorker: true,             // demuxarea pe alt fir, nu pe cel al interfetei
    lowLatencyMode: false,
    startPosition: startAt > 0 ? startAt : -1,
    // Buffer mic si curatat: destul pentru o pana scurta, fara sa umple memoria.
    maxBufferLength: 30,
    maxMaxBufferLength: 60,
    maxBufferSize: 40 * 1000 * 1000,
    backBufferLength: live ? 10 : 30,
    liveSyncDurationCount: 3,
    capLevelToPlayerSize: true,     // nu decodam 1080p intr-o fereastra mica
    manifestLoadingTimeOut: 20000,
    // Pene scurte ale serverului: reincercam in continuu, iar intre timp se reda din buffer.
    levelLoadingTimeOut: 10000,
    levelLoadingMaxRetry: 30,
    levelLoadingRetryDelay: 1000,
    levelLoadingMaxRetryTimeout: 2000,
    fragLoadingTimeOut: 20000,
    fragLoadingMaxRetry: 30,
    fragLoadingRetryDelay: 1000,
    fragLoadingMaxRetryTimeout: 2000
  });
  let mediaFixes = 0;
  let lastFix = 0;
  hls.on(window.Hls.Events.ERROR, (_e, data) => {
    if (!data.fatal) return;
    const d = String(data.details || 'necunoscută');
    if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
      const now = Date.now();
      if (now - lastFix > 30000) mediaFixes = 0;
      lastFix = now;
      if (mediaFixes++ < 2) { hls.recoverMediaError(); return; }
    }
    // Panoul a raspuns cu altceva decat o lista HLS: inainte de prima imagine,
    // app.js trece pe celalalt format; dupa, reconectam.
    const format = /manifest(Parsing|Load|Incompatible)/i.test(d) || /levelEmpty/i.test(d);
    ev.fail('Eroare HLS: ' + d, format);
  });
  hls.loadSource(src);
  hls.attachMedia(video);
  return () => hls.destroy();
}

function startMpegts(video, src, live, ev) {
  const p = window.mpegts.createPlayer(
    { type: 'mpegts', isLive: live, url: src },
    {
      // enableWorker ramane false: cu worker pornit nu porneste niciun fetch.
      enableWorker: false,
      enableStashBuffer: true,
      stashInitialSize: 384 * 1024,
      // Fara "alergat dupa live": tinea doar ~1 s in buffer si sacada la orice intarziere.
      liveBufferLatencyChasing: false,
      lazyLoad: !live,
      // Implicit e false: imaginea deja vazuta ramanea in memorie pana se umplea si se bloca.
      autoCleanupSourceBuffer: true,
      autoCleanupMaxBackwardDuration: 30,
      autoCleanupMinBackwardDuration: 10
    }
  );
  p.on(window.mpegts.Events.ERROR, (type, detail) => ev.fail('Eroare stream: ' + type + ' / ' + detail, true));
  // La live, "gata de incarcat" inseamna ca serverul a inchis conexiunea.
  if (live) p.on(window.mpegts.Events.LOADING_COMPLETE, () => ev.ended());
  p.attachMediaElement(video);
  p.load();
  return () => {
    try { p.pause(); p.unload(); p.detachMediaElement(); } catch { /* deja oprit */ }
    p.destroy();
  };
}

function startNative(video, src, ev, startAt) {
  const onError = () => {
    const code = video.error && video.error.code;
    ev.fail(code === 3 || code === 4
      ? 'Acest fișier nu poate fi redat.'
      : 'Conexiunea la server s-a întrerupt.', false, code === 4);
  };
  const onMeta = () => { if (startAt > 0) video.currentTime = startAt; };
  video.addEventListener('error', onError);
  video.addEventListener('loadedmetadata', onMeta, { once: true });
  video.src = src;
  return () => {
    video.removeEventListener('error', onError);
    video.removeEventListener('loadedmetadata', onMeta);
    video.removeAttribute('src');
    video.load();
  };
}

/**
 * @param {HTMLVideoElement} video
 * @param {string} url        URL-ul original de la panou
 * @param {object} opts       { live, onError(msg, {format}), onEngine(engine, ct), onStatus(text) }
 */
export async function play(video, url, opts = {}) {
  destroy();
  const live = !!opts.live;
  const src = new URL(proxy(url), location.href).href;
  const log = opts.onStatus || (() => {});

  let stopEngine = null;
  let timer = null;
  let retryTimer = null;
  let dead = false;
  let everPlayed = false;
  let fails = 0;          // reconectari la rand fara progres
  let lastT = -1;
  let stuckSince = 0;
  let nudged = false;
  let drained = false;    // serverul a inchis; mai redam ce e in buffer
  let pausedAt = 0;
  let goodTicks = 0;
  let resumeAt = 0;       // ultima pozitie buna la filme (currentTime devine 0 la reconectare)

  const session = {
    stop() {
      dead = true;
      clearInterval(timer);
      clearTimeout(retryTimer);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('play', onResume);
      if (stopEngine) { try { stopEngine(); } catch { /* ignora */ } }
      stopEngine = null;
    }
  };
  current = session;

  // Live: fara proba. Formatul e deja cunoscut din adresa (.m3u8 / .ts), iar proba ar deschide
  // o a doua conexiune spre server - conturile cu o singura conexiune ar fi refuzate.
  const ct = live ? '' : await probe(src);
  if (dead) return null;
  const isHls = /mpegurl|m3u/.test(ct) || /\.m3u8(\?|$)/i.test(url);
  // Filmele (mp4, mkv...) merg pe playerul nativ, cel mai usor, chiar daca serverul le trimite
  // ca "octet-stream".
  const isFile = /\.(mp4|m4v|mkv|webm|mov|avi)(\?|$)/i.test(url) && !/mp2t|mpegts/.test(ct);
  const isTs = /mp2t|mpegts|octet-stream/.test(ct) || /\.ts(\?|$)/i.test(url);
  let engine = isHls ? 'hls' : isFile ? 'native'
    : (isTs ? 'mpegts' : (/mp4|webm|matroska/.test(ct) ? 'native' : 'mpegts'));
  if (engine === 'hls' && !(window.Hls && window.Hls.isSupported())) engine = 'native';
  if (engine === 'mpegts' && !(window.mpegts && window.mpegts.isSupported())) engine = 'native';
  if (opts.onEngine) opts.onEngine(engine, ct);

  function launch(startAt) {
    if (dead) return;
    lastT = -1;
    stuckSince = Date.now();
    nudged = false;
    drained = false;
    goodTicks = 0;
    let active = true;
    const ev = {
      fail(msg, format, permanent) {
        if (!active || dead) return;
        if (!everPlayed && format) { active = false; giveUp(msg, true); return; }
        if (permanent && !everPlayed) { active = false; giveUp(msg, false); return; }
        active = false;
        restart(msg);
      },
      ended() { if (active && !dead) drained = true; }
    };
    const stop = engine === 'hls' ? startHls(video, src, live, ev, startAt)
      : engine === 'mpegts' ? startMpegts(video, src, live, ev)
        : startNative(video, src, ev, startAt);
    stopEngine = () => { active = false; stop(); };
    if (engine === 'mpegts' && startAt > 0) video.currentTime = startAt;
    video.play().catch(() => {});
  }

  function giveUp(msg, format) {
    const s = stopEngine;
    stopEngine = null;
    clearInterval(timer);
    if (s) s();
    if (opts.onError) opts.onError(msg, { format });
  }

  function restart(reason) {
    if (dead || retryTimer) return;
    if (++fails > MAX_FAILS) { giveUp('Serverul nu răspunde. Încearcă din nou sau alege alt canal.', false); return; }
    // La filme reluam de unde am ramas; la live, de la momentul curent.
    const at = live ? 0 : (video.currentTime || resumeAt);
    log('reconectare ' + fails + ' (' + reason + ')');
    const s = stopEngine;
    stopEngine = null;
    if (s) { try { s(); } catch { /* ignora */ } }
    retryTimer = setTimeout(() => { retryTimer = null; launch(at); }, fails === 1 ? 200 : Math.min(8000, 1000 * fails));
  }

  const bufferedAhead = () => {
    const b = video.buffered;
    for (let i = 0; i < b.length; i++) {
      if (b.start(i) <= video.currentTime + 0.1 && b.end(i) > video.currentTime) return b.end(i) - video.currentTime;
    }
    return 0;
  };

  function tick() {
    if (dead || retryTimer || !stopEngine) return;
    const now = Date.now();
    if (video.paused && pausedAt) { stuckSince = now; return; }
    if (video.ended && !live) return;

    const t = video.currentTime;
    if (lastT >= 0 && Math.abs(t - lastT) > 0.2) {
      everPlayed = true;
      resumeAt = t;
      stuckSince = now;
      nudged = false;
      if (++goodTicks >= 5) fails = 0;   // 10 s de redare buna: contorul o ia de la zero
      // Serverul a inchis conexiunea: reconectam inainte sa ramanem fara imagine.
      if (drained && bufferedAhead() < 1.5) restart('serverul a închis conexiunea');
      lastT = t;
      return;
    }
    lastT = t;
    goodTicks = 0;
    const stuck = now - stuckSince;
    if (drained && stuck >= TICK_MS) { restart('serverul a închis conexiunea'); return; }
    if (!nudged && everPlayed && stuck >= NUDGE_MS) {
      nudged = true;
      const b = video.buffered;
      for (let i = 0; i < b.length; i++) {
        if (b.start(i) > t) { log('salt peste gol'); video.currentTime = b.start(i) + 0.1; break; }
      }
      video.play().catch(() => {});
    }
    // Inainte de prima imagine, app.js are propriul termen (15 s) pentru schimbarea formatului.
    const limit = live ? (everPlayed || fails ? RESTART_LIVE_MS : 20000) : RESTART_VOD_MS;
    if (stuck >= limit) restart('imaginea stă pe loc de ' + Math.round(stuck / 1000) + ' s');
  }

  // Pauza ceruta de utilizator. Dupa o pauza lunga la live, reluam de la momentul curent:
  // vechiul buffer nu mai are continuare pe server.
  function onPause() { if (stopEngine && !retryTimer && !video.ended) pausedAt = Date.now(); }
  function onResume() {
    const long = pausedAt && Date.now() - pausedAt > 15000;
    pausedAt = 0;
    stuckSince = Date.now();
    if (live && long && stopEngine && !retryTimer) restart('reluare după pauză');
  }
  video.addEventListener('pause', onPause);
  video.addEventListener('play', onResume);

  launch(0);
  if (!dead && stopEngine) timer = setInterval(tick, TICK_MS);
  return engine;
}
