const api = require('./api');
const identity = require('../../utils/identity');
const share = require('../../utils/share');
const PlazaCovers = require('./covers');

function openArticle(url) {
  wx.navigateTo({
    url,
    fail(err) {
      const message = String((err && err.errMsg) || '');
      if (/limit|exceed|10 page|page limit/i.test(message)) {
        wx.redirectTo({
          url,
          fail() { wx.showToast({ title: '页面打开失败，请重试', icon: 'none' }); }
        });
        return;
      }
      wx.showToast({ title: '页面打开失败，请检查网络后重试', icon: 'none' });
    }
  });
}

Page({
  data: { q: '', view: 'latest', items: [], covers:{}, total: 0, loading: true, error: '', skeletons:[1,2,3,4],
    views: [{key:'latest',label:'最新'}, {key:'recommended',label:'推荐'}, {key:'popular',label:'热门'},
      {key:'bookmarks',label:'收藏'}, {key:'history',label:'最近阅读'}] },
  onLoad() {
    this.generation = 0;
    this.scrollTop = 0;
    this.pendingScroll = 0;
    this.offSession=identity.onSessionChange(()=>{
      if(this.visible && this.pageToken!==identity.token()) {
        this.generation++;this.dropCovers();this.setData({items:[],total:0,loading:false,error:'账号已切换，请重新读取'});
      }
    });
    this.onNetwork=state=>{
      if(!this.visible)return;
      if(!state.isConnected)this.dropCovers();
      else if(!this.coverSession)this.load(false);
    };
    wx.onNetworkStatusChange(this.onNetwork);
  },
  onShow() {
    this.visible = true;
    if (!identity.ensure()) return;
    share.enable();
    if (this.pageToken && this.pageToken !== identity.token()) {
      this.pageToken = identity.token();
      this.pendingScroll = 0;
      this.dropCovers();
      this.setData({items: [], total: 0, covers: {}, loading: true, error: ''});
      this.load(false);
      return;
    }
    if (this.data.items.length) {
      this.resumeCovers();
      if (this.pendingScroll) {
        const y = this.pendingScroll;
        this.pendingScroll = 0;
        wx.nextTick(() => wx.pageScrollTo({ scrollTop: y, duration: 0 }));
      }
      return;
    }
    this.load(false);
  },
  onHide() {
    this.pendingScroll = this.scrollTop || 0;
    this.visible = false;
    clearTimeout(this.searchTimer);
    this.generation++;
    this.dropCovers();
  },
  onUnload() {this.onHide();this.offSession();wx.offNetworkStatusChange(this.onNetwork);},
  onPageScroll(e) { this.scrollTop = e.scrollTop; },
  dropCovers() {if(this.coverSession)this.coverSession.close();this.coverSession=null;this.setData({covers:{}});},
  resumeCovers() {
    if (!this.coverSession) this.coverSession = new PlazaCovers(this);
    this.data.items.forEach((item, index) => this.coverSession.observe(item, index));
  },
  onPullDownRefresh() { this.pendingScroll = 0; this.scrollTop = 0; this.load(false).finally(() => wx.stopPullDownRefresh()); },
  onReachBottom() { if (!this.data.loading && this.data.items.length < this.data.total) this.load(true); },
  search(e) {
    this.dropCovers();this.pendingScroll=0;this.scrollTop=0;this.setData({ q: e.detail.value, items: [], total: 0 });
    this.generation++; clearTimeout(this.searchTimer); this.searchTimer = setTimeout(() => this.load(false), 250);
  },
  choose(e) { this.pendingScroll=0;this.scrollTop=0;this.setData({view:e.currentTarget.dataset.key}); this.load(false); },
  async load(append) {
    const generation = ++this.generation;
    this.pageToken=identity.token();
    if(!append || !this.coverSession){this.dropCovers();this.coverSession=new PlazaCovers(this);}
    const items = append ? this.data.items : [];
    this.setData({ items, loading:true, error:'' });
    try {
      const result = await api.request('articles?' + api.query({view:this.data.view, q:this.data.q, offset:items.length, limit:30}));
      if (this.visible && this.generation === generation) {
        const session=this.coverSession;
        this.setData({items:items.concat(result.items), total:result.total},()=>{
          if(session.active())result.items.forEach((item,index)=>session.observe(item,items.length+index));
          if(!append && this.pendingScroll){
            const y=this.pendingScroll;this.pendingScroll=0;
            wx.nextTick(()=>wx.pageScrollTo({scrollTop:y,duration:0}));
          }
        });
      }
    } catch (err) {
      if (this.visible && this.generation === generation) {
        if (err.status === 401) { identity.onAuthExpired(); return; }
        this.setData({error:err.message});
      }
    } finally {
      if (this.visible && this.generation === generation) this.setData({loading:false});
    }
  },
  retry() { this.load(false); },
  open(e) {
    const id = e.currentTarget.dataset.id;
    if (api.ID.test(id)) openArticle('/pages/knowledge/read?id=' + encodeURIComponent(id));
  },
  onAddToFavorites() {return {title:'班级工具 · 知识广场'};},
  onShareAppMessage() { return share.message({title:'班级工具 · 知识广场',path:'/pages/knowledge/plaza'}); }
});
