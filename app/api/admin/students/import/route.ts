import { NextRequest, NextResponse } from 'next/server';
import User from '../../../../../models/User';
import RollNumberClaim from '../../../../../models/RollNumberClaim';
import { requireCurrentUser } from '../../../../../lib/security/auth';
import { JSON_BODY_LIMITS, readBoundedJson } from '../../../../../lib/security/request';
import { buildRollNoRegex, getBatchFromRollNo, isValidRollNo, normalizeRollNo } from '../../../../../lib/rollNo';
import { PROGRAM_MAP } from '../../../../../config/appSettings';
import { STUDENT_IMPORT_BCRYPT_COST, STUDENT_IMPORT_MAX_ROWS, type StudentImportRow } from '../../../../../lib/studentImport';
import { createProjectWithUniqueInviteCode } from '../../../../../lib/projectCreation';
import {
  arePasswordChangesPaused,
  PASSWORD_CHANGES_PAUSED,
  withPasswordWrite,
} from '../../../../../lib/passwordChangePause';

const noStore = { headers: { 'Cache-Control': 'no-store' } };

function isNormalizedRollNo(value: unknown): value is string {
  return typeof value === 'string' && value === normalizeRollNo(value) && isValidRollNo(value);
}

function isImportRow(value: unknown): value is StudentImportRow {
  if (!value || typeof value !== 'object') return false;
  const { row, rollNo, passwordHash, student } = value as Partial<StudentImportRow>;
  if (Object.keys(value).length !== (student === undefined ? 3 : 4)
    || !Number.isSafeInteger(row) || Number(row) < 2 || !isNormalizedRollNo(rollNo)
    || typeof passwordHash !== 'string' || !passwordHash.startsWith(`$2b$${STUDENT_IMPORT_BCRYPT_COST}$`)
    || !/^[./A-Za-z0-9]{53}$/.test(passwordHash.slice(7))) {
    return false;
  }
  if (student === undefined) return true;
  return Boolean(student && typeof student === 'object' && Object.keys(student).length === 2
    && typeof student.name === 'string' && student.name.trim() && student.name.length <= 100
    && typeof student.program === 'string' && Object.hasOwn(PROGRAM_MAP, student.program));
}

export async function POST(req: NextRequest) {
  try {
    if (!await requireCurrentUser(req, ['admin'])) {
      return NextResponse.json({ error: 'Administrator access is required.' }, { status: 403 });
    }
    if (await arePasswordChangesPaused()) {
      return NextResponse.json({ error: PASSWORD_CHANGES_PAUSED }, { status: 403 });
    }
    const json = await readBoundedJson(req, JSON_BODY_LIMITS.bulk);
    if (!json.ok) return json.response;
    const input = json.value as { rollNumbers?: unknown; rows?: unknown } | null;
    const invalid = () => NextResponse.json({ error: 'Invalid prepared student import.' }, { status: 400 });
    if (!input || typeof input !== 'object' || Object.keys(input).length !== 1) return invalid();
    const { rollNumbers, rows } = input;
    if (Array.isArray(rollNumbers)) {
      if (!rollNumbers.length || rollNumbers.length > STUDENT_IMPORT_MAX_ROWS || !rollNumbers.every(isNormalizedRollNo)) {
        return invalid();
      }
      const existing = await User.find({ rollNo: { $in: rollNumbers.map(buildRollNoRegex) } }).select('rollNo').lean();
      return NextResponse.json({ existingRollNumbers: existing.map(({ rollNo }) => normalizeRollNo(rollNo)) }, noStore);
    }
    if (!Array.isArray(rows) || !rows.length || rows.length > STUDENT_IMPORT_MAX_ROWS || !rows.every(isImportRow)
      || new Set(rows.map(({ rollNo }) => rollNo)).size !== rows.length
      || new Set(rows.map(({ row }) => row)).size !== rows.length) {
      return invalid();
    }

    const results = [];
    let paused = false;
    for (const { row, rollNo, passwordHash, student } of rows) {
      if (paused) {
        results.push({ row, rollNo, error: PASSWORD_CHANGES_PAUSED });
        continue;
      }
      try {
        const result = await withPasswordWrite(async (session) => {
          const matches = await User.find({ rollNo: buildRollNoRegex(rollNo) })
            .select('_id role').limit(2).session(session).lean();
          if (matches.length > 1 || (matches[0] && matches[0].role !== 'student')) {
            return { error: 'Roll number belongs to a staff account or matches multiple accounts.' };
          }
          if (matches[0]) {
            await User.updateOne({ _id: matches[0]._id, role: 'student' }, {
              $set: { password: passwordHash, resetCode: null, resetCodeExpiry: null, resetAttempts: 0, lastPasswordChange: new Date() },
              $inc: { sessionVersion: 1 },
            }, { session });
            return { status: 'updated' };
          }
          if (!student) return { error: 'The account changed during import. Retry this row.' };
          if (await RollNumberClaim.exists({ _id: rollNo }).session(session)) {
            return { error: 'Roll number is already reserved.' };
          }
          const account = new User({ ...student, rollNo, batch: getBatchFromRollNo(rollNo), role: 'student', password: passwordHash });
          await RollNumberClaim.create([{ _id: rollNo, studentId: account._id }], { session });
          await account.save({ session });
          await createProjectWithUniqueInviteCode({ supervisorId: null, members: [account._id] }, session);
          return { status: 'created' };
        });
        if (!result) paused = true;
        results.push({ row, rollNo, ...(result ?? { error: PASSWORD_CHANGES_PAUSED }) });
      } catch {
        results.push({ row, rollNo, error: 'Could not apply this row. Check the account and retry this row.' });
      }
    }
    return NextResponse.json({ results }, noStore);
  } catch {
    console.error('student_import_failed');
    return NextResponse.json({ error: 'Unable to import students.' }, { status: 500 });
  }
}
