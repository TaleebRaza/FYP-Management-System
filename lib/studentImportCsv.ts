import { PROGRAM_MAP } from '../config/appSettings';
import { getBatchFromRollNo, isValidRollNo, normalizeRollNo } from './rollNo';
import { STUDENT_IMPORT_BCRYPT_COST, STUDENT_IMPORT_MAX_ROWS, type StudentImportRow } from './studentImport';

const HEADERS = {
  name: ['student name', 'name'],
  rollNo: ['student roll no', 'roll no', 'roll number'],
  cnic: ['cnic full', 'full cnic', 'cnic'],
  program: ['program'],
  birthDate: ['date of birth'],
  batch: ['batch'],
} as const;

function readRecords(csv: string) {
  const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n|\r|\n|$)/y;
  const records: { row: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let row = 1;
  do {
    const match = field.exec(csv);
    if (!match) return { error: 'The CSV contains an invalid quoted field.' };
    cells.push(match[1]?.replaceAll('""', '"') ?? match[2]);
    if (match[3] !== ',') {
      if (cells.length > 1 || cells[0].trim()) records.push({ row, cells });
      if (records.length > STUDENT_IMPORT_MAX_ROWS + 1) {
        return { error: `Select a CSV with at most ${STUDENT_IMPORT_MAX_ROWS} student rows.` };
      }
      row += 1;
      cells = [];
    }
  } while (field.lastIndex < csv.length || cells.length);
  return { records };
}

export function parseStudentImportCsv(csv: string) {
  const parsed = readRecords(csv.replace(/^\uFEFF/, ''));
  if (parsed.error) return { error: parsed.error };
  const [header, ...records] = parsed.records ?? [];
  if (!header || !records.length) return { error: 'The CSV must contain headers and at least one student row.' };

  const headers = header.cells.map((cell) => cell.trim().toLowerCase().replace(/\s+/g, ' '));
  const columns = Object.entries(HEADERS).map(([key, aliases]) => {
    const indexes = headers.flatMap((name, index) => aliases.some((alias) => alias === name) ? [index] : []);
    return { key, indexes };
  });
  if (columns.some(({ key, indexes }) => indexes.length > 1 || (key !== 'batch' && !indexes.length))) {
    return { error: 'Use one column each for Student Name, Roll No, Full CNIC, Program, and Date of Birth. Batch is optional.' };
  }
  const indexes = Object.fromEntries(columns.map(({ key, indexes }) => [key, indexes[0]]));
  const rollNumbers = new Set<string>();
  const duplicates = new Set<string>();
  for (const { cells } of records) {
    const rollNo = normalizeRollNo(cells[indexes.rollNo]);
    if (rollNumbers.has(rollNo)) duplicates.add(rollNo);
    rollNumbers.add(rollNo);
  }

  return { rows: records.map(({ row, cells }) => {
    const rollNo = normalizeRollNo(cells[indexes.rollNo]);
    const validRollNo = isValidRollNo(rollNo);
    const invalid = (error: string) => ({ row, rollNo: validRollNo ? rollNo : undefined, error });
    if (cells.length !== headers.length) return invalid('Column count does not match the header.');
    if (!validRollNo) return invalid('Roll number must match F24-0001 or S24-0001.');
    if (duplicates.has(rollNo)) return invalid('Duplicate roll number in this file.');

    const name = cells[indexes.name].trim();
    if (!name || name.length > 100) return invalid('Student name must contain 1 to 100 characters.');
    const program = cells[indexes.program].trim().toUpperCase();
    if (!Object.hasOwn(PROGRAM_MAP, program)) return invalid('Unknown program code.');
    const batch = getBatchFromRollNo(rollNo);
    const suppliedBatch = cells[indexes.batch]?.trim();
    if (suppliedBatch && suppliedBatch.toLowerCase() !== batch.toLowerCase()) {
      return invalid('Batch does not match the roll number.');
    }
    const cnic = cells[indexes.cnic].trim();
    if (!/^(?:\d{13}|\d{5}-\d{7}-\d)$/.test(cnic)) return invalid('Full CNIC must contain 13 digits.');
    const birthDate = cells[indexes.birthDate].trim();
    const date = new Date(`${birthDate}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate) || !Number.isFinite(date.getTime())
      || date.toISOString().slice(0, 10) !== birthDate) {
      return invalid('Date of birth must be a valid date in YYYY-MM-DD format.');
    }
    const password = cnic.replaceAll('-', '').slice(5, 12) + birthDate.slice(-2);
    return { row, rollNo, student: { name, program }, password };
  }) };
}

export async function prepareStudentImport(
  csv: string,
  getExistingRollNumbers: (rollNumbers: string[]) => Promise<string[]>,
) {
  const parsed = parseStudentImportCsv(csv);
  if (!parsed.rows) throw new Error(parsed.error);
  const rejected = parsed.rows.filter((entry) => 'error' in entry);
  const valid = parsed.rows.filter((entry) => 'student' in entry);
  const rows: StudentImportRow[] = [];
  if (!valid.length) return { rows, rejected };

  const existing = new Set(await getExistingRollNumbers(valid.map(({ rollNo }) => rollNo)));
  const { hash } = await import('bcryptjs');
  for (const { row, rollNo, student, password } of valid) {
    rows.push({
      row,
      rollNo,
      passwordHash: await hash(password, STUDENT_IMPORT_BCRYPT_COST),
      ...(existing.has(rollNo) ? {} : { student }),
    });
  }
  return { rows, rejected };
}
