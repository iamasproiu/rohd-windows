// Test de durata al playerului pe serverul fals (cere Node 22+).
// node scripts/soak.js <folder aplicatie> <port> <m3u8|ts|mp4|mkv> <secunde> <folder media>
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const [, , APP, PORT, FORMAT, SECS, MEDIA] = process.argv;
const electron = require('electron');
const UD = fs.mkdtempSync(path.join(os.tmpdir(), 'rohd-soak-'));
fs.writeFileSync(path.join(UD, 'rohd-config.json'), JSON.stringify({ portal_url: `http://127.0.0.1:${PORT}/` }));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const DBG = +PORT + 1000;

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, 'test-server.js'), PORT, FORMAT, MEDIA], { stdio: 'inherit' });
  await wait(500);
  const app = spawn(electron, [path.resolve(APP), `--remote-debugging-port=${DBG}`, `--user-data-dir=${UD}`, '--mute-audio'], { stdio: 'ignore' });
  process.on('exit', () => { app.kill(); srv.kill(); fs.rmSync(UD, { recursive: true, force: true }); });

  let page;
  for (let i = 0; i < 40 && !page; i++) {
    await wait(500);
    try { page = (await (await fetch(`http://127.0.0.1:${DBG}/json/list`)).json()).find((t) => t.type === 'page'); } catch { /* porneste */ }
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let id = 0;
  const pending = new Map();
  const consoleMsgs = new Set();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) pending.get(d.id)?.(d.result);
    else if (d.method === 'Log.entryAdded') consoleMsgs.add(d.params.entry.text.slice(0, 160));
  };
  const send = (method, params = {}) => new Promise((r) => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval');
    return r.result?.value;
  };
  await send('Log.enable');
  await wait(1500);
  await ev("document.querySelector('#login-user').value='test';document.querySelector('#login-pass').value='test';document.querySelector('#login-btn').click();1");
  await wait(1500);
  const vod = FORMAT === 'mp4' || FORMAT === 'mkv';
  await ev(`document.querySelector('.tab[data-view=${vod ? 'movies' : 'live'}]').click();1`);
  await wait(2000);
  console.log('elemente in pagina:', await ev("document.querySelectorAll('*').length"));
  // CPU=6 incetineste interfata de 6 ori, ca pe un laptop slab
  if (process.env.CPU) await send('Emulation.setCPUThrottlingRate', { rate: +process.env.CPU });
  await ev(`document.querySelector('${vod ? '.grid .card' : '.chcard'}').click();1`);
  if (vod) {
    await wait(1500);
    await ev("[...document.querySelectorAll('#modal-body button')].find((b) => /Vizion|Red/i.test(b.textContent)).click();1");
  }

  let last = -1, frozen = 0, longest = 0, total = 0;
  for (let s = 1; s <= +SECS; s++) {
    await wait(1000);
    const x = await ev(`(() => { const v = document.querySelector('#video'), q = v.getVideoPlaybackQuality(), b = v.buffered, e = document.querySelector('#pl-error');
      return { t: v.currentTime, b0: b.length ? b.start(0) : 0, b1: b.length ? b.end(b.length - 1) : 0, f: q.totalVideoFrames, d: q.droppedVideoFrames, e: e.classList.contains('hidden') ? '' : e.textContent }; })()`);
    if (Math.abs(x.t - last) < 0.05) { frozen++; total++; longest = Math.max(longest, frozen); } else frozen = 0;
    last = x.t;
    if (s % 20 === 0) console.log(`${s}s t=${x.t.toFixed(0)} buffer=${x.b0.toFixed(0)}..${x.b1.toFixed(0)} pierdute=${x.d}/${x.f} inghetat_total=${total}s ${x.e}`);
  }
  console.log(`REZULTAT inghetat total ${total}s, cel mai lung ${longest}s, la final ${frozen}s`);
  console.log('jurnal:\n' + await ev('(window.__rohdLog || []).slice(-14).join("\\n")'));
  console.log('consola:', [...consoleMsgs].slice(0, 6));
  console.log('server:', await (await fetch(`http://127.0.0.1:${PORT}/stat`)).text());
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
