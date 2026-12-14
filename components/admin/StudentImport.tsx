'use client';

import { useEffect, useRef, useState } from 'react';
import type { ShowDialog } from '../../app/_components/PortalDialog';
import { PROGRAM_MAP } from '../../config/appSettings';
import { STUDENT_IMPORT_MAX_ROWS, type StudentImportRow } from '../../lib/studentImport';
import { prepareStudentImport } from '../../lib/studentImportCsv';
import { Button, DashboardPanel, SectionHeader } from '../ui';

const csvColumns = [
  ['Roll No', 'F24-0001 for Fall 2024 or S24-0001 for Spring 2024'],
  ['Full CNIC', '13 digits, with or without dashes. Keep leading zeros.'],
];

type ImportResult = {
  row: number;
  rollNo?: string;
  status?: 'created' | 'updated';
  error?: string;
};

async function postImport(body: { rollNumbers: string[] } | { rows: StudentImportRow[] }) {
  const response = await fetch('/api/admin/students/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Unable to import students.');
  return data;
}

export default function StudentImport({ visible, showDialog, refreshStudents }: {
  visible: boolean;
  showDialog: ShowDialog;
  refreshStudents: () => unknown;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [report, setReport] = useState<ImportResult[] | null>(null);
  const [canDismiss, setCanDismiss] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!report || !visible) return;
    const timer = window.setTimeout(() => setCanDismiss(true), 3000);
    return () => window.clearTimeout(timer);
  }, [report, visible]);

  function confirmImport() {
    if (!file) return;
    showDialog({
      type: 'confirm',
      title: 'Import student accounts?',
      message: 'This file will create missing student accounts, replace existing student passwords, and sign affected students out.',
      confirmLabel: 'Import CSV',
      onConfirm: async () => {
        setFile(null);
        if (fileInput.current) fileInput.current.value = '';
        setImporting(true);
        try {
          if (file.size > 256 * 1024) throw new Error('Choose a CSV file smaller than 256 KiB.');
          const { rows, rejected } = await prepareStudentImport(await file.text(), async (rollNumbers) => {
            const { existingRollNumbers } = await postImport({ rollNumbers });
            return existingRollNumbers;
          });
          const results: ImportResult[] = rows.length ? (await postImport({ rows })).results : [];
          setCanDismiss(false);
          setReport([...results, ...rejected].sort((a, b) => a.row - b.row));
          if (results.some(({ status }) => status)) void refreshStudents();
        } catch (error) {
          showDialog({ title: 'Student import failed', message: error instanceof Error ? error.message : 'Please try again.' });
          return;
        } finally {
          setImporting(false);
        }
      },
    });
  }

  const created = report?.filter((row) => row.status === 'created').length ?? 0;
  const updated = report?.filter((row) => row.status === 'updated').length ?? 0;
  return (
    <DashboardPanel className="space-y-5">
      <SectionHeader
        title="Import Students"
        description="Create student accounts or replace passwords for existing roll numbers using one CSV file."
      />
      <div className="grid gap-5 lg:grid-cols-2">
        <section aria-labelledby="student-csv-columns">
          <h3 id="student-csv-columns" className="font-semibold">Required CSV columns</h3>
          <dl className="mt-2 divide-y divide-[var(--color-border)] rounded-xl border border-[var(--color-border)] text-sm">
            {csvColumns.map(([name, example]) => (
              <div key={name} className="grid gap-1 px-3 py-2 sm:grid-cols-[8rem_1fr]">
                <dt className="font-semibold">{name}</dt>
                <dd className="text-[var(--color-text-muted)]">{example}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-sm text-[var(--color-text-muted)]">
            Student Name and Program are optional. Program codes are {Object.keys(PROGRAM_MAP).join(', ')}.
            Batch is calculated from the roll number. If you include a Batch column, it must match.
            Students complete missing profile details when they sign in.
          </p>
        </section>
        <section className="space-y-3 self-start rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-4">
          <label className="block font-semibold" htmlFor="student-import-csv">Student CSV file</label>
          <p id="student-csv-limits" className="text-sm text-[var(--color-text-muted)]">
            Include one header row and up to {STUDENT_IMPORT_MAX_ROWS} students. The file limit is 256 KiB.
          </p>
          <input
            ref={fileInput}
            id="student-import-csv"
            aria-describedby="student-csv-limits student-csv-columns"
            type="file"
            accept=".csv,text/csv"
            className="block w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-2 text-sm file:mr-3 file:cursor-pointer file:rounded-md file:border-0 file:bg-[var(--color-surface-muted)] file:px-3 file:py-1.5 file:font-semibold"
            disabled={importing || report !== null}
            onChange={(event) => setFile(event.currentTarget.files?.[0] ?? null)}
          />
          <p className="text-sm text-[var(--color-text-muted)]">
            The password is the middle seven digits of the CNIC. The CSV and CNICs stay on this device.
          </p>
          <Button disabled={!file || importing || report !== null} onClick={confirmImport}>
            {importing ? 'Importing…' : 'Import CSV'}
          </Button>
        </section>
      </div>
      {report && (
        <section aria-label="Student import report" className="space-y-3 border-t border-[var(--color-border)] pt-3">
          <p role="status">{created} created, {updated} passwords updated, {report.length - created - updated} skipped.</p>
          <ul className="max-h-60 list-disc overflow-auto pl-5 text-sm">
            {report.map(({ row, rollNo, status, error }) => (
              <li key={row}>
                {rollNo ? `${rollNo} (row ${row})` : `Row ${row}`} · {error ?? (status === 'created' ? 'Created' : 'Password updated')}
              </li>
            ))}
          </ul>
          <Button variant="outline" disabled={!canDismiss} onClick={() => setReport(null)}>Dismiss</Button>
        </section>
      )}
    </DashboardPanel>
  );
}
