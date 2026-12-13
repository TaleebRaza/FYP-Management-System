import assert from 'node:assert/strict';
import test from 'node:test';
import { importTypeScriptModuleWithDependencies } from './support/importTypeScript.mjs';

const { buildSupervisorLoginReport } = await importTypeScriptModuleWithDependencies('lib/supervisorLoginReport.ts');

test('monthly counts reset at midnight in Pakistan before ranking', () => {
  const supervisors = [
    { name: 'Previous leader', monthlyLoginCount: 99, lastLoginMonth: '2026-12' },
    { name: 'B', monthlyLoginCount: 2, lastLoginMonth: '2027-01' },
    { name: 'Leader', monthlyLoginCount: 5, lastLoginMonth: '2027-01' },
    { name: 'A', monthlyLoginCount: 2, lastLoginMonth: '2027-01' },
    { name: 'Never logged in' },
  ];
  assert.equal(buildSupervisorLoginReport(supervisors, new Date('2026-12-31T18:59:59Z'))[0].total, 99);
  const rows = buildSupervisorLoginReport(supervisors, new Date('2026-12-31T19:00:00Z'));
  assert.deepEqual(rows, [
    { label: 'Leader', total: 5 }, { label: 'A', total: 2 }, { label: 'B', total: 2 },
    { label: 'Never logged in', total: 0 }, { label: 'Previous leader', total: 0 },
  ]);
  assert.equal(supervisors[0].monthlyLoginCount, 99);
});

test('legacy last-login dates never appear in report rows', () => {
  const rows = buildSupervisorLoginReport([
    { name: 'A', lastLoginAt: '2026-10-14T22:00:00Z' },
    { name: 'B', lastLoginMonth: '2026-09' },
    { name: 'C' },
  ]);
  assert.deepEqual(rows, [
    { label: 'A', total: 0 },
    { label: 'B', total: 0 },
    { label: 'C', total: 0 },
  ]);
});
