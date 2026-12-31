import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Clock, Coffee, Loader2, Plus, RefreshCw, Save, Search, Sun, Users, X } from 'lucide-react';
import { dateLabel, normalizeSundaySchedule, reportBreakSettings, resolveGeneralReportSchedule, resolveReportSchedule, todayInputValue } from '../utils/attendance';
import BreakRulesEditor from './BreakRulesEditor';

function assignmentAt(employee, date) {
  return [...(employee.scheduleAssignments || [])].filter(value => value.effectiveFrom <= date)
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom)).at(-1)?.groupId || null;
}

export default function ReportSchedules({ device, getJson, apiRequest, onClose, onSaved, initialGroupId = 'general', initialTab = 'schedules' }) {
  const [groups, setGroups] = useState([]);
  const [employees, setEmployees] = useState([]);
  const [defaults, setDefaults] = useState(device);
  const [groupId, setGroupId] = useState(initialGroupId);
  const [effectiveFrom, setEffectiveFrom] = useState(todayInputValue);
  const [name, setName] = useState('');
  const [settings, setSettings] = useState(device);
  const [selected, setSelected] = useState(new Set());
  const [query, setQuery] = useState('');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [revision, setRevision] = useState(null);
  const [activeTab, setActiveTab] = useState(initialTab === 'breaks' ? 'breaks' : 'schedules');
  const [breakSettings, setBreakSettings] = useState(() => reportBreakSettings(device));
  const [breakDirty, setBreakDirty] = useState(false);
  const [breakSaving, setBreakSaving] = useState(false);
  const dialog = useRef(null);
  const mounted = useRef(true);
  const selectAll = useRef(null);
  const endpoint = `/api/device/report-schedules?deviceId=${encodeURIComponent(device.id)}`;

  useEffect(() => {
    const previousFocus = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    mounted.current = true;
    void reload();
    dialog.current?.focus();
    return () => { mounted.current = false; document.body.style.overflow = overflow; previousFocus?.focus?.(); };
  }, []);

  function fill(id, date, list = groups, roster = employees, general = defaults) {
    const group = id === 'general' ? { name: 'Horario general', ...general.generalReportSchedule } : list.find(value => value.id === id);
    const version = [...(group?.versions || [])].filter(value => value.effectiveFrom <= date)
      .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom)).at(-1);
    setGroupId(id); setName(group?.name || ''); setRevision(group?.revision ?? null);
    const base = resolveGeneralReportSchedule(general, date);
    const selectedVersion = version?.settings || group?.versions?.[0]?.settings;
    setSettings(id ? { ...base, ...(selectedVersion ? normalizeSundaySchedule(selectedVersion) : {}) }
      : { ...base, sundayEnabled: false, sunShiftStart: base.shiftStart, sunShiftEnd: base.shiftEnd });
    setSelected(new Set(id ? roster.filter(employee => assignmentAt(employee, date) === id).map(employee => String(employee.employeeId)) : []));
    setDirty(false); setError(''); setSuccess('');
  }
  async function reload() {
    setBusy(true); setError('');
    try {
      const data = await getJson(endpoint);
      if (!mounted.current) return;
      const general = { ...data.device, generalReportSchedule: data.generalReportSchedule };
      setGroups(data.groups); setEmployees(data.employees); setDefaults(general);
      setBreakSettings(reportBreakSettings(data.device)); setBreakDirty(false);
      fill(initialGroupId, effectiveFrom, data.groups, data.employees, general);
    } catch (err) { if (mounted.current) setError(err.message); }
    finally { if (mounted.current) setBusy(false); }
  }
  function confirmDiscard(all = false) { return !(dirty || (all && breakDirty)) || window.confirm('¿Descartar los cambios sin guardar?'); }
  function close() { if (!saving && !breakSaving && confirmDiscard(true)) onClose(); }
  function changeField(field, value) { setSettings(current => ({ ...current, [field]: value })); setDirty(true); setSuccess(''); }
  function toggle(id) {
    setSelected(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
    setDirty(true); setSuccess('');
  }
  const context = { ...defaults, reportScheduleGroups: groups };
  const filtered = useMemo(() => employees.filter(employee =>
    `${employee.employeeId} ${employee.name}`.toLowerCase().includes(query.toLowerCase().trim()))
    .sort((a, b) => String(a.employeeId).localeCompare(String(b.employeeId), 'es', { numeric: true })), [employees, query]);
  const allChecked = filtered.length > 0 && filtered.every(employee => selected.has(String(employee.employeeId)));
  const someChecked = filtered.some(employee => selected.has(String(employee.employeeId)));
  useEffect(() => { if (selectAll.current) selectAll.current.indeterminate = someChecked && !allChecked; }, [someChecked, allChecked]);
  const isGeneral = groupId === 'general';
  const currentGroup = isGeneral ? defaults.generalReportSchedule : groups.find(value => value.id === groupId);
  const visibleMembers = filtered.filter(employee => !isGeneral || !assignmentAt(employee, effectiveFrom));
  const moves = employees.filter(employee => selected.has(String(employee.employeeId))
    && assignmentAt(employee, effectiveFrom) && assignmentAt(employee, effectiveFrom) !== groupId).length;
  const removed = employees.filter(employee => groupId && assignmentAt(employee, effectiveFrom) === groupId
    && !selected.has(String(employee.employeeId))).length;

  async function submit(event) {
    event.preventDefault();
    if (busy || breakSaving) return;
    if (!isGeneral && (moves || removed) && !window.confirm(`Guardar desde ${dateLabel(effectiveFrom)}? ${moves} colaboradores cambiaran de grupo y ${removed} volveran al horario general.`)) return;
    setBusy(true); setSaving(true); setError(''); setSuccess('');
    try {
      const data = await apiRequest(groupId ? `/api/device/report-schedules/${encodeURIComponent(groupId)}?deviceId=${encodeURIComponent(device.id)}` : endpoint, {
        method: groupId ? 'PUT' : 'POST', body: JSON.stringify({ name, effectiveFrom, settings: {
          shiftStart: settings.shiftStart, shiftEnd: settings.shiftEnd,
          satShiftStart: settings.satShiftStart, satShiftEnd: settings.satShiftEnd,
          sundayEnabled: settings.sundayEnabled === true,
          sunShiftStart: settings.sunShiftStart, sunShiftEnd: settings.sunShiftEnd,
          graceMinutes: Number(settings.graceMinutes),
        }, employeeIds: [...selected], revision }),
      });
      if (!mounted.current) return;
      const general = { ...defaults, generalReportSchedule: data.generalReportSchedule };
      setDefaults(general);
      setGroups(data.groups); setEmployees(data.employees);
      fill(isGeneral ? 'general' : data.group.id, effectiveFrom, data.groups, data.employees, general);
      setSuccess(`Horario guardado desde ${dateLabel(effectiveFrom)}.`);
      void onSaved();
    } catch (err) { if (mounted.current) setError(err.message); }
    finally { if (mounted.current) { setBusy(false); setSaving(false); } }
  }
  async function submitBreaks(event) {
    event.preventDefault();
    if (!breakDirty || busy || breakSaving) return;
    setBreakSaving(true); setError(''); setSuccess('');
    try {
      const data = await apiRequest(`/api/devices/${encodeURIComponent(device.id)}`, {
        method: 'PUT', body: JSON.stringify({
          breakRulesEffectiveFrom: breakSettings.breakRulesEffectiveFrom,
          duplicateWindowMinutes: Number(breakSettings.duplicateWindowMinutes),
          breakRules: breakSettings.breakRules.map(rule => ({ ...rule, allowedMinutes: Number(rule.allowedMinutes) })),
        }),
      });
      if (!mounted.current) return;
      setBreakSettings(reportBreakSettings(data)); setBreakDirty(false);
      setDefaults(current => ({ ...current, ...reportBreakSettings(data) }));
      setSuccess('Descansos guardados.');
      void onSaved();
    } catch (err) { if (mounted.current) setError(err.message); }
    finally { if (mounted.current) setBreakSaving(false); }
  }
  function switchTab(next) { setActiveTab(next); setError(''); setSuccess(''); }
  function tabKeydown(event) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 'schedules' : event.key === 'End' ? 'breaks' : activeTab === 'schedules' ? 'breaks' : 'schedules';
    switchTab(next);
    dialog.current.querySelector(`#report-settings-tab-${next}`)?.focus();
  }
  function keydown(event) {
    if (event.key === 'Escape') { event.stopPropagation(); close(); }
    if (event.key === 'Tab') {
      const controls = [...dialog.current.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),summary')]
        .filter(control => control.tabIndex !== -1 && control.getClientRects().length > 0);
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog.current)) { event.preventDefault(); first?.focus(); }
    }
  }

  return <div className="modal-overlay report-schedules-overlay" onClick={close}>
    <section ref={dialog} className="modal-content report-schedules-modal" role="dialog" aria-modal="true" aria-labelledby="report-schedules-title" tabIndex={-1} onClick={event => event.stopPropagation()} onKeyDown={keydown}>
      <header className="report-settings-heading">
        <div className="enrollment-heading"><h3 id="report-schedules-title"><Clock size={20} aria-hidden="true" /> Horarios y descansos</h3>
          <button type="button" className="enrollment-close" aria-label="Cerrar horarios y descansos" title="Cerrar" onClick={close} disabled={saving || breakSaving}><X size={20} /></button>
        </div>
        <div className="report-settings-context"><strong>{device.name}</strong><span>Configuración de reportes</span></div>
      </header>
      <div className="report-settings-tabs" role="tablist" aria-label="Configuración de reportes" onKeyDown={tabKeydown}>
        {[['schedules', 'Horarios y grupos', Clock, dirty], ['breaks', 'Descansos', Coffee, breakDirty]].map(([id, label, Icon, changed]) =>
          <button key={id} id={`report-settings-tab-${id}`} type="button" role="tab" aria-selected={activeTab === id}
            aria-controls={`report-settings-panel-${id}`} tabIndex={activeTab === id ? 0 : -1} disabled={busy || breakSaving}
            onClick={() => switchTab(id)}><Icon size={17} aria-hidden="true" /><span>{label}</span>{changed && <span className="report-settings-dirty" role="img" aria-label="Cambios sin guardar" title="Cambios sin guardar" />}</button>)}
      </div>
      <div className="report-settings-body" aria-busy={busy || breakSaving}>
      {error && <div className="enrollment-error" role="alert"><AlertTriangle size={17} /><span>{error}</span></div>}
      {success && <div className="enrollment-feedback is-success" role="status"><Check size={18} /><span>{success}</span></div>}
      <form id="report-settings-panel-schedules" role="tabpanel" aria-labelledby="report-settings-tab-schedules" hidden={activeTab !== 'schedules'} onSubmit={submit}>
        <fieldset className="enrollment-fields" disabled={busy || breakSaving}>
          <div className="schedule-group-picker">
            <div className="field"><label htmlFor="report-schedule-group">Horario</label>
              <select id="report-schedule-group" value={groupId} onChange={event => { if (confirmDiscard()) fill(event.target.value, effectiveFrom); }}>
                <option value="general">Horario general</option>
                <option value="">Nuevo horario</option>
                {groups.map(group => <option key={group.id} value={group.id}>{group.name} ({employees.filter(employee => assignmentAt(employee, effectiveFrom) === group.id).length})</option>)}
              </select>
            </div>
            <button type="button" className="schedule-icon-button" title="Nuevo horario" aria-label="Nuevo horario" onClick={() => { if (confirmDiscard()) fill('', effectiveFrom); }}><Plus size={17} /></button>
            <button type="button" className="schedule-icon-button" title="Volver a cargar configuración" aria-label="Volver a cargar configuración" onClick={() => { if (confirmDiscard(true)) void reload(); }}><RefreshCw size={17} /></button>
          </div>
          <div className={`schedule-editor-grid${isGeneral ? ' is-general' : ''}`}>
            <div className="schedule-definition">
              {!isGeneral && <div className="field"><label htmlFor="report-schedule-name">Nombre del horario</label><input id="report-schedule-name" required maxLength={60} value={name} onChange={event => { setName(event.target.value); setDirty(true); setSuccess(''); }} /></div>}
              <div className="field"><label htmlFor="report-schedule-date">Vigencia desde</label><input id="report-schedule-date" type="date" min="0001-01-02" required value={effectiveFrom} onChange={event => {
                const date = event.target.value;
                if (date && confirmDiscard()) { setEffectiveFrom(date); fill(groupId, date); }
              }} /></div>
              <div className="schedule-time-grid">
                {[[ 'shiftStart', 'Entrada L-V' ], [ 'shiftEnd', 'Salida L-V' ], [ 'satShiftStart', 'Entrada sabado' ], [ 'satShiftEnd', 'Salida sabado' ]].map(([field, label]) =>
                  <div className="field" key={field}><label htmlFor={`report-${field}`}>{label}</label><input id={`report-${field}`} type="time" required value={settings[field] || ''} onChange={event => changeField(field, event.target.value)} /></div>)}
              </div>
              <div className="schedule-sunday">
                <button type="button" className="schedule-sunday-toggle" role="switch" aria-label="Añadir domingo"
                  aria-checked={settings.sundayEnabled === true} aria-controls="report-sunday-fields"
                  onClick={() => changeField('sundayEnabled', !settings.sundayEnabled)}>
                  <Sun size={17} /><span>{settings.sundayEnabled ? 'Domingo activado' : 'Añadir domingo'}</span><span className="schedule-sunday-track" aria-hidden="true"><span /></span>
                </button>
                {settings.sundayEnabled && <div className="schedule-time-grid" id="report-sunday-fields">
                  {[[ 'sunShiftStart', 'Entrada domingo' ], [ 'sunShiftEnd', 'Salida domingo' ]].map(([field, label]) =>
                    <div className="field" key={field}><label htmlFor={`report-${field}`}>{label}</label><input id={`report-${field}`} type="time" required value={settings[field] || ''} onChange={event => changeField(field, event.target.value)} /></div>)}
                </div>}
              </div>
              <div className="field"><label htmlFor="report-schedule-grace">Tolerancia de entrada (min)</label><input id="report-schedule-grace" type="number" min="0" max="180" step="1" required value={settings.graceMinutes ?? 10} onChange={event => changeField('graceMinutes', event.target.value)} /></div>
              {currentGroup && <details className="schedule-history"><summary>Vigencias guardadas ({currentGroup.versions.length})</summary>
                <ul>{[...currentGroup.versions].reverse().map(version => <li key={version.effectiveFrom}>{isGeneral && version.effectiveFrom === '0001-01-01'
                  ? <span className="schedule-baseline">Horario original <span>{version.settings.shiftStart} - {version.settings.shiftEnd}</span></span>
                  : <button type="button" onClick={() => {
                  if (confirmDiscard()) { setEffectiveFrom(version.effectiveFrom); fill(groupId, version.effectiveFrom); }
                }}>{dateLabel(version.effectiveFrom)} <span>{version.settings.shiftStart} - {version.settings.shiftEnd}</span></button>}</li>)}</ul>
              </details>}
            </div>
            <div className="schedule-members">
              <div className="schedule-members-heading"><h4><Users size={16} /> Colaboradores</h4><span>{isGeneral ? employees.filter(employee => !assignmentAt(employee, effectiveFrom)).length + ' sin grupo' : selected.size + ' seleccionados'}</span></div>
              <div className="schedule-search"><Search size={16} /><input type="search" aria-label="Buscar colaboradores del horario" placeholder="Nombre o ID" value={query} onChange={event => setQuery(event.target.value)} /></div>
              {!isGeneral && <label className="schedule-select-all"><input ref={selectAll} type="checkbox" checked={allChecked} disabled={!filtered.length} onChange={() => {
                setSelected(current => { const next = new Set(current); for (const employee of filtered) {
                  if (allChecked) next.delete(String(employee.employeeId)); else next.add(String(employee.employeeId));
                } return next; }); setDirty(true); setSuccess('');
              }} /> Seleccionar resultados ({filtered.length})</label>}
              <div className="schedule-member-list" role="group" aria-label="Asignacion de colaboradores">
                {visibleMembers.map(employee => <label className={`schedule-member ${!isGeneral && selected.has(String(employee.employeeId)) ? 'is-selected' : ''}`} key={employee.employeeId}>
                  {!isGeneral && <input type="checkbox" checked={selected.has(String(employee.employeeId))} onChange={() => toggle(String(employee.employeeId))} />}
                  <span><strong>{employee.name}</strong><small>ID {employee.employeeId} · {resolveReportSchedule(employee, context, effectiveFrom).scheduleName}{employee.devicePresent === false ? ' · Historico' : ''}</small></span>
                </label>)}
                {!visibleMembers.length && <p className="empty-cell">Sin colaboradores</p>}
              </div>
              <div className="schedule-assignment-summary"><span>Sin grupo: horario general</span>{!isGeneral && moves > 0 && <span>{moves} cambiaran de grupo</span>}{!isGeneral && removed > 0 && <span>{removed} volveran al general</span>}</div>
            </div>
          </div>
        </fieldset>
      </form>
      <form id="report-settings-panel-breaks" role="tabpanel" aria-labelledby="report-settings-tab-breaks" hidden={activeTab !== 'breaks'} onSubmit={submitBreaks}>
          <div className="report-settings-section-heading"><h4>Descansos configurables</h4><span>Todos los grupos de {device.name}</span></div>
          <fieldset className="enrollment-fields" disabled={busy || breakSaving}>
            <BreakRulesEditor value={breakSettings} onChange={value => { setBreakSettings(value); setBreakDirty(true); setSuccess(''); }} />
          </fieldset>
      </form>
      </div>
      <footer className="enrollment-actions schedule-actions report-settings-footer">
        {(busy || breakSaving) && <span className="schedule-loading" role="status"><Loader2 size={17} className="spin" /> {saving || breakSaving ? 'Guardando...' : 'Cargando...'}</span>}
        <button type="button" className="btn-action btn-action-secondary" onClick={close} disabled={saving || breakSaving}>Cerrar</button>
        <button type="submit" form={`report-settings-panel-${activeTab}`} className="btn-action btn-action-primary"
          disabled={busy || breakSaving || (activeTab === 'breaks' ? !breakDirty : !name.trim() || !effectiveFrom || (!dirty && !!groupId))}>
          <Save size={16} aria-hidden="true" />{activeTab === 'breaks' ? 'Guardar descansos' : 'Guardar horario'}
        </button>
      </footer>
    </section>
  </div>;
}
