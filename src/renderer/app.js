'use strict';
import { Xtream, proxyImg, setImageBase } from './xtream.js';
import * as Player from './player.js';

const CLIENT_AREA = 'https://clienti.rohdweb.live/clientarea.php';

const $ = (s) => document.querySelector(s);
const el = (tag, cls, txt) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (txt !== undefined) n.textContent = txt;
  return n;
};

const state = {
  info: null,
  portal: null,      // datele din /ns-admin
  account: null,     // { base, username, password, title }
  api: null,         // instanta Xtream
  userInfo: null,
  view: 'home',
  cache: {},         // categorii + liste, incarcate lazy
  favorites: { live: [], movie: [], series: [] },
  recent: [],
  playlist: [],      // pentru zapping in player
  playIndex: -1,
  liveFormat: 'auto' // alegerea utilizatorului: 'auto' (decide panoul), 'hls' sau 'ts'
};

/* ============================================================ pornire */

/* Bara ferestrei: pe Windows/Linux desenam noi butoanele, pe macOS raman cele native. */
function setupWindowChrome(platform) {
  document.body.classList.add(platform === 'darwin' ? 'mac' : 'win');
  const ctl = $('#winctl');
  ctl.querySelector('[data-act=min]').onclick = () => window.rohd.win.minimize();
  ctl.querySelector('[data-act=max]').onclick = () => window.rohd.win.toggleMaximize();
  ctl.querySelector('[data-act=close]').onclick = () => window.rohd.win.close();
  window.rohd.win.onState(({ maximized, fullscreen }) => {
    document.body.classList.toggle('maximized', maximized);
    document.body.classList.toggle('fullscreen', fullscreen);
  });
  // Bara de sus devine opaca doar dupa ce derulezi (ca la Netflix).
  $('#view').addEventListener('scroll', (e) => {
    $('#app').classList.toggle('scrolled', e.target.scrollTop > 24);
  }, { passive: true });
}

async function boot() {
  state.info = await window.rohd.info();
  if (state.info.imgPort) setImageBase('http://127.0.0.1:' + state.info.imgPort);
  setupWindowChrome(state.info.platform);
  document.title = state.info.name + ' ' + state.info.version;

  state.favorites = await window.rohd.store.get('favorites', { live: [], movie: [], series: [] });
  state.recent = await window.rohd.store.get('recent', []);
  state.liveFormat = await window.rohd.store.get('live_format', 'auto');
  state.progress = await window.rohd.store.get('progress', {});

  await loadPortal();
}

async function loadPortal() {
  splashMsg('Se conectează la portal...');
  $('#splash-retry').classList.add('hidden');
  $('#splash-settings').classList.add('hidden');
  try {
    state.portal = await window.rohd.portalDetails();
  } catch (e) {
    splashMsg('Nu pot contacta portalul: ' + e.message);
    $('#splash-retry').classList.remove('hidden');
    $('#splash-settings').classList.remove('hidden');
    return;
  }

  const d = state.portal.details || {};
  if (String(d.is_maintenance) === 'true') {
    splashMsg('Aplicația este în mentenanță. Reveniți mai târziu.');
    $('#splash-retry').classList.remove('hidden');
    return;
  }
  if (String(d.app_update_status) === 'true' && cmpVersion(d.app_new_version, state.info.version) > 0) {
    setTimeout(() => showUpdate(d), 1200);
  }

  fillDnsList();
  $('#login-client').onclick = (ev) => {
    ev.preventDefault();
    window.rohd.openExternal(CLIENT_AREA);
  };

  const saved = await window.rohd.store.get('account', null);
  if (saved && saved.username && saved.password) {
    splashMsg('Se conectează la contul tău...');
    try {
      await signIn(saved, true);
      return;
    } catch (e) {
      showLoginError(e.message);
    }
  }
  show('login');
}

// Serverul nu mai apare in interfata: se ia automat primul server activ
// din portal. Selectul ramane in pagina, ascuns, ca sursa a adresei.
function fillDnsList() {
  const sel = $('#login-dns');
  sel.innerHTML = '';
  const list = state.portal.xuiDns || [];
  if (!list.length) {
    sel.appendChild(new Option('', ''));
    return;
  }
  for (const dns of list) sel.appendChild(new Option(dns.dns_title, dns.dns_base));
}

function cmpVersion(a, b) {
  const pa = String(a || '0').split('.').map(Number);
  const pb = String(b || '0').split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

const splashMsg = (m) => { $('#splash-msg').textContent = m; };

function show(screen) {
  for (const id of ['splash', 'login', 'app']) {
    $('#' + id).classList.toggle('hidden', id !== screen);
  }
}

function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}

/* ============================================================ autentificare */

function showLoginError(msg) {
  const box = $('#login-error');
  box.textContent = msg;
  box.classList.remove('hidden');
}

async function signIn(acct, silent = false) {
  const api = new Xtream(acct);
  const res = await api.login();
  const ui = res && res.user_info;
  if (!ui || String(ui.auth) !== '1') {
    throw new Error((ui && ui.message) || 'Utilizator sau parolă greșită');
  }
  if (ui.status && ui.status.toLowerCase() !== 'active') {
    throw new Error('Cont ' + ui.status + '. Contactează suportul RO HD.');
  }
  api.useServerInfo(res.server_info);
  diag('login ok, xui=' + api.xui, 'redare=' + api.streamBase, 'formate=' + JSON.stringify(ui.allowed_output_formats || []));
  console.info('[login] server redare', api.xui ? '(xui)' : '', api.streamBase.replace(/\/\/[^/]*@/, '//'));
  state.account = acct;
  state.api = api;
  state.userInfo = ui;
  state.cache = {};
  show('app');
  switchView('home');
  if (!silent) toast('Bine ai venit, ' + ui.username + '!');
}

$('#login-btn').onclick = async () => {
  const btn = $('#login-btn');
  const acct = {
    base: $('#login-dns').value,
    username: $('#login-user').value.trim(),
    password: $('#login-pass').value,
    title: $('#login-dns').selectedOptions[0] ? $('#login-dns').selectedOptions[0].textContent : ''
  };
  $('#login-error').classList.add('hidden');
  if (!acct.base) return showLoginError('Serverul nu este disponibil momentan. Încearcă din nou mai târziu.');
  if (!acct.username || !acct.password) return showLoginError('Completează utilizatorul și parola.');

  btn.disabled = true;
  btn.textContent = 'Se verifică...';
  try {
    await signIn(acct);
    if ($('#login-remember').checked) await window.rohd.store.set('account', acct);
    else await window.rohd.store.delete('account');
  } catch (e) {
    showLoginError(e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Intră în cont';
  }
};

$('#login-pass').onkeydown = (e) => { if (e.key === 'Enter') $('#login-btn').click(); };
$('#login-user').onkeydown = (e) => { if (e.key === 'Enter') $('#login-pass').focus(); };
$('#splash-retry').onclick = loadPortal;
$('#splash-settings').onclick = () => { show('login'); openPortalSettings(); };


/* ============================================================ navigare */

document.querySelectorAll('.tab').forEach((tab) => {
  tab.onclick = () => switchView(tab.dataset.view);
});
$('#btn-settings').onclick = () => renderSettings();
$('#btn-notif').onclick = () => showNotifications();

function switchView(view) {
  state.view = view;
  $('#view').classList.toggle('home', view === 'home');
  $('#view').scrollTop = 0;
  $('#app').classList.remove('scrolled');
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === view));
  $('#search').value = '';
  if (view === 'home') renderHome();
  else if (view === 'live') renderCatalog('live');
  else if (view === 'movies') renderCatalog('movies');
  else if (view === 'series') renderCatalog('series');
  else if (view === 'favorites') renderFavorites();
}

/* ============================================================ acasa */

async function renderHome() {
  const v = $('#view');
  v.innerHTML = '';
  const ui = state.userInfo || {};

  // banda cu starea contului
  const strip = el('div', 'acct-strip');
  const box = (label, value, cls) => {
    const w = el('div', null, label);
    const b = el('b', cls || null, value);
    w.appendChild(b);
    return w;
  };
  strip.appendChild(box('Cont', ui.username || '-'));
  strip.appendChild(box('Stare', ui.status || '-', ui.status === 'Active' ? 'ok' : null));
  strip.appendChild(box('Expiră la', ui.exp_date
    ? new Date(ui.exp_date * 1000).toLocaleDateString('ro-RO', { day: '2-digit', month: 'long', year: 'numeric' })
    : 'nelimitat'));
  strip.appendChild(box('Conexiuni', (ui.active_cons || '0') + ' din ' + (ui.max_connections || '-')));

  const hero = el('div', 'hero-big');
  hero.appendChild(el('div', 'hero-skeleton'));

  v.appendChild(hero);
  v.appendChild(strip);

  const rails = el('div');
  v.appendChild(rails);

  const cont = el('div');
  cont.id = 'continue-rows';
  rails.appendChild(cont);
  renderContinue();

  // Randurile se incarca in paralel, dar cererile sunt oricum serializate
  // de coada din procesul principal (max 4 simultan).
  loadRail(rails, 'Filme adăugate recent', 'movies', () => switchView('movies'));
  loadRail(rails, 'Seriale', 'series', () => switchView('series'));
  loadRail(rails, 'Canale TV', 'live', () => switchView('live'));
  loadHero(hero);
}

// „Continuă vizionarea", separat: canalele TV (logo patrat) si filmele (postere).
function renderContinue() {
  const cont = $('#continue-rows');
  if (!cont) return;
  cont.innerHTML = '';
  const recentLive = state.recent.filter((x) => x.type === 'live');
  const recentVod = state.recent.filter((x) => x.type !== 'live');
  if (recentLive.length) cont.appendChild(buildRail('Continuă la TV', recentLive.slice(0, 20)));
  if (recentVod.length) cont.appendChild(buildRail('Continuă filmele', recentVod.slice(0, 20)));
}

async function loadHero(hero) {
  try {
    const cats = await cached('movies:cats', () => state.api.vodCategories());
    const first = cats && cats[0];
    if (!first) throw new Error('fara categorii');
    const list = await cached('movies:items:' + first.category_id, () => state.api.vodStreams(first.category_id));
    const pool = (list || []).filter((m) => m.stream_icon).slice(0, 12);
    if (!pool.length) throw new Error('fara filme');
    const pick = normalize('movies', pool[Math.floor(Math.random() * pool.length)]);

    let info = null;
    try { info = await state.api.vodInfo(pick.id); } catch { /* mergem cu posterul */ }
    const mi = (info && info.info) || {};
    const md = (info && info.movie_data) || {};
    const backdrop = (Array.isArray(mi.backdrop_path) && mi.backdrop_path[0]) || mi.cover_big || pick.logo;

    hero.innerHTML = '';
    const bg = el('img', 'hero-bg');
    bg.src = proxyImg(backdrop, 'w1280');
    bg.onerror = () => { bg.style.display = 'none'; };
    hero.appendChild(bg);
    hero.appendChild(el('div', 'hero-shade'));

    const content = el('div', 'hero-content');
    content.appendChild(el('div', 'hero-kicker', 'Recomandat pentru tine'));
    content.appendChild(el('h1', null, cleanTitle(pick.name)));

    const meta = el('div', 'hero-meta');
    const bits = [
      mi.rating ? '★ ' + mi.rating : null,
      (mi.releasedate || mi.release_date || '').slice(0, 4) || null,
      mi.duration || null,
      mi.genre || null
    ].filter(Boolean);
    bits.forEach((t, i) => {
      if (i) meta.appendChild(el('span', 'dot'));
      meta.appendChild(el('span', null, String(t)));
    });
    content.appendChild(meta);
    if (mi.plot) content.appendChild(el('div', 'hero-plot', mi.plot));

    const actions = el('div', 'hero-actions');
    const play = el('button', 'btn primary', '▶  Vizionează');
    play.onclick = () => playMovie({ ...pick, ext: md.container_extension || pick.ext });
    const details = el('button', 'btn', 'Detalii');
    details.onclick = () => openMovie(pick);
    actions.appendChild(play);
    actions.appendChild(details);
    content.appendChild(actions);
    hero.appendChild(content);
  } catch {
    hero.innerHTML = '';
    const content = el('div', 'hero-content');
    content.appendChild(el('div', 'hero-kicker', 'RO HD'));
    content.appendChild(el('h1', null, 'Bine ai venit'));
    content.appendChild(el('div', 'hero-plot', 'Alege TV Live, Filme sau Seriale din meniul de sus.'));
    hero.appendChild(content);
  }
}

// Titluri de tipul "Off Rip (2025)" -> "Off Rip" pentru hero.
const cleanTitle = (n) => String(n || '').replace(/\s*\(\d{4}\)\s*$/, '');

async function loadRail(parent, title, kind, onMore) {
  const row = el('div', 'row');
  parent.appendChild(row);
  try {
    const cats = await cached(kind + ':cats', () => state.api[KIND[kind].cats]());
    const first = cats && cats[0];
    if (!first) { row.remove(); return; }
    const items = await cached(kind + ':items:' + first.category_id,
      () => state.api[KIND[kind].items](first.category_id));
    const mapped = (items || []).slice(0, 24).map((it) => normalize(kind, it));
    if (!mapped.length) { row.remove(); return; }
    row.replaceWith(buildRail(title, mapped, onMore));
  } catch {
    row.remove();
  }
}

function buildRail(title, items, onMore) {
  const row = el('div', 'row');
  const head = el('div', 'row-head');
  head.appendChild(el('h2', null, title));
  if (onMore) {
    const more = el('span', 'more', 'Vezi toate ›');
    more.onclick = onMore;
    head.appendChild(more);
  }
  row.appendChild(head);

  const rail = el('div', 'rail');
  const live = items.filter((x) => x.type === 'live');
  for (const it of items) {
    rail.appendChild(it.type === 'live' ? liveCard(it, live) : posterCard(it));
  }
  row.appendChild(rail);

  const scroll = (dir) => rail.scrollBy({ left: dir * Math.round(rail.clientWidth * 0.85), behavior: 'smooth' });
  const prev = el('button', 'rail-btn prev', '‹');
  const next = el('button', 'rail-btn next', '›');
  prev.onclick = () => scroll(-1);
  next.onclick = () => scroll(1);
  const sync = () => {
    prev.disabled = rail.scrollLeft < 8;
    next.disabled = rail.scrollLeft + rail.clientWidth >= rail.scrollWidth - 8;
  };
  rail.addEventListener('scroll', sync);
  setTimeout(sync, 60);
  row.appendChild(prev);
  row.appendChild(next);
  return row;
}

function rowHead(title) {
  const h = el('div', 'rowhead');
  h.appendChild(el('h2', 'section', title));
  return h;
}

/* ============================================================ cataloage */

const KIND = {
  live: { cats: 'liveCategories', items: 'liveStreams', label: 'Canale' },
  movies: { cats: 'vodCategories', items: 'vodStreams', label: 'Filme' },
  series: { cats: 'seriesCategories', items: 'series', label: 'Seriale' }
};

async function renderCatalog(kind, categoryId = null) {
  const v = $('#view');
  v.innerHTML = '';
  const layout = el('div', 'layout');
  const side = el('div', 'sidebar');
  const main = el('div');
  layout.appendChild(side);
  layout.appendChild(main);
  v.appendChild(layout);

  main.appendChild(el('div', 'empty', 'Se încarcă...'));

  let cats;
  try {
    cats = await cached(kind + ':cats', () => state.api[KIND[kind].cats]());
  } catch (e) {
    main.innerHTML = '';
    main.appendChild(el('div', 'empty', 'Eroare: ' + e.message));
    return;
  }
  if (!Array.isArray(cats)) cats = [];

  const pick = categoryId || (cats[0] && cats[0].category_id);
  const allRow = el('div', 'cat' + (categoryId === 'fav' ? ' active' : ''));
  allRow.appendChild(el('span', null, '★ Favorite'));
  allRow.onclick = () => renderCatalog(kind, 'fav');
  side.appendChild(allRow);

  for (const c of cats) {
    const row = el('div', 'cat' + (String(c.category_id) === String(pick) ? ' active' : ''));
    row.appendChild(el('span', null, c.category_name));
    row.onclick = () => renderCatalog(kind, c.category_id);
    side.appendChild(row);
  }

  main.innerHTML = '';
  if (pick === 'fav' || categoryId === 'fav') {
    const favKind = kind === 'live' ? 'live' : (kind === 'movies' ? 'movie' : 'series');
    const items = state.favorites[favKind] || [];
    main.appendChild(rowHead('Favorite - ' + KIND[kind].label));
    main.appendChild(items.length ? gridFor(items) : el('div', 'empty', 'Nu ai adaugat nimic la favorite.'));
    return;
  }

  main.appendChild(rowHead(catName(cats, pick)));
  const holder = el('div');
  holder.appendChild(el('div', 'empty', 'Se încarcă...'));
  main.appendChild(holder);

  let items;
  try {
    items = await cached(kind + ':items:' + pick, () => state.api[KIND[kind].items](pick));
  } catch (e) {
    holder.innerHTML = '';
    holder.appendChild(el('div', 'empty', 'Eroare: ' + e.message));
    return;
  }
  const mapped = (items || []).map((it) => normalize(kind, it));
  state.currentList = mapped;
  holder.innerHTML = '';
  holder.appendChild(mapped.length ? gridFor(mapped) : el('div', 'empty', 'Categoria este goală.'));
}

const catName = (cats, id) => {
  const c = cats.find((x) => String(x.category_id) === String(id));
  return c ? c.category_name : 'Toate';
};

function normalize(kind, it) {
  if (kind === 'live') {
    return { type: 'live', id: it.stream_id, name: it.name, logo: it.stream_icon, epgId: it.epg_channel_id, num: it.num };
  }
  if (kind === 'movies') {
    return { type: 'movie', id: it.stream_id, name: it.name, logo: it.stream_icon || it.cover,
             ext: it.container_extension, rating: it.rating, added: it.added };
  }
  return { type: 'series', id: it.series_id, name: it.name, logo: it.cover, rating: it.rating, plot: it.plot };
}

// Categoriile mari au mii de titluri: le desenam cate 60, pe masura ce derulezi.
function fillInChunks(grid, items, make) {
  let i = 0;
  const more = () => {
    const part = document.createDocumentFragment();
    for (const end = Math.min(i + 60, items.length); i < end; i++) part.appendChild(make(items[i]));
    grid.appendChild(part);
    if (i >= items.length) return;
    const io = new IntersectionObserver((es) => {
      if (!es.some((e) => e.isIntersecting)) return;
      io.disconnect();
      more();
    }, { root: $('#view'), rootMargin: '900px' });
    io.observe(grid.lastElementChild);
  };
  more();
}

function gridFor(items) {
  const live = items.filter((x) => x.type === 'live');
  const rest = items.filter((x) => x.type !== 'live');
  const wrap = document.createDocumentFragment();
  if (live.length) {
    const g = el('div', 'grid channels');
    fillInChunks(g, live, (it) => liveCard(it, live));
    wrap.appendChild(g);
  }
  if (rest.length) {
    const g = el('div', 'grid posters');
    g.style.marginTop = live.length ? '16px' : '0';
    fillInChunks(g, rest, posterCard);
    wrap.appendChild(g);
  }
  const holder = el('div');
  holder.appendChild(wrap);
  return holder;
}

// Canal TV: placa patrata (logo-urile din panou sunt 512x512), numele si emisiunea dedesubt.
function liveCard(item, list) {
  const c = el('div', 'chcard');
  const art = el('div', 'ch-art');
  const img = el('img');
  img.loading = 'lazy';
  img.src = item.logo ? proxyImg(item.logo) : 'logo.png';
  img.onerror = () => { img.src = 'logo.png'; img.classList.add('fallback'); };
  art.appendChild(img);
  art.appendChild(el('span', 'live-dot', 'LIVE'));
  c.appendChild(art);
  const meta = el('div', 'meta');
  meta.appendChild(el('div', 'n', item.name));
  const epg = el('div', 'e', item.num ? 'Canal ' + item.num : '');
  meta.appendChild(epg);
  c.appendChild(meta);

  const star = el('button', 'fav-star' + (isFav('live', item.id) ? ' on' : ''), '★');
  star.title = 'Favorite';
  star.onclick = (e) => { e.stopPropagation(); toggleFav('live', item); star.classList.toggle('on'); };
  art.appendChild(star);

  c.onclick = () => playLive(item, list);
  if (item.epgId) epgObserver.observe(c, item, epg);
  return c;
}

// Base64 din panou vine in UTF-8; atob singur strica diacriticele.
function b64utf8(s) {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0)));
  } catch {
    return '';
  }
}

// Cerem EPG doar pentru cardurile ajunse pe ecran, cate 2 odata -
// altfel panoul e inundat si raspunde 503.
const epgObserver = (() => {
  const pending = [];
  let active = 0;
  const seen = new WeakSet();

  const pump = () => {
    // Fara cereri de program TV in timpul redarii: conexiunea e a canalului.
    while (active < 2 && pending.length && !document.body.classList.contains('playing')) {
      const task = pending.shift();
      active++;
      task().finally(() => { active--; pump(); });
    }
  };

  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      io.unobserve(e.target);
      const { item, node } = e.target._epg || {};
      if (!item || seen.has(e.target)) continue;
      seen.add(e.target);
      pending.push(async () => {
        try {
          const res = await state.api.shortEpg(item.id, 1);
          const now = res && res.epg_listings && res.epg_listings[0];
          const title = now ? b64utf8(now.title || '') : '';
          if (title) node.textContent = title;
        } catch { /* EPG este optional */ }
      });
      pump();
    }
  }, { rootMargin: '120px' });

  return {
    observe(card, item, node) {
      card._epg = { item, node };
      io.observe(card);
    },
    resume: () => pump()
  };
})();

function posterCard(item) {
  const c = el('div', 'card');
  const img = el('img', 'poster');
  img.loading = 'lazy';
  img.src = item.logo ? proxyImg(item.logo) : 'logo.png';
  img.onerror = () => { img.src = 'logo.png'; };
  c.appendChild(img);
  const pr = item.type === 'movie' && state.progress && state.progress['movie:' + item.id];
  if (pr && pr.d > 0) {
    const bar = el('div', 'progress');
    const fill = el('i');
    fill.style.width = Math.min(100, Math.round((pr.t / pr.d) * 100)) + '%';
    bar.appendChild(fill);
    c.appendChild(bar);
  }
  c.appendChild(el('div', 'title', item.name));
  c.appendChild(el('div', 'sub', item.rating ? '★ ' + item.rating : (item.type === 'series' ? 'Serial' : 'Film')));
  c.onclick = () => (item.type === 'movie' ? openMovie(item) : openSeries(item));
  return c;
}

async function cached(key, loader) {
  if (state.cache[key]) return state.cache[key];
  const val = await loader();
  state.cache[key] = val;
  return val;
}

/* ============================================================ favorite */

const isFav = (kind, id) => (state.favorites[kind] || []).some((x) => String(x.id) === String(id));

async function toggleFav(kind, item) {
  const list = state.favorites[kind] || (state.favorites[kind] = []);
  const i = list.findIndex((x) => String(x.id) === String(item.id));
  if (i >= 0) list.splice(i, 1); else list.unshift(item);
  await window.rohd.store.set('favorites', state.favorites);
  toast(i >= 0 ? 'Șters din favorite' : 'Adăugat la favorite');
}

function renderFavorites() {
  const v = $('#view');
  v.innerHTML = '';
  const groups = [['live', 'Canale'], ['movie', 'Filme'], ['series', 'Seriale']];
  let any = false;
  for (const [kind, label] of groups) {
    const items = state.favorites[kind] || [];
    if (!items.length) continue;
    any = true;
    v.appendChild(rowHead(label));
    v.appendChild(gridFor(items));
  }
  if (!any) v.appendChild(el('div', 'empty', 'Nu ai nimic la favorite. Apasă steluța pe un canal sau deschide un film.'));
}

async function pushRecent(item) {
  // Pastram cate 20 din fiecare: canalele nu imping filmele afara din istoric si invers.
  const rest = state.recent.filter((x) => !(x.type === item.type && String(x.id) === String(item.id)));
  const all = [item, ...rest];
  const lives = all.filter((x) => x.type === 'live').slice(0, 20);
  const vods = all.filter((x) => x.type !== 'live').slice(0, 20);
  state.recent = all.filter((x) => lives.includes(x) || vods.includes(x));
  await window.rohd.store.set('recent', state.recent);
}

/* ============================================================ cautare */

let searchTimer = null;
$('#search').oninput = (e) => {
  clearTimeout(searchTimer);
  const q = e.target.value.trim().toLowerCase();
  searchTimer = setTimeout(() => runSearch(q), 350);
};

async function runSearch(q) {
  if (!q) { switchView(state.view); return; }
  const v = $('#view');
  v.innerHTML = '';
  v.appendChild(rowHead('Rezultate pentru "' + q + '"'));
  const status = el('div', 'muted', 'Se caută în canale, filme și seriale...');
  const holder = el('div');
  v.appendChild(status);
  v.appendChild(holder);

  const token = ++runSearch._token;
  const found = [];
  const label = { live: 'canale', movies: 'filme', series: 'seriale' };

  // Cautam pe rand si afisam pe masura ce vin rezultatele - lista de filme
  // are zeci de mii de intrari si nu vrem sa asteptam tot.
  for (const kind of ['live', 'movies', 'series']) {
    if (token !== runSearch._token) return;
    status.textContent = 'Se caută în ' + label[kind] + '...';
    try {
      const all = await cached(kind + ':all', () => state.api[KIND[kind].items](null));
      if (token !== runSearch._token) return;
      for (const it of all || []) {
        const n = normalize(kind, it);
        if ((n.name || '').toLowerCase().includes(q)) found.push(n);
      }
    } catch (e) {
      status.textContent = 'Eroare la căutare: ' + e.message;
      continue;
    }
    holder.innerHTML = '';
    if (found.length) holder.appendChild(gridFor(found.slice(0, 400)));
  }

  if (token !== runSearch._token) return;
  status.textContent = found.length
    ? found.length + ' rezultate' + (found.length > 400 ? ' (afișate primele 400)' : '')
    : 'Niciun rezultat.';
}
runSearch._token = 0;

/* ============================================================ detalii */

const modal = $('#modal');
$('#modal-close').onclick = () => modal.classList.add('hidden');
modal.onclick = (e) => { if (e.target === modal) modal.classList.add('hidden'); };

function openModal(node) {
  const body = $('#modal-body');
  body.innerHTML = '';
  body.appendChild(node);
  modal.classList.remove('hidden');
}

async function openMovie(item) {
  const wrap = el('div', 'detail');
  const img = el('img');
  img.src = item.logo ? proxyImg(item.logo) : 'logo.png';
  const right = el('div');
  right.appendChild(el('h2', null, item.name));
  right.appendChild(el('div', 'muted', 'Se încarcă detaliile...'));
  wrap.appendChild(img);
  wrap.appendChild(right);
  openModal(wrap);

  let info = null;
  try { info = await state.api.vodInfo(item.id); } catch { /* fara detalii */ }
  const mi = (info && info.info) || {};
  const md = (info && info.movie_data) || {};
  right.innerHTML = '';
  right.appendChild(el('h2', null, item.name));

  const chips = el('div', 'chips');
  [mi.releasedate || mi.release_date, mi.genre, mi.duration, mi.rating ? '★ ' + mi.rating : null]
    .filter(Boolean).forEach((t) => chips.appendChild(el('span', 'chip', String(t))));
  right.appendChild(chips);
  if (mi.plot) right.appendChild(el('div', 'plot', mi.plot));
  if (mi.cast) right.appendChild(el('div', 'muted', 'Distribuție: ' + mi.cast));

  const row = el('div', 'chips');
  const playBtn = el('button', 'btn primary', '▶ Vizionează');
  playBtn.onclick = () => playMovie({ ...item, ext: md.container_extension || item.ext });
  const favBtn = el('button', 'btn', isFav('movie', item.id) ? '★ În favorite' : '☆ Adaugă la favorite');
  favBtn.onclick = async () => {
    await toggleFav('movie', item);
    favBtn.textContent = isFav('movie', item.id) ? '★ În favorite' : '☆ Adaugă la favorite';
  };
  row.appendChild(playBtn);
  row.appendChild(favBtn);
  right.appendChild(row);
  if (mi.cover_big || mi.movie_image) img.src = proxyImg(mi.cover_big || mi.movie_image);
}

async function openSeries(item) {
  const wrap = el('div', 'detail');
  const img = el('img');
  img.src = item.logo ? proxyImg(item.logo) : 'logo.png';
  const right = el('div');
  right.appendChild(el('h2', null, item.name));
  right.appendChild(el('div', 'muted', 'Se încarcă episoadele...'));
  wrap.appendChild(img);
  wrap.appendChild(right);
  openModal(wrap);

  let info;
  try {
    info = await state.api.seriesInfo(item.id);
  } catch (e) {
    right.innerHTML = '';
    right.appendChild(el('h2', null, item.name));
    right.appendChild(el('div', 'empty', 'Nu pot încărca serialul: ' + e.message));
    return;
  }

  const si = info.info || {};
  const episodes = info.episodes || {};
  right.innerHTML = '';
  right.appendChild(el('h2', null, si.name || item.name));
  const chips = el('div', 'chips');
  [si.releaseDate, si.genre, si.rating ? '★ ' + si.rating : null]
    .filter(Boolean).forEach((t) => chips.appendChild(el('span', 'chip', String(t))));
  right.appendChild(chips);
  if (si.plot) right.appendChild(el('div', 'plot', si.plot));

  const favBtn = el('button', 'btn', isFav('series', item.id) ? '★ În favorite' : '☆ Adaugă la favorite');
  favBtn.onclick = async () => {
    await toggleFav('series', item);
    favBtn.textContent = isFav('series', item.id) ? '★ În favorite' : '☆ Adaugă la favorite';
  };
  right.appendChild(favBtn);

  const seasons = Object.keys(episodes).sort((a, b) => Number(a) - Number(b));
  const tabs = el('div', 'seasons');
  const list = el('div', 'eplist');
  const renderSeason = (s) => {
    tabs.querySelectorAll('.season').forEach((n) => n.classList.toggle('active', n.dataset.s === s));
    list.innerHTML = '';
    for (const ep of episodes[s] || []) {
      const row = el('div', 'ep');
      row.appendChild(el('span', 'num', 'E' + (ep.episode_num || '?')));
      row.appendChild(el('span', null, ep.title || ('Episodul ' + ep.episode_num)));
      row.onclick = () => playEpisode(ep, si.name || item.name, s);
      list.appendChild(row);
    }
  };
  for (const s of seasons) {
    const t = el('div', 'season', 'Sezon ' + s);
    t.dataset.s = s;
    t.onclick = () => renderSeason(s);
    tabs.appendChild(t);
  }
  right.appendChild(tabs);
  right.appendChild(list);
  if (seasons.length) renderSeason(seasons[0]);
  if (si.cover) img.src = proxyImg(si.cover);
}

/* ============================================================ redare */

const player = $('#player');
const video = $('#video');
let uiTimer = null;
let isLiveNow = false;

function openPlayer(title) {
  modal.classList.add('hidden');
  $('#pl-title').textContent = title;
  $('#pl-error').classList.add('hidden');
  $('#pl-spinner').classList.remove('hidden');
  player.classList.remove('hidden');
  // Interfata din spate nu se mai deseneaza cat timp ruleaza video.
  document.body.classList.add('playing');
  window.rohd.keepAwake(true);
  resetUiTimer();
}

function closePlayer() {
  saveProgress(true);
  if (state.view === 'home') setTimeout(renderContinue, 0);
  playToken++;
  clearTimeout(startTimer);
  Player.destroy();
  video.pause();
  video.removeAttribute('src');
  video.load();
  player.classList.add('hidden');
  document.body.classList.remove('playing');
  epgObserver.resume();
  window.rohd.keepAwake(false);
  window.rohd.fullscreen(false);
}

/* ---------- formatul live, controlat din panou (ca in Android: ExoPlayerLiveActivity.wantsTs)
 * Ordinea:
 *  1. un canal care a picat deja intr-un format in aceasta sesiune ramane pe celalalt;
 *  2. alegerea utilizatorului din Setari (daca nu e "Automat");
 *  3. campul "stream_format" din /ns-admin -> Settings ("auto" | "hls" | "ts");
 *  4. implicit HLS (.m3u8), cu trecere automata pe MPEG-TS daca nu porneste.
 */
const formatOverride = new Map(); // streamId -> 'hls' | 'ts'

// Jurnal de diagnostic (ultimele 100 de evenimente), fara utilizator/parola in adrese.
window.__rohdLog = [];
const hideCreds = (u) => {
  if (!state.account) return u;
  let out = String(u);
  const vals = [state.account.password, encodeURIComponent(state.account.password), state.account.username];
  for (const v of vals.filter(Boolean).sort((a, b) => b.length - a.length)) {
    if (v) out = out.split(v).join('***');
  }
  return out;
};
function diag(...a) {
  const line = new Date().toISOString().slice(11, 19) + ' ' + a.map((x) => hideCreds(typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
  window.__rohdLog.push(line);
  if (window.__rohdLog.length > 100) window.__rohdLog.shift();
  console.info('[rohd]', line);
}
// O data pe minut notam cate cadre s-au pierdut: arata daca laptopul nu face fata decodarii.
setInterval(() => {
  if (player.classList.contains('hidden') || video.paused) return;
  const q = video.getVideoPlaybackQuality();
  diag('cadre pierdute ' + q.droppedVideoFrames + '/' + q.totalVideoFrames, video.videoWidth + 'x' + video.videoHeight);
}, 60000);
const START_TIMEOUT_MS = 15000;

function panelFormat() {
  const v = String(((state.portal && state.portal.details) || {}).stream_format || 'auto').trim().toLowerCase();
  return v === 'ts' || v === 'hls' ? v : 'auto';
}

function liveFormatFor(streamId) {
  const forced = formatOverride.get(String(streamId));
  if (forced) return { fmt: forced, why: 'automat' };
  if (state.liveFormat === 'hls' || state.liveFormat === 'ts') return { fmt: state.liveFormat, why: 'setare' };
  const p = panelFormat();
  if (p !== 'auto') return { fmt: p, why: 'panou' };
  // Ca in Android (LoadLogin): formatele permise contului. "m3u8" in lista -> HLS, altfel TS.
  const allowed = ((state.userInfo && state.userInfo.allowed_output_formats) || []).map(String);
  if (allowed.length) return { fmt: allowed.includes('m3u8') ? 'hls' : 'ts', why: 'cont' };
  return { fmt: 'hls', why: 'automat' };
}

const ENGINE_LABEL = { hls: 'HLS', mpegts: 'MPEG-TS', native: 'Direct' };
let playToken = 0;
let resumeDone = false;   // saltul "continua de unde ai ramas" se face o data, nu la fiecare reconectare
let startTimer = null;

async function startStream(url, title, live, retry) {
  diag('play', live ? 'live' : 'vod', retry ? retry.fmt + '/' + retry.why : '-', url);
  isLiveNow = live;
  resumeDone = false;
  const token = ++playToken;
  let started = false;
  let switched = false;
  clearTimeout(startTimer);
  openPlayer(title);
  $('#pl-seek').disabled = live;

  // Un canal live care nu porneste in formatul cerut se reincearca o data in celalalt.
  const fallback = (reason) => {
    if (switched || started || token !== playToken || !retry) return false;
    switched = true;
    clearTimeout(startTimer);
    const other = retry.fmt === 'ts' ? 'hls' : 'ts';
    formatOverride.set(String(retry.streamId), other);
    console.info('[player] canal', retry.streamId, retry.fmt, '->', other, '(' + reason + ')');
    const nextUrl = state.api.liveUrl(retry.streamId, other === 'ts' ? 'ts' : 'm3u8');
    startStream(nextUrl, title, live, null);
    return true;
  };

  const onPlaying = () => { diag('playing', video.videoWidth + 'x' + video.videoHeight); started = true; clearTimeout(startTimer); video.removeEventListener('playing', onPlaying); };
  video.addEventListener('playing', onPlaying);
  if (retry) startTimer = setTimeout(() => fallback('nu a pornit in ' + START_TIMEOUT_MS / 1000 + 's'), START_TIMEOUT_MS);

  try {
    await Player.play(video, url, {
      live,
      onStatus: (msg) => {
        if (token !== playToken) return;
        diag(msg);
        $('#pl-spinner').classList.remove('hidden');
        resetUiTimer();
      },
      onEngine: (engine, ct) => {
        if (token !== playToken) return;
        diag('engine', engine, 'content-type=' + ct);
        const src = retry ? retry.why : (live ? 'automat' : '');
        $('#pl-engine').textContent = (ENGINE_LABEL[engine] || engine) + (src ? ' · ' + src : '');
      },
      onError: (msg, info) => {
        if (token !== playToken) return;
        diag('error', msg);
        if (info && info.format && fallback(msg)) return;
        showPlayerError(msg);
      }
    });
  } catch (e) {
    if (token === playToken && !fallback(e.message)) showPlayerError(e.message);
  }
}

function showPlayerError(msg) {
  const box = $('#pl-error');
  box.textContent = msg;
  box.classList.remove('hidden');
  $('#pl-spinner').classList.add('hidden');
}

async function playLive(item, list) {
  state.nowMovie = null;
  state.playlist = (list || []).filter((x) => x.type === 'live');
  state.playIndex = state.playlist.findIndex((x) => String(x.id) === String(item.id));
  await pushRecent(item);
  const { fmt, why } = liveFormatFor(item.id);
  await startStream(state.api.liveUrl(item.id, fmt === 'ts' ? 'ts' : 'm3u8'), item.name, true,
    { streamId: item.id, fmt, why });
}

async function playMovie(item) {
  state.playlist = [];
  state.nowMovie = item;
  await pushRecent(item);
  await startStream(state.api.movieUrl(item.id, item.ext), item.name, false);
}

async function playEpisode(ep, seriesName, season) {
  state.playlist = [];
  state.nowMovie = null;
  const title = seriesName + ' - S' + season + 'E' + (ep.episode_num || '');
  await startStream(state.api.episodeUrl(ep.id, ep.container_extension), title, false);
}

function zap(delta) {
  if (!state.playlist.length || state.playIndex < 0) return;
  const i = (state.playIndex + delta + state.playlist.length) % state.playlist.length;
  playLive(state.playlist[i], state.playlist);
}

$('#pl-back').onclick = closePlayer;
$('#pl-play').onclick = () => (video.paused ? video.play() : video.pause());
$('#pl-prev').onclick = () => zap(-1);
$('#pl-next').onclick = () => zap(1);
$('#pl-fs').onclick = () => window.rohd.fullscreen();
$('#pl-mute').onclick = () => { video.muted = !video.muted; $('#pl-mute').innerHTML = video.muted ? '&#128263;' : '&#128266;'; };
$('#pl-vol').oninput = (e) => { video.volume = e.target.value / 100; video.muted = false; };
$('#pl-seek').oninput = (e) => {
  if (isLiveNow || !isFinite(video.duration)) return;
  video.currentTime = (e.target.value / 1000) * video.duration;
};

video.addEventListener('playing', () => { $('#pl-error').classList.add('hidden'); $('#pl-spinner').classList.add('hidden'); $('#pl-play').innerHTML = '&#10074;&#10074;'; });
video.addEventListener('pause', () => { $('#pl-play').innerHTML = '&#9658;'; });
video.addEventListener('waiting', () => {
  if (player.classList.contains('hidden')) return;
  $('#pl-spinner').classList.remove('hidden');
  resetUiTimer();
});
const playerUi = document.querySelector('.player-ui');
video.addEventListener('timeupdate', () => {
  if (playerUi.classList.contains('idle')) return;   // nimic de redesenat cat e ascuns
  $('#pl-time').textContent = fmtTime(video.currentTime);
  if (!isLiveNow && isFinite(video.duration)) {
    $('#pl-dur').textContent = fmtTime(video.duration);
    $('#pl-seek').value = String((video.currentTime / video.duration) * 1000);
  } else {
    $('#pl-dur').textContent = 'LIVE';
  }
});

// Pozitia in film se salveaza la 10 secunde si la iesire; la redeschidere continua de acolo.
let lastSave = 0;
async function saveProgress(force) {
  const m = state.nowMovie;
  if (!m || isLiveNow || !isFinite(video.duration) || video.duration < 60) return;
  const now = Date.now();
  if (!force && now - lastSave < 10000) return;
  lastSave = now;
  const key = 'movie:' + m.id;
  const t = video.currentTime;
  if (t > video.duration - 90) delete state.progress[key];        // vazut pana la final
  else if (t > 30) state.progress[key] = { t: Math.round(t), d: Math.round(video.duration) };
  await window.rohd.store.set('progress', state.progress);
}
video.addEventListener('timeupdate', () => { saveProgress(false); });
video.addEventListener('loadedmetadata', () => {
  const m = state.nowMovie;
  const pr = m && state.progress['movie:' + m.id];
  if (resumeDone) return;
  resumeDone = true;
  if (pr && !isLiveNow && isFinite(video.duration) && pr.t < video.duration - 90) {
    video.currentTime = pr.t;
    toast('Continui de la ' + fmtTime(pr.t));
  }
});

function fmtTime(s) {
  if (!isFinite(s)) return '--:--';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  const p = (n) => String(n).padStart(2, '0');
  return (h ? h + ':' : '') + p(m) + ':' + p(sec);
}

function resetUiTimer() {
  document.querySelector('.player-ui').classList.remove('idle');
  clearTimeout(uiTimer);
  uiTimer = setTimeout(() => {
    // Cat se incarca sau e o eroare, comenzile raman pe ecran.
    const busy = !$('#pl-spinner').classList.contains('hidden') || !$('#pl-error').classList.contains('hidden');
    if (busy) resetUiTimer(); else document.querySelector('.player-ui').classList.add('idle');
  }, 3200);
}
player.addEventListener('mousemove', resetUiTimer);
player.addEventListener('dblclick', () => window.rohd.fullscreen());

document.addEventListener('keydown', (e) => {
  if (player.classList.contains('hidden')) return;
  const k = e.key.toLowerCase();
  if (k === 'escape') closePlayer();
  else if (k === ' ') { e.preventDefault(); video.paused ? video.play() : video.pause(); }
  else if (k === 'f') window.rohd.fullscreen();
  else if (k === 'm') $('#pl-mute').click();
  else if (k === 'arrowup') { video.volume = Math.min(1, video.volume + 0.05); $('#pl-vol').value = String(video.volume * 100); }
  else if (k === 'arrowdown') { video.volume = Math.max(0, video.volume - 0.05); $('#pl-vol').value = String(video.volume * 100); }
  else if (k === 'arrowright') { if (isLiveNow) zap(1); else video.currentTime += 10; }
  else if (k === 'arrowleft') { if (isLiveNow) zap(-1); else video.currentTime -= 10; }
  resetUiTimer();
});

/* ============================================================ setari */

function renderSettings() {
  document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
  const v = $('#view');
  v.innerHTML = '';
  const box = el('div', 'settings');
  box.appendChild(el('h2', 'section', 'Setări'));

  const info = el('div', 'chips');
  info.appendChild(el('span', 'chip', 'Versiune: ' + state.info.version));
  info.appendChild(el('span', 'chip', 'Cont: ' + (state.account ? state.account.username : '-')));
  box.appendChild(info);

  const row = el('div', 'row');
  const client = el('button', 'btn', 'Contul meu de client RO HD');
  client.onclick = () => window.rohd.openExternal(CLIENT_AREA);
  const reload = el('button', 'btn', 'Reîncarcă datele');
  reload.onclick = async () => { state.cache = {}; await loadPortal(); toast('Date reîncărcate'); };
  const logout = el('button', 'btn', 'Deconectare');
  logout.onclick = async () => {
    await window.rohd.store.delete('account');
    state.account = null;
    state.api = null;
    show('login');
  };
  row.appendChild(client);
  row.appendChild(reload);
  row.appendChild(logout);
  box.appendChild(row);

  box.appendChild(renderPlayerSettings());

  box.appendChild(el('h2', 'section', 'Raportează o problemă'));
  const mk = (label, value) => {
    const f = el('div', 'field');
    f.appendChild(el('label', null, label));
    const i = el('input');
    i.value = value;
    f.appendChild(i);
    box.appendChild(f);
    return i;
  };
  const rt = mk('Titlu', '');
  const rm = mk('Mesaj', '');
  const send = el('button', 'btn', 'Trimite la RO HD');
  send.onclick = async () => {
    if (!rt.value.trim()) return toast('Scrie un titlu');
    try {
      await window.rohd.postReport({
        username: state.account.username, password: state.account.password,
        title: rt.value, message: rm.value
      });
      toast('Raport trimis. Mulțumim!');
      rt.value = ''; rm.value = '';
    } catch (e) {
      toast('Eroare: ' + e.message, 4000);
    }
  };
  box.appendChild(send);

  v.appendChild(box);
}

// Setari player - aceleasi optiuni ca in Android (Setari -> Format stream / General -> User agent).
function renderPlayerSettings() {
  const wrap = el('div');
  wrap.appendChild(el('h2', 'section', 'Player'));

  const pf = panelFormat();
  const panelLabel = { auto: 'Automat', hls: 'HLS (.m3u8)', ts: 'MPEG-TS (.ts)' }[pf];
  const hint = el('div', 'muted', 'Panoul RO HD recomandă: ' + panelLabel +
    '. Cât timp alegi „Automat”, se folosește ce e setat în panou.');
  hint.style.marginBottom = '16px';
  wrap.appendChild(hint);

  const f = el('div', 'field');
  f.appendChild(el('label', null, 'Format canale TV live'));
  const sel = el('select');
  for (const [v, t] of [['auto', 'Automat (din panou)'], ['hls', 'HLS (.m3u8)'], ['ts', 'MPEG-TS (.ts)']]) {
    const o = el('option', null, t);
    o.value = v;
    if (state.liveFormat === v) o.selected = true;
    sel.appendChild(o);
  }
  sel.onchange = async () => {
    state.liveFormat = sel.value;
    formatOverride.clear();
    await window.rohd.store.set('live_format', sel.value);
    toast('Format salvat: ' + sel.options[sel.selectedIndex].text);
  };
  f.appendChild(sel);
  wrap.appendChild(f);

  const fu = el('div', 'field');
  fu.appendChild(el('label', null, 'User-Agent (gol = cel din panou)'));
  const ua = el('input');
  // Cerut din nou: User-Agent-ul panoului se afla abia dupa ce raspunde panoul.
  window.rohd.info().then((i) => { state.info = i; ua.placeholder = i.userAgent || ''; });
  window.rohd.store.get('user_agent', '').then((v) => { ua.value = v || ''; });
  ua.onchange = async () => {
    await window.rohd.store.set('user_agent', ua.value.trim());
    state.info = await window.rohd.info();
    ua.placeholder = state.info.userAgent || '';
    toast('User-Agent salvat');
  };
  fu.appendChild(ua);
  wrap.appendChild(fu);

  const copy = el('button', 'btn', 'Copiază jurnalul playerului');
  copy.onclick = async () => {
    await navigator.clipboard.writeText(window.__rohdLog.join('\n') || 'Jurnalul este gol.');
    toast('Jurnal copiat');
  };
  wrap.appendChild(copy);
  return wrap;
}

function openPortalSettings() {
  const box = el('div');
  box.appendChild(el('h2', 'section', 'Setări portal'));
  box.appendChild(el('div', 'muted', 'Adresa portalului din care aplicatia isi ia serverele si setarile.'));
  const f = el('div', 'settings');
  const i1 = el('input');
  i1.value = state.info.portal;
  const i2 = el('input');
  i2.value = state.info.applicationId;
  const l1 = el('div', 'field');
  l1.appendChild(el('label', null, 'Adresa portal'));
  l1.appendChild(i1);
  const l2 = el('div', 'field');
  l2.appendChild(el('label', null, 'Package name'));
  l2.appendChild(i2);
  f.appendChild(l1);
  f.appendChild(l2);
  const save = el('button', 'btn primary', 'Salveaza si reincarca');
  save.onclick = async () => {
    await window.rohd.store.set('portal_url', i1.value.trim());
    await window.rohd.store.set('application_id', i2.value.trim());
    state.info = await window.rohd.info();
    modal.classList.add('hidden');
    show('splash');
    await loadPortal();
  };
  f.appendChild(save);
  box.appendChild(f);
  openModal(box);
}

function showNotifications() {
  const box = el('div');
  box.appendChild(el('h2', 'section', 'Notificări'));
  const list = (state.portal && state.portal.notifications) || [];
  if (!list.length) box.appendChild(el('div', 'empty', 'Nicio notificare.'));
  for (const n of list) {
    const item = el('div', 'notif');
    item.appendChild(el('b', null, n.notification_title));
    item.appendChild(el('div', null, n.notification_msg || ''));
    if (n.notification_description) item.appendChild(el('div', 'muted', n.notification_description));
    item.appendChild(el('small', null, n.notification_on || ''));
    box.appendChild(item);
  }
  openModal(box);
}

function showUpdate(d) {
  const box = el('div');
  box.appendChild(el('h2', 'section', 'Actualizare disponibilă: v' + d.app_new_version));
  box.appendChild(el('div', 'plot', d.app_update_desc || ''));
  const b = el('button', 'btn primary', 'Descarcă');
  b.onclick = () => window.rohd.openExternal(d.app_redirect_url);
  box.appendChild(b);
  openModal(box);
}

boot().catch((e) => splashMsg('Eroare la pornire: ' + e.message));
