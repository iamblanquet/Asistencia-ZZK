const MINUTE = 60 * 1000;
const PUNCH_ATTEMPT_WINDOW = 5 * MINUTE;
const DEFAULT_BREAK_RULES_EFFECTIVE_FROM = '2027-01-01';
const DEFAULT_DUPLICATE_WINDOW_MINUTES = 2;
const BREAK_EXCESS_THRESHOLD_MINUTES = 10;
const DEFAULT_BREAK_RULES = [
  { id: 'desayuno', name: 'Desayuno', enabled: true, windowStart: '09:30', windowEnd: '11:00', allowedMinutes: 30 },
  { id: 'almuerzo', name: 'Almuerzo', enabled: true, windowStart: '13:00', windowEnd: '15:30', allowedMinutes: 30 },
];

export function reportBreakSettings(settings = {}) {
  return {
    breakRulesEffectiveFrom: settings.breakRulesEffectiveFrom || DEFAULT_BREAK_RULES_EFFECTIVE_FROM,
    duplicateWindowMinutes: settings.duplicateWindowMinutes ?? DEFAULT_DUPLICATE_WINDOW_MINUTES,
    breakRules: normalizeBreakRules(settings),
  };
}

export function breakPunchLabel(row, breakId, movement) {
  if (!row.breakRulesApplied) return '-';
  const detail = (row.breakDetails || []).find(item => item.id === breakId);
  if (!detail) return '-';
  if (detail.applicable === false || detail.status === 'No aplica') return 'No aplica';
  const timestamp = movement === 'exit' ? detail.exitTimestamp : movement === 'return' ? detail.returnTimestamp : null;
  return timestamp ? timeLabel(timestamp) : '-';
}

export function finalPunchLabel(row) {
  if (!row.lastPunch || !(row.hasFinalPunch ?? !row.isIncomplete)) return '-';
  const timestamp = +new Date(row.lastPunch);
  const isBreakMovement = row.breakRulesApplied && (row.breakDetails || []).some(detail =>
    [detail.exitTimestamp, detail.returnTimestamp].some(value => value && +new Date(value) === timestamp));
  return isBreakMovement ? '-' : timeLabel(row.lastPunch);
}

export function todayInputValue() {
  return toInputDate(new Date());
}

export function addDays(dateKey, amount) {
  const date = parseInputDate(dateKey);
  date.setDate(date.getDate() + amount);
  return toInputDate(date);
}

export function toInputDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function parseInputDate(dateKey) {
  const [year, month, day] = dateKey.split('-').map(Number);
  return new Date(year, month - 1, day, 0, 0, 0, 0);
}

export function dateLabel(dateKey) {
  if (!dateKey) {
    return '';
  }
  const [year, month, day] = dateKey.split('-');
  return `${day}/${month}/${year}`;
}

export function dateTimeLabel(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  return `${dateLabel(toInputDate(date))} ${timeLabel(date)}`;
}

export function timeLabel(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function durationLabel(minutes) {
  const rounded = Math.round(minutes || 0);
  const sign = rounded < 0 ? '-' : '';
  const absolute = Math.abs(rounded);
  const hours = Math.floor(absolute / 60);
  const mins = absolute % 60;
  return `${sign}${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}

export function decimalHours(minutes) {
  return Number(((minutes || 0) / 60).toFixed(2));
}

export function normalizeSundaySchedule(settings) {
  // Versions created before optional Sundays used the weekday hours on Sunday.
  const legacy = settings.sundayEnabled === undefined;
  return { ...settings, sundayEnabled: settings.sundayEnabled !== false,
    sunShiftStart: legacy ? settings.shiftStart : (settings.sunShiftStart || settings.shiftStart),
    sunShiftEnd: legacy ? settings.shiftEnd : (settings.sunShiftEnd || settings.shiftEnd) };
}

export function resolveGeneralReportSchedule(settings, dateKey) {
  const version = [...(settings.generalReportSchedule?.versions || [])].filter(value => value.effectiveFrom <= dateKey)
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom)).at(-1);
  return normalizeSundaySchedule({ ...settings, ...normalizeSundaySchedule(version?.settings || settings),
    scheduleName: 'Horario general', scheduleGroupId: null });
}

export function resolveReportSchedule(employee, settings, dateKey) {
  const general = resolveGeneralReportSchedule(settings, dateKey);
  const assignment = [...(employee?.scheduleAssignments || [])]
    .filter(value => value.effectiveFrom <= dateKey)
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom)).at(-1);
  const group = settings.reportScheduleGroups?.find(value => value.id === assignment?.groupId);
  const version = [...(group?.versions || [])].filter(value => value.effectiveFrom <= dateKey)
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom)).at(-1);
  return version ? { ...general, ...normalizeSundaySchedule(version.settings), scheduleName: group.name, scheduleGroupId: group.id } : general;
}

export function buildDailySummary(events, employees, settings) {
  const employeeLookup = new Map(employees.map((employee) => [String(employee.employeeId), employee]));
  const grouped = new Map();

  for (const event of events) {
    const timestamp = new Date(event.timestamp);
    if (Number.isNaN(timestamp.getTime())) {
      continue;
    }

    const employeeId = String(event.employeeId || event.deviceUserId || '');
    const employee = employeeLookup.get(employeeId);
    const dateKey = workDateForEvent(timestamp, settings, employee);
    const key = `${employeeId}::${dateKey}`;

    if (!grouped.has(key)) {
      grouped.set(key, {
        dateKey,
        employeeId,
        employeeName: employee?.name || event.employeeName || `Colaborador ${employeeId}`,
        punches: [],
         eventRecords: [],
      });
    }

    grouped.get(key).punches.push(timestamp);
    grouped.get(key).eventRecords.push({ event, timestamp });
  }

  return Array.from(grouped.values())
    .map((day) => calculateDay(day, resolveReportSchedule(employeeLookup.get(day.employeeId), settings, day.dateKey)))
    .sort((a, b) => {
      const byDate = a.dateKey.localeCompare(b.dateKey);
      if (byDate !== 0) {
        return byDate;
      }
      return a.employeeId.localeCompare(b.employeeId, 'es', { numeric: true });
    });
}

export function buildEmployeeTotals(rows) {
  const totals = new Map();

  for (const row of rows) {
    if (!totals.has(row.employeeId)) {
      totals.set(row.employeeId, {
        employeeId: row.employeeId,
        employeeName: row.employeeName,
        days: 0,
        workedMinutes: 0,
        lateCount: 0,
        lateMinutes: 0,
        overtimeMinutes: 0,
        earlyLeaveCount: 0,
        earlyLeaveMinutes: 0,
        incompleteDays: 0,
        breakMinutes: 0,
        breakExcessMinutes: 0,
        incompleteBreaks: 0,
      });
    }

    const total = totals.get(row.employeeId);
    total.days += 1;
    total.workedMinutes += row.workedMinutes;
    total.lateCount += row.isLate ? 1 : 0;
    total.lateMinutes += row.isLate ? row.lateMinutes : 0;
    total.overtimeMinutes += row.overtimeMinutes;
    total.earlyLeaveCount += row.isEarlyLeave ? 1 : 0;
    total.earlyLeaveMinutes += row.earlyLeaveMinutes;
    total.incompleteDays += row.isIncomplete ? 1 : 0;
    total.breakMinutes += row.breakMinutes || 0;
    total.breakExcessMinutes += row.breakExcessMinutes || 0;
    total.incompleteBreaks += row.incompleteBreaks || 0;
  }

  return Array.from(totals.values()).sort((a, b) =>
    a.employeeId.localeCompare(b.employeeId, 'es', { numeric: true }),
  );
}

export function filterAndSortDailyRows(rows, status = 'all', descending = false) {
  const direction = descending ? -1 : 1;
  return rows.filter(row => matchesDailyStatus(row, status)).sort((a, b) => {
    const byDate = a.dateKey.localeCompare(b.dateKey);
    return direction * (byDate || a.employeeId.localeCompare(b.employeeId, 'es', { numeric: true }));
  });
}

function matchesDailyStatus(row, status) {
  const details = row.breakDetails || [];
  const hasMovement = (id, field) => details.some(detail => detail.id === id
    && detail.applicable !== false && detail.status !== 'No aplica' && Boolean(detail[field]));
  const hasExcess = id => details.some(detail => detail.id === id && detail.excessMinutes > 0);
  const isBreakIncomplete = id => details.some(detail => detail.id === id && detail.status === 'Incompleto');
  switch (status) {
    case 'all': return true;
    // Match incident flags so a combined status does not hide its individual incidents.
    case 'Retardo': return row.isLate ?? row.status === status;
    case 'S. Temprana': return row.isEarlyLeave ?? row.status === status;
    case 'Retardo + S.Temp.': return row.isLate != null && row.isEarlyLeave != null
      ? row.isLate && row.isEarlyLeave : row.status === status || row.status === 'Retardo + S. Temprana';
    case 'Incompleto': return row.isIncomplete ?? row.status === status;
    case 'Sin horario': return row.isScheduled === false || row.status === status;
    case 'breakfast-exit': return hasMovement('desayuno', 'exitTimestamp');
    case 'breakfast-return': return hasMovement('desayuno', 'returnTimestamp');
    case 'lunch-exit': return hasMovement('almuerzo', 'exitTimestamp');
    case 'lunch-return': return hasMovement('almuerzo', 'returnTimestamp');
    case 'break-excess': return row.breakExcessMinutes > 0 || details.some(detail => detail.excessMinutes > 0);
    case 'breakfast-excess': return hasExcess('desayuno');
    case 'lunch-excess': return hasExcess('almuerzo');
    case 'break-incomplete': return row.incompleteBreaks > 0 || details.some(detail => detail.status === 'Incompleto');
    case 'breakfast-incomplete': return isBreakIncomplete('desayuno');
    case 'lunch-incomplete': return isBreakIncomplete('almuerzo');
    default: return row.status === status;
  }
}

export function sortEventsNewestFirst(events) {
  return [...events].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
}

export function enrichAttendanceEvents(events, employees, settings) {
  const lookup = new Map(employees.map(employee => [String(employee.employeeId), employee]));
  const rows = new Map(buildDailySummary(events, employees, settings).map(row => [`${row.employeeId}::${row.dateKey}`, row]));
  return events.map(event => {
    const timestamp = new Date(event.timestamp);
    const employeeId = String(event.employeeId || event.deviceUserId || '');
    if (!Number.isFinite(timestamp.getTime())) return { ...event, eventType: 'Marcacion' };
    const dateKey = workDateForEvent(timestamp, settings, lookup.get(employeeId));
    const row = rows.get(`${employeeId}::${dateKey}`);
    const eventKey = event.id || timestamp.toISOString();
    const classified = row?.classifiedEvents?.find(value => String(value.eventId) === String(eventKey));
    const eventType = classified?.eventType || (+timestamp === +row?.firstPunch ? 'Entrada'
      : row?.lastPunch && +timestamp === +row.lastPunch ? (row.isEarlyLeave ? 'Salida Temprana' : 'Salida') : 'Marcación');
    return { ...event, eventType };
  });
}

function calculateDay(day, settings) {
  const punches = [...day.punches].sort((a, b) => a - b);
  return isBreakRulesActive(day.dateKey, settings)
    ? calculateDayWithBreaks(day, settings)
    : calculateLegacyDay(day, settings, punches);
}

function calculateLegacyDay(day, settings, punches) {
  const attempts = [];
  for (const punch of punches) {
    const previous = attempts[attempts.length - 1];
    // Preserve the historical five-minute attempt grouping before the new rule date.
    if (previous && punch - previous.first <= PUNCH_ATTEMPT_WINDOW) {
      previous.last = punch;
    } else {
      attempts.push({ first: punch, last: punch });
    }
  }
  const hasPair = attempts.length > 1;
  const firstPunch = attempts[0]?.first || null;
  const lastPunch = hasPair ? attempts[attempts.length - 1].last : null;
  const { shiftStart, shiftEnd, isScheduled } = shiftForDate(day.dateKey, settings);
  const scheduledStart = isScheduled ? parseDateTime(day.dateKey, shiftStart) : null;
  const scheduledEnd = isScheduled ? normalizeShiftEnd(day.dateKey, shiftStart, shiftEnd) : null;
  const graceMinutes = isScheduled ? Number(settings.graceMinutes || 0) : 0;
  const workedMinutes = hasPair ? Math.max(0, minutesBetween(firstPunch, lastPunch)) : 0;
  const scheduledMinutes = isScheduled ? Math.max(0, minutesBetween(scheduledStart, scheduledEnd)) : 0;
  const lateMinutes = isScheduled && firstPunch ? Math.max(0, minutesBetween(scheduledStart, firstPunch)) : 0;
  const isLate = isScheduled && hasPair && lateMinutes > graceMinutes;
  // Recognize each extra hour at 50 minutes, separately for each employee/workday.
  const overtimeMinutes = isScheduled && hasPair
    ? Math.max(0, Math.floor((lastPunch - scheduledEnd + 10 * MINUTE) / (60 * MINUTE))) * 60
    : 0;
  const earlyLeaveMinutes = isScheduled && hasPair ? Math.max(0, minutesBetween(lastPunch, scheduledEnd)) : 0;
  const isEarlyLeave = earlyLeaveMinutes > 0;
  const isIncomplete = isScheduled && !hasPair;

  return {
    ...day,
    punches,
    firstPunch,
    lastPunch,
    hasFinalPunch: hasPair,
    punchCount: punches.length,
    effectivePunchCount: attempts.length,
    rawPunchCount: punches.length,
    duplicatePunchCount: punches.length - attempts.length,
    workedMinutes,
    scheduledMinutes,
    isScheduled,
    lateMinutes,
    graceMinutes,
    shiftStart,
    shiftEnd,
    scheduleName: settings.scheduleName,
    scheduleGroupId: settings.scheduleGroupId,
    reportSchedule: { shiftStart: settings.shiftStart, shiftEnd: settings.shiftEnd,
      satShiftStart: settings.satShiftStart, satShiftEnd: settings.satShiftEnd,
      sundayEnabled: settings.sundayEnabled, sunShiftStart: settings.sunShiftStart, sunShiftEnd: settings.sunShiftEnd,
      graceMinutes: Number(settings.graceMinutes || 0) },
    isLate,
    overtimeMinutes,
    earlyLeaveMinutes,
    isEarlyLeave,
    isIncomplete,
    status: !isScheduled ? 'Sin horario' : isIncomplete
      ? 'Incompleto'
      : (isLate && isEarlyLeave)
        ? 'Retardo + S.Temp.'
        : isLate
          ? 'Retardo'
          : isEarlyLeave
            ? 'S. Temprana'
            : 'A tiempo',
    breakRulesApplied: false,
    breakMinutes: 0,
    breakExcessMinutes: 0,
    incompleteBreaks: 0,
    breakDetails: [],
    classifiedEvents: classifyLegacyEvents(day.eventRecords || [], firstPunch, lastPunch, isEarlyLeave),
  };
}

function calculateDayWithBreaks(day, settings) {
  const { shiftStart, shiftEnd, isScheduled } = shiftForDate(day.dateKey, settings);
  const scheduledStart = isScheduled ? parseDateTime(day.dateKey, shiftStart) : null;
  const scheduledEnd = isScheduled ? normalizeShiftEnd(day.dateKey, shiftStart, shiftEnd) : null;
  const graceMinutes = isScheduled ? Number(settings.graceMinutes || 0) : 0;
  const rawRecords = (day.eventRecords?.length
    ? day.eventRecords
    : day.punches.map(timestamp => ({ event: { timestamp: timestamp.toISOString() }, timestamp })))
    .slice()
    .sort((a, b) => a.timestamp - b.timestamp);
  const records = collapseDuplicateRecords(rawRecords, settings);
  const effectiveRecords = records.filter(record => !record.isDuplicate);
  const punches = effectiveRecords.map(record => record.timestamp);
  const firstPunch = punches[0] || null;
  const lastPunch = punches[punches.length - 1] || null;
  const hasPair = punches.length > 1;
  const lateMinutes = isScheduled && firstPunch ? Math.max(0, minutesBetween(scheduledStart, firstPunch)) : 0;
  const isLate = isScheduled && hasPair && lateMinutes > graceMinutes;
  const overtimeMinutes = isScheduled && hasPair
    ? Math.max(0, Math.floor((lastPunch - scheduledEnd + 10 * MINUTE) / (60 * MINUTE))) * 60
    : 0;
  const earlyLeaveMinutes = isScheduled && hasPair ? Math.max(0, minutesBetween(lastPunch, scheduledEnd)) : 0;
  const isEarlyLeave = earlyLeaveMinutes > 0;
  const breakAnalysis = isScheduled
    ? analyzeBreaks(effectiveRecords, day.dateKey, scheduledEnd, settings)
    : emptyBreakAnalysis();
  const isIncomplete = isScheduled && (
    punches.length <= 1
    || breakAnalysis.incompleteBreaks > 0
    || breakAnalysis.lastEventWasBreakReturn
  );

  return {
    ...day,
    punches,
    firstPunch,
    lastPunch,
    hasFinalPunch: hasPair && !breakAnalysis.lastEventWasBreakReturn,
    punchCount: punches.length,
    effectivePunchCount: punches.length,
    rawPunchCount: rawRecords.length,
    duplicatePunchCount: records.filter(record => record.isDuplicate).length,
    workedMinutes: hasPair ? Math.max(0, minutesBetween(firstPunch, lastPunch)) : 0,
    scheduledMinutes: isScheduled ? Math.max(0, minutesBetween(scheduledStart, scheduledEnd)) : 0,
    isScheduled,
    lateMinutes,
    graceMinutes,
    shiftStart,
    shiftEnd,
    scheduleName: settings.scheduleName,
    scheduleGroupId: settings.scheduleGroupId,
    reportSchedule: { shiftStart: settings.shiftStart, shiftEnd: settings.shiftEnd,
      satShiftStart: settings.satShiftStart, satShiftEnd: settings.satShiftEnd,
      sundayEnabled: settings.sundayEnabled, sunShiftStart: settings.sunShiftStart, sunShiftEnd: settings.sunShiftEnd,
      graceMinutes: Number(settings.graceMinutes || 0) },
    isLate,
    overtimeMinutes,
    earlyLeaveMinutes,
    isEarlyLeave,
    isIncomplete,
    status: buildStatus({ isScheduled, isIncomplete, isLate, isEarlyLeave, hasBreakExcess: breakAnalysis.breakExcessMinutes > 0 }),
    breakRulesApplied: true,
    breakMinutes: breakAnalysis.breakMinutes,
    breakExcessMinutes: breakAnalysis.breakExcessMinutes,
    incompleteBreaks: breakAnalysis.incompleteBreaks,
    breakDetails: breakAnalysis.breakDetails,
    classifiedEvents: classifyNewEvents(records, effectiveRecords, breakAnalysis, scheduledEnd),
  };
}

function buildStatus({ isScheduled, isIncomplete, isLate, isEarlyLeave, hasBreakExcess = false }) {
  if (!isScheduled) return 'Sin horario';
  if (isIncomplete) return 'Incompleto';
  const incidents = [];
  if (isLate) incidents.push('Retardo');
  if (isEarlyLeave) incidents.push('S. Temprana');
  if (hasBreakExcess) incidents.push('Exceso descanso');
  return incidents.length ? incidents.join(' + ') : 'A tiempo';
}

function emptyBreakAnalysis() {
  return { breakMinutes: 0, breakExcessMinutes: 0, incompleteBreaks: 0, breakDetails: [], classification: new Map(), lastEventWasBreakReturn: false };
}

function collapseDuplicateRecords(records, settings) {
  const duplicateWindowMinutes = Math.max(0, Number(settings.duplicateWindowMinutes ?? DEFAULT_DUPLICATE_WINDOW_MINUTES));
  let lastEffective = null;
  return records.map(record => {
    const isDuplicate = Boolean(
      lastEffective
      && duplicateWindowMinutes > 0
      && record.timestamp - lastEffective.timestamp <= duplicateWindowMinutes * MINUTE
      && record.timestamp >= lastEffective.timestamp,
    );
    if (!isDuplicate) lastEffective = record;
    return { ...record, isDuplicate, duplicateReason: isDuplicate ? 'Ventana de duplicado' : null };
  });
}

function analyzeBreaks(records, dateKey, scheduledEnd, settings) {
  const windows = getBreakWindows(dateKey, settings);
  const used = new Set();
  const classification = new Map();
  const breakDetails = [];
  let breakMinutes = 0;
  let breakExcessMinutes = 0;
  let incompleteBreaks = 0;
  let lastEventWasBreakReturn = false;

  for (const window of windows) {
    const exitIndex = records.findIndex((record, index) => (
      !used.has(index) && record.timestamp >= window.start && record.timestamp <= window.end
    ));
    if (exitIndex === -1) continue;
    const exit = records[exitIndex];
    used.add(exitIndex);
    classification.set(recordKey(exit), `Salida a ${window.name.toLowerCase()}`);
    const returnIndex = records.findIndex((record, index) => (
      index > exitIndex
      && !used.has(index)
      && record.timestamp > exit.timestamp
      && record.timestamp < scheduledEnd
      && !isStartOfAnotherBreakWindow(record.timestamp, window, windows)
    ));
    if (returnIndex === -1) {
      incompleteBreaks += 1;
      breakDetails.push({ id: window.id, name: window.name,
        exitTimestamp: exit.timestamp.toISOString(), returnTimestamp: null,
        durationMinutes: 0, allowedMinutes: window.allowedMinutes, excessMinutes: 0, status: 'Incompleto' });
      continue;
    }
    const returned = records[returnIndex];
    used.add(returnIndex);
    classification.set(recordKey(returned), `Regreso de ${window.name.toLowerCase()}`);
    const elapsedMinutes = Math.max(0, (returned.timestamp - exit.timestamp) / MINUTE);
    const durationMinutes = Math.floor(elapsedMinutes);
    const completedExcessMinutes = Math.max(0, Math.floor(elapsedMinutes - window.allowedMinutes));
    const excessMinutes = completedExcessMinutes >= BREAK_EXCESS_THRESHOLD_MINUTES ? completedExcessMinutes : 0;
    breakMinutes += durationMinutes;
    breakExcessMinutes += excessMinutes;
    lastEventWasBreakReturn = returnIndex === records.length - 1;
    breakDetails.push({ id: window.id, name: window.name,
      exitTimestamp: exit.timestamp.toISOString(), returnTimestamp: returned.timestamp.toISOString(),
      durationMinutes, allowedMinutes: window.allowedMinutes, excessMinutes, status: excessMinutes > 0 ? 'Exceso' : 'Correcto' });
  }
  if (!isBreakApplicable(dateKey, 'almuerzo')) {
    breakDetails.push({ id: 'almuerzo', name: 'Almuerzo', applicable: false,
      durationMinutes: 0, allowedMinutes: 0, excessMinutes: 0, status: 'No aplica' });
  }
  return { breakMinutes, breakExcessMinutes, incompleteBreaks, breakDetails, classification, lastEventWasBreakReturn };
}

function classifyLegacyEvents(eventRecords, firstPunch, lastPunch, isEarlyLeave) {
  const records = eventRecords.slice().sort((a, b) => a.timestamp - b.timestamp);
  return records.map(record => {
    const eventType = +record.timestamp === +firstPunch ? 'Entrada'
      : +record.timestamp === +lastPunch ? (isEarlyLeave ? 'Salida Temprana' : 'Salida') : 'Marcación';
    return classifiedEvent(record, eventType);
  });
}

function classifyNewEvents(records, effectiveRecords, breakAnalysis, scheduledEnd) {
  const firstEffectiveKey = effectiveRecords[0] ? recordKey(effectiveRecords[0]) : null;
  const lastEffectiveKey = effectiveRecords[effectiveRecords.length - 1] ? recordKey(effectiveRecords[effectiveRecords.length - 1]) : null;
  return records.map(record => {
    let eventType = 'Marcación';
    if (record.isDuplicate) eventType = 'Duplicada';
    else if (breakAnalysis.classification.has(recordKey(record))) eventType = breakAnalysis.classification.get(recordKey(record));
    else if (recordKey(record) === firstEffectiveKey) eventType = 'Entrada';
    else if (recordKey(record) === lastEffectiveKey) eventType = record.timestamp < scheduledEnd ? 'Salida Temprana' : 'Salida';
    return classifiedEvent(record, eventType);
  });
}

function classifiedEvent(record, eventType) {
  return { eventId: record.event?.id || record.timestamp.toISOString(), timestamp: record.timestamp.toISOString(), eventType };
}

function recordKey(record) {
  return record.event?.id || record.timestamp.toISOString();
}

function getBreakWindows(dateKey, settings) {
  return normalizeBreakRules(settings).filter(rule => rule.enabled && isBreakApplicable(dateKey, rule.id)).map(rule => {
    const start = parseDateTime(dateKey, rule.windowStart);
    let end = parseDateTime(dateKey, rule.windowEnd);
    if (end <= start) end.setDate(end.getDate() + 1);
    return { ...rule, start, end };
  }).sort((a, b) => a.start - b.start);
}

function isBreakApplicable(dateKey, breakId) {
  // Use the workday, including overnight shifts, rather than an individual punch date.
  return breakId !== 'almuerzo' || parseInputDate(dateKey).getDay() !== 6;
}

function normalizeBreakRules(settings) {
  const input = Array.isArray(settings?.breakRules) ? settings.breakRules : DEFAULT_BREAK_RULES;
  return input.map((rule, index) => ({
    id: String(rule?.id || `break-${index + 1}`),
    name: String(rule?.name || `Descanso ${index + 1}`),
    enabled: rule?.enabled !== false,
    windowStart: String(rule?.windowStart || DEFAULT_BREAK_RULES[index]?.windowStart || '09:30'),
    windowEnd: String(rule?.windowEnd || DEFAULT_BREAK_RULES[index]?.windowEnd || '11:00'),
    allowedMinutes: Math.max(0, Number(rule?.allowedMinutes ?? 30)),
  }));
}

function isBreakRulesActive(dateKey, settings) {
  return dateKey >= (settings?.breakRulesEffectiveFrom || DEFAULT_BREAK_RULES_EFFECTIVE_FROM);
}

function isStartOfAnotherBreakWindow(timestamp, currentWindow, windows) {
  return windows.some(window => window.id !== currentWindow.id && timestamp >= window.start && timestamp <= window.end);
}

function workDateForEvent(timestamp, defaults, employee) {
  const dateKey = toInputDate(timestamp);
  const settings = resolveReportSchedule(employee, defaults, dateKey);
  const current = shiftForDate(dateKey, settings);
  const previousDateKey = addDays(dateKey, -1);
  const previousSettings = resolveReportSchedule(employee, defaults, previousDateKey);
  const previous = shiftForDate(previousDateKey, previousSettings);
  if (!previous.isScheduled || previous.shiftEnd >= previous.shiftStart) return dateKey;

  // Keep the existing overnight boundary for Saturday exits on an unplanned Sunday.
  const start = parseDateTime(dateKey, current.shiftStart || settings.shiftStart);
  const previousEnd = normalizeShiftEnd(previousDateKey, previous.shiftStart, previous.shiftEnd);
  // Split the rest interval in half so overnight overtime remains on its workday.
  const cutoff = new Date((+previousEnd + Math.max(+previousEnd, +start)) / 2);
  if (timestamp < cutoff) return previousDateKey;

  return dateKey;
}

function shiftForDate(dateKey, settings) {
  const weekday = parseInputDate(dateKey).getDay();
  if (weekday === 0) return settings.sundayEnabled === false
    ? { shiftStart: null, shiftEnd: null, isScheduled: false }
    : { shiftStart: settings.sunShiftStart || settings.shiftStart, shiftEnd: settings.sunShiftEnd || settings.shiftEnd, isScheduled: true };
  return { shiftStart: weekday === 6 ? (settings.satShiftStart || '08:00') : settings.shiftStart,
    shiftEnd: weekday === 6 ? (settings.satShiftEnd || '13:00') : settings.shiftEnd, isScheduled: true };
}

function parseDateTime(dateKey, timeValue) {
  const [year, month, day] = dateKey.split('-').map(Number);
  const [hours, minutes] = timeValue.split(':').map(Number);
  return new Date(year, month - 1, day, hours, minutes, 0, 0);
}

function normalizeShiftEnd(dateKey, shiftStart, shiftEnd) {
  const start = parseDateTime(dateKey, shiftStart);
  const end = parseDateTime(dateKey, shiftEnd);

  if (end <= start) {
    end.setDate(end.getDate() + 1);
  }

  return end;
}

function minutesBetween(start, end) {
  return Math.round((end - start) / MINUTE);
}

