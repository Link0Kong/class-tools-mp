const core = require('./vendor/runtime');
const {chartModel} = require('./chart-model');

function svgImage(source) {
  if (!source || source.length > 96000) return '';
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source);
}
const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'})[c]);
function labChart(chart, state, fallback, previous) {
  if (!chart) return null;
  if (chart.aggregate) return chartModel(chart, fallback, previous);
  try {
    const series = chart.series.map(s => ({...s, values:s.values.map(v =>
      typeof v === 'string' && v.trim() ? core.expression(v)(state) : v)}));
    return chartModel({...chart, series}, fallback, previous);
  } catch {
    const openState = previous?.openState || previous?.series.map(s => s.open) || [];
    return {mode:'fallback', openState, title:'实验图表', notice:'此图表无法求值，请在完整阅读器查看。', fallback, source:chart.source || '', series:[]};
  }
}
function lab(props, values, light = true, fallback = '', previous = null, view = {}) {
  const signals = core.readSignals(props, values);
  const state = signals.values;
  const [left,right,bottom,top] = props.domain || [-5,5,-5,5];
  if (!(left < right && bottom < top)) throw Error('坐标范围无效');
  const x = n => (n-left)*320/(right-left);
  const y = n => 176-(n-bottom)*176/(top-bottom);
  const color = light ? '#336c61' : '#a0d7c5';
  const graph = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 176"><g fill="none" stroke="'+color+'">'];
  graph.push('<path opacity=".4" d="M0 '+y(0)+'H320 M'+x(0)+' 0V176"/>');
  for (const curve of (props.curves || [])) {
    const run=core.expression(curve.expr), param = curve.xExpr ? core.expression(curve.xExpr) : null;
    const points=[]; let gap=true;
    for (let i=0;i<=150;i++) {
      const start=curve.from==null?left:curve.from, end=curve.to==null?right:curve.to;
      const t = start + (end-start)*i/150;
      const scope=Object.assign(Object.create(null),state,{x:t,t});
      const px = x(param ? param(scope) : t), py = y(run(scope));
      if (!Number.isFinite(px) || !Number.isFinite(py) || Math.abs(py)>700 || Math.abs(px)>1400) {gap=true;continue;}
      points.push((gap?'M':'L')+px.toFixed(2)+' '+py.toFixed(2)); gap=false;
    }
    const stroke=/^#[0-9a-f]{3,8}$/i.test(curve.color||'')?curve.color:color;
    graph.push('<path stroke="'+stroke+'" stroke-width="2" d="'+points.join(' ')+'"/>');
  }
  for (const mark of (props.marks || [])) {
    const val=k=> typeof mark[k] === 'undefined' ? 0 : Number(core.expression(mark[k])(state));
    if (mark.when && !core.expression(mark.when)(state)) continue;
    const X=x(val('x')),Y=y(val('y'));
    if (mark.kind==='circle') graph.push('<circle cx="'+X+'" cy="'+Y+'" r="'+Math.max(1,Math.abs(val('r')*320/(right-left)))+'"/>');
    if (mark.kind==='line' || mark.kind==='arrow') {
      const X2=x(val('x2')),Y2=y(val('y2')),angle=Math.atan2(Y2-Y,X2-X);
      graph.push('<line x1="'+X+'" y1="'+Y+'" x2="'+X2+'" y2="'+Y2+'"/>');
      if(mark.kind==='arrow')graph.push('<path d="M'+(X2-7*Math.cos(angle-.5))+' '+(Y2-7*Math.sin(angle-.5))+' L'+X2+' '+Y2+' L'+(X2-7*Math.cos(angle+.5))+' '+(Y2-7*Math.sin(angle+.5))+'"/>');
    }
    if(mark.kind==='polyline'){
      const points=(mark.points||[]).map(p=>x(Number(core.expression(p[0])(state)))+','+y(Number(core.expression(p[1])(state))));
      graph.push('<polyline points="'+points.join(' ')+'"/>');
    }
    if (mark.kind==='rect') graph.push('<rect x="'+X+'" y="'+Y+'" width="'+Math.abs(val('w')*320/(right-left))+'" height="'+Math.abs(val('h')*176/(top-bottom))+'"/>');
    if (mark.kind==='text') graph.push('<text stroke="none" fill="'+color+'" x="'+X+'" y="'+Y+'">'+escape(mark.text || '')+'</text>');
  }
  graph.push('</g></svg>');
  const plot=(props.curves||[]).length || (props.marks||[]).length;
  const table=props.table?filterRows(props.table,state):null;
  let chart=props.chart;
  if(chart?.aggregate && table){
    const a=chart.aggregate, counts=new Map();
    for(const row of table.rows){
      const k=String(row[a.groupColumn]);
      counts.set(k,(counts.get(k)||0)+(a.operation==='sum'?Number(row[a.valueColumn])||0:1));
    }
    chart={...chart,aggregate:null,labels:[...counts.keys()],series:[{name:a.operation==='sum'?'合计':'数量',values:[...counts.values()]}]};
  }
  return { image:props.svg?svgImage(boundSvg(props,state)):plot?svgImage(graph.join('')):'', outputs:(props.outputs||[]).map((row,i)=>
    row.label+'：'+core.formatSignal(signals.outputs[i])), table:table?paged(table,view):null,
    chart:labChart(chart,state,fallback,previous)};
}
function paged(table,view) {
  const all=core.ordered(table.rows,view.search,view.column??-1,view.direction);
  const last=Math.max(0,Math.ceil(all.length/25)-1), page=Math.min(last,Math.max(0,view.page||0));
  return {columns:table.columns,rows:all.slice(page*25,page*25+25),total:all.length,last,page};
}
function chartData(props,view,fallback,previous){
  const chart=core.chartView(props,view), c={lines:[],media:[]};
  let table=null;
  core.chart(c,chart,null,(columns,rows)=>{table=paged({columns,rows},{page:view.page});});
  const image=svgImage(c.media[0]?.svg);
  const legends=(props.series||[]).map((s,i)=>({label:s.name||'系列 '+(i+1),enabled:!view['hidden'+i]}));
  return {image,table,legends,sortable:['line','area','bar','pie','metric','radar'].includes(props.kind),chart:chartModel(chart,fallback,previous)};
}
function boundSvg(props,state) {
  const byId=new Map();
  for(const binding of props.bindings||[]) {
    const name=binding.attribute;
    if(!['x','y','x1','x2','y1','y2','cx','cy','r','width','height','opacity','fill','stroke'].includes(name))continue;
    const value=core.expression(binding.expr)(state);
    if(name==='fill'||name==='stroke') {if(!/^#[0-9a-f]{3,8}$/i.test(String(value)))continue;}
    else if(!Number.isFinite(Number(value)))continue;
    if(!byId.has(binding.id))byId.set(binding.id,new Map());
    byId.get(binding.id).set(name,String(value));
  }
  return props.svg.replace(/<[\w:.-]+\b[^>]*>/g,tag=>{
    const match=tag.match(/\sid=["']([^"']+)["']/), attrs=match && byId.get(match[1]);
    if(!attrs)return tag;
    for(const [key,value] of attrs) {
      const pattern=new RegExp('\\s'+key+'=(["\'])[^"\']*\\1');
      tag=tag.replace(pattern,'').replace(/\s*\/?>$/,end=>' '+key+'="'+escape(value)+'"'+end);
    }
    return tag;
  });
}
function filterRows(table,state) {
  const match=table.filter ? core.expression(table.filter) : null;
  let columns=table.columns, rows=table.rows.filter(row=>{
    if (!match) return true;
    const scope=Object.assign(Object.create(null),state);
    table.columns.forEach((k,i)=>{scope[k]=row[i];scope['c'+i]=row[i];});
    return !!match(scope);
  });
  if(table.join){
    const join=table.join, index=new Map(), out=[];
    for(const r of join.rows){
      const k=r[join.rightColumn];
      if(!index.has(k))index.set(k,[]);
      index.get(k).push(r);
    }
    outer:for(const row of rows)for(const r of index.get(row[join.leftColumn])||[]){
      out.push(row.concat(r));if(out.length===2000)break outer;
    }
    columns=columns.concat(join.columns);rows=out;
  }
  return {columns,rows};
}
function flatten(blocks, depth = 0) {
  const out=[];
  for(const block of blocks || []) {
    if (!block || typeof block !== 'object') continue;
    if (block.version===1 && depth < 6 && ['tabs','collapse','columns','comparison','cards','callout'].includes(block.type)) {
      (block.props.items||[]).forEach((group,i)=>{
        out.push({id:block.id+'-title-'+i,type:'label',version:1,props:{source:group.title}});
        out.push(...flatten(group.blocks,depth+1));
      });
    } else out.push(block);
  }
  return out;
}
function model(block,dark=false,previous=null,view={},preset=null) {
  const props=block.props || {};
  const base={id:block.id,kind:block.type,caption:block.alt||'',fallback:block.fallback||block.alt||'此组件可在完整阅读器中查看'};
  if(block.version!==1) return {...base,kind:'fallback'};
  try {
    if(Object.prototype.hasOwnProperty.call(core.learningLabels,block.type)) {
      const state=core.learningState(block.type,props);
      return {...base,kind:'learning',type:block.type,state,learning:core.learningView(block.type,props,state)};
    }
    switch(block.type) {
      case 'markdown': return {...base,parts:core.markdownParts(props.source,dark)};
      case 'math': {try{return {...base,formula:core.math(props.source,true,dark),caption:block.alt||props.source};}
        catch {return {...base,kind:'code',text:props.source};}}
      case 'svg': { const image=svgImage(props.source); return image ? {...base,image} : {...base,kind:'fallback'}; }
      case 'code': case 'label': return {...base,text:props.source,runnable:/^(js|mjs|javascript|html|svg)$/i.test(props.language)};
      case 'mermaid': case 'drawing': {
        const image=svgImage(block.type==='drawing'?core.drawing(props):core.diagram(props.source));
        return image ? {...base,kind:'svg',image} : {...base,kind:'fallback',fallback:block.fallback||props.source};
      }
      case 'sandbox': return {...base,kind:'label',text:block.fallback||block.alt||props.description||'高级实验仅提供说明'};
      case 'tabs': case 'collapse': case 'comparison': case 'columns': case 'callout': case 'cards':
        return {...base,kind:'group',switchable:['tabs','collapse'].includes(block.type),titles:props.items.map(t=>t.title)};
      case 'data-table': return {...base,table:paged(props,view)};
      case 'chart': return {...base,...chartData(props,view,base.fallback,previous)};
      case 'steps': case 'animation': case 'code-trace': return {...base,step:sequenceStep(props.steps[0]),stepIndex:0,count:props.steps.length,source:props.source||''};
      case 'quiz': return {...base,questions:props.questions.map(q=>({prompt:q.prompt,kind:q.kind,choices:q.choices || (q.kind==='boolean'?['是','否']:[]),hints:q.hints||[],hint:0,feedback:'',explanation:'',selection:[]}))};
      case 'interactive': case 'controls': case 'geometry': case 'function': {
        const values=Object.create(null);
        (props.controls||[]).forEach(c=>{values[c.key]=c.value;});
        const clock=core.timeline(props);
        if(clock && values[clock.key]==null)values[clock.key]=clock.min;
        if(preset)Object.assign(values,preset);
        const controls=(props.controls||[]).map(c=>({...c,selected:values[c.key],checks:c.kind==='multi'?c.options.map(x=>(values[c.key]||[]).includes(x)):[]}));
        return {...base,kind:'lab',controls,values,clock,playing:false,ticks:clock?Math.ceil((clock.max-clock.min)/clock.step):0,
          percent:clock?Math.round((values[clock.key]-clock.min)*100/(clock.max-clock.min)):0,
          ...lab(props,values,!dark,base.fallback,previous)};
      }
      default: return {...base,kind:'fallback'};
    }
  } catch { return {...base,kind:'fallback'}; }
}
function sequenceStep(s) {
  const active=new Set(s.active || []);
  return {...s,variablesText:Object.entries(s.variables || {}).map(([k,v])=>k+' = '+v).join('，'),
    cells:(s.array||s.bars||[]).map((v,k)=>({value:v,active:active.has(k)})),image:svgImage(s.svg)};
}
function correct(question, raw) {
  if (question.kind==='multiple') {
    const ans=Array.isArray(question.answer)?question.answer:[question.answer];
    return Array.isArray(raw) && JSON.stringify([...raw].sort())===JSON.stringify([...ans].sort());
  }
  if(question.kind==='boolean' && typeof question.answer==='boolean') return raw===(question.answer?'是':'否') || raw===String(question.answer);
  return String(raw==null?'':raw).trim()===String(question.answer).trim();
}
module.exports={model,flatten,lab,correct,svgImage,sequenceStep};
