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
const app = fs.readFileSync(path.join(__dirname, '../src/App.jsx'), 'utf8');
const functions = parse(app, { sourceType: 'module', plugins: ['jsx'] }).program.body
  .filter(node => node.type === 'FunctionDeclaration'
    && ['drawAsistoPdfBrand', 'breakDetailLabel', 'drawEmployeePage', 'drawSummaryPage'].includes(node.id.name))
  .map(node => app.slice(node.start, node.end)).join('\n');
const settings = {
  shiftStart: '08:00', shiftEnd: '17:00', satShiftStart: '08:00', satShiftEnd: '15:00',
  graceMinutes: 15, sundayEnabled: false, breakRulesEffectiveFrom: '2027-01-01', duplicateWindowMinutes: 2,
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

async function renderer(events) {
  const api = await helpers;
  const rows = api.buildDailySummary(events, employees, settings);
  const tables = [];
  const context = vm.createContext({ ...api,
    asistoPdfLogo: 'data:image/png;base64,' + fs.readFileSync(path.join(__dirname, '../src/assets/asisto-logo-pdf.png')).toString('base64'),
    autoTable(pdf, options) { tables.push(options); autoTable(pdf, options); },
  });
  vm.runInContext(functions, context);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'letter' });
  const totals = api.buildEmployeeTotals(rows);
  const args = { employeeId: '2', employeeName: employees[0].name, empRows: rows,
    empTotal: totals[0], range: { from: rows[0].dateKey, to: rows.at(-1).dateKey },
    schedule: settings, device: { name: 'Pruebas' }, includeBreaks: rows.some(row => row.breakRulesApplied) };
  return { api, rows, tables, context, doc, totals, args };
}

test('derived break timestamps use the original effective punches without changing IDs, events or calculations', async () => {
  const api = await helpers;
  const events = punches('2027-01-08', ['08:00', '10:00', '10:01', '10:30', '13:00', '13:45', '17:00']);
  const before = JSON.stringify(events);
  const [row] = api.buildDailySummary(events, employees, settings);
  const breakfast = row.breakDetails.find(detail => detail.id === 'desayuno');
  const lunch = row.breakDetails.find(detail => detail.id === 'almuerzo');
  assert.equal(breakfast.exitTimestamp, new Date(events[1].timestamp).toISOString());
  assert.equal(breakfast.returnTimestamp, new Date(events[3].timestamp).toISOString());
  assert.equal(lunch.exitTimestamp, new Date(events[4].timestamp).toISOString());
  assert.equal(lunch.returnTimestamp, new Date(events[5].timestamp).toISOString());
  assert.equal(row.employeeId, '2');
  assert.equal(row.duplicatePunchCount, 1);
  assert.equal(row.breakMinutes, 75);
  assert.equal(row.breakExcessMinutes, 15);
  assert.equal(row.workedMinutes, 540);
  assert.equal(row.overtimeMinutes, 0);
  assert.equal(JSON.stringify(events), before);
});

test('a missing break return retains its actual exit and never borrows the final work departure', async () => {
  const sample = await renderer(punches('2027-01-08', ['08:00', '10:00', '10:30', '13:00', '17:00']));
  const detail = sample.rows[0].breakDetails.find(value => value.id === 'almuerzo');
  assert.equal(detail.exitTimestamp, new Date('2027-01-08T13:00:00').toISOString());
  assert.equal(detail.returnTimestamp, null);
  assert.equal(detail.status, 'Incompleto');
  assert.equal(sample.context.breakDetailLabel(sample.rows[0], 'almuerzo', true), '13:00 / -\nIncompleto');
  assert.equal(sample.api.timeLabel(sample.rows[0].lastPunch), '17:00');
});

test('PDF distinguishes the last break movement from a real final departure on an incomplete day', async () => {
  for (const [times, expected] of [[['08:00', '10:00'], '-'], [['08:00', '13:00', '17:00'], '17:00']]) {
    const sample = await renderer(punches('2027-01-08', times));
    sample.context.drawEmployeePage(sample.doc, sample.args);
    const table = sample.tables[0];
    assert.equal(table.body[0][table.head[0].indexOf('Salida')], expected);
    assert.equal(sample.rows[0].isIncomplete, true);
  }
});

test('the main PDF prints breakfast and lunch exit/return times without an extra-discount column or annex', async () => {
  const sample = await renderer([
    ...punches('2027-01-08', ['08:00', '10:00', '10:30', '13:00', '13:45', '17:00']),
    ...punches('2027-01-09', ['08:00', '10:00', '10:30', '15:00']),
    ...punches('2027-01-11', ['08:00', '10:00', '10:30', '13:00', '17:00']),
  ]);
  sample.context.drawEmployeePage(sample.doc, sample.args);
  assert.equal(sample.tables.length, 1);
  const table = sample.tables[0];
  assert.equal(table.head[0].length, 14);
  assert.equal(table.head[0].includes('Desc. extra'), false);
  const breakfast = table.head[0].indexOf('Desayuno\nSalida / regreso');
  const lunch = table.head[0].indexOf('Almuerzo\nSalida / regreso');
  assert.equal(table.body[0][breakfast], '10:00 / 10:30\n30 min (+0)');
  assert.equal(table.body[0][lunch], '13:00 / 13:45\n45 min (+15)');
  assert.equal(table.body[1][lunch], 'No aplica');
  assert.equal(table.body[2][lunch], '13:00 / -\nIncompleto');
  assert.ok(table.body.every(row => row.length === 14));
  assert.equal(sample.doc.getNumberOfPages(), 1);
  assert.ok(sample.doc.lastAutoTable.columns.reduce((sum, column) => sum + column.width, 0) <= 713);
  sample.doc.setFont('helvetica', 'bold');
  sample.doc.setFontSize(7);
  assert.ok(table.columnStyles[6].cellWidth >= sample.doc.getTextWidth('Retardo') + 6);
  if (process.env.ASISTENCIA_QA_PDF_BREAK_TIMES) {
    fs.writeFileSync(process.env.ASISTENCIA_QA_PDF_BREAK_TIMES, Buffer.from(sample.doc.output('arraybuffer')));
  }
});

test('the general PDF summary also removes extra discount while preserving its other totals', async () => {
  const sample = await renderer(punches('2027-01-08', ['08:00', '10:00', '10:45', '13:00', '13:30', '17:00']));
  sample.context.drawSummaryPage(sample.doc, { totals: sample.totals, range: sample.args.range,
    device: sample.args.device, includeBreaks: true });
  const table = sample.tables[0];
  assert.equal(table.head[0].length, 10);
  assert.equal(table.body[0].length, 10);
  assert.equal(table.head[0].includes('Desc. extra'), false);
  assert.equal(table.body[0][3], '09:00');
  assert.equal(sample.totals[0].breakExcessMinutes, 15);
});

test('PDF durations and excess labels respect the threshold and complete minutes with real times and Saturday No aplica', async () => {
  const sample = await renderer([
    { id: 'fri-entry', employeeId: '2', timestamp: '2027-01-08T08:00:00' },
    { id: 'fri-breakfast-out', employeeId: '2', timestamp: '2027-01-08T10:00:00' },
    { id: 'fri-breakfast-in', employeeId: '2', timestamp: '2027-01-08T10:30:59' },
    { id: 'fri-lunch-out', employeeId: '2', timestamp: '2027-01-08T13:00:00' },
    { id: 'fri-lunch-in', employeeId: '2', timestamp: '2027-01-08T13:40:00' },
    { id: 'fri-exit', employeeId: '2', timestamp: '2027-01-08T17:00:00' },
    { id: 'sat-entry', employeeId: '2', timestamp: '2027-01-09T08:00:00' },
    { id: 'sat-breakfast-out', employeeId: '2', timestamp: '2027-01-09T10:00:00' },
    { id: 'sat-breakfast-in', employeeId: '2', timestamp: '2027-01-09T10:39:59' },
    { id: 'sat-exit', employeeId: '2', timestamp: '2027-01-09T15:00:00' },
  ]);
  sample.context.drawEmployeePage(sample.doc, sample.args);
  const table = sample.tables[0];
  const breakfast = table.head[0].indexOf('Desayuno\nSalida / regreso');
  const lunch = table.head[0].indexOf('Almuerzo\nSalida / regreso');
  assert.equal(table.body[0][breakfast], '10:00 / 10:30\n30 min (+0)');
  assert.equal(table.body[0][lunch], '13:00 / 13:40\n40 min (+10)');
  assert.equal(table.body[1][breakfast], '10:00 / 10:39\n39 min (+0)');
  assert.equal(table.body[1][lunch], 'No aplica');
  assert.equal(table.body[1].at(-1), 'A tiempo');
  assert.equal(sample.totals[0].breakExcessMinutes, 10);
  assert.equal(table.head[0].includes('Desc. extra'), false);
  if (process.env.ASISTENCIA_QA_PDF_PRECISION) {
    fs.writeFileSync(process.env.ASISTENCIA_QA_PDF_PRECISION, Buffer.from(sample.doc.output('arraybuffer')));
  }
});

test('historical PDFs retain their original columns and mixed periods do not invent old break times', async () => {
  const historical = await renderer(punches('2026-12-31', ['08:00', '17:00']));
  historical.context.drawEmployeePage(historical.doc, historical.args);
  assert.equal(historical.tables[0].head[0].length, 12);
  const mixed = await renderer([
    ...punches('2026-12-31', ['08:00', '17:00']),
    ...punches('2027-01-09', ['08:00', '15:00']),
  ]);
  mixed.context.drawEmployeePage(mixed.doc, mixed.args);
  const head = mixed.tables[0].head[0];
  assert.equal(mixed.tables[0].body[0][head.indexOf('Desayuno\nSalida / regreso')], '-');
  assert.equal(mixed.tables[0].body[0][head.indexOf('Almuerzo\nSalida / regreso')], '-');
  assert.equal(mixed.tables[0].body[1][head.indexOf('Almuerzo\nSalida / regreso')], 'No aplica');
});

test('on-screen duration labels remain unchanged and unavailable timestamps never become fabricated hours', async () => {
  const sample = await renderer(punches('2027-01-08', ['08:00', '10:00', '10:30', '17:00']));
  assert.equal(sample.context.breakDetailLabel(sample.rows[0], 'desayuno'), '30 min (+0)');
  assert.equal(sample.context.breakDetailLabel(sample.rows[0], 'almuerzo', true), '-');
  const missingTimestamps = { breakRulesApplied: true, breakDetails: [
    { id: 'desayuno', durationMinutes: 30, excessMinutes: 0, status: 'Correcto' },
  ] };
  assert.equal(sample.context.breakDetailLabel(missingTimestamps, 'desayuno', true), '- / -\n30 min (+0)');
});
