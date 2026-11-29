'use strict';

const term = '2026-10-26';
const courses = [
  { name: '本草辨识与实验设计', teacher: '林老师', room: '实验实践中心西区二层 203 教室', day: 0, start: 1, end: 2, weeks: '1-18' },
  { name: '模拟选修讨论', room: '研讨室 A', day: 0, start: 2, end: 3, weeks: '1-18' },
  { name: '古籍导读', teacher: '许老师', room: '教学楼 203', day: 1, start: 3, end: 4, weeks: '1-18' },
  { name: '应用统计', room: '教学楼 315', day: 2, start: 5, end: 6, weeks: '1-18' },
  { name: '临床沟通', room: '教学楼 405', day: 3, start: 7, end: 8, weeks: '1-18' },
  { name: '文献检索', room: '图书馆报告厅', day: 4, start: 9, end: 9, weeks: '1-18' },
  { name: '校园植物观察', room: '虚构实训楼 408', day: 5, start: 10, end: 11, weeks: '1-18' },
  { name: '晚间读书会', room: '虚构图书馆 302', day: 6, start: 12, end: 12, weeks: '1-18', parity: 'even' }
];

module.exports = { term, courses };

