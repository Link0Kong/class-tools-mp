// utils/cloud-hw.js —— 云端数据层·作业（homework 表）
// 2026-11-30 第三轮 mp-18：自 utils/cloud.js 原样迁出；对外统一由 utils/cloud.js 兼容外壳导出。

const core = require('./cloud-core.js');
const store = require('./store.js');
const util = require('./util.js');
const CONFIG = core.CONFIG;
const TTL = core.TTL;
const NET = core.NET;
const syncFresh = core.syncFresh;
const touchSync = core.touchSync;
const isEnabled = core.isEnabled;
const currentSid = core.currentSid;
const patchByUpsert = core.patchByUpsert;
const cbGet = core.cbGet;
const cbPost = core.cbPost;
const cbPatch = core.cbPatch;
const cbUpsertMany = core.cbUpsertMany;
const cbId = core.cbId;
const udOff = core.udOff;

function hwRow(it) {
  return {
    id: it.id || cbId(),
    subject: it.subject || '',
    content: it.content || '',
    due: it.due || '',
    date: it.date || '',
    time: it.time || '',
    author: it.author || '',
    owner: it.owner || currentSid() || '',
    attachments: it.attachments || '',
    done: false,
    archived: false,
    ts: it.ts || Date.now()
  };
}

function hwPull(force) {
  if (!isEnabled()) return Promise.resolve(null);
  if (udOff()) return Promise.resolve(store.get().homework || []);            // 仅本机：只读本机缓存
  // TTL 内直接用本机 store（zq_tools_v2 已持久化），不再每 30s 重复请求
  if (!force && syncFresh('hw', TTL.homework)) return Promise.resolve(store.get().homework || []);
  return cbGet(CONFIG.tables.homework).then(function (list) {
    const dd = store.get();
    const local = dd.homework || [];
    const byId = {};
    const merged = (list || []).map(function (r) { byId[r.id] = 1; return r; });
    // 保留：待补发、无 id 的老行、以及刚发布但云端列表还没返回的行
    local.forEach(function (p) {
      if (!p.id) { p._pending = true; merged.push(p); return; }
      if (byId[p.id]) return;
      if (p._pending || (p.ts && Date.now() - p.ts < 300000)) merged.push(p);
    });
    dd.homework = merged;
    pruneHomework();
    store.save();
    NET.hw = true; NET.tested = true;
    touchSync('hw');
    return dd.homework;
  }).catch(function () { NET.hw = false; NET.tested = true; return null; });
}

function hwPublish(it) {
  const row = hwRow(it);
  it.id = row.id; it.ts = row.ts; it.author = row.author; it.owner = row.owner; it.attachments = row.attachments; it.time = row.time; it._pending = true;
  store.save();
  if (!isEnabled()) return Promise.resolve(false);
  return cbPost(CONFIG.tables.homework, row).then(function () {
    it._pending = false; store.save(); NET.hw = true; return true;
  }).catch(function () { return false; });
}
function hwArchive(id) {
  if (!id || !isEnabled()) return Promise.resolve(false);
  return cbPatch(CONFIG.tables.homework, id, { archived: true }).then(function () { return true; }).catch(function () { return false; });
}
// 第二轮 mp-12（2026-11-30）：过期作业归档不再逐条 hwArchive（patchByUpsert = 每行 GET 整行 + POST，
// 10 条过期 = 20 个串行往返），改为「单次 POST 数组 + merge-duplicates」：行内容用本机 store 里的完整行
// （hwRow）补全并置 archived，无需先读云端 → N 条过期作业 1 个请求。不新增服务端契约、不改表结构。
// 失败静默（不阻塞首屏）；云端未归档的行下次 hwPull 会重新带回再归档，等同自然重试，不加持久化重试队列。
function hwArchiveBatch(rows) {
  if (!rows || !rows.length) return Promise.resolve(false);
  return cbUpsertMany(CONFIG.tables.homework, rows).then(function () { return true; }).catch(function () { return false; });
}
// 截止日期三天后的作业：从本机移除，并把云端行归档（批量）
function pruneHomework() {
  const d = store.get();
  const list = d.homework || [];
  const keep = [];
  const archRows = [];
  list.forEach(function (h) {
    if (util.hwExpired(h)) {
      // 无 id（从未上云）/ 待补发（发布请求还在路上）的行不归档，避免批量 upsert 造出重复行
      if (h.id && !h._pending) {
        const row = hwRow(h);
        row.archived = true;
        archRows.push(row);
      }
    } else keep.push(h);
  });
  const changed = list.length !== keep.length;
  if (changed) { d.homework = keep; store.save(); }
  if (archRows.length && isEnabled()) hwArchiveBatch(archRows);
  return changed;
}

// ---------------------------------------------------------------- 通知
module.exports = {
  hwPull: hwPull,
  hwPublish: hwPublish,
  hwArchive: hwArchive,
  pruneHomework: pruneHomework,
  hwRow: hwRow
};
