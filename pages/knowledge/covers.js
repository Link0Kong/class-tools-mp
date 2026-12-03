const api=require('./api');
const identity=require('../../utils/identity');

class PlazaCovers {
  constructor(page) {
    this.page=page;this.token=identity.token();this.observers=[];
    this.visible=new Map();this.sizes=new Map();this.bytes=0;
  }
  active() {return this.page.visible && this.page.coverSession===this && identity.token()===this.token;}
  observe(item,index) {
    const key=api.coverId(item.id,item.cover);
    if(!key || !this.active() || !this.page.createIntersectionObserver)return;
    const observer=this.page.createIntersectionObserver({thresholds:[0,0.01]});
    this.observers.push(observer);
    observer.relativeToViewport().observe('#knowledge-story-'+index,entry=>{
      if(!this.active())return;
      if(entry.intersectionRatio>0) {
        if(!this.visible.has(item.id))this.visible.set(item.id,{key,version:item.version,wanted:true});
        this.drain();
      } else {
        this.visible.delete(item.id);
        if(this.current===item.id && this.task)this.task.abort();
        if(this.sizes.has(item.id)) {
          this.bytes-=this.sizes.get(item.id);this.sizes.delete(item.id);
          this.page.setData({['covers.img_'+item.id]:''});
        }
      }
    });
  }
  async drain() {
    if(this.busy)return;
    this.busy=true;
    try {
      while(this.active() && this.bytes<1024*1024) {
        const next=Array.from(this.visible.entries()).find(([,cover])=>cover.wanted);
        if(!next)break;
        const [id,cover]=next;
        this.current=id;cover.wanted=false;
        try {
          const image=await api.imageRequest(api.articlePath(id)+'/assets/'+cover.key,task=>{this.task=task;});
          if(!this.active() || this.visible.get(id)!==cover || this.bytes+image.bytes>1024*1024)continue;
          this.bytes+=image.bytes;this.sizes.set(id,image.bytes);
          this.page.setData({['covers.img_'+id]:image.url});
          if(!this.timer)this.timer=setInterval(()=>this.verify(),30000);
        } catch { /* Text remains readable when a cover is unavailable. */ }
        finally {this.current='';this.task=null;}
      }
    } finally {this.busy=false;}
  }
  async verify() {
    if(!this.active() || this.verifying)return;
    this.verifying=true;
    try {
      for(const [id,cover] of this.visible) {
        if(!this.sizes.has(id))continue;
        const result=await api.request(api.articlePath(id)+'/access');
        if(!this.active())return;
        if(result.version!==cover.version){this.page.load(false);return;}
      }
    } catch(error) {
      if(this.active()){
        if([401,403,404].includes(error.status))this.page.load(false);
        else this.page.dropCovers();
      }
    } finally {this.verifying=false;}
  }
  close() {
    clearInterval(this.timer);
    this.observers.forEach(observer=>observer.disconnect());this.observers=[];
    this.visible.clear();this.sizes.clear();this.token='';
    if(this.task)this.task.abort();
  }
}
module.exports=PlazaCovers;
