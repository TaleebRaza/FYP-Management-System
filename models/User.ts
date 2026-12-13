import mongoose, { Schema } from 'mongoose';
import { normalizeRollNo } from '../lib/rollNo';
import { normalizeExtraSupervisorSlots } from '../lib/supervisorSlots';

const UserSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 100 },
  email: { type: String, required: false, unique: true, sparse: true, trim: true, lowercase: true, maxlength: 254 },
  rollNo: { type: String, required: true, unique: true, set: normalizeRollNo, maxlength: 40 },
  password: { type: String, required: true, select: false },
  role: { type: String, enum: ['admin', 'supervisor', 'student'], required: true },

  program: { type: String, enum: ['BSCS', 'BSAI', 'BSTN', 'BSSE', 'BSCYS', 'BSROB', 'BSDS'], required: false },

  batch: { type: String, required: false }, // e.g., "Fall 2026"
  semester: { type: String, default: '7th Semester' }, // Default for new signups


  migrationCode: { type: String, required: false, trim: true, maxlength: 32, select: false },
  notificationsEnabled: { type: Boolean, default: true },
  extraSlots: {
    type: Number,
    default: 0,
    min: 0,
    max: 10,
    set: normalizeExtraSupervisorSlots,
  },
  // Written only after the explicit capacity reconciliation/backfill has verified it.
  occupiedSlots: { type: Number, default: 0, min: 0 },
  isActive: { type: Boolean, default: true },
  sessionVersion: { type: Number, default: 0, min: 0 },
  authenticatorEnrolledAt: { type: Date, select: false },
  authenticatorSecret: { type: String, select: false },
  authenticatorLastStep: { type: Number, select: false },
  pendingAuthenticator: {
    type: new Schema({
      secret: String, expiresAt: Date, sessionVersion: Number,
    }, { _id: false }),
    select: false,
  },

  monthlyLoginCount: { type: Number, default: 0 },
  lastLoginMonth: { type: String, default: '' },

  resetCode: { type: String, required: false, select: false },
  resetCodeExpiry: { type: Date, required: false, select: false },
  resetEmailCount: { type: Number, default: 0, select: false },
  resetEmailSentAt: { type: Date, required: false, select: false },
  resetAttempts: { type: Number, default: 0, select: false },
  lastPasswordChange: { type: Date, required: false },
  lastEmailChangeAt: { type: Date, required: false, select: false },
  pendingEmailChange: {
    type: new Schema({
      email: String, code: String, expiresAt: Date, attempts: Number, sentAt: Date,
    }, { _id: false }),
    required: false, select: false,
  },
  lastNameChangeAt: { type: Date, required: false },

  // Limits student Program/Batch self-editing to once per 24 hours.
  lastProgramBatchChangeAt: { type: Date, required: false },

    // Final automatic date-based assessment. Calculated only once at registration.
  lateRegistrationDays: { type: Number, default: 0, min: 0 },
  lateRegistrationFine: { type: Number, default: 0, min: 0 },
  lateRegistrationFineStatus: {
    type: String,
    enum: ['pending', 'resolved', 'waived'],
    default: 'pending',
  },
  lateRegistrationFineResolvedAt: { type: Date, default: null },

  // Snapshot of the admin-controlled punishment active when this student registered.
  // This is intentionally separate from the automatic late-registration fine above.
  registrationPunishment: {
    active: { type: Boolean, default: false },
    category: { type: String, enum: ['fine', 'other'], default: null },
    title: { type: String, trim: true, maxlength: 120, default: '' },
    description: { type: String, trim: true, maxlength: 1000, default: '' },
    amount: { type: Number, default: 0, min: 0 },
    status: { type: String, enum: ['pending', 'resolved', 'waived'], default: 'pending' },
    policyVersion: { type: Number, default: 0, min: 0 },
    imposedAt: { type: Date, default: null },
    resolvedAt: { type: Date, default: null },
  },

  // --- NEW: Supervisor Broadcast Fields ---
  broadcastType: { type: String, enum: ['text', 'audio', null], default: null },
  broadcastContent: { type: String, default: null },
  broadcastSize: { type: Number, default: 0 },
  broadcastCreatedAt: { type: Date, default: null },

  studentMessageId: { type: String, default: null, maxlength: 128 },
  studentMessageType: { type: String, enum: ['text', 'audio', null], default: null },
  studentMessageContent: { type: String, default: null, maxlength: 500 },
  studentMessageSize: { type: Number, default: 0, min: 0 },
  studentMessageCreatedAt: { type: Date, default: null },
  studentMessageAcknowledgedAt: { type: Date, default: null },
}, {
  timestamps: true
});

// ==========================================
// DATABASE INDEXES
// ==========================================

// Speeds up role-based reads such as supervisor lists and student lists.
UserSchema.index({ role: 1 });



// Speeds up the default admin student list: newest students first.
UserSchema.index({ role: 1, createdAt: -1, _id: -1 });


// Speeds up common single-filter admin views without forcing MongoDB to scan all students.
UserSchema.index({ role: 1, program: 1, createdAt: -1 });
UserSchema.index({ role: 1, batch: 1, createdAt: -1 });

UserSchema.index(
  { role: 1, studentMessageCreatedAt: -1 },
  {
    partialFilterExpression: {
      role: 'student',
      studentMessageCreatedAt: { $type: 'date' },
    },
  }
);

const User = mongoose.models.User || mongoose.model('User', UserSchema);

export default User;
