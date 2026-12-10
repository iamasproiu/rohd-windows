'use strict';
// Server local (127.0.0.1) care:
//  1. serveste interfata din src/renderer pe o origine http reala
//  2. face proxy pentru streamuri si imagini -> scapa de CORS, mixed-content
//     si de redirectul 302 al panoului catre load balancer.

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const RENDERER_DIR = path.join(__dirname, '..', 'renderer');
const VENDOR_FILES = {
  '/vendor/hls.min.js': require.resolve('hls.js/dist/hls.min.js'),
  '/vendor/mpegts.min.js': require.resolve('mpegts.js/dist/mpegts.js')
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8'
};

const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) RO-HD-Desktop';
// User-Agent-ul curent: setarea utilizatorului > campul "user_agent" din panou > implicit.
// Il seteaza main.js dupa ce citeste panoul (vezi userAgent()).
let currentUA = DEFAULT_UA;
function setUserAgent(ua) { currentUA = (ua && String(ua).trim()) || DEFAULT_UA; }
function getUserAgent() { return currentUA; }

const enc = (u) => Buffer.from(u, 'utf8').toString('base64url');
const dec = (s) => Buffer.from(s, 'base64url').toString('utf8');

function isPlaylist(contentType, url) {
  return /mpegurl|m3u/i.test(contentType || '') || /\.m3u8(\?|$)/i.test(url);
}

// Rescrie URL-urile dintr-un playlist HLS ca sa treaca tot prin proxy.
function rewritePlaylist(text, baseUrl, prefix) {
  const abs = (u) => {
    try { return new URL(u, baseUrl).toString(); } catch { return u; }
  };
  return text.split('\n').map((line) => {
    const l = line.trim();
    if (!l) return line;
    if (l.startsWith('#')) {
      return line.replace(/URI="([^"]+)"/g, (_, u) => `URI="${prefix}${enc(abs(u))}"`);
    }
    return prefix + enc(abs(l));
  }).join('\n');
}

// GET upstream cu urmarirea redirecturilor (panoul XUI da 302 catre load balancer).
// "link" leaga cererea de client: cand playerul renunta, inchidem si conexiunea spre server.
function upstream(url, headers, cb, redirects, timeoutMs, link) {
  let target;
  try { target = new URL(url); } catch (e) { return cb(e); }
  if (link.closed) return;
  const mod = target.protocol === 'https:' ? https : http;
  let answered = false;
  const req = mod.request(target, {
    method: 'GET',
    headers: { 'User-Agent': currentUA, ...headers, host: target.host },
    rejectUnauthorized: false
  }, (res) => {
    const loc = res.headers.location;
    if (loc && res.statusCode >= 300 && res.statusCode < 400) {
      if (redirects >= 6) return cb(new Error('Prea multe redirecturi'));
      res.resume();
      answered = true;
      return upstream(new URL(loc, target).toString(), headers, cb, redirects + 1, timeoutMs, link);
    }
    answered = true;
    // Termenul e doar pana la raspuns. Dupa, vezi watchIdle: o pauza ceruta de player nu e o pana.
    req.setTimeout(0);
    cb(null, res, target.toString());
  });
  link.req = req;
  req.setTimeout(timeoutMs, () => req.destroy(new Error('Timeout la sursa')));
  // Dupa raspuns, erorile se trateaza pe raspuns (vezi handler), nu a doua oara aici.
  req.on('error', (e) => { if (!answered && !link.closed) { answered = true; cb(e); } });
  req.end();
}

/**
 * Taie conexiunea doar daca SERVERUL tace, nu si cand playerul are buffer destul si nu mai citeste.
 * Cand sursa se rupe, handlerul taie si spre player, care reia cu Range de unde a ramas.
 */
function watchIdle(up, res, ms) {
  let last = Date.now();
  up.on('data', () => { last = Date.now(); });
  res.on('drain', () => { last = Date.now(); });
  const t = setInterval(() => {
    if (res.writableNeedDrain) { last = Date.now(); return; }
    if (Date.now() - last > ms) up.destroy(new Error('Serverul nu mai trimite date'));
  }, 2000);
  const stop = () => clearInterval(t);
  up.on('close', stop);
  res.on('close', stop);
}

function serveStatic(req, res, urlPath) {
  const vendor = VENDOR_FILES[urlPath];
  const file = vendor || path.join(RENDERER_DIR, path.normalize(urlPath === '/' ? '/index.html' : urlPath));
  if (!vendor && !file.startsWith(RENDERER_DIR)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    res.end(buf);
  });
}

// Imaginile renunta mai repede: un logo lent nu are voie sa tina o conexiune 30 de secunde.
const IMAGE_TIMEOUT_MS = 10000;

function listen(server) {
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

/**
 * Doua servere locale cu acelasi handler, pe porturi diferite:
 *  - unul pentru interfata si streamuri,
 *  - unul doar pentru imagini (logo-uri, postere).
 * Chromium deschide maxim 6 conexiuni spre aceeasi adresa:port. Cu un singur server,
 * cateva logo-uri lente blocau toate cele 6 si canalul TV astepta la coada fara imagine.
 */
async function start() {
  const server = http.createServer(handler);
  const imgServer = http.createServer(handler);
  const port = await listen(server);
  const imgPort = await listen(imgServer);
  return { server, port, imgServer, imgPort };
}

function handler(req, res) {
  {
      const parsed = new URL(req.url, 'http://127.0.0.1');
      const p = parsed.pathname;

      if (p === '/p/s' || p === '/p/i') {
        let target;
        try { target = dec(parsed.searchParams.get('u') || ''); } catch { target = ''; }
        if (!/^https?:\/\//i.test(target)) { res.writeHead(400).end('bad url'); return; }

        const fwd = {};
        if (req.headers.range) fwd.range = req.headers.range;

        const link = { closed: false, req: null };
        res.on('close', () => { link.closed = true; if (link.req) link.req.destroy(); });

        upstream(target, fwd, (err, up, finalUrl) => {
          if (err) {
            if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
            res.end('proxy: ' + err.message);
            return;
          }
          const ct = up.headers['content-type'] || '';
          if (p === '/p/s' && process.env.ROHD_DEBUG) {
            // fara utilizator/parola: doar host si ultimul segment
            const fu = new URL(finalUrl);
            console.log('[proxy]', up.statusCode, ct, fu.host, '.../' + fu.pathname.split('/').pop());
          }
          // Sursa s-a rupt la mijloc: taiem si spre player, ca sa reincerce imediat
          // (altfel astepta la nesfarsit restul bucatii).
          up.on('error', () => res.destroy());
          up.on('aborted', () => res.destroy());
          watchIdle(up, res, p === '/p/i' ? IMAGE_TIMEOUT_MS : 20000);
          const ok = up.statusCode >= 200 && up.statusCode < 300;
          // Un 503 de la panou ramane 503: hls.js il reincearca. Ca lista goala, il oprea.
          if (p === '/p/s' && ok && isPlaylist(ct, finalUrl)) {
            let body = '';
            up.setEncoding('utf8');
            up.on('data', (c) => { body += c; });
            up.on('end', () => {
              const out = rewritePlaylist(body, finalUrl, '/p/s?u=');
              res.writeHead(200, {
                'Content-Type': 'application/vnd.apple.mpegurl',
                'Cache-Control': 'no-store',
                'Access-Control-Allow-Origin': '*'
              });
              res.end(out);
            });
            return;
          }
          const headers = {
            'Access-Control-Allow-Origin': '*',
            // Logo-urile si posterele raman in cache o zi, nu se mai descarca la fiecare pagina.
            'Cache-Control': p === '/p/i' && ok ? 'public, max-age=86400' : 'no-store'
          };
          for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
            if (up.headers[h]) headers[h] = up.headers[h];
          }
          res.writeHead(up.statusCode || 200, headers);
          up.pipe(res);
        }, 0, p === '/p/i' ? IMAGE_TIMEOUT_MS : 20000, link);
        return;
      }

      serveStatic(req, res, p);
  }
}

module.exports = { start, enc, setUserAgent, getUserAgent, DEFAULT_UA };
