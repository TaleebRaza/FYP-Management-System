import { invalidatePublicContent, PUBLIC_SUPERVISORS_TAG } from '../../../lib/publicContentCache';
import { NextRequest, NextResponse } from 'next/server';
import mongoose from 'mongoose';
import { withSharedWriteTransaction, TransactionBusyError } from '../../../lib/transaction';
import connectToDatabase from '../../../lib/mongodb';
import User from '../../../models/User';
import RollNumberClaim from '../../../models/RollNumberClaim';
import {
  buildRollNoRegex,
  isValidRollNo,
  normalizeRollNo,
} from '../../../lib/rollNo';
import { PROGRAM_MAP } from '../../../config/appSettings';
import { hasStudentName } from '../../../lib/studentProfile';
import { calculateLateRegistrationFine } from '../../../lib/lateRegistrationFine';
import RegistrationPolicy from '../../../models/RegistrationPolicy';
import {
  REGISTRATION_POLICY_KEY,
  buildRegistrationPunishmentSnapshot,
  getOrCreateRegistrationPolicy,
  serializeRegistrationPolicy,
} from '../../../lib/registrationPolicy';
import { hashPassword, validatePassword } from '../../../lib/security/password';
import {
  isValidRegistrationEmailAddress,
  normalizeEmailAddress,
  normalizeText,
} from '../../../lib/security/input';
import { createProjectWithUniqueInviteCode } from '../../../lib/projectCreation';
import { createSupervisorJoinNotification } from '../../../lib/supervisorJoinNotification';
import { consumeRateLimitDimensions, rateLimitResponse } from '../../../lib/rateLimit';
import {
  capacityReservationError,
  reserveSupervisorProjectSlot,
} from '../../../lib/supervisorCapacity';
import { recordPortalActivity } from '../../../lib/portalActivityLog';
import { JSON_BODY_LIMITS, readBoundedJson } from '../../../lib/security/request';
import { getPortalPause } from '../../../lib/portalPause';

export async function POST(req: NextRequest) {
  try {
    const portal = await getPortalPause();
    if (portal.paused) {
      return NextResponse.json({ code: 'PORTAL_PAUSED', error: portal.reason }, { status: 503 });
    }
    const json = await readBoundedJson(req, JSON_BODY_LIMITS.form);
    if (!json.ok) return json.response;
    const { name, email, rollNo, password, supervisorId, program, batch } = json.value as {
      name?: unknown;
      email?: unknown;
      rollNo?: unknown;
      password?: unknown;
      supervisorId?: string;
      program?: unknown;
      batch?: unknown;
    };
    const normalizedName = normalizeText(name, 100);
    const normalizedEmail = normalizeEmailAddress(email);
    const normalizedRollNo = normalizeRollNo(rollNo);
    const normalizedPassword = String(password || '');
    const normalizedProgram = String(program || 'BSCS').trim().toUpperCase();
    const normalizedBatch = normalizeText(batch, 20);

    if (!hasStudentName(normalizedName, normalizedRollNo) || !normalizedEmail || !normalizedRollNo || !normalizedPassword || !normalizedBatch) {
      return NextResponse.json(
        { error: 'Name, email, roll number, password, and batch are required.' },
        { status: 400 }
      );
    }

    if (!isValidRegistrationEmailAddress(normalizedEmail)) {
      return NextResponse.json({ error: 'Use an email address ending in @student.uoh.edu.pk or @uoh.edu.pk.' }, { status: 400 });
    }

    if (!isValidRollNo(normalizedRollNo)) {
      return NextResponse.json(
        { error: 'Roll number must match F/S followed by two digits, a hyphen, and four digits (for example, F23-0201).' },
        { status: 400 }
      );
    }

    if (!validatePassword(normalizedPassword)) {
      return NextResponse.json({ error: 'Password must be 10 to 128 characters.' }, { status: 400 });
    }

    if (!Object.prototype.hasOwnProperty.call(PROGRAM_MAP, normalizedProgram)) {
      return NextResponse.json({ error: 'Invalid program selected.' }, { status: 400 });
    }

    await connectToDatabase();
    const rateLimit = await consumeRateLimitDimensions(
      'registration',
      `${normalizedRollNo}:${normalizedEmail}`,
      req.headers,
      5
    );

    if (!rateLimit.allowed) {
      return rateLimitResponse('Too many registration attempts. Try again later.', rateLimit.resetAt);
    }

    // The client-side lock is only informational. This server check is authoritative.
    const currentPolicyDocument = await getOrCreateRegistrationPolicy();
    const currentPolicy = serializeRegistrationPolicy(currentPolicyDocument);
    if (!currentPolicy.isOpen) {
      return NextResponse.json(
        {
          code: 'REGISTRATION_CLOSED',
          error: currentPolicy.closedMessage,
          policy: currentPolicy,
        },
        { status: 403 }
      );
    }

    // Keep all legacy user records untouched, but treat every existing roll number as taken.
    // The claim collection also preserves roll numbers claimed by registrations made after
    // this change, even if the corresponding user account is later removed.
    const [existingEmailUser, existingRollUser, existingRollNumberClaim] = await Promise.all([
      User.findOne({ email: normalizedEmail }).select('_id').lean(),
      User.findOne({
        $or: [
          { rollNo: normalizedRollNo },
          { rollNo: buildRollNoRegex(normalizedRollNo) },
        ],
      }).select('_id').lean(),
      RollNumberClaim.exists({ _id: normalizedRollNo }),
    ]);

    if (existingRollUser || existingRollNumberClaim) {
      return NextResponse.json(
        { error: 'This roll number is already registered.' },
        { status: 409 }
      );
    }

    if (existingEmailUser) {
      return NextResponse.json(
        { error: 'This email address is already registered.' },
        { status: 409 }
      );
    }

    if (supervisorId && !mongoose.Types.ObjectId.isValid(supervisorId)) {
      return NextResponse.json({ error: 'Invalid supervisor selected.' }, { status: 400 });
    }

    const hashedPassword = await hashPassword(normalizedPassword);
    try {
      const { newStudent, registrationPunishment } = await withSharedWriteTransaction(async (session) => {

        // Atomically claim permission to register inside the same transaction.
        // Closing registration concurrently updates this document and prevents a stale form from succeeding.
        const transactionPolicyDocument = await RegistrationPolicy.findOneAndUpdate(
          { policyKey: REGISTRATION_POLICY_KEY, isOpen: true },
          { $inc: { registrationsAccepted: 1 } },
          { returnDocument: 'after', session }
        );

        if (!transactionPolicyDocument) {
          const closedError = Object.assign(new Error('Registration is currently closed.'), {
            code: 'REGISTRATION_CLOSED',
          });
          throw closedError;
        }

        const transactionPolicy = serializeRegistrationPolicy(transactionPolicyDocument);
        const lateRegistrationAssessment = calculateLateRegistrationFine(
          new Date(),
          transactionPolicy.lateFineAccrual
        );
        const registrationPunishment = buildRegistrationPunishmentSnapshot(transactionPolicy);

        if (supervisorId) {
          const reservation = await reserveSupervisorProjectSlot(supervisorId, session);
          if (reservation !== 'reserved') {
            throw Object.assign(new Error(capacityReservationError(reservation)), {
              code: `CAPACITY_${reservation.toUpperCase()}`,
            });
          }
        }

        const newStudent = new User({
          name: normalizedName,
          email: normalizedEmail,
          rollNo: normalizedRollNo,
          password: hashedPassword,
          role: 'student',
          program: normalizedProgram,
          batch: normalizedBatch,
          semester: '7th Semester',
          supervisorId: supervisorId || null,
          status: supervisorId ? 'Pending' : 'Unassigned',
          remarks: '',
          lateRegistrationDays: lateRegistrationAssessment.daysLate,
          lateRegistrationFine: lateRegistrationAssessment.fineAmount,
          registrationPunishment,
        });

        // _id is always unique, so this is the database-level guarantee that two
        // simultaneous requests cannot register the same normalized roll number.
        await RollNumberClaim.create(
          [{ _id: normalizedRollNo, studentId: newStudent._id }],
          { session }
        );

        await newStudent.save({ session });

        const supervisor = supervisorId
          ? await User.findOne({ _id: supervisorId, role: 'supervisor' }).select('email notificationsEnabled').session(session)
          : null;
        const newProject = await createProjectWithUniqueInviteCode({
          supervisorId: supervisorId || null,
          members: [newStudent._id],
          ...(supervisor ? { supervisorNotifications: [await createSupervisorJoinNotification(newStudent, supervisor, session)] } : {}),
        }, session);

        newStudent.projectId = newProject._id;
        await newStudent.save({ session });
        return { newStudent, registrationPunishment };
      });

      if (supervisorId) invalidatePublicContent(PUBLIC_SUPERVISORS_TAG);
      await recordPortalActivity({
        action: 'student-registered',
        actorId: newStudent._id.toString(),
        actorRole: 'student',
        actorName: newStudent.name,
        actorRollNo: newStudent.rollNo,
      });

      const punishmentMessage = registrationPunishment.active
        ? registrationPunishment.category === 'fine'
          ? ` An admin fine of PKR ${registrationPunishment.amount.toLocaleString()} has been attached to this registration.`
          : ` The following admin requirement has been attached: ${registrationPunishment.title}.`
        : '';

      return NextResponse.json(
        {
          message: `Registration successful! You can now sign in.${punishmentMessage}`,
          punishment: registrationPunishment.active ? registrationPunishment : null,
        },
        { status: 201 }
      );
    } catch (transactionError) {
      const errorCode = (transactionError as { code?: unknown }).code;
      if (errorCode === 'REGISTRATION_CLOSED') {
        const latestPolicy = serializeRegistrationPolicy(await getOrCreateRegistrationPolicy());
        return NextResponse.json(
          {
            code: 'REGISTRATION_CLOSED',
            error: latestPolicy.closedMessage,
            policy: latestPolicy,
          },
          { status: 403 }
        );
      }

      if (errorCode === 11000) {
        const duplicateKey = transactionError as {
          keyPattern?: Record<string, number>;
          keyValue?: Record<string, unknown>;
        };
        const isRollNumberDuplicate =
          Boolean(duplicateKey.keyPattern?.rollNo) ||
          (Boolean(duplicateKey.keyPattern?._id) && duplicateKey.keyValue?._id === normalizedRollNo);

        return NextResponse.json(
          {
            error: isRollNumberDuplicate
              ? 'This roll number is already registered.'
              : 'This email address is already registered.',
          },
          { status: 409 }
        );
      }

      if (typeof errorCode === 'string' && errorCode.startsWith('CAPACITY_')) {
        return NextResponse.json(
          { error: (transactionError as Error).message },
          { status: errorCode === 'CAPACITY_MISSING' ? 404 : 409 }
        );
      }

      throw transactionError;
    }
  } catch (error) {
    if (error instanceof TransactionBusyError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    console.error('Registration error:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Registration failed. Please try again.' }, { status: 500 });
  }
}
