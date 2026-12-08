import { parseOfficialGradingScale } from './academicComparison.ts';

function parseStrictNumber(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

export function validateGpaOrCgpaValue(
  rawValue: unknown,
  label: string,
  gradingScaleRaw?: string | null,
): string | null {
  if (typeof rawValue !== 'string' || !rawValue.trim()) {
    return null;
  }
  const num = parseStrictNumber(rawValue);
  if (num === null) {
    return `${label} must be a valid number (for example 8.5 or 3.7).`;
  }
  if (num < 0) {
    return `${label} cannot be negative.`;
  }
  const scale = parseOfficialGradingScale(gradingScaleRaw);
  const ceiling = scale.numericMax;
  if (ceiling !== null && num > ceiling) {
    return `${label} (${num}) cannot exceed the configured grading scale (${ceiling}).`;
  }
  if (ceiling === null && num > 100) {
    return `${label} (${num}) is out of a valid academic range.`;
  }
  return null;
}

export function validateSubjectRecordInput(
  input: {
    subjectName?: string;
    marksObtained?: string;
    maxMarks?: string;
    gradePoints?: string;
    credits?: string;
  },
  gradingScaleRaw?: string | null,
): string | null {
  const name = typeof input.subjectName === 'string' ? input.subjectName.trim() : '';
  if (!name) {
    return 'Subject name is required.';
  }

  const rawMarks = typeof input.marksObtained === 'string' ? input.marksObtained.trim() : '';
  const rawMax = typeof input.maxMarks === 'string' ? input.maxMarks.trim() : '';
  const rawGradePts = typeof input.gradePoints === 'string' ? input.gradePoints.trim() : '';
  const rawCredits = typeof input.credits === 'string' ? input.credits.trim() : '';

  const marks = parseStrictNumber(rawMarks);
  const maxMarks = parseStrictNumber(rawMax);

  if (rawMarks && marks === null) {
    return `Marks obtained for "${name}" must be a valid number.`;
  }
  if (marks !== null && marks < 0) {
    return `Marks obtained for "${name}" cannot be negative.`;
  }

  if (rawMax && maxMarks === null) {
    return `Maximum marks for "${name}" must be a valid number.`;
  }
  if (maxMarks !== null && maxMarks <= 0) {
    return `Maximum marks for "${name}" must be greater than 0.`;
  }

  if (marks !== null && maxMarks === null) {
    return `Please enter maximum marks for "${name}" alongside marks obtained.`;
  }
  if (marks !== null && maxMarks !== null && marks > maxMarks) {
    return `Marks obtained (${marks}) cannot exceed maximum marks (${maxMarks}) for "${name}".`;
  }

  if (rawGradePts) {
    const gp = parseStrictNumber(rawGradePts);
    if (gp === null) {
      return `Grade points for "${name}" must be numeric.`;
    }
    if (gp < 0) {
      return `Grade points for "${name}" cannot be negative.`;
    }
    const scale = parseOfficialGradingScale(gradingScaleRaw);
    if (scale.numericMax !== null && gp > scale.numericMax) {
      return `Grade points (${gp}) for "${name}" cannot exceed grading scale (${scale.numericMax}).`;
    }
  }

  if (rawCredits) {
    const credits = parseStrictNumber(rawCredits);
    if (credits === null) {
      return `Credits for "${name}" must be numeric.`;
    }
    if (credits < 0 || credits > 50) {
      return `Credits for "${name}" must be between 0 and 50.`;
    }
  }

  return null;
}

export function validateMarksheetSaveInput(input: {
  semesterName?: string;
  gpaOrSgpa?: string;
  overallCgpa?: string;
  gradingScale?: string;
  subjects?: Array<{
    subjectName?: string;
    marksObtained?: string;
    maxMarks?: string;
    gradePoints?: string;
    credits?: string;
  }>;
}): string | null {
  const gpaErr = validateGpaOrCgpaValue(
    input.gpaOrSgpa,
    'Semester GPA / SGPA',
    input.gradingScale,
  );
  if (gpaErr) return gpaErr;

  const cgpaErr = validateGpaOrCgpaValue(
    input.overallCgpa,
    'Overall CGPA',
    input.gradingScale,
  );
  if (cgpaErr) return cgpaErr;

  if (Array.isArray(input.subjects)) {
    for (const subj of input.subjects) {
      if (!subj.subjectName?.trim()) continue;
      const subjErr = validateSubjectRecordInput(subj, input.gradingScale);
      if (subjErr) return subjErr;
    }
  }
  return null;
}
