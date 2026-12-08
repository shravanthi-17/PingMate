import { useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ApiClientError, apiRequest } from '../lib/apiClient';
import {
  analyzeSubjectPerformance,
  type GradeComparisonEntry,
  type MarksComparisonEntry,
} from '../lib/academicComparison';
import {
  validateGpaOrCgpaValue,
  validateMarksheetSaveInput,
  validateSubjectRecordInput,
} from '../lib/academicValidation';
import type {
  AcademicSemester,
  AcademicSubject,
  DashboardBriefing,
  ExtractedMarksheetResult,
  ExtractedMarksheetSubject,
  StudentProfile,
  SubjectStatus,
} from '../types/pingmate';

interface AcademicProgressPageProps {
  demoMode?: boolean;
  profile: StudentProfile;
  semesters: AcademicSemester[];
  subjects: AcademicSubject[];
  briefing: DashboardBriefing | null;
  briefingLoading: boolean;
  onRefreshBriefing: () => void;
  onRecordsChanged: () => Promise<void>;
}

const STATUS_LABELS: Record<SubjectStatus, string> = {
  strong: 'Strong',
  average: 'Average',
  needs_attention: 'Needs attention',
  backlog: 'Backlog',
};

function GradeEntriesList({ entries }: { entries: GradeComparisonEntry[] }) {
  return (
    <div className="divide-y divide-[#E7E3D7] rounded-lg border border-[#E7E3D7] bg-[#F5F3EB]/45">
      {entries.map((entry) => (
        <div
          key={entry.subjectId}
          className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-sm"
        >
          <div className="min-w-0">
            <p className="truncate font-medium text-[#181C19]">{entry.subjectName}</p>
            <p className="text-xs text-[#666D66]">
              {entry.semesterLabel || 'General'} · {STATUS_LABELS[entry.status]}
            </p>
          </div>
          <div className="flex items-center gap-2 text-right tabular-nums">
            <span className="rounded border border-[#C8D4C5] bg-[#FCFBF7] px-2.5 py-1 text-xs font-semibold text-[#181C19]">
              {entry.displayLabel}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

function MarksTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ payload?: MarksComparisonEntry }>;
}) {
  if (!active || !payload?.length || !payload[0]?.payload) return null;
  const item = payload[0].payload;
  return (
    <div className="rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-xs shadow-sm">
      <p className="font-semibold text-[#181C19]">{item.subjectName}</p>
      <p className="mt-0.5 text-[#353B36] tabular-nums">
        {item.marksObtained} / {item.maxMarks} ({item.percentage}%)
      </p>
      {(item.retainedGrade || item.retainedGradePoints) && (
        <p className="mt-0.5 text-[#5D7559]">
          {item.retainedGrade ? `Grade: ${item.retainedGrade}` : ''}
          {item.retainedGrade && item.retainedGradePoints ? ' · ' : ''}
          {item.retainedGradePoints ? `Grade pts: ${item.retainedGradePoints}` : ''}
        </p>
      )}
    </div>
  );
}

function GradePointsTooltip({
  active,
  payload,
  scaleMax,
}: {
  active?: boolean;
  payload?: Array<{ payload?: GradeComparisonEntry }>;
  scaleMax: number | null;
}) {
  if (!active || !payload?.length || !payload[0]?.payload) return null;
  const item = payload[0].payload;
  return (
    <div className="rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-xs shadow-sm">
      <p className="font-semibold text-[#181C19]">{item.subjectName}</p>
      <p className="mt-0.5 text-[#353B36] tabular-nums">
        {item.displayLabel}
        {scaleMax !== null && item.comparablePoints !== null ? ` (scale / ${scaleMax})` : ''}
      </p>
    </div>
  );
}

export function AcademicProgressPage({
  demoMode = false,
  profile,
  semesters,
  subjects,
  briefing,
  briefingLoading,
  onRefreshBriefing,
  onRecordsChanged,
}: AcademicProgressPageProps) {
  const [semName, setSemName] = useState('');
  const [semGpa, setSemGpa] = useState('');
  const [subjName, setSubjName] = useState('');
  const [subjSem, setSubjSem] = useState('');
  const [subjMarks, setSubjMarks] = useState('');
  const [subjMax, setSubjMax] = useState('');
  const [subjGrade, setSubjGrade] = useState('');
  const [subjGradePoints, setSubjGradePoints] = useState('');
  const [subjCredits, setSubjCredits] = useState('');
  const [subjStatus, setSubjStatus] = useState<SubjectStatus>('average');

  const [extracting, setExtracting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [marksheetDraft, setMarksheetDraft] = useState<ExtractedMarksheetResult | null>(null);
  const [preservedDocument, setPreservedDocument] = useState<{
    documentId: number;
    fileName: string;
  } | null>(null);

  const [showManualFallback, setShowManualFallback] = useState(false);
  const [manualSemesterName, setManualSemesterName] = useState('');
  const [manualGpa, setManualGpa] = useState('');
  const [manualOverallCgpa, setManualOverallCgpa] = useState('');
  const [manualSubjects, setManualSubjects] = useState<ExtractedMarksheetSubject[]>([
    {
      id: 'manual-subj-1',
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

  const semesterChartData = semesters
    .map((s) => ({
      name: s.semesterName,
      gpa: Number.parseFloat(s.gpa),
    }))
    .filter((d) => Number.isFinite(d.gpa));

  const comparison = analyzeSubjectPerformance(subjects, profile.gradingScale);
  const gradePointEntries = comparison.gradeEntries.filter((g) => g.comparablePoints !== null);

  const numericCurrent = Number.parseFloat(profile.currentCgpa);
  const numericTarget = Number.parseFloat(profile.targetCgpa);
  const numericScale = Number.parseFloat(profile.gradingScale || '10');
  const hasGoalMath =
    Number.isFinite(numericCurrent) &&
    Number.isFinite(numericTarget) &&
    Number.isFinite(numericScale) &&
    numericScale > 0 &&
    numericTarget > 0;
  const goalPct = hasGoalMath
    ? Math.min(100, Math.max(0, Math.round((numericCurrent / numericTarget) * 100)))
    : null;

  const handleAddSemester = async (e: FormEvent) => {
    e.preventDefault();
    if (!semName.trim()) {
      setError('Semester name is required.');
      return;
    }
    const gpaErr = validateGpaOrCgpaValue(semGpa, 'Semester GPA', profile.gradingScale);
    if (gpaErr) {
      setError(gpaErr);
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await apiRequest('/api/academics/semesters', {
        method: 'POST',
        body: {
          semesterName: semName.trim(),
          semesterOrder: semesters.length + 1,
          gpa: semGpa.trim(),
        },
      });
      setSemName('');
      setSemGpa('');
      await onRecordsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add semester.');
    } finally {
      setSaving(false);
    }
  };

  const handleAddSubject = async (e: FormEvent) => {
    e.preventDefault();
    const subjErr = validateSubjectRecordInput(
      {
        subjectName: subjName,
        marksObtained: subjMarks,
        maxMarks: subjMax,
        gradePoints: subjGradePoints,
        credits: subjCredits,
      },
      profile.gradingScale,
    );
    if (subjErr) {
      setError(subjErr);
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await apiRequest('/api/academics/subjects', {
        method: 'POST',
        body: {
          subjectName: subjName.trim(),
          semesterLabel: subjSem.trim(),
          marksObtained: subjMarks.trim(),
          maxMarks: subjMax.trim(),
          grade: subjGrade.trim(),
          gradePoints: subjGradePoints.trim(),
          credits: subjCredits.trim(),
          status: subjStatus,
        },
      });
      setSubjName('');
      setSubjSem('');
      setSubjMarks('');
      setSubjMax('');
      setSubjGrade('');
      setSubjGradePoints('');
      setSubjCredits('');
      await onRecordsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add subject.');
    } finally {
      setSaving(false);
    }
  };

  const handleMarksheetUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    setStatusMessage(null);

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
      setError('Unsupported marksheet format. Upload PDF, JPG, JPEG, or PNG.');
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

    setExtracting(true);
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
      setPreservedDocument(null);
      setShowManualFallback(false);
      setMarksheetDraft(res.extraction);
    } catch (err) {
      if (err instanceof ApiClientError && err.documentId) {
        setPreservedDocument({
          documentId: err.documentId,
          fileName: err.fileName || file.name,
        });
      }
      setError(err instanceof Error ? err.message : 'Unable to parse marksheet.');
    } finally {
      setExtracting(false);
    }
  };

  const handleRetryPreservedMarksheet = async () => {
    if (!preservedDocument || extracting) return;
    setError(null);
    setStatusMessage(null);
    setExtracting(true);
    try {
      const res = await apiRequest<{ extraction: ExtractedMarksheetResult }>(
        '/api/academics/extract-marksheet',
        {
          method: 'POST',
          body: { documentId: preservedDocument.documentId },
          timeoutMs: 75_000,
        },
      );
      if (!res?.extraction) throw new Error('Unexpected marksheet response. Please retry.');
      setPreservedDocument(null);
      setShowManualFallback(false);
      setMarksheetDraft(res.extraction);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to retry marksheet extraction.');
    } finally {
      setExtracting(false);
    }
  };

  const handleDiscardPreservedDocument = async () => {
    if (!preservedDocument) return;
    const docId = preservedDocument.documentId;
    setPreservedDocument(null);
    setError(null);
    await apiRequest(`/api/documents/${docId}`, { method: 'DELETE' }).catch(() => {
      // Non-fatal cleanup
    });
  };

  const handleSaveManualMarksheet = async (e: FormEvent) => {
    e.preventDefault();
    const validSubjects = manualSubjects.filter((s) => s.subjectName.trim().length > 0);
    if (!manualSemesterName.trim() && validSubjects.length === 0) {
      setError('Enter a semester name or at least one subject before saving.');
      return;
    }
    const validationErr = validateMarksheetSaveInput({
      semesterName: manualSemesterName.trim() || 'Semester Record',
      gpaOrSgpa: manualGpa.trim(),
      overallCgpa: manualOverallCgpa.trim(),
      gradingScale: profile.gradingScale || '10.0',
      subjects: validSubjects,
    });
    if (validationErr) {
      setError(validationErr);
      return;
    }

    setSaving(true);
    setError(null);
    setStatusMessage(null);
    try {
      await apiRequest('/api/academics/save-marksheet', {
        method: 'POST',
        body: {
          semesterName: manualSemesterName.trim() || 'Semester Record',
          gpaOrSgpa: manualGpa.trim(),
          overallCgpa: manualOverallCgpa.trim(),
          gradingScale: profile.gradingScale || '10.0',
          subjects: validSubjects,
          documentId: preservedDocument?.documentId ?? null,
          entryMode: 'manual',
        },
      });
      setShowManualFallback(false);
      setPreservedDocument(null);
      setManualSemesterName('');
      setManualGpa('');
      setManualOverallCgpa('');
      setManualSubjects([
        {
          id: `manual-subj-${Date.now()}`,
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
      setStatusMessage(
        `Saved "${manualSemesterName.trim() || 'Semester Record'}" with ${validSubjects.length} subject(s).`,
      );
      await onRecordsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save manual academic records.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveMarksheet = async () => {
    if (!marksheetDraft) return;
    const validationErr = validateMarksheetSaveInput({
      semesterName: marksheetDraft.semesterName,
      gpaOrSgpa: marksheetDraft.gpaOrSgpa,
      overallCgpa: marksheetDraft.overallCgpa,
      gradingScale: marksheetDraft.gradingScale || profile.gradingScale || '10.0',
      subjects: marksheetDraft.subjects,
    });
    if (validationErr) {
      setError(validationErr);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await apiRequest('/api/academics/save-marksheet', {
        method: 'POST',
        body: {
          semesterName: marksheetDraft.semesterName,
          gpaOrSgpa: marksheetDraft.gpaOrSgpa,
          overallCgpa: marksheetDraft.overallCgpa,
          gradingScale: marksheetDraft.gradingScale,
          subjects: marksheetDraft.subjects,
          documentId: marksheetDraft.documentId ?? null,
          entryMode: 'ai_review',
        },
      });
      setMarksheetDraft(null);
      setPreservedDocument(null);
      setStatusMessage('Verified marksheet records saved privately.');
      await onRecordsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save marksheet.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteSemester = async (id: number) => {
    await apiRequest(`/api/academics/semesters/${id}`, { method: 'DELETE' });
    await onRecordsChanged();
  };

  const handleDeleteSubject = async (id: number) => {
    await apiRequest(`/api/academics/subjects/${id}`, { method: 'DELETE' });
    await onRecordsChanged();
  };

  const handleUpdateSubjectStatus = async (id: number, status: SubjectStatus) => {
    await apiRequest(`/api/academics/subjects/${id}`, {
      method: 'PATCH',
      body: { status },
    });
    await onRecordsChanged();
  };

  const strongSubjects = subjects.filter((s) => s.status === 'strong');
  const attentionSubjects = subjects.filter(
    (s) => s.status === 'needs_attention' || s.status === 'backlog',
  );

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#DCD8CA] pb-5">
        <div className="space-y-1">
          <h1 className="font-serif text-3xl font-medium text-[#181C19]">Academic Progress</h1>
          <p className="text-sm text-[#484F49]">
            Track semester GPA trends, subject strengths, and verified marksheets privately
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setShowManualFallback(!showManualFallback)}
            className="inline-flex items-center gap-2 rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-4 py-2.5 text-sm font-medium text-[#181C19] hover:bg-[#ECE9DD]"
          >
            <Plus className="h-4 w-4 text-[#5D7559]" aria-hidden="true" />
            <span>{showManualFallback ? 'Hide Manual Entry' : 'Enter Manually'}</span>
          </button>

          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-[#F36F61] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#E25B4D]">
            {extracting ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Upload className="h-4 w-4" aria-hidden="true" />
            )}
            <span>{extracting ? 'Parsing Marksheet...' : 'Upload Marksheet'}</span>
            <input
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
              onChange={handleMarksheetUpload}
              disabled={extracting}
              className="hidden"
            />
          </label>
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
              <p>{error}</p>
              {preservedDocument && (
                <p className="text-xs text-[#484F49]">
                  Your uploaded marksheet ({preservedDocument.fileName}) is saved privately — you
                  can retry without re-uploading or enter your semester records manually below.
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pl-6">
            {preservedDocument && (
              <button
                type="button"
                disabled={extracting}
                onClick={() => void handleRetryPreservedMarksheet()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4978F] bg-[#FCFBF7] px-3 py-1.5 text-xs font-medium text-[#181C19] hover:bg-[#ECE9DD] disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{extracting ? 'Retrying...' : 'Retry Extraction'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowManualFallback(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#879B83] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#758A71]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Enter Semester & Marks Manually</span>
            </button>
            {preservedDocument && (
              <button
                type="button"
                onClick={() => void handleDiscardPreservedDocument()}
                className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#7A352E] hover:underline"
              >
                Discard saved file
              </button>
            )}
          </div>
        </div>
      )}

      {statusMessage && (
        <div className="flex items-center gap-2.5 rounded-lg border border-[#C8D4C5] bg-[#E5EBE3]/70 p-4 text-sm text-[#2F452D]">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{statusMessage}</span>
        </div>
      )}

      {/* Manual Marksheet / Semester Fallback Form */}
      {showManualFallback && (
        <form
          onSubmit={handleSaveManualMarksheet}
          className="space-y-4 rounded-xl border border-[#879B83] bg-[#FCFBF7] p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-serif text-xl font-medium text-[#181C19]">
                Manual Semester & Subject Entry
              </h2>
              <p className="text-xs text-[#666D66]">
                {preservedDocument
                  ? `Enter records manually using your saved document (${preservedDocument.fileName})`
                  : 'Enter semester GPA and subject marks directly without AI extraction'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowManualFallback(false)}
              className="text-xs font-medium text-[#484F49] hover:underline"
            >
              Close
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[#484F49]">Semester Name *</label>
              <input
                type="text"
                value={manualSemesterName}
                onChange={(e) => setManualSemesterName(e.target.value)}
                placeholder="e.g. Semester 4"
                className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[#484F49]">Semester GPA / SGPA</label>
              <input
                type="text"
                value={manualGpa}
                onChange={(e) => setManualGpa(e.target.value)}
                placeholder="e.g. 8.5"
                className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[#484F49]">Overall CGPA (optional)</label>
              <input
                type="text"
                value={manualOverallCgpa}
                onChange={(e) => setManualOverallCgpa(e.target.value)}
                placeholder={profile.currentCgpa || 'e.g. 8.4'}
                className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm tabular-nums"
              />
            </div>
          </div>

          <div className="space-y-2">
            {manualSubjects.map((subj, idx) => (
              <div
                key={subj.id}
                className="grid grid-cols-2 gap-2 rounded-lg border border-[#E7E3D7] bg-[#F5F3EB]/50 p-2.5 sm:grid-cols-9"
              >
                <input
                  type="text"
                  value={subj.subjectName}
                  onChange={(e) => {
                    const next = [...manualSubjects];
                    next[idx] = { ...subj, subjectName: e.target.value };
                    setManualSubjects(next);
                  }}
                  placeholder="Subject name"
                  className="col-span-2 rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2.5 py-1.5 text-xs"
                />
                <input
                  type="text"
                  value={subj.grade}
                  onChange={(e) => {
                    const next = [...manualSubjects];
                    next[idx] = { ...subj, grade: e.target.value };
                    setManualSubjects(next);
                  }}
                  placeholder="Grade (e.g. A+)"
                  className="rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2.5 py-1.5 text-xs"
                />
                <input
                  type="text"
                  value={subj.gradePoints}
                  onChange={(e) => {
                    const next = [...manualSubjects];
                    next[idx] = { ...subj, gradePoints: e.target.value };
                    setManualSubjects(next);
                  }}
                  placeholder="Grade pts (opt.)"
                  className="rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2.5 py-1.5 text-xs tabular-nums"
                />
                <input
                  type="text"
                  value={subj.credits}
                  onChange={(e) => {
                    const next = [...manualSubjects];
                    next[idx] = { ...subj, credits: e.target.value };
                    setManualSubjects(next);
                  }}
                  placeholder="Credits (opt.)"
                  className="rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2.5 py-1.5 text-xs tabular-nums"
                />
                <input
                  type="text"
                  value={subj.marksObtained}
                  onChange={(e) => {
                    const next = [...manualSubjects];
                    next[idx] = { ...subj, marksObtained: e.target.value };
                    setManualSubjects(next);
                  }}
                  placeholder="Marks (opt.)"
                  className="rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2.5 py-1.5 text-xs tabular-nums"
                />
                <input
                  type="text"
                  value={subj.maxMarks}
                  onChange={(e) => {
                    const next = [...manualSubjects];
                    next[idx] = { ...subj, maxMarks: e.target.value };
                    setManualSubjects(next);
                  }}
                  placeholder="Max (opt.)"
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
                  aria-label="Remove subject row"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() =>
                setManualSubjects([
                  ...manualSubjects,
                  {
                    id: `manual-subj-${Date.now()}`,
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
              <span>Add subject row</span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowManualFallback(false)}
                className="rounded-lg border border-[#DCD8CA] px-4 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-[#F36F61] px-5 py-2 text-xs font-semibold text-white hover:bg-[#E25B4D] disabled:opacity-50"
              >
                {saving ? 'Saving...' : 'Save Semester & Subjects'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Marksheet Review Drawer */}
      {marksheetDraft && (
        <section className="space-y-4 rounded-xl border border-[#879B83] bg-[#FCFBF7] p-6">
          <div className="flex items-center justify-between">
            <h2 className="font-serif text-xl font-medium text-[#181C19]">
              Review Extracted Marksheet
            </h2>
            <span className="text-xs text-[#5D7559]">Verify before saving</span>
          </div>

          {marksheetDraft.extractionNotes && (
            <p className="rounded-lg border border-[#D8C79B] bg-[#FBF7EA] p-3 text-xs text-[#5E4C1B]">
              {marksheetDraft.extractionNotes}
            </p>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[#484F49]">Semester</label>
              <input
                type="text"
                value={marksheetDraft.semesterName}
                onChange={(e) =>
                  setMarksheetDraft({ ...marksheetDraft, semesterName: e.target.value })
                }
                className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm"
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
                className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm tabular-nums"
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
                className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm tabular-nums"
              />
            </div>
          </div>

          <div className="space-y-2">
            {marksheetDraft.subjects.map((subj, idx) => (
              <div
                key={subj.id}
                className="grid grid-cols-2 gap-2 rounded-lg border border-[#E7E3D7] bg-[#F5F3EB]/50 p-2.5 sm:grid-cols-7"
              >
                <input
                  type="text"
                  value={subj.subjectName}
                  onChange={(e) => {
                    const next = [...marksheetDraft.subjects];
                    next[idx] = { ...subj, subjectName: e.target.value };
                    setMarksheetDraft({ ...marksheetDraft, subjects: next });
                  }}
                  placeholder="Subject"
                  className="col-span-2 rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2 py-1 text-xs"
                />
                <input
                  type="text"
                  value={subj.marksObtained}
                  onChange={(e) => {
                    const next = [...marksheetDraft.subjects];
                    next[idx] = { ...subj, marksObtained: e.target.value };
                    setMarksheetDraft({ ...marksheetDraft, subjects: next });
                  }}
                  placeholder="Marks (opt.)"
                  className="rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2 py-1 text-xs tabular-nums"
                />
                <input
                  type="text"
                  value={subj.maxMarks}
                  onChange={(e) => {
                    const next = [...marksheetDraft.subjects];
                    next[idx] = { ...subj, maxMarks: e.target.value };
                    setMarksheetDraft({ ...marksheetDraft, subjects: next });
                  }}
                  placeholder="Max (opt.)"
                  className="rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2 py-1 text-xs tabular-nums"
                />
                <input
                  type="text"
                  value={subj.grade}
                  onChange={(e) => {
                    const next = [...marksheetDraft.subjects];
                    next[idx] = { ...subj, grade: e.target.value };
                    setMarksheetDraft({ ...marksheetDraft, subjects: next });
                  }}
                  placeholder="Grade"
                  className="rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2 py-1 text-xs"
                />
                <input
                  type="text"
                  value={subj.gradePoints ?? ''}
                  onChange={(e) => {
                    const next = [...marksheetDraft.subjects];
                    next[idx] = { ...subj, gradePoints: e.target.value };
                    setMarksheetDraft({ ...marksheetDraft, subjects: next });
                  }}
                  placeholder="Grade pts"
                  className="rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2 py-1 text-xs tabular-nums"
                />
                <button
                  type="button"
                  onClick={() =>
                    setMarksheetDraft({
                      ...marksheetDraft,
                      subjects: marksheetDraft.subjects.filter((s) => s.id !== subj.id),
                    })
                  }
                  className="inline-flex items-center justify-center rounded border border-[#DCD8CA] bg-[#FCFBF7] text-[#7A352E]"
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
              className="rounded-lg border border-[#DCD8CA] px-4 py-2 text-xs font-medium"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSaveMarksheet}
              className="rounded-lg bg-[#F36F61] px-5 py-2 text-xs font-semibold text-white"
            >
              Confirm & Save Marksheet
            </button>
          </div>
        </section>
      )}

      {/* Overview Metrics */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
        <div className="rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-5">
          <p className="text-xs text-[#666D66]">Current CGPA / GPA</p>
          <p className="mt-1 font-serif text-3xl font-medium tabular-nums text-[#181C19]">
            {profile.currentCgpa || '—'}
          </p>
          <p className="mt-1 text-xs text-[#666D66]">Scale: {profile.gradingScale || '10.0'}</p>
        </div>
        <div className="rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-5">
          <p className="text-xs text-[#666D66]">Target CGPA</p>
          <p className="mt-1 font-serif text-3xl font-medium tabular-nums text-[#181C19]">
            {profile.targetCgpa || '—'}
          </p>
          <p className="mt-1 text-xs text-[#666D66]">
            {goalPct !== null ? `${goalPct}% of target reached` : 'Set goal in Profile'}
          </p>
        </div>
        <div className="rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-5">
          <p className="text-xs text-[#666D66]">Strong Subjects</p>
          <p className="mt-1 font-serif text-3xl font-medium tabular-nums text-[#2F452D]">
            {strongSubjects.length}
          </p>
          <p className="mt-1 text-xs text-[#666D66]">Recorded across semesters</p>
        </div>
        <div className="rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-5">
          <p className="text-xs text-[#666D66]">Needs Attention</p>
          <p className="mt-1 font-serif text-3xl font-medium tabular-nums text-[#8A2920]">
            {attentionSubjects.length}
          </p>
          <p className="mt-1 text-xs text-[#666D66]">Flagged subjects & backlogs</p>
        </div>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="space-y-4 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6">
          <h2 className="font-serif text-xl font-medium text-[#181C19]">
            Semester GPA Trend
          </h2>
          {semesterChartData.length >= 2 ? (
            <div className="h-60">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={semesterChartData}>
                  <CartesianGrid stroke="#E7E3D7" strokeDasharray="3 3" />
                  <XAxis dataKey="name" tick={{ fontSize: 12, fill: '#484F49' }} />
                  <YAxis tick={{ fontSize: 12, fill: '#484F49' }} width={36} />
                  <Tooltip />
                  <Line
                    type="monotone"
                    dataKey="gpa"
                    stroke="#5D7559"
                    strokeWidth={2.5}
                    dot={{ r: 4, fill: '#F36F61' }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="rounded-lg border border-[#E7E3D7] bg-[#F5F3EB]/60 p-8 text-center text-sm text-[#484F49]">
              Add at least two semesters with numeric GPA values to view your progression line.
              Missing GPAs are never plotted as zero.
            </div>
          )}
        </section>

        <section className="space-y-4 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-serif text-xl font-medium text-[#181C19]">
              Subject Performance Comparison
            </h2>
            {comparison.mode !== 'empty' && (
              <span className="text-xs text-[#5D7559]">
                {comparison.mode === 'marks_only'
                  ? 'Marks-based (%)'
                  : comparison.mode === 'grades_only'
                    ? 'Grade-based (recorded grades)'
                    : 'Mixed records (separated scales)'}
              </span>
            )}
          </div>

          {comparison.mode === 'empty' ? (
            <div className="rounded-lg border border-[#E7E3D7] bg-[#F5F3EB]/60 p-8 text-center text-sm text-[#484F49]">
              Add subjects with numerical marks (marks + max marks) or a recorded grade / grade
              points (or upload a marksheet) to compare subject performance.
              {comparison.ungradedSubjects.length > 0 && (
                <p className="mt-2 text-xs text-[#666D66]">
                  {comparison.ungradedSubjects.length} recorded subject(s) have neither marks nor
                  grades yet and are not plotted as zero.
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-6">
              {comparison.marksEntries.length > 0 && (
                <div className="space-y-2.5">
                  {comparison.mode === 'mixed' && (
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-[#181C19]">
                        Marks-Based Comparison (%)
                      </span>
                      <span className="text-[#666D66]">
                        {comparison.marksEntries.length} subject(s)
                      </span>
                    </div>
                  )}
                  <div className={comparison.mode === 'mixed' ? 'h-48' : 'h-60'}>
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={comparison.marksEntries}>
                        <CartesianGrid stroke="#E7E3D7" strokeDasharray="3 3" />
                        <XAxis dataKey="shortName" tick={{ fontSize: 11, fill: '#484F49' }} />
                        <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: '#484F49' }} width={36} />
                        <Tooltip content={<MarksTooltip />} />
                        <Bar dataKey="percentage" fill="#879B83" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              {comparison.gradeEntries.length > 0 && (
                <div
                  className={`space-y-3 ${
                    comparison.mode === 'mixed' ? 'border-t border-[#E7E3D7] pt-4' : ''
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-[#181C19]">
                      Grade-Based Comparison
                    </span>
                    <span className="text-[#666D66]">
                      {comparison.scaleInfo.isKnown
                        ? `Scale: ${comparison.scaleInfo.raw}`
                        : 'Grading scale unknown — showing recorded grades without conversion'}
                    </span>
                  </div>

                  {comparison.hasGradePointChart && gradePointEntries.length > 0 && (
                    <div className="h-44">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={gradePointEntries}>
                          <CartesianGrid stroke="#E7E3D7" strokeDasharray="3 3" />
                          <XAxis dataKey="shortName" tick={{ fontSize: 11, fill: '#484F49' }} />
                          <YAxis
                            domain={
                              comparison.gradePointScaleMax !== null
                                ? [0, comparison.gradePointScaleMax]
                                : [0, 'auto']
                            }
                            tick={{ fontSize: 11, fill: '#484F49' }}
                            width={36}
                          />
                          <Tooltip
                            content={<GradePointsTooltip scaleMax={comparison.gradePointScaleMax} />}
                          />
                          <Bar dataKey="comparablePoints" fill="#5D7559" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  )}

                  <GradeEntriesList entries={comparison.gradeEntries} />

                  <p className="text-[11px] text-[#666D66]">
                    Recorded grades and grade points are shown on their own scale and are never
                    converted into synthetic percentages.
                  </p>
                </div>
              )}

              {comparison.ungradedSubjects.length > 0 && (
                <p className="text-[11px] text-[#666D66]">
                  {comparison.ungradedSubjects.length} subject(s) without marks or grades are
                  excluded from comparison.
                </p>
              )}
            </div>
          )}
        </section>
      </div>

      {/* AI / Rule-Based Academic Analysis */}
      <section className="space-y-4 rounded-xl border border-[#C8D4C5] bg-[#E5EBE3]/45 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="h-4 w-4 text-[#2F452D]" aria-hidden="true" />
            <h2 className="font-serif text-xl font-medium text-[#181C19]">
              Mate Academic Analysis
            </h2>
            {(demoMode || briefing?.isRuleBasedDemo) && (
              <span className="rounded border border-[#C8D4C5] bg-[#FCFBF7] px-2 py-0.5 text-[11px] font-medium text-[#2F452D]">
                Rule-based Demo (Gemini AI paused)
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={briefingLoading}
            onClick={onRefreshBriefing}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#B6C5B2] bg-[#FCFBF7] px-3 py-1.5 text-xs font-medium"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${briefingLoading ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Analyze saved records</span>
          </button>
        </div>

        {briefing ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {briefing.insights.map((insight, idx) => (
              <div key={idx} className="rounded-lg border border-[#C8D4C5] bg-[#FCFBF7] p-4">
                <p className="text-sm font-semibold text-[#181C19]">{insight.title}</p>
                <p className="mt-1 text-sm text-[#353B36]">{insight.observation}</p>
                <p className="mt-1.5 text-xs text-[#666D66]">Evidence: {insight.evidenceBasis}</p>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-[#484F49]">
            Click "Analyze saved records" for evidence-based strengths and preparation priorities.
          </p>
        )}
      </section>

      {/* Manual Semester & Subject Management */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Semesters */}
        <section className="space-y-4 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6 lg:col-span-5">
          <h2 className="font-serif text-xl font-medium text-[#181C19]">Semester Records</h2>

          <form onSubmit={handleAddSemester} className="flex gap-2">
            <input
              type="text"
              value={semName}
              onChange={(e) => setSemName(e.target.value)}
              placeholder="Semester (e.g. Sem 3)"
              className="flex-1 rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm"
            />
            <input
              type="text"
              value={semGpa}
              onChange={(e) => setSemGpa(e.target.value)}
              placeholder="GPA"
              className="w-24 rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm tabular-nums"
            />
            <button
              type="submit"
              disabled={saving || !semName.trim()}
              className="rounded-lg bg-[#879B83] px-3 py-2 text-xs font-semibold text-white"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
            </button>
          </form>

          {semesters.length === 0 ? (
            <p className="text-sm text-[#666D66]">No semester records added yet.</p>
          ) : (
            <ul className="divide-y divide-[#E7E3D7]">
              {semesters.map((s) => (
                <li key={s.id} className="flex items-center justify-between py-2.5 text-sm">
                  <div>
                    <span className="font-medium text-[#181C19]">{s.semesterName}</span>
                    <span className="ml-2 text-xs text-[#666D66] tabular-nums">
                      {s.gpa ? `GPA ${s.gpa}` : 'GPA not recorded'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteSemester(s.id)}
                    aria-label={`Delete ${s.semesterName}`}
                    className="text-[#7A352E] hover:opacity-75"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Subjects */}
        <section className="space-y-4 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6 lg:col-span-7">
          <h2 className="font-serif text-xl font-medium text-[#181C19]">Subject Records</h2>

          <form onSubmit={handleAddSubject} className="grid grid-cols-2 gap-2 sm:grid-cols-6">
            <input
              type="text"
              value={subjName}
              onChange={(e) => setSubjName(e.target.value)}
              placeholder="Subject name *"
              className="col-span-2 rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-xs"
            />
            <input
              type="text"
              value={subjSem}
              onChange={(e) => setSubjSem(e.target.value)}
              placeholder="Semester"
              className="rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-xs"
            />
            <input
              type="text"
              value={subjGrade}
              onChange={(e) => setSubjGrade(e.target.value)}
              placeholder="Grade (e.g. A+, O)"
              className="rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-xs"
            />
            <input
              type="text"
              value={subjGradePoints}
              onChange={(e) => setSubjGradePoints(e.target.value)}
              placeholder="Grade pts (opt.)"
              className="rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-xs tabular-nums"
            />
            <button
              type="submit"
              disabled={saving || !subjName.trim()}
              className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#F36F61] px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Add</span>
            </button>
            <input
              type="text"
              value={subjMarks}
              onChange={(e) => setSubjMarks(e.target.value)}
              placeholder="Marks (optional)"
              className="col-span-1 rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-xs tabular-nums"
            />
            <input
              type="text"
              value={subjMax}
              onChange={(e) => setSubjMax(e.target.value)}
              placeholder="Max marks (opt.)"
              className="col-span-1 rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-xs tabular-nums"
            />
            <input
              type="text"
              value={subjCredits}
              onChange={(e) => setSubjCredits(e.target.value)}
              placeholder="Credits (opt.)"
              className="col-span-1 rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-xs tabular-nums"
            />
            <select
              value={subjStatus}
              onChange={(e) => setSubjStatus(e.target.value as SubjectStatus)}
              className="col-span-3 rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-xs"
            >
              <option value="strong">Strong</option>
              <option value="average">Average</option>
              <option value="needs_attention">Needs attention</option>
              <option value="backlog">Backlog</option>
            </select>
          </form>

          {subjects.length === 0 ? (
            <p className="text-sm text-[#666D66]">
              No subject records added yet. Add a subject manually (marks or grade) or upload a marksheet.
            </p>
          ) : (
            <div className="divide-y divide-[#E7E3D7]">
              {subjects.map((subj) => (
                <div
                  key={subj.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
                >
                  <div>
                    <p className="font-medium text-[#181C19]">{subj.subjectName}</p>
                    <p className="text-xs text-[#666D66] tabular-nums">
                      {subj.semesterLabel || 'General'}
                      {subj.marksObtained
                        ? ` · ${subj.marksObtained}${subj.maxMarks ? ` / ${subj.maxMarks}` : ''}`
                        : ''}
                      {subj.grade ? ` · Grade ${subj.grade}` : ''}
                      {subj.gradePoints ? ` · ${subj.gradePoints} pts` : ''}
                      {subj.credits ? ` · ${subj.credits} cr` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      aria-label={`Status for ${subj.subjectName}`}
                      value={subj.status}
                      onChange={(e) =>
                        handleUpdateSubjectStatus(subj.id, e.target.value as SubjectStatus)
                      }
                      className="rounded border border-[#DCD8CA] bg-[#F5F3EB] px-2 py-1 text-xs"
                    >
                      <option value="strong">Strong</option>
                      <option value="average">Average</option>
                      <option value="needs_attention">Needs attention</option>
                      <option value="backlog">Backlog</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => handleDeleteSubject(subj.id)}
                      aria-label={`Delete ${subj.subjectName}`}
                      className="text-[#7A352E] hover:opacity-75"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
