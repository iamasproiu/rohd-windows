'use strict';
// Alege motorul de redare in functie de ce trimite panoul.
// Panoul XUI retransmite adesea MPEG-TS indiferent de extensia ceruta,
// deci verificam content-type-ul inainte (prin proxy-ul local).

import { proxy } from './xtream.js';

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
  try { current.destroy(); } catch { /* ignora */ }
  current = null;
}

/**
 * @param {HTMLVideoElement} video
 * @param {string} url        URL-ul original de la panou
 * @param {object} opts       { live: boolean, onError, onEngine }
 */
export async function play(video, url, opts = {}) {
  destroy();
  const src = proxy(url);
  // Live: fara proba. Formatul e deja cunoscut din adresa (.m3u8 / .ts), iar proba ar deschide
  // o a doua conexiune spre server - conturile cu o singura conexiune ar fi refuzate.
  const ct = opts.live ? '' : await probe(src);
  const isHls = /mpegurl|m3u/.test(ct) || /\.m3u8(\?|$)/i.test(url);
  const isTs = /mp2t|mpegts|octet-stream/.test(ct) || /\.ts(\?|$)/i.test(url);
  const engine = isHls ? 'hls' : (isTs ? 'mpegts' : (/mp4|webm|matroska/.test(ct) ? 'native' : 'mpegts'));
  if (opts.onEngine) opts.onEngine(engine, ct);

  if (engine === 'hls' && window.Hls && window.Hls.isSupported()) {
    const hls = new window.Hls({
      lowLatencyMode: false,
      backBufferLength: 30,
      manifestLoadingTimeOut: 20000,
      fragLoadingTimeOut: 30000
    });
    hls.loadSource(src);
    hls.attachMedia(video);
    let netRetries = 0;
    hls.on(window.Hls.Events.ERROR, (_e, data) => {
      if (!data.fatal) return;
      const d = String(data.details || '');
      // Panoul a raspuns cu altceva decat o lista HLS (de ex. MPEG-TS brut sau o eroare):
      // reincercarea aceleiasi adrese nu poate reusi - app.js trece pe celalalt format.
      if (/manifest(Parsing|Load|Incompatible)/i.test(d) || /levelEmpty/i.test(d)) {
        if (opts.onError) opts.onError('Eroare HLS: ' + d, { format: true });
        return;
      }
      if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR && netRetries++ < 4) { hls.startLoad(); return; }
      if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) { hls.recoverMediaError(); return; }
      if (opts.onError) opts.onError('Eroare HLS: ' + (d || 'necunoscută'), { format: false });
    });
    current = { destroy: () => { hls.destroy(); } };
    video.play().catch(() => {});
    return engine;
  }

  if (engine === 'mpegts' && window.mpegts && window.mpegts.isSupported()) {
    const player = window.mpegts.createPlayer(
      { type: 'mpegts', isLive: !!opts.live, url: src },
      // enableWorker MUST stay false - cu worker pornit nu porneste niciun fetch.
      { enableWorker: false, enableStashBuffer: !opts.live, stashInitialSize: opts.live ? 128 : 1024,
        liveBufferLatencyChasing: !!opts.live, lazyLoad: !opts.live }
    );
    player.attachMediaElement(video);
    player.load();
    player.on(window.mpegts.Events.ERROR, (type, detail) => {
      // Daca MPEG-TS nu porneste deloc, app.js poate incerca HLS pentru acest canal.
      if (opts.onError) opts.onError('Eroare stream: ' + type + ' / ' + detail, { format: true });
    });
    current = { destroy: () => { try { player.pause(); player.unload(); player.detachMediaElement(); } catch {} player.destroy(); } };
    video.play().catch(() => {});
    return engine;
  }

  video.src = src;
  current = { destroy: () => { video.removeAttribute('src'); video.load(); } };
  video.play().catch(() => {});
  return 'native';
}
