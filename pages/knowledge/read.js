const api = require('./api');
const reader = require('./model');
const identity = require('../../utils/identity');
const shareMenu = require('../../utils/share');
const ArticleMedia = require('./media');

Page({
  data:{title:'',summary:'',byline:'',blocks:[],media:{},loading:true,error:'',bookmarked:false,canBookmark:false,busy:false,more:false},
  onLoad(opts) {
    this.id=api.ID.test(opts.id||'') ? opts.id : '';
    this.share=api.SHARE.test(opts.share||'') ? opts.share : '';
    this.epoch=0; this.offset=0; this.pages=[]; this.timers=new Map();
    this.offIdentity=identity.onSessionChange(()=>{
      if(this.visible && identity.token()!==this.readerToken)this.deny('账号已切换，请重新读取文章');
    });
    this.onNetwork=state=>{
      if(!this.visible)return;
      if(!state.isConnected){this.dropMedia();this.networkLost=true;}
      else if(this.networkLost){this.networkLost=false;this.load();}
    };
    wx.onNetworkStatusChange(this.onNetwork);
  },
  onShow() {
    this.visible=true;
    if(!this.share && !identity.token()) {
      wx.reLaunch({url:'/pages/identity/identity?knowledgeArticle='+encodeURIComponent(this.id)});return;
    }
    shareMenu.enable();this.load();
  },
  onHide() { this.clear(); },
  onUnload() { this.clear();this.offIdentity();wx.offNetworkStatusChange(this.onNetwork); },
  dropMedia() {
    const media=this.mediaSession;
    this.mediaSession=null;
    if(media){media.close();this.setData({media:{}});}
  },
  deny(message) {
    this.clear();this.visible=true;
    this.setData({loading:false,error:message,bookmarked:false,canBookmark:false});
  },
  clear() {
    this.visible=false; this.epoch++; this.pages=[]; this.offset=0; this.publicTitle=''; this.endSent=false;
    this.dropMedia();this.readerToken='';
    for (const t of this.timers.values()) clearInterval(t); this.timers.clear();
    this.setData({blocks:[],title:'',summary:'',byline:'',loading:true,busy:false,more:false});
  },
  onPullDownRefresh() {this.load().finally(()=>wx.stopPullDownRefresh());},
  articlePath(suffix='') {return api.articlePath(this.id)+suffix+(this.share?'?'+api.query({share:this.share}):'');},
  async load() {
    const generation=++this.epoch;
    this.dropMedia();this.readerToken=identity.token();
    this.pages=[];this.offset=0;this.publicTitle='';this.endSent=false;
    for(const timer of this.timers.values()) clearInterval(timer);this.timers.clear();
    this.setData({loading:true,error:'',busy:false,title:'',summary:'',byline:'',blocks:[],more:false});
    try {
      const result=await api.request(this.articlePath());
      if (!this.visible || this.epoch!==generation) return;
      const doc=result.document;
      this.pages=reader.flatten(doc.blocks); this.publicTitle=result.scope==='public' ? doc.title : '';
      this.share=result.scope==='public' && api.SHARE.test(result.share||'') ? result.share : '';
      this.mediaSession=new ArticleMedia(this,doc,result.version);
      this.setData({title:doc.title,summary:doc.summary,byline:[doc.author,doc.category].filter(Boolean).join(' · '),
        loading:false,bookmarked:!!result.bookmarked,canBookmark:!!identity.token()});
      this.nextBlocks();
      if(identity.token()) api.request(this.articlePath('/read'),'POST',{progress:0}).catch(()=>{});
    } catch(err) {
      if (this.visible && this.epoch===generation) {
        if (err.status === 401) { identity.onAuthExpired(); return; }
        this.setData({loading:false,error:err.message});
      }
    }
  },
  nextBlocks() {
    const patch={}, watch=[];
    let bytes=0;
    for(let i=0;this.offset<this.pages.length && i<6;i++){
      const model=reader.model(this.pages[this.offset],/dark/.test(this.data.themeClass||''));
      const size=JSON.stringify(model).length*3;
      if (i && bytes+size>500000) break;
      patch['blocks['+this.offset+']']=size>600000 ? {id:model.id,kind:'fallback',fallback:model.fallback||'请打开完整阅读器查看此组件'} : model;
      if(size<=600000 && model.parts)watch.push([this.offset,model.parts]);
      bytes+=size;this.offset++;
    }
    const media=this.mediaSession;
    patch.more=this.offset<this.pages.length;this.setData(patch,()=>{
      if(media && media.active())watch.forEach(([index,parts])=>media.observe(index,parts));
    });
  },
  onReachBottom() {
    if(this.data.more) {this.nextBlocks();return;}
    if(!this.endSent && this.data.title && identity.token()) {
      this.endSent=true;api.request(this.articlePath('/read'),'POST',{progress:1}).catch(()=>{this.endSent=false;});
    }
  },
  async bookmark() {
    if(this.data.busy||!identity.ensure())return;
    const epoch=this.epoch, enabled=!this.data.bookmarked;this.setData({busy:true});
    try { wx.vibrateShort({type:'light'}); } catch (_) {}
    try {
      await api.request(this.articlePath('/bookmark'),'PUT',{enabled});
      if(this.visible && this.epoch===epoch)this.setData({bookmarked:enabled});
    } catch(e) {if(this.visible && this.epoch===epoch) {
      if(e.status===401){identity.onAuthExpired();return;}
      if([403,404].includes(e.status))this.deny(e.message);
      else wx.showToast({title:e.message,icon:'none'});
    }}
    finally {if(this.visible && this.epoch===epoch)this.setData({busy:false});}
  },
  stepAt(i,n) {
    const steps=this.pages[i].props.steps;
    n=Math.max(0,Math.min(steps.length-1,n));
    const result=reader.sequenceStep(steps[n]);
    this.setData({['blocks['+i+'].stepIndex']:n,['blocks['+i+'].step']:result});
  },
  step(e) {
    const {i,delta}=e.currentTarget.dataset;
    this.stop(i);this.stepAt(i,this.data.blocks[i].stepIndex+Number(delta));
  },
  stop(i) {
    clearInterval(this.timers.get(i));this.timers.delete(i);this.setData({['blocks['+i+'].playing']:false});
  },
  play(e) {
    const i=e.currentTarget.dataset.i, blk=this.data.blocks[i];
    if(this.timers.has(i)){this.stop(i);return;}
    if (blk.stepIndex===blk.count-1)this.stepAt(i,0);
    this.setData({['blocks['+i+'].playing']:true});
    this.timers.set(i,setInterval(()=>{
      if(!this.visible){this.stop(i);return;}
      const block=this.data.blocks[i];
      if(block.stepIndex+1>=block.count){this.stop(i);return;}
      this.stepAt(i,block.stepIndex+1);
    },850));
  },
  answer(e) {
    const {i,q}=e.currentTarget.dataset;
    this.setData({['blocks['+i+'].questions['+q+'].selection']:e.detail.value,['blocks['+i+'].questions['+q+'].feedback']:''});
  },
  grade(e) {
    const {i,q}=e.currentTarget.dataset;
    const question=this.pages[i].props.questions[q], key='blocks['+i+'].questions['+q+']';
    const valid=reader.correct(question,this.data.blocks[i].questions[q].selection);
    this.setData({[key+'.feedback']:valid?'回答正确':'请再试一次',[key+'.explanation']:question.explanation||''});
  },
  hint(e) {
    const {i,q}=e.currentTarget.dataset;
    const v=this.data.blocks[i].questions[q];
    this.setData({['blocks['+i+'].questions['+q+'].hint']:Math.min(v.hints.length,v.hint+1)});
  },
  change(e) {
    const {i,c}=e.currentTarget.dataset, model=this.data.blocks[i], meta=model.controls[c];
    let value=e.detail.value;
    if(meta.kind==='range'||meta.kind==='number') value=Number(value);
    if(['select','radio','segment'].includes(meta.kind)) value=meta.options[Number(value)];
    const values={...model.values,[meta.key]:value};
    try {
      const graph=reader.lab(this.pages[i].props,values,!/dark/.test(this.data.themeClass||''));
      const p='blocks['+i+']';
      this.setData({[p+'.values']:values,[p+'.controls['+c+'].selected']:value,[p+'.image']:graph.image,
        [p+'.outputs']:graph.outputs,[p+'.table']:graph.table,[p+'.series']:graph.series});
    } catch { wx.showToast({title:'参数超出模型范围',icon:'none'}); }
  },
  reset(e) {const i=e.currentTarget.dataset.i;this.setData({['blocks['+i+']']:reader.model(this.pages[i],/dark/.test(this.data.themeClass||''))});},
  toggleChartSeries(e) {
    const {i,s}=e.currentTarget.dataset;
    const series=this.data.blocks[i].series[Number(s)];
    if(series)this.setData({['blocks['+i+'].series['+s+'].open']:series.open===false});
  },
  copy() {wx.setClipboardData({data:api.ORIGIN+'/knowledge/?'+api.query({article:this.id,share:this.share})});},
  onAddToFavorites() {return {title:this.publicTitle||this.data.title||'班级工具 · 知识文章', query:'id='+encodeURIComponent(this.id) + (this.share?'&share='+encodeURIComponent(this.share):'')};},
  onShareAppMessage() {return shareMenu.message({title:this.publicTitle||'班级工具 · 知识文章',path:'/pages/knowledge/read',query:{id:this.id,share:this.share}});},
  onShareTimeline() {return shareMenu.timeline({title:this.publicTitle||'班级工具 · 知识文章',query:{id:this.id,share:this.share}});}
});
