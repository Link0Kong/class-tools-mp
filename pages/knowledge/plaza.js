const api = require('./api');
const identity = require('../../utils/identity');
const share = require('../../utils/share');
const PlazaCovers = require('./covers');

Page({
  data: { q: '', view: 'latest', items: [], covers:{}, total: 0, loading: true, error: '',
    views: [{key:'latest',label:'最新'}, {key:'recommended',label:'推荐'}, {key:'popular',label:'热门'},
      {key:'bookmarks',label:'收藏'}, {key:'history',label:'最近阅读'}] },
  onLoad() {
    this.generation = 0;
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
  onShow() { this.visible = true; if (identity.ensure()) { share.enable(); this.load(false); } },
  onHide() { this.visible = false; clearTimeout(this.searchTimer); this.generation++;this.dropCovers();this.setData({items:[],total:0}); },
  onUnload() {this.onHide();this.offSession();wx.offNetworkStatusChange(this.onNetwork);},
  dropCovers() {if(this.coverSession)this.coverSession.close();this.coverSession=null;this.setData({covers:{}});},
  onPullDownRefresh() { this.load(false).finally(() => wx.stopPullDownRefresh()); },
  onReachBottom() { if (!this.data.loading && this.data.items.length < this.data.total) this.load(true); },
  search(e) {
    this.dropCovers();this.setData({ q: e.detail.value, items: [], total: 0 });
    this.generation++; clearTimeout(this.searchTimer); this.searchTimer = setTimeout(() => this.load(false), 250);
  },
  choose(e) { this.setData({view:e.currentTarget.dataset.key}); this.load(false); },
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
        });
      }
    } catch (err) {
      if (this.visible && this.generation === generation) this.setData({error:err.message});
    } finally {
      if (this.visible && this.generation === generation) this.setData({loading:false});
    }
  },
  retry() { this.load(false); },
  open(e) {
    const id = e.currentTarget.dataset.id;
    if (api.ID.test(id)) wx.navigateTo({url:'/pages/knowledge/read?id=' + encodeURIComponent(id)});
  },
  onShareAppMessage() { return share.message({title:'班级工具 · 知识广场',path:'/pages/knowledge/plaza'}); }
});
