'use strict';
// Client Xtream Codes. Toate cererile JSON trec prin main process (fara CORS).

export const proxy = (url) => '/p/s?u=' + b64url(url);
export const proxyImg = (url) => (url ? '/p/i?u=' + b64url(url) : '');

export function b64url(str) {
  return btoa(unescape(encodeURIComponent(str)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export class Xtream {
  constructor({ base, username, password }) {
    this.base = base.replace(/\/*$/, '/');
    this.username = username;
    this.password = password;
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
    return `${this.base}live/${enc(this.username)}/${enc(this.password)}/${streamId}.${ext}`;
  }
  movieUrl(streamId, ext) {
    return `${this.base}movie/${enc(this.username)}/${enc(this.password)}/${streamId}.${ext || 'mp4'}`;
  }
  episodeUrl(episodeId, ext) {
    return `${this.base}series/${enc(this.username)}/${enc(this.password)}/${episodeId}.${ext || 'mp4'}`;
  }
}

const enc = (s) => encodeURIComponent(s);
