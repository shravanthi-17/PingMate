import type { AcademicSubject, SubjectStatus } from '../types/pingmate.ts';

export interface ParsedGradingScale {
  raw: string;
  isKnown: boolean;
  numericMax: number | null;
  documentedPointMap: Record<string, number>;
  documentedRankOrder: string[];
}

export interface MarksComparisonEntry {
  subjectId: number;
  subjectName: string;
  shortName: string;
  semesterLabel: string;
  marksObtained: number;
  maxMarks: number;
  percentage: number;
  retainedGrade: string;
  retainedGradePoints: string;
  status: SubjectStatus;
}

export interface GradeComparisonEntry {
  subjectId: number;
  subjectName: string;
  shortName: string;
  semesterLabel: string;
  recordedGrade: string;
  recordedGradePoints: string;
  displayLabel: string;
  explicitNumericPoints: number | null;
  documentedScalePoints: number | null;
  comparablePoints: number | null;
  status: SubjectStatus;
}

export type SubjectComparisonMode = 'marks_only' | 'grades_only' | 'mixed' | 'empty';

export interface SubjectPerformanceComparison {
  mode: SubjectComparisonMode;
  marksEntries: MarksComparisonEntry[];
  gradeEntries: GradeComparisonEntry[];
  ungradedSubjects: AcademicSubject[];
  hasGradePointChart: boolean;
  gradePointScaleMax: number | null;
  scaleInfo: ParsedGradingScale;
}

function truncateLabel(name: string, maxLen = 16): string {
  const clean = name.trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function parseStrictFiniteNumber(raw: string | undefined | null): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Reject strings like "85%" or "9.0 pts" unless purely numeric
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

export function parseOfficialGradingScale(rawScale?: string | null): ParsedGradingScale {
  const raw = typeof rawScale === 'string' ? rawScale.trim() : '';
  const lower = raw.toLowerCase();
  const isKnown =
    raw.length > 0 &&
    lower !== 'unknown' &&
    lower !== 'not specified' &&
    lower !== 'not set' &&
    lower !== 'n/a';

  if (!isKnown) {
    return {
      raw,
      isKnown: false,
      numericMax: null,
      documentedPointMap: {},
      documentedRankOrder: [],
    };
  }

  // Parse explicit documented grade-to-point mappings if present (e.g. "O=10, A+=9, A=8" or "A:4.0, B:3.0")
  const documentedPointMap: Record<string, number> = {};
  const mappingRegex = /\b([A-Za-z][A-Za-z0-9+-]{0,6})\s*[:=]\s*(\d+(?:\.\d+)?)\b/g;
  let match: RegExpExecArray | null;
  while ((match = mappingRegex.exec(raw)) !== null) {
    const token = match[1].toUpperCase();
    const val = Number(match[2]);
    if (Number.isFinite(val) && val >= 0) {
      documentedPointMap[token] = val;
    }
  }

  // Parse explicit ordered rank sequences (e.g. "O > A+ > A > B+" or "HD/D/C/P/F")
  let documentedRankOrder: string[] = [];
  if (raw.includes('>')) {
    documentedRankOrder = raw
      .split('>')
      .map((s) => s.trim().toUpperCase())
      .filter((s) => s.length > 0 && s.length <= 12);
  } else if (raw.includes('/')) {
    const slashParts = raw
      .split('/')
      .map((s) => s.trim().toUpperCase())
      .filter((s) => s.length > 0 && s.length <= 12);
    if (slashParts.length >= 3) {
      documentedRankOrder = slashParts;
    }
  }

  // Extract explicit GPA/grade-point ceiling (e.g. "10.0", "4.0", "5.0", "10-point") without confusing "100%"
  let numericMax: number | null = null;
  const pureNumeric = parseStrictFiniteNumber(raw);
  if (pureNumeric !== null && pureNumeric > 0 && pureNumeric <= 20) {
    numericMax = pureNumeric;
  } else if (!raw.includes('%')) {
    const scaleMatch = raw.match(/(?:^|\b)(\d+(?:\.\d+)?)\s*(?:point|pt|pts|gpa|scale)?(?:\b|$)/i);
    if (scaleMatch) {
      const candidate = Number(scaleMatch[1]);
      if (Number.isFinite(candidate) && candidate > 0 && candidate <= 20) {
        numericMax = candidate;
      }
    }
  }

  return {
    raw,
    isKnown: true,
    numericMax,
    documentedPointMap,
    documentedRankOrder,
  };
}

export function analyzeSubjectPerformance(
  subjects: AcademicSubject[],
  gradingScaleRaw?: string | null,
): SubjectPerformanceComparison {
  const scaleInfo = parseOfficialGradingScale(gradingScaleRaw);
  const marksEntries: MarksComparisonEntry[] = [];
  const gradeEntries: GradeComparisonEntry[] = [];
  const ungradedSubjects: AcademicSubject[] = [];

  for (const subj of subjects) {
    if (!subj || !subj.subjectName?.trim()) continue;

    const obtained = parseStrictFiniteNumber(subj.marksObtained);
    const max = parseStrictFiniteNumber(subj.maxMarks);
    const recordedGrade = (subj.grade ?? '').trim();
    const recordedGradePoints = (subj.gradePoints ?? '').trim();

    // Rule 1 & 3: Use numerical marks when both obtained & valid max > 0 exist; retain grade without double-counting
    if (obtained !== null && max !== null && max > 0 && obtained >= 0) {
      marksEntries.push({
        subjectId: subj.id,
        subjectName: subj.subjectName.trim(),
        shortName: truncateLabel(subj.subjectName),
        semesterLabel: (subj.semesterLabel ?? '').trim(),
        marksObtained: obtained,
        maxMarks: max,
        percentage: Math.round((obtained / max) * 1000) / 10,
        retainedGrade: recordedGrade,
        retainedGradePoints: recordedGradePoints,
        status: subj.status,
      });
      continue;
    }

    // Rule 2 & 5: Grade-based comparison without inventing percentage equivalents
    if (recordedGrade.length > 0 || recordedGradePoints.length > 0) {
      const explicitPointsFromField = parseStrictFiniteNumber(recordedGradePoints);
      const explicitPointsFromGrade =
        explicitPointsFromField === null ? parseStrictFiniteNumber(recordedGrade) : null;
      const explicitNumericPoints = explicitPointsFromField ?? explicitPointsFromGrade;

      const documentedScalePoints =
        explicitNumericPoints === null &&
        recordedGrade.length > 0 &&
        Object.prototype.hasOwnProperty.call(
          scaleInfo.documentedPointMap,
          recordedGrade.toUpperCase(),
        )
          ? scaleInfo.documentedPointMap[recordedGrade.toUpperCase()]
          : null;

      const comparablePoints = explicitNumericPoints ?? documentedScalePoints;

      let displayLabel = recordedGrade;
      if (recordedGrade && recordedGradePoints) {
        displayLabel = `${recordedGrade} (${recordedGradePoints} pts)`;
      } else if (!recordedGrade && recordedGradePoints) {
        displayLabel = `${recordedGradePoints} pts`;
      }

      gradeEntries.push({
        subjectId: subj.id,
        subjectName: subj.subjectName.trim(),
        shortName: truncateLabel(subj.subjectName),
        semesterLabel: (subj.semesterLabel ?? '').trim(),
        recordedGrade,
        recordedGradePoints,
        displayLabel,
        explicitNumericPoints,
        documentedScalePoints,
        comparablePoints,
        status: subj.status,
      });
      continue;
    }

    // Neither marks nor grades/grade points recorded
    ungradedSubjects.push(subj);
  }

  // Sort gradeEntries cleanly when explicit/documented points or documented rank order exist
  if (gradeEntries.length > 1) {
    const rankOrder = scaleInfo.documentedRankOrder;
    gradeEntries.sort((a, b) => {
      if (a.comparablePoints !== null && b.comparablePoints !== null) {
        return b.comparablePoints - a.comparablePoints;
      }
      if (a.comparablePoints !== null) return -1;
      if (b.comparablePoints !== null) return 1;
      if (rankOrder.length > 0) {
        const idxA = rankOrder.indexOf(a.recordedGrade.toUpperCase());
        const idxB = rankOrder.indexOf(b.recordedGrade.toUpperCase());
        if (idxA !== -1 && idxB !== -1) return idxA - idxB;
        if (idxA !== -1) return -1;
        if (idxB !== -1) return 1;
      }
      return 0;
    });
  }

  const hasMarks = marksEntries.length > 0;
  const hasGrades = gradeEntries.length > 0;
  const mode: SubjectComparisonMode =
    hasMarks && hasGrades
      ? 'mixed'
      : hasMarks
        ? 'marks_only'
        : hasGrades
          ? 'grades_only'
          : 'empty';

  const hasGradePointChart = gradeEntries.some((g) => g.comparablePoints !== null);
  const maxObservedPoints = gradeEntries.reduce(
    (max, g) => (g.comparablePoints !== null && g.comparablePoints > max ? g.comparablePoints : max),
    0,
  );
  const gradePointScaleMax =
    scaleInfo.numericMax !== null && scaleInfo.numericMax >= maxObservedPoints
      ? scaleInfo.numericMax
      : null;

  return {
    mode,
    marksEntries,
    gradeEntries,
    ungradedSubjects,
    hasGradePointChart,
    gradePointScaleMax,
    scaleInfo,
  };
}
