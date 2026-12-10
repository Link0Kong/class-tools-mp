const core = require('./vendor/runtime');

function svgImage(source) {
  if (!source || source.length > 96000) return '';
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source);
}
const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'})[c]);
const chartColors = ['#2f6b4f','#b86b3d','#4e7fa8','#8b6aa8','#c39b3a','#4a8c8c','#a95656','#6b7f45'];
function chartValue(v) {
  if (Array.isArray(v)) return v.join('，');
  return v === null || v === undefined || v === '' ? '—' : String(v);
}
function chartRows(chart) {
  const labels = chart.labels || [];
  return (chart.series || []).map((s, index) => {
    const values = s.values || [];
    const numeric = values.map(v => Array.isArray(v) ? Number(v[v.length - 1]) : Number(v));
    const peak = Math.max(1, ...numeric.filter(Number.isFinite).map(Math.abs));
    return {
      name: s.name || ('系列 ' + (index + 1)),
      color: chartColors[index % chartColors.length],
      open: true,
      points: values.slice(0, 50).map((v, i) => {
        const n = numeric[i];
        return {
          label: labels[i] || String(i + 1),
          value: chartValue(v),
          width: Number.isFinite(n) ? Math.max(2, Math.abs(n) / peak * 100) : 0,
          negative: Number.isFinite(n) && n < 0,
        };
      }),
      more: values.length > 50,
    };
  });
}
function lab(props, values, light = true) {
  const state = Object.assign(Object.create(null),values);
  for (const [key,src] of Object.entries(props.derived || {})) state[key] = core.expression(src)(state);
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
  return { image:props.svg?svgImage(boundSvg(props,state)):plot?svgImage(graph.join('')):'', outputs:(props.outputs||[]).map(row=>{
    const result=core.expression(row.expr)(state);
    return row.label+'：'+(typeof result === 'number' && Number.isFinite(result) ? Number(result.toFixed(4)) : String(result));
  }), table:props.table ? filterRows(props.table,state) : null,
  series:props.chart ? chartRows({...props.chart,series:props.chart.series.map(s=>({...s,values:s.values.map(v=>typeof v==='string'?core.expression(v)(state):v)}))}):[]};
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
  return {columns:table.columns,rows:table.rows.filter(row=>{
    if (!match) return true;
    const scope=Object.assign(Object.create(null),state);
    table.columns.forEach((k,i)=>{scope[k]=row[i];scope['c'+i]=row[i];});
    return !!match(scope);
  }).slice(0,50)};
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
function model(block,dark=false) {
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
      case 'code': case 'label': return {...base,text:props.source};
      case 'data-table': return {...base,table:{columns:props.columns,rows:props.rows.slice(0,50)},remaining:Math.max(0,props.rows.length-50)};
      case 'chart': return {...base,series:chartRows(props),chartKind:props.kind,xLabel:props.xLabel||'',yLabel:props.yLabel||'',source:props.source||''};
      case 'steps': case 'animation': case 'code-trace': return {...base,step:sequenceStep(props.steps[0]),stepIndex:0,count:props.steps.length,source:props.source||''};
      case 'quiz': return {...base,questions:props.questions.map(q=>({prompt:q.prompt,kind:q.kind,choices:q.choices || (q.kind==='boolean'?['是','否']:[]),hints:q.hints||[],hint:0,feedback:'',explanation:'',selection:[]}))};
      case 'interactive': case 'controls': case 'geometry': case 'function': {
        const values=Object.create(null);
        (props.controls||[]).forEach(c=>{values[c.key]=c.value;});
        const controls=(props.controls||[]).map(c=>({...c,selected:c.value}));
        return {...base,kind:'lab',controls,values,...lab(props,values,!dark)};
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
