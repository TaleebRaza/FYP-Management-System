'use client';

import { useEffect, useState } from 'react';
import type { ShowDialog } from '../../app/_components/PortalDialog';
import type { StudentImportRow } from '../../lib/studentImport';
import { prepareStudentImport } from '../../lib/studentImportCsv';
import { Button } from '../ui';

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

export default function StudentImport({ paused, visible, showDialog, refreshStudents }: {
  paused?: boolean;
  visible: boolean;
  showDialog: ShowDialog;
  refreshStudents: () => unknown;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [report, setReport] = useState<ImportResult[] | null>(null);
  const [canDismiss, setCanDismiss] = useState(false);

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
    <section className="mb-5 space-y-3 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5">
      <h2 className="text-lg font-semibold">Import student accounts</h2>
      <label className="block text-sm" htmlFor="student-import-csv">Student CSV file</label>
      <p id="student-csv-columns" className="text-sm text-[var(--color-text-muted)]">
        Student Name, Roll No, Full CNIC, Program, and Date of Birth (YYYY-MM-DD). Batch is calculated from the roll number.
        The CSV, CNICs, and dates of birth stay on this device.
      </p>
      {paused && <p role="status" className="text-sm">Resume password changes before importing students.</p>}
      <div className="flex flex-wrap items-center gap-3">
        <input
          id="student-import-csv"
          aria-describedby="student-csv-columns"
          type="file"
          accept=".csv,text/csv"
          disabled={paused !== false || importing || report !== null}
          onChange={(event) => {
            setFile(event.currentTarget.files?.[0] ?? null);
            event.currentTarget.value = '';
          }}
        />
        {file && <span className="text-sm" role="status">{file.name}</span>}
        <Button disabled={!file || paused !== false || importing || report !== null} onClick={confirmImport}>
          {importing ? 'Importing…' : 'Import CSV'}
        </Button>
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
    </section>
  );
}
