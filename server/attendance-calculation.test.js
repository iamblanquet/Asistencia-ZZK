const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.resolve(__dirname, '../src/utils/attendance.js'), 'utf8')
  .replace(/export function\s+/g, 'function ');
const attendance = new Function(`${source}\nreturn { buildDailySummary, buildEmployeeTotals };`)();

const settings = {
  shiftStart: '08:30',
  shiftEnd: '18:00',
  satShiftStart: '08:30',
  satShiftEnd: '15:00',
  graceMinutes: 15,
  breakRulesEffectiveFrom: '2027-01-01',
  duplicateWindowMinutes: 2,
  breakRules: [
    { id: 'desayuno', name: 'Desayuno', enabled: true, windowStart: '09:30', windowEnd: '11:00', allowedMinutes: 30 },
    { id: 'almuerzo', name: 'Almuerzo', enabled: true, windowStart: '13:00', windowEnd: '15:30', allowedMinutes: 30 },
  ],
};

function events(date, times) {
  return times.map((time, index) => ({
    id: `${date}-${index}`,
    employeeId: '1',
    employeeName: 'Ana',
    timestamp: `${date}T${time}:00`,
  }));
}

function calculate(date, times, customSettings = settings) {
  return attendance.buildDailySummary(events(date, times), [{ employeeId: '1', name: 'Ana' }], customSettings)[0];
}

test('legacy dates preserve the old calculation', () => {
  const day = calculate('2026-12-31', ['08:40', '17:00']);
  assert.equal(day.breakRulesApplied, false);
  assert.equal(day.breakExcessMinutes, 0);
  assert.equal(day.isLate, false);
  assert.equal(day.isEarlyLeave, true);
  assert.equal(day.status, 'S. Temprana');
});

test('breakfast and lunch charge the full excess once its ten-minute threshold is reached', () => {
  const day = calculate('2027-01-01', ['08:30', '10:00', '10:40', '14:05', '14:29', '18:00']);
  assert.equal(day.breakRulesApplied, true);
  assert.equal(day.breakDetails[0].durationMinutes, 40);
  assert.equal(day.breakDetails[0].excessMinutes, 10);
  assert.equal(day.breakDetails[1].durationMinutes, 24);
  assert.equal(day.breakDetails[1].excessMinutes, 0);
  assert.equal(day.breakExcessMinutes, 10);
  assert.equal(day.isIncomplete, false);
});

test('complete breaks below the threshold preserve their duration without an excess incident', () => {
  const day = calculate('2027-01-04', ['08:30', '10:00', '10:37', '14:00', '14:39', '18:00']);
  assert.deepEqual(day.breakDetails.map(detail => detail.durationMinutes), [37, 39]);
  assert.equal(day.breakExcessMinutes, 0);
  assert.equal(day.status, 'A tiempo');
});

test('a repeated entrance punch is ignored as duplicate', () => {
  const day = calculate('2027-01-02', ['08:30', '08:31', '18:00']);
  assert.equal(day.duplicatePunchCount, 1);
  assert.equal(day.punchCount, 2);
  assert.equal(day.breakExcessMinutes, 0);
  assert.equal(day.isIncomplete, false);
});

test('a missing break return is incomplete and has no excess', () => {
  const day = calculate('2027-01-03', ['08:30', '10:00', '18:00']);
  assert.equal(day.incompleteBreaks, 1);
  assert.equal(day.breakExcessMinutes, 0);
  assert.equal(day.isIncomplete, true);
  assert.equal(day.status, 'Incompleto');
});

test('employee totals include break excess without changing worked minutes', () => {
  const day = calculate('2027-01-04', ['08:30', '10:00', '10:45', '18:00']);
  const [total] = attendance.buildEmployeeTotals([day]);
  assert.equal(total.breakExcessMinutes, 15);
  assert.equal(total.workedMinutes, day.workedMinutes);
});
