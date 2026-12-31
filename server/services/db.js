const crypto = require('node:crypto');
const { db, employee } = require('./sqlite');
const { getScheduleAssignments, initializeGeneralSchedules, currentGeneralSettings } = require('./reportSchedules');
initializeGeneralSchedules();
const defaultBreakRules = [
  { id: 'desayuno', name: 'Desayuno', enabled: true, windowStart: '09:30', windowEnd: '11:00', allowedMinutes: 30 },
  { id: 'almuerzo', name: 'Almuerzo', enabled: true, windowStart: '13:00', windowEnd: '15:30', allowedMinutes: 30 },
];
const defaults = {
  model: 'WL20/EWL20', protocol: 'zk', port: 4370, timeout: 15000, inport: 4000,
  shiftStart: '08:00', shiftEnd: '17:00', satShiftStart: '08:00', satShiftEnd: '13:00', graceMinutes: 10,
  breakRulesEffectiveFrom: '2027-01-01', duplicateWindowMinutes: 2, breakRules: defaultBreakRules,
};
function normalizeBreakRules(rules) {
  const input = Array.isArray(rules) ? rules : defaultBreakRules;
  return input.map((rule, index) => ({
    id: String(rule?.id || `break-${index + 1}`),
    name: String(rule?.name || `Descanso ${index + 1}`),
    enabled: rule?.enabled !== false,
    windowStart: String(rule?.windowStart || '09:30'),
    windowEnd: String(rule?.windowEnd || '11:00'),
    allowedMinutes: Math.max(0, Number(rule?.allowedMinutes ?? 30)),
  }));
}
function normalizeDevice(value) {
  const device = { ...defaults, ...value, ...currentGeneralSettings(String(value.id)), id: String(value.id) };
  return {
    ...device,
    duplicateWindowMinutes: Math.max(0, Number(device.duplicateWindowMinutes ?? defaults.duplicateWindowMinutes)),
    breakRules: normalizeBreakRules(device.breakRules),
  };
}
function getDevices() {
  return db.prepare('SELECT config FROM devices WHERE deleted_at IS NULL ORDER BY rowid').all().map(row => normalizeDevice(JSON.parse(row.config)));
}
function getDeviceById(id) { return getDevices().find(d => d.id === String(id)) || null; }
function addDevice(value) {
  const device = normalizeDevice({ sundayEnabled: false, ...value, id: `dev-${crypto.randomUUID()}` });
  db.prepare('INSERT INTO devices(id,config) VALUES (?,?)').run(device.id, JSON.stringify(device));
  initializeGeneralSchedules(device.id);
  return device;
}
function updateDevice(id, value) {
  const old = getDeviceById(id);
  if (!old) return null;
  const defined = Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
  const scheduleFields = ['shiftStart', 'shiftEnd', 'satShiftStart', 'satShiftEnd', 'sundayEnabled', 'sunShiftStart', 'sunShiftEnd', 'graceMinutes'];
  if (scheduleFields.some(field => defined[field] !== undefined && defined[field] !== old[field])) {
    const message = 'Cambie el horario general desde Personal > Horarios, indicando su fecha de vigencia.';
    throw Object.assign(new Error(message), { statusCode: 400, publicMessage: message });
  }
  for (const field of scheduleFields) delete defined[field];
  const stored = JSON.parse(db.prepare('SELECT config FROM devices WHERE id=?').get(old.id).config);
  const device = { ...stored, ...defined, id: old.id };
  db.prepare('UPDATE devices SET config=? WHERE id=? AND deleted_at IS NULL').run(JSON.stringify(device), old.id);
  return normalizeDevice(device);
}
function deleteDevice(id) {
  db.prepare('UPDATE devices SET deleted_at=? WHERE id=?').run(new Date().toISOString(), String(id));
  return true;
}
function getEmployeeOverrides(deviceId) {
  if (!deviceId) throw new Error('Biometrico requerido.');
  return Object.fromEntries(db.prepare('SELECT employee_id,override_name FROM employees WHERE device_id=? AND override_name IS NOT NULL').all(String(deviceId)).map(row => [row.employee_id, row.override_name]));
}
function updateEmployeeName(deviceId, employeeId, name) {
  const device = getDeviceById(deviceId);
  if (!device) throw new Error('Biometrico no encontrado.');
  if (device.namesFromDevice === true) {
    const message = 'Este biometrico toma los nombres del reloj y no permite alias locales.';
    throw Object.assign(new Error(message), { statusCode: 409, publicMessage: message });
  }
  const updated = db.prepare('UPDATE employees SET override_name=? WHERE device_id=? AND employee_id=?').run(String(name).trim(), String(deviceId), String(employeeId));
  if (!updated.changes) throw new Error('Colaborador no encontrado en este biometrico.');
  return { deviceId, employeeId, name };
}
function saveEmployees(deviceId, values) {
  // Callers provide a complete verified roster; missing employees remain historical.
  const namesFromDevice = getDeviceById(deviceId)?.namesFromDevice === true;
  db.transaction(() => {
    const checkedAt = new Date().toISOString();
    db.prepare(`INSERT INTO employee_device_status(device_id,employee_id,present,checked_at)
      SELECT device_id,employee_id,0,? FROM employees WHERE device_id=?
      ON CONFLICT(device_id,employee_id) DO UPDATE SET present=0,checked_at=excluded.checked_at`).run(checkedAt, deviceId);
    const present = db.prepare(`INSERT INTO employee_device_status(device_id,employee_id,present,checked_at) VALUES (?,?,1,?)
      ON CONFLICT(device_id,employee_id) DO UPDATE SET present=1,checked_at=excluded.checked_at`);
    for (const value of values) {
      const verifiedName = ['device', 'empty', 'unreadable'].includes(value.nameStatus);
      const previous = namesFromDevice && !verifiedName
        ? db.prepare('SELECT name FROM employees WHERE device_id=? AND employee_id=?').get(deviceId, String(value.employeeId)) : null;
      employee(deviceId, previous ? { ...value, name: previous.name } : value);
      if (namesFromDevice && verifiedName) db.prepare('UPDATE employees SET override_name=NULL WHERE device_id=? AND employee_id=?')
        .run(deviceId, String(value.employeeId));
      present.run(deviceId, String(value.employeeId), checkedAt);
    }
  })();
}
function getEmployees(deviceId) {
  if (!deviceId) throw new Error('Biometrico requerido.');
  const assignments = getScheduleAssignments(String(deviceId));
  return db.prepare(`SELECT e.employee_id AS employeeId,COALESCE(e.override_name,e.name) AS name,
    e.uid,e.role,e.card_no AS cardNo,s.present AS devicePresent
    FROM employees e LEFT JOIN employee_device_status s ON s.device_id=e.device_id AND s.employee_id=e.employee_id
    WHERE e.device_id=? ORDER BY e.employee_id`).all(String(deviceId))
    .map(value => ({ ...value, devicePresent: value.devicePresent === null ? null : Boolean(value.devicePresent),
      scheduleAssignments: assignments.get(value.employeeId) || [] }));
}
module.exports = { getDevices, getDeviceById, addDevice, updateDevice, deleteDevice, getEmployeeOverrides, updateEmployeeName, saveEmployees, getEmployees };
