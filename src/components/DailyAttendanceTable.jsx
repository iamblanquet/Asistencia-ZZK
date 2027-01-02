import { breakPunchLabel, dateLabel, durationLabel, finalPunchLabel, timeLabel } from '../utils/attendance';

const breakColumns = [
  { id: 'desayuno', movement: 'exit', label: 'Salida desayuno' },
  { id: 'desayuno', movement: 'return', label: 'Entrada desayuno' },
  { id: 'almuerzo', movement: 'exit', label: 'Salida almuerzo' },
  { id: 'almuerzo', movement: 'return', label: 'Entrada almuerzo' },
];
const columnCount = 11 + breakColumns.length;

function statusClass(row) {
  if (row.isScheduled === false) return 'early';
  if (row.isIncomplete) return 'open';
  if (row.isEarlyLeave) return 'early';
  if (row.isLate || row.breakExcessMinutes > 0) return 'late';
  return 'ok';
}

export default function DailyAttendanceTable({ rows, descending }) {
  return <table className="daily-attendance-table" aria-label="Resumen diario de asistencias">
    <colgroup>
      <col className="attendance-col-date" /><col className="attendance-col-id" /><col className="attendance-col-name" />
      {Array.from({ length: 6 }, (_, index) => <col key={index} className="attendance-col-time" />)}
      <col className="attendance-col-worked" /><col className="attendance-col-incident" /><col className="attendance-col-incident" />
      <col className="attendance-col-extra" /><col className="attendance-col-break-excess" /><col className="attendance-col-status" />
    </colgroup>
    <thead><tr>
      <th scope="col" aria-sort={descending ? 'descending' : 'ascending'}>Fecha</th>
      <th scope="col">No.</th><th scope="col">Colaborador</th><th scope="col">Entrada</th>
      {breakColumns.map(column => <th scope="col" className="attendance-break-heading" key={column.label}>{column.label}</th>)}
      <th scope="col">Salida</th><th scope="col">Trabajadas</th><th scope="col">Retardo</th><th scope="col">S. Temp.</th>
      <th scope="col">Extra</th><th scope="col">Desc. extra</th><th scope="col">Estado</th>
    </tr></thead>
    <tbody>
      {rows.map(row => <tr key={`${row.employeeId}-${row.dateKey}`}>
        <td>{dateLabel(row.dateKey)}</td><td>{row.employeeId}</td>
        <td className="attendance-collaborator">{row.employeeName}<small className="attendance-schedule-detail">{row.scheduleName} · {row.isScheduled === false ? 'Sin horario' : `${row.shiftStart} - ${row.shiftEnd}`}</small></td>
        <td>{row.firstPunch ? timeLabel(row.firstPunch) : '-'}</td>
        {breakColumns.map(column => <td className="attendance-break-punch" key={column.label}>{breakPunchLabel(row, column.id, column.movement)}</td>)}
        <td>{finalPunchLabel(row)}</td><td>{durationLabel(row.workedMinutes)}</td>
        <td>{row.isLate ? `${row.lateMinutes} min` : '-'}</td><td>{row.isEarlyLeave ? `${row.earlyLeaveMinutes} min` : '-'}</td>
        <td>{durationLabel(row.overtimeMinutes)}</td><td>{row.breakRulesApplied ? durationLabel(row.breakExcessMinutes) : '-'}</td>
        <td><span className={`status-pill ${statusClass(row)}`}>{row.status}</span></td>
      </tr>)}
      {!rows.length && <tr><td colSpan={columnCount} className="empty-cell">Sin registros para los filtros actuales</td></tr>}
    </tbody>
  </table>;
}
