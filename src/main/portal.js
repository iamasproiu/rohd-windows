'use strict';
// Client pentru portalul Streambox (CodeIgniter) - acelasi API ca aplicatia Android.
// POST <portal>/api  cu multipart field "data" = base64(JSON)
// Raspunsul vine sub cheia "NEMOSOFTS_APP".

const API_HEADER = 'NEMOSOFTS_APP';

function buildMultipart(fields) {
  const boundary = '----ROHD' + Math.random().toString(36).slice(2);
  let body = '';
  for (const [k, v] of Object.entries(fields)) {
    body += `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`;
  }
  body += `--${boundary}--\r\n`;
  return { boundary, body: Buffer.from(body, 'utf8') };
}

function apiUrl(portal) {
  return portal.replace(/\/+$/, '') + '/api';
}

async function call(portal, applicationId, payload, timeoutMs = 20000) {
  const json = JSON.stringify({ application_id: applicationId, ...payload });
  const { boundary, body } = buildMultipart({ data: Buffer.from(json, 'utf8').toString('base64') });

  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(apiUrl(portal), {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body,
      signal: ctrl.signal
    });
    if (!res.ok) throw new Error('Portalul a raspuns cu HTTP ' + res.status);
    const data = await res.json();
    const root = data[API_HEADER];
    if (!root) throw new Error('Raspuns necunoscut de la portal');
    if (Array.isArray(root) && root[0] && root[0].success === '-1') {
      throw new Error(root[0].MSG || 'Package name invalid');
    }
    if (Array.isArray(root) && root[0] && root[0].success === '0') {
      throw new Error(root[0].MSG || 'Cerere respinsa de portal');
    }
    return root;
  } finally {
    clearTimeout(t);
  }
}

async function appDetails(portal, applicationId) {
  const root = await call(portal, applicationId, { helper_name: 'app_details' });
  const details = (root.details && root.details[0]) || {};
  return {
    details,
    ads: (root.ads_details && root.ads_details[0]) || {},
    xuiDns: root.xui_dns || [],
    streamDns: root.stream_dns || [],
    popupAds: root.popup_ads || [],
    notifications: root.notification_data || [],
    selectPages: root.select_data || []
  };
}

function postReport(portal, applicationId, { username, password, title, message }) {
  return call(portal, applicationId, {
    helper_name: 'post_report',
    user_name: username,
    user_pass: password,
    report_title: title,
    report_msg: message
  });
}

module.exports = { appDetails, postReport, call };
