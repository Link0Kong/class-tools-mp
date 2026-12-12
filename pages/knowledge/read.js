const api = require('./api');
const reader = require('./model');
const learning = require('./vendor/runtime');
const {number} = require('./chart-model');
const identity = require('../../utils/identity');
const shareMenu = require('../../utils/share');
const files = require('./files');
const ArticleMedia = require('./media');

Page({
  data:{formats:Object.keys(learning.formats),font:32,focus:'',title:'',summary:'',byline:'',blocks:[],media:{},loading:true,error:'',bookmarked:false,canBookmark:false,busy:false,more:false},
  onLoad(opts) {
    this.target=api.ID.test(opts.block||'')?opts.block:'';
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
    files.stop(this);this.rows=[];this.views=[];
    clearTimeout(this.positionTimer);this.positionsDisabled=false;this.pendingPosition=null;
    this.visible=false; this.epoch++; this.pages=[]; this.offset=0; this.publicTitle=''; this.endSent=false;
    this.dropMedia();this.readerToken='';
    for (const t of this.timers.values()) clearInterval(t); this.timers.clear();
    this.setData({blocks:[],title:'',summary:'',byline:'',loading:true,busy:false,more:false});
  },
  onPullDownRefresh() {this.load().finally(()=>wx.stopPullDownRefresh());},
  articlePath(suffix='') {return api.articlePath(this.id)+suffix+(this.share?'?'+api.query({share:this.share}):'');},
  async load() {
    files.stop(this);clearTimeout(this.positionTimer);this.pendingPosition=null;
    const generation=++this.epoch;
    this.dropMedia();this.readerToken=identity.token();
    this.pages=[];this.offset=0;this.publicTitle='';this.endSent=false;
    for(const timer of this.timers.values()) clearInterval(timer);this.timers.clear();
    this.setData({loading:true,error:'',busy:false,title:'',summary:'',byline:'',blocks:[],more:false});
    try {
      const result=await api.request(this.articlePath());
      if (!this.visible || this.epoch!==generation) return;
      const doc=result.document;
      this.rows=learning.outline(doc.blocks);
      this.pages=this.rows.map(r=>r.block);this.groups=Object.create(null);this.views=[];
      this.setData({directory:this.rows.map((r,i)=>(i+1)+' · '+r.name),focus:'',fileExports:!!result.fileExports}); this.publicTitle=result.scope==='public' ? doc.title : '';
      this.share=result.scope==='public' && api.SHARE.test(result.share||'') ? result.share : '';
      this.version=result.version;this.revision=result.positionRevision||0;
      this.resumeId=result.positionVersion===result.version ? result.blockId : '';
      this.lastPosition=result.position ?? result.progress ?? 0;
      this.positionsDisabled=false;this.savingPosition=false;
      this.mediaSession=new ArticleMedia(this,doc,result.version);
      this.setData({title:doc.title,summary:doc.summary,byline:[doc.author,doc.category].filter(Boolean).join(' · '),
        loading:false,bookmarked:!!result.bookmarked,liked:!!result.liked,related:[],resume:this.lastPosition>0 && this.lastPosition<.99,canBookmark:!!identity.token()});
      this.nextBlocks();
      const at=this.pages.findIndex(b=>b.id===this.target);this.target='';
      if(at>=0)this.seek(at);
      if(identity.token()) {
        api.request(this.articlePath('/read'),'POST',{progress:result.progress || 0}).catch(()=>{});
        api.request('feed?'+api.query({mode:'related',article:this.id,share:this.share,limit:3})).then(r=>{
          if(this.visible && this.epoch===generation)this.setData({related:r.items});
        }).catch(()=>{});
      }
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
      const row=this.rows[this.offset];
      model.hidden=!learning.visible(row,this.groups);model.group=row.group;
      const type=row.block.type;
      if(['chart','svg','drawing','mermaid','data-table','geometry','function','interactive'].includes(type))
        model.exports=type==='data-table'?['csv']:type==='chart'?['png','svg','csv']:['chart','svg','drawing','mermaid'].includes(type)?['png','svg']:['png'];
      const size=JSON.stringify(model).length*3;
      if (i && bytes+size>500000) break;
      patch['blocks['+this.offset+']']=size>600000 ? {id:model.id,kind:'fallback',fallback:model.fallback||'请打开完整阅读器查看此组件'} : model;
      if(model.type==='lab-notebook' && identity.token())this.loadNote(this.offset,this.epoch);
      if(size<=600000 && model.parts)watch.push([this.offset,model.parts]);
      bytes+=size;this.offset++;
    }
    const media=this.mediaSession;
    patch.more=this.offset<this.pages.length;this.setData(patch,()=>{
      this.fillViewport();
      if(media && media.active())watch.forEach(([index,parts])=>media.observe(index,parts));
    });
  },
  onReachBottom() {
    if(this.data.more) {this.nextBlocks();return;}
    if(!this.endSent && this.data.title && identity.token()) {
      this.endSent=true;void this.position(1,this.pages[this.pages.length-1]?.id || '');
    }
  },
  async position(progress, blockId) {
    if (!identity.token() || !this.visible || this.positionsDisabled) return;
    if (this.savingPosition) {
      this.pendingPosition = [progress, blockId];
      return;
    }
    const epoch = this.epoch;
    this.savingPosition = true;
    try {
      const row = await api.request(this.articlePath('/read'), 'POST', {
        progress,
        blockId,
        version: this.version,
        positionRevision: this.revision,
      });
      if (epoch === this.epoch) this.revision = row.positionRevision;
    } catch (e) {
      if (epoch === this.epoch) {
        this.endSent = false;
        if (e.status === 409) {this.positionsDisabled = true;wx.showToast({title:'其他设备已更新位置，下拉刷新后再同步',icon:'none'});}
      }
    } finally {
      if (epoch === this.epoch) {
        this.savingPosition = false;
        const next = this.pendingPosition;
        this.pendingPosition = null;
        if (next) this.position(...next);
      }
    }
  },
  onPageScroll() {
    clearTimeout(this.positionTimer);
    const epoch = this.epoch;
    if (!this.visible || !this.pages.length || !identity.token()) return;
    this.positionTimer = setTimeout(() => {
      if (!this.visible || this.epoch !== epoch) return;
      wx.createSelectorQuery()
        .in(this)
        .selectAll('.block')
        .boundingClientRect((rects) => {
          if (!rects || !this.visible || this.epoch !== epoch) return;
          let i = rects.findIndex((rect) => rect.height>0 && rect.bottom > 100);
          if (i < 0) i = rects.length - 1;
          if (this.pages[i]) this.position(i / Math.max(1, this.pages.length - 1), this.pages[i].id);
        })
        .exec();
    }, 650);
  },
  resumeReading() {
    const found = this.pages.findIndex((b) => b.id === this.resumeId);
    const i = found >= 0 ? found : Math.round(this.lastPosition * Math.max(0, this.pages.length - 1));
    this.seek(i);
  },
  jump(e){this.seek(Number(e.detail.value));},
  seek(i){
    if(!this.rows[i])return;
    const epoch=this.epoch;
    learning.reveal(this.rows[i],this.groups);
    this.setData({focus:''});this.visibility();
    const expand = () => {
      if (!this.visible||epoch!==this.epoch) return;
      if (this.offset <= i && this.offset < this.pages.length) {
        this.nextBlocks();
        wx.nextTick(expand);
      } else wx.pageScrollTo({ selector: '#knowledge-block-' + i, duration: 0 });
    };
    expand();
  },
  visibility(){
    const patch={};
    for(let i=0;i<this.offset;i++)patch['blocks['+i+'].hidden']=!learning.visible(this.rows[i],this.groups);
    this.setData(patch);
    this.fillViewport();
  },
  fillViewport(){
    if(!this.visible||!this.data.more||!wx.createSelectorQuery||this.data.focus)return;
    const epoch=this.epoch;
    wx.nextTick(()=>wx.createSelectorQuery().in(this).select('.studio').boundingClientRect(r=>{
      if(this.visible&&epoch===this.epoch&&r&&r.bottom<(wx.getWindowInfo?wx.getWindowInfo().windowHeight:850)+180&&this.data.more)this.nextBlocks();
    }).exec());
  },
  group(e){const {i,g}=e.currentTarget.dataset;learning.chooseGroup(this.groups,this.pages[i],Number(g));this.visibility();},
  font(e){this.setData({font:Math.min(48,Math.max(26,this.data.font+Number(e.currentTarget.dataset.delta)))});},
  focus(e){
    const i=e.currentTarget.dataset.i;
    this.setData({focus:this.data.focus?'':this.pages[i].id},()=>wx.pageScrollTo({selector:'#knowledge-block-'+i,duration:0}));
  },
  exportArticle(e){files.start(this,learning.formats[this.data.formats[Number(e.detail.value)]]);},
  exportBlock(e){const {i,format}=e.currentTarget.dataset;files.start(this,format,this.pages[i].id);},
  cancelExport(){files.stop(this);},
  code(e){
    const {i,action}=e.currentTarget.dataset,{source,language}=this.pages[i].props;
    if(action==='copy')return wx.setClipboardData({data:source});
    const key='blocks['+i+'].';
    if(/^svg$/i.test(language)&&learning.safeGraphic(source))this.setData({[key+'preview']:reader.svgImage(source)});
    else this.setData({[key+'output']:/^(html|svg)$/i.test(language)?source.replace(/<script[\s\S]*?<\/script>/gi,'').replace(/<[^>]*>/g,''):learning.runExample(source)});
  },
  dataAction(e){
    const {i,action,n}=e.currentTarget.dataset, b=this.pages[i],old=this.data.blocks[i],view=this.views[i]||(this.views[i]={});
    view.page=action==='page'?old.table.page+Number(n):0;
    if(action==='column')view.column=Number(e.detail.value);
    if(action==='sort'){view.direction=Number(n);if(b.type==='chart')view.order=Number(n);else if(view.column==null)view.column=0;}
    if(action==='search')view.search=e.detail.value;
    if(action==='series')view['hidden'+n]=!view['hidden'+n];
    const next=old.kind==='lab'?reader.lab(b.props,old.values,!/dark/.test(this.data.themeClass||''),old.fallback,old.chart,view)
      :reader.model(b,false,old.chart,view);
    this.setData({['blocks['+i+']']:{...old,...next}});
  },
  speed(e){
    const i=e.currentTarget.dataset.i,old=this.data.blocks[i];
    const playing=this.timers.has(i);
    if(playing)this.stop(i);
    this.setData({['blocks['+i+'].speed']:old.speed===2 ? 0.5 : old.speed===0.5 ? 1 : 2});
    if(playing)this.play(e);
  },
  restart(e){const i=e.currentTarget.dataset.i;this.stop(i);this.stepAt(i,0);},
  revealAnswer(e){
    const {i,q}=e.currentTarget.dataset;
    const row=this.pages[i].props.questions[q],key='blocks['+i+'].questions['+q+']';
    this.setData({[key+'.feedback']:'答案 · '+[].concat(row.answer).join('、'),[key+'.explanation']:row.explanation||''});
  },
  relatedArticle(e) {
    const id = e.currentTarget.dataset.id;
    if (api.ID.test(id)) {
      const url='/pages/knowledge/read?id='+encodeURIComponent(id);
      wx.navigateTo({url,fail:()=>wx.redirectTo({url})});
    }
  },
  async correct() {
    const epoch = this.epoch;
    const result = await wx.showModal({
      title: '向管理员纠错',
      editable: true,
      placeholderText: '指出段落和需要更正之处',
    });
    if (!result.confirm || !result.content?.trim() || epoch !== this.epoch) return;
    try {
      await api.request(this.articlePath('/corrections'), 'POST', { text: result.content.trim() });
      wx.showToast({ title: '纠错已提交' });
    } catch (e) {
      wx.showToast({ title: e.message, icon: 'none' });
    }
  },
  async like() {
    if (this.data.busy || !identity.ensure()) return;
    const epoch = this.epoch,
      enabled = !this.data.liked;
    this.setData({ busy: true });
    try {
      await api.request(this.articlePath('/like'), 'PUT', { enabled });
      if (epoch === this.epoch) this.setData({ liked: enabled });
    } catch (e) {
      wx.showToast({ title: e.message, icon: 'none' });
    } finally {
      if (epoch === this.epoch) this.setData({ busy: false });
    }
  },
  learningAction(e) {
    const { i, key } = e.currentTarget.dataset,
      b = this.pages[i],
      model = this.data.blocks[i];
    if (!b || !model) return;
    const field = model.learning.fields.find((f) => f.key === key);
    const value = field?.options.length ? field.options[Number(e.detail.value)] : e.detail?.value;
    const state = learning.learningChange(b.type, b.props, model.state, key, value);
    this.setData({
      ['blocks[' + i + '].state']: state,
      ['blocks[' + i + '].learning']: learning.learningView(b.type, b.props, state),
    });
  },
  sourceLink(e) {
    const url=e.currentTarget.dataset.url;
    const local=/^https:\/\/tool\.furina\.fun\/(?:knowledge\/\?|#tab=knowledge&)([^#]+)/i.exec(url);
    if(local){
      const article=/(?:^|&)article=([\w-]+)(?:&|$)/.exec(local[1]);
      const share=/(?:^|&)share=([\w-]+)(?:&|$)/.exec(local[1]);
      if(article && api.ID.test(article[1])){
        const target='/pages/knowledge/read?'+api.query({id:article[1],share:share?.[1]});
        wx.navigateTo({url:target,fail:()=>wx.redirectTo({url:target})});return;
      }
    }
    wx.setClipboardData({ data:url });
  },
  notePath(i) {
    return (
      'notes/' +
      encodeURIComponent(this.id) +
      '/' +
      encodeURIComponent(this.pages[i].id) +
      (this.share ? '?' + api.query({ share: this.share }) : '')
    );
  },
  async loadNote(i, epoch, merge = false) {
    try {
      const row = await api.request(this.notePath(i));
      if (this.visible && epoch === this.epoch) {
        const k = 'blocks[' + i + '].';
        this.setData({
          [k + 'noteReady']: true,
          [k + 'noteRevision']: row.revision,
          ...(merge
            ? { [k + 'otherText']: row.text, [k + 'conflict']: false }
            : { [k + 'noteText']: row.text }),
        });
      }
    } catch (e) {
      if (this.visible && epoch === this.epoch) this.setData({ ['blocks[' + i + '].noteError']: e.message });
    }
  },
  noteInput(e) {
    this.setData({ ['blocks[' + e.currentTarget.dataset.i + '].noteText']: e.detail.value });
  },
  noteReload(e) {
    const i = e.currentTarget.dataset.i;
    return this.loadNote(i, this.epoch, !!this.data.blocks[i]?.conflict);
  },
  async noteSave(e) {
    const i = e.currentTarget.dataset.i,
      b = this.data.blocks[i],
      epoch = this.epoch,
      k = 'blocks[' + i + '].';
    if (!b.noteReady || b.noteBusy) return;
    this.setData({ [k + 'noteBusy']: true });
    try {
      const row = await api.request(this.notePath(i), 'PUT', {
        text: b.noteText,
        baseRevision: b.noteRevision,
      });
      if (epoch === this.epoch)
        this.setData({
          [k + 'noteRevision']: row.revision,
          [k + 'noteError']: '已保存',
          [k + 'otherText']: '',
        });
    } catch (err) {
      if (epoch === this.epoch)
        this.setData({ [k + 'noteError']: err.message, [k + 'conflict']: err.status === 409 });
    } finally {
      if (epoch === this.epoch) this.setData({ [k + 'noteBusy']: false });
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
    },850/(blk.speed||1)));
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
    if(meta.kind==='range'||meta.kind==='number') {
      value=number(value);
      if(value===null) return;
    }
    if(['select','radio','segment'].includes(meta.kind)) value=meta.options[Number(value)];
    const values={...model.values,[meta.key]:value};
    try {
      const graph=reader.lab(this.pages[i].props,values,!/dark/.test(this.data.themeClass||''),model.fallback,model.chart,this.views?.[i]);
      const p='blocks['+i+']';
      this.setData({[p+'.values']:values,[p+'.controls['+c+'].selected']:value,[p+'.image']:graph.image,
        [p+'.outputs']:graph.outputs,[p+'.table']:graph.table,[p+'.chart']:graph.chart});
    } catch { wx.showToast({title:'参数超出模型范围',icon:'none'}); }
  },
  reset(e) {
    const i=e.currentTarget.dataset.i,old=this.data.blocks[i];
    if(this.views)this.views[i]={};
    this.setData({['blocks['+i+']']:{...old,...reader.model(this.pages[i],/dark/.test(this.data.themeClass||''),old.chart)}});
  },
  toggleChartSeries(e) {
    const {i,s}=e.currentTarget.dataset;
    const series=this.data.blocks[i].chart?.series[Number(s)];
    if(series)this.setData({['blocks['+i+'].chart.series['+s+'].open']:series.open===false});
  },
  copy() {wx.setClipboardData({data:api.ORIGIN+'/knowledge/?'+api.query({article:this.id,share:this.share})});},
  onAddToFavorites() {return {title:this.publicTitle||this.data.title||'班级工具 · 知识文章', query:'id='+encodeURIComponent(this.id) + (this.share?'&share='+encodeURIComponent(this.share):'')};},
  onShareAppMessage() {return shareMenu.message({title:this.publicTitle||'班级工具 · 知识文章',path:'/pages/knowledge/read',query:{id:this.id,share:this.share}});},
  onShareTimeline() {return shareMenu.timeline({title:this.publicTitle||'班级工具 · 知识文章',query:{id:this.id,share:this.share}});}
});
