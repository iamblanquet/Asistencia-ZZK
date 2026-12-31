const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { buildSync } = require('esbuild');
const { parse } = require('@babel/parser');

const root = path.join(__dirname, '..');
function loadComponent(name, react = React) {
  const file = path.join(root, `src/components/${name}.jsx`);
  const loaded = new Module(file, module);
  loaded.filename = file;
  loaded.paths = module.paths;
  const originalRequire = loaded.require.bind(loaded);
  loaded.require = name => name === 'react' ? react : originalRequire(name);
  loaded._compile(buildSync({ entryPoints: [file], bundle: true, write: false, format: 'cjs',
    platform: 'node', packages: 'external', jsx: 'automatic' }).outputFiles[0].text, file);
  return loaded.exports.default;
}
const BreakRulesEditor = loadComponent('BreakRulesEditor');
const ReportSchedules = loadComponent('ReportSchedules');
const helpers = import('data:text/javascript;base64,' + Buffer.from(fs.readFileSync(path.join(root, 'src/utils/attendance.js'), 'utf8')).toString('base64'));

test('break drafts copy only report settings, keep zero values and never share mutable rules', async () => {
  const { reportBreakSettings } = await helpers;
  const source = { id: 'a', ip: '127.0.0.1', ...reportBreakSettings() };
  source.duplicateWindowMinutes = 0;
  source.breakRules[0].enabled = false;
  source.breakRules[0].allowedMinutes = 0;
  const draft = reportBreakSettings(source);
  assert.deepEqual(Object.keys(draft).sort(), ['breakRules', 'breakRulesEffectiveFrom', 'duplicateWindowMinutes']);
  assert.equal(draft.duplicateWindowMinutes, 0);
  assert.equal(draft.breakRules[0].enabled, false);
  assert.equal(draft.breakRules[0].allowedMinutes, 0);
  draft.breakRules[1].windowStart = '12:00';
  assert.equal(source.breakRules[1].windowStart, '13:00');
});

// Exercise form handlers without a browser, network or a production database.
function scheduleHarness(apiRequest) {
  const slots = [], effects = [];
  let cursor = 0, tree, closed = 0, confirmations = 0;
  const previousDocument = global.document, previousWindow = global.window;
  global.document = { body: { style: { overflow: '' } }, activeElement: null };
  global.window = { confirm() { confirmations++; return false; } };
  const hooks = { ...React,
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], next => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
    },
    useRef(initial) {
      const index = cursor++;
      return slots[index] ||= { current: initial };
    },
    useEffect(fn, deps) {
      const index = cursor++;
      if (!slots[index] || deps.some((value, i) => value !== slots[index][i])) effects.push(fn);
      slots[index] = deps;
    },
    useMemo(fn) { return fn(); },
  };
  const Component = loadComponent('ReportSchedules', hooks);
  const settings = { shiftStart: '08:00', shiftEnd: '17:00', satShiftStart: '08:00', satShiftEnd: '15:00', graceMinutes: 15 };
  const device = { id: 'device-a', name: 'Sede A', ...settings };
  const generalReportSchedule = { revision: 1, versions: [{ effectiveFrom: '0001-01-01', settings }] };
  const data = { device, generalReportSchedule, groups: [], employees: [{ employeeId: '52', name: 'Ana', scheduleAssignments: [] }] };
  const props = { device, getJson: async () => data, apiRequest: (url, options) => apiRequest(url, options, data), onSaved() {}, onClose() { closed++; } };
  function draw() {
    cursor = 0;
    tree = Component(props);
    effects.splice(0).forEach(fn => fn());
  }
  function find(predicate) {
    const matches = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node || typeof node !== 'object' || !node.props) return;
      if (predicate(node)) matches.push(node);
      visit(node.props.children);
    }
    visit(tree);
    assert.equal(matches.length, 1, 'expected one matching control');
    return matches[0].props;
  }
  return { draw, find, get closed() { return closed; }, get confirmations() { return confirmations; },
    async load() { draw(); await Promise.resolve(); draw(); },
    restore() { global.document = previousDocument; global.window = previousWindow; },
  };
}

test('switching and saving tabs preserves both drafts and never mixes schedule and break payloads', async () => {
  const calls = [];
  const harness = scheduleHarness(async (url, options, data) => {
    const body = JSON.parse(options.body);
    calls.push({ url, body });
    return url.startsWith('/api/devices/') ? { ...data.device, ...body } : { ...data,
      generalReportSchedule: { revision: 2, versions: [...data.generalReportSchedule.versions, { effectiveFrom: body.effectiveFrom, settings: body.settings }] } };
  });
  try {
    await harness.load();
    harness.find(node => node.props.id === 'report-shiftStart').onChange({ target: { value: '07:30' } });
    harness.draw();
    harness.find(node => node.props.id === 'report-settings-tab-breaks').onClick();
    harness.draw();
    let editor = harness.find(node => node.type?.name === 'BreakRulesEditor');
    editor.onChange({ ...editor.value, duplicateWindowMinutes: '3' });
    harness.draw();
    harness.find(node => node.props.id === 'report-settings-tab-schedules').onClick();
    harness.draw();
    assert.equal(harness.find(node => node.props.id === 'report-shiftStart').value, '07:30');
    await harness.find(node => node.props.id === 'report-settings-panel-schedules').onSubmit({ preventDefault() {} });
    harness.draw();
    assert.equal(calls[0].url, '/api/device/report-schedules/general?deviceId=device-a');
    assert.equal(calls[0].body.settings.shiftStart, '07:30');
    assert.deepEqual(calls[0].body.employeeIds, []);
    assert.equal('breakRules' in calls[0].body, false);
    harness.find(node => node.props.id === 'report-settings-tab-breaks').onClick();
    harness.draw();
    editor = harness.find(node => node.type?.name === 'BreakRulesEditor');
    assert.equal(editor.value.duplicateWindowMinutes, '3');
    await harness.find(node => node.props.id === 'report-settings-panel-breaks').onSubmit({ preventDefault() {} });
    harness.draw();
    assert.equal(calls[1].url, '/api/devices/device-a');
    assert.deepEqual(Object.keys(calls[1].body).sort(), ['breakRules', 'breakRulesEffectiveFrom', 'duplicateWindowMinutes']);
    assert.equal(calls[1].body.duplicateWindowMinutes, 3);
    harness.find(node => node.props['aria-label'] === 'Cerrar horarios y descansos').onClick();
    assert.equal(harness.closed, 1);
    assert.equal(harness.confirmations, 0);
  } finally { harness.restore(); }
});

test('failed break saves retain the draft and closing requires confirmation even on the other tab', async () => {
  const harness = scheduleHarness(async () => { throw new Error('Error de prueba'); });
  try {
    await harness.load();
    harness.find(node => node.props.id === 'report-settings-tab-breaks').onClick();
    harness.draw();
    const editor = harness.find(node => node.type?.name === 'BreakRulesEditor');
    editor.onChange({ ...editor.value, duplicateWindowMinutes: '4' });
    harness.draw();
    await harness.find(node => node.props.id === 'report-settings-panel-breaks').onSubmit({ preventDefault() {} });
    harness.draw();
    assert.equal(harness.find(node => node.type?.name === 'BreakRulesEditor').value.duplicateWindowMinutes, '4');
    assert.ok(harness.find(node => node.props.role === 'alert'));
    harness.find(node => node.props.id === 'report-settings-tab-schedules').onClick();
    harness.draw();
    harness.find(node => node.props['aria-label'] === 'Cerrar horarios y descansos').onClick();
    assert.equal(harness.confirmations, 1);
    assert.equal(harness.closed, 0);
  } finally { harness.restore(); }
});

test('break controls have unique labels, real time inputs and integer-minute constraints', async () => {
  const { reportBreakSettings } = await helpers;
  const html = renderToStaticMarkup(React.createElement(BreakRulesEditor, { value: reportBreakSettings(), onChange() {} }));
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  const labels = [...html.matchAll(/\bfor="([^"]+)"/g)].map(match => match[1]);
  assert.equal(ids.length, new Set(ids).size);
  assert.ok(labels.length >= 8);
  labels.forEach(id => assert.ok(ids.includes(id)));
  assert.equal((html.match(/type="time"/g) || []).length, 4);
  assert.equal((html.match(/step="1"/g) || []).length, 3);
  assert.match(html, /Activar desayuno/);
  assert.match(html, /Activar almuerzo/);
  assert.doesNotMatch(html, /class="connector"|field-unit/);
});

test('disabled breaks keep their values but disable only their editable time fields', async () => {
  const { reportBreakSettings } = await helpers;
  const value = reportBreakSettings();
  value.breakRules[1].enabled = false;
  const html = renderToStaticMarkup(React.createElement(BreakRulesEditor, { value, onChange() {} }));
  assert.equal((html.match(/class="break-rule-fields" disabled=""/g) || []).length, 1);
  assert.equal((html.match(/checked=""/g) || []).length, 1);
  assert.match(html, /value="13:00"/);
});

test('report settings use one dialog, linked tab panels and an independent active-form footer', () => {
  for (const initialTab of ['schedules', 'breaks']) {
    const html = renderToStaticMarkup(React.createElement(ReportSchedules, {
      device: { id: 'a', name: 'Sede A' }, initialTab, getJson: async () => ({}),
      apiRequest: async () => ({}), onClose() {}, onSaved() {},
    }));
    assert.equal((html.match(/role="dialog"/g) || []).length, 1);
    assert.equal((html.match(/role="tab"/g) || []).length, 2);
    assert.equal((html.match(/role="tabpanel"/g) || []).length, 2);
    assert.match(html, new RegExp(`form="report-settings-panel-${initialTab}"`));
    assert.match(html, new RegExp(`id="report-settings-panel-${initialTab === 'breaks' ? 'schedules' : 'breaks'}"[^>]*hidden=""`));
    for (const id of ['schedules', 'breaks']) assert.match(html, new RegExp(`aria-controls="report-settings-panel-${id}"`));
    assert.match(html, /Horarios y descansos/);
  }
});

test('break saving is device-scoped and cannot submit identity, schedule, collaborator or clock operations', () => {
  const source = fs.readFileSync(path.join(root, 'src/components/ReportSchedules.jsx'), 'utf8');
  const ast = parse(source, { sourceType: 'module', plugins: ['jsx'] });
  const functions = [];
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'FunctionDeclaration') functions.push(node);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') visit(value);
    }
  }
  visit(ast);
  const submit = functions.find(node => node.id.name === 'submitBreaks');
  const calls = [];
  function collect(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'CallExpression' && node.callee.name === 'apiRequest') calls.push(node);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(collect);
      else if (value && typeof value === 'object') collect(value);
    }
  }
  collect(submit);
  assert.equal(calls.length, 1);
  assert.match(source.slice(calls[0].arguments[0].start, calls[0].arguments[0].end), /\/api\/devices\/.*encodeURIComponent\(device.id\)/);
  const options = calls[0].arguments[1].properties;
  assert.equal(options.find(property => property.key.name === 'method').value.value, 'PUT');
  const payload = options.find(property => property.key.name === 'body').value.arguments[0];
  assert.deepEqual(payload.properties.map(property => property.key.name).sort(), ['breakRules', 'breakRulesEffectiveFrom', 'duplicateWindowMinutes']);
  assert.match(source, /confirmDiscard\(true\)/);
  assert.match(source, /getClientRects\(\).length > 0/);
});
