'use strict';

const cloud = require('./cloud.js');
const share = require('./share.js');
const ID = /^[0-9a-f]{32}$/;
const PAGE = '/pages/shared-result/shared-result';

function from(opts) {
  const view = opts.view;
  const poster = opts.posterOpt;
  if (!poster) {
    return {
      title: opts.title, sub: view.subtitle || '', config: (view.stats || []).map(s => [s.k, s.v]),
      blocks: [{ label: '', lines: (view.lines || []).map(x => [x.label, x.text].filter(Boolean).join(' · ')) }],
      foot: view.time || ''
    };
  }
  const blocks = [];
  (poster.blocks || []).forEach(block => {
    if (block.groups) {
      block.groups.forEach((members, i) => {
        blocks.push({ label: '第 ' + (i + 1) + ' 组 · ' + members.length + ' 人',
          lines: members.map(m => [m.n, m.nm].filter(v => v !== '' && v != null).join(' ')) });
      });
    } else {
      const entries = block.chips
        ? block.chips.map(m => [m.n, m.nm].filter(v => v !== '' && v != null).join(' '))
        : block.table ? block.table.rows.map(row => row.filter(value => value !== '' && value != null).join(' · ')) : block.lines || [];
      const lines = entries.map(line => Array.isArray(line) ? line.map(run => run.t || '').join('') : String(line));
      blocks.push({ label: block.label || '', lines });
    }
  });
  const result = { title: poster.title, sub: poster.sub || '', config: poster.config || [], blocks,
    foot: poster.foot || '', rec: poster.rec || '', proof: String(opts.proofId || '') };
  if (Array.isArray(opts.taskSteps)) result.taskSteps = opts.taskSteps.map(String);
  return result;
}

function refresh(page, entry) {
  if (page._dead || (page._shareEntry || null) !== entry) return;
  const route = entry && entry.route;
  const ready = !!path(entry);
  const status = ready ? 'ready' : route && route.job ? 'pending' : route && route.attempted ? 'error' : '';
  if (page.data.shareRouteState !== status) page.setData({ shareRouteState: status });
  if (!page._managedShareMenu || page._shareHidden) return;
  share.setMenu(page, ready && (!entry.data.shareCardPending || !!entry.data.shareImg));
  share.watchExpiry(page, ready && route.expires, () => refresh(page, entry));
}

function prepare(page, entry) {
  const route = entry.route || (entry.route = {});
  if (path(entry)) { refresh(page, entry); return Promise.resolve(route.id); }
  if (route.job) return route.job;
  route.id = '';
  route.attempted = true;
  route.job = Promise.resolve().then(() => cloud.resultShareCreate(entry.snapshot)).then(result => {
    const data = result && result.data || {};
    const expires = Date.parse(data.expiresAt);
    if (data.ok && ID.test(data.id) && expires > Date.now()) {
      route.id = data.id;
      route.expires = expires;
    }
  }).catch(() => {}).then(() => {
    route.job = null;
    refresh(page, entry);
    return route.id;
  });
  refresh(page, entry);
  return route.job;
}

function path(entry) {
  const route = entry && entry.route;
  return route && ID.test(route.id || '') && route.expires > Date.now()
    ? PAGE + '?rs=' + route.id : '';
}

function message(entry) {
  const target = path(entry);
  if (target) return share.message({
    title: entry.opts.title, path: target, imageUrl: entry.data.shareImg || entry.data.shareFallback
  });
}

function timeline(entry) {
  if (path(entry)) return share.timeline({
    title: entry.opts.title, query: { rs: entry.route.id },
    imageUrl: entry.timeline || share.timelineImage(entry.data.shareFallback)
  });
}

module.exports = { ID, PAGE, from, prepare, refresh, path, message, timeline };
