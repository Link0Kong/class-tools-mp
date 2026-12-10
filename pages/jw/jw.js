const core = require('../../utils/cloud-core');
const identity = require('../../utils/identity');
const query = require('./model');

const empty = { pwd: '', busy: false, message: '', titles: [], selected: 0, filter: '',
  summary: '', note: '', count: '', bars: [], rows: [], more: false, page: 0 };

Page({
  data: Object.assign({}, empty),
  onLoad() {
    this.unsubscribe = identity.onSessionChange(() => this.reset());
    this.task = query.create(async (name, body) => {
      const response = await core.rpcCall('rpc/' + name, body);
      if (!response.ok || !response.data) throw new Error('request');
      return response.data;
    }, () => identity.has() ? String(identity.revision()) : '', (busy, message, report) => {
      if (report) {
        this.report = report;
        this.setData({ selected: 0, filter: '', page: 0, titles: report.sections.map(s => s.title) });
        this.render();
      }
      this.setData({ busy, message });
    });
  },
  onShow() { if (!identity.has()) this.setData({ message: '请先完成班级身份验证' }); },
  onHide() { this.reset(); },
  onUnload() { this.unsubscribe(); this.task.stop(); this.report = null; },
  reset() { this.task.stop(); this.report = null; this.setData(Object.assign({}, empty)); },
  setPassword(e) { this.setData({ pwd: e.detail.value }); },
  submit() {
    const pwd = this.data.pwd;
    this.setData({ pwd: '' });
    if (pwd) this.task.start(pwd);
    else this.setData({ message: '请输入教务密码' });
  },
  select(e) { this.setData({ selected: Number(e.currentTarget.dataset.i), filter: '', page: 0 }); this.render(); },
  search(e) { this.setData({ filter: e.detail.value, page: 0 }); this.render(); },
  move(e) { this.setData({ page: this.data.page + Number(e.currentTarget.dataset.step) }); this.render(); },
  render() {
    if (!this.report) return;
    const part = this.report.sections[this.data.selected], page = this.data.page;
    const v = query.view(part, this.data.filter, (page + 1) * 25);
    const counter = '已读取 ' + part.items.length + ' 条' +
      (part.total != null && part.total !== part.items.length ? ' / 学校共 ' + part.total + ' 条' : '') +
      (this.data.filter ? ' · 匹配 ' + v.matched + ' 条' : '');
    this.setData({ summary: part.summary, note: part.note, count: counter, bars: v.bars,
      rows: v.rows.slice(page * 25).map((item, i) => ({ key: page*25+i, title: item.title, detail: item.detail })), more: v.more });
  },
  timetable() { wx.navigateTo({ url: '/pages/tt/tt' }); },
  official() { wx.setClipboardData({ data: 'http://210.34.74.77/sso.jsp' }); }
});
