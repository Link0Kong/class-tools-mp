'use strict';

const { rr, wrap } = require('./canvas.js');
const { toDate } = require('./util.js');
const theme = require('./ttcolors.js');

const DAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const VERSION = 1;
const ID = /^[0-9a-f]{32}$/;
const FIELDS = ['name', 'room', 'teacher', 'weeks', 'parity', 'day', 'start', 'end'];

function snapshot(courses, term, data, source, at) {
  const day = data.dayBar.find(d => d.on);
  const displayed = new Map(data.dayCols.flatMap(col => col.courses.map(c => [c.cid, c.ci])));
  const start = toDate(term);
  const termDate = start ? [start.getFullYear(), start.getMonth() + 1, start.getDate()].join('-') : '';
  return {
    v: VERSION, term: termDate, wk: data.wk, day: day ? day.d : 0, view: data.view,
    source, at, periods: data.rows.length,
    courses: courses.flatMap((c, i) => {
      if (!displayed.has(i) || (data.view === 'day' && (!day || c.day !== day.d))) return [];
      const out = {};
      FIELDS.forEach(k => { if (c[k] != null) out[k] = ['day', 'start', 'end'].includes(k) ? Number(c[k]) : String(c[k]); });
      out.ci = displayed.get(i);
      return [out];
    })
  };
}

// Allocate lanes within each connected group of overlapping periods.
function lanes(courses) {
  let group = [], ends = [];
  function finish() {
    group.forEach(c => { c.lanes = ends.length; });
    group = [];
    ends = [];
  }
  courses.sort((a, b) => a.top - b.top || b.height - a.height);
  courses.forEach(c => {
    if (group.length && ends.every(end => end <= c.top)) finish();
    let lane = ends.findIndex(end => end <= c.top);
    if (lane < 0) lane = ends.length;
    ends[lane] = c.top + c.height;
    c.lane = lane;
    group.push(c);
  });
  finish();
}

function model(data, stamp) {
  const day = data.dayBar.find(d => d.on);
  const isDay = data.view === 'day';
  return JSON.parse(JSON.stringify({
    isDay, title: isDay && day ? [day.date, DAYS[day.d], '课表'].filter(Boolean).join(' ') : data.weekLabel + '课表',
    sub: [isDay ? data.weekLabel : data.weekRange, data.srcText].filter(Boolean).join(' · '),
    dark: data.themeClass === 'theme-dark', head: data.head, rows: data.rows.map(({ p, t1, t2 }) => ({ p, t1, t2 })),
    cols: data.dayCols, dayList: data.dayList, rowH: data.rowH, colW: data.colW,
    showSpan: data.showSpan, stamp
  }));
}

function draw(g, node, m, mode) {
  const cover = mode !== 'full';
  const p = theme.tokens(m.dark);
  const colors = theme.colors(m.dark);
  const W = 750, X = 60, gridTop = 156, headH = 58, labelW = 96;
  const font = (size, weight = 500) => { g.font = weight + ' ' + size + 'px sans-serif'; };
  function box(x, y, w, h, r, color) {
    g.fillStyle = color;
    rr(g, x, y, w, h, r);
    g.fill();
  }
  function label(value, x, y, size, color, weight, max) {
    font(size, weight);
    g.fillStyle = color;
    if (max) g.fillText(String(value || ''), x, y, max);
    else g.fillText(String(value || ''), x, y);
  }
  function lines(value, width, size, weight) {
    font(size, weight);
    return wrap(g, value || '', width);
  }
  function prepareDay() {
    return m.dayList.map(c => {
      const meta = [c.teacher, c.room].filter(Boolean).join(' · ');
      const title = lines(c.name, 475, 26, 750);
      const details = meta ? lines(meta, 475, 21, 500) : [];
      return { c, title, details, height: Math.max(110, 54 + title.length * 31 + details.length * 26) };
    });
  }
  function prepareWeek() {
    const heights = m.rows.map(() => m.rowH);
    const cols = m.cols.map(col => col.courses.map(c => {
      const width = Math.max(1, m.colW / c.lanes - 6);
      const size = Math.min(c.lanes > 1 ? 17 : 21, Math.max(11, width - 8));
      const title = lines(c.name, Math.max(12, width - 10), size, 750);
      const room = c.meta ? lines(c.room || c.meta, Math.max(12, width - 10), size - 2, 500) : [];
      const span = m.showSpan && c.tall ? lines(c.span, Math.max(12, width - 10), size - 2, 500) : [];
      const start = Math.floor(c.top / m.rowH);
      const count = Math.round((c.height + 6) / m.rowH);
      const lineH = size + 4;
      return { c, width, size, title, room, span, start, count, lineH };
    }));
    if (!cover) cols.flat().forEach(b => {
      const end = Math.min(heights.length, b.start + b.count);
      const total = heights.slice(b.start, end).reduce((a, h) => a + h, 0);
      const extra = Math.ceil((20 + (b.title.length + b.room.length + b.span.length) * b.lineH - total) / b.count);
      if (extra > 0) for (let i = b.start; i < end; i++) heights[i] += extra;
    });
    const offsets = [0];
    heights.forEach(h => offsets.push(offsets[offsets.length - 1] + h));
    return { cols, heights, offsets };
  }
  // Measurement happens before resizing, which resets the Canvas state.
  const day = m.isDay ? prepareDay() : [];
  const week = m.isDay ? null : prepareWeek();
  const H = cover ? (mode === 'timeline' ? 750 : 600) : m.isDay
    ? gridTop + Math.max(110, day.reduce((a, b) => a + b.height + 12, 0)) + 85
    : gridTop + headH + week.offsets[week.offsets.length - 1] + 85;
  const scale = Math.min(2, 4096 / H, Math.sqrt(6500000 / (W * H)));
  node.width = Math.round(W * scale);
  node.height = Math.round(H * scale);
  g.scale(scale, scale);
  g.fillStyle = p['card-b'];
  g.fillRect(0, 0, W, H);
  box(32, 24, 686, H - 48, 28, p['card-a']);
  label(m.title, X, 82, cover ? 46 : 38, p.title, 800, 630);
  label(m.sub, X, cover ? 124 : 119, cover ? 28 : 23, p.text, 500, 630);
  let coverFoot = '打开查看完整课表';
  if (m.isDay) {
    let y = gridTop;
    if (!day.length) label('当天无课', X, y + 55, 30, p.text, 650);
    for (const item of day) {
      const { c, title, details, height } = item;
      if (cover && y + Math.min(height, 112) > H - 86) break;
      const [bg, fg] = colors[c.ci];
      const cardH = cover ? 104 : height;
      box(X, y, 630, cardH, 26, cover ? bg : p['btn-bg']);
      if (!cover) {
        g.save();
        rr(g, X, y, 630, cardH, 26);
        g.clip();
        box(X - 12, y, 24, cardH, 10, bg);
        g.restore();
      }
      const ink = cover ? fg : p.title;
      const secondary = cover ? fg : p.text;
      label(c.time, X + 25, y + 34, 23, ink, 750);
      label('第' + c.start + '-' + c.end + '节', X + 25, y + 62, 18, secondary);
      (cover ? title.slice(0, 2) : title).forEach((t, i) => label(t, X + 140, y + 34 + i * 31, 26, ink, 750));
      if (!cover) {
        details.forEach((t, i) => label(t, X + 140, y + 35 + title.length * 31 + i * 26, 21, secondary));
        label(c.weeks ? c.weeks + ' 周' : '', X + 140, y + height - 12, 17, secondary, 500, 490);
      }
      y += (cover ? 104 : height) + 12;
    }
  } else {
    const y0 = gridTop + headH;
    // Keep four tall rows on the cover. If the top of the week is empty,
    // preview from the first scheduled period so the card still shows courses.
    const firstCourse = cover ? Math.min(...week.cols.flat().map(b => b.start)) : 0;
    const startRow = cover && firstCourse >= 4 && Number.isFinite(firstCourse)
      ? Math.min(firstCourse, Math.max(0, m.rows.length - 4)) : 0;
    const endRow = cover ? Math.min(startRow + 4, m.rows.length) : m.rows.length;
    const visibleRows = m.rows.slice(startRow, endRow);
    if (cover && visibleRows.length && (startRow || endRow < m.rows.length)) {
      coverFoot = '预览第 ' + visibleRows[0].p + '–' + visibleRows[visibleRows.length - 1].p + ' 节 · 打开查看完整课表';
    }
    const coverRow = Math.floor((H - 82 - y0) / Math.max(1, visibleRows.length));
    const top = i => cover ? (i - startRow) * coverRow : week.offsets[i];
    const rowHeight = i => cover ? coverRow : week.heights[i];
    const h = top(endRow);
    box(X, gridTop, labelW - 3, headH - 3, 12, p['label-bg']);
    label('节次', X + 17, gridTop + 34, 22, p.title, 700);
    visibleRows.forEach((r, index) => {
      const i = startRow + index;
      const y = y0 + top(i);
      box(X, y + 2, labelW - 3, rowHeight(i) - 4, cover ? 5 : 12, p['label-bg']);
      label('第' + r.p + '节', X + 10, y + 29, cover ? 23 : 21, p.title, 700);
      if (!cover) {
        label(r.t1, X + 10, y + 54, 18, p.text);
        label(r.t2, X + 10, y + 77, 18, p.text);
      }
    });
    m.head.forEach((d, i) => {
      const x = X + labelW + i * m.colW;
      box(x + 2, gridTop, m.colW - 4, headH - 3, 12, d.today ? p['today-bg'] : p['label-bg']);
      label(d.n, x + 8, gridTop + 23, cover ? 24 : 20, p.title, 700);
      label(d.d, x + 8, gridTop + 46, cover ? 21 : 18, p.text);
      if (d.today && !cover) label('今天', x + m.colW - 32, gridTop + 46, 12, p.text, 650, 29);
      box(x, y0, m.colW, h, 0, p['grid-mask']);
      visibleRows.forEach((r, index) => {
        const i = startRow + index;
        box(x + 2, y0 + top(i) + 2, m.colW - 4, rowHeight(i) - 4, cover ? 8 : 12, p['grid-bg']);
      });
      week.cols[i].forEach(b => {
        const [bg, fg] = colors[b.c.ci];
        const bx = x + b.c.lane * (m.colW / b.c.lanes) + 3;
        const start = Math.max(startRow, b.start);
        const end = Math.min(endRow, b.start + b.count);
        if (start >= end) return;
        const by = y0 + top(start) + 3;
        const height = top(end) - top(start) - 6;
        box(bx, by, b.width, height, cover ? 8 : 12, bg);
        if (cover) {
          const size = b.c.lanes > 1 ? 17 : 23;
          const available = b.width - 6;
          if (available < size) return;
          const limit = Math.max(1, Math.floor((height - 4) / (size + 4)));
          const titles = lines(b.c.name, available, size, 750);
          const shown = titles.slice(0, limit);
          if (titles.length > limit) {
            let tail = shown[shown.length - 1];
            while (tail && g.measureText(tail + '…').width > available) tail = tail.slice(0, -1);
            shown[shown.length - 1] = tail + '…';
          }
          shown.forEach((t, j) => label(t, bx + 3, by + size + 2 + j * (size + 4), size, fg, 750));
          return;
        }
        const tx = bx + 5;
        let y = by + b.size + 5;
        b.title.forEach(t => { label(t, tx, y, b.size, fg, 750); y += b.lineH; });
        b.room.concat(b.span).forEach(t => { label(t, tx, y, b.size - 2, fg); y += b.lineH; });
      });
    });
  }
  label(cover ? coverFoot : '生成时间 ' + m.stamp, X, H - 48, cover ? 25 : 21, p.text, 500);
}

module.exports = { ID, lanes, snapshot, model, draw };

