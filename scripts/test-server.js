// Panou + server IPTV fals, doar pe 127.0.0.1, cu intreruperi programate.
// node scripts/test-server.js <port> <m3u8|ts> <folder cu seg000.ts, seg001.ts... de 4 secunde>
//  - m3u8: dupa 30 s, serverul cade 9 secunde din fiecare 25
//  - ts:   serverul inchide conexiunea la fiecare KILL secunde (implicit 40)
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = +process.argv[2];
const FORMAT = process.argv[3] || 'm3u8';
const MEDIA = process.argv[4];
const KILL = +(process.env.KILL || 40);
const SEG = 4;
const N = fs.readdirSync(MEDIA).filter((f) => /^seg\d+\.ts$/.test(f)).length;
const t0 = Date.now();
const elapsed = () => (Date.now() - t0) / 1000;
const down = () => !process.env.STEADY && elapsed() > 30 && (elapsed() - 30) % 25 < 9;
const segFile = (i) => path.join(MEDIA, `seg${String(i % N).padStart(3, '0')}.ts`);
const stat = { open: 0, maxOpen: 0, connections: [] };

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  const json = (o) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
  let m;

  if (p === '/api') {
    req.resume();
    return json({ NEMOSOFTS_APP: {
      details: [{ is_maintenance: 'false', app_update_status: 'false', stream_format: 'auto', user_agent: '' }],
      xui_dns: [{ dns_title: 'Test', dns_base: `http://127.0.0.1:${PORT}/` }]
    } });
  }
  if (p === '/stat') return json(stat);
  if (p === '/player_api.php') {
    const a = u.searchParams.get('action');
    if (!a) {
      return json({
        user_info: { auth: 1, status: 'Active', username: 'test', allowed_output_formats: [FORMAT] },
        server_info: { xui: true, url: '127.0.0.1', port: String(PORT), server_protocol: 'http' }
      });
    }
    if (a === 'get_live_categories') return json([{ category_id: '1', category_name: 'Test' }]);
    if (a === 'get_live_streams') return json([7, 8].map((i) => ({ stream_id: i, name: 'Canal ' + i, num: i })));
    if (a === 'get_vod_categories') return json([{ category_id: '1', category_name: 'Filme' }]);
    if (a === 'get_vod_streams') {
      return json(Array.from({ length: 3000 }, (_, i) => ({ stream_id: i + 1, name: 'Film ' + (i + 1), container_extension: FORMAT === 'mkv' ? 'mkv' : 'mp4' })));
    }
    if (a === 'get_vod_info') return json({ info: {}, movie_data: { container_extension: FORMAT === 'mkv' ? 'mkv' : 'mp4' } });
    return json([]);
  }
  if (/^\/movie\//.test(p)) {
    // Fisier cu Range; serverul inchide conexiunea dupa KILL secunde, ca un CDN.
    const file = path.join(MEDIA, 'film' + path.extname(p));
    const size = fs.statSync(file).size;
    const r = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const a = r ? +r[1] : 0;
    const b = r && r[2] ? Math.min(+r[2], size - 1) : size - 1;
    stat.connections.push(Math.round(elapsed()) + ':' + a);
    res.writeHead(r ? 206 : 200, { 'content-type': process.env.CT || (p.endsWith('mkv') ? 'video/x-matroska' : 'video/mp4'), 'accept-ranges': 'bytes', 'content-length': b - a + 1, ...(r ? { 'content-range': `bytes ${a}-${b}/${size}` } : {}) });
    const k = process.env.STEADY ? 0 : setTimeout(() => res.destroy(), KILL * 1000);
    res.on('close', () => clearTimeout(k));
    return fs.createReadStream(file, { start: a, end: b }).pipe(res);
  }
  if (/^\/test\/test\/\d+\.m3u8$/.test(p)) {
    if (down()) { res.statusCode = 503; return res.end('busy'); }
    const last = Math.floor(elapsed() / SEG) + 4;
    let out = `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:${SEG}\n#EXT-X-MEDIA-SEQUENCE:${last - 4}\n`;
    for (let i = last - 4; i <= last; i++) out += `#EXTINF:${SEG}.0,\n/s/${i}.ts\n`;
    res.setHeader('content-type', 'application/x-mpegurl');
    return res.end(out);
  }
  if ((m = p.match(/^\/s\/(\d+)\.ts$/))) {
    if (down()) return req.socket.destroy();
    res.setHeader('content-type', 'video/mp2t');
    return fs.createReadStream(segFile(+m[1])).pipe(res);
  }
  if (/^\/test\/test\/\d+\.ts$/.test(p)) {
    stat.open++;
    stat.maxOpen = Math.max(stat.maxOpen, stat.open);
    stat.connections.push(Math.round(elapsed()));
    res.setHeader('content-type', 'video/mp2t');
    const first = Math.floor(elapsed() / SEG);
    const start = Date.now();
    let sent = 0;
    let closed = false;
    const tick = () => {
      if (closed) return;
      const e = (Date.now() - start) / 1000;
      if (e > KILL) { res.end(); return; }
      while (sent * SEG < e + 8) res.write(fs.readFileSync(segFile(first + sent++)));
      setTimeout(tick, 500);
    };
    tick();
    res.on('close', () => { closed = true; stat.open--; });
    return;
  }
  res.statusCode = 404;
  res.end('[]');
}).listen(PORT, '127.0.0.1');
