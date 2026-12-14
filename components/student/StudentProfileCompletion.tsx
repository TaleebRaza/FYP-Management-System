'use client';

import { useState, type FormEvent } from 'react';
import { signOut } from 'next-auth/react';
import { PROGRAM_MAP } from '../../config/appSettings';
import { getStudentBatchOptions, type StudentProfile } from '../../lib/studentProfile';
import { Button, DashboardPanel, SectionHeader, Select, StyledInput } from '../ui';
import { completeStudentProfile } from './api/studentWorkflowApi';

export default function StudentProfileCompletion({ profile, onComplete }: {
  profile: StudentProfile;
  onComplete: () => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSaving(true);
    setError('');
    try {
      await completeStudentProfile({
        name: String(form.get('name') ?? ''),
        program: String(form.get('program') ?? ''),
        batch: String(form.get('batch') ?? ''),
      });
      await onComplete();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to complete your profile.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="mx-auto my-12 w-full max-w-lg px-4">
      <DashboardPanel className="space-y-5">
        <SectionHeader
          title="Complete your profile"
          description="Add the missing details to open your student workspace."
        />
        <form onSubmit={submit} className="space-y-4">
          <label className="block space-y-1 text-sm font-medium">
            <span>Full name</span>
            <StyledInput name="name" autoComplete="name" defaultValue={profile.name} readOnly={Boolean(profile.name)} maxLength={100} required />
          </label>
          <label className="block space-y-1 text-sm font-medium">
            <span>Program</span>
            <Select name="program" defaultValue={profile.program} disabled={Boolean(profile.program)} required>
              <option value="">Select a program</option>
              {Object.entries(PROGRAM_MAP).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
            </Select>
          </label>
          <label className="block space-y-1 text-sm font-medium">
            <span>Batch</span>
            {profile.batch ? <StyledInput name="batch" value={profile.batch} readOnly /> : (
              <Select name="batch" defaultValue="" required>
                <option value="">Select a batch</option>
                {getStudentBatchOptions().map((batch) => <option key={batch} value={batch}>{batch}</option>)}
              </Select>
            )}
          </label>
          {error && <p role="alert" className="text-sm text-[var(--color-danger)]">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save profile'}</Button>
            <Button type="button" variant="outline" disabled={saving} onClick={() => void signOut({ redirect: false })}>Sign out</Button>
          </div>
        </form>
      </DashboardPanel>
    </main>
  );
}
