// Authenticated schedule list, verification and local export. Never writes flow.draw.
const k=require('../../utils/draw-kit');
const auth=require('../../utils/identity');
const api=require('../../utils/drawproof');
const canvas=require('../../utils/canvas');
const {qrGen}=require('../../utils/qr');
const flow=require('../../utils/flow');
const util=require('../../utils/util');
const path='/pages/drawhub/hub';
const toast=text=>wx.showToast({title:text,icon:'none'});
Page({
  data:{states:['全部','待开奖','已开奖','已取消','执行异常'],filter:0,offset:0,list:[],err:'',items:[],query:'',sort:0,
    busy:false,loading:true,showRules:false,showHash:false,focus:false,poster:'',page:1,pages:1},
  onLoad(o){
    this.mode=o.local?'local':o.id?'detail':'list';
    this.id=o.id||'';
    this.setData({mode:this.mode});
    try{this.rev=k.version(o.rev);if(this.id)k.link(this.id,this.rev);}
    catch(e){this.bad=true;this.setData({err:e.message,loading:false});return;}
    if(!auth.has()&&this.id){
      this.bad=true;
      wx.reLaunch({url:'/pages/identity/identity?drawId='+this.id+(this.rev==null?'':'&drawRev='+this.rev)});
      return;
    }
    wx.setNavigationBarTitle({title:this.mode==='list'?'预约管理':this.mode==='local'?'抽签结果':'抽签核验'});
  },
  onShow(){
    if(this.bad||!auth.ensure())return;
    if(this.owner!=null&&this.owner!==auth.revision()){wx.reLaunch({url:'/pages/index/index'});return;}
    this.owner=auth.revision();this.visible=true;
    if(this.mode==='local')this.local();
    else this.load();
  },
  onHide(){this.stop();},onUnload(){this.stop();},
  stop(){clearTimeout(this.poll);clearInterval(this.timer);this.visible=false;this.seq=(this.seq||0)+1;},
  valid(seq){return this.visible&&this.owner===auth.revision()&&seq===this.seq;},
  async load(){
    const seq=this.seq=(this.seq||0)+1;
    clearInterval(this.timer);
    const isList=this.mode==='list';
    try{
      const res=await api.schedule(isList?'list':'get',isList?{p_state:['','waiting','drawn','cancelled','error'][this.data.filter],p_offset:this.data.offset}:{p_id:this.id});
      if(!this.valid(seq))return;
      if(isList){
        this.setData({list:res.schedules.map(s=>({id:s.id,title:s.params.title,when:k.time(s.due),state:k.states[s.state],who:s.is_mine?'我发起':s.op_name})),loading:false,err:''});return;
      }
      const d=res.schedule,r=res.record,p=(r||d).params;
      if(d&&d.id!==this.id)throw Error('预约编号不一致');
      let check,error='';
      if(r)try{
        check=k.verify(r,this.rev,this.id);
        k.verifySchedule(r,d);
      }catch(e){error=e.message;check=null;}
      const status=error?'核验异常':!r?k.states[d.state]:check.reset?'已重置':check.history.length?'存在调整 · 核验通过':'核验通过';
      this.url=error?'':k.link(this.id,d?null:this.rev);
      this.result=check?{title:p.title||'随机抽签',id:r.id,at:r.at,items:check.items,total:r.pool.length,range:p.range,
        dup:p.dup,excl:p.excl,hash:r.hash,rev:check.target,due:p.due,url:k.link(this.id,d?null:check.target)}:null;
      this.setData({loading:false,status,err:error,title:p.title||'随机抽签',who:(r||d).op_name,
        recordId:this.id,source:d&&d.source||'',copies:d&&d.copies||[],canCancel:!!(d&&d.is_mine&&d.state==='waiting'),
        scheduled:!!d,due:d?k.time(d.due):'',at:r?k.time(r.at):'',created:d?k.time(d.created):'',cancelled:d&&d.cancelled?k.time(d.cancelled):'',
        total:(r||d).pool.length,count:p.count,range:p.range.join(' – '),excl:(p.excl||[]).join('、')||'无',pool:(r||d).pool.join('、'),dup:p.dup,
        tech:r?[r.algo,'种子 '+r.seed,'SHA-256 '+r.hash,'前序 '+(r.prev_hash||'无')].join('\n'):'',
        original:check?r.result.join('、'):'',history:check?check.history:[],later:check?check.later:0,
        showQr:!!this.url,timer:'',items:[],hasData:!!(this.result&&check.items.length)
      },()=>{if(this.url&&this.valid(seq))this.paintQr();});
      if(this.result)this.filterResults();
      if(!r&&d.state!=='cancelled'){
        const delta=res.now-Date.now();
        const tick=()=>{
          if(!this.valid(seq))return;
          const sec=Math.ceil((d.due-Date.now()-delta)/1000);
          this.setData({timer:d.state==='error'?'服务器正在重试':k.remaining(sec)});
        };
        tick();this.timer=setInterval(tick,1000);
        clearTimeout(this.poll);this.poll=setTimeout(()=>{if(this.valid(seq))this.load();},Math.max(3000,Math.min(15000,d.due-res.now)));
      }
    }catch(e){
      if(!this.valid(seq))return;
      this.setData({err:e.message,loading:false});
      if(!isList){clearTimeout(this.poll);this.poll=setTimeout(()=>{if(this.valid(seq))this.load();},8000);}
    }
  },
  local(){
    const st=flow.getFlow().draw||{},cfg=st.cfg||{},p=st.proof||{},ok=api.proofReady(p)&&(!st.log||!st.log.length||p.timeline==='ok');
    const numbers=st.result||[];
    if(!numbers.length){this.setData({err:'本轮已结束',loading:false});return;}
    const rev=p.event_count||0;
    this.url=ok?k.link(p.id,rev):'';
    this.result={title:cfg.title||'随机抽签',id:st.rid||util.recId('DRAW'),at:p.at||cfg.at||Date.now(),items:k.rows(numbers,api.parseNames(st.aliases||'')),
      total:(st.pool||[]).length,range:(cfg.range||'').split(/\s*–\s*/),dup:cfg.dup==='是',excl:util.parseExcl(cfg.excl||''),hash:p.hash||'',rev,url:this.url};
    this.setData({title:this.result.title,at:k.time(this.result.at),status:ok?'已存证':'未存证',loading:false,
      total:this.result.total,count:numbers.length,hasData:true,showQr:ok},()=>{if(ok)this.paintQr();});
    this.filterResults();
  },
  paintQr(){
    const url=this.url;
    wx.createSelectorQuery().in(this).select('#qr').fields({node:true}).exec(res=>{
      const node=res&&res[0]&&res[0].node;if(!node||url!==this.url)return;
      node.width=node.height=390;k.qr(node.getContext('2d'),qrGen(url),0,0,390);
    });
  },
  filterResults(){if(this.result)this.setData({items:k.select(this.result.items,this.data.query,['','asc','desc'][this.data.sort])});},
  query(e){this.setData({query:e.detail.value});this.filterResults();},
  sort(){this.setData({sort:(this.data.sort+1)%3});this.filterResults();},
  toggle(e){const key=e.currentTarget.dataset.key;this.setData({[key]:!this.data[key]});},
  filter(e){this.setData({filter:+e.detail.value,offset:0});this.load();},
  more(e){this.setData({offset:this.data.offset+Number(e.currentTarget.dataset.step)});this.load();},
  detail(e){wx.navigateTo({url:path+'?id='+e.currentTarget.dataset.id});},
  latest(){this.rev=null;this.load();},
  clone(){wx.navigateTo({url:'/pages/draw/draw?plan=1'+(this.id?'&source='+this.id:'')});},
  cancel(){
    wx.showModal({title:'取消这次预约？',content:'原二维码将保留取消记录。',success:async r=>{
      if(!r.confirm||!this.valid(this.seq))return;
      try{await api.schedule('cancel',{p_id:this.id});this.load();}catch(e){toast(e.message);}
    }});
  },
  copy(){wx.setClipboardData({data:this.data.title+'\n'+this.data.items.map(x=>x.n+' '+x.nm).join('\n')});},
  copyLink(){wx.setClipboardData({data:this.url});},
  onShareAppMessage(){
    const id=this.id||this.result&&this.result.id, rev=this.id?this.rev:this.result&&this.result.rev;
    return this.url?{title:this.data.title+' · '+this.data.status,path:path+'?id='+id+(rev==null?'':'&rev='+rev)}:{title:'随机抽签',path:'/pages/draw/draw'};
  },
  async render(i){
    const owner=this.owner;
    return canvas.exportDrawing(this,'#poster',(g,node)=>{
      if(!this.layout)this.layout=k.pages(g,this.exportData);
      k.paint(node,this.exportData,this.layout,i,qrGen);
    },()=>this.visible&&owner===auth.revision());
  },
  async preview(e){
    if(this.data.busy)return;
    const step=Number(e.currentTarget.dataset.step||0);
    if(!step){
      this.exportData=Object.assign({},this.result,{generated:Date.now(),items:k.select(this.result.items,'',['','asc','desc'][this.data.sort])});
      this.layout=null;
    }
    const index=step?this.data.page-1+step:0;
    this.setData({busy:true});
    try{
      const file=await this.render(index);
      if(this.valid(this.seq))this.setData({poster:file,page:index+1,pages:this.layout.length});
    }catch(e){toast('图片生成失败');}finally{this.setData({busy:false});}
  },
  closePreview(){this.setData({poster:''});},
  async save(e){
    if(this.data.busy)return;
    this.setData({busy:true});const all=!!e.currentTarget.dataset.all;
    try{
      for(let i=0;i<(all?this.layout.length:1);i++){
        const file=all?await this.render(i):this.data.poster;
        if(!this.valid(this.seq))return;
        const out=await canvas.saveToAlbum(file);if(!out.ok)throw Error('未保存，请检查相册权限');
      }
      toast('已保存到相册');
    }catch(err){toast(err.message);}finally{this.setData({busy:false});}
  }
});
