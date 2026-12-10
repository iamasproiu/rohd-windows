// Test pe Windows real (ruleaza in GitHub Actions, Node 22+): porneste aplicatia construita si
// apasa cu mouse-ul sistemului pe maximizare, minimizare si inchidere, cu bara de meniu vizibila.
// Clicurile din pagina (element.click()) nu ar prinde problema: zona "drag" o trateaza Windows.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 9777;
const EXE = path.join(__dirname, '..', 'dist', 'win-unpacked', 'RO HD.exe');
const UD = fs.mkdtempSync(path.join(os.tmpdir(), 'rohd-win-'));
// Portal inexistent: testul nu are nevoie de panoul real.
fs.writeFileSync(path.join(UD, 'rohd-config.json'), JSON.stringify({ portal_url: 'http://127.0.0.1:9/', window_bounds: { x: 40, y: 40, width: 1024, height: 640 } }));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (ok, msg) => { if (!ok) throw new Error('PICAT: ' + msg); console.log('OK: ' + msg); };

const ps = (body) => execFileSync('powershell', ['-NoProfile', '-Command', `
Add-Type @"
using System; using System.Runtime.InteropServices;
public class U {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
}
"@
[void][U]::SetProcessDPIAware()
$h = (Get-Process 'RO HD' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1).MainWindowHandle
${body}`], { encoding: 'utf8' }).trim();

(async () => {
  const app = spawn(EXE, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${UD}`], { stdio: 'ignore' });
  let exited = false;
  app.on('exit', () => { exited = true; });
  process.on('exit', () => { if (!exited) app.kill(); });

  let page;
  for (let i = 0; i < 60 && !page; i++) {
    await wait(500);
    try { page = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page'); } catch { /* porneste */ }
  }
  if (!page) throw new Error('aplicatia nu a pornit');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) pending.get(d.id)?.(d.result); };
  const ev = async (expression) => {
    const r = await new Promise((ok) => { pending.set(++id, ok); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } })); });
    return r.result?.value;
  };
  await wait(4000);
  // Bara de meniu (zona "drag") trebuie sa fie pe ecran, ca dupa conectare.
  await ev("document.querySelector('#splash').classList.add('hidden');document.querySelector('#app').classList.remove('hidden');1");
  await wait(1000);

  const click = async (act) => {
    const p = await ev(`(() => { const r = document.querySelector('#winctl [data-act=${act}]').getBoundingClientRect(), k = devicePixelRatio;
      return { x: Math.round((screenX + r.x + r.width / 2) * k), y: Math.round((screenY + r.y + r.height / 2) * k) }; })()`);
    console.log('clic', act, p);
    ps(`[void][U]::SetForegroundWindow($h); [void][U]::SetCursorPos(${p.x}, ${p.y}); Start-Sleep -Milliseconds 300
[U]::mouse_event(2,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 80; [U]::mouse_event(4,0,0,0,[UIntPtr]::Zero)`);
    await wait(1500);
  };
  const is = (fn) => ps(`[U]::${fn}($h)`) === 'True';

  assert(!is('IsZoomed') && !is('IsIconic'), 'fereastra porneste normal');
  await click('max');
  assert(is('IsZoomed'), 'butonul de maximizare maximizeaza');
  await click('max');
  assert(!is('IsZoomed'), 'al doilea clic restaureaza');
  await click('min');
  assert(is('IsIconic'), 'butonul de minimizare minimizeaza');
  ps('[void][U]::ShowWindow($h, 9)');
  await wait(1500);
  await click('close');
  await wait(2000);
  assert(exited, 'butonul de inchidere inchide aplicatia');
  process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
