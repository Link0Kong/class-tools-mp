const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const view=require('../pages/knowledge/model');
const runtime=require('../pages/knowledge/vendor/runtime');
const vm=require('node:vm');
let unsupportedPropertyEscapes=0;
const oldRuntime={module:{exports:{}},RegExp:function(pattern,flags){
  if(String(pattern).includes('\\p{')) {
    unsupportedPropertyEscapes++;
    throw new SyntaxError('Invalid property escape');
  }
  return new RegExp(pattern,flags);
}};
vm.runInNewContext(fs.readFileSync(require.resolve('../pages/knowledge/vendor/runtime'),'utf8'),oldRuntime);
assert.equal(unsupportedPropertyEscapes,1);
assert.match(decodeURIComponent(oldRuntime.module.exports.math('x+\\alpha',false).url),/font-style="italic"/);
const registry=require('../../web/tools/knowledge/core/registry.json');
const signals=require('../../web/tools/tests/kmd-signal-cases.json');
for (const event of signals.events) {
  const lab=view.lab(signals.block.props,event.inputs);
  assert.deepEqual(lab.outputs,signals.block.props.outputs.map((o,i)=>o.label+'：'+event.outputs[i]));
}
for(const spec of Object.values(registry).filter(row=>row.editor==='learning')){
  const block={type:spec.type,id:'sample',version:1,props:spec.defaults,fallback:'静态讲解'};
  const value=view.model(block);
  assert.equal(value.kind,'learning');
  assert.equal(value.learning.title,spec.label);
  assert.equal(view.model({...block,version:2}).kind,'fallback');
}
const converted=runtime.learningView('unit-converter',{dimension:'temperature'},{value:'32',from:'°F',to:'°C'});
assert.equal(converted.lines[0],'32 °F = 0 °C');
const fit=runtime.learningView('linear-fit',{xLabel:'x',yLabel:'y',points:[{x:0,y:1},{x:1,y:3},{x:2,y:5}]},{excluded:[]});
assert.match(fit.lines[1],/斜率 2 · 截距 1 · R² 1/);
const lessons=path.resolve(__dirname,'../../web/docs/knowledge-studio/lessons');
const docs=fs.readdirSync(lessons).filter(f=>f.endsWith('.json')).map(f=>JSON.parse(fs.readFileSync(path.join(lessons,f),'utf8')));
assert.equal(docs.length,6);
for(const doc of docs) {
  for(const block of view.flatten(doc.blocks)) {
    const light=view.model(block),dark=view.model(block,true);
    assert.equal(light.id,block.id);
    assert.equal(light.kind,dark.kind);
    if(block.type==='quiz') assert.ok(block.props.questions.every(q=>view.correct(q,q.answer)));
    if(block.type==='math'){
      assert.ok(light.formula.url.startsWith('data:image/svg+xml;'));assert.notEqual(light.formula.url,dark.formula.url);
    }
    if(['interactive','function','steps','code-trace','chart','data-table','animation','svg','markdown'].includes(block.type)) {
      assert.notEqual(light.kind,'fallback',doc.title+' '+block.type);
    }
  }
}
assert.equal(view.model({id:'future',type:'svg',version:2,props:{},fallback:'静态说明'}).fallback,'静态说明');
assert.ok(runtime.markdown('<div>正文</div>').includes('&lt;div&gt;'));
assert.ok(!runtime.markdown('![图片](https://example.org/figure.png)').includes('example.org'));
const parts=runtime.markdownParts([
  '![第一个](asset:asset_a)', '', '![资源引用][a]', '', '[a]: asset:asset-b', '',
  '`![示例](asset:code)`', '', '~~~md', '![示例](asset:fence)', '~~~', '',
  '![外部](https://example.org/image.png)', '', '![错误路径](asset:scope/item)'
].join('\n'));
assert.deepEqual(parts.flatMap(part=>part.refs||[]),[{id:'asset_a',alt:'第一个'},{id:'asset-b',alt:'资源引用'}]);
assert.ok(parts.some(part=>part.html.includes('外部')));
assert.ok(!JSON.stringify(parts).includes('example.org'));
const frac=runtime.math('\\frac{b}{2a}'), xml=decodeURIComponent(frac.url.split(',').slice(1).join(','));
assert.ok(xml.includes('<line'));assert.ok(frac.h>30);
const equation=docs.flatMap(d=>d.blocks).find(b=>b.type==='function');
const before=view.model(equation);
const after=view.lab(equation.props,{...before.values,a:-2});
assert.notEqual(before.image,after.image);
assert.notDeepEqual(before.outputs,after.outputs);
console.log('PASS six KMD lessons, MathML adaptation, controls, quiz answers, compatibility and Markdown policies');
