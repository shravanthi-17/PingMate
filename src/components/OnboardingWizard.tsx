import { useState, type ChangeEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Loader2,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';
import { ApiClientError, apiRequest } from '../lib/apiClient';
import type {
  ExtractedMarksheetResult,
  ExtractedMarksheetSubject,
  StudentProfile,
  SubjectStatus,
} from '../types/pingmate';

interface OnboardingWizardProps {
  initialProfile: StudentProfile;
  onComplete: (profile: StudentProfile) => void;
}

function splitCommaList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function OnboardingWizard({ initialProfile, onComplete }: OnboardingWizardProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Step 1: Personal & Institutional
  const [fullName, setFullName] = useState(initialProfile.fullName);
  const [institution, setInstitution] = useState(initialProfile.institution);
  const [degree, setDegree] = useState(initialProfile.degree);
  const [department, setDepartment] = useState(initialProfile.department);
  const [academicYear, setAcademicYear] = useState(initialProfile.academicYear);
  const [currentSemester, setCurrentSemester] = useState(initialProfile.currentSemester);
  const [section, setSection] = useState(initialProfile.section);

  // Step 2: Academic Profile & Goals
  const [currentCgpa, setCurrentCgpa] = useState(initialProfile.currentCgpa);
  const [targetCgpa, setTargetCgpa] = useState(initialProfile.targetCgpa);
  const [gradingScale, setGradingScale] = useState(initialProfile.gradingScale || '10.0');
  const [strongestInput, setStrongestInput] = useState(
    initialProfile.strongestSubjects.join(', '),
  );
  const [weakestInput, setWeakestInput] = useState(initialProfile.weakestSubjects.join(', '));
  const [struggleInput, setStruggleInput] = useState(
    initialProfile.struggleSubjects.join(', '),
  );
  const [backlogs, setBacklogs] = useState(initialProfile.backlogs);
  const [improvementAreas, setImprovementAreas] = useState(initialProfile.improvementAreas);

  // Step 3: Academic Records (Manual or Marksheet AI)
  const [recordMode, setRecordMode] = useState<'marksheet' | 'manual'>('marksheet');
  const [extractingMarksheet, setExtractingMarksheet] = useState(false);
  const [marksheetDraft, setMarksheetDraft] = useState<ExtractedMarksheetResult | null>(null);
  const [preservedMarksheetDoc, setPreservedMarksheetDoc] = useState<{
    documentId: number;
    fileName: string;
  } | null>(null);
  const [manualSemesterName, setManualSemesterName] = useState('Semester 1');
  const [manualGpa, setManualGpa] = useState('');
  const [manualSubjects, setManualSubjects] = useState<ExtractedMarksheetSubject[]>([
    {
      id: 'm-1',
      subjectName: '',
      subjectCode: '',
      marksObtained: '',
      maxMarks: '',
      grade: '',
      gradePoints: '',
      credits: '',
      status: 'average',
    },
  ]);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recordSavedNote, setRecordSavedNote] = useState<string | null>(null);

  const handleMarksheetUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setError(null);
    setRecordSavedNote(null);

    const ext = file.name.toLowerCase().split('.').pop();
    const mime =
      file.type === 'application/pdf' ||
      file.type === 'image/jpeg' ||
      file.type === 'image/jpg' ||
      file.type === 'image/png'
        ? file.type === 'image/jpg'
          ? 'image/jpeg'
          : file.type
        : ext === 'pdf'
          ? 'application/pdf'
          : ext === 'jpg' || ext === 'jpeg'
            ? 'image/jpeg'
            : ext === 'png'
              ? 'image/png'
              : null;

    if (!mime) {
      setError('Unsupported marksheet format. Please upload PDF, JPG, JPEG, or PNG.');
      return;
    }
    if (file.size === 0) {
      setError('Selected file is empty.');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setError('Marksheet file exceeds 15 MB.');
      return;
    }

    setExtractingMarksheet(true);
    try {
      const formData = new FormData();
      formData.append('file', file, file.name);
      const res = await apiRequest<{ extraction: ExtractedMarksheetResult }>(
        '/api/academics/extract-marksheet',
        {
          method: 'POST',
          body: formData,
          timeoutMs: 75_000,
        },
      );
      if (!res?.extraction) throw new Error('Unexpected marksheet response. Please retry.');
      setPreservedMarksheetDoc(null);
      setMarksheetDraft(res.extraction);
    } catch (err) {
      if (err instanceof ApiClientError && err.documentId) {
        setPreservedMarksheetDoc({
          documentId: err.documentId,
          fileName: err.fileName || file.name,
        });
      }
      setError(err instanceof Error ? err.message : 'Unable to parse marksheet.');
    } finally {
      setExtractingMarksheet(false);
    }
  };

  const handleRetryPreservedMarksheet = async () => {
    if (!preservedMarksheetDoc || extractingMarksheet) return;
    setError(null);
    setRecordSavedNote(null);
    setExtractingMarksheet(true);
    try {
      const res = await apiRequest<{ extraction: ExtractedMarksheetResult }>(
        '/api/academics/extract-marksheet',
        {
          method: 'POST',
          body: { documentId: preservedMarksheetDoc.documentId },
          timeoutMs: 75_000,
        },
      );
      if (!res?.extraction) throw new Error('Unexpected marksheet response. Please retry.');
      setPreservedMarksheetDoc(null);
      setMarksheetDraft(res.extraction);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to retry marksheet extraction.');
    } finally {
      setExtractingMarksheet(false);
    }
  };

  const handleSaveExtractedMarksheet = async () => {
    if (!marksheetDraft) return;
    setError(null);
    setSaving(true);
    try {
      await apiRequest('/api/academics/save-marksheet', {
        method: 'POST',
        body: {
          semesterName: marksheetDraft.semesterName,
          gpaOrSgpa: marksheetDraft.gpaOrSgpa,
          overallCgpa: marksheetDraft.overallCgpa || currentCgpa,
          gradingScale: marksheetDraft.gradingScale || gradingScale,
          subjects: marksheetDraft.subjects,
        },
      });
      if (marksheetDraft.overallCgpa && !currentCgpa) {
        setCurrentCgpa(marksheetDraft.overallCgpa);
      }
      setRecordSavedNote(
        `Saved ${marksheetDraft.subjects.length} subjects under "${marksheetDraft.semesterName || 'Uploaded Marksheet'}". You can upload another or finish setup.`,
      );
      setMarksheetDraft(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save marksheet records.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveManualSemester = async () => {
    const validSubjects = manualSubjects.filter((s) => s.subjectName.trim().length > 0);
    if (!manualSemesterName.trim() && validSubjects.length === 0) {
      setError('Enter a semester name or at least one subject before saving.');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await apiRequest('/api/academics/save-marksheet', {
        method: 'POST',
        body: {
          semesterName: manualSemesterName.trim() || 'Semester Record',
          gpaOrSgpa: manualGpa.trim(),
          overallCgpa: currentCgpa.trim(),
          gradingScale,
          subjects: validSubjects,
        },
      });
      setRecordSavedNote(`Saved "${manualSemesterName.trim()}" with ${validSubjects.length} subject(s).`);
      setManualGpa('');
      setManualSubjects([
        {
          id: `m-${Date.now()}`,
          subjectName: '',
          subjectCode: '',
          marksObtained: '',
          maxMarks: '',
          grade: '',
          gradePoints: '',
          credits: '',
          status: 'average',
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save semester record.');
    } finally {
      setSaving(false);
    }
  };

  const finishOnboarding = async () => {
    if (!fullName.trim()) {
      setStep(1);
      setError('Please enter your full name so PingMate can personalize your workspace.');
      return;
    }

    setError(null);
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
          gradingScale: gradingScale.trim() || '10.0',
          strongestSubjects: splitCommaList(strongestInput),
          weakestSubjects: splitCommaList(weakestInput),
          struggleSubjects: splitCommaList(struggleInput),
          backlogs: backlogs.trim(),
          improvementAreas: improvementAreas.trim(),
          onboardingCompleted: true,
        },
      });
      onComplete(res.profile);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save onboarding details.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F5F3EB] px-6 py-10 text-[#181C19]">
      <div className="mx-auto max-w-3xl space-y-8">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#DCD8CA] pb-5">
          <div>
            <span className="font-serif text-xl font-semibold text-[#181C19]">PingMate</span>
            <p className="mt-1 text-sm text-[#484F49]">
              Personalize your private academic companion
            </p>
          </div>
          <div className="flex items-center gap-3 text-xs font-medium tabular-nums">
            <span className={step === 1 ? 'text-[#181C19]' : 'text-[#5D7559]'}>
              1. Academic Context
            </span>
            <span className="text-[#C9C4B4]">/</span>
            <span
              className={
                step === 2 ? 'text-[#181C19]' : step > 2 ? 'text-[#5D7559]' : 'text-[#7A807A]'
              }
            >
              2. Goals & Subjects
            </span>
            <span className="text-[#C9C4B4]">/</span>
            <span className={step === 3 ? 'text-[#181C19]' : 'text-[#7A807A]'}>
              3. Past Records
            </span>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="space-y-3 rounded-lg border border-[#E2ABA4] bg-[#FDF1EF] p-4 text-sm text-[#6B1F17]"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="space-y-1">
                <span>{error}</span>
                {step === 3 && preservedMarksheetDoc && (
                  <p className="text-xs text-[#484F49]">
                    Your document ({preservedMarksheetDoc.fileName}) is saved privately — retry
                    without re-uploading or enter your grades manually.
                  </p>
                )}
              </div>
            </div>
            {step === 3 && (preservedMarksheetDoc || recordMode === 'marksheet') && (
              <div className="flex flex-wrap items-center gap-2 pl-6">
                {preservedMarksheetDoc && (
                  <button
                    type="button"
                    disabled={extractingMarksheet}
                    onClick={() => void handleRetryPreservedMarksheet()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4978F] bg-[#FCFBF7] px-3 py-1.5 text-xs font-medium text-[#181C19] disabled:opacity-50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{extractingMarksheet ? 'Retrying...' : 'Retry Extraction'}</span>
                  </button>
                )}
                {recordMode === 'marksheet' && (
                  <button
                    type="button"
                    onClick={() => {
                      setRecordMode('manual');
                      setError(null);
                    }}
                    className="rounded-lg bg-[#879B83] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#758A71]"
                  >
                    Switch to Manual Entry
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {step === 1 && (
          <div className="space-y-6 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6 sm:p-8">
            <div className="space-y-1">
              <h1 className="font-serif text-2xl font-medium text-[#181C19]">
                Your personal and institutional context
              </h1>
              <p className="text-sm text-[#484F49]">
                This helps PingMate tailor briefings and Mate explanations to your program.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <label className="text-sm font-medium text-[#181C19]">Full Name *</label>
                <input
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Your full name"
                  className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2.5 text-sm text-[#181C19] focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
                />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <label className="text-sm font-medium text-[#181C19]">
                  College or Institution
                </label>
                <input
                  type="text"
                  value={institution}
                  onChange={(e) => setInstitution(e.target.value)}
                  placeholder="e.g. National Institute of Technology"
                  className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2.5 text-sm text-[#181C19] focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-[#181C19]">Degree or Course</label>
                <input
                  type="text"
                  value={degree}
                  onChange={(e) => setDegree(e.target.value)}
                  placeholder="e.g. B.Tech, B.Sc., MBA"
                  className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2.5 text-sm text-[#181C19] focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-[#181C19]">Department</label>
                <input
                  type="text"
                  value={department}
                  onChange={(e) => setDepartment(e.target.value)}
                  placeholder="e.g. Computer Science"
                  className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2.5 text-sm text-[#181C19] focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-[#181C19]">Academic Year</label>
                <input
                  type="text"
                  value={academicYear}
                  onChange={(e) => setAcademicYear(e.target.value)}
                  placeholder="e.g. 2nd Year"
                  className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2.5 text-sm text-[#181C19] focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-[#181C19]">Current Semester</label>
                <input
                  type="text"
                  value={currentSemester}
                  onChange={(e) => setCurrentSemester(e.target.value)}
                  placeholder="e.g. Semester 4"
                  className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2.5 text-sm text-[#181C19] focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-[#181C19]">
                  Section (optional)
                </label>
                <input
                  type="text"
                  value={section}
                  onChange={(e) => setSection(e.target.value)}
                  placeholder="e.g. Section B"
                  className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2.5 text-sm text-[#181C19] focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex justify-end border-t border-[#E7E3D7] pt-5">
              <button
                type="button"
                onClick={() => {
                  if (!fullName.trim()) {
                    setError('Please enter your full name.');
                    return;
                  }
                  setError(null);
                  setStep(2);
                }}
                className="inline-flex items-center gap-2 rounded-lg bg-[#F36F61] px-6 py-2.5 text-sm font-semibold text-white hover:bg-[#E25B4D]"
              >
                <span>Continue</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-6 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6 sm:p-8">
            <div className="space-y-1">
              <h1 className="font-serif text-2xl font-medium text-[#181C19]">
                Academic goals and focus areas
              </h1>
              <p className="text-sm text-[#484F49]">
                Share what you know right now—you can update or expand any field later.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-[#181C19]">Current CGPA / GPA</label>
                <input
                  type="text"
                  value={currentCgpa}
                  onChange={(e) => setCurrentCgpa(e.target.value)}
                  placeholder="e.g. 8.2"
                  className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2.5 text-sm tabular-nums text-[#181C19] focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-[#181C19]">Target CGPA / GPA</label>
                <input
                  type="text"
                  value={targetCgpa}
                  onChange={(e) => setTargetCgpa(e.target.value)}
                  placeholder="e.g. 8.8"
                  className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2.5 text-sm tabular-nums text-[#181C19] focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-[#181C19]">Grading Scale</label>
                <input
                  type="text"
                  value={gradingScale}
                  onChange={(e) => setGradingScale(e.target.value)}
                  placeholder="10.0, 4.0, or 100%"
                  className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2.5 text-sm tabular-nums text-[#181C19] focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
                />
              </div>
            </div>

            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-[#181C19]">
                  Strongest Subjects (comma-separated)
                </label>
                <input
                  type="text"
                  value={strongestInput}
                  onChange={(e) => setStrongestInput(e.target.value)}
                  placeholder="e.g. Data Structures, Linear Algebra"
                  className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2.5 text-sm text-[#181C19] focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-[#181C19]">
                  Weakest Subjects (comma-separated)
                </label>
                <input
                  type="text"
                  value={weakestInput}
                  onChange={(e) => setWeakestInput(e.target.value)}
                  placeholder="e.g. Signals & Systems"
                  className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2.5 text-sm text-[#181C19] focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium text-[#181C19]">
                  Subjects You Currently Struggle With (comma-separated)
                </label>
                <input
                  type="text"
                  value={struggleInput}
                  onChange={(e) => setStruggleInput(e.target.value)}
                  placeholder="e.g. Probability Theory"
                  className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2.5 text-sm text-[#181C19] focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="text-sm font-medium text-[#181C19]">
                    Backlogs or Failed Subjects (if any)
                  </label>
                  <input
                    type="text"
                    value={backlogs}
                    onChange={(e) => setBacklogs(e.target.value)}
                    placeholder="None"
                    className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2.5 text-sm text-[#181C19] focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-sm font-medium text-[#181C19]">
                    Areas You Want to Improve
                  </label>
                  <input
                    type="text"
                    value={improvementAreas}
                    onChange={(e) => setImprovementAreas(e.target.value)}
                    placeholder="e.g. Exam time management, lab reports"
                    className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2.5 text-sm text-[#181C19] focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-[#E7E3D7] pt-5">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="inline-flex items-center gap-2 rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-4 py-2.5 text-sm font-medium text-[#181C19] hover:bg-[#ECE9DD]"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                <span>Back</span>
              </button>
              <button
                type="button"
                onClick={() => setStep(3)}
                className="inline-flex items-center gap-2 rounded-lg bg-[#F36F61] px-6 py-2.5 text-sm font-semibold text-white hover:bg-[#E25B4D]"
              >
                <span>Continue</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-6 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6 sm:p-8">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1">
                <h1 className="font-serif text-2xl font-medium text-[#181C19]">
                  Add semester records (optional)
                </h1>
                <p className="text-sm text-[#484F49]">
                  Upload a marksheet PDF/photo for AI extraction, enter grades manually, or skip and
                  add them later.
                </p>
              </div>

              <div className="inline-flex rounded-lg border border-[#DCD8CA] bg-[#F5F3EB] p-1">
                <button
                  type="button"
                  onClick={() => setRecordMode('marksheet')}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                    recordMode === 'marksheet'
                      ? 'bg-[#FCFBF7] text-[#181C19]'
                      : 'text-[#484F49]'
                  }`}
                >
                  Upload Marksheet
                </button>
                <button
                  type="button"
                  onClick={() => setRecordMode('manual')}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                    recordMode === 'manual'
                      ? 'bg-[#FCFBF7] text-[#181C19]'
                      : 'text-[#484F49]'
                  }`}
                >
                  Manual Entry
                </button>
              </div>
            </div>

            {recordSavedNote && (
              <div className="flex items-start gap-2.5 rounded-lg border border-[#C8D4C5] bg-[#E5EBE3]/70 p-3.5 text-sm text-[#2F452D]">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{recordSavedNote}</span>
              </div>
            )}

            {recordMode === 'marksheet' ? (
              <div className="space-y-4">
                <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-[#C9C4B4] bg-[#F5F3EB]/50 p-8 text-center hover:border-[#879B83]">
                  {extractingMarksheet ? (
                    <div className="flex items-center gap-2 text-sm text-[#2F452D]">
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      <span>Extracting subjects and grades with Gemini...</span>
                    </div>
                  ) : (
                    <>
                      <Upload className="h-5 w-5 text-[#5D7559]" aria-hidden="true" />
                      <span className="mt-2 text-sm font-medium text-[#181C19]">
                        Upload marksheet or report card (PDF, JPG, PNG)
                      </span>
                      <span className="mt-1 text-xs text-[#666D66]">
                        You will review and verify every extracted grade before saving.
                      </span>
                    </>
                  )}
                  <input
                    type="file"
                    accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                    onChange={handleMarksheetUpload}
                    disabled={extractingMarksheet}
                    className="hidden"
                  />
                </label>

                {marksheetDraft && (
                  <div className="space-y-4 rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 p-4">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div className="space-y-1">
                        <label className="text-xs font-medium text-[#484F49]">Semester</label>
                        <input
                          type="text"
                          value={marksheetDraft.semesterName}
                          onChange={(e) =>
                            setMarksheetDraft({ ...marksheetDraft, semesterName: e.target.value })
                          }
                          className="w-full rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-medium text-[#484F49]">Semester GPA</label>
                        <input
                          type="text"
                          value={marksheetDraft.gpaOrSgpa}
                          onChange={(e) =>
                            setMarksheetDraft({ ...marksheetDraft, gpaOrSgpa: e.target.value })
                          }
                          className="w-full rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm tabular-nums"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-medium text-[#484F49]">Overall CGPA</label>
                        <input
                          type="text"
                          value={marksheetDraft.overallCgpa}
                          onChange={(e) =>
                            setMarksheetDraft({ ...marksheetDraft, overallCgpa: e.target.value })
                          }
                          className="w-full rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm tabular-nums"
                        />
                      </div>
                    </div>

                    {marksheetDraft.extractionNotes && (
                      <p className="text-xs text-[#5E4C1B]">
                        Note: {marksheetDraft.extractionNotes}
                      </p>
                    )}

                    <div className="space-y-2">
                      {marksheetDraft.subjects.map((subj, idx) => (
                        <div
                          key={subj.id}
                          className="grid grid-cols-2 gap-2 rounded-lg border border-[#E7E3D7] bg-[#FCFBF7] p-2.5 sm:grid-cols-7"
                        >
                          <input
                            type="text"
                            placeholder="Subject"
                            value={subj.subjectName}
                            onChange={(e) => {
                              const next = [...marksheetDraft.subjects];
                              next[idx] = { ...subj, subjectName: e.target.value };
                              setMarksheetDraft({ ...marksheetDraft, subjects: next });
                            }}
                            className="col-span-2 rounded border border-[#DCD8CA] px-2 py-1 text-xs"
                          />
                          <input
                            type="text"
                            placeholder="Marks (opt.)"
                            value={subj.marksObtained}
                            onChange={(e) => {
                              const next = [...marksheetDraft.subjects];
                              next[idx] = { ...subj, marksObtained: e.target.value };
                              setMarksheetDraft({ ...marksheetDraft, subjects: next });
                            }}
                            className="rounded border border-[#DCD8CA] px-2 py-1 text-xs tabular-nums"
                          />
                          <input
                            type="text"
                            placeholder="Max (opt.)"
                            value={subj.maxMarks}
                            onChange={(e) => {
                              const next = [...marksheetDraft.subjects];
                              next[idx] = { ...subj, maxMarks: e.target.value };
                              setMarksheetDraft({ ...marksheetDraft, subjects: next });
                            }}
                            className="rounded border border-[#DCD8CA] px-2 py-1 text-xs tabular-nums"
                          />
                          <input
                            type="text"
                            placeholder="Grade"
                            value={subj.grade}
                            onChange={(e) => {
                              const next = [...marksheetDraft.subjects];
                              next[idx] = { ...subj, grade: e.target.value };
                              setMarksheetDraft({ ...marksheetDraft, subjects: next });
                            }}
                            className="rounded border border-[#DCD8CA] px-2 py-1 text-xs"
                          />
                          <input
                            type="text"
                            placeholder="Grade pts"
                            value={subj.gradePoints ?? ''}
                            onChange={(e) => {
                              const next = [...marksheetDraft.subjects];
                              next[idx] = { ...subj, gradePoints: e.target.value };
                              setMarksheetDraft({ ...marksheetDraft, subjects: next });
                            }}
                            className="rounded border border-[#DCD8CA] px-2 py-1 text-xs tabular-nums"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setMarksheetDraft({
                                ...marksheetDraft,
                                subjects: marksheetDraft.subjects.filter((s) => s.id !== subj.id),
                              })
                            }
                            className="inline-flex items-center justify-center rounded border border-[#DCD8CA] text-[#7A352E] hover:bg-[#FDF1EF]"
                            aria-label="Remove subject"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>

                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setMarksheetDraft(null)}
                        className="rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3.5 py-2 text-xs font-medium"
                      >
                        Discard
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={handleSaveExtractedMarksheet}
                        className="rounded-lg bg-[#879B83] px-4 py-2 text-xs font-semibold text-white hover:bg-[#758A71]"
                      >
                        Verify & Save Marksheet
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[#484F49]">Semester Name</label>
                    <input
                      type="text"
                      value={manualSemesterName}
                      onChange={(e) => setManualSemesterName(e.target.value)}
                      placeholder="e.g. Semester 3"
                      className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[#484F49]">Semester GPA</label>
                    <input
                      type="text"
                      value={manualGpa}
                      onChange={(e) => setManualGpa(e.target.value)}
                      placeholder="e.g. 8.4"
                      className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm tabular-nums"
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  {manualSubjects.map((subj, idx) => (
                    <div
                      key={subj.id}
                      className="grid grid-cols-2 gap-2 rounded-lg border border-[#E7E3D7] bg-[#F5F3EB]/50 p-2.5 sm:grid-cols-8"
                    >
                      <input
                        type="text"
                        placeholder="Subject name"
                        value={subj.subjectName}
                        onChange={(e) => {
                          const next = [...manualSubjects];
                          next[idx] = { ...subj, subjectName: e.target.value };
                          setManualSubjects(next);
                        }}
                        className="col-span-2 rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2.5 py-1.5 text-xs"
                      />
                      <input
                        type="text"
                        placeholder="Grade (e.g. A+)"
                        value={subj.grade}
                        onChange={(e) => {
                          const next = [...manualSubjects];
                          next[idx] = { ...subj, grade: e.target.value };
                          setManualSubjects(next);
                        }}
                        className="rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2.5 py-1.5 text-xs"
                      />
                      <input
                        type="text"
                        placeholder="Grade pts (opt.)"
                        value={subj.gradePoints}
                        onChange={(e) => {
                          const next = [...manualSubjects];
                          next[idx] = { ...subj, gradePoints: e.target.value };
                          setManualSubjects(next);
                        }}
                        className="rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2.5 py-1.5 text-xs tabular-nums"
                      />
                      <input
                        type="text"
                        placeholder="Marks (opt.)"
                        value={subj.marksObtained}
                        onChange={(e) => {
                          const next = [...manualSubjects];
                          next[idx] = { ...subj, marksObtained: e.target.value };
                          setManualSubjects(next);
                        }}
                        className="rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2.5 py-1.5 text-xs tabular-nums"
                      />
                      <input
                        type="text"
                        placeholder="Max (opt.)"
                        value={subj.maxMarks}
                        onChange={(e) => {
                          const next = [...manualSubjects];
                          next[idx] = { ...subj, maxMarks: e.target.value };
                          setManualSubjects(next);
                        }}
                        className="rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2.5 py-1.5 text-xs tabular-nums"
                      />
                      <select
                        value={subj.status}
                        onChange={(e) => {
                          const next = [...manualSubjects];
                          next[idx] = { ...subj, status: e.target.value as SubjectStatus };
                          setManualSubjects(next);
                        }}
                        className="rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2 py-1.5 text-xs"
                      >
                        <option value="strong">Strong</option>
                        <option value="average">Average</option>
                        <option value="needs_attention">Needs attention</option>
                        <option value="backlog">Backlog</option>
                      </select>
                      <button
                        type="button"
                        onClick={() =>
                          setManualSubjects(manualSubjects.filter((s) => s.id !== subj.id))
                        }
                        className="inline-flex items-center justify-center rounded border border-[#DCD8CA] bg-[#FCFBF7] text-[#7A352E]"
                        aria-label="Remove row"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() =>
                      setManualSubjects([
                        ...manualSubjects,
                        {
                          id: `m-${Date.now()}`,
                          subjectName: '',
                          subjectCode: '',
                          marksObtained: '',
                          maxMarks: '',
                          grade: '',
                          gradePoints: '',
                          credits: '',
                          status: 'average',
                        },
                      ])
                    }
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#2F452D] hover:underline"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Add subject</span>
                  </button>

                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleSaveManualSemester}
                    className="rounded-lg bg-[#879B83] px-4 py-2 text-xs font-semibold text-white hover:bg-[#758A71]"
                  >
                    Save Semester Record
                  </button>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[#E7E3D7] pt-5">
              <button
                type="button"
                onClick={() => setStep(2)}
                className="inline-flex items-center gap-2 rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-4 py-2.5 text-sm font-medium text-[#181C19] hover:bg-[#ECE9DD]"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                <span>Back</span>
              </button>

              <button
                type="button"
                disabled={saving}
                onClick={finishOnboarding}
                className="inline-flex items-center gap-2 rounded-lg bg-[#F36F61] px-6 py-2.5 text-sm font-semibold text-white hover:bg-[#E25B4D] disabled:opacity-50"
              >
                {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                <span>Complete Setup & Open Dashboard</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
