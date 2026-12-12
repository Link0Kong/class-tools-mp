const colors = ['#2f6b4f','#b86b3d','#4e7fa8','#8b6aa8','#c39b3a','#4a8c8c','#a95656','#6b7f45'];
const limit = 50;
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const titles = {
  bar:'条形图', line:'折线图', area:'面积图', pie:'饼图', scatter:'散点图', radar:'雷达图',
  heatmap:'热力图', histogram:'直方图 · 原始样本', boxplot:'箱线图', graph:'关系图', sankey:'桑基图', metric:'指标',
};

function number(value) {
  if (typeof value === 'string' && decimal.test(value.trim())) {
    const parsed = Number(value);
    if (parsed === 0 && /[1-9]/.test(value.split(/e/i)[0])) return null; // Underflow is not a measured zero.
    value = parsed;
  }
  return Number.isFinite(value) ? (value || 0) : null;
}
function missing(v) {
  return v == null || (typeof v === 'string' && !v.trim());
}
function display(v) {
  if (missing(v)) return '缺失';
  if (Array.isArray(v)) return '[' + v.map(display).join(', ') + ']';
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

// Scale the two half-axes first: max - min can overflow even for finite endpoints.
function barAxis(series) {
  let min = 0, max = 0, valid = 0;
  for (const s of series) for (const raw of s.values) {
    const n = number(raw);
    if (n === null) continue;
    min = Math.min(min, n);
    max = Math.max(max, n);
    valid++;
  }
  const scale = Math.max(-min, max) || 1;
  const span = (max / scale - min / scale) || 1;
  const percent = magnitude => {
    const scaled = magnitude <= Number.MAX_VALUE / 100 ? magnitude * 100 / scale : magnitude / scale * 100;
    return Math.min(100, scaled / span) || 0;
  };
  return { min, max, zero:percent(-min), percent, valid };
}

function point(kind, raw, index, label, axis) {
  const n = number(raw);
  const row = { index, label, value:display(raw), state:'value', left:axis?.zero ?? 0, width:0, draw:false };
  if (kind === 'scatter' || kind === 'boxplot' || (kind === 'heatmap' && Array.isArray(raw))) {
    const size = {scatter:2, boxplot:5, heatmap:3}[kind];
    if (Array.isArray(raw) && (kind === 'scatter' ? raw.length >= size : raw.length === size) && raw.every(v => number(v) !== null)) {
      if (kind !== 'boxplot' || raw.every((v, i) => !i || number(raw[i-1]) <= number(v))) {
        row.state = 'tuple';
        return row;
      }
      row.value += '（五数摘要顺序无效）';
    }
    row.state = missing(raw) ? 'missing' : 'invalid';
    return row;
  }
  if (n === null || (kind === 'pie' && n < 0)) {
    row.state = missing(raw) ? 'missing' : 'invalid';
    return row;
  }
  if (n === 0) row.state = 'zero';
  if (axis) {
    row.left = n < 0 ? axis.percent(n - axis.min) : axis.zero;
    row.width = axis.percent(Math.abs(n));
    row.draw = row.width > 0;
  }
  return row;
}

function group(name, index, items, previous, render) {
  return {
    name, index, color:colors[index % colors.length], open:previous?.openState?.[index] ?? previous?.series[index]?.open ?? true,
    points:items.slice(0, limit).map(render), omitted:Math.max(0, items.length - limit),
  };
}
function relations(chart, previous) {
  const nodes = chart.nodes || chart.labels || [];
  return [
    group('节点', 0, nodes, previous, (node, index) => ({
      index, label:String(index + 1), value:display(node?.name ?? node), state:'node',
    })),
    group('有向连接', 1, chart.links || [], previous, (link, index) => {
      const label = display(link.source) + ' → ' + display(link.target);
      const weight = number(link.value);
      const explicit = Object.prototype.hasOwnProperty.call(link, 'value');
      const invalid = explicit && (weight === null || (chart.kind === 'sankey' && weight < 0));
      return {index, label, value:explicit ? '权重 ' + display(link.value) : '未指定权重', state:invalid ? 'invalid' : 'edge'};
    }),
  ];
}

function chartModel(chart, fallback, previous) {
  const {kind} = chart;
  const known = Object.prototype.hasOwnProperty.call(titles, kind);
  const base = { title:known ? titles[kind] : '图表', source:chart.source || '', xLabel:chart.xLabel || '',
    yLabel:chart.yLabel || '', series:[], notice:'', fallback:'' };
  if (!known || chart.aggregate || !Array.isArray(chart.series)) {
    return {...base, mode:'fallback', notice:chart.aggregate ? '表格聚合结果请在完整阅读器查看。' : '请在完整阅读器查看此图表。', fallback};
  }
  if (kind === 'graph' || kind === 'sankey') {
    const series = relations(chart, previous);
    const empty = series.every(s => !s.points.length);
    return {...base, mode:'preview', series, notice:empty ? '没有节点或连接' : '',
      fallback:empty || series[1].points.some(p => p.state === 'invalid') ? fallback : ''};
  }
  const axis = kind === 'bar' ? barAxis(chart.series) : null;
  const series = chart.series.map((s, index) => group(s.name || '系列 ' + (index + 1), index, s.values, previous,
    (v, i) => point(kind, v, i, chart.labels?.[i] ?? String(i + 1), axis)));
  let notice = ({scatter:'坐标 (x, y)', boxplot:'最小值、下四分位数、中位数、上四分位数、最大值',
    heatmap:'按系列和类别列出网格值，坐标数据按 [x, y, 值] 列出。', histogram:'以下为分箱前的样本。'})[kind] || '';
  if (axis) {
    if (!axis.valid) notice = '没有有效数值';
    else if (!axis.min && !axis.max) notice = '有效数值均为零';
    else notice = '共用数值轴　' + axis.min + ' 至 ' + axis.max;
  }
  const noValues = axis ? !axis.valid : !series.some(s => s.points.some(p =>
    p.state !== 'missing' && p.state !== 'invalid'));
  if (!axis && noValues) notice = '没有可展示的有效数据';
  return {...base, series, notice, mode:axis ? 'bar' : kind === 'metric' ? 'metric' : 'preview',
    zero:axis?.zero ?? 0, hasAxis:!!axis?.valid,
    fallback:noValues || series.some(s => s.points.some(p => p.state === 'invalid')) ? fallback : ''};
}
module.exports = {chartModel, number};
