import {
  NOTICE_CATEGORIES,
  type AcademicSemester,
  type AcademicSubject,
  type DashboardBriefing,
  type ExtractedMarksheetResult,
  type ExtractedNoticeDraft,
  type MateInsightItem,
  type NoticeCategory,
  type NoticeDateItem,
  type NoticeListItem,
  type PriorityLevel,
  type SavedNotice,
  type StudentProfile,
  type StudentTask,
} from '../src/types/pingmate.ts';
import {
  extractExplicitDatesFromText,
  resolveActionDueDate,
} from '../src/lib/taskDateMapping.ts';
import { analyzeSubjectPerformance } from '../src/lib/academicComparison.ts';

export function isDemoModeEnabled(): boolean {
  return process.env.DEMO_MODE?.trim().toLowerCase() === 'true';
}

export const DEMO_ASSISTANT_BANNER =
  '_Rule-based Demo Assistant (grounded strictly in your saved PingMate records; live Gemini AI is paused)_';

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function sanitizeCategory(raw?: string): NoticeCategory {
  if (raw) {
    const found = NOTICE_CATEGORIES.find(
      (cat) => cat.toLowerCase() === raw.trim().toLowerCase(),
    );
    if (found) return found;
  }
  return 'General announcements';
}

function detectNoticeCategory(text: string, title: string): {
  category: NoticeCategory;
  source: 'explicit' | 'interpreted';
} {
  const combined = `${title}\n${text}`;
  const lower = combined.toLowerCase();

  if (/\b(exam|examination|mid[- ]?term|end[- ]?term|viva|practical test|hall ticket|admit card|re[- ]?exam|quiz schedule)\b/i.test(lower)) {
    return { category: 'Exams', source: 'explicit' };
  }
  if (/\b(assignment|project submission|lab record|report submission|homework|coursework|submit by)\b/i.test(lower)) {
    return { category: 'Assignments', source: 'explicit' };
  }
  if (/\b(attendance|shortage|condonation|biometric|minimum attendance|absent)\b/i.test(lower)) {
    return { category: 'Attendance', source: 'explicit' };
  }
  if (/\b(result|marksheet|grade card|transcript|cgpa|sgpa|revaluation|scorecard)\b/i.test(lower)) {
    return { category: 'Results', source: 'explicit' };
  }
  if (/\b(seminar|workshop|hackathon|symposium|convocation|orientation|cultural|fest|guest lecture|event)\b/i.test(lower)) {
    return { category: 'Events', source: 'explicit' };
  }
  if (/\b(timetable|time table|syllabus|curriculum|registration|portal|guidelines|academic calendar|laboratory|lab manual)\b/i.test(lower)) {
    return { category: 'Academic instructions', source: 'interpreted' };
  }
  return { category: 'General announcements', source: 'interpreted' };
}

function extractFieldFromLines(lines: string[], fieldPatterns: RegExp[]): string {
  for (const line of lines) {
    for (const pattern of fieldPatterns) {
      const match = line.match(pattern);
      if (match && match[1]?.trim()) {
        return match[1].trim();
      }
    }
  }
  return '';
}

function extractImportantDatesFromText(rawText: string): NoticeDateItem[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const monthNames = Object.keys(MONTH_NAME_MAP).join('|');
  const datePatterns = [
    /\b\d{4}-\d{2}-\d{2}\b/g,
    new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?[\\s,-]+(?:${monthNames})[\\s,.-]+\\d{4}\\b`, 'gi'),
    new RegExp(`\\b(?:${monthNames})[\\s.-]+\\d{1,2}(?:st|nd|rd|th)?[\\s,]+\\d{4}\\b`, 'gi'),
  ];

  const results: NoticeDateItem[] = [];
  const seenKeys = new Set<string>();

  for (const line of lines) {
    const explicitIsos = extractExplicitDatesFromText(line);
    let matchedStrings: string[] = [];
    for (const re of datePatterns) {
      const m = line.match(re);
      if (m) matchedStrings = matchedStrings.concat(m);
    }
    if (explicitIsos.length === 0 && matchedStrings.length === 0) continue;

    // Infer readable label from the line
    const colonIdx = line.indexOf(':');
    let label = 'Mentioned date';
    if (colonIdx > 0 && colonIdx < 48) {
      label = line.slice(0, colonIdx).replace(/^[-*•\d.)\s]+/, '').trim();
    } else if (/issued|published|notice date|circular date|dated/i.test(line)) {
      label = 'Notice issued date';
    } else if (/last date|deadline|submit|submission|due/i.test(line)) {
      label = 'Submission deadline';
    } else if (/exam|test|viva|assessment/i.test(line)) {
      label = 'Exam / assessment date';
    } else if (/registration|enroll/i.test(line)) {
      label = 'Registration date';
    } else if (/event|workshop|seminar|convocation/i.test(line)) {
      label = 'Scheduled event date';
    }

    const iso = explicitIsos[0] ?? '';
    const dateText = matchedStrings[0] ?? iso;
    const dedupKey = `${label.toLowerCase()}::${iso || dateText.toLowerCase()}`;
    if (!dateText || seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    results.push({
      id: `date-${results.length + 1}`,
      label,
      dateText,
      isoDateOrEmpty: iso,
      isExplicitlyStated: true,
      verbatimQuote: line.slice(0, 180),
    });
  }

  return results;
}

function assessPriorityDeterministic(
  text: string,
  category: NoticeCategory,
  primaryDeadline: string,
): { priority: PriorityLevel; priorityExplanation: string } {
  const lower = text.toLowerCase();
  const hasUrgentKeywords = /\b(urgent|immediate|mandatory|compulsory|strictly|final call|last date|barring|detained|disqualified|hall ticket|admit card)\b/i.test(
    lower,
  );
  const hasMediumKeywords = /\b(submit|deadline|due|attendance|register|exam|assessment|bring|upload)\b/i.test(
    lower,
  );

  if (hasUrgentKeywords || category === 'Exams' || category === 'Attendance') {
    return {
      priority: 'High',
      priorityExplanation: primaryDeadline
        ? `Rule-based demo assessment: Marked High priority because the notice relates to ${category.toLowerCase()} / mandatory requirements with an explicit deadline (${primaryDeadline}).`
        : `Rule-based demo assessment: Marked High priority because the notice references ${category.toLowerCase()} or mandatory student requirements.`,
    };
  }
  if (hasMediumKeywords || Boolean(primaryDeadline) || category === 'Assignments') {
    return {
      priority: 'Medium',
      priorityExplanation: primaryDeadline
        ? `Rule-based demo assessment: Marked Medium priority based on action items and explicit date (${primaryDeadline}).`
        : 'Rule-based demo assessment: Marked Medium priority based on action or submission wording.',
    };
  }
  return {
    priority: 'Low',
    priorityExplanation:
      'Rule-based demo assessment: Marked Low priority because no urgent exam, attendance warning, or strict deadline keywords were detected.',
  };
}

// ---------------------------------------------------------------------------
// 1. Deterministic Notice Analysis (DEMO_MODE=true)
// ---------------------------------------------------------------------------

export function analyzeNoticeDeterministic(params: {
  mode: 'file' | 'text';
  text?: string;
  fileName?: string;
  mimeType?: 'application/pdf' | 'image/jpeg' | 'image/png';
  optionalTitle?: string;
  optionalCategory?: string;
  documentId: number | null;
}): ExtractedNoticeDraft {
  const userProvidedTitle = params.optionalTitle?.trim() ?? '';
  const userProvidedCategory = params.optionalCategory?.trim() ?? '';

  if (params.mode === 'file') {
    const fallbackTitle =
      userProvidedTitle ||
      (params.fileName ? params.fileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() : '') ||
      'Uploaded Notice (Manual Review Required)';
    const category = userProvidedCategory ? sanitizeCategory(userProvidedCategory) : 'General announcements';
    return {
      documentId: params.documentId,
      fileName: params.fileName ?? null,
      mimeType: params.mimeType ?? null,
      rawText: '',
      title: fallbackTitle,
      category,
      priority: 'Medium',
      priorityExplanation:
        'Rule-based demo assessment: Defaulted to Medium priority because uploaded file OCR/AI parsing is paused in Demo Mode.',
      shortSummary: `File "${params.fileName ?? 'uploaded notice'}" was saved. Automatic AI/OCR extraction is paused in Demo Mode — please add the notice summary, dates, and instructions below before saving.`,
      simplifiedExplanation:
        'Your file is attached, and you can enter the key summary, dates, and action steps manually before saving this notice.',
      subjectOrCourse: 'unknown',
      targetAudience: 'unknown',
      importantDates: [],
      instructions: [],
      requiredActions: [],
      provenance: {
        titleSource: userProvidedTitle ? 'edited' : 'interpreted',
        categorySource: userProvidedCategory ? 'edited' : 'interpreted',
        audienceSource: 'unknown',
        subjectSource: 'unknown',
        acknowledgementRequired: false,
        acknowledgementText: '',
      },
      extractionNotes:
        'Demo Mode active (Gemini API paused): PDF/image OCR extraction is disabled. Paste the notice text or enter details in the fields below before saving.',
      primaryDeadline: '',
      isRuleBasedDemo: true,
      sourceMode: 'rule_based_demo',
    };
  }

  const rawText = (params.text ?? '').trim();
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const explicitTitle = extractFieldFromLines(lines, [
    /^(?:title|subject|re|circular|notice)\s*:\s*(.+)$/i,
  ]);
  const firstCandidateLine =
    lines.find(
      (l) =>
        !/^(?:date|issued|published|course|subject|for|audience|to|ref|memo)\s*:/i.test(l) &&
        l.length >= 4 &&
        l.length <= 140,
    ) ?? '';

  const extractedTitle = explicitTitle || firstCandidateLine || 'Academic Notice';
  const title = userProvidedTitle || extractedTitle;

  const detectedCat = detectNoticeCategory(rawText, title);
  const category = userProvidedCategory ? sanitizeCategory(userProvidedCategory) : detectedCat.category;

  const explicitCourse = extractFieldFromLines(lines, [
    /^(?:course|subject|paper|module|class)\s*:\s*(.+)$/i,
  ]);
  const courseCodeMatch = rawText.match(/\b([A-Z]{2,5}[-\s]?\d{3,4}[A-Z]?)\b/);
  const subjectOrCourse = explicitCourse || (courseCodeMatch ? courseCodeMatch[1] : 'unknown');

  const explicitAudience = extractFieldFromLines(lines, [
    /^(?:audience|target audience|for|to|eligible|applicable to)\s*:\s*(.+)$/i,
  ]);
  const inlineAudienceMatch = rawText.match(
    /\b(all\s+[a-z0-9.\s/-]{2,45}\s+(?:students|batches?|semesters?|years?))\b/i,
  );
  const targetAudience =
    explicitAudience || (inlineAudienceMatch ? inlineAudienceMatch[1].trim() : 'unknown');

  const importantDates = extractImportantDatesFromText(rawText);
  const issueKeywords = /issued|published|notice date|circular date|dated/i;
  const deadlineKeywords = /deadline|due|submit|submission|last date|closing|registration|exam|assessment/i;
  const primaryDeadline =
    importantDates.find(
      (d) =>
        d.isoDateOrEmpty &&
        deadlineKeywords.test(`${d.label} ${d.verbatimQuote}`) &&
        !issueKeywords.test(d.label),
    )?.isoDateOrEmpty ??
    importantDates.find((d) => d.isoDateOrEmpty && !issueKeywords.test(d.label))?.isoDateOrEmpty ??
    '';

  const instructions: NoticeListItem[] = [];
  const requiredActions: NoticeListItem[] = [];
  const seenInst = new Set<string>();
  const seenAct = new Set<string>();

  for (const line of lines) {
    const cleaned = line.replace(/^[-*•\d.)\s]+/, '').trim();
    if (!cleaned || cleaned.length < 8) continue;
    if (/^(?:title|subject|course|audience|for|to|dated|date|ref)\s*:/i.test(cleaned)) continue;

    const isAction =
      /^(?:submit|complete|register|pay|upload|bring|carry|attend|report|confirm|acknowledge|sign|rsvp|fill|download|prepare|review)\b/i.test(
        cleaned,
      ) ||
      /\b(?:must submit|required to|please submit|students should|need to submit|last date to|confirm receipt|acknowledge)\b/i.test(
        cleaned,
      );

    const isInstruction =
      /^[-*•\d]/.test(line) ||
      /^(?:note|instruction|instructions|guideline|important)\s*:/i.test(line) ||
      /\b(?:must|mandatory|compulsory|prohibited|allowed|carry|arrive|report|follow|ensure)\b/i.test(
        cleaned,
      );

    if (isAction && !seenAct.has(cleaned.toLowerCase())) {
      seenAct.add(cleaned.toLowerCase());
      const dueDateOrEmpty = resolveActionDueDate(
        { text: cleaned, dueDateOrEmpty: '' },
        importantDates,
      );
      requiredActions.push({
        id: `act-${requiredActions.length + 1}`,
        text: cleaned,
        source: 'explicit',
        dueDateOrEmpty,
      });
    }
    if (isInstruction && !seenInst.has(cleaned.toLowerCase())) {
      seenInst.add(cleaned.toLowerCase());
      instructions.push({
        id: `inst-${instructions.length + 1}`,
        text: cleaned,
        source: 'explicit',
      });
    }
  }

  const sentences = rawText
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 10);

  const shortSummary =
    sentences.slice(0, 2).join(' ') ||
    rawText.slice(0, 260) ||
    'Rule-based summary could not be generated from empty text.';

  const explanationParts: string[] = [];
  if (subjectOrCourse !== 'unknown') {
    explanationParts.push(`Applies to ${subjectOrCourse}.`);
  }
  if (primaryDeadline) {
    explanationParts.push(`Key deadline noted: ${primaryDeadline}.`);
  }
  if (requiredActions.length > 0) {
    explanationParts.push(`${requiredActions.length} action item(s) detected for review.`);
  }
  const simplifiedExplanation =
    explanationParts.length > 0
      ? `Rule-based demo extraction: ${explanationParts.join(' ')} ${shortSummary}`
      : `Rule-based demo extraction: ${shortSummary}`;

  const acknowledgementRequired = /\b(acknowledge|confirm receipt|rsvp|sign and return|mandatory confirmation)\b/i.test(
    rawText,
  );
  const { priority, priorityExplanation } = assessPriorityDeterministic(
    rawText,
    category,
    primaryDeadline,
  );

  return {
    documentId: params.documentId,
    fileName: params.fileName ?? null,
    mimeType: params.mimeType ?? null,
    rawText,
    title,
    category,
    priority,
    priorityExplanation,
    shortSummary,
    simplifiedExplanation,
    subjectOrCourse,
    targetAudience,
    importantDates,
    instructions,
    requiredActions,
    provenance: {
      titleSource: userProvidedTitle ? 'edited' : explicitTitle ? 'explicit' : 'interpreted',
      categorySource: userProvidedCategory ? 'edited' : detectedCat.source,
      audienceSource: targetAudience !== 'unknown' ? 'explicit' : 'unknown',
      subjectSource: subjectOrCourse !== 'unknown' ? 'explicit' : 'unknown',
      acknowledgementRequired,
      acknowledgementText: acknowledgementRequired
        ? 'Notice mentions explicit confirmation or acknowledgement.'
        : '',
    },
    extractionNotes:
      'Rule-based demo extraction (live Gemini AI is paused in DEMO_MODE). Review extracted dates, actions, and details before saving.',
    primaryDeadline,
    isRuleBasedDemo: true,
    sourceMode: 'rule_based_demo',
  };
}

// ---------------------------------------------------------------------------
// 2. Deterministic Marksheet Fallback Template (DEMO_MODE=true)
// ---------------------------------------------------------------------------

export function extractMarksheetDeterministic(params: {
  documentId: number | null;
  fileName: string;
}): ExtractedMarksheetResult {
  return {
    documentId: params.documentId,
    semesterName: '',
    gpaOrSgpa: '',
    overallCgpa: '',
    gradingScale: '',
    extractionNotes: `Demo Mode active (Gemini API paused): Automatic AI/OCR extraction for "${params.fileName}" is disabled. Your document is saved; enter the semester and subject marks/grades manually below.`,
    subjects: [],
    isRuleBasedDemo: true,
    sourceMode: 'rule_based_demo',
  };
}

// ---------------------------------------------------------------------------
// 3. Deterministic, DB-Grounded Academic Briefing (DEMO_MODE=true)
// ---------------------------------------------------------------------------

function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function classifyTasks(tasks: StudentTask[], todayIso: string) {
  const openTasks = tasks.filter((t) => !t.completed);
  const completedTasks = tasks.filter((t) => t.completed);
  const overdue = openTasks
    .filter((t) => Boolean(t.dueDate) && t.dueDate < todayIso)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const dueToday = openTasks.filter((t) => t.dueDate === todayIso);
  const upcoming = openTasks
    .filter((t) => Boolean(t.dueDate) && t.dueDate > todayIso)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const undated = openTasks.filter((t) => !t.dueDate);
  return { openTasks, completedTasks, overdue, dueToday, upcoming, undated };
}

export function generateAcademicBriefingDeterministic(params: {
  profile: StudentProfile;
  semesters: AcademicSemester[];
  subjects: AcademicSubject[];
  notices: SavedNotice[];
  tasks: StudentTask[];
}): DashboardBriefing {
  const todayIso = getTodayIso();
  const { profile, semesters, subjects, notices, tasks } = params;
  const activeNotices = notices.filter((n) => !n.isArchived);
  const unacknowledgedNotices = activeNotices.filter((n) => !n.acknowledged);
  const taskGroups = classifyTasks(tasks, todayIso);
  const comparison = analyzeSubjectPerformance(subjects, profile.gradingScale);

  const summaryParts: string[] = [];
  if (activeNotices.length === 0 && tasks.length === 0 && subjects.length === 0 && semesters.length === 0) {
    summaryParts.push(
      'Rule-based demo summary: No saved notices, tasks, or academic records exist yet. Add a notice or enter semester subjects to populate your briefing.',
    );
  } else {
    summaryParts.push(
      `Rule-based demo summary for ${profile.fullName || 'Student'}: you have ${taskGroups.openTasks.length} open task(s) (${taskGroups.overdue.length} overdue, ${taskGroups.dueToday.length} due today) and ${unacknowledgedNotices.length} unacknowledged notice(s) out of ${activeNotices.length} active.`,
    );
    if (profile.currentCgpa) {
      const targetPart = profile.targetCgpa ? ` toward a target of ${profile.targetCgpa}` : '';
      const scalePart = profile.gradingScale && profile.gradingScale !== 'unknown'
        ? ` (${profile.gradingScale} scale)`
        : '';
      summaryParts.push(`Recorded CGPA is ${profile.currentCgpa}${targetPart}${scalePart}.`);
    } else if (semesters.length > 0) {
      summaryParts.push(`${semesters.length} semester record(s) saved.`);
    }
  }

  const preparationPriorities: string[] = [];
  if (taskGroups.overdue.length > 0) {
    preparationPriorities.push(
      `Clear overdue task "${taskGroups.overdue[0].title}" (was due ${taskGroups.overdue[0].dueDate}).`,
    );
  }
  if (taskGroups.dueToday.length > 0) {
    preparationPriorities.push(
      `Complete today's task "${taskGroups.dueToday[0].title}" due ${todayIso}.`,
    );
  }
  if (unacknowledgedNotices.length > 0) {
    const nextNotice = unacknowledgedNotices[0];
    preparationPriorities.push(
      `Review and acknowledge notice "${nextNotice.title}"${nextNotice.primaryDeadline ? ` (deadline ${nextNotice.primaryDeadline})` : ''}.`,
    );
  }
  if (taskGroups.upcoming.length > 0) {
    preparationPriorities.push(
      `Prepare early for "${taskGroups.upcoming[0].title}" due ${taskGroups.upcoming[0].dueDate}.`,
    );
  }

  const needsAttentionSubjects = subjects.filter(
    (s) => s.status === 'needs_attention' || s.status === 'backlog',
  );
  if (needsAttentionSubjects.length > 0 && preparationPriorities.length < 4) {
    preparationPriorities.push(
      `Allocate revision time to ${needsAttentionSubjects.map((s) => s.subjectName).slice(0, 2).join(', ')}.`,
    );
  }

  if (preparationPriorities.length === 0) {
    preparationPriorities.push(
      'Add a notice (via Paste Text or Manual Form) or record your semester subjects to build personalized priorities.',
    );
  }

  const insights: MateInsightItem[] = [];

  if (taskGroups.overdue.length > 0 || taskGroups.dueToday.length > 0) {
    const urgentNames = [...taskGroups.overdue, ...taskGroups.dueToday]
      .slice(0, 3)
      .map((t) => `${t.title} (${t.dueDate})`)
      .join('; ');
    insights.push({
      title: 'Immediate task deadlines',
      observation: `${taskGroups.overdue.length} overdue and ${taskGroups.dueToday.length} due-today task(s) require immediate attention: ${urgentNames}.`,
      evidenceBasis: 'Saved student task records (open tasks with due dates <= today).',
      kind: 'deadline',
    });
  }

  if (unacknowledgedNotices.length > 0) {
    insights.push({
      title: 'Pending notice acknowledgements',
      observation: `${unacknowledgedNotices.length} active notice(s) remain unacknowledged, starting with "${unacknowledgedNotices[0].title}".`,
      evidenceBasis: `Active notices table (${unacknowledgedNotices.length} unacknowledged).`,
      kind: 'attention',
    });
  }

  if (comparison.marksEntries.length >= 2) {
    const sortedMarks = [...comparison.marksEntries].sort((a, b) => b.percentage - a.percentage);
    const highest = sortedMarks[0];
    const lowest = sortedMarks[sortedMarks.length - 1];
    insights.push({
      title: 'Recorded marks comparison',
      observation: `Across ${comparison.marksEntries.length} marks-based subject(s), highest recorded score is ${highest.subjectName} (${highest.marksObtained}/${highest.maxMarks}, ${highest.percentage}%) and lowest is ${lowest.subjectName} (${lowest.marksObtained}/${lowest.maxMarks}, ${lowest.percentage}%).`,
      evidenceBasis: 'Verified recordedAcademicResults marks entries (no grade-to-% conversion applied).',
      kind: lowest.percentage < 60 ? 'improvement' : 'priority',
    });
  } else if (comparison.gradeEntries.length > 0) {
    const sampleGrades = comparison.gradeEntries
      .slice(0, 4)
      .map((g) => `${g.subjectName}: ${g.displayLabel}`)
      .join(', ');
    insights.push({
      title: 'Recorded grade-based subjects',
      observation: `Recorded grade entries (${comparison.gradeEntries.length}): ${sampleGrades}. Grade formats are kept distinct from numerical percentages.`,
      evidenceBasis: 'Verified recordedAcademicResults grade entries.',
      kind: 'priority',
    });
  } else if (
    profile.strongestSubjects.length > 0 ||
    profile.weakestSubjects.length > 0 ||
    profile.struggleSubjects.length > 0
  ) {
    insights.push({
      title: 'Self-declared academic focus areas',
      observation: `No marks or grades are recorded yet; based on your student-declared profile, focus subjects listed are: ${[...profile.weakestSubjects, ...profile.struggleSubjects].join(', ') || 'None specified'}.`,
      evidenceBasis: 'studentDeclaredProfile fields (not yet backed by marksheet records).',
      kind: 'improvement',
    });
  }

  if (comparison.ungradedSubjects.length > 0 && insights.length < 4) {
    insights.push({
      title: 'Ungraded subjects missing scores',
      observation: `${comparison.ungradedSubjects.length} subject(s) (${comparison.ungradedSubjects.map((s) => s.subjectName).slice(0, 3).join(', ')}) have neither marks nor grades recorded yet.`,
      evidenceBasis: 'Recorded subjects missing marksObtained/maxMarks and grade/gradePoints.',
      kind: 'improvement',
    });
  }

  return {
    summary: summaryParts.join(' '),
    preparationPriorities: preparationPriorities.slice(0, 4),
    insights: insights.slice(0, 4),
    isRuleBasedDemo: true,
    sourceMode: 'rule_based_demo',
  };
}

// ---------------------------------------------------------------------------
// 4. Deterministic, DB-Grounded Mate AI Chat (DEMO_MODE=true)
// ---------------------------------------------------------------------------

function formatDeadlinesSection(
  notices: SavedNotice[],
  tasks: StudentTask[],
  todayIso: string,
): string {
  const { overdue, dueToday, upcoming } = classifyTasks(tasks, todayIso);
  const noticeDates: { title: string; label: string; iso: string; acknowledged: boolean }[] = [];

  for (const notice of notices.filter((n) => !n.isArchived)) {
    const added = new Set<string>();
    if (notice.primaryDeadline) {
      noticeDates.push({
        title: notice.title,
        label: 'Primary deadline',
        iso: notice.primaryDeadline,
        acknowledged: notice.acknowledged,
      });
      added.add(notice.primaryDeadline);
    }
    for (const d of notice.importantDatesJson ?? []) {
      if (d.isoDateOrEmpty && !added.has(d.isoDateOrEmpty)) {
        noticeDates.push({
          title: notice.title,
          label: d.label || 'Important date',
          iso: d.isoDateOrEmpty,
          acknowledged: notice.acknowledged,
        });
        added.add(d.isoDateOrEmpty);
      }
    }
  }
  noticeDates.sort((a, b) => a.iso.localeCompare(b.iso));

  const lines: string[] = ['### Upcoming & Active Deadlines'];
  if (overdue.length > 0) {
    lines.push(
      `- **Overdue Tasks (${overdue.length}):** ${overdue
        .slice(0, 5)
        .map((t) => `**${t.title}** (due ${t.dueDate})`)
        .join('; ')}`,
    );
  }
  if (dueToday.length > 0) {
    lines.push(
      `- **Due Today (${todayIso}):** ${dueToday.map((t) => `**${t.title}**`).join('; ')}`,
    );
  }
  if (upcoming.length > 0) {
    lines.push(
      `- **Upcoming Tasks (${upcoming.length}):** ${upcoming
        .slice(0, 6)
        .map((t) => `**${t.title}** (due ${t.dueDate})`)
        .join('; ')}`,
    );
  }
  const upcomingNoticeDates = noticeDates.filter((d) => d.iso >= todayIso).slice(0, 6);
  if (upcomingNoticeDates.length > 0) {
    lines.push(
      `- **Notice Dates:** ${upcomingNoticeDates
        .map((d) => `**${d.title}** — ${d.label}: ${d.iso} (${d.acknowledged ? 'Acknowledged' : 'Unacknowledged'})`)
        .join('; ')}`,
    );
  }
  if (lines.length === 1) {
    lines.push('- No dated tasks or upcoming notice deadlines are currently saved.');
  }
  return lines.join('\n');
}

function formatTasksSection(tasks: StudentTask[], todayIso: string): string {
  const { openTasks, completedTasks, overdue, dueToday, upcoming, undated } = classifyTasks(
    tasks,
    todayIso,
  );
  const lines: string[] = [
    `### Tasks Overview (${openTasks.length} pending, ${completedTasks.length} completed)`,
  ];
  if (tasks.length === 0) {
    lines.push('- No tasks are recorded yet. You can add a manual task or generate tasks from a notice.');
    return lines.join('\n');
  }
  if (overdue.length > 0) {
    lines.push(`- **Overdue (${overdue.length}):** ${overdue.map((t) => `${t.title} (${t.dueDate})`).join(', ')}`);
  }
  if (dueToday.length > 0) {
    lines.push(`- **Due Today (${dueToday.length}):** ${dueToday.map((t) => t.title).join(', ')}`);
  }
  if (upcoming.length > 0) {
    lines.push(`- **Upcoming (${upcoming.length}):** ${upcoming.slice(0, 6).map((t) => `${t.title} (${t.dueDate})`).join(', ')}`);
  }
  if (undated.length > 0) {
    lines.push(`- **No Due Date (${undated.length}):** ${undated.slice(0, 5).map((t) => t.title).join(', ')}`);
  }
  if (completedTasks.length > 0) {
    lines.push(`- **Completed (${completedTasks.length}):** ${completedTasks.slice(0, 5).map((t) => t.title).join(', ')}`);
  }
  return lines.join('\n');
}

function formatNoticesSection(notices: SavedNotice[]): string {
  const active = notices.filter((n) => !n.isArchived);
  const unack = active.filter((n) => !n.acknowledged);
  const ack = active.filter((n) => n.acknowledged);

  const lines: string[] = [
    `### Notices Summary (${unack.length} unacknowledged, ${ack.length} acknowledged)`,
  ];
  if (active.length === 0) {
    lines.push('- No active notices are saved yet.');
    return lines.join('\n');
  }
  if (unack.length > 0) {
    lines.push('- **Unacknowledged Notices:**');
    for (const n of unack.slice(0, 6)) {
      const dl = n.primaryDeadline ? ` · Deadline: ${n.primaryDeadline}` : '';
      lines.push(`  - **${n.title}** (${n.category}${dl})`);
    }
  } else {
    lines.push('- All active notices have been acknowledged.');
  }
  if (ack.length > 0) {
    lines.push(`- **Acknowledged:** ${ack.slice(0, 4).map((n) => n.title).join(', ')}`);
  }
  return lines.join('\n');
}

function formatAcademicsSection(
  profile: StudentProfile,
  semesters: AcademicSemester[],
  subjects: AcademicSubject[],
): string {
  const comparison = analyzeSubjectPerformance(subjects, profile.gradingScale);
  const lines: string[] = ['### Academic Performance & Subject Analysis'];

  // 1. Recorded Academic Results
  lines.push('**Recorded Academic Results:**');
  if (profile.currentCgpa || profile.targetCgpa) {
    lines.push(
      `- **CGPA:** Current ${profile.currentCgpa || 'Not recorded'} · Target ${profile.targetCgpa || 'Not set'} · Grading scale: ${profile.gradingScale || 'Not specified'}`,
    );
  }
  if (semesters.length > 0) {
    const semSummary = semesters
      .map((s) => `${s.semesterName}${s.gpa ? ` (GPA ${s.gpa})` : ' (GPA not recorded)'}`)
      .join(' → ');
    lines.push(`- **Semesters (${semesters.length}):** ${semSummary}`);
  } else {
    lines.push('- **Semesters:** No semester GPA records saved yet.');
  }

  if (comparison.marksEntries.length > 0) {
    const sorted = [...comparison.marksEntries].sort((a, b) => b.percentage - a.percentage);
    lines.push(
      `- **Marks-Based Subjects (${sorted.length}):** ${sorted
        .map((m) => `${m.subjectName} (${m.marksObtained}/${m.maxMarks} = ${m.percentage}%, status: ${m.status})`)
        .join('; ')}`,
    );
    if (sorted.length >= 2) {
      lines.push(
        `- **Highest vs Lowest Marks %:** Highest is **${sorted[0].subjectName}** (${sorted[0].percentage}%); lowest is **${sorted[sorted.length - 1].subjectName}** (${sorted[sorted.length - 1].percentage}%).`,
      );
    }
  }

  if (comparison.gradeEntries.length > 0) {
    lines.push(
      `- **Grade-Based Subjects (${comparison.gradeEntries.length}, percentages not fabricated):** ${comparison.gradeEntries
        .map((g) => `${g.subjectName}: ${g.displayLabel} (status: ${g.status})`)
        .join('; ')}`,
    );
  }

  const flaggedWeak = subjects.filter(
    (s) => s.status === 'needs_attention' || s.status === 'backlog',
  );
  const flaggedStrong = subjects.filter((s) => s.status === 'strong');
  if (flaggedStrong.length > 0) {
    lines.push(`- **Strong Recorded Subjects:** ${flaggedStrong.map((s) => s.subjectName).join(', ')}`);
  }
  if (flaggedWeak.length > 0) {
    lines.push(
      `- **Subjects Needing Attention / Backlogs:** ${flaggedWeak.map((s) => `${s.subjectName} (${s.status})`).join(', ')}`,
    );
  }
  if (comparison.ungradedSubjects.length > 0) {
    lines.push(
      `- **Ungraded Subjects (missing marks & grades):** ${comparison.ungradedSubjects.map((s) => s.subjectName).join(', ')}`,
    );
  }
  if (subjects.length === 0) {
    lines.push('- **Subjects:** No subject records saved yet.');
  }

  // 2. Student-Declared Profile (kept strictly separate)
  const hasDeclared =
    profile.strongestSubjects.length > 0 ||
    profile.weakestSubjects.length > 0 ||
    profile.struggleSubjects.length > 0 ||
    Boolean(profile.backlogs) ||
    Boolean(profile.improvementAreas);

  lines.push('**Student-Declared Profile (self-reported, separate from verified marks):**');
  if (hasDeclared) {
    if (profile.strongestSubjects.length > 0) {
      lines.push(`- **Declared Strongest:** ${profile.strongestSubjects.join(', ')}`);
    }
    if (profile.weakestSubjects.length > 0 || profile.struggleSubjects.length > 0) {
      lines.push(
        `- **Declared Weakest / Struggle Areas:** ${[...new Set([...profile.weakestSubjects, ...profile.struggleSubjects])].join(', ')}`,
      );
    }
    if (profile.backlogs) {
      lines.push(`- **Declared Backlogs:** ${profile.backlogs}`);
    }
    if (profile.improvementAreas) {
      lines.push(`- **Improvement Goal:** ${profile.improvementAreas}`);
    }
  } else {
    lines.push('- No self-declared subject preferences saved in profile.');
  }

  return lines.join('\n');
}

export function chatWithMateDeterministic(params: {
  question: string;
  history: { role: 'user' | 'assistant'; content: string }[];
  profile: StudentProfile;
  semesters: AcademicSemester[];
  subjects: AcademicSubject[];
  notices: SavedNotice[];
  tasks: StudentTask[];
}): string {
  const todayIso = getTodayIso();
  const q = params.question.trim().toLowerCase();

  const wantsDeadlines = /\b(deadline|deadlines|due|exam|exams|when|schedule|date|dates|upcoming|overdue|today)\b/.test(
    q,
  );
  const wantsTasks = /\b(task|tasks|todo|to-do|pending|completed|done|finish|action|actions)\b/.test(
    q,
  );
  const wantsNotices = /\b(notice|notices|circular|circulars|unacknowledged|acknowledge|unread|announcement)\b/.test(
    q,
  );
  const wantsAcademics = /\b(cgpa|sgpa|gpa|mark|marks|grade|grades|subject|subjects|strong|weak|strength|weakness|weaknesses|strengths|backlog|backlogs|performance|progress|semester|trend|score|improve|study|academics|academic)\b/.test(
    q,
  );
  const wantsOverview =
    /\b(summary|overview|brief|briefing|status|how am i|everything|all|help|hi|hello)\b/.test(
      q,
    ) || (!wantsDeadlines && !wantsTasks && !wantsNotices && !wantsAcademics);

  const sections: string[] = [DEMO_ASSISTANT_BANNER];

  if (wantsOverview) {
    sections.push(formatDeadlinesSection(params.notices, params.tasks, todayIso));
    sections.push(formatNoticesSection(params.notices));
    sections.push(formatTasksSection(params.tasks, todayIso));
    sections.push(
      formatAcademicsSection(params.profile, params.semesters, params.subjects),
    );
  } else {
    if (wantsDeadlines) {
      sections.push(formatDeadlinesSection(params.notices, params.tasks, todayIso));
    }
    if (wantsTasks) {
      sections.push(formatTasksSection(params.tasks, todayIso));
    }
    if (wantsNotices) {
      sections.push(formatNoticesSection(params.notices));
    }
    if (wantsAcademics) {
      sections.push(
        formatAcademicsSection(params.profile, params.semesters, params.subjects),
      );
    }
  }

  return sections.join('\n\n');
}

// ---------------------------------------------------------------------------
// 5. Deterministic Notice-Scoped Voice Q&A (DEMO_MODE=true)
// ---------------------------------------------------------------------------

export function answerNoticeVoiceQuestionDeterministic(params: {
  notice: SavedNotice;
  studentName: string;
  question: string;
}): { answer: string; grounded: boolean; isOnTopic: boolean } {
  const cleanQuestion = params.question.trim();
  if (!cleanQuestion) {
    return {
      answer: 'Could you please repeat your question about this notice?',
      grounded: true,
      isOnTopic: true,
    };
  }

  const lower = cleanQuestion.toLowerCase();
  const noticeCorpus = `${params.notice.title} ${params.notice.category} ${params.notice.subjectOrCourse} ${params.notice.shortSummary} ${params.notice.simplifiedExplanation} ${params.notice.rawText}`.toLowerCase();

  // Check explicit off-topic requests unless that keyword actually appears in this notice
  const offTopicSignals = [
    'weather',
    'cgpa',
    'my grades',
    'my marks',
    'gpa',
    'coding homework',
    'python',
    'javascript',
    'stock market',
    'cricket',
    'football',
    'recipe',
    'movie',
    'other notices',
    'all notices',
  ];
  const matchedOffTopic = offTopicSignals.find(
    (sig) => lower.includes(sig) && !noticeCorpus.includes(sig),
  );
  if (matchedOffTopic) {
    return {
      answer: `I can only answer questions about this specific notice (${params.notice.title}). You can ask Mate AI inside PingMate for broader questions.`,
      grounded: false,
      isOnTopic: false,
    };
  }

  // Repeat / summarize / what is this notice about
  if (/\b(repeat|summary|summarize|explain|what is this|about|again|overview|details)\b/.test(lower)) {
    const summary =
      params.notice.simplifiedExplanation && params.notice.simplifiedExplanation !== 'unknown'
        ? params.notice.simplifiedExplanation
        : params.notice.shortSummary && params.notice.shortSummary !== 'unknown'
          ? params.notice.shortSummary
          : params.notice.title;
    const deadlineText = params.notice.primaryDeadline
      ? ` The primary deadline is ${params.notice.primaryDeadline}.`
      : '';
    return {
      answer: `Rule-based demo voice response for "${params.notice.title}": ${summary}${deadlineText}`,
      grounded: true,
      isOnTopic: true,
    };
  }

  // Deadline / dates / when
  if (/\b(when|date|dates|deadline|due|last date|schedule|time)\b/.test(lower)) {
    const dates = params.notice.importantDatesJson ?? [];
    if (params.notice.primaryDeadline || dates.length > 0) {
      const parts: string[] = [];
      if (params.notice.primaryDeadline) {
        parts.push(`The primary deadline is ${params.notice.primaryDeadline}.`);
      }
      if (dates.length > 0) {
        parts.push(
          `Mentioned dates: ${dates
            .slice(0, 4)
            .map((d) => `${d.label}: ${d.dateText}${d.isoDateOrEmpty ? ` (${d.isoDateOrEmpty})` : ''}`)
            .join('; ')}.`,
        );
      }
      return {
        answer: parts.join(' '),
        grounded: true,
        isOnTopic: true,
      };
    }
    return {
      answer: 'This notice does not specify that detail.',
      grounded: true,
      isOnTopic: true,
    };
  }

  // Instructions / rules / bring / requirements
  if (/\b(instruction|instructions|rule|rules|bring|carry|wear|how|requirement|requirements)\b/.test(lower)) {
    const inst = (params.notice.instructionsJson ?? []).map((i) => i.text);
    if (inst.length > 0) {
      return {
        answer: `The recorded instructions for this notice are: ${inst.slice(0, 4).join(' ')}`,
        grounded: true,
        isOnTopic: true,
      };
    }
    return {
      answer: 'This notice does not specify that detail.',
      grounded: true,
      isOnTopic: true,
    };
  }

  // Required actions / what should I do
  if (/\b(action|actions|do|submit|complete|next step|steps|task)\b/.test(lower)) {
    const acts = params.notice.requiredActionsJson ?? [];
    if (acts.length > 0) {
      return {
        answer: `Required actions from this notice: ${acts
          .slice(0, 4)
          .map((a) => `${a.text}${a.dueDateOrEmpty ? ` (due ${a.dueDateOrEmpty})` : ''}`)
          .join('; ')}.`,
        grounded: true,
        isOnTopic: true,
      };
    }
    return {
      answer: 'This notice does not specify that detail.',
      grounded: true,
      isOnTopic: true,
    };
  }

  // Course / subject
  if (/\b(course|subject|class|paper)\b/.test(lower)) {
    if (params.notice.subjectOrCourse && params.notice.subjectOrCourse !== 'unknown') {
      return {
        answer: `This notice applies to ${params.notice.subjectOrCourse}.`,
        grounded: true,
        isOnTopic: true,
      };
    }
    return {
      answer: 'This notice does not specify that detail.',
      grounded: true,
      isOnTopic: true,
    };
  }

  // Audience / who
  if (/\b(who|audience|eligible|students|batch|semester)\b/.test(lower)) {
    if (params.notice.targetAudience && params.notice.targetAudience !== 'unknown') {
      return {
        answer: `The target audience stated in this notice is ${params.notice.targetAudience}.`,
        grounded: true,
        isOnTopic: true,
      };
    }
    return {
      answer: 'This notice does not specify that detail.',
      grounded: true,
      isOnTopic: true,
    };
  }

  // Check if any token in question matches raw notice text
  const queryTokens = (lower.match(/[a-z0-9]{4,}/g) ?? []).filter(
    (w) => !['what', 'this', 'notice', 'does', 'about', 'there', 'have', 'with'].includes(w),
  );
  const hasOverlap = queryTokens.some((tok) => noticeCorpus.includes(tok));
  if (!hasOverlap && queryTokens.length > 0) {
    return {
      answer: 'This notice does not specify that detail.',
      grounded: true,
      isOnTopic: true,
    };
  }

  const fallbackSummary =
    params.notice.shortSummary && params.notice.shortSummary !== 'unknown'
      ? params.notice.shortSummary
      : params.notice.title;
  return {
    answer: `Based on "${params.notice.title}": ${fallbackSummary}`,
    grounded: true,
    isOnTopic: true,
  };
}
