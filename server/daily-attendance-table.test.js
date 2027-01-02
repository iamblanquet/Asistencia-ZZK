const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { buildSync } = require('esbuild');

const root = path.join(__dirname, '..');
const file = path.join(root, 'src/components/DailyAttendanceTable.jsx');
const loaded = new Module(file, module);
loaded.filename = file;
loaded.paths = module.paths;
loaded._compile(buildSync({ entryPoints: [file], bundle: true, write: false, format: 'cjs',
  platform: 'node', packages: 'external', jsx: 'automatic' }).outputFiles[0].text, file);
const Table = loaded.exports.default;
const helpers = import('data:text/javascript;base64,' + Buffer.from(fs.readFileSync(path.join(root, 'src/utils/attendance.js'), 'utf8')).toString('base64'));
const settings = { shiftStart: '08:00', shiftEnd: '17:00', satShiftStart: '08:00', satShiftEnd: '15:00',
  graceMinutes: 15, breakRulesEffectiveFrom: '2027-01-01', duplicateWindowMinutes: 2 };
const employees = [{ employeeId: '2', uid: '52', name: 'Ana' }, { employeeId: '52', uid: '2', name: 'Luis' }];
const punches = (date, times, employeeId = '2') => times.map((time, i) => ({ id: `${employeeId}-${date}-${i}`, employeeId, timestamp: `${date}T${time}:00` }));
const render = (rows, descending = true) => renderToStaticMarkup(React.createElement(Table, { rows, descending }));
const bodyRows = html => [...html.matchAll(/<tbody>([\s\S]*?)<\/tbody>/g)][0][1].match(/<tr>[\s\S]*?<\/tr>/g) || [];
const cells = row => [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map(match => match[1].replace(/<[^>]*>/g, ''));

test('daily table has all four break columns in workday order and matching headers, cells and column tracks', async () => {
  const { buildDailySummary } = await helpers;
  const rows = buildDailySummary(punches('2027-01-08', ['08:00', '10:00', '10:30', '13:00', '13:40', '17:00']), employees, settings);
  const html = render(rows);
  const headers = [...html.matchAll(/<th\b[^>]*>(.*?)<\/th>/g)].map(match => match[1]);
  assert.deepEqual(headers, ['Fecha', 'No.', 'Colaborador', 'Entrada', 'Salida desayuno', 'Entrada desayuno',
    'Salida almuerzo', 'Entrada almuerzo', 'Salida', 'Trabajadas', 'Retardo', 'S. Temp.', 'Extra', 'Estado']);
  assert.equal(html.includes('Desc. extra'), false);
  assert.equal((html.match(/<col\b/g) || []).length, headers.length);
  const values = cells(bodyRows(html)[0]);
  assert.equal(values.length, headers.length);
  assert.deepEqual(values.slice(3, 9), ['08:00', '10:00', '10:30', '13:00', '13:40', '17:00']);
  assert.match(html, /aria-sort="descending"/);
  assert.equal((html.match(/scope="col"/g) || []).length, headers.length);
});

test('Saturday lunch is No aplica in both cells and never borrows breakfast or final departure', async () => {
  const { buildDailySummary } = await helpers;
  const rows = buildDailySummary(punches('2027-01-09', ['08:00', '10:00', '10:30', '15:00']), employees, settings);
  assert.deepEqual(cells(bodyRows(render(rows))[0]).slice(3, 9), ['08:00', '10:00', '10:30', 'No aplica', 'No aplica', '15:00']);
});

test('an incomplete break keeps its actual exit and does not hide a real final work departure', async () => {
  const { buildDailySummary } = await helpers;
  const [row] = buildDailySummary(punches('2027-01-08', ['08:00', '10:00', '10:30', '13:00', '17:00']), employees, settings);
  assert.equal(row.isIncomplete, true);
  const values = cells(bodyRows(render([row]))[0]);
  assert.deepEqual(values.slice(4, 9), ['10:00', '10:30', '13:00', '-', '17:00']);
  assert.equal(values.at(-1), 'Incompleto');
});

test('a final breakfast exit or return is not presented as the workday departure', async () => {
  const { buildDailySummary, finalPunchLabel } = await helpers;
  for (const times of [['08:00'], ['08:00', '10:00'], ['08:00', '10:00', '10:30']]) {
    const [row] = buildDailySummary(punches('2027-01-08', times), employees, settings);
    assert.equal(finalPunchLabel(row), '-');
    assert.equal(cells(bodyRows(render([row]))[0])[8], '-');
  }
});

test('legacy and disabled breaks never invent times or change the fixed table column count', async () => {
  const { buildDailySummary } = await helpers;
  const events = punches('2026-12-30', ['08:00', '10:00', '10:30', '17:00']);
  const legacy = buildDailySummary(events, employees, settings);
  const disabled = buildDailySummary(punches('2027-01-08', ['08:00', '17:00']), employees,
    { ...settings, breakRules: [{ id: 'desayuno', enabled: false }, { id: 'almuerzo', enabled: false }] });
  for (const rows of [legacy, disabled]) {
    const values = cells(bodyRows(render(rows))[0]);
    assert.equal(values.length, 14);
    assert.deepEqual(values.slice(4, 8), ['-', '-', '-', '-']);
  }
  assert.match(render([], false), /colSpan="14"|colspan="14"/);
  assert.match(render([], false), /aria-sort="ascending"/);
});

test('the compact column tracks fit the table minimum and long identity/status text can wrap without clipping', () => {
  const { parse } = require('postcss');
  const css = parse(fs.readFileSync(path.join(root, 'src/styles.css'), 'utf8'));
  const widths = new Map();
  let minimum;
  css.walkRules(rule => {
    if (rule.selector === '.table-responsive > .daily-attendance-table') {
      minimum = Number.parseFloat(rule.nodes.find(node => node.prop === 'min-width').value);
      assert.equal(rule.nodes.find(node => node.prop === 'table-layout').value, 'fixed');
    }
    const match = rule.selector.match(/^\.daily-attendance-table \.(attendance-col-[\w-]+)$/);
    if (match) widths.set(match[1], Number.parseFloat(rule.nodes.find(node => node.prop === 'width').value));
  });
  const html = render([]);
  const tracks = [...html.matchAll(/<col class="([^"]+)"/g)].map(match => match[1]);
  assert.equal(tracks.length, 14);
  assert.equal(tracks.reduce((sum, name) => sum + widths.get(name), 0), minimum);
  assert.equal(minimum, 1360);
  for (const selector of [
    '.table-responsive .daily-attendance-table :is(.attendance-collaborator, .attendance-id, td:last-child)',
    '.daily-attendance-table .status-pill',
  ]) {
    let found = false;
    css.walkRules(rule => {
      if (rule.selector !== selector) return;
      found = true;
      assert.equal(rule.nodes.find(node => node.prop === 'white-space').value, 'normal');
      assert.equal(rule.nodes.find(node => node.prop === 'overflow-wrap').value, 'anywhere');
    });
    assert.ok(found, selector);
  }
});

test('rendering keeps IDs 2 and 52 separate, preserves input order and never changes raw punches or derived values', async () => {
  const { buildDailySummary } = await helpers;
  const events = [...punches('2027-01-08', ['08:00', '10:00', '10:30', '17:00']),
    ...punches('2027-01-08', ['08:10', '09:40', '10:15', '17:10'], '52')];
  const source = JSON.stringify(events);
  const rows = buildDailySummary(events, employees, settings).reverse();
  const before = JSON.stringify(rows);
  const rendered = bodyRows(render(rows)).map(cells);
  assert.deepEqual(rendered.map(row => row[1]), ['52', '2']);
  assert.deepEqual(rendered.map(row => row.slice(4, 6)), [['09:40', '10:15'], ['10:00', '10:30']]);
  assert.equal(JSON.stringify(rows), before);
  assert.equal(JSON.stringify(events), source);
});
