'use strict';
// Client Xtream Codes. Toate cererile JSON trec prin main process (fara CORS).

export const proxy = (url) => '/p/s?u=' + b64url(url);
// Imaginile merg pe un server local separat (vezi src/main/server.js -> start), ca sa nu
// ocupe conexiunile de care au nevoie streamurile.
let imgBase = '';
export const setImageBase = (b) => { imgBase = b || ''; };
// Posterele TMDB vin des la 600-2000 px. Cerem marimea de care are nevoie ecranul:
// de cateva ori mai putina memorie si descarcare.
const tmdbSize = (url, size) => String(url).replace(/(image\.tmdb\.org\/t\/p\/)[^/]+\//i, '$1' + size + '/');
export const proxyImg = (url, size = 'w342') => (url ? imgBase + '/p/i?u=' + b64url(tmdbSize(url, size)) : '');

export function b64url(str) {
  return btoa(unescape(encodeURIComponent(str)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export class Xtream {
  constructor({ base, username, password }) {
    this.base = base.replace(/\/*$/, '/');
    this.username = username;
    this.password = password;
    // Serverul de redare pentru live, ca in Android/Tizen: din server_info, nu adresa tastata.
    this.streamBase = this.base;
    this.xui = false;
  }

  /**
   * Dupa login: adresa de redare vine din server_info (server_protocol, url, port/https_port),
   * iar pe serverele XUI adresa live nu are "live/" (asa face aplicatia Android).
   */
  useServerInfo(si) {
    if (!si) return;
    this.xui = si.xui === true || String(si.xui) === 'true';
    const protocol = si.server_protocol === 'https' ? 'https' : 'http';
    const port = protocol === 'https' ? si.https_port : si.port;
    if (si.url) this.streamBase = `${protocol}://${si.url}${port ? ':' + port : ''}/`;
  }

  call(action, params) {
    return window.rohd.xtream({
      base: this.base,
      username: this.username,
      password: this.password,
      action,
      params
    });
  }

  // --- cont ---
  login() { return this.call(null, {}); }

  // --- live ---
  liveCategories() { return this.call('get_live_categories'); }
  liveStreams(categoryId) {
    return this.call('get_live_streams', categoryId ? { category_id: categoryId } : {});
  }
  shortEpg(streamId, limit = 4) {
    return this.call('get_short_epg', { stream_id: streamId, limit });
  }

  // --- filme ---
  vodCategories() { return this.call('get_vod_categories'); }
  vodStreams(categoryId) {
    return this.call('get_vod_streams', categoryId ? { category_id: categoryId } : {});
  }
  vodInfo(vodId) { return this.call('get_vod_info', { vod_id: vodId }); }

  // --- seriale ---
  seriesCategories() { return this.call('get_series_categories'); }
  series(categoryId) {
    return this.call('get_series', categoryId ? { category_id: categoryId } : {});
  }
  seriesInfo(seriesId) { return this.call('get_series_info', { series_id: seriesId }); }

  // --- URL-uri de redare ---
  liveUrl(streamId, ext = 'm3u8') {
    const prefix = this.xui ? '' : 'live/';
    return `${this.streamBase}${prefix}${enc(this.username)}/${enc(this.password)}/${streamId}.${ext}`;
  }
  movieUrl(streamId, ext) {
    return `${this.base}movie/${enc(this.username)}/${enc(this.password)}/${streamId}.${ext || 'mp4'}`;
  }
  episodeUrl(episodeId, ext) {
    return `${this.base}series/${enc(this.username)}/${enc(this.password)}/${episodeId}.${ext || 'mp4'}`;
  }
}

const enc = (s) => encodeURIComponent(s);
