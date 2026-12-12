// utils/cloud-roster.js —— 云端数据层·班级身份/名单/团员/职务/名单快捷预设
// 2026-11-30 第三轮 mp-18：自 utils/cloud.js 原样迁出；对外统一由 utils/cloud.js 兼容外壳导出。

const core = require('./cloud-core.js');
const store = require('./store.js');
const identity = require('./identity.js');
const CONFIG = core.CONFIG;
const TTL = core.TTL;
const syncFresh = core.syncFresh;
const touchSync = core.touchSync;
const dropSync = core.dropSync;
const isEnabled = core.isEnabled;
const isAdmin = core.isAdmin;
const headers = core.headers;
const request = core.request;
const udOff = core.udOff;

function classVerify(sidIn, nameIn) {
  const sid = String(sidIn == null ? '' : sidIn).trim();
  const nm = String(nameIn == null ? '' : nameIn).trim();
  if (!nm) return Promise.resolve({ ok: false, reason: '请填写真实姓名' });
  if (!/^\d{10}$/.test(sid)) return Promise.resolve({ ok: false, reason: '学号应为 10 位数字' });
  if (!isEnabled()) return Promise.resolve({ ok: false, reason: '暂时无法连接云端，请稍后重试' });
  return request('POST', CONFIG.restBase + CONFIG.rpc.verify,
    { p_sid: sid, p_name: nm }, headers(false, { noIdentity: true }), false,
    // 2026-11-18：登录超时分级（弱网冷启动更宽）+ 幂等只读 RPC 重试（网络抖动少一次「网络不可用」）
    { public: true, timeoutKey: 'login', retry: true, coalesce: false })
    .then(function (raw) {
      const body = Array.isArray(raw) ? raw[0] : raw;
      if (!body || body.ok !== true) {
        return { ok: false, reason: (body && body.reason) || '姓名或学号与班级名单不匹配' };
      }
      if (body.sid && String(body.sid) !== sid) return { ok: false, reason: '验证返回的身份不匹配' };
      if (!body.token) return { ok: false, reason: '云端未返回身份凭证，请稍后重试' };
      return {
        ok: true,
        identity: {
          token: String(body.token),
          sid: String(body.sid || sid),
          name: String(body.name || nm),
          role: body.role == null ? '' : String(body.role),
          badge: body.badge == null ? '' : String(body.badge),
          is_admin: !!body.is_admin,
          ts: Date.now()
        }
      };
    })
    .catch(function (e) {
      const msg = String((e && e.message) || '');
      if (msg === 'cloud-disabled') return { ok: false, reason: '暂时无法连接云端，请稍后重试' };
      if (msg.indexOf('http4') === 0) return { ok: false, reason: '姓名或学号与班级名单不匹配' };
      return { ok: false, reason: '网络不可用，请检查网络后重试' };
    });
}

// ---------------------------------------------------------------- 班级名单（class_members）
// 只有完成 class_verify（本机有 token）才会请求；结果同时写入本机缓存：
//   store.classMembers   = [{seat,sid,name,role,badge,is_admin}]
//   store.classRoster    = "1 张三\n2 李四…"（供抽签/分组/点名复用旧名单逻辑）
function normalizeMember(m) {
  if (!m || typeof m !== 'object') return null;
  const name = String(m.name == null ? '' : m.name).trim();
  if (!name) return null;
  return {
    seat: +m.seat || 0,
    sid: String(m.sid == null ? '' : m.sid).trim(),
    name: name,
    role: String(m.role == null ? '' : m.role).trim(),
    badge: String(m.badge == null ? '' : m.badge).trim(),
    is_admin: !!m.is_admin
  };
}
function rosterTextOf(list) {
  return (list || []).map(function (m) { return (m.seat ? m.seat + ' ' : '') + m.name; }).join('\n');
}
function saveMembers(list) {
  const d = store.get();
  d.classMembers = (list || []).slice();
  d.classRoster = rosterTextOf(d.classMembers);
  d.classMembersAt = Date.now();
  store.save();
  // 1.3.4：名单到位后补做「旧自定义名单文本 → 座号」迁移（幂等；名单为空时迁移内部会跳过）
  try { require('./roster.js').migrate(); } catch (e) { /* 迁移失败不阻塞名单缓存 */ }
}
var _membersPulling = null;
function classMembersPull(force) {
  const revision = identity.revision();
  if (!identity.has() || !isEnabled()) return Promise.resolve([]);
  // 6h TTL：名单极少变化；本机 store 已有名单时直接返回，0 请求
  const local = members();
  if (!force && local.length && syncFresh('members', TTL.members)) return Promise.resolve(local);
  // 2026-11-17 单飞：冷启动 app.warmSync 与 cloudPull 会同时 ensureMembers，
  // 旧实现并发出 2 个 class_members（首屏请求数 +1）；force 也复用进行中的请求。
  if (_membersPulling) return _membersPulling;
  const p = request('POST', CONFIG.restBase + CONFIG.rpc.members, {}, headers(false))
    .then(function (raw) {
      if (revision !== identity.revision()) return [];
      const list = Array.isArray(raw) ? raw : raw && raw.data;
      if (!Array.isArray(list)) return [];
      const arr = list.map(normalizeMember).filter(Boolean);
      if (!list.length || arr.length) saveMembers(arr);
      touchSync('members');
      return arr;
    })
    .catch(function () { return []; })
    .then(function (arr) {
      if (_membersPulling === p) _membersPulling = null;
      return arr;
    }, function () {
      if (_membersPulling === p) _membersPulling = null;
      return [];
    });
  _membersPulling = p;
  return p;
}
// 本机缓存读取（不发请求）
function members() { return (store.get().classMembers || []).slice(); }
function memberCount() { return members().length; }
// 班委：role 非空的成员（按 管理员 > 座号 排序）；普通成员也可查看
function committee() {
  return members().filter(function (m) { return !!m.role; }).sort(function (a, b) {
    if (a.is_admin !== b.is_admin) return a.is_admin ? -1 : 1;
    return (a.seat || 0) - (b.seat || 0);
  });
}
function memberName(sidIn) {
  const s = String(sidIn == null ? '' : sidIn).trim();
  if (!s) return '';
  const list = members();
  for (let i = 0; i < list.length; i++) if (list[i].sid === s) return list[i].name;
  return '';
}
function clearClassData() {
  const d = store.get();
  d.classMembers = [];
  d.classRoster = '';
  d.classMembersAt = 0;
  d.classLeague = [];
  d.classLeagueAt = 0;
  store.save();
  dropSync('members');
}
// 名单缓存缺失或超过 6 小时时静默刷新一次（失败保留旧缓存）；云同步关闭时不打网络
function ensureMembers(force) {
  if (!identity.has() || !isEnabled() || udOff()) return Promise.resolve(false);
  const d = store.get();
  const fresh = (d.classMembersAt || 0) > 0 && (Date.now() - (d.classMembersAt || 0) < 6 * 3600 * 1000);
  if (!force && d.classMembers && d.classMembers.length && fresh) return Promise.resolve(true);
  return classMembersPull().then(function (list) { return list.length > 0; });
}

// ---------------------------------------------------------------- 团员名单（class_league，需求 8）
// 名单快捷预设「团员」的数据源（与网页 / 大屏抽签名单同一口径）；返回 [{seat,name}]（无学号）。
// 失败时只回退到可用的同身份缓存。旧版会给失败的空数组写时间戳，不能据此认定为 0 人。
function normalizeLeague(list) {
  const out = [];
  const seen = new Set();
  (Array.isArray(list) ? list : []).forEach(function (x) {
    if (!x || typeof x !== 'object') return;
    const seat = Number(x.seat), name = String(x.name == null ? '' : x.name).trim();
    if (!isFinite(seat) || !Number.isInteger(seat) || seat < 1 || !name || seen.has(seat)) return;
    seen.add(seat);
    out.push({ seat: seat, name: name });
  });
  out.sort(function (a, b) { return a.seat - b.seat; });
  return out;
}
function league() { return (store.get().classLeague || []).slice(); }
function leaguePull(force) {
  const revision = identity.revision();
  function fallback() {
    if (revision !== identity.revision() || !identity.has()) return null;
    const cached = league();
    return cached.length ? cached : null;
  }
  if (!identity.has() || !isEnabled() || udOff()) return Promise.resolve(fallback());
  const d = store.get();
  const at = Number(d.classLeagueAt) || 0;
  if (!force && d.classLeague && d.classLeague.length && at && (Date.now() - at) < TTL.league) return Promise.resolve(league());
  return request('POST', CONFIG.restBase + CONFIG.rpc.league, {}, headers(false))
    .then(function (raw) {
      if (revision !== identity.revision()) return null;
      const body = Array.isArray(raw) ? raw[0] : raw;
      if (!body || body.ok !== true || !Array.isArray(body.seats)) return fallback();
      const arr = normalizeLeague(body.seats);
      if (!arr.length && (body.seats.length || (body.count != null && body.count !== 0))) return fallback();
      const dd = store.get();
      dd.classLeague = arr;
      dd.classLeagueAt = Date.now();
      store.save();
      return arr;
    })
    .catch(fallback);
}

// 主动搜索时仅取完全匹配的座号，页面与本地姓名、职务匹配合并。
function searchRosterSeats(value) {
  const query = String(value || '').trim(), sid = identity.sid();
  if (!query || !sid || !identity.has() || !isEnabled() || udOff()) return Promise.resolve([]);
  return request('POST', CONFIG.restBase + CONFIG.rpc.rosterSearch, { p_query: query }, headers(false))
    .then(function (raw) {
      return sid === identity.sid() && Array.isArray(raw) ? store.normSeats(raw.filter(Number.isInteger)) : [];
    }).catch(function () { return []; });
}

// 设置或清除班委职务。成功后由调用方强制刷新名单。
function classSetRole(sidIn, role) {
  const sid = String(sidIn == null ? '' : sidIn).trim();
  const r = String(role == null ? '' : role).trim();
  if (!sid) return Promise.reject(new Error('missing-sid'));
  if (!isAdmin()) return Promise.reject(new Error('admin-only'));
  return request('POST', CONFIG.restBase + CONFIG.rpc.setRole,
    { p_sid: sid, p_role: r, p_badge: r ? '班委' : '' }, headers(false))
    .then(function (raw) {
      const body = Array.isArray(raw) ? raw[0] : raw;
      if (!body || body.ok !== true) throw new Error((body && body.reason) || 'failed');
      return true;
    });
}

// ---------------------------------------------------------------- 勾选状态（marks）
// kind = 'hw'（作业已完成）| 'nt'（通知置顶）| 'ntdone'（通知已处理，v19 新增；ref = 通知组 id）
// seat 使用学号（云端 RLS 按身份 token 校验）；取消 = 写 val:false（不 DELETE）。
// 读取时只认 val===true；marks 是跨端唯一真源（网页与小程序的勾选状态都落在这里）。
core.onSessionReset(function () { _membersPulling = null; });
module.exports = {
  classVerify: classVerify,
  classMembersPull: classMembersPull,
  members: members,
  memberCount: memberCount,
  committee: committee,
  memberName: memberName,
  league: league,
  leaguePull: leaguePull,
  classSetRole: classSetRole,
  searchRosterSeats: searchRosterSeats,
  clearClassData: clearClassData,
  ensureMembers: ensureMembers
};
