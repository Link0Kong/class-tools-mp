'use strict';

const light = {
  "card-a": "#FFFFFF",
  "btn-bg": "#FFFFFF",
  "card-b": "#FFFCF6",
  "title": "#33443F",
  "text": "#5F6F6A",
  "today-bg": "#E7F2EC",
  "grid-mask": "#FFFCF6",
  "grid-bg": "#FBFCFB",
  "label-bg": "#F1F5F0"
};
const dark = {
  "card-a": "#262B23",
  "btn-bg": "#262B23",
  "card-b": "#20251E",
  "title": "#EDE8DC",
  "text": "#C8C2B5",
  "today-bg": "#2E5147",
  "grid-mask": "#1B1E1A",
  "grid-bg": "#1E231C",
  "label-bg": "#262B24"
};
const palette = [
  ["#DCE6F0", "#3D5872"],
  ["#E7D9EC", "#5A4368"],
  ["#DDEBDD", "#3F6047"],
  ["#F1DDD9", "#6E4441"],
  ["#F0E5CD", "#66572F"],
  ["#D9E3E8", "#3E5A63"],
  ["#EEDCE4", "#6B4356"],
  ["#DFE6CD", "#546132"],
  ["#D8E7E4", "#35605A"],
  ["#E8DBD2", "#644A3A"],
  ["#DEDBEC", "#474569"],
  ["#F2E3D4", "#6D4F36"],
  ["#D5E3F2", "#3B5578"],
  ["#E9E2C9", "#625A33"],
  ["#E5D8DE", "#5D4250"],
  ["#D3E5DB", "#39604E"],
  ["#2A3C4E", "#CCD4DC"],
  ["#432D4B", "#D5CED9"],
  ["#304830", "#CED9D1"],
  ["#512E27", "#DBCECD"],
  ["#544524", "#DED8CA"],
  ["#314047", "#CDD7DA"],
  ["#4B2C3A", "#DACDD3"],
  ["#434B2D", "#D7DCCB"],
  ["#314742", "#CCDBD9"],
  ["#4A392D", "#DBD2CD"],
  ["#332E4A", "#CFCED9"],
  ["#543C24", "#DDD3CB"],
  ["#243B54", "#CAD2DD"],
  ["#4F4729", "#DCD9CB"],
  ["#45333B", "#D8CFD4"],
  ["#30473B", "#CDDBD4"],
];

function tokens(isDark) { return isDark ? dark : light; }
function colors(isDark) { return palette.slice(isDark ? 16 : 0, isDark ? 32 : 16); }
function styles(isDark) {
  const t = tokens(isDark);
  return Object.keys(t).map(k => '--tt-' + k + ':' + t[k]).join(';');
}
function course(index, isDark) {
  const [bg, fg] = palette[index + (isDark ? 16 : 0)];
  return '--tt-c-bg:' + bg + ';--tt-c-fg:' + fg;
}
module.exports = { tokens, colors, styles, course };
