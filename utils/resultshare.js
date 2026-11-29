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
      const entries = block.chips ? block.chips.map(m => [m.n, m.nm].filter(v => v !== '' && v != null).join(' ')) : block.lines || [];
      const lines = entries.map(line => Array.isArray(line) ? line.map(run => run.t || '').join('') : String(line));
      blocks.push({ label: block.label || '', lines });
    }
  });
  const result = { title: poster.title, sub: poster.sub || '', config: poster.config || [], blocks,
    foot: poster.foot || '', rec: poster.rec || '', proof: String(opts.proofId || '') };
  if (Array.isArray(opts.taskSteps)) result.taskSteps = opts.taskSteps.map(String);
  return result;
}

function prepare(page, entry) {
  const route = entry.route || (entry.route = {});
  if (route.id && route.expires > Date.now()) return Promise.resolve(route.id);
  if (route.job) return route.job;
  route.id = '';
  page.setData({ shareRouteState: 'pending' });
  route.job = cloud.resultShareCreate(entry.snapshot).then(result => {
    const r = result.data || {};
    route.job = null;
    if (r.ok && ID.test(r.id)) {
      route.id = r.id;
      route.expires = Date.parse(r.expiresAt);
    }
    if (!page._dead && page._shareEntry === entry) page.setData({ shareRouteState: route.id ? 'ready' : 'error' });
    return route.id;
  });
  return route.job;
}

function path(entry) {
  return entry && entry.route && entry.route.id && entry.route.expires > Date.now()
    ? PAGE + '?rs=' + entry.route.id : '';
}

function message(entry) {
  const target = path(entry);
  return target ? share.message({ title: entry.opts.title, path: target, imageUrl: entry.data.shareImg }) : share.message();
}

module.exports = { ID, PAGE, from, prepare, path, message };

