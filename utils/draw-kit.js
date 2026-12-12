// Five-client draw protocol and poster layout. No account information or transport.
(function(root, factory) {
  const kit = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = kit;
  else root.DrawKit = kit;
})(this, function() {
  'use strict';
  const states = {waiting:'待开奖', drawn:'已开奖', cancelled:'已取消', error:'执行异常'};
  function title(value) {
    const v = String(value || '').trim() || '随机抽签';
    if (/[\x00-\x1f\x7f]/.test(v) || Array.from(v).length > 40) throw Error('抽签名称限 40 字且不能换行');
    return v;
  }
  function time(ms) {return new Date(Number(ms)+28800000).toISOString().slice(0,19).replace('T',' ');}
  function due(date,clock) {
    const value=Date.parse(date+'T'+clock+':00+08:00');
    if(!Number.isFinite(value)||time(value).slice(0,16)!==date+' '+clock) throw Error('请填写有效的北京时间');
    return value;
  }
  function remaining(sec) {
    if(sec<=0) return '正在等待服务器开奖…';
    return (sec>=86400?Math.floor(sec/86400)+' 天 ':'')+[Math.floor(sec/3600)%24,Math.floor(sec/60)%60,sec%60].map(x=>('0'+x).slice(-2)).join(':');
  }
  function link(id,rev) {
    if(!/^d[a-z0-9]{8,31}$/.test(id)) throw Error('存证编号无效');
    return 'https://tool.furina.fun/l/draw/'+id+(rev==null?'':'?rev='+version(rev));
  }
  function version(x) {
    if(x==null) return null;
    if(!/^(0|[1-9]\d{0,8})$/.test(String(x))) throw Error('结果版本无效');
    return Number(x);
  }
  function labelsOf(labels) {
    const map={};
    (labels||[]).forEach(x=>{map[x.n]=x.nm;});
    return map;
  }
  function mapping(text) {
    const result={}; let next=1;
    for (const line of String(text||'').split(/\r?\n/)) {
      const s=line.trim(); if(!s) continue;
      const match=s.match(/^(\d{1,5})(?:\s+|[.,，:：、=\-]\s*)(.+)$/);
      const n=match?Number(match[1]):next, nm=(match?match[2]:s).trim();
      if(n>99999||!nm||Array.from(nm).length>40) throw Error('每个名称请填写 1 到 40 个字');
      result[n]=nm; next=Math.max(next,n+1);
    }
    if(Object.keys(result).length>300)throw Error('最多可给 300 个号码起名');
    return Object.keys(result).map(n=>({n:+n,nm:result[n]}));
  }
  function nameExample(numbers) {
    return numbers.slice(0,3).map((n,i)=>n+' '+['星河组','海洋组','森林组'][i]).join('\n');
  }
  function namePreview(text,labels,eligible) {
    const lines=String(text||'').split(/\r?\n/).filter(s=>s.trim()).length;
    const active=labels.filter(x=>eligible(x.n)),missing=labels.length-active.length,notes=[];
    if(missing)notes.push(missing+' 个号码不参与本次抽签');
    if(lines>labels.length)notes.push('请检查重复或无效的号码，同一号码只保留最后一行');
    return {count:labels.length,used:active.length,note:notes.join('。'),
      samples:(active.length?active:labels).slice(0,3).map(x=>x.n+' → '+x.nm)};
  }
  function rows(numbers,labels) {
    const map=labelsOf(labels);
    return numbers.map(n=>({n,nm:map[n]||''}));
  }
  function select(items,query,sort) {
    const key=String(query||'').trim().toLowerCase();
    const list=items.filter(x=>!key||String(x.n).includes(key)||x.nm.toLowerCase().includes(key));
    return sort==='asc'||sort==='desc'?list.sort((a,b)=>sort==='asc'?a.n-b.n:b.n-a.n):list;
  }
  function replay(seed,pool,count,dup) {
    const p=pool.slice(); let s=parseInt(seed.slice(0,8),16)>>>0;
    function random(m) {
      s=(s+0x6D2B79F5)>>>0;
      let t=Math.imul(s^(s>>>15),s|1)>>>0;
      t=(t^((t+Math.imul(t^(t>>>7),t|61))>>>0))>>>0;
      return Math.floor(((t^(t>>>14))>>>0)/4294967296*m);
    }
    if(dup) return Array.from({length:count},()=>p[random(p.length)]);
    for(let j=p.length-1;j>0;j--) {const r=random(j+1); [p[r],p[j]]=[p[j],p[r]];}
    return p.slice(0,count);
  }
  // Synchronous SHA-256 for mini-program and local WebViews without SubtleCrypto.
  const K=[],H=[];
  for(let p=2;K.length<64;p++){
    let prime=true;
    for(let f=2;f*f<=p;f++) if(p%f===0){prime=false;break;}
    if(prime){K.push((Math.pow(p,1/3)*4294967296)|0);if(H.length<8)H.push((Math.sqrt(p)*4294967296)|0);}
  }
  function sha(text){
    const bytes=encodeURIComponent(text).replace(/%([A-F0-9]{2})/g,(_,v)=>String.fromCharCode(parseInt(v,16)));
    const words=[],h=H.slice(),len=bytes.length,rot=(x,n)=>(x>>>n)|(x<<(32-n));
    for(let i=0;i<len;i++) words[i>>2]|=bytes.charCodeAt(i)<<(24-8*(i%4));
    words[len>>2]|=128<<(24-8*(len%4)); words[(((len+8)>>6)+1)*16-1]=len*8;
    for(let b=0;b<words.length;b+=16){
      const w=[];let [a,c,d,e,f,g,j,k]=h;
      for(let i=0;i<64;i++){
        const x=w[i-15],y=w[i-2];
        w[i]=i<16?words[b+i]|0:(w[i-16]+(rot(x,7)^rot(x,18)^(x>>>3))+w[i-7]+(rot(y,17)^rot(y,19)^(y>>>10)))|0;
        const t=k+(rot(f,6)^rot(f,11)^rot(f,25))+((f&g)^(~f&j))+K[i]+w[i];
        const u=(rot(a,2)^rot(a,13)^rot(a,22))+((a&c)^(a&d)^(c&d));
        k=j;j=g;g=f;f=(e+t)|0;e=d;d=c;c=a;a=(t+u)|0;
      }
      [a,c,d,e,f,g,j,k].forEach((v,i)=>{h[i]=(h[i]+v)|0;});
    }
    return h.map(v=>('00000000'+(v>>>0).toString(16)).slice(-8)).join('');
  }
  function same(a,b) {
    if(a===b)return true;
    if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
    return Object.keys(a).length===Object.keys(b).length && Object.keys(a).every(k=>same(a[k],b[k]));
  }
  function verify(r,rev,id) {
    const events=r.events||[], target=rev==null?events.length:version(rev);
    const parts=String(r.canon||'').split('\n');
    if(target>events.length)throw Error('没有对应版本的结果');
    if(r.id!==id || r.algo!=='draw-v1'||parts.length!==12||!same(parts.slice(0,8),['v1',id,String(r.at),r.day,String(r.seq_day),r.algo,r.seed,r.prev_hash])||
      !same(parts.slice(8).map(x=>JSON.parse(x)),[r.params,r.pool,r.result,r.labels])||sha(r.canon)!==r.hash)throw Error('存证内容与哈希不一致');
    if(!(r.params.count>0&&r.params.count<=1000&&r.pool.length>0&&r.pool.length<=1000)||
      !same(replay(r.seed,r.pool,r.params.count,r.params.dup),r.result))throw Error('原始结果复算不一致');
    if(events.length!==r.event_count||(r.params.due && events.length))throw Error('调整记录不完整');
    let prev=r.hash, active=r.result.slice(), chosen=active.slice(), reset=false;
    const history=[], removed=[];
    events.forEach((ev,i)=>{
      const canon=['e1',id,i+1,ev.kind,ev.n,ev.added,ev.note||'',ev.at,prev].join('\n');
      if(reset||ev.seq!==i+1||ev.prev_hash!==prev||sha(canon)!==ev.hash)throw Error('第 '+(i+1)+' 条调整核验失败');
      prev=ev.hash;
      let msg='';
      if(ev.kind==='reset'){active=[];reset=true;msg='重置本轮';}
      else if(ev.kind==='sort')msg='调整显示顺序';
      else {
        if(ev.kind==='remove'){
          const pos=active.indexOf(ev.n);if(pos<0)throw Error('剔除号码不一致');
          active.splice(pos,1);removed.push(ev.n);msg='剔除 '+ev.n;
        }else if(ev.kind!=='refill'||ev.added==null)throw Error('调整记录无效');
        if(ev.added!=null){
          if(!r.pool.includes(ev.added)||(!r.params.dup&&active.includes(ev.added))||!removed.length)throw Error('补抽号码不一致');
          const pos=removed.indexOf(ev.n);removed.splice(pos<0?0:pos,1);
          active.push(ev.added);msg+=(msg?' → ':'')+'补抽 '+ev.added;
        }
      }
      if(target===i+1)chosen=active.slice();
      history.push(time(ev.at)+'  '+msg);
    });
    return {items:rows(chosen,r.labels),history,target,later:events.length-target,reset,latest:rows(active,r.labels)};
  }
  function verifySchedule(r,d) {
    if(!d&&!r.params.due)return;
    if(!d||d.state!=='drawn'||r.at<d.due||r.params.due!==d.due||
      !same(r.params,Object.assign({},d.params,{source:d.source,scheduledAt:d.created}))||
      !same(r.pool,d.pool)||!same(r.labels,d.labels.filter(x=>r.result.includes(x.n)).sort((a,b)=>a.n-b.n)))
      throw Error('预约配置与存证不一致');
  }
  function qr(g,matrix,x,y,size) {
    const n=matrix.n,unit=Math.floor(size/(n+8)),off=Math.floor((size-n*unit)/2);
    g.fillStyle='#fff';g.fillRect(x,y,size,size);g.fillStyle='#102c30';
    matrix.m.forEach((row,j)=>row.forEach((v,i)=>{if(v)g.fillRect(x+off+i*unit,y+off+j*unit,unit,unit);}));
  }
  function font(g,size,bold){g.font=(bold?'bold ':'')+size+'px sans-serif';}
  function wrap(g,str,width) {
    const out=[];let line='';
    for(const ch of Array.from(String(str))) {
      if(line&&g.measureText(line+ch).width>width){out.push(line);line='';}
      line+=ch;
    }
    if(line)out.push(line);return out;
  }
  // Measure at the actual output pixel width. Each row remains intact across pages.
  function pages(g,data) {
    font(g,54,true);
    const heading=wrap(g,title(data.title),940), top=216+heading.length*68;
    const columns=data.items.length<=6?Math.min(3,data.items.length||1):data.items.some(x=>x.nm)?4:6;
    const width=(952-(columns-1)*14)/columns, list=[];
    let y=top,page;
    font(g,27,false);
    for(let i=0;i<data.items.length;i+=columns){
      const cells=data.items.slice(i,i+columns).map(x=>({n:x.n,lines:wrap(g,x.nm||'',width-22)}));
      const size=data.items.length<=3?112:columns<=3?80:columns===4?48:40;
      const content=size+58+Math.max(...cells.map(x=>x.lines.length))*37;
      const height=Math.max(content,data.items.length<=3?430:data.items.length<=6?243:0);
      if(!page||y+height>1530){page={heading,top,rows:[],width,size};list.push(page);y=top;}
      page.rows.push({cells,height,y}); y+=height+14; page.height=Math.max(1200,y+380);
    }
    return list;
  }
  function paint(canvas,data,list,index,gen) {
    const page=list[index],h=page.height,w=1080;
    canvas.width=w;canvas.height=h;
    const g=canvas.getContext('2d'),ink='#173337',teal='#086654',muted='#506b70';
    function box(x,y,a,b,c,r){
      g.fillStyle=c;if(!r){g.fillRect(x,y,a,b);return;}
      g.beginPath();g.moveTo(x+r,y);g.arcTo(x+a,y,x+a,y+b,r);g.arcTo(x+a,y+b,x,y+b,r);
      g.arcTo(x,y+b,x,y,r);g.arcTo(x,y,x+a,y,r);g.closePath();g.fill();
    }
    function text(v,x,y,size,c,b,align){
      font(g,size,b);g.fillStyle=c;g.textAlign=align||'left';g.textBaseline='middle';g.fillText(String(v),x,y);
    }
    box(0,0,w,h,'#e5f1ef');box(28,28,w-56,h-56,'#fff',38);
    box(66,74,16,32,teal,6);text('枫丹工具箱    /    抽签结果',99,90,28,teal,true);
    text((index+1)+'  /  '+list.length,1014,90,28,muted,true,'right');
    page.heading.forEach((s,i)=>text(s,540,174+i*68,54,ink,true,'center'));
    text(time(data.at)+'   ·   参与 '+data.total+'   ·   抽中 '+data.items.length,540,page.top-48,30,muted,false,'center');
    page.rows.forEach(row=>row.cells.forEach((cell,i)=>{
      const x=64+i*(page.width+14);
      box(x,row.y,page.width,row.height,'#eef7f4',22);
      const textTop=row.y+(row.height-page.size-cell.lines.length*37)/2;
      text(cell.n,x+page.width/2,textTop+page.size/2,page.size,teal,true,'center');
      cell.lines.forEach((s,j)=>text(s,x+page.width/2,textTop+page.size+20+j*37,27,ink,false,'center'));
    }));
    for(let y=page.top+36;y<h-350;y+=235)for(let x=94;x<1000;x+=356){
      g.save();g.translate(x,y+44);g.rotate(-.32);text('tool.furina.fun',0,0,22,'rgba(30,85,77,.065)');g.restore();
    }
    const base=h-334;
    box(66,base,948,2,'#dceae6');
    text((data.due?'定时抽签':'即时抽签')+'   ·   '+(data.dup?'允许重复':'不重复')+'   ·   '+(data.url?'已存证':'未存证'),70,base+51,32,data.url?teal:'#a54b2d',true);
    text('范围 '+data.range.join(' – ')+'   ·   排除 '+(data.excl||[]).length+' 项'+(data.rev?'   ·   调整 '+data.rev+' 次':''),70,base+103,26,muted);
    text(data.url?'扫码核对完整结果和规则 · 需登录班级':'仅供本机参考，无法扫码核验',70,base+151,28,ink,true);
    text('编号  '+data.id,70,base+197,23,muted);
    if(data.url){text('SHA-256  '+data.hash.slice(0,16),70,base+234,22,muted);qr(g,gen(data.url),764,base+7,258);}
    text('tool.furina.fun',70,h-64,22,teal,true);
    text('生成于 '+time(data.generated)+'  北京时间',1010,h-64,22,muted,false,'right');
    return canvas;
  }
  function file(data,i) {
    return '抽签_'+title(data.title).replace(/[\\/:*?"<>|]/g,'_')+'_'+time(data.generated).replace(/\D/g,'')+'_'+String(i+1).padStart(3,'0')+'.png';
  }
  return {title,time,due,remaining,states,link,version,mapping,nameExample,namePreview,labelsOf,rows,select,verify,verifySchedule,sha,qr,pages,paint,file,replay};
});
