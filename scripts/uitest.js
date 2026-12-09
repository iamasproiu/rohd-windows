// Test UI prin CDP: porneste aplicatia, se logheaza si face capturi.
const { spawn } = require('child_process');
const fs = require('fs');
const electron = require('electron');

const PORT = 9333;
const OUT = '/tmp/rohd-ui';
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function targets() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  return res.json();
}

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const c = new CDP(ws);
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      const p = c.pending.get(msg.id);
      if (p) { c.pending.delete(msg.id); msg.error ? p.rej(new Error(JSON.stringify(msg.error))) : p.res(msg.result); }
    };
    return c;
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej }));
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval error');
    return r.result.value;
  }
  async shot(name) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(`${OUT}/${name}.png`, Buffer.from(r.data, 'base64'));
    console.log('shot ->', name);
  }
}

(async () => {
  const child = spawn(electron, ['.', `--remote-debugging-port=${PORT}`], {
    cwd: __dirname + '/..',
    env: { ...process.env, ROHD_TEST: '1' },
    stdio: 'inherit'
  });

  let page = null;
  for (let i = 0; i < 40 && !page; i++) {
    await sleep(500);
    try { page = (await targets()).find((t) => t.type === 'page'); } catch { /* asteapta */ }
  }
  if (!page) { child.kill(); throw new Error('nu am gasit pagina'); }

  const cdp = await CDP.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');

  // Contul de test vine din variabile de mediu, nu din fisier (repository-ul e public).
  if (!process.env.ROHD_TEST_USER || !process.env.ROHD_TEST_PASS) {
    child.kill();
    throw new Error('Seteaza ROHD_TEST_USER si ROHD_TEST_PASS inainte de test.');
  }
  const raw = fs.readFileSync(__dirname + '/steps.json', 'utf8')
    .replace(/\$\{(ROHD_TEST_USER|ROHD_TEST_PASS)\}/g, (_, k) => process.env[k].replace(/['\\]/g, '\\$&'));
  const steps = JSON.parse(raw);
  for (const step of steps) {
    if (step.wait) await sleep(step.wait);
    if (step.eval) {
      try { console.log(step.name || step.eval.slice(0, 60), '=>', JSON.stringify(await cdp.eval(step.eval))); }
      catch (e) { console.log('EVAL ERROR:', e.message); }
    }
    if (step.shot) await cdp.shot(step.shot);
  }

  const logs = await cdp.eval('JSON.stringify(window.__errors || [])');
  console.log('errors:', logs);
  child.kill();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
