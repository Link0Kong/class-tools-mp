// utils/cloud-nt.js —— 云端数据层·通知（notices 表 / 签名校验 / 分块缓存 / 管理员编辑）
// 2026-11-30 第三轮 mp-18：自 utils/cloud.js 原样迁出；对外统一由 utils/cloud.js 兼容外壳导出。

const core = require('./cloud-core.js');
const store = require('./store.js');
const cache = require('./cache.js');
const CONFIG = core.CONFIG;
const TTL = core.TTL;
const NET = core.NET;
const syncFresh = core.syncFresh;
const touchSync = core.touchSync;
const dropSync = core.dropSync;
const notifyPagesSoon = core.notifyPagesSoon;
const isEnabled = core.isEnabled;
const currentSid = core.currentSid;
const isAdmin = core.isAdmin;
const headers = core.headers;
const rawRequest = core.rawRequest;
const request = core.request;
const cbGet = core.cbGet;
const cbPost = core.cbPost;
const cbPatch = core.cbPatch;
const cbId = core.cbId;
const udOff = core.udOff;

var AUTO_NOTICE_PREFIX = '[[CLASS_NOTICE_V1]]';
function isAutoNoticeRow(r) {
  return !!(r && String(r.body || '').indexOf(AUTO_NOTICE_PREFIX) === 0);
}

// 轻量签名：45 行 (id:ts:hidden:edited_at) 按 order 拼串（~1.6KB）。与缓存签名一致 = 通知无新增/改/删，
// 不拉 2MB 整表；不一致才整表重建缓存。
// v2.0.0（需求 12）：管理员编辑/删除只写 override_json / hidden / edited_at，**不改 ts**，
// 所以签名必须纳入 hidden / edited_at，否则永远命中旧缓存、看不到管理员改动（Lead 2026-11-05 补充）。
function ntSigOf(rows) {
  return (rows || []).map(function (r) {
    return String((r && r.id) || '') + ':' +
      String((r && r.ts) == null ? '' : r.ts) + ':' +
      ((r && r.hidden) ? '1' : '0') + ':' +
      String((r && r.edited_at) == null ? 0 : r.edited_at);
  }).join('|');
}
var NT_FULL_Q = 'select=*&order=ts.asc,id.asc&archived=eq.false';
var NT_LITE_Q = 'select=id,ts,hidden,edited_at&order=ts.asc,id.asc&archived=eq.false';

// override_json（云端 text 列，管理员编辑覆盖字段白名单）→ 对象；坏 JSON 视为无覆盖（不炸通知页）。
function ntParseOverride(s) {
  if (s == null || s === '') return null;
  if (typeof s === 'object') return s;
  try {
    const o = JSON.parse(String(s));
    return (o && typeof o === 'object' && !Array.isArray(o)) ? o : null;
  } catch (e) { return null; }
}
// 可见通知组：非管理员永远看不到 hidden=true 的行；管理员保留（供「已隐藏」筛选恢复）。
function ntVisible(list, includeHidden) {
  return (list || []).filter(function (g) { return !!includeHidden || !(g && g._hidden); });
}
// 2026-11-18：告诉页面「本次返回的是缓存/旧数据」（不阻塞渲染，页面据此显示缓存文案）。
function ntMarkStale(list) {
  try { if (list && list.length) list._stale = true; } catch (e) { /* ignore */ }
  return list;
}

// 内存热缓存：同一身份下反复进通知页不再重复读 2MB storage + JSON.parse（切身份自动失效）
var _ntMem = { sid: '', at: 0, g: null, sig: '' };
var _ntSync = null;
// 2026-11-18 弱网/无网兜底快照：分块缓存（cache.js）可能因索引损坏、配额、旧版本超限而读不到；
// 这里额外用**单 key**（≤900KB）保存最近一次成功通知列表，冷启动断网时优先用它渲染。
// 按 sid 命名，切号/退出由 cache.clearAll / clearOtherSids 清理；不进 zq_tools_v2。
var NT_SNAP_PREFIX = 'zq_nt_snap_v1_';
function ntSnapshotKey() {
  const sid = currentSid();
  return sid ? (NT_SNAP_PREFIX + sid) : '';
}
// 2026-11-18：storage 快照/分块缓存若被旧链路按非 UTF-8 写入，会解析出大量 U+FFFD（�）。
// 这种缓存必须丢弃后重新拉，否则通知标题/正文会整片乱码。
function ntTextCorrupt(groups) {
  try { return /[\uFFFD]|锟斤拷|ï¿½|Ã.|â€|ðŸ/.test(JSON.stringify(groups)); } catch (e) { return true; }
}
function ntSnapGet() {
  const key = ntSnapshotKey();
  if (!key || typeof wx === 'undefined' || !wx.getStorageSync) return null;
  try {
    const raw = wx.getStorageSync(key);
    if (!raw) return null;
    const o = (typeof raw === 'string') ? JSON.parse(raw) : raw;
    if (!o || o.sid !== currentSid() || !Array.isArray(o.g) || !o.g.length) return null;
    if (ntTextCorrupt(o.g)) { ntSnapClear(); return null; }
    return { g: o.g, sig: String(o.sig || ''), at: Number(o.at) || 0 };
  } catch (e) { return null; }
}
// 单 key 上限按 UTF-8 字节算（中文 3 字节；不能只看字符串长度）。
function ntUtf8Len(str) {
  const s = String(str == null ? '' : str);
  let bytes = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xD800 && c <= 0xDBFF) {
      const n = s.charCodeAt(i + 1);
      if (n >= 0xDC00 && n <= 0xDFFF) { bytes += 4; i++; continue; }
    }
    bytes += (c < 0x80 ? 1 : (c < 0x800 ? 2 : 3));
  }
  return bytes;
}
function ntSnapSet(groups, sig, at) {
  const key = ntSnapshotKey();
  if (!key || typeof wx === 'undefined' || !wx.setStorageSync) return false;
  if (!groups || !groups.length) { ntSnapClear(); return false; }
  try {
    const base = { v: 1, sid: currentSid(), at: Number(at) || Date.now(), sig: String(sig || ''), g: groups };
    let text = JSON.stringify(base);
    // 微信单 key 约 1MB：超限时只保留最近的通知组（宁可少几条，也保证断网有内容）。
    if (ntUtf8Len(text) > 900 * 1024) {
      let keep = groups.slice(-Math.min(groups.length, 80));
      while (keep.length > 1 && ntUtf8Len(JSON.stringify({ v: 1, sid: base.sid, at: base.at, sig: base.sig, g: keep })) > 900 * 1024) {
        keep = keep.slice(1);
      }
      base.g = keep;
      text = JSON.stringify(base);
    }
    wx.setStorageSync(key, text);
    return true;
  } catch (e) { return false; }
}
function ntSnapClear() {
  const key = ntSnapshotKey();
  if (!key || typeof wx === 'undefined' || !wx.removeStorageSync) return;
  try { wx.removeStorageSync(key); } catch (e) { /* ignore */ }
}

function ntMemValid() { return !!(_ntMem.g && _ntMem.sid && _ntMem.sid === currentSid()); }
function ntLoad() {
  if (ntMemValid()) return _ntMem;
  const c = cache.getWithMeta('ntAuto');
  const v = c && c.val;
  if (v && v.g && !ntTextCorrupt(v.g)) {
    _ntMem = { sid: currentSid(), at: Number(v.at) || c.at, g: v.g, sig: String(v.sig || '') };
  } else {
    if (v && v.g) { try { cache.del('ntAuto'); } catch (e) { /* ignore */ } }
    // 分块缓存不可用（旧版本超限 / 索引损坏 / 配额淘汰 / 乱码）时读单 key 快照；
    // 这是弱网/无网仍能看到「上次加载好的通知」的最后一道保障。
    const snap = ntSnapGet();
    _ntMem = snap
      ? { sid: currentSid(), at: snap.at, g: snap.g, sig: snap.sig }
      : { sid: '', at: 0, g: null, sig: '' };
  }
  return _ntMem;
}
// 普通通知（非 auto 行）合并进 store（原 ntPull 的语义：待补发 / 无 id 行保留）
function mergeNotices(list) {
  const dd = store.get();
  const local = dd.notices || [];
  const hidden = dd.ntHide || {};
  const byId = {};
  const merged = (list || []).filter(function (r) { return !(r && r.id && hidden[r.id]) && !isAutoNoticeRow(r); }).map(function (r) { byId[r.id] = 1; return r; });
  local.forEach(function (p) {
    if (!p.id) { p._pending = true; merged.push(p); return; }
    if (byId[p.id] || hidden[p.id]) return;
    if (p._pending || (p.ts && Date.now() - p.ts < 300000)) merged.push(p);
  });
  dd.notices = merged;
  store.save();
  NET.nt = true; NET.tested = true;
  return merged;
}

// 唯一的整表拉取：2026-11-17 起优先调用 class_notices_meta（服务端把 body 内的图片/文件
// data URI 替换为 lazy 标记，响应 ~0.3MB），失败且是「接口不存在」时才回退旧 select=*（~14MB）。
// 解析行时保留 override_json / hidden / edited_at / edited_by，供通知页套用管理员编辑、
// 过滤已隐藏、显示「已更新」标记。
function ntApplyRows(rows) {
  rows = Array.isArray(rows) ? rows : [];
  const autos = [], normal = [];
  rows.forEach(function (r) {
    if (isAutoNoticeRow(r)) {
      try {
        const g = JSON.parse(String(r.body).slice(AUTO_NOTICE_PREFIX.length));
        if (g && g.id) {
          g._hidden = !!r.hidden;
          g._override = ntParseOverride(r.override_json);
          g._editedAt = Number(r.edited_at) || 0;
          g._editedBy = String(r.edited_by || '');
          autos.push(g);
        }
      } catch (e) { /* 单行坏 JSON 跳过，不影响其它通知 */ }
    } else normal.push(r);
  });
  const sig = ntSigOf(rows);
  const at = Date.now();
  cache.set('ntAuto', { at: at, sig: sig, g: autos }, TTL.notices);
  // 单 key 快照：分块缓存失效/冷启动断网时仍能显示上次成功拉到的通知。
  ntSnapSet(autos, sig, at);
  NET.ntCached = false;
  mergeNotices(normal);
  touchSync('ntAuto', at);
  touchSync('nt', at);
  _ntMem = { sid: currentSid(), at: at, g: autos, sig: sig };
  return { autos: autos, normal: normal, sig: sig };
}
const modelV2 = require('./notice-model-v2');
function preferV2(id, legacy, signature) {
  const rpc = signature ? 'rpc/notice_v2_signature' : 'rpc/notice_v2_rows';
  return request('POST', CONFIG.restBase + rpc, signature ? {} : { p_id: id }, headers(false), false, { timeout: 20000 })
    .then(rows => {
      if (!Array.isArray(rows)) throw Error('notice-v2-response');
      return signature ? rows : rows.map(modelV2.project);
    }).catch(error => {
      if (/^http40[45]$/.test(error.message)) return legacy();
      throw error;
    });
}
function ntMetaFetch() { return preferV2(null, ntMetaLegacy); }
function ntMetaLegacy() {
  const rpc = CONFIG.rpc && CONFIG.rpc.noticesMeta;
  if (!rpc) return Promise.reject(new Error('nt-meta-disabled'));
  return request('POST', CONFIG.restBase + rpc, {}, headers(false), false, { timeout: 20000, retry: true })
    .then(function (rows) { return Array.isArray(rows) ? rows : ((rows && rows.rows) || []); });
}
function ntFullFetchLegacy() {
  return cbGet(CONFIG.tables.notices, NT_FULL_Q).then(ntApplyRows).catch(function (e) {
    NET.nt = false; NET.tested = true;
    throw e;
  });
}
function ntFullFetch() {
  return ntMetaFetch().then(ntApplyRows).catch(function (e) {
    const msg = String((e && e.message) || '');
    NET.nt = false; NET.tested = true;
    // 旧后端没有该 RPC（404/405）→ 回退旧整表，保证未迁移环境仍可用；
    // 401 已由 rawRequest 触发身份过期跳转，不回退（否则又会打 14MB 公开整表）。
    if (msg === 'http404' || msg === 'http405' || msg === 'nt-meta-disabled') return ntFullFetchLegacy();
    throw e;
  });
}
// 轻量签名查询（~2KB，同样带 X-Class-Token，复用统一 request 通道）
function ntLiteFetch() {
  return preferV2(null, () => request('GET', CONFIG.restBase + CONFIG.tables.notices + '?' + NT_LITE_Q, undefined, headers(false)), true)
    .then(function (rows) { return ntSigOf(Array.isArray(rows) ? rows : []); });
}
// 校验一次通知表（单飞去重）：无缓存 → 整表；有缓存 → 签名比对，变了才整表
function ntSync(notifyOnChange) {
  if (_ntSync) return _ntSync;
  const mem = ntLoad();
  var p;
  if (!mem.g || !mem.sig) {
    p = ntFullFetch();
  } else {
    p = ntLiteFetch().then(function (sig) {
      if (sig === mem.sig) {
        NET.ntCached = false;
        touchSync('ntAuto'); touchSync('nt');
        return { changed: false };
      }
      return ntFullFetch().then(function (r) {
        if (notifyOnChange) notifyPagesSoon();   // 真的变了才通知页面重绘；直接调用方无需
        return { changed: true, autos: r.autos };
      });
    });
  }
  _ntSync = p;
  _ntSync.catch(function () { /* 失败静默：保留旧缓存，下次再校验 */ })
    .then(function () { if (_ntSync === p) _ntSync = null; });
  return _ntSync;
}

// includeHidden=true（仅管理员通知页「已隐藏」筛选）时保留 hidden=true 的组；其余调用方（工作台等）不显示已删除通知。
function ntAutoPull(force, includeHidden) {
  if (!isEnabled()) return Promise.resolve([]);
  if (udOff()) {                                                              // 仅本机：只读本机缓存
    const m = ntLoad();
    return Promise.resolve(ntVisible((m && m.g) || [], includeHidden));
  }
  const mem = ntLoad();
  // 首次（本机无缓存）：只能整表拉一次；失败时再看一次快照（可能在拉取期间被写入/读取）
  if (!mem.g) {
    return ntSync(false).then(function () { return ntVisible(ntLoad().g || [], includeHidden); })
      .catch(function () {
        const m = ntLoad();
        NET.ntCached = !!(m && m.g && m.g.length);
        return ntMarkStale(ntVisible((m && m.g) || [], includeHidden));
      });
  }
  if (!force && syncFresh('ntAuto', TTL.notices)) {
    return Promise.resolve(ntVisible(mem.g, includeHidden));
  }
  if (force) {
    // 下拉刷新 / 手动同步：跳过 TTL 等待，但仍先做 ~2KB 签名校验（变了才拉 2MB）
    return ntSync(false).then(function () {
      NET.ntCached = false;
      return ntVisible(ntLoad().g || mem.g, includeHidden);
    }).catch(function () {
      NET.ntCached = true;
      return ntMarkStale(ntVisible(mem.g, includeHidden));
    });
  }
  // 缓存过期：先给页面旧数据（秒开），后台校验/刷新，变了由 notifyPages → onCloudSync 重绘
  NET.ntCached = true;
  ntSync(true).catch(function () { /* 静默回退到缓存 */ });
  return Promise.resolve(ntMarkStale(ntVisible(mem.g, includeHidden)));
}
function ntRow(it) {
  return {
    id: it.id || cbId(),
    title: it.title || '',
    body: it.body || '',
    imp: !!it.imp,
    pin: false,
    author: it.author || '',
    owner: it.owner || currentSid() || '',
    attachments: it.attachments || '',
    archived: false,
    ts: it.ts || Date.now()
  };
}
function ntPull(force) {
  if (!isEnabled()) return Promise.resolve(null);
  if (udOff()) return Promise.resolve(store.get().notices || []);             // 仅本机：只读本机缓存
  if (!force && syncFresh('nt', TTL.notices)) return Promise.resolve(store.get().notices || []);
  return ntSync(false).then(function () { return store.get().notices || []; })
    .catch(function () { NET.nt = false; NET.tested = true; return null; });
}
function ntPublish(it) {
  const row = ntRow(it);
  it.id = row.id; it.ts = row.ts; it.owner = row.owner; it.attachments = row.attachments; it._pending = true;
  store.save();
  if (!isEnabled()) return Promise.resolve(false);
  return cbPost(CONFIG.tables.notices, row).then(function () {
    it._pending = false; store.save(); NET.nt = true; return true;
  }).catch(function () { return false; });
}
function ntArchive(id) {
  if (!id || !isEnabled()) return Promise.resolve(false);
  return cbPatch(CONFIG.tables.notices, id, { archived: true }).then(function () { return true; }).catch(function () { return false; });
}

// ---------------------------------------------------------------- 管理员编辑 / 删除通知（需求 12）
// 云端字段（plan §3，Web 端同一契约）：
//   override_json  text  JSON 字符串，白名单 {title,cat,summary,aiSummary,deadline,eventAt,expireAt,timeLabel}
//   hidden         bool  软删除（采集重建后不复活；管理员可恢复）
//   edited_at      bigint 毫秒时间戳；edited_by = 管理员学号
// auto 行的 rowid = 'auto_' + 通知组 id。写请求不带 return=representation（只判是否成功）。
function ntAdminRowId(gid) { return 'auto_' + String(gid == null ? '' : gid); }
function ntAdminPatch(gid, patch) {
  const gidS = String(gid == null ? '' : gid);
  if (!gidS || !isAdmin() || !isEnabled()) return Promise.resolve(false);
  const body = Object.assign({}, patch || {});
  body.edited_at = Date.now();
  body.edited_by = currentSid();
  return request('POST', CONFIG.restBase + 'rpc/notice_v2_patch', {p_id:ntAdminRowId(gidS),patch:body},headers(false))
    .then(rows => {
      if (!Array.isArray(rows) || rows.length !== 1) throw Error('notice-changed');
      body.edited_at=rows[0].edited_at;
    }).catch(error => {
      if (!/^http40[45]$/.test(error.message)) throw error;
      return request('PATCH', CONFIG.restBase + CONFIG.tables.notices + '?id=eq.' + encodeURIComponent(ntAdminRowId(gidS)),
        body, headers(false));
    })
    .then(function () {
      // 本地内存热缓存同步打补丁：本次会话内其他页面立即看到效果（磁盘缓存由下一次签名校验重建）
      try {
        const mem = ntLoad();
        const arr = (mem && mem.g) || [];
        for (let i = 0; i < arr.length; i++) {
          if (!arr[i] || arr[i].id !== gidS) continue;
          if (body.hidden !== undefined) arr[i]._hidden = !!body.hidden;
          if (body.override_json !== undefined) arr[i]._override = ntParseOverride(body.override_json);
          if (body.edited_at) arr[i]._editedAt = body.edited_at;
          arr[i]._editedBy = body.edited_by || '';
          break;
        }
      } catch (e) { /* 内存补丁失败不影响后台重建 */ }
      dropSync('ntAuto'); dropSync('nt');
      return true;
    })
    .catch(function () { return false; });
}
// 编辑：fields 只传白名单字段（值为 null 表示清空该字段的覆盖）。
function ntAdminEdit(gid, fields) {
  return ntAdminPatch(gid, { override_json: JSON.stringify(fields || {}) });
}
// 删除（hidden=true）/ 恢复（hidden=false）。
function ntAdminHide(gid, hidden) { return ntAdminPatch(gid, { hidden: !!hidden }); }

// ---------------------------------------------------------------- 体测记录（public.fitrecs，按学号）
// 单条通知 body 按需刷新：auto 行的 rowid = 'auto_' + gid；select=* 拿完整 body（含图片/附件 data URI）。
// 2026-11-17：列表缓存只存 lite body（data URI 置空 + lazy），完整 body 仅放内存热缓存，
// **不回写持久缓存**，避免 14MB 重新撑爆 storage；下次冷启动需要时再按 id 拉单行。
function ntPatchCachedGroup(g) {
  try {
    const mem = ntLoad();
    if (!mem || !mem.g || !mem.sid || mem.sid !== currentSid()) return;
    for (let i = 0; i < mem.g.length; i++) {
      if (mem.g[i] && mem.g[i].id === g.id) { mem.g[i] = g; break; }
    }
  } catch (e) { /* ignore */ }
}
function ntGroupFull(gid) {
  const gidS = String(gid == null ? '' : gid);
  if (!gidS || !isEnabled()) return Promise.resolve(null);
  return preferV2(ntAdminRowId(gidS), () => request('GET',
    CONFIG.restBase + CONFIG.tables.notices + '?select=*&id=eq.' + encodeURIComponent(ntAdminRowId(gidS)),
    undefined, headers(false), false, { timeout: 20000 }))
    .then(function (list) {
      const r = Array.isArray(list) ? list[0] : null;
      if (!r || !isAutoNoticeRow(r)) return null;
      const g = JSON.parse(String(r.body).slice(AUTO_NOTICE_PREFIX.length));
      if (!g || !g.id) return null;
      g._hidden = !!r.hidden;
      g._override = ntParseOverride(r.override_json);
      g._editedAt = Number(r.edited_at) || 0;
      g._editedBy = String(r.edited_by || '');
      ntPatchCachedGroup(g);
      return g;
    }).catch(function () { return null; });
}
core.onSessionReset(function () { _ntSync = null; _ntMem = { sid: '', at: 0, g: null, sig: '' }; });
module.exports = {
  ntPull: ntPull,
  ntAutoPull: ntAutoPull,
  ntGroupFull: ntGroupFull,
  ntPublish: ntPublish,
  ntArchive: ntArchive,
  ntAdminEdit: ntAdminEdit,
  ntAdminHide: ntAdminHide,
  ntAdminRowId: ntAdminRowId,
  ntParseOverride: ntParseOverride,
  ntVisible: ntVisible,
  ntSigOf: ntSigOf,
  ntRow: ntRow
};
