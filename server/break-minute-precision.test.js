const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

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
const employees = [{ employeeId: '2', uid: '52', name: 'Colaborador de prueba' }];
const punches = (times, date = '2027-01-04') => times.map((time, index) => ({
  id: date + '-' + index, employeeId: '2', deviceUserId: '2', timestamp: date + 'T' + time,
}));
async function calculate(times, custom = settings, date) {
  const api = await helpers;
  return api.buildDailySummary(punches(times, date), employees, custom)[0];
}

test('breakfast and lunch charge the full excess only at the ten-minute threshold, then use complete minutes', async () => {
  const boundaries = [
    ['29:59', 29, 0], ['30:00', 30, 0], ['30:29', 30, 0], ['30:30', 30, 0],
    ['30:59', 30, 0], ['31:00', 31, 0], ['31:59', 31, 0],
    ['39:59', 39, 0], ['39:59.999', 39, 0],
    ['40:00', 40, 10], ['40:59', 40, 10], ['41:00', 41, 11], ['41:59', 41, 11],
    ['49:59', 49, 19], ['50:00', 50, 20],
  ];
  for (const [id, hour] of [['desayuno', '10'], ['almuerzo', '13']]) {
    for (const [offset, duration, excess] of boundaries) {
      const row = await calculate(['08:00:00', hour + ':00:00', hour + ':' + offset, '17:00:00']);
      const detail = row.breakDetails.find(value => value.id === id);
      assert.equal(detail.durationMinutes, duration, id + ' duration at ' + offset);
      assert.equal(detail.excessMinutes, excess, id + ' excess at ' + offset);
      assert.equal(detail.status, excess ? 'Exceso' : 'Correcto');
      assert.equal(row.breakExcessMinutes, excess);
    }
  }
});

test('subthreshold time and partial minutes never accumulate across breaks or days and raw timestamps stay unchanged', async () => {
  const api = await helpers;
  const events = punches(['08:00:00', '10:00:00', '10:30:59', '13:00:00', '13:30:59', '17:00:00']);
  const before = JSON.stringify(events);
  const [row] = api.buildDailySummary(events, employees, settings);
  assert.equal(row.breakExcessMinutes, 0);
  assert.equal(row.breakMinutes, 60);
  assert.equal(row.status, 'A tiempo');
  assert.equal(row.employeeId, '2');
  assert.equal(row.breakDetails[0].returnTimestamp, new Date(events[2].timestamp).toISOString());
  assert.equal(row.breakDetails[1].returnTimestamp, new Date(events[4].timestamp).toISOString());
  assert.equal(JSON.stringify(events), before);
  const below = await calculate(['08:00:00', '10:00:00', '10:39:59', '13:00:00', '13:39:59', '17:00:00'], settings, '2027-01-05');
  assert.equal(below.breakExcessMinutes, 0);
  const charged = await calculate(['08:00:00', '10:00:00', '10:40:59', '13:00:00', '13:41:59', '17:00:00'], settings, '2027-01-06');
  assert.equal(charged.breakExcessMinutes, 21);
  const totals = api.buildEmployeeTotals([row, below, charged]);
  assert.equal(totals[0].breakExcessMinutes, 21);
});

test('the threshold follows each break allowance and incident filters do not report subthreshold time', async () => {
  const api = await helpers;
  const configured = { ...settings, breakRules: settings.breakRules.map(rule => ({ ...rule,
    allowedMinutes: rule.id === 'desayuno' ? 20 : 45 })) };
  const below = await calculate(['08:00:00', '10:00:00', '10:29:59', '13:00:00', '13:54:59', '17:00:00'], configured);
  const charged = await calculate(['08:00:00', '10:00:00', '10:30:00', '13:00:00', '13:55:00', '17:00:00'], configured, '2027-01-05');
  assert.equal(below.breakExcessMinutes, 0);
  assert.equal(charged.breakExcessMinutes, 20);
  for (const filter of ['breakfast-excess', 'lunch-excess', 'break-excess']) {
    assert.deepEqual(api.filterAndSortDailyRows([below, charged], filter), [charged]);
  }
  for (const filter of ['breakfast-exit', 'breakfast-return', 'lunch-exit', 'lunch-return']) {
    assert.equal(api.filterAndSortDailyRows([below, charged], filter).length, 2);
  }
});

test('fractional configured allowances use the real allowance plus ten minutes before charging full excess', async () => {
  const configured = { ...settings, breakRules: settings.breakRules.map(rule => ({ ...rule, allowedMinutes: 30.5 })) };
  const below = await calculate(['08:00:00', '10:00:00', '10:40:29', '17:00:00'], configured);
  const complete = await calculate(['08:00:00', '10:00:00', '10:40:30', '17:00:00'], configured);
  const partial = await calculate(['08:00:00', '10:00:00', '10:41:29', '17:00:00'], configured);
  assert.equal(below.breakExcessMinutes, 0);
  assert.equal(complete.breakExcessMinutes, 10);
  assert.equal(partial.breakExcessMinutes, 10);
});

test('Saturday not-applicable lunch, missing returns and historical calculations retain their existing rules', async () => {
  const saturday = await calculate(['08:00:00', '10:00:00', '10:30:59', '15:00:00'], settings, '2027-01-09');
  assert.equal(saturday.status, 'A tiempo');
  assert.equal(saturday.breakExcessMinutes, 0);
  assert.equal(saturday.breakDetails.find(detail => detail.id === 'almuerzo').status, 'No aplica');
  const incomplete = await calculate(['08:00:00', '10:00:00', '17:00:00']);
  assert.equal(incomplete.status, 'Incompleto');
  assert.equal(incomplete.breakExcessMinutes, 0);
  assert.equal(incomplete.breakDetails[0].returnTimestamp, null);
  const legacy = await calculate(['08:00:00', '10:00:00', '10:30:59', '17:00:00'], settings, '2026-12-31');
  assert.equal(legacy.breakRulesApplied, false);
  assert.deepEqual(legacy.breakDetails, []);
});

test('entry grace, early leave and the daily 50-minute overtime threshold are not changed by break precision', async () => {
  const row = await calculate(['08:16:30', '10:00:00', '10:30:59', '13:00:00', '13:30:59', '16:59:29']);
  assert.equal(row.lateMinutes, 17);
  assert.equal(row.isLate, true);
  assert.equal(row.earlyLeaveMinutes, 1);
  assert.equal(row.isEarlyLeave, true);
  assert.equal(row.workedMinutes, 523);
  assert.equal(row.breakExcessMinutes, 0);
  for (const [exit, extra] of [['17:49:59', 0], ['17:50:00', 60]]) {
    const day = await calculate(['08:00:00', '10:00:00', '10:30:59', exit]);
    assert.equal(day.overtimeMinutes, extra);
  }
});
