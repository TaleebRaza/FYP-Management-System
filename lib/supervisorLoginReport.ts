import { PORTAL_TIME_ZONE } from '../config/appSettings';

const monthFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: PORTAL_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
});

export type SupervisorLoginRow = {
  _id: unknown;
  name?: string;
  rollNo?: string;
  monthlyLoginCount?: number;
  lastLoginMonth?: string;
};

export function buildSupervisorLoginReport(supervisors: SupervisorLoginRow[], now = new Date()) {
  const currentMonth = monthFormatter.format(now);
  return supervisors.map((row) => ({
    label: row.name || row.rollNo || 'Unknown Supervisor',
    total: row.lastLoginMonth === currentMonth ? Number(row.monthlyLoginCount || 0) : 0,
  })).sort((first, second) => second.total - first.total || first.label.localeCompare(second.label));
}
