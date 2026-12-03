const api=require('./api');
const identity=require('../../utils/identity');

// One reader, one visible release and one account. The native image component only receives bytes.
class ArticleMedia {
  constructor(page,document,version) {
    this.page=page;
    this.version=version;
    this.token=identity.token();
    this.allowed=new Map((document.assets||[]).map(item=>typeof item==='string'?[item,0]:[item.id,Number(item.size)||0]));
    this.seen=new Set();
    this.observers=new Set();
    this.queue=[];
    this.bytes=0;
  }
  active() {
    return this.page.visible && this.page.mediaSession===this && this.token===identity.token();
  }
  observe(index,parts) {
    const ids=parts.flatMap(part=>(part.refs||[]).map(ref=>ref.id)).filter(id=>this.allowed.has(id));
    if(!ids.length || !this.active())return;
    const enqueue=()=>{
      if(!this.active())return;
      for(const id of ids) {
        if(this.seen.has(id) || this.seen.size>=64 || this.allowed.get(id)>api.MAX_IMAGE_BYTES)continue;
        this.seen.add(id);this.queue.push(id);
      }
      this.drain();
    };
    if(!this.page.createIntersectionObserver){enqueue();return;}
    const observer=this.page.createIntersectionObserver({thresholds:[0,0.01]});
    this.observers.add(observer);
    observer.relativeToViewport({bottom:200}).observe('#knowledge-block-'+index,entry=>{
      if(entry.intersectionRatio<=0)return;
      observer.disconnect();this.observers.delete(observer);enqueue();
    });
  }
  async drain() {
    if(this.busy)return;
    this.busy=true;
    try {
      while(this.active() && this.queue.length && this.bytes<1024*1024) {
        const id=this.queue.shift();
        try {
          const image=await api.imageRequest(this.page.articlePath('/assets/'+encodeURIComponent(id)),task=>{this.task=task;});
          if(!this.active() || this.bytes+image.bytes>1024*1024)continue;
          this.bytes+=image.bytes;
          this.page.setData({['media.img_'+id]:image.url});
          if(!this.timer)this.timer=setInterval(()=>this.verify(),30000);
        } catch(error) {
          if(this.active() && [401,403,404].includes(error.status))await this.verify();
        } finally {this.task=null;}
      }
    } finally {this.busy=false;}
  }
  async verify() {
    if(!this.active() || this.verifying)return;
    this.verifying=true;
    try {
      const result=await api.request(this.page.articlePath('/access'));
      if(this.active() && result.version!==this.version)this.page.load();
    } catch(error) {
      if(!this.active())return;
      if([401,403,404].includes(error.status))this.page.deny(error.message);
      else this.page.dropMedia();
    } finally {this.verifying=false;}
  }
  close() {
    if(this.task)this.task.abort();
    clearInterval(this.timer);
    this.observers.forEach(observer=>observer.disconnect());
    this.observers.clear();this.queue=[];this.seen.clear();this.allowed.clear();this.token='';
  }
}
module.exports=ArticleMedia;
