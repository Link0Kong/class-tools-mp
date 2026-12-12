module.exports = (function () {
  const messages = {
    scope: "请选择栏目或检查日期和节次", worker: "按需查询服务暂不可用，请稍后重试",
    auth: "请重新验证班级身份", pwd: "请输入教务密码", login: "学校登录失败，请检查教务密码",
    verification: "学校要求人工验证，请到学校系统完成验证", agent_offline: "校园网代理离线，请稍后重试",
    busy: "本账号已有查询正在处理，请稍后再试", rate: "每小时最多查询三次，请稍后再试",
    expired: "查询已过期，请重新查询", timeout: "等待超时，请稍后重试", school: "学校系统暂时不可用"
  };
  function create(rpc, owner, update) {
    let generation = 0, timer = null, active = false;
    function stop() {
      generation++;
      active = false;
      clearTimeout(timer);
    }
    async function start(password, scope = null) {
      if (active || !password) return;
      const identity = owner(), request = ++generation;
      const current = () => request === generation && identity && identity === owner();
      if (!identity) { update(false, messages.auth); return; }
      active = true;
      update(true, "正在提交本人查询…");
      const end = (message, result) => {
        if (current()) { active = false; update(false, message, result); }
      };
      try {
        const submitted = scope ? rpc("jw_query_start_selected", Object.assign({p_pwd:password}, scope)) :
          rpc("jw_query_start", { p_pwd: password });
        password = "";
        const job = await submitted;
        if (!current()) return;
        if (!job.ok || !job.job_id) { end(messages[job.reason] || "查询提交失败，请稍后重试"); return; }
        const deadline = Date.now() + 240000;
        async function poll() {
          if (!current()) return;
          if (Date.now() >= deadline) { end(messages.timeout); return; }
          let state;
          try { state = await rpc("jw_query_status", { p_id: job.job_id }); }
          catch (_) { if (current()) timer = setTimeout(poll, 2500); return; }
          if (!current()) return;
          if (!state.ok || state.status === "failed") { end(messages[state.reason] || "查询失败，请稍后重试"); return; }
          if (state.status === "done") {
            const data = state.result;
            if (!data || data.version !== 1 || !Array.isArray(data.sections) || !data.sections.length) {
              end("教务数据格式已变更，请更新客户端"); return;
            }
            const stamp = new Date(data.fetchedAt);
            end("查询完成" + (isNaN(stamp.getTime()) ? "" : " · " + stamp.toLocaleTimeString()), data);
            return;
          }
          if (state.status !== "pending" && state.status !== "claimed") { end(messages.expired); return; }
          update(true, state.status === "claimed" ? "正在读取学校教务记录…" : "等待校园网代理…");
          timer = setTimeout(poll, 2000);
        }
        await poll();
      } catch (_) { end("无法连接教务查询服务，请稍后重试"); }
    }
    return { start, stop };
  }
  function cards(report) {
    const states = { ready: "已读完", empty: "暂无记录", partial: "部分已读", official: "暂时无法识别",
      unavailable: "暂不可用", expired: "登录已失效" };
    return report.sections.map((part, i) => ({ id: part.id, index: i, title: part.title,
      status: [part.stale ? "刷新失败" : (states[part.state] || "状态未知"),
        part.items && part.items.length ? part.items.length + " 条" : "", stamp(part.readAt)].filter(Boolean).join(" · ") }));
  }
  const days = ["全部星期", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  function view(section, query, limit, term = "", day = 0, week = 0) {
    const needle = String(query || "").trim().toLowerCase();
    const scoped = (section.items || []).filter(item => !term || item.term === term);
    const weeks = [...new Set(scoped.reduce((all, r) => all.concat(r.weeks || []), []))].sort((a,b) => a-b);
    const dayRows = scoped.filter(item => (!day || item.weekday === day) && (!week || (item.weeks || []).includes(week)));
    const items = dayRows.filter(item => !needle || (item.title + "\n" + item.detail).toLowerCase().includes(needle) ||
      (item.fields || []).some(f => String(f.value).toLowerCase().includes(needle)));
    const views = section.views || [];
    const selected = views.find(v => v.term === term);
    const bars = section.bars || [];
    const max = Math.max(1, ...bars.map(b => b.count));
    const charts = selected ? selected.charts : (bars.length ? [{
      title: section.id === "grades" ? "数值成绩分布" : "已读记录分布", unit: "条", max,
      points: bars.map(b => ({label: b.label, value: b.count}))
    }] : []);
    const count = (term ? "本学期 " : "已读取 ") + scoped.length + " 条" +
      (!term && section.total != null && section.total !== scoped.length ? " / 学校共 " + section.total + " 条" : "") +
      (day ? " · " + days[day] + " " + dayRows.length + " 条" : "") +
      (week ? " · 第 " + week + " 周" : "") +
      (needle ? " · 匹配 " + items.length + " 条" : "");
    return { weeks, rows: items.slice(0, limit), matched: items.length, more: items.length > limit, count,
      terms: views.filter(v => v.term).map(v => v.term), metrics: selected ? selected.metrics : [],
      charts: charts.map(c => ({ title: c.title, unit: c.unit, points: c.points.map((p, key) => ({
        key, label: p.label, value: p.value, percent: Math.min(100, Math.max(0, 100 * p.value / Math.max(1, c.max)))
      })) })),
      bars: bars.map(b => ({ label: b.label, count: b.count, percent: Math.round(100 * b.count / max) })) };
  }
  const fixed = { grades:"课程成绩", exams:"考试安排", timetable:"个人课表", enroll:"选课轮次",
    notices:"教务公告", plan:"培养方案", delayed:"缓考记录", social:"社会考试" };
  function choices(report) {
    const options = Object.keys(fixed).map(id => ({id, title:fixed[id]}));
    for (const part of report ? report.sections : []) {
      if (!(part.id in fixed) && !["rooms","other"].includes(part.id)) options.push({id:part.id, title:part.title});
    }
    return options.concat({id:"other",title:"学校开放的其他栏目"});
  }
  function request(mode, ids, day, first, last) {
    if (mode === "all") return null;
    if (mode === "pick" && ids.length) return {p_sections:ids.slice()};
    if (mode === "rooms" && /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= "2000-01-01" && day <= "2100-12-31" &&
        schoolTime(day+"T00:00:00Z").slice(0,10) === day && Number.isInteger(+first) &&
        Number.isInteger(+last) && +first > 0 && +last >= +first && +last <= 24)
      return {p_sections:["rooms"],p_day:day,p_first:+first,p_last:+last};
    throw new Error(mode === "pick" ? "请至少选择一个栏目" : "请选择日期和正确的起止节次");
  }
  function schoolTime(value) {
    const ts = new Date(value).getTime();
    return Number.isFinite(ts) ? new Date(ts+8*3600000).toISOString().slice(0,16).replace("T"," ") : "";
  }
  function stamp(value) { return value ? schoolTime(value).slice(5) : ""; }
  function note(part) {
    return [part.stale ? "刷新失败，保留上次结果" : "", stamp(part.readAt),
      part.state === "official" ? "暂时无法识别学校返回的内容，请稍后重试" : part.note,
      (!part.views || !part.views.length || part.id === "rooms") && part.summary].filter(Boolean).join(" · ");
  }
  function merge(previous, incoming, scope) {
    const prior = previous ? previous.sections : [];
    const ids = scope && scope.p_sections;
    const updates = incoming ? incoming.sections : [];
    const now = incoming ? schoolTime(incoming.fetchedAt) : schoolTime(Date.now());
    const byId = new Map();
    const targeted = id => !ids ? id !== "rooms" : ids.includes(id) ||
      (ids.includes("other") && id !== "rooms" && !(id in fixed));
    for (const old of prior) {
      if (old.id === "rooms") continue;
      const target = targeted(old.id);
      if (target && old.id === "other") continue;
      byId.set(old.id, target && old.readAt ? Object.assign({},old,{stale:true}) : old);
    }
    for (const part of updates) {
      if (!targeted(part.id)) continue;
      const old = byId.get(part.id);
      const valid = part.state === "empty" || (["partial","ready"].includes(part.state) && part.items && part.items.length);
      if (!valid && old && old.readAt && part.reason !== "not_offered") continue;
      const events = valid && part.state !== "empty" ?
        (part.events || incoming.agenda || []).filter(e => e.sectionId === part.id) : [];
      byId.set(part.id, Object.assign({},part,{
        readAt:valid ? part.readAt || incoming.fetchedAt : "", events, stale:false
      }));
    }
    if (!byId.size) return null;
    const sections = Array.from(byId.values()), agenda = [];
    for (const part of sections) for (const event of part.events || []) {
      if (now && event.when < now.slice(0,event.when.length)) continue;
      agenda.push(Object.assign({},event,{detail:(part.stale ? "未更新 · " : "")+event.detail}));
    }
    agenda.sort((a,b) => a.when < b.when ? -1 : a.when > b.when ? 1 : a.title.localeCompare(b.title));
    return {version:1,sections,agenda:agenda.slice(0,8)};
  }
  return { create, cards, view, days, choices, request, merge, note, schoolTime };
})();
