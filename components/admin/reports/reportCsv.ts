import type { ReportId, ReportRow } from './reportTypes';

const quoteCsvCell = (value: unknown) => `"${String(value).replace(/"/g, '""')}"`;

export const buildCsv = (rows: ReportRow[], reportId?: ReportId) => {
  const loginReport = reportId === 'supervisorLoginCounts';
  const header = loginReport ? ['Supervisor', 'Logins'] : ['Label', 'Value', 'Note'];
  const body = rows.map((row) => loginReport ? [row.label, row.value] : [row.label, row.value, row.note || '']);

  return [header, ...body]
    .map((line) => line.map(quoteCsvCell).join(','))
    .join('\n');
};
