const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('@babel/parser');

const source = fs.readFileSync(path.join(__dirname, '../src/utils/attendance.js'), 'utf8');
const helpers = import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const settings = {
  shiftStart: '08:30', shiftEnd: '18:00', satShiftStart: '08:30', satShiftEnd: '15:00',
  graceMinutes: 15, sundayEnabled: false, breakRulesEffectiveFrom: '2027-01-01',
  breakRules: [
    { id: 'desayuno', name: 'Desayuno', enabled: true, windowStart: '09:30', windowEnd: '11:00', allowedMinutes: 30 },
    { id: 'almuerzo', name: 'Almuerzo', enabled: true, windowStart: '13:00', windowEnd: '15:30', allowedMinutes: 30 },
  ],
};
const fixtures = [
  ['1', ['08:30', '10:00', '10:30', '14:00', '14:30', '18:00']],
  ['2', ['08:30', '10:00', '10:45', '14:00', '14:30', '18:00']],
  ['3', ['08:30', '10:00', '10:30', '14:00', '14:45', '18:00']],
  ['4', ['08:30', '10:00', '10:45', '14:00', '14:45', '18:00']],
  ['5', ['08:30', '10:00', '18:00']],
  ['6', ['08:30', '10:00', '10:30', '14:00', '18:00']],
  ['7', ['08:50', '10:00', '10:45', '14:00', '14:30', '17:30']],
  ['8', ['08:30', '10:00', '14:00', '18:00']],
];
const employees = fixtures.map(([employeeId]) => ({ employeeId, name: 'Colaborador ' + employeeId }));
const events = fixtures.flatMap(([employeeId, times]) => times.map((time, index) => ({
  id: employeeId + '-' + index, employeeId, deviceUserId: employeeId,
  timestamp: '2027-01-04T' + time + ':00',
})));

async function sample() {
  const api = await helpers;
  const rows = api.buildDailySummary(events, employees, settings);
  return { ...api, rows, ids: status => api.filterAndSortDailyRows(rows, status).map(row => row.employeeId) };
}

test('break excess filters distinguish breakfast, lunch and both without requiring a single status label', async () => {
  const { ids } = await sample();
  assert.deepEqual(ids('breakfast-excess'), ['2', '4', '7']);
  assert.deepEqual(ids('lunch-excess'), ['3', '4']);
  assert.deepEqual(ids('break-excess'), ['2', '3', '4', '7']);
});

test('incomplete-break filters identify the missing return rather than every incomplete workday', async () => {
  const { ids } = await sample();
  assert.deepEqual(ids('breakfast-incomplete'), ['5', '8']);
  assert.deepEqual(ids('lunch-incomplete'), ['6', '8']);
  assert.deepEqual(ids('break-incomplete'), ['5', '6', '8']);
  assert.deepEqual(ids('Incompleto'), ['5', '6', '8']);
});

test('late and early-leave filters retain combined incidents with break excess', async () => {
  const { ids, rows } = await sample();
  assert.equal(rows.find(row => row.employeeId === '7').status, 'Retardo + S. Temprana + Exceso descanso');
  for (const status of ['Retardo', 'S. Temprana', 'Retardo + S.Temp.']) assert.deepEqual(ids(status), ['7']);
  assert.deepEqual(ids('A tiempo'), ['1']);
});

test('a completed break followed by a missing final departure is not a missing break return', async () => {
  const api = await helpers;
  const punches = ['08:30', '10:00', '10:30'].map((time, index) => ({ employeeId: '1', id: String(index), timestamp: '2027-01-04T' + time + ':00' }));
  const rows = api.buildDailySummary(punches, employees, settings);
  assert.equal(rows[0].isIncomplete, true);
  assert.equal(api.filterAndSortDailyRows(rows, 'Incompleto').length, 1);
  assert.equal(api.filterAndSortDailyRows(rows, 'break-incomplete').length, 0);
});

test('disabled breaks, unscheduled Sundays and historical dates do not invent break incidents', async () => {
  const api = await helpers;
  const disabled = { ...settings, breakRules: settings.breakRules.map(rule => ({ ...rule, enabled: false })) };
  const legacyEvents = events.map(event => ({ ...event, timestamp: event.timestamp.replace('2027-01-04', '2026-12-31') }));
  const sundayEvents = events.map(event => ({ ...event, timestamp: event.timestamp.replace('2027-01-04', '2027-01-03') }));
  const rows = [
    ...api.buildDailySummary(events, employees, disabled),
    ...api.buildDailySummary(legacyEvents, employees, settings),
    ...api.buildDailySummary(sundayEvents, employees, settings),
  ];
  for (const filter of ['break-excess', 'breakfast-excess', 'lunch-excess', 'break-incomplete', 'breakfast-incomplete', 'lunch-incomplete']) {
    assert.deepEqual(api.filterAndSortDailyRows(rows, filter), [], filter);
  }
  assert.equal(api.filterAndSortDailyRows(rows, 'Sin horario').length, fixtures.length);
});

test('filtering preserves source events, IDs, summary rows and totals and retains chronological order', async () => {
  const api = await sample();
  const rows = [...api.rows, { ...api.rows.find(row => row.employeeId === '2'), employeeId: '52', dateKey: '2027-01-05' }];
  const beforeRows = JSON.stringify(rows);
  const beforeEvents = JSON.stringify(events);
  const totals = api.buildEmployeeTotals(rows);
  assert.deepEqual(api.filterAndSortDailyRows(rows, 'breakfast-excess', true).map(row => row.employeeId), ['52', '7', '4', '2']);
  assert.equal(JSON.stringify(rows), beforeRows);
  assert.equal(JSON.stringify(events), beforeEvents);
  assert.deepEqual(api.buildEmployeeTotals(rows), totals);
  assert.deepEqual(api.filterAndSortDailyRows([], 'break-incomplete'), []);
});

test('existing saved-label filters remain compatible with minimal historical rows', async () => {
  const { filterAndSortDailyRows } = await helpers;
  for (const status of ['A tiempo', 'Retardo', 'S. Temprana', 'Retardo + S.Temp.', 'Incompleto', 'Sin horario']) {
    const row = { status, employeeId: '1', dateKey: '2026-12-31' };
    assert.deepEqual(filterAndSortDailyRows([row], status), [row]);
  }
  const modernCombined = { status: 'Retardo + S. Temprana', employeeId: '1', dateKey: '2027-01-04' };
  assert.equal(filterAndSortDailyRows([modernCombined], 'Retardo + S.Temp.').length, 1);
});

test('the existing labeled selector exposes every new break filter without changing its layout', async () => {
  const app = fs.readFileSync(path.join(__dirname, '../src/App.jsx'), 'utf8');
  const ast = parse(app, { sourceType: 'module', plugins: ['jsx'] });
  const selects = [];
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'JSXElement' && node.openingElement.name.name === 'select'
        && node.openingElement.attributes.some(attr => attr.name?.name === 'id' && attr.value?.value === 'attendance-status')) selects.push(node);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') visit(value);
    }
  }
  visit(ast);
  assert.equal(selects.length, 1);
  const selector = selects[0];
  const group = selector.children.find(node => node.type === 'JSXElement' && node.openingElement.name.name === 'optgroup');
  assert.equal(group.openingElement.attributes.find(attr => attr.name.name === 'label').value.value, 'Descansos');
  const options = group.children.filter(node => node.type === 'JSXElement');
  const values = options.map(node => node.openingElement.attributes.find(attr => attr.name.name === 'value').value.value);
  assert.deepEqual(values, ['break-excess', 'breakfast-excess', 'lunch-excess', 'break-incomplete', 'breakfast-incomplete', 'lunch-incomplete']);
  assert.equal(new Set(values).size, values.length);
  for (const node of options) assert.ok(node.children[0].value.trim().length <= 'Retardo + salida temprana'.length);
  assert.match(app, /label htmlFor="attendance-status">Estado<\/label>/);
  assert.match(app.slice(selector.start, selector.end), /value=\{attendanceStatus\} onChange=\{event => setAttendanceStatus\(event.target.value\)\}/);
});
