const core = require('../../utils/cloud-core');
const identity = require('../../utils/identity');
const query = require('./model');

function emptyPage() {
  return { pwd: '', busy: false, message: '', cards: [], agenda: [], selected: -1, title: '', filter: '',
    terms: [], termIndex: 0, days: query.days, day: 0, hasDays: false, summary: '', note: '', count: '',
    metrics: [], charts: [], rows: [], more: false, page: 0, mode: 'all', picks: query.choices(null),
    date: query.schoolTime(Date.now()).slice(0,10), periods: Array.from({length:24}, (_,i)=>i+1),
    first: 1, last: 2, weeks: [], week: 0 };
}

Page({
  data: emptyPage(),
  onLoad() {
    this.filters = new Map();
    this.unsubscribe = identity.onSessionChange(() => this.reset());
    this.task = query.create(async (name, body) => {
      const response = await core.rpcCall('rpc/' + name, body);
      if (!response.ok || !response.data) throw new Error('request');
      return response.data;
    }, () => identity.has() ? String(identity.revision()) : '', (busy, message, report) => {
      if (!busy && (report || this.report)) {
        this.rememberFilters();
        this.display(query.merge(this.report, report, this.scope));
        if (this.report && report && this.scope && this.scope.p_sections.length === 1 && report.sections.length === 1) {
          const index = this.report.sections.findIndex(s => s.id === report.sections[0].id);
          if (index >= 0) this.openPart(index);
        }
      }
      this.setData({ busy, message });
    });
  },
  onShow() { if (!identity.has()) this.setData({ message: '请先完成班级身份验证' }); },
  onHide() { this.reset(); },
  onUnload() { this.unsubscribe(); this.task.stop(); this.report = null; },
  reset() {
    this.task.stop(); this.report = null; this.scope = null; this.filters.clear(); this.setData(emptyPage());
  },
  display(report) {
    this.report = report;
    const cards = report ? query.cards(report) : [];
    const agenda = (report ? report.agenda : []).map((event, key) => Object.assign({}, event, {
      key, index: cards.findIndex(card => card.id === event.sectionId)
    })).filter(event => event.index >= 0);
    const picked = this.data.picks.filter(p => p.checked).map(p => p.id);
    const picks = query.choices(report).map(p => Object.assign(p, {checked:picked.includes(p.id)}));
    this.setData({ cards, agenda, picks, selected:-1, title:'', rows:[], metrics:[], charts:[], summary:'', note:'', count:'' });
  },
  clearRoom() {
    if (this.report && this.report.sections.some(s => s.id === 'rooms')) {
      this.rememberFilters();
      this.display(query.merge(this.report, null, {p_sections:['rooms']}));
    }
  },
  changeMode(e) { if (!this.data.busy) { this.clearRoom(); this.setData({mode:e.currentTarget.dataset.mode}); } },
  togglePick(e) {
    if (this.data.busy) return;
    const index = Number(e.currentTarget.dataset.i);
    this.setData({['picks[' + index + '].checked']: !this.data.picks[index].checked});
  },
  changeRoom(e) {
    if (this.data.busy) return;
    this.clearRoom();
    const field = e.currentTarget.dataset.field;
    const value = field === 'date' ? e.detail.value : Number(e.detail.value)+1;
    const changes = {[field]: value};
    if (field === 'first' && value > this.data.last) changes.last = value;
    this.setData(changes);
  },
  rememberFilters() {
    const part = this.report && this.report.sections[this.data.selected];
    if (!part || part.id === 'rooms') return;
    const d = this.data;
    this.filters.set(part.id, {term:d.terms[d.termIndex], day:d.day, week:d.week ? d.weeks[d.week] : '', filter:d.filter});
  },
  setPassword(e) { this.setData({ pwd: e.detail.value }); },
  submit() {
    if (this.data.busy) return;
    const {pwd,mode,picks,date,first,last} = this.data;
    if (!pwd) { this.setData({message:'请输入教务密码'}); return; }
    try { this.scope = query.request(mode,picks.filter(p=>p.checked).map(p=>p.id),date,first,last); }
    catch (err) { this.setData({message:err.message}); return; }
    this.clearRoom(); this.setData({pwd:''});
    this.task.start(pwd,this.scope);
  },
  select(e) { this.openPart(Number(e.currentTarget.dataset.i)); },
  openPart(index) {
    const part = this.report.sections[index], kept = this.filters.get(part.id) || {};
    const terms = ['全部学期', ...(part.views || []).filter(v=>v.term).map(v=>v.term)];
    const termIndex = Math.max(0,terms.indexOf(kept.term));
    const weeks = query.view(part,'',0,termIndex ? terms[termIndex] : '').weeks.map(w=>'第 '+w+' 周');
    this.setData({selected:index,termIndex,day:kept.day||0,week:Math.max(0,weeks.indexOf(kept.week)+1),filter:kept.filter||'',page:0});
    this.render();
  },
  overview() { this.rememberFilters(); this.setData({ selected: -1 }); },
  chooseTerm(e) { this.setData({ termIndex: Number(e.detail.value), day: 0, week:0, page: 0 }); this.render(); },
  chooseWeek(e) { this.setData({ week:Number(e.detail.value),page:0 }); this.render(); },
  chooseDay(e) { this.setData({ day: Number(e.detail.value), page: 0 }); this.render(); },
  search(e) { this.setData({ filter: e.detail.value, page: 0 }); this.render(); },
  move(e) { this.setData({ page: this.data.page + Number(e.currentTarget.dataset.step) }); this.render(); },
  render() {
    if (!this.report || this.data.selected < 0) return;
    const part = this.report.sections[this.data.selected], page = this.data.page;
    const terms = ['全部学期', ...(part.views || []).filter(v => v.term).map(v => v.term)];
    const term = this.data.termIndex ? terms[this.data.termIndex] : '';
    const weekNumbers = query.view(part,'',0,term).weeks;
    const weeks = ['全部教学周', ...weekNumbers.map(w=>'第 '+w+' 周')];
    const v = query.view(part, this.data.filter, (page + 1) * 25, term, this.data.day, weekNumbers[this.data.week-1]||0);
    this.setData({ title: part.title, terms, weeks, note:query.note(part),
      count:['ready','partial','empty'].includes(part.state) ? v.count : '',
      hasDays: part.id === 'timetable' && part.items.some(r => r.weekday),
      metrics: v.metrics, charts: v.charts, rows: v.rows.slice(page * 25).map((item, i) => ({
        key: page * 25 + i, title: item.title, fields:item.fields||[], detail:item.fields && item.fields.length ? '' : item.detail, highlight: item.highlight || ''
      })), more: v.more });
  },
  timetable() { this.reset(); wx.navigateTo({ url: '/pages/tt/tt' }); },
  official() { wx.setClipboardData({ data: 'http://210.34.74.77/sso.jsp' }); }
});
