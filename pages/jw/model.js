module.exports = (function () {
  const messages = {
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
    async function start(password) {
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
        const submitted = rpc("jw_query_start", { p_pwd: password });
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
    const states = { ready: "已读完", empty: "暂无记录", partial: "部分已读", official: "需校方查看",
      unavailable: "暂不可用", expired: "登录已失效" };
    return report.sections.map((part, i) => ({ id: part.id, index: i, title: part.title,
      status: (states[part.state] || "状态未知") + ((part.items || []).length ? " · " + part.items.length + " 条" : "") }));
  }
  const days = ["全部星期", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  function view(section, query, limit, term = "", day = 0) {
    const needle = String(query || "").trim().toLowerCase();
    const scoped = (section.items || []).filter(item => !term || item.term === term);
    const dayRows = day ? scoped.filter(item => item.weekday === day) : scoped;
    const items = dayRows.filter(item => !needle || (item.title + "\n" + item.detail).toLowerCase().includes(needle));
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
      (needle ? " · 匹配 " + items.length + " 条" : "");
    return { rows: items.slice(0, limit), matched: items.length, more: items.length > limit, count,
      terms: views.filter(v => v.term).map(v => v.term), metrics: selected ? selected.metrics : [],
      charts: charts.map(c => ({ title: c.title, unit: c.unit, points: c.points.map((p, key) => ({
        key, label: p.label, value: p.value, percent: Math.min(100, Math.max(0, 100 * p.value / Math.max(1, c.max)))
      })) })),
      bars: bars.map(b => ({ label: b.label, count: b.count, percent: Math.round(100 * b.count / max) })) };
  }
  return { create, cards, view, days };
})();
