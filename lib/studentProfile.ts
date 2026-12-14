import { PROGRAM_MAP } from '../config/appSettings';
import { normalizeRollNo } from './rollNo';

const MIN_BATCH_YEAR = 2021;

export type StudentProfile = {
  name: string;
  program: string;
  batch: string;
};

export function hasStudentName(name: string, rollNo: string) {
  return Boolean(name.trim()) && normalizeRollNo(name) !== normalizeRollNo(rollNo);
}

export function isValidStudentProgram(program: string) {
  return Object.hasOwn(PROGRAM_MAP, program);
}

export function isValidStudentBatch(batch: string) {
  const match = /^(Spring|Fall) (20\d{2})$/.exec(batch);
  const year = Number(match?.[2]);
  return year >= MIN_BATCH_YEAR && year <= new Date().getFullYear() + 1;
}

export function getStudentBatchOptions() {
  const options: string[] = [];
  const maxYear = new Date().getFullYear() + 1;
  for (let year = MIN_BATCH_YEAR; year <= maxYear; year++) {
    options.push(`Spring ${year}`, `Fall ${year}`);
  }
  return options;
}
