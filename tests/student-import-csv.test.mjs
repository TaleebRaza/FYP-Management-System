import assert from 'node:assert/strict';
import test from 'node:test';
import { importTypeScriptModuleWithDependencies } from './support/importTypeScript.mjs';

const { parseStudentImportCsv, prepareStudentImport } = await importTypeScriptModuleWithDependencies('lib/studentImportCsv.ts');
const { verifyPassword } = await importTypeScriptModuleWithDependencies('lib/security/password.ts');
const header = 'Student Name,Student Roll No,CNIC Full,Program,Date of Birth';

test('CSV parsing preserves leading zeros and derives the batch and calendar day', () => {
  const parsed = parseStudentImportCsv(
    `\uFEFF${header},Batch\r\n"Student, ""A""", f24-0001 ,01234-0012345-6,bscs,2000-01-31,Fall 2024\r\n`
    + 'Student B,S25-0002,0123400123456,BSSE,2000-02-09,Spring 2025\r\n'
  );
  assert.deepEqual(parsed.rows.map(({ student, password }) => [student.name, password]), [
    ['Student, "A"', '001234531'],
    ['Student B', '001234509'],
  ]);
});

test('CSV validation rejects ambiguity and malformed data without echoing the sensitive values', () => {
  const badDate = '2001-02-29';
  const badCnic = '123456789012';
  const row = (rollNo, birthDate = '2000-02-29', cnic = '0123400123456') =>
    `Student,${rollNo},${cnic},BSCS,${birthDate}`;
  const parsed = parseStudentImportCsv([
    header, row('f24-0001'), row('F24-0001'), row('F24-0002', badDate),
    row('F24-0003', '2000-02-29', badCnic), row(badCnic), row('F24-0004') + ',',
  ].join('\n'));
  assert.equal(parsed.rows.filter(({ error }) => error).length, 6);
  assert.doesNotMatch(JSON.stringify(parsed), new RegExp(`${badCnic}|${badDate}`));
  assert.match(parseStudentImportCsv(`${header}\n"Unclosed`).error, /quoted field/);
  assert.match(parseStudentImportCsv([header, ...Array(201).fill(row('F24-0005'))].join('\n')).error, /200/);
});

test('the client sends salted hashes, and includes profile fields only for new accounts', async () => {
  const { rows, rejected } = await prepareStudentImport([
    header,
    'Existing Student,F24-0001,01234-0012345-6,BSCS,2000-02-29',
    'New Student,S24-0002,0123400123456,BSCS,2000-02-29',
    'Invalid Student,F24-0003,1234,BSCS,2000-02-29',
  ].join('\n'), async (rollNumbers) => {
    assert.deepEqual(rollNumbers, ['F24-0001', 'S24-0002']);
    return ['F24-0001'];
  });
  assert.equal(rejected.length, 1);
  assert.deepEqual(Object.keys(rows[0]), ['row', 'rollNo', 'passwordHash']);
  assert.deepEqual(rows[1].student, { name: 'New Student', program: 'BSCS' });
  assert.doesNotMatch(JSON.stringify(rows), /01234-0012345-6|0123400123456|2000-02-29|001234529|Existing Student/);
  assert.notEqual(rows[0].passwordHash, rows[1].passwordHash);
  for (const { passwordHash } of rows) {
    assert.deepEqual(await verifyPassword('001234529', passwordHash), { matches: true, needsRehash: true });
  }
});
