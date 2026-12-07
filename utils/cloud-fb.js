// utils/cloud-fb.js —— 云端数据层·反馈建议（feedback 表）
// 2026-11-30 第三轮 mp-18：自 utils/cloud.js 原样迁出；对外统一由 utils/cloud.js 兼容外壳导出。

const core = require('./cloud-core.js');
const identity = require('./identity.js');
const CONFIG = core.CONFIG;
const isEnabled = core.isEnabled;
const currentSid = core.currentSid;
const headers = core.headers;
const request = core.request;
const cbPatch = core.cbPatch;
const cbUpsert = core.cbUpsert;
const cbId = core.cbId;

function fbSend(content) {
  const text = String(content == null ? '' : content).trim();
  if (!identity.has()) return Promise.resolve({ ok: false, reason: '请先完成身份验证' });
  if (!text) return Promise.resolve({ ok: false, reason: '写点反馈内容' });
  if (!isEnabled()) return Promise.resolve({ ok: false, reason: '暂时无法连接云端，请稍后重试' });
  const row = {
    id: cbId(),
    content: text,
    contact: '',
    acc: currentSid(),
    done: false,
    ts: Date.now()
  };
  return request('POST', CONFIG.restBase + CONFIG.tables.feedback, [row], headers(false))
    .then(function () { return { ok: true, row: row }; })
    .catch(function (e) { return { ok: false, reason: '网络不可用，请稍后重试', error: e }; });
}
function fbPull() {
  if (!identity.has() || !isEnabled()) return Promise.resolve([]);
  return request('GET', CONFIG.restBase + CONFIG.tables.feedback + '?select=*&order=ts.desc', undefined, headers(false))
    .then(function (list) { return Array.isArray(list) ? list : []; })
    .catch(function () { return []; });
}
function fbDone(id, row) {
  if (!isEnabled()) return Promise.resolve(false);
  return cbPatch(CONFIG.tables.feedback, id, { done: true })
    .then(function () { return true; })
    .catch(function () {
      if (!row) return false;
      const merged = {
        id: row.id, content: row.content || '', contact: row.contact || '',
        acc: row.acc || '', done: true, ts: row.ts || Date.now()
      };
      return cbUpsert(CONFIG.tables.feedback, merged).then(function () { return true; }).catch(function () { return false; });
    });
}
module.exports = {
  fbSend: fbSend,
  fbPull: fbPull,
  fbDone: fbDone
};
