// utils/cloud-ud.js —— 云端数据层·用户数据 v6（userdata 双向同步 / 合并 / 清除）
// 2026-11-30 第三轮 mp-18：自 utils/cloud.js 原样迁出；对外统一由 utils/cloud.js 兼容外壳导出。

const core = require('./cloud-core.js');
const store = require('./store.js');
const identity = require('./identity.js');
const privacy = require('./privacy.js');
const waterUtil = require('./water.js');
const CONFIG = core.CONFIG;
const TTL = core.TTL;
const NET = core.NET;
const syncAt = core.syncAt;
const syncFresh = core.syncFresh;
const touchSync = core.touchSync;
const notifyPagesSoon = core.notifyPagesSoon;
const isEnabled = core.isEnabled;
const currentSid = core.currentSid;
const headers = core.headers;
const request = core.request;
const cbPatch = core.cbPatch;
const cbById = core.cbById;
const cbUpsert = core.cbUpsert;
const cbUpsertMany = core.cbUpsertMany;
const udOff = core.udOff;
const getCloudPull = core.getCloudPull;

// ---------------------------------------------------------------- 用户数据 v6（userdata，双向同步）
// 契约：_sync_task/CONTRACT.md §3（跨端唯一标准）。
//   blob = JSON 字符串：{ v:6, at:{ <section>: ms }, homeTools, fit, draw, group, roster, hide, tt, prefs, nick, power, homeToolsAt }
//   行：public.userdata { id = 学号, blob, ts }（不改表结构 / 不加新表 / 不改 RLS）
//
// 本机「拥有」（可写）的 section：homeTools / fit / draw / group / roster / hide / prefs / power；
// tt 只写 termStart（ttView / ttUseMine / ttLocal 原样保留）；nick 归网页端，本机不写。
// 未拥有的内容一律从「最近一次合并结果」store.udCache 原样带上，绝不用空默认值覆盖云端。
// 2026-11-06 v2.0.0：homeTools 语义 = 用户主动勾选的首页工具（≤4，按工具顺序），不再自动补齐；
// 「全部工具自定义顺序」是**本机偏好**（store.toolOrder），不进 UD、不导出（与网页 zq_all_order_v1 一致）。
//
// mergeUd 与 fixtures/merge_ref.js 逐字节等价：section 按固定顺序输出、tie-break = 云端赢（ra >= la）、
// 缺字段当 null/undefined、v5 视为 { homeTools, fit, at:{ homeTools:homeToolsAt||0, fit:0 } }。
const UD_VER = privacy.VERSION;
const UD_KEYS = privacy.SECTION_KEYS;
const UD_DEFAULTS = privacy.DEFAULTS;
// 本机全量拥有的 section（可写）：v2.0.0 起增加 power（关注宿舍/电费，网站功能同步）；
// 2026-11-06 水量统计：water（抄表记录 {rooms:{rv:{p,recs}}}）在同套 LWW 下同步（web/mp 同格式）。
const UD_OWNED = ['homeTools', 'fit', 'draw', 'group', 'roster', 'hide', 'prefs', 'power', 'water'];
// v5：power.low 可调低电阈值（与网站档位一致 [10,20,30,40,50,60,80,100]，旧数据缺省 30）
const UD_POWER_LOWS = [10, 20, 30, 40, 50, 60, 80, 100];
function udNormLow(v) {
  const n = Number(v);
  if (!isFinite(n) || n < 10 || n > 100) return 30;
  const r = Math.round(n / 10) * 10;
  let best = UD_POWER_LOWS[0], bd = 1e9;
  UD_POWER_LOWS.forEach(function (x) { const dd = Math.abs(x - r); if (dd < bd) { bd = dd; best = x; } });
  return best;
}
const UD_DEBOUNCE = 1200;              // 本机改动 → 推送防抖（契约 §3.4）
// 「清除云端我的数据」后的抑制期（QA 2026-11-05 验收观察修复）：
//   清除动作本身会触发 store.save → 脏检测 → udPushSoon，若不加抑制，1.2s 内就把本机设置原样推回云端，
//   用户看到「已清除」但云端副本立刻恢复，语义错误。
//   语义 = 清除后**不自动回推**；直到用户下一次显式修改同步内容（udTouch 检测到本机脏 section）才解除抑制，
//   届时才把本机内容合并后重新上传（页面文案如实说明）。UD_HOLD_MS 只是安全上限（30 天），
//   避免极端情况下抑制永久残留。
const UD_HOLD_MS = 30 * 24 * 60 * 60 * 1000;

var _udPushT = null;                   // 防抖定时器
var _udPushing = null;                 // 推送单飞（避免并发写同一行）
var _udTouching = false;               // 脏检测重入保护（store.save → udTouch 内再 save）
var _udClearing = false;               // 「清除云端我的数据」进行中：暂停推送/脏检测，避免清完又被写回

function udNum(v) { const n = Number(v); return isFinite(n) && n > 0 ? n : 0; }
function udNumOr(v, dft) { const n = Number(v); return isFinite(n) ? n : dft; }
function udClone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
// blob 可能是字符串 / 已解析对象 / 空；坏 JSON → 视为「无云端数据」（不覆盖本机，只推本机合并结果）
function udParse(s) {
  if (s === null || s === undefined || s === '') return null;
  if (typeof s === 'object') return Array.isArray(s) ? null : s;
  try {
    const j = JSON.parse(String(s));
    return (j && typeof j === 'object' && !Array.isArray(j)) ? j : null;
  } catch (e) { return null; }
}
// 稳定序列化（对象键排序）：判断「值是否相同」时不受键顺序影响
function udCanon(v) {
  if (Array.isArray(v)) return '[' + v.map(udCanon).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + udCanon(v[k]); }).join(',') + '}';
  }
  return v === undefined ? 'null' : JSON.stringify(v);
}
function udSame(a, b) { return udCanon(a) === udCanon(b); }

// v5 → v6 归一（与 merge_ref.js normalizeV5 等价）
function udNormalizeV5(old) {
  if (!old || typeof old !== 'object') return null;
  return {
    v: 6,
    at: { homeTools: udNum(old.homeToolsAt), fit: 0 },
    homeTools: Array.isArray(old.homeTools) ? udClone(old.homeTools) : undefined,
    fit: (old.fit && typeof old.fit === 'object') ? udClone(old.fit) : undefined
  };
}

// 合并算法（CONTRACT §3.3；逐字节等价 fixtures/merge_ref.js 的 mergeBlob）
function mergeUd(remoteIn, localIn) {
  let remote = remoteIn;
  if (remote && Number(remote.v) === 5) remote = udNormalizeV5(remote);
  const local = localIn || {};
  const out = { v: UD_VER, at: {} };
  UD_KEYS.forEach(function (k) {
    const ra = (remote && remote.at) ? udNum(remote.at[k]) : 0;
    const la = local.at ? udNum(local.at[k]) : 0;
    const hasR = !!(remote && remote[k] !== undefined && remote[k] !== null);
    const hasL = !!(local[k] !== undefined && local[k] !== null);
    if (hasR && (!hasL || ra >= la)) { out[k] = udClone(remote[k]); out.at[k] = ra; }
    else if (hasL) { out[k] = udClone(local[k]); out.at[k] = la; }
    else { out[k] = udClone(UD_DEFAULTS[k]); out.at[k] = 0; }
  });
  out.homeToolsAt = out.at.homeTools;
  return out;
}

// ---------------------------------------------------------------- 本机 section 视图（本地 merge 输入 / 脏检测基线）
function udCache() {
  const c = store.get().udCache;
  return (c && typeof c === 'object' && !Array.isArray(c)) ? c : null;
}
function udCacheAt(k) {
  const c = udCache();
  return (c && c.at) ? udNum(c.at[k]) : 0;
}
// 本机拥有的字段取 store；未拥有的（tt 其余字段 / nick）从 udCache 原样带上（契约 §3.2「保留规则」）
function udSections() {
  const d = store.get();
  const c = udCache();
  const view = { at: {} };
  UD_KEYS.forEach(function (k) { view.at[k] = udCacheAt(k); });
  // 无基线时 homeTools 用本机 homeToolsAt 作为最后修改时间（首次同步更准；其余 section 无本机时间戳）
  if (!c) view.at.homeTools = udNum(d.homeToolsAt);
  // 契约：工具 key 数组（≤4），与网页端一致；v2.0.0 起语义 = 用户勾选的首页工具（不再自动补齐）
  // 2026-11-22：写云端时换成本机 → 跨端 canonical key（bz → committee）；安卓/鸿蒙读取时做反向映射。
  // 否则安卓端勾选的 fit/roster 会在小程序侧被丢弃后回推，把安卓的首页勾选一起改掉。
  let homeOut = (d.homeTools || []).slice(0, 4);
  try { homeOut = require('./tools.js').toSyncKeys(homeOut); } catch (e) { /* tools 未加载时保底用原数组 */ }
  view.homeTools = homeOut;
  view.fit = Object.assign({}, d.fit || {});
  const dr = d.draw || {};
  view.draw = {
    start: dr.start == null ? 1 : dr.start,
    end: dr.end == null ? 70 : dr.end,
    count: dr.count == null ? 10 : dr.count,
    dup: !!dr.dup,
    excl: dr.excl || '',
    sort: /^(num|desc|rand)$/.test(dr.sort) ? dr.sort : 'draw',
    // 2026-11-12 抽签升级 v1（契约 web/draw/CONTRACT.md §3.1/§4）：自定义序号名称映射文本，
    // 只在既有 draw section 内加字段（不新增顶层键、不新增 section）；旧数据无该字段按空串。
    names: String(dr.names == null ? '' : dr.names)
  };
  const g = d.group || {};
  view.group = {
    source: (g.source === 'pick' || g.source === 'paste') ? 'names' : 'prev',   // 网页端词汇：names / prev
    mode: g.mode === 'per' ? 'pergroup' : 'groups',                            // 网页端词汇：pergroup / groups
    n: udNumOr(g.n, 4),
    shuffle: !!g.shuffle,
    sel: store.normSeats(g.sel)
  };
  view.roster = {
    rosterSel: store.normSeats(d.rosterSel),
    rollSel: store.normSeats(d.rollSel),
    rollSt: Object.assign({}, d.rollSt || {}),
    rollNames: String(d.rollNames || '')
  };
  view.hide = { hwHide: Object.assign({}, d.hwHide || {}), ntHide: Object.assign({}, d.ntHide || {}) };
  // tt：本机只有 termStart 载体；其余字段保留最近合并结果，不落本机也没有默认值覆盖风险
  const tt = (c && c.tt && typeof c.tt === 'object')
    ? Object.assign({}, UD_DEFAULTS.tt, c.tt)
    : JSON.parse(JSON.stringify(UD_DEFAULTS.tt));
  tt.termStart = String(d.termStart || '');
  // 2026-11-08 课表登录：ttLocal = 个人教务课表 {c,t}（与网页同字段，跨端同步）。
  // 只有本机写入过（ttLocalAt>0）才算「本机拥有」并抬高 at.tt 参与 LWW；否则原样保留云端/缓存值，
  // 不用 null 覆盖网页或安卓写入的个人课表。清除个人课表 = ttLocal:null + 抬高 ttLocalAt。
  if (udNum(d.ttLocalAt) > 0) {
    tt.ttLocal = d.ttLocal ? udClone(d.ttLocal) : null;
    view.at.tt = Math.max(udNum(view.at.tt), udNum(d.ttLocalAt));
  }
  view.tt = tt;
  view.prefs = { hwRemind: Object.assign({}, d.hwRemind || {}), ntSub: !!d.ntSub, ntSubAt: udNum(d.ntSubAt) };
  // 全部工具自定义顺序（2026-11-06 起随账号同步）：放进已有 prefs section（不新增顶层键）。
  // 仅在用户拖过排序（toolOrderSetAt>0）时写入，默认自然顺序不污染 blob / 既有夹具。
  if (udNum(d.toolOrderSetAt) > 0) {
    let od = Array.isArray(d.toolOrder) ? d.toolOrder.slice() : [];
    try { od = require('./tools.js').toSyncKeys(require('./tools.js').normalizeToolOrder(od)); }
    catch (e) { /* tools 未加载时保底用原数组 */ }
    view.prefs.toolOrder = od;
    // 无基线（首次同步/清缓存）时用本机改动时间抢 prefs 时间戳，避免自定义顺序被旧云端 prefs 覆盖
    if (!c) view.at.prefs = Math.max(udNum(view.at.prefs), udNum(d.toolOrderSetAt));
  }
  // power（关注宿舍/电费）：与网页端同结构 {sel:<roomverify>, at:<ms>}；本机全量拥有，值内 at 为选择时间
  view.power = {
    sel: String((d.power && d.power.sel) || ''),
    at: udNum(d.power && d.power.at),
    low: udNormLow(d.power && d.power.low)
  };
  // 无基线（首次同步/清缓存后）：power 用本机选择的时间戳参与合并，避免云端空 power（at=0）
  // 把用户刚选的宿舍覆盖掉；空选择时 at 仍为 0，云端已有选择照常恢复。
  if (!c && view.power.at) view.at.power = udNum(view.power.at);
  // water（水量统计）：本机已有抄表记录时同样抢时间戳（首次同步不丢本机记录；空记录保持 0 让云端恢复）
  view.water = { rooms: udClone((d.water && d.water.rooms) || {}) };
  if (!c && Object.keys(view.water.rooms).length) view.at.water = Date.now();
  // nick：本机不写；缓存里有就原样带上，避免 push 时用默认值覆盖网页端昵称
  if (c && c.nick !== undefined) view.nick = udClone(c.nick);
  return view;
}

// power section 的值内 at 必须与 at.power 镜像一致（网页端 localView 同规则；跨端只读展示依赖它）
function udMirrorPower(view) {
  if (view && view.power && typeof view.power === 'object') view.power.at = udNum(view.at && view.at.power);
  return view;
}

// 本机拥有 section 的脏检测：与「最近一次合并结果 udCache」的值比较（键顺序无关）
function udOwnedDirty() {
  const c = udCache();
  if (!c) {
    // 无基线（首次同步）：本地已有明确关注宿舍时只把 power 视为脏（抢时间戳 + 推送），
    // 其余 section 保持旧行为（不拿默认值覆盖云端已有设置）；空选择不 dirty，让云端选择恢复。
    const d = store.get();
    return String((d.power && d.power.sel) || '') ? ['power'] : [];
  }
  const view = udSections();
  const dirty = [];
  UD_OWNED.forEach(function (k) { if (!udSame(view[k], c[k])) dirty.push(k); });
  const oldTerm = (c.tt && c.tt.termStart) || '';
  if (String(view.tt.termStart || '') !== String(oldTerm)) dirty.push('tt');
  // 2026-11-08：个人课表（tt.ttLocal）变化 = 本机显式改动（登录成功/清除）→ 抬 at.tt 推送
  if (!udSame(view.tt.ttLocal, c.tt ? c.tt.ttLocal : undefined)) dirty.push('tt');
  return dirty;
}
function udChanged(view, merged) {
  // 只比较「本机会应用到 store 的部分」：未拥有 section（nick / tt 其余字段）变化不影响本页显示
  const APPLIED = ['homeTools', 'fit', 'draw', 'group', 'roster', 'hide', 'prefs', 'power', 'water'];
  for (let i = 0; i < APPLIED.length; i++) {
    if (!udSame(view[APPLIED[i]], merged[APPLIED[i]])) return true;
  }
  if (String((view.tt && view.tt.termStart) || '') !== String((merged.tt && merged.tt.termStart) || '')) return true;
  // 2026-11-08：个人课表 ttLocal 变化也要让页面重绘（换端登录/清除后课表页立即切换来源）
  if (!udSame(view.tt && view.tt.ttLocal, merged.tt && merged.tt.ttLocal)) return true;
  return false;
}

// 派生名单文本（不同步，只用于页面显示）：班级名单已缓存时按最新座号重建 roster / group.names / rollNames
function udDeriveRosterText(d) {
  const members = d.classMembers || [];
  if (!members.length) return;
  const bySeat = {};
  members.forEach(function (m) { if (m && m.seat) bySeat[m.seat] = m.name; });
  const lines = function (seats) {
    return (seats || []).map(function (s) { return bySeat[s] ? (s + ' ' + bySeat[s]) : ''; }).filter(Boolean).join('\n');
  };
  const names = function (seats) {
    return (seats || []).map(function (s) { return bySeat[s] || ''; }).filter(Boolean).join('\n');
  };
  d.roster = lines(d.rosterSel);
  d.group = d.group || {};
  d.group.names = names(d.group.sel);
  const rn = lines(d.rollSel);
  if (rn) d.rollNames = rn;
}

// 应用合并结果到本机状态（只改参数/选择，不碰 flow 里进行中的抽签/分组结果）
function udApply(blob) {
  let j = null;
  if (typeof blob === 'string') j = udParse(blob);
  else if (blob && typeof blob === 'object') j = blob;
  if (!j) return false;
  if (Number(j.v) === 5) j = mergeUd(j, {});
  const d = store.get();
  // v2.0.0：旧版 homeTools（全量顺序，长度 >4）先迁移到本机 toolOrder，再应用云端值；
  // 否则下面「只保留 head ≤4」会把旧的全量顺序直接丢掉（迁移幂等，已完成时是空操作）。
  try { require('./tools.js').migrateLegacy(d); } catch (e) { /* 迁移失败不影响同步应用 */ }
  // 契约 §3.4 防环：先更新基线再写本机，避免把「自己刚应用的值」又标脏
  d.udCache = udClone(j);
  if (Array.isArray(j.homeTools)) {
    const at = udNum(j.homeToolsAt) || (j.at ? udNum(j.at.homeTools) : 0);
    const localEmpty = !(Array.isArray(d.homeTools) && d.homeTools.length);
    // 契约：云端 homeTools 是 ≤4 的勾选集合（按网页端工具顺序），直接应用；旧实现会 concat 本机 tail
    // （第 5+ 位本机序）→ 新语义下必须只保留 head，避免「自动补齐」回潮。
    // 空数组语义：at=0 视为「云端没有数据」（新账号/旧版清除），不覆盖本机默认勾选；
    //             at>0 是用户主动全部取消（v2.0.0 空勾选合法）→ 必须应用，否则取消无法跨端生效。
    if (j.homeTools.length || at > 0 || localEmpty) {
      // 2026-11-22：云端数组（安卓 fit/roster/group、网页 committee）→ 本机 key（ft/bz/draw）再落盘，
      // 否则「体测 / 名单」会被当未知项过滤掉，且下次推送会把过滤后的集合写回云端（安卓首页被改）。
      let nextHome = j.homeTools.slice(0, 4);
      try { nextHome = require('./tools.js').normalizeHome(nextHome); } catch (e) { /* tools 未加载时保底 */ }
      d.homeTools = nextHome;
      d.homeToolsAt = at || d.homeToolsAt || 0;
    }
  }
  if (j.fit && typeof j.fit === 'object') d.fit = Object.assign({}, d.fit, j.fit);
  if (j.draw && typeof j.draw === 'object') {
    d.draw = Object.assign({}, d.draw, j.draw);   // 保留本机 autoRe 等非同步字段
    // 2026-11-12 抽签名称映射（draw.names，契约 §3.1）：远端没带该字段时保留本机映射，
    // 带了就按字符串应用（页面 onCloudSync 重绘映射摘要）。脏检测在 udSections 里做，不在这里回写。
    if (j.draw.names !== undefined) d.draw.names = String(j.draw.names == null ? '' : j.draw.names);
  }
  if (j.group && typeof j.group === 'object') {
    const g = j.group;
    d.group = Object.assign({}, d.group, {
      source: (g.source === 'names' || g.source === 'pick' || g.source === 'paste') ? 'pick' : 'prev',
      mode: (g.mode === 'per' || g.mode === 'pergroup') ? 'per' : 'groups',
      n: udNumOr(g.n, 4),
      shuffle: !!g.shuffle,
      sel: store.normSeats(g.sel)
    });
  }
  if (j.roster && typeof j.roster === 'object') {
    d.rosterSel = store.normSeats(j.roster.rosterSel);
    d.rollSel = store.normSeats(j.roster.rollSel);
    d.rollSt = Object.assign({}, j.roster.rollSt || {});
    d.rollNames = String(j.roster.rollNames == null ? '' : j.roster.rollNames);
  }
  if (j.hide && typeof j.hide === 'object') {
    d.hwHide = Object.assign({}, j.hide.hwHide || {});
    d.ntHide = Object.assign({}, j.hide.ntHide || {});
  }
  if (j.prefs && typeof j.prefs === 'object') {
    d.hwRemind = Object.assign({}, j.prefs.hwRemind || {});
    d.ntSub = !!j.prefs.ntSub;
    d.ntSubAt = udNum(j.prefs.ntSubAt);
    // 工具页自定义顺序（跨端）：远端有就应用（顺序归一）；远端没有时**不清空**本机自定义，
    // 交给脏检测（view.prefs 与本机 cache 不一致）自愈回推，避免两端静默丢顺序。
    if (Array.isArray(j.prefs.toolOrder)) {
      try { d.toolOrder = require('./tools.js').normalizeToolOrder(j.prefs.toolOrder); }
      catch (e) { d.toolOrder = j.prefs.toolOrder.slice(0, 40); }
      d.toolOrderSetAt = udNum(j.at && j.at.prefs) || Date.now();
    }
  }
  // tt：本机拥有 termStart；2026-11-08 起也应用个人教务课表 ttLocal（登录成功后跨端同步）。
  // ttView / ttUseMine 仍归网页/安卓，本机无载体不覆盖。nick：网页端字段，本机无载体。
  if (j.tt && typeof j.tt === 'object') {
    d.termStart = String(j.tt.termStart == null ? '' : j.tt.termStart);
    if (j.tt.ttLocal !== undefined) {
      const tl = store.normTtLocal(j.tt.ttLocal);
      d.ttLocal = tl;
      if (!tl) d.ttLocalAt = 0;          // 远端已清空 → 本机也回到「未拥有」，避免再次抬高时间戳
    }
  }
  // power：关注宿舍（网站功能同步）——值内 at 与 section at 同源（网页端 localView 的镜像规则）
  if (j.power && typeof j.power === 'object') {
    d.power = {
      sel: String(j.power.sel == null ? '' : j.power.sel),
      at: udNum(j.power.at) || (j.at ? udNum(j.at.power) : 0),
      low: udNormLow(j.power.low)
    };
  }
  // water（水量统计）：{rooms:{rv:{p,recs:[{m,r,ts}]}}}；坏数据归一为 {rooms:{}}，旧数据无该键保持本机
  if (j.water && typeof j.water === 'object') d.water = waterUtil.normWater(j.water);
  try { udDeriveRosterText(d); } catch (e) { /* 派生失败不影响同步 */ }
  store.save();
  return true;
}

// 待补发标记用 writeKey 静默落盘（不触发 store.save 的脏检测，避免失败重试自激）
function udSetPend(v) {
  const d = store.get();
  const next = !!v;
  if (d.udPend === next) return;
  d.udPend = next;
  try { store.saveQuiet(); } catch (e) { /* 落盘失败不影响业务 */ }
}

// 「清除云端」抑制期：截止时间未到 → 不自动回推；用户显式改动同步内容时由 udTouch 解除
function udHoldUntil() { return Number(store.get().udHoldUntil) || 0; }
function udHold() { return udHoldUntil() > Date.now(); }
function udClearHold() {
  const d = store.get();
  if (!d.udHoldUntil) return;
  d.udHoldUntil = 0;
  try { store.saveQuiet(); } catch (e) { /* 落盘失败不影响业务 */ }
}

// 云同步开关（契约 §3.4：关闭时不拉、不推、marks 写入入队；恢复后补推 + 拉一次）
function udPendingCount() {
  const d = store.get();
  let n = (d.markPend || []).length;
  if (d.udPend) n += 1;
  return n;
}
function udStatus() {
  const d = store.get();
  const c = udCache();
  const holdUntil = Number(d.udHoldUntil) || 0;
  return {
    off: !!d.cloudOff,
    hold: holdUntil > Date.now(),
    holdUntil: holdUntil,
    pend: udPendingCount(),
    marksPend: (d.markPend || []).length,
    udPend: !!d.udPend,
    at: syncAt('ud'),
    net: !!NET.ud,
    cacheV: c ? (Number(c.v) || 0) : 0
  };
}
function setCloudOff(off) {
  const d = store.get();
  const was = !!d.cloudOff;
  const next = !!off;
  if (was === next) return Promise.resolve({ ok: true, off: next });
  d.cloudOff = next;
  store.save();
  if (next) return Promise.resolve({ ok: true, off: true });
  return require('./cloud-marks.js').flushPending().then(function () { var cp = getCloudPull(); return cp ? cp(true) : Promise.resolve(null); }).then(function () {
    return { ok: true, off: false };
  }).catch(function () { return { ok: false, off: false, reason: '网络不可用，请稍后重试' }; });
}

// 拉：GET userdata → merge(remote, local) → 应用 → 若本机改动赢/云端缺内容则排一次推送（契约 §3.4）
function udPull(force) {
  const revision = identity.revision();
  const sid = currentSid();
  if (!sid) return Promise.resolve({ ok: false, reason: '请先完成身份验证' });
  if (!isEnabled()) return Promise.resolve({ ok: false, reason: '未连接云端' });
  if (udOff()) return Promise.resolve({ ok: false, reason: '云同步已关闭' });
  if (!force && syncFresh('ud', TTL.ud)) {
    return Promise.resolve({ ok: true, changed: false, pushed: false, fresh: true, willPush: false });
  }
  const view = udSections();
  const now = Date.now();
  udOwnedDirty().forEach(function (k) { view.at[k] = now; });   // 本机未推送的改动 → 抢占时间戳，不被旧云端值覆盖
  udMirrorPower(view);
  return cbById(CONFIG.tables.userdata, sid).then(function (row) {
    if (revision !== identity.revision()) return { ok:false, reason:'身份已变更' };
    const remote = udParse(row && row.blob);
    const wasV5 = !!(remote && Number(remote.v) === 5);            // 契约 §3.3：v5 迁移后要写回 v6
    const merged = mergeUd(remote, view);
    const changed = udChanged(view, merged);
    udApply(merged);
    NET.ud = true;
    touchSync('ud');
    if (changed) notifyPagesSoon();                             // 应用后让页面重绘（契约 §5.2）
    // 契约 §3.3「v5 迁移后正常 merge 并写回 v6」：拉到 v5 时立即把合并结果 v6 写回云端（幂等：
    //   写回后 remote 变 v6，下次不再触发；清除抑制期 / cloudOff / 清除进行中不写）。
    if (wasV5 && !udOff() && !udHold() && !_udClearing) {
      return udPush(true).then(function (p) {
        return {
          ok: true, changed: changed, pushed: !!(p && p.pushed),
          willPush: false, held: false, migratedV5: true
        };
      });
    }
    // 合并结果与云端不一致 = 云端需要更新；但「清除云端」抑制期内不自动回推（等用户显式改动）
    const needPush = !udSame(merged, mergeUd(remote, {}));
    const willPush = needPush && !udHold();
    if (willPush) udPushSoon();
    return { ok: true, changed: changed, pushed: false, willPush: willPush, held: needPush && !willPush, migratedV5: false };
  }).catch(function () {
    if (revision !== identity.revision()) return { ok: false, reason: '身份已变更' };
    NET.ud = false;
    return { ok: false, reason: '网络不可用，请稍后重试' };
  });
}

// 推：GET → merge(remote, local+脏 section 抢时间戳) → 需要时 POST（Prefer: merge-duplicates upsert）
// force=true：无条件写回合并结果（v5 → v6 迁移用；否则「内容相同但云端仍是 v5」会被幂等判断跳过）
// 另外只要远端 blob 还是 v5，即使非 force 也会把 v6 写回（兜底：任何一次 push 都完成迁移）。
function udPush(force) {
  const revision = identity.revision();
  const sid = currentSid();
  if (!sid) return Promise.resolve({ ok: false, reason: '请先完成身份验证' });
  if (!isEnabled()) return Promise.resolve({ ok: false, reason: '未连接云端，数据已保存在本机' });
  if (udOff()) return Promise.resolve({ ok: false, reason: '云同步已关闭' });
  if (_udClearing) return Promise.resolve({ ok: false, hold: true, reason: '正在清除云端数据，请稍后再同步' });
  // 抑制期：清除云端后不自动回推；用户显式修改同步内容时 udTouch 会先解除抑制（见 udClearHold）
  if (udHold()) return Promise.resolve({ ok: false, hold: true, reason: '刚刚清除过云端数据，修改设置后会重新同步' });
  if (_udPushing) {
    if (!force) return _udPushing;
    // 已有推送在途：等它落定后再强制写回一次，避免 v5 迁移被幂等跳过
    return _udPushing.catch(function () { /* 前一次失败也继续尝试迁移写回 */ }).then(function () {
      return revision === identity.revision() ? udPush(true) : { ok:false, reason:'身份已变更' };
    });
  }
  const view = udSections();
  const now = Date.now();
  udOwnedDirty().forEach(function (k) { view.at[k] = now; });
  udMirrorPower(view);
  _udPushing = cbById(CONFIG.tables.userdata, sid).then(function (row) {
    if (revision !== identity.revision()) return { ok:false, reason:'身份已变更' };
    const remote = udParse(row && row.blob);
    const merged = mergeUd(remote, view);
    const remoteNorm = mergeUd(remote, {});
    const mustWrite = !!force || (!!remote && Number(remote.v) === 5) || !udSame(merged, remoteNorm);
    if (!mustWrite) {
      const d0 = store.get();
      d0.udCache = merged;
      // power 值内 at 需同步回 store（否则 udSections 与 udCache 的 power.at 不一致 → 反复判脏）
      if (merged && merged.power && typeof merged.power === 'object') {
        d0.power = { sel: String(merged.power.sel || ''), at: udNum(merged.power.at), low: udNormLow(merged.power.low) };
      }
      d0.udPend = false;
      store.save();
      NET.ud = true;
      touchSync('ud');
      return { ok: true, pushed: false, changed: false };
    }
    return cbUpsert(CONFIG.tables.userdata, { id: sid, blob: JSON.stringify(merged), ts: Date.now() }).then(function () {
      if (revision !== identity.revision()) return { ok:false, reason:'身份已变更' };
      const d = store.get();
      d.udCache = merged;
      if (merged && merged.power && typeof merged.power === 'object') {
        d.power = { sel: String(merged.power.sel || ''), at: udNum(merged.power.at), low: udNormLow(merged.power.low) };
      }
      d.udPend = false;
      store.save();
      NET.ud = true;
      touchSync('ud');
      return { ok: true, pushed: true, changed: true };
    });
  }).catch(function (e) {
    if (revision !== identity.revision()) return { ok: false, reason: '身份已变更' };
    udSetPend(true);
    NET.ud = false;
    return { ok: false, reason: '网络不可用，请稍后重试', error: e };
  });
  const push = _udPushing;
  const finish = () => { if (_udPushing === push) _udPushing = null; };
  push.then(finish, finish);
  return _udPushing;
}
function udPushSoon() {
  // 抑制期 / 清除进行中：不自动回推（udTouch 检测到用户显式改动时会先解除抑制）
  if (_udClearing || udHold()) return;
  udSetPend(true);
  if (_udPushT) return;
  _udPushT = setTimeout(function () {
    _udPushT = null;
    udPush().catch(function () { /* 失败保留 udPend，下轮再试 */ });
  }, UD_DEBOUNCE);
}
function udStop() { if (_udPushT) { clearTimeout(_udPushT); _udPushT = null; } }
// 立即冲刷待推送（页面/小程序隐藏时调用）：取消防抖定时器，有脏/pend 才真正发请求。
// 用于「选完马上退出」场景——本机已落盘，能发出去就同步，发不出去下次启动 pull 时按脏检测补推。
function udFlush() {
  if (_udPushT) { clearTimeout(_udPushT); _udPushT = null; }
  const d = store.get();
  if (!d.udPend && !udOwnedDirty().length) return Promise.resolve({ ok: true, pushed: false, flushed: false });
  return udPush().catch(function () { return { ok: false, pushed: false, flushed: true }; });
}

// store.save() 后的脏检测入口（契约 §5.2：lazy require + try/catch + 未登录/cloudOff/无基线直接返回）
function udTouch() {
  if (_udTouching || _udClearing) return;
  if (!isEnabled() || !identity.has() || udOff()) return;
  _udTouching = true;
  try {
    if (!udOwnedDirty().length) return;
    // 抑制期内出现本机脏 section = 用户显式修改了同步内容 → 解除抑制，允许重建云端副本
    if (udHold()) udClearHold();
    udPushSoon();
  } catch (e) { /* 同步脏检测失败不影响本机保存 */ }
  finally { _udTouching = false; }
}

// 拉取→合并→应用→必要时推送（契约 §5.2：返回 { ok, changed, pushed, reason }，不再用 conflict 弹窗语义）
function udSync(manual) {
  const revision = identity.revision();
  const sid = currentSid();
  if (!sid) return Promise.resolve({ ok: false, changed: false, pushed: false, reason: '请先完成身份验证' });
  if (!isEnabled()) return Promise.resolve({ ok: false, changed: false, pushed: false, reason: '未连接云端，数据已保存在本机' });
  if (udOff()) return Promise.resolve({ ok: false, changed: false, pushed: false, reason: '云同步已关闭' });
  return udPull(!!manual).then(function (r) {
    if (revision !== identity.revision()) return { ok:false, reason:'身份已变更' };
    if (!r || !r.ok) return { ok: false, changed: false, pushed: false, reason: (r && r.reason) || '网络不可用，请稍后重试' };
    if (!r.willPush) return { ok: true, changed: !!r.changed, pushed: !!r.pushed, reason: '' };
    return udPush().then(function (p) {
      return { ok: !!(p && p.ok), changed: !!r.changed, pushed: !!(p && p.pushed), reason: (p && p.reason) || '' };
    });
  });
}

// 旧接口保留：老调用方（如工具排序）用 pushPrefs 立即推一次；udBlob 返回当前基线快照（调试/兼容用）
function udBlob() { return JSON.stringify(mergeUd(udCache(), udSections())); }
function pushPrefs() { return udPush(); }
function resolveUseCloud(blob) { const ok = udApply(blob); return udPush().then(function (p) { return !!(ok && p && p.ok); }); }
function resolveUseLocal() { return udPush().then(function (p) { return !!(p && p.ok); }); }

// 清除云端「我的数据」（契约 §5.5）：userdata 覆盖为空 v6、marks 全部置 false、fitrecs 逐条 arch。
// 注意：RLS 没有 DELETE 权限，只能覆盖/置 false/归档；visits / feedback 无法删除（页面如实说明）。
// 本机数据保留（用户可另行「清除本机数据」）。清除成功后进入「抑制期」（udHoldUntil）：
//   不自动回推云端；直到用户下一次显式修改同步内容时才把本机内容合并后重新上传（页面如实说明）。
function udClearCloud() {
  const revision = identity.revision();
  const sid = currentSid();
  if (!sid) return Promise.resolve({ ok: false, reason: '请先完成身份验证' });
  if (!isEnabled()) return Promise.resolve({ ok: false, reason: '未连接云端' });
  if (udOff()) return Promise.resolve({ ok: false, reason: '云同步已关闭，请先开启' });
  if (_udClearing) return Promise.resolve({ ok: false, reason: '正在清除，请稍候' });
  const empty = privacy.emptyV6();
  const t0 = Date.now();
  let markN = 0;
  let fitN = 0;
  _udClearing = true;                          // 清除过程中暂停脏检测 / 推送，避免清完又被写回
  udStop();                                    // 取消尚未触发的防抖推送
  const settle = _udPushing ? _udPushing.catch(function () { /* 等在途推送落定，避免「先清后写」 */ }) : Promise.resolve();
  return settle
    .then(function () {
      if (revision !== identity.revision()) throw new Error('session-changed');
      return cbUpsert(CONFIG.tables.userdata, { id: sid, blob: JSON.stringify(empty), ts: t0 });
    })
    .then(function () {
      return request('GET', CONFIG.restBase + CONFIG.tables.marks + '?select=*&seat=eq.' + encodeURIComponent(sid), undefined, headers(false));
    })
    .then(function (rows) {
      const offs = privacy.marksOffRows(rows, sid);
      markN = offs.length;
      if (!offs.length) return null;
      return cbUpsertMany(CONFIG.tables.marks, offs);
    })
    .then(function () {
      return request('GET', CONFIG.restBase + CONFIG.tables.fitrecs + '?select=*&acc=eq.' + encodeURIComponent(sid) + '&arch=eq.false', undefined, headers(false));
    })
    .then(function (list) {
      const jobs = (Array.isArray(list) ? list : []).filter(function (r) { return r && r.id; }).map(function (r) {
        fitN += 1;
        return cbPatch(CONFIG.tables.fitrecs, r.id, { arch: true }).catch(function () { return null; });
      });
      return Promise.all(jobs);
    })
    .then(function () {
      const d = store.get();
      // 清除后的基线 = 「本机现值（at 抬到 now）」：脏检测保持干净，合并时本机值也不会被云端空值抢走
      const base = udSections();
      const now = Date.now();
      UD_OWNED.forEach(function (k) { base.at[k] = now; });
      if (base.tt) base.at.tt = now;
      d.udCache = mergeUd(empty, base);
      d.udHoldUntil = now + UD_HOLD_MS;        // 抑制期：直到用户显式改动前不自动回推
      d.udPend = false;
      d.markPend = [];
      d.hwDone = {};
      d.ntPin = {};
      d.ntDone = {};
      store.save();
      NET.ud = true;
      touchSync('ud');
      _udClearing = false;
      return { ok: true, marks: markN, fitrecs: fitN, clearedAt: t0, holdUntil: d.udHoldUntil };
    })
    .catch(function (e) { if (revision === identity.revision()) _udClearing = false; return { ok: false, reason: '网络不可用，请稍后重试', error: e }; });
}

// ---------------------------------------------------------------- 反馈建议
// 1.5.2 起停收 QQ / 微信联系方式：contact 列保留（表结构 + 旧数据兼容），新提交固定空串。
core.onSessionReset(function () { udStop(); _udPushing = null; _udClearing = false; });
module.exports = {
  udBlob: udBlob,
  udApply: udApply,
  udPush: udPush,
  pushPrefs: pushPrefs,
  udSync: udSync,
  resolveUseCloud: resolveUseCloud,
  resolveUseLocal: resolveUseLocal,
  mergeUd: mergeUd,
  udSections: udSections,
  udPull: udPull,
  udPushSoon: udPushSoon,
  udTouch: udTouch,
  udPendingCount: udPendingCount,
  udStatus: udStatus,
  setCloudOff: setCloudOff,
  udHold: udHold,
  udHoldUntil: udHoldUntil,
  udClearCloud: udClearCloud,
  udStop: udStop,
  udFlush: udFlush,
  udParse: udParse
};
