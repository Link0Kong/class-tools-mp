// The WeChat rich-text engine lacks the browser table positioning used by KaTeX fractions.
// Adapt a bounded subset of KaTeX's public, generated MathML into an SVG image.
// This accepts only KaTeX output, never imported HTML/XML.
const xml = text => String(text).replace(/[<>&"']/g,ch=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'})[ch]);
const decode = text => text.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[\da-f]+);/gi,(all,code)=>{
  if(code[0]==='#')return String.fromCodePoint(code[1]==='x'?parseInt(code.slice(2),16):Number(code.slice(1)));
  return {lt:'<',gt:'>',amp:'&',quot:'"',apos:"'"}[code];
});
function tree(markup) {
  const root={name:'mrow',kids:[]}, stack=[root];
  const semantics=/<semantics>([\s\S]*?)<annotation[\s>]/.exec(markup);
  if(!semantics || semantics[1].length>16000)throw Error('公式过长');
  for(const part of semantics[1].match(/<[^>]+>|[^<]+/g)||[]) {
    if(part.startsWith('</')){stack.pop();continue;}
    const parent=stack[stack.length-1];
    if(!part.startsWith('<')){parent.text=(parent.text||'')+decode(part);continue;}
    const name=/^<([a-z]+)/.exec(part)[1];
    const node={name,kids:[],attrs:part};parent.kids.push(node);
    if(!part.endsWith('/>'))stack.push(node);
    if(stack.length>24)throw Error('公式嵌套过深');
  }
  return root;
}
const move=(shape,x,y)=>'<g transform="translate('+x.toFixed(2)+' '+y.toFixed(2)+')">'+shape+'</g>';
// Older WeChat engines reject Unicode property escapes while parsing a regex literal.
let unicodeLetter;
try { unicodeLetter = new RegExp('^\\p{L}$', 'u'); } catch (_) { /* Use casing for common math variables. */ }
const isLetter = text => unicodeLetter ? unicodeLetter.test(text) :
  [...text].length === 1 && text.toLowerCase() !== text.toUpperCase();
function box(node,size) {
  if(['mi','mn','mo','mtext','ms'].includes(node.name)) {
    const text=node.text||'', pad=node.name==='mo'?size*.13:0;
    const width=[...text].reduce((w,c)=>w+size*(/[\x20-\x7f]/.test(c)?(/[il.,()]/.test(c)?.34:.57):.9),0)+pad*2;
    const italic=node.name==='mi' && isLetter(text);
    return {w:width,up:size*.78,down:size*.23,shape:'<text x="'+pad+'" font-size="'+size+'"'+(italic?' font-style="italic"':'')+'>'+xml(text)+'</text>'};
  }
  if(node.name==='mspace'){
    const match=/width="([\d.]+)em"/.exec(node.attrs);
    return {w:size*(match?Number(match[1]):.25),up:0,down:0,shape:''};
  }
  if(node.name==='mfrac' && node.kids.length===2){
    const a=box(node.kids[0],size*.86),b=box(node.kids[1],size*.86);
    const width=Math.max(a.w,b.w)+size*.36, bar=-size*.25, gap=size*.11;
    const ay=bar-gap-a.down, by=bar+gap+b.up;
    return {w:width,up:a.up-ay,down:by+b.down,shape:move(a.shape,(width-a.w)/2,ay)+move(b.shape,(width-b.w)/2,by)+
      '<line stroke="currentColor" x1="1" x2="'+(width-1)+'" y1="'+bar+'" y2="'+bar+'"/>'};
  }
  if(['msub','msup','msubsup'].includes(node.name)){
    const base=box(node.kids[0],size);
    const sub=node.name!=='msup'?box(node.kids[1],size*.70):null;
    const sup=node.name!=='msub'?box(node.kids[node.name==='msup'?1:2],size*.70):null;
    const rise=Math.max(size*.52,base.up*.73), drop=Math.max(size*.34,base.down*.8);
    return {w:base.w+Math.max(sub?.w||0,sup?.w||0),up:Math.max(base.up,(sup?.up||0)+(sup?rise:0)),
      down:Math.max(base.down,(sub?.down||0)+(sub?drop:0)),shape:base.shape+(sup?move(sup.shape,base.w,-rise):'')+(sub?move(sub.shape,base.w,drop):'')};
  }
  if((node.name==='mover'||node.name==='munder') && node.kids.length===2) {
    const base=box(node.kids[0],size);
    const over=node.name==='mover', gap=size*.09;
    if(over && node.kids[1].text==='⃗') {
      const y=-base.up-gap, width=Math.max(size*.55,base.w);
      const arrow='<path fill="none" stroke="currentColor" d="M0 '+y+' H'+width+' m-3 -2 3 2 -3 2"/>';
      return {w:width,up:base.up+gap+3,down:base.down,shape:base.shape+arrow};
    }
    const label=box(node.kids[1],size*.7),width=Math.max(base.w,label.w);
    const y=over ? -base.up-gap-label.down : base.down+gap+label.up;
    return {w:width,up:over?label.up-y:base.up,down:over?base.down:y+label.down,
      shape:move(base.shape,(width-base.w)/2,0)+move(label.shape,(width-label.w)/2,y)};
  }
  if(!['mrow','mstyle','msqrt'].includes(node.name))throw Error('该公式需完整阅读器');
  let w=0,up=0,down=0,shape='';
  for(const child of node.kids){const b=box(child,size);shape+=move(b.shape,w,0);w+=b.w;up=Math.max(up,b.up);down=Math.max(down,b.down);}
  if(node.name==='msqrt'){shape=move(shape,size*.75,0)+'<path fill="none" stroke="currentColor" d="M0 -2 l3 -2 4 '+(down+3)+' 4 -'+(up+down+6)+' h'+(w+4)+'"/>';w+=size*.8;up+=4;}
  return {w,up,down,shape};
}
export function nativeFormula(markup, dark = false) {
  const b=box(tree(markup),19), w=Math.ceil(b.w+10), h=Math.ceil(b.up+b.down+10);
  if(!Number.isFinite(w+h)||w>2600||h>320)throw Error('公式超出移动端画布');
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+'" viewBox="0 0 '+w+' '+h+'">'+
    '<g color="'+(dark?'#e3eee6':'#263b34')+'" fill="currentColor" font-family="serif">'+move(b.shape,5,b.up+5)+'</g></svg>';
  return {w,h,url:'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg)};
}
