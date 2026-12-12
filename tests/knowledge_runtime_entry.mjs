import MarkdownIt from 'markdown-it';
import katex from 'katex';
import {nativeFormula} from './knowledge_math.mjs';
export {runExample} from '../../web/tools/knowledge/core/teaching.js';
export {expression} from 'shared-expression';
export {readSignals, formatSignal} from '../../web/tools/knowledge/core/signals.js';
export {learningLabels, learningState, learningChange, learningView} from '../../web/tools/knowledge/core/learning-model.js';

const mathOptions = {output:'html', trust:false, maxExpand:200, maxSize:12, throwOnError:true, strict:'ignore'};
export function math(source, displayMode = true, dark = false) {
  return nativeFormula(katex.renderToString(source,{...mathOptions,output:'mathml',displayMode}),dark);
}
const md = new MarkdownIt({html:false, linkify:false});
md.renderer.rules.image = (tokens, i, options, env) => {
  const alt=tokens[i].content || '图片';
  const match=/^asset:([A-Za-z0-9_-]{1,100})$/.exec(tokens[i].attrGet('src') || '');
  if (match && env.refs && env.refs.length<32) env.refs.push({id:match[1],alt});
  return md.utils.escapeHtml(alt);
};
md.renderer.rules.link_open = () => '<span>';
md.renderer.rules.link_close = () => '</span>';
md.inline.ruler.before('escape','knowledge-math', (state,silent) => {
  if (state.src[state.pos] !== '$') return false;
  const end = state.src.indexOf('$',state.pos + 1);
  if (end <= state.pos + 1 || state.src.slice(state.pos+1,end).includes('\n')) return false;
  if (!silent) state.push('knowledge_math','',0).content = state.src.slice(state.pos+1,end);
  state.pos = end+1; return true;
});
md.renderer.rules.knowledge_math = (tokens,i,options,env) => {
  try {const m=math(tokens[i].content,false,env.dark);return '<img alt="'+md.utils.escapeHtml(tokens[i].content)+'" src="'+m.url+'" style="max-width:100%;vertical-align:middle" width="'+m.w+'" height="'+m.h+'">';}
  catch {return md.utils.escapeHtml(tokens[i].content);}
};
export function markdown(source,dark=false) { return md.render(source,{dark}); }

// Keep complete Markdown structures intact; native images follow their paragraph, list or table.
export function markdownParts(source,dark=false) {
  const env={dark}, tokens=md.parse(source,env), parts=[];
  let start=0,html='';
  for(let i=0;i<tokens.length;i++) {
    if(tokens[i].level!==0 || tokens[i].nesting===1)continue;
    env.refs=[];
    html+=md.renderer.render(tokens.slice(start,i+1),md.options,env);start=i+1;
    if(env.refs.length){parts.push({html,refs:env.refs});html='';}
  }
  if(html)parts.push({html});
  return parts;
}

export * from '../../web/tools/knowledge/core/study.js';
export * from '../../web/tools/knowledge/core/lab.js';
export {drawing,diagram,safeGraphic} from '../../web/knowledge-build/native/visual.js';
export {chart} from '../../web/knowledge-build/native/chart.js';
