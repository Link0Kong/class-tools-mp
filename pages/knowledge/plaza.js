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
  data: { q: '', category:'',collection:'',tag:'', view: 'for_you', items: [], covers:{}, total: 0, loading: true, error: '', skeletons:[1,2,3,4],
    views: [{key:'for_you',label:'为你推荐'}, {key:'latest',label:'最新'}, {key:'recommended',label:'编辑精选'}, {key:'popular',label:'热门'},
      {key:'recent',label:'最近更新'}, {key:'bookmarks',label:'收藏'}, {key:'history',label:'最近阅读'}, {key:'notes',label:'实验记录'}] },
  onLoad() {
    this.generation = 0;
    this.scrollTop = 0;
    this.pendingScroll = 0;
    this.offSession=identity.onSessionChange(()=>{
      if(this.visible && this.pageToken!==identity.token()) {
        this.generation++;this.cursor=null;this.dropCovers();this.setData({items:[],total:0,noteDraft:'',resume:null,undo:null,loading:false,error:'账号已切换，请重新读取'});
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
      this.setData({items: [],noteDraft:'',resume:null,total: 0, covers: {}, loading: true, error: ''});
      this.load(false);
      return;
    }
    if (this.data.items.length) {
      this.resumeCovers();this.resumeCard();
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
  filter(e){this.setData({[e.currentTarget.dataset.field]:e.detail.value.trim()});},
  apply(){this.pendingScroll=0;this.load(false);},
  resumeCard(){
    const generation=this.generation;
    if(!this.visible||this.data.view==='notes'||this.data.view==='history')return;
    api.request('articles?view=history&limit=5').then(r=>{
      if(this.visible&&this.generation===generation)this.setData({resume:r.items.find(a=>a.progress>0&&a.progress<1)||null});
    }).catch(()=>{});
  },
  async load(append) {
    const generation = ++this.generation;
    this.pageToken=identity.token();
    if(!append)this.resumeCard();
    if(!append || !this.coverSession){this.dropCovers();this.coverSession=new PlazaCovers(this);}
    const items = append ? this.data.items : [];
    this.setData({ items, loading:true, error:'' });
    try {
      const view=this.data.view, ranked=view==='for_you',notes=view==='notes';
      const result=await api.request((notes?'notes?':ranked?'feed?':'articles?')+api.query({view,q:this.data.q,
        category:this.data.category,collection:this.data.collection,tag:this.data.tag,offset:items.length,cursor:ranked && append?this.cursor:'',limit:30}));
      if(!notes)result.items.forEach(item=>item.percent=Math.round((item.progress||0)*100));
      if(notes)result.items=result.items.map(n=>({...n,id:n.article+'~'+n.block}));
      if(ranked && this.generation===generation)this.cursor=result.nextCursor;
      if (this.visible && this.generation === generation) {
        const session=this.coverSession;
        this.setData({items:items.concat(result.items), total:ranked && !this.cursor ? items.length+result.items.length : result.total},()=>{
          if(!notes && session.active())result.items.forEach((item,index)=>session.observe(item,items.length+index));
          if(!append && this.pendingScroll){
            const y=this.pendingScroll;this.pendingScroll=0;
            wx.nextTick(()=>wx.pageScrollTo({scrollTop:y,duration:0}));
          }
        });
      }
    } catch (err) {
      if (this.visible && this.generation === generation) {
        if(err.status===409&&append){this.cursor=null;return this.load(false);}
        if(err.status===404 && this.data.view==='for_you'){this.setData({view:'latest'});return this.load(false);}
        if (err.status === 401) { identity.onAuthExpired(); return; }
        this.setData({error:err.message});
      }
    } finally {
      if (this.visible && this.generation === generation) this.setData({loading:false});
    }
  },
  async preferences() {
    const epoch = this.generation;
    try {
      const p = await api.request('preferences');
      if (epoch !== this.generation || !this.visible) return;
      const { tapIndex } = await wx.showActionSheet({
        itemList: [p.personalized ? '关闭个性化推荐' : '开启个性化推荐', '编辑关注的学科或标签'],
      });
      let body = { personalized: !p.personalized };
      if (tapIndex === 1) {
        const result = await wx.showModal({
          title: '阅读兴趣',
          editable: true,
          content: p.interests.join('、'),
          placeholderText: '用顿号分隔学科或标签',
        });
        if (!result.confirm) return;
        body = {
          interests: (result.content || '')
            .split(/[、，,]/)
            .map((s) => s.trim())
            .filter(Boolean),
        };
      }
      if (this.visible && epoch === this.generation) {
        await api.request('preferences', 'PUT', body);
        await this.load(false);
      }
    } catch (e) {
      if (!String(e.errMsg || '').includes('cancel'))
        wx.showToast({ title: e.message || '无法更新偏好', icon: 'none' });
    }
  },
  async dismiss(e) {
    const id = e.currentTarget.dataset.id,
      enabled = e.currentTarget.dataset.undo !== 'yes';
    if (!api.ID.test(id)) return;
    try {
      await api.request('articles/' + id + '/dismiss', 'PUT', { enabled });
      this.setData({ undo: enabled ? id : null });
      await this.load(false);
    } catch (e) {
      wx.showToast({ title: e.message, icon: 'none' });
    }
  },
  async editNote(e){
    const row=this.data.items[Number(e.currentTarget.dataset.i)],epoch=this.generation;
    const result=await wx.showModal({title:'编辑实验记录',content:row.text,editable:true});
    if(!result.confirm||!result.content?.trim()||epoch!==this.generation)return;
    try{
      await api.request('notes/'+row.article+'/'+row.block,'PUT',{text:result.content,baseRevision:row.revision});
      if(epoch===this.generation)this.load(false);
    }catch(err){
      if(epoch===this.generation)this.setData({noteDraft:result.content,error:err.message});
    }
  },
  async deleteNote(e) {
    const row = this.data.items[Number(e.currentTarget.dataset.i)],
      epoch = this.generation;
    const choice = await wx.showModal({ title: '删除个人实验记录？', content: '这条记录将从各端移除。' });
    if (!choice.confirm || this.generation !== epoch) return;
    try {
      await api.request('notes/' + row.article + '/' + row.block, 'PUT', {
        text: '',
        baseRevision: row.revision,
      });
      await this.load(false);
    } catch (err) {
      wx.showToast({ title: err.message, icon: 'none' });
    }
  },
  async exportNotes() {
    const epoch = this.generation;
    try {
      const { items: all } = await api.request('notes/export');
      if (this.generation !== epoch || !this.visible) return;
      const path = wx.env.USER_DATA_PATH + '/knowledge-notes-' + Date.now() + '.json',
        fs = wx.getFileSystemManager();
      fs.writeFileSync(path, JSON.stringify(all, null, 2), 'utf8');
      wx.shareFileMessage({
        filePath: path,
        fileName: '我的实验记录.json',
        complete: () => fs.unlink({ filePath: path }),
      });
    } catch (err) {
      wx.showToast({ title: err.message || '导出失败', icon: 'none' });
    }
  },
  retry() { this.load(false); },
  open(e) {
    const id = e.currentTarget.dataset.id;
    if (api.ID.test(id)) openArticle('/pages/knowledge/read?id=' + encodeURIComponent(id)+'&origin=card'+(api.ID.test(e.currentTarget.dataset.block||'')?'&block='+encodeURIComponent(e.currentTarget.dataset.block):''));
  },
  onAddToFavorites() {return {title:'班级工具 · 知识广场'};},
  onShareAppMessage() { return share.message({title:'班级工具 · 知识广场',path:'/pages/knowledge/plaza'}); }
});
