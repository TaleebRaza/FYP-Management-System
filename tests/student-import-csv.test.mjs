import assert from 'node:assert/strict';
import test from 'node:test';
import { importTypeScriptModuleWithDependencies } from './support/importTypeScript.mjs';

const { parseStudentImportCsv, prepareStudentImport } = await importTypeScriptModuleWithDependencies('lib/studentImportCsv.ts');
const { verifyPassword } = await importTypeScriptModuleWithDependencies('lib/security/password.ts');
const header = 'Student Name,Student Roll No,CNIC Full,Program';

test('CSV parsing takes only the middle seven CNIC digits and preserves leading zeros', () => {
  const parsed = parseStudentImportCsv(
    `\uFEFF${header},Batch\r\n"Student, ""A""", f24-0001 ,01234-0012345-6,bscs,Fall 2024\r\n`
    + 'Student B,S25-0002,0123400987656,BSSE,Spring 2025\r\n'
  );
  assert.deepEqual(parsed.rows.map(({ student, password }) => [student.name, password]), [
    ['Student, "A"', '0012345'],
    ['Student B', '0098765'],
  ]);
});

test('CSV validation rejects ambiguity and malformed data without echoing the sensitive values', () => {
  const badCnic = '123456789012';
  const row = (rollNo, cnic = '0123400123456') => `Student,${rollNo},${cnic},BSCS`;
  const parsed = parseStudentImportCsv([
    header, row('f24-0001'), row('F24-0001'), row('F24-0003', badCnic), row(badCnic), row('F24-0004') + ',',
  ].join('\n'));
  assert.equal(parsed.rows.filter(({ error }) => error).length, 5);
  assert.doesNotMatch(JSON.stringify(parsed), new RegExp(badCnic));
  assert.match(parseStudentImportCsv(`${header}\n"Unclosed`).error, /quoted field/);
  assert.match(parseStudentImportCsv([header, ...Array(201).fill(row('F24-0005'))].join('\n')).error, /200/);
});

test('only roll number and CNIC columns are required, and optional student fields can be blank', () => {
  const minimal = parseStudentImportCsv('Roll No,CNIC\nF24-0020,0123400123456');
  const partial = parseStudentImportCsv(`${header}\n,F24-0021,0123400123456,BSCS\nStudent,F24-0022,0123400123456,`);
  assert.deepEqual(minimal.rows[0].student, { name: undefined, program: undefined });
  assert.deepEqual(partial.rows.map(({ student }) => student), [
    { name: undefined, program: 'BSCS' },
    { name: 'Student', program: undefined },
  ]);
  assert.match(parseStudentImportCsv('Roll No,Program\nF24-0020,BSCS').error, /Full CNIC/);
});

test('the client ignores legacy birth dates and sends salted hashes with profile fields only for new accounts', async () => {
  const { rows, rejected } = await prepareStudentImport([
    `${header},Date of Birth`,
    'Existing Student,F24-0001,01234-0012345-6,BSCS,2000-02-29',
    'New Student,S24-0002,0123400123456,BSCS,',
    'Invalid Student,F24-0003,1234,BSCS,',
  ].join('\n'), async (rollNumbers) => {
    assert.deepEqual(rollNumbers, ['F24-0001', 'S24-0002']);
    return ['F24-0001'];
  });
  assert.equal(rejected.length, 1);
  assert.deepEqual(Object.keys(rows[0]), ['row', 'rollNo', 'passwordHash']);
  assert.deepEqual(rows[1].student, { name: 'New Student', program: 'BSCS' });
  assert.doesNotMatch(JSON.stringify(rows), /01234-0012345-6|0123400123456|2000-02-29|0012345|Existing Student/);
  assert.notEqual(rows[0].passwordHash, rows[1].passwordHash);
  for (const { passwordHash } of rows) {
    assert.deepEqual(await verifyPassword('0012345', passwordHash), { matches: true, needsRehash: true });
  }
  assert.equal((await verifyPassword('001234529', rows[0].passwordHash)).matches, false);
});
