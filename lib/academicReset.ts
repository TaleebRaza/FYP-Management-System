import { isProjectGraded, GRADED_PROJECT_LOCK_MESSAGE } from './gradedProject';
import mongoose from 'mongoose';
import { withTransaction } from './transaction';

import connectToDatabase from './mongodb';
import { isValidStudentBatch, isValidStudentProgram } from './studentProfile';

import User from '../models/User';
import Project from '../models/Project';
import { releaseSupervisorProjectSlot } from './supervisorCapacity';
import { enqueueDeletedProjectStorage } from './projectStorageCleanup';
import { createProjectWithUniqueInviteCode } from './projectCreation';
import { deleteProjectAndUpdateVivas } from './vivaScheduling';

const PROGRAM_BATCH_CHANGE_COOLDOWN_MS = 24 * 60 * 60 * 1000;


type AcademicResetActor = 'admin' | 'student';

type ResetStudentAcademicInfoParams = {
  targetUserId: string;
  newProgram?: string;
  newBatch?: string;
  actor: AcademicResetActor;
  enforceStudentCooldown?: boolean;
};

export class AcademicResetError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'AcademicResetError';
    this.statusCode = statusCode;
  }
}

function formatCooldown(ms: number) {
  const hours = Math.floor(ms / 3600000);
  const minutes = Math.ceil((ms % 3600000) / 60000);

  if (hours > 0) {
    return `${hours} hour${hours === 1 ? '' : 's'}${minutes > 0 ? ` and ${minutes} minute${minutes === 1 ? '' : 's'}` : ''}`;
  }

  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

export async function resetStudentAcademicInfo({
  targetUserId,
  newProgram,
  newBatch,
  actor,
  enforceStudentCooldown = false,
}: ResetStudentAcademicInfoParams) {
  await connectToDatabase();

  if (!mongoose.Types.ObjectId.isValid(targetUserId)) {
    throw new AcademicResetError('Invalid student account.', 400);
  }

  const providedProgram = typeof newProgram === 'string' && newProgram.trim().length > 0;
  const providedBatch = typeof newBatch === 'string' && newBatch.trim().length > 0;

  if (!providedProgram && !providedBatch) {
    throw new AcademicResetError('Program or Batch is required.', 400);
  }

  return await withTransaction(async (mongoSession) => {
    const student = await User.findById(targetUserId).session(mongoSession);

    if (!student || student.role !== 'student') {
      throw new AcademicResetError('Student not found.', 404);
    }

    const currentProgram = String(student.program || '').trim().toUpperCase();
    const currentBatch = String(student.batch || '').trim();

    const finalProgram = providedProgram ? String(newProgram).trim().toUpperCase() : currentProgram;
    const finalBatch = providedBatch ? String(newBatch).trim() : currentBatch;

    if (providedProgram && !isValidStudentProgram(finalProgram)) {
      throw new AcademicResetError('Invalid program selected.', 400);
    }

    if (providedBatch && !isValidStudentBatch(finalBatch)) {
      throw new AcademicResetError('Invalid batch selected.', 400);
    }

    const programChanged = providedProgram && finalProgram !== currentProgram;
    const batchChanged = providedBatch && finalBatch !== currentBatch;

    if (!programChanged && !batchChanged) {
      throw new AcademicResetError('No changes selected. Academic information is already the same.', 400);
    }

    if (actor === 'student' && enforceStudentCooldown && student.lastProgramBatchChangeAt) {
      const lastChangeTime = new Date(student.lastProgramBatchChangeAt).getTime();
      const timeSinceLastChange = Date.now() - lastChangeTime;

      if (timeSinceLastChange < PROGRAM_BATCH_CHANGE_COOLDOWN_MS) {
        const remainingTime = PROGRAM_BATCH_CHANGE_COOLDOWN_MS - timeSinceLastChange;

        throw new AcademicResetError(
          `You can change Program/Batch once per day. Please try again in ${formatCooldown(remainingTime)}.`,
          429
        );
      }
    }

    const oldProject = await Project.findOne({ members: student._id }).session(mongoSession);

    if (actor === 'student' && await isProjectGraded(oldProject?._id, mongoSession)) {
      throw new AcademicResetError(GRADED_PROJECT_LOCK_MESSAGE, 403);
    }

    let queuedDeletionBytes = 0;

    if (oldProject) {
      const oldProjectMembers = Array.isArray(oldProject.members) ? oldProject.members : [];

      const isOnlyMember =
        oldProjectMembers.length <= 1 ||
        oldProjectMembers.every((member: unknown) => String(member) === String(student._id));

      if (isOnlyMember) {
        const cleanup = await enqueueDeletedProjectStorage({
          project: oldProject,
          extraPdfUrls: [oldProject.pdfUrl],
          reason: 'academic-reset',
          session: mongoSession,
        });
        queuedDeletionBytes = cleanup.queuedDeletionBytes;

        if (oldProject.supervisorId && !await releaseSupervisorProjectSlot(oldProject.supervisorId, mongoSession)) {
          throw new AcademicResetError('Unable to release the previous supervisor capacity.', 409);
        }
        await deleteProjectAndUpdateVivas(oldProject._id, mongoSession);
      } else {
        await Project.findByIdAndUpdate(
          oldProject._id,
          { $pull: { members: student._id } },
          { session: mongoSession }
        );
      }
    }

    await createProjectWithUniqueInviteCode({
      supervisorId: null,
      members: [student._id],
      title: '',
      titleFingerprint: '',
      domains: [],
      pdfUrl: '',
      pdfSize: 0,
      status: 'Pending',
      maxTeamSize: 2,
      stage: 'PROPOSAL',
    }, mongoSession);

    student.program = finalProgram;
    student.batch = finalBatch;
    if (actor === 'student') {
      student.lastProgramBatchChangeAt = new Date();
    }

    await student.save({ session: mongoSession });

    return {
      message:
        actor === 'admin'
          ? 'Academic information updated by Admin. Student has been reset.'
          : 'Academic information updated. Your dashboard has been reset.',
      queuedDeletionBytes,
    };
  });

}
