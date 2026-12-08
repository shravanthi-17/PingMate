import { useState, type FormEvent } from 'react';
import { AlertCircle, CheckCircle2, Loader2, LogOut } from 'lucide-react';
import { apiRequest } from '../lib/apiClient';
import { validateGpaOrCgpaValue } from '../lib/academicValidation';
import type { StudentProfile } from '../types/pingmate';

interface ProfileSettingsPageProps {
  profile: StudentProfile;
  onProfileUpdated: (updated: StudentProfile) => void;
  onLogout: () => Promise<void>;
}

function splitCsv(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function ProfileSettingsPage({
  profile,
  onProfileUpdated,
  onLogout,
}: ProfileSettingsPageProps) {
  const [fullName, setFullName] = useState(profile.fullName);
  const [institution, setInstitution] = useState(profile.institution);
  const [degree, setDegree] = useState(profile.degree);
  const [department, setDepartment] = useState(profile.department);
  const [academicYear, setAcademicYear] = useState(profile.academicYear);
  const [currentSemester, setCurrentSemester] = useState(profile.currentSemester);
  const [section, setSection] = useState(profile.section);
  const [currentCgpa, setCurrentCgpa] = useState(profile.currentCgpa);
  const [targetCgpa, setTargetCgpa] = useState(profile.targetCgpa);
  const [gradingScale, setGradingScale] = useState(profile.gradingScale || '10.0');
  const [strongest, setStrongest] = useState(profile.strongestSubjects.join(', '));
  const [weakest, setWeakest] = useState(profile.weakestSubjects.join(', '));
  const [struggle, setStruggle] = useState(profile.struggleSubjects.join(', '));
  const [backlogs, setBacklogs] = useState(profile.backlogs);
  const [improvementAreas, setImprovementAreas] = useState(profile.improvementAreas);

  const [saving, setSaving] = useState(false);
  const [savedBanner, setSavedBanner] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSavedBanner(false);
    const scale = gradingScale.trim() || '10.0';
    const currErr = validateGpaOrCgpaValue(currentCgpa, 'Current CGPA / GPA', scale);
    if (currErr) {
      setErrorMsg(currErr);
      return;
    }
    const targetErr = validateGpaOrCgpaValue(targetCgpa, 'Target CGPA / GPA', scale);
    if (targetErr) {
      setErrorMsg(targetErr);
      return;
    }

    setSaving(true);
    try {
      const res = await apiRequest<{ profile: StudentProfile }>('/api/me', {
        method: 'PUT',
        body: {
          fullName: fullName.trim(),
          institution: institution.trim(),
          degree: degree.trim(),
          department: department.trim(),
          academicYear: academicYear.trim(),
          currentSemester: currentSemester.trim(),
          section: section.trim(),
          currentCgpa: currentCgpa.trim(),
          targetCgpa: targetCgpa.trim(),
          gradingScale: scale,
          strongestSubjects: splitCsv(strongest),
          weakestSubjects: splitCsv(weakest),
          struggleSubjects: splitCsv(struggle),
          backlogs: backlogs.trim(),
          improvementAreas: improvementAreas.trim(),
          onboardingCompleted: true,
        },
      });
      onProfileUpdated(res.profile);
      setSavedBanner(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save academic profile.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#DCD8CA] pb-5">
        <div className="space-y-1">
          <h1 className="font-serif text-3xl font-medium text-[#181C19]">
            Profile & Academic Settings
          </h1>
          <p className="text-sm text-[#484F49]">
            Signed in as {profile.email} · Private student account
          </p>
        </div>

        <button
          type="button"
          onClick={onLogout}
          className="inline-flex items-center gap-2 rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-4 py-2 text-xs font-medium text-[#181C19] hover:bg-[#ECE9DD]"
        >
          <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Sign out</span>
        </button>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-lg border border-[#E2ABA4] bg-[#FDF1EF] p-3.5 text-sm text-[#6B1F17]"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {savedBanner && (
        <div className="flex items-center gap-2 rounded-lg border border-[#C8D4C5] bg-[#E5EBE3]/70 p-3.5 text-sm text-[#2F452D]">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Your academic profile has been updated.</span>
        </div>
      )}

      <form
        onSubmit={handleSave}
        className="space-y-5 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6 sm:p-8"
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2">
            <label className="text-xs font-medium text-[#181C19]">Full Name</label>
            <input
              type="text"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2 text-sm"
            />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <label className="text-xs font-medium text-[#181C19]">College / Institution</label>
            <input
              type="text"
              value={institution}
              onChange={(e) => setInstitution(e.target.value)}
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2 text-sm"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[#181C19]">Degree / Course</label>
            <input
              type="text"
              value={degree}
              onChange={(e) => setDegree(e.target.value)}
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2 text-sm"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[#181C19]">Department</label>
            <input
              type="text"
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2 text-sm"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[#181C19]">Academic Year</label>
            <input
              type="text"
              value={academicYear}
              onChange={(e) => setAcademicYear(e.target.value)}
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2 text-sm"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[#181C19]">Current Semester</label>
            <input
              type="text"
              value={currentSemester}
              onChange={(e) => setCurrentSemester(e.target.value)}
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2 text-sm"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[#181C19]">Section</label>
            <input
              type="text"
              value={section}
              onChange={(e) => setSection(e.target.value)}
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2 text-sm"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[#181C19]">Grading Scale</label>
            <input
              type="text"
              value={gradingScale}
              onChange={(e) => setGradingScale(e.target.value)}
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2 text-sm tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[#181C19]">Current CGPA / GPA</label>
            <input
              type="text"
              value={currentCgpa}
              onChange={(e) => setCurrentCgpa(e.target.value)}
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2 text-sm tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[#181C19]">Target CGPA / GPA</label>
            <input
              type="text"
              value={targetCgpa}
              onChange={(e) => setTargetCgpa(e.target.value)}
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2 text-sm tabular-nums"
            />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <label className="text-xs font-medium text-[#181C19]">
              Strongest Subjects (comma-separated)
            </label>
            <input
              type="text"
              value={strongest}
              onChange={(e) => setStrongest(e.target.value)}
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2 text-sm"
            />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <label className="text-xs font-medium text-[#181C19]">
              Weakest Subjects (comma-separated)
            </label>
            <input
              type="text"
              value={weakest}
              onChange={(e) => setWeakest(e.target.value)}
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2 text-sm"
            />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <label className="text-xs font-medium text-[#181C19]">
              Struggle Subjects (comma-separated)
            </label>
            <input
              type="text"
              value={struggle}
              onChange={(e) => setStruggle(e.target.value)}
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2 text-sm"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[#181C19]">Backlogs</label>
            <input
              type="text"
              value={backlogs}
              onChange={(e) => setBacklogs(e.target.value)}
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2 text-sm"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[#181C19]">Areas to Improve</label>
            <input
              type="text"
              value={improvementAreas}
              onChange={(e) => setImprovementAreas(e.target.value)}
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2 text-sm"
            />
          </div>
        </div>

        <div className="flex justify-end border-t border-[#E7E3D7] pt-4">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-lg bg-[#F36F61] px-6 py-2.5 text-sm font-semibold text-white hover:bg-[#E25B4D] disabled:opacity-50"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            <span>Save Settings</span>
          </button>
        </div>
      </form>
    </div>
  );
}
