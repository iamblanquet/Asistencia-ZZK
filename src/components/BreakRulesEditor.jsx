import { useId } from 'react';
import { Coffee, Utensils } from 'lucide-react';

export default function BreakRulesEditor({ value, onChange }) {
  const prefix = useId();
  function updateRule(id, field, next) {
    onChange({ ...value, breakRules: value.breakRules.map(rule => rule.id === id ? { ...rule, [field]: next } : rule) });
  }

  return <div className="break-rules-editor">
    <div className="break-settings-meta">
      <div className="field">
        <label htmlFor={`${prefix}-date`}>Aplicar desde</label>
        <input id={`${prefix}-date`} type="date" required value={value.breakRulesEffectiveFrom}
          onChange={event => onChange({ ...value, breakRulesEffectiveFrom: event.target.value })} />
      </div>
      <div className="field">
        <label htmlFor={`${prefix}-duplicates`}>Ventana de duplicado (min)</label>
        <input id={`${prefix}-duplicates`} type="number" min="0" max="10" step="1" required value={value.duplicateWindowMinutes}
          onChange={event => onChange({ ...value, duplicateWindowMinutes: event.target.value })} />
      </div>
    </div>
    <div className="break-rules-list">
      {value.breakRules.map(rule => {
        const enabled = rule.enabled !== false;
        const Icon = rule.id === 'almuerzo' ? Utensils : Coffee;
        return <section key={rule.id} className={`break-rule${enabled ? '' : ' is-disabled'}`} aria-labelledby={`${prefix}-${rule.id}`}>
          <label className="break-rule-heading" id={`${prefix}-${rule.id}`}>
            <Icon size={18} aria-hidden="true" />
            <span>{rule.name}</span>
            <input type="checkbox" checked={enabled} aria-label={`Activar ${rule.name.toLowerCase()}`}
              onChange={event => updateRule(rule.id, 'enabled', event.target.checked)} />
          </label>
          <fieldset className="break-rule-fields" disabled={!enabled}>
            <legend className="sr-only">{rule.name}</legend>
            <div className="field"><label htmlFor={`${prefix}-${rule.id}-start`}>Desde</label>
              <input id={`${prefix}-${rule.id}-start`} type="time" required value={rule.windowStart}
                onChange={event => updateRule(rule.id, 'windowStart', event.target.value)} /></div>
            <div className="field"><label htmlFor={`${prefix}-${rule.id}-end`}>Hasta</label>
              <input id={`${prefix}-${rule.id}-end`} type="time" required value={rule.windowEnd}
                onChange={event => updateRule(rule.id, 'windowEnd', event.target.value)} /></div>
            <div className="field"><label htmlFor={`${prefix}-${rule.id}-allowed`}>Permitido (min)</label>
              <input id={`${prefix}-${rule.id}-allowed`} type="number" min="0" max="240" step="1" required value={rule.allowedMinutes}
                onChange={event => updateRule(rule.id, 'allowedMinutes', event.target.value)} /></div>
          </fieldset>
        </section>;
      })}
    </div>
  </div>;
}
