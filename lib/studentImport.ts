export const STUDENT_IMPORT_MAX_ROWS = 200;
export const STUDENT_IMPORT_BCRYPT_COST = 12;

export type StudentImportRow = {
  row: number;
  rollNo: string;
  passwordHash: string;
  student?: { name?: string; program?: string };
};
