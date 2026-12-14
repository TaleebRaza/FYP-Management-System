import type { Session } from 'next-auth';
import type { ShowDialog } from '../../app/_components/PortalDialog';
import type { FineRestrictionPolicy } from '../../types/registrationPolicy';
import type { ProjectRatings } from '../../config/projectRatings';
import type { VivaStudentResultDto } from '../../lib/vivaResults';
import type { VivaStudentSessionDto } from '../../lib/vivaScheduling';
import type { StudentProfile } from '../../lib/studentProfile';

export type WordTemplate = {
  id: string;
  title: string;
  filename: string;
  format: 'word';
  content: string;
};

export type StudentSummary = {
  _id?: string;
  email?: string;
  name?: string;
  program?: string;
  batch?: string;
  status?: string;
  projectTitle?: string;
  projectDesc?: string;
  remarks?: string;
  lateRegistrationDays?: number;
  lateRegistrationFine?: number;
  domain?: string;
  domains?: string[];
  pdfUrl?: string;
  tools?: string;
  supervisorId?: string;
};

export type SupervisorSummary = {
  name?: string;
  email?: string;
};

export type ProjectMember = {
  _id: string;
  name: string;
  rollNo?: string;
  email?: string;
};

type StudentProjectSummary = {
  vivaGraded?: boolean;
  _id?: string;
  version?: number;
  status?: string;
  stage?: string;
  domain?: string;
  domains?: string[];
  pdfUrl?: string;
  inviteCode?: string;
  maxTeamSize?: number;
  members?: ProjectMember[];
  ratings?: ProjectRatings;
};

type SupervisorBroadcast = {
  type?: string;
  content?: string;
  supervisorName?: string;
  createdAt?: string | Date | null;
};

export type FineRestriction = {
  active?: boolean;
  isCurrentStudent?: boolean;
  member?: { name?: string; rollNo?: string };
  lateRegistrationFine?: { amount?: number; daysLate?: number };
  adminFine?: { title?: string; amount?: number; description?: string };
  totalAmount?: number;
  payment?: {
    methodLabel?: string;
    accountTitle?: string;
    accountNumber?: string;
    instructions?: string;
  };
};

export type AvailableSupervisor = {
  _id: string;
  name: string;
  filledSlots: number;
  maxSlots: number;
  capacityReady?: boolean;
  isFull?: boolean;
};

export type StudentDashboardData = {
  incompleteProfile?: StudentProfile;
  student?: StudentSummary;
  supervisor?: SupervisorSummary;
  project?: StudentProjectSummary;
  supervisorBroadcast?: SupervisorBroadcast | null;
  fineRestriction?: FineRestriction | null;
  teamFineRestriction?: FineRestriction | null;
  fineRestrictions?: FineRestrictionPolicy;
  projectSubmissionsOpen?: boolean;
  projectResetEnabled?: boolean;
  vivaResults?: VivaStudentResultDto[];
  vivaSessions?: VivaStudentSessionDto[];
};

export type AnnouncementItem = {
  id: string;
  source: string;
  title: string;
  type: string;
  content: string;
  tone: 'admin' | 'supervisor';
  createdAt?: string | Date | null;
};

export type SupervisorOption = {
  id: string;
  label: string;
};

export type AcademicForm = {
  program: string;
  batch: string;
};

export type StudentDashboardProps = {
  isDarkMode?: boolean;
  authenticatorEnabled?: boolean;
  onToggleTheme?: () => void;
  session: Session;
  showDialog: ShowDialog;
};
