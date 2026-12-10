const core = require('../../utils/cloud-core');
const identity = require('../../utils/identity');
const query = require('./model');

function emptyPage() {
  return { pwd: '', busy: false, message: '', cards: [], agenda: [], selected: -1, title: '', filter: '',
    terms: [], termIndex: 0, days: query.days, day: 0, hasDays: false, summary: '', note: '', count: '',
    metrics: [], charts: [], rows: [], more: false, page: 0 };
}

Page({
  data: emptyPage(),
  onLoad() {
    this.unsubscribe = identity.onSessionChange(() => this.reset());
    this.task = query.create(async (name, body) => {
      const response = await core.rpcCall('rpc/' + name, body);
      if (!response.ok || !response.data) throw new Error('request');
      return response.data;
    }, () => identity.has() ? String(identity.revision()) : '', (busy, message, report) => {
      if (report) {
        this.report = report;
        const cards = query.cards(report);
        const agenda = (report.agenda || []).map((event, key) => Object.assign({}, event, {
          key, index: cards.findIndex(card => card.id === event.sectionId)
        })).filter(event => event.index >= 0);
        this.setData(Object.assign(emptyPage(), { cards, agenda }));
      }
      this.setData({ busy, message });
    });
  },
  onShow() { if (!identity.has()) this.setData({ message: '请先完成班级身份验证' }); },
  onHide() { this.reset(); },
  onUnload() { this.unsubscribe(); this.task.stop(); this.report = null; },
  reset() { this.task.stop(); this.report = null; this.setData(emptyPage()); },
  setPassword(e) { this.setData({ pwd: e.detail.value }); },
  submit() {
    const pwd = this.data.pwd;
    this.setData({ pwd: '' });
    if (pwd) this.task.start(pwd);
    else this.setData({ message: '请输入教务密码' });
  },
  select(e) { this.setData({ selected: Number(e.currentTarget.dataset.i), termIndex: 0, day: 0, filter: '', page: 0 }); this.render(); },
  overview() { this.setData({ selected: -1 }); },
  chooseTerm(e) { this.setData({ termIndex: Number(e.detail.value), day: 0, page: 0 }); this.render(); },
  chooseDay(e) { this.setData({ day: Number(e.detail.value), page: 0 }); this.render(); },
  search(e) { this.setData({ filter: e.detail.value, page: 0 }); this.render(); },
  move(e) { this.setData({ page: this.data.page + Number(e.currentTarget.dataset.step) }); this.render(); },
  render() {
    if (!this.report) return;
    const part = this.report.sections[this.data.selected], page = this.data.page;
    const terms = ['全部学期', ...(part.views || []).filter(v => v.term).map(v => v.term)];
    const term = this.data.termIndex ? terms[this.data.termIndex] : '';
    const v = query.view(part, this.data.filter, (page + 1) * 25, term, this.data.day);
    this.setData({ title: part.title, terms, summary: part.views ? '' : part.summary, note: part.note, count: v.count,
      hasDays: part.id === 'timetable' && part.items.some(r => r.weekday),
      metrics: v.metrics, charts: v.charts, rows: v.rows.slice(page * 25).map((item, i) => ({
        key: page * 25 + i, title: item.title, detail: item.detail, highlight: item.highlight || ''
      })), more: v.more });
  },
  timetable() { this.reset(); wx.navigateTo({ url: '/pages/tt/tt' }); },
  official() { wx.setClipboardData({ data: 'http://210.34.74.77/sso.jsp' }); }
});
