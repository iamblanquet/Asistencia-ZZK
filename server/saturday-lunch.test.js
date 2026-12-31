const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { parse } = require('@babel/parser');
const { jsPDF } = require('jspdf');
const { autoTable } = require('jspdf-autotable');

const source = fs.readFileSync(path.join(__dirname, '../src/utils/attendance.js'), 'utf8');
const helpers = import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const settings = {
  shiftStart: '08:00', shiftEnd: '17:00', satShiftStart: '08:00', satShiftEnd: '15:00',
  graceMinutes: 15, sundayEnabled: false, breakRulesEffectiveFrom: '2027-01-01',
  breakRules: [
    { id: 'desayuno', name: 'Desayuno', enabled: true, windowStart: '09:30', windowEnd: '11:00', allowedMinutes: 30 },
    { id: 'almuerzo', name: 'Almuerzo', enabled: true, windowStart: '13:00', windowEnd: '15:30', allowedMinutes: 30 },
  ],
};
const employees = [{ employeeId: '2', name: 'Colaborador de prueba', uid: '52' }];
const punches = (date, times, employeeId = '2') => times.map((time, index) => ({
  id: date + '-' + employeeId + '-' + index, employeeId, deviceUserId: employeeId,
  timestamp: date + 'T' + time + ':00',
}));
const detail = (row, id) => row.breakDetails.find(value => value.id === id);
async function calculate(date, times, custom = settings) {
  const api = await helpers;
  return api.buildDailySummary(punches(date, times), employees, custom)[0];
}

test('Saturday lunch is explicitly not applicable and cannot turn the final 15:00 departure into a missing meal return', async () => {
  const row = await calculate('2027-01-09', ['08:00', '10:00', '10:30', '15:00']);
  assert.equal(row.status, 'A tiempo');
  assert.equal(row.isIncomplete, false);
  assert.equal(row.hasFinalPunch, true);
  assert.equal(row.incompleteBreaks, 0);
  assert.equal(row.breakMinutes, 30);
  assert.equal(row.breakExcessMinutes, 0);
  assert.equal(row.overtimeMinutes, 0);
  assert.equal(detail(row, 'desayuno').status, 'Correcto');
  assert.deepEqual(detail(row, 'almuerzo'), { id: 'almuerzo', name: 'Almuerzo', applicable: false,
    durationMinutes: 0, allowedMinutes: 0, excessMinutes: 0, status: 'No aplica' });
  assert.equal(row.classifiedEvents.at(-1).eventType, 'Salida');
});

test('Saturday end times inside the lunch window remain final departures, with or without breakfast punches', async () => {
  for (const end of ['13:00', '15:00']) {
    const row = await calculate('2027-01-09', ['08:00', end], { ...settings, satShiftEnd: end });
    assert.equal(row.isIncomplete, false);
    assert.equal(row.status, 'A tiempo');
    assert.equal(row.breakExcessMinutes, 0);
    assert.equal(detail(row, 'almuerzo').status, 'No aplica');
  }
});

test('Saturday breakfast excess and missing returns remain real incidents while lunch filters stay empty', async () => {
  const api = await helpers;
  const excess = await calculate('2027-01-09', ['08:00', '10:00', '10:45', '15:00']);
  const incomplete = await calculate('2027-01-09', ['08:00', '10:00', '15:00']);
  assert.equal(excess.breakExcessMinutes, 15);
  assert.equal(excess.status, 'Exceso descanso');
  assert.equal(excess.isIncomplete, false);
  assert.equal(excess.overtimeMinutes, 0);
  assert.equal(incomplete.incompleteBreaks, 1);
  assert.equal(incomplete.isIncomplete, true);
  assert.equal(detail(incomplete, 'desayuno').status, 'Incompleto');
  const rows = [excess, incomplete];
  assert.equal(api.filterAndSortDailyRows(rows, 'breakfast-excess').length, 1);
  assert.equal(api.filterAndSortDailyRows(rows, 'breakfast-incomplete').length, 1);
  assert.deepEqual(api.filterAndSortDailyRows(rows, 'lunch-excess'), []);
  assert.deepEqual(api.filterAndSortDailyRows(rows, 'lunch-incomplete'), []);
});

test('Saturday midday punches are preserved without creating lunch movements or lunch excess', async () => {
  const api = await helpers;
  const events = punches('2027-01-09', ['08:00', '10:00', '10:30', '13:00', '14:15', '15:00']);
  const before = JSON.stringify(events);
  const [row] = api.buildDailySummary(events, employees, settings);
  assert.equal(row.rawPunchCount, 6);
  assert.equal(row.punchCount, 6);
  assert.equal(row.status, 'A tiempo');
  assert.equal(row.breakExcessMinutes, 0);
  const classified = api.enrichAttendanceEvents(events, employees, settings);
  assert.equal(classified.length, events.length);
  assert.equal(classified.some(event => /almuerzo/i.test(event.eventType)), false);
  assert.equal(JSON.stringify(events), before);
});

test('weekday and scheduled Sunday lunch still enforce duration and missing returns', async () => {
  for (const date of ['2027-01-08', '2027-01-10']) {
    const configured = { ...settings, sundayEnabled: true, sunShiftStart: '08:00', sunShiftEnd: '17:00' };
    const excess = await calculate(date, ['08:00', '10:00', '10:30', '13:00', '13:45', '17:00'], configured);
    const incomplete = await calculate(date, ['08:00', '13:00', '17:00'], configured);
    assert.equal(detail(excess, 'almuerzo').status, 'Exceso');
    assert.equal(detail(excess, 'almuerzo').excessMinutes, 15);
    assert.equal(excess.breakExcessMinutes, 15);
    assert.equal(detail(incomplete, 'almuerzo').status, 'Incompleto');
    assert.equal(incomplete.isIncomplete, true);
  }
});

test('the exception does not rewrite legacy calculations or a future effective date', async () => {
  for (const [date, configured] of [
    ['2026-12-26', settings],
    ['2027-01-09', { ...settings, breakRulesEffectiveFrom: '2027-02-01' }],
  ]) {
    const row = await calculate(date, ['08:00', '15:00'], configured);
    assert.equal(row.breakRulesApplied, false);
    assert.deepEqual(row.breakDetails, []);
    assert.equal(row.status, 'A tiempo');
  }
});

test('a configured group keeps Saturday hours, early departures and the daily 50-minute overtime threshold', async () => {
  const api = await helpers;
  const staff = [{ ...employees[0], scheduleAssignments: [{ effectiveFrom: '2027-01-01', groupId: 'early' }] }];
  const configured = { ...settings, reportScheduleGroups: [{ id: 'early', name: 'Temprano', versions: [
    { effectiveFrom: '2027-01-01', settings: { ...settings, satShiftStart: '07:00', satShiftEnd: '13:00' } },
  ] }] };
  const [early] = api.buildDailySummary(punches('2027-01-09', ['07:00', '12:45']), staff, configured);
  const [extra] = api.buildDailySummary(punches('2027-01-09', ['07:00', '13:50']), staff, configured);
  assert.equal(early.scheduleName, 'Temprano');
  assert.equal(early.earlyLeaveMinutes, 15);
  assert.equal(early.isIncomplete, false);
  assert.equal(extra.overtimeMinutes, 60);
  assert.equal(extra.isIncomplete, false);
  assert.equal(detail(extra, 'almuerzo').status, 'No aplica');
});

test('Saturday overnight shifts apply the exception to the workday, not the Sunday departure date', async () => {
  const api = await helpers;
  const [row] = api.buildDailySummary([
    { employeeId: '2', timestamp: '2027-01-09T22:00:00' },
    { employeeId: '2', timestamp: '2027-01-10T06:00:00' },
  ], employees, { ...settings, shiftStart: '22:00', shiftEnd: '06:00', satShiftStart: '22:00', satShiftEnd: '06:00' });
  assert.equal(row.dateKey, '2027-01-09');
  assert.equal(row.workedMinutes, 480);
  assert.equal(row.status, 'A tiempo');
  assert.equal(detail(row, 'almuerzo').status, 'No aplica');
});

test('IDs, UID metadata, raw punches and saved settings remain unchanged and absent lunch rules still show not applicable', async () => {
  const api = await helpers;
  const staff = [...employees, { employeeId: '52', uid: '2', name: 'Otro colaborador' }];
  const events = [...punches('2027-01-09', ['08:00', '15:00']), ...punches('2027-01-09', ['08:05', '15:00'], '52')];
  const before = JSON.stringify({ staff, events, settings });
  const rows = api.buildDailySummary(events, staff, settings);
  assert.deepEqual(rows.map(row => row.employeeId), ['2', '52']);
  assert.equal(rows.every(row => detail(row, 'almuerzo').status === 'No aplica'), true);
  assert.equal(JSON.stringify({ staff, events, settings }), before);
  const noRules = await calculate('2027-01-09', ['08:00', '15:00'], { ...settings, breakRules: [] });
  assert.equal(detail(noRules, 'almuerzo').status, 'No aplica');
  const disabled = await calculate('2027-01-09', ['08:00', '15:00'], { ...settings,
    breakRules: settings.breakRules.map(rule => ({ ...rule, enabled: false })) });
  assert.equal(detail(disabled, 'almuerzo').status, 'No aplica');
});

test('the actual principal PDF table prints Saturday lunch as No aplica without annexes or demonstration notes', async () => {
  const api = await helpers;
  const app = fs.readFileSync(path.join(__dirname, '../src/App.jsx'), 'utf8');
  const functions = parse(app, { sourceType: 'module', plugins: ['jsx'] }).program.body
    .filter(node => node.type === 'FunctionDeclaration' && ['drawAsistoPdfBrand', 'breakDetailLabel', 'drawEmployeePage'].includes(node.id.name))
    .map(node => app.slice(node.start, node.end)).join('\n');
  const events = [
    ...punches('2027-01-08', ['08:00', '10:00', '10:30', '13:00', '13:45', '17:00']),
    ...punches('2027-01-09', ['08:00', '10:00', '10:30', '15:00']),
    ...punches('2027-01-11', ['08:00', '10:00', '10:30', '13:00', '13:30', '17:00']),
  ];
  const rows = api.buildDailySummary(events, employees, settings);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'letter' });
  const texts = [];
  const originalText = doc.text.bind(doc);
  doc.text = (value, ...args) => { texts.push(String(value)); return originalText(value, ...args); };
  const tables = [];
  const context = vm.createContext({ ...api,
    asistoPdfLogo: 'data:image/png;base64,' + fs.readFileSync(path.join(__dirname, '../src/assets/asisto-logo-pdf.png')).toString('base64'),
    autoTable(pdf, options) { tables.push(options); autoTable(pdf, options); },
  });
  vm.runInContext(functions, context);
  context.drawEmployeePage(doc, { employeeId: '2', employeeName: employees[0].name, empRows: rows,
    empTotal: api.buildEmployeeTotals(rows)[0], range: { from: '2027-01-08', to: '2027-01-11' },
    schedule: settings, device: { name: 'Pruebas' }, includeBreaks: true });
  assert.equal(tables.length, 1);
  const table = tables[0];
  const lunch = table.head[0].indexOf('Almuerzo\nSalida / regreso');
  const breakfast = table.head[0].indexOf('Desayuno\nSalida / regreso');
  assert.equal(table.body[0][lunch], '13:00 / 13:45\n45 min (+15)');
  assert.equal(table.body[1][lunch], 'No aplica');
  assert.equal(table.body[1][breakfast], '10:00 / 10:30\n30 min (+0)');
  assert.equal(table.body[1].at(-1), 'A tiempo');
  assert.equal(table.body[2][lunch], '13:00 / 13:30\n30 min (+0)');
  assert.equal(doc.getNumberOfPages(), 1);
  assert.equal(texts.some(text => /Detalle de checadas|DATOS FICTICIOS|AJUSTE PROPUESTO/i.test(text)), false);
  assert.ok(doc.lastAutoTable.columns.reduce((sum, column) => sum + column.width, 0) <= 713);
  if (process.env.ASISTENCIA_QA_PDF_SATURDAY) {
    fs.writeFileSync(process.env.ASISTENCIA_QA_PDF_SATURDAY, Buffer.from(doc.output('arraybuffer')));
  }
});
