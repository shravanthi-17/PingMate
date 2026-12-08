import { GoogleGenAI, ThinkingLevel, Type, type GenerateContentResponse } from '@google/genai';
import {
  NOTICE_CATEGORIES,
  type AcademicSemester,
  type AcademicSubject,
  type DashboardBriefing,
  type ExtractedMarksheetResult,
  type ExtractedNoticeDraft,
  type MateInsightItem,
  type NoticeCategory,
  type PriorityLevel,
  type SavedNotice,
  type StudentProfile,
  type StudentTask,
  type SubjectStatus,
} from '../src/types/pingmate.ts';
import { resolveActionDueDate } from '../src/lib/taskDateMapping.ts';
import { analyzeSubjectPerformance } from '../src/lib/academicComparison.ts';
import {
  analyzeNoticeDeterministic,
  answerNoticeVoiceQuestionDeterministic,
  chatWithMateDeterministic,
  extractMarksheetDeterministic,
  generateAcademicBriefingDeterministic,
  isDemoModeEnabled,
} from './demoAiService.ts';

let cachedClient: GoogleGenAI | null = null;

export type GeminiQuotaCategory =
  | 'rpm'
  | 'tpm'
  | 'daily'
  | 'billing_or_quota'
  | 'rate_limit'
  | 'other';

export const GEMINI_QUOTA_USER_MESSAGE =
  'AI processing is temporarily unavailable because the service has reached its usage limit. Please try again later.';

export class GeminiServiceError extends Error {
  statusCode: number;
  retryable: boolean;
  code: string;
  quotaCategory: GeminiQuotaCategory | null;

  constructor(
    message: string,
    statusCode = 500,
    retryable = true,
    code = 'GEMINI_API_ERROR',
    quotaCategory: GeminiQuotaCategory | null = null,
  ) {
    super(message);
    this.name = 'GeminiServiceError';
    this.statusCode = statusCode;
    this.retryable = retryable;
    this.code = code;
    this.quotaCategory = quotaCategory;
  }
}

function getGeminiClient(): GoogleGenAI {
  if (isDemoModeEnabled()) {
    throw new GeminiServiceError(
      'Gemini API calls are disabled while DEMO_MODE=true.',
      503,
      false,
      'DEMO_MODE_BLOCKED',
      'other',
    );
  }
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new GeminiServiceError(
      'Server Gemini API key is not configured. Please check Settings > Secrets.',
      500,
      false,
      'GEMINI_NOT_CONFIGURED',
      'other',
    );
  }

  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedClient;
}

interface ParsedGeminiErrorSignals {
  status: number | undefined;
  rawMessage: string;
  embeddedJsonText: string;
  quotaMetricsText: string;
  apiStatus: string;
}

function extractGeminiErrorSignals(err: unknown): ParsedGeminiErrorSignals {
  const errObj = err && typeof err === 'object' ? (err as Record<string, unknown>) : {};
  const rawMessage = err instanceof Error ? err.message : String(err ?? 'Unexpected Gemini API error.');
  const directStatus =
    typeof errObj.status === 'number'
      ? errObj.status
      : typeof errObj.statusCode === 'number'
        ? errObj.statusCode
        : undefined;

  let embeddedStatus: number | undefined;
  let apiStatus = '';
  let embeddedJsonText = '';
  const quotaMetrics: string[] = [];

  const collectDetails = (obj: unknown) => {
    if (!obj || typeof obj !== 'object') return;
    const rec = obj as Record<string, unknown>;
    const nestedError =
      rec.error && typeof rec.error === 'object' ? (rec.error as Record<string, unknown>) : rec;
    if (typeof nestedError.code === 'number') embeddedStatus = nestedError.code;
    if (typeof nestedError.status === 'string') apiStatus = nestedError.status;
    if (typeof nestedError.message === 'string') embeddedJsonText += ` ${nestedError.message}`;
    if (Array.isArray(nestedError.details)) {
      for (const detail of nestedError.details) {
        if (!detail || typeof detail !== 'object') continue;
        const d = detail as Record<string, unknown>;
        if (typeof d.reason === 'string') quotaMetrics.push(d.reason);
        if (Array.isArray(d.violations)) {
          for (const v of d.violations) {
            if (!v || typeof v !== 'object') continue;
            const vr = v as Record<string, unknown>;
            if (typeof vr.quotaMetric === 'string') quotaMetrics.push(vr.quotaMetric);
            if (typeof vr.quotaId === 'string') quotaMetrics.push(vr.quotaId);
            if (typeof vr.description === 'string') quotaMetrics.push(vr.description);
          }
        }
      }
    }
  };

  if (errObj.error) collectDetails(errObj.error);
  if (errObj.details) collectDetails({ details: errObj.details });

  const jsonStart = rawMessage.indexOf('{');
  if (jsonStart >= 0) {
    try {
      const parsed = JSON.parse(rawMessage.slice(jsonStart));
      collectDetails(parsed);
    } catch {
      // Message only partially resembled JSON; fall back to rawMessage text
    }
  }

  return {
    status: directStatus ?? embeddedStatus,
    rawMessage,
    embeddedJsonText,
    quotaMetricsText: quotaMetrics.join(' '),
    apiStatus,
  };
}

function detectQuotaCategory(signals: ParsedGeminiErrorSignals): GeminiQuotaCategory | null {
  const combined =
    `${signals.apiStatus} ${signals.quotaMetricsText} ${signals.embeddedJsonText} ${signals.rawMessage}`.toLowerCase();

  const isQuotaOrRateLimit =
    signals.status === 429 ||
    signals.apiStatus.toUpperCase() === 'RESOURCE_EXHAUSTED' ||
    combined.includes('resource_exhausted') ||
    combined.includes('quota') ||
    combined.includes('rate limit') ||
    combined.includes('rate_limit') ||
    combined.includes('too many requests');

  if (!isQuotaOrRateLimit) {
    return null;
  }

  if (
    /requests?perminute|requests_per_minute|\brpm\b|requests per minute/i.test(combined)
  ) {
    return 'rpm';
  }
  if (
    /tokens?perminute|tokens_per_minute|inputtokensperminute|outputtokensperminute|\btpm\b|tokens per minute/i.test(
      combined,
    )
  ) {
    return 'tpm';
  }
  if (
    /requests?perday|per_day|perday|\brpd\b|daily|requests per day/i.test(combined)
  ) {
    return 'daily';
  }
  if (
    /billing|plan and billing|limit:\s*0|insufficient quota|exceeded your current quota|freetier/i.test(
      combined,
    )
  ) {
    return 'billing_or_quota';
  }
  return 'rate_limit';
}

export function isTransientError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  if (err instanceof GeminiServiceError && !err.retryable) return false;
  const signals = extractGeminiErrorSignals(err);
  // Never retry 429 / quota-exceeded requests
  if (detectQuotaCategory(signals) !== null) return false;

  const msg = signals.rawMessage.toLowerCase();
  return (
    signals.status === 500 ||
    signals.status === 502 ||
    signals.status === 503 ||
    signals.status === 504 ||
    msg.includes('timeout') ||
    msg.includes('temporarily') ||
    msg.includes('econnreset')
  );
}

const GEMINI_TIMEOUT_MS = 45_000;

async function withTimeout<T>(promise: Promise<T>, timeoutMs = GEMINI_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new GeminiServiceError(
              'The AI request took too long to respond. Please retry.',
              504,
              true,
              'GEMINI_TIMEOUT',
              'other',
            ),
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function generateWithRetry(
  fn: () => Promise<GenerateContentResponse>,
  maxAttempts = 2,
): Promise<GenerateContentResponse> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await withTimeout(fn());
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts && isTransientError(err)) {
        const delayMs = 600 * Math.pow(2, attempt - 1);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

function parseGeminiJson(rawText: string, emptyMsg: string): Record<string, unknown> {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) {
    throw new GeminiServiceError(emptyMsg, 502, true, 'GEMINI_EMPTY_RESPONSE', 'other');
  }
  try {
    const parsed = JSON.parse(cleaned);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new GeminiServiceError(
        'AI returned an unexpected data format. Please retry.',
        502,
        true,
        'GEMINI_INVALID_FORMAT',
        'other',
      );
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof GeminiServiceError) throw err;
    throw new GeminiServiceError(
      'AI returned an unreadable response while structuring the document. Please retry.',
      502,
      true,
      'GEMINI_UNPARSEABLE_JSON',
      'other',
    );
  }
}

export function classifyGeminiSdkError(
  err: unknown,
  fallbackContext = 'AI processing failed',
): GeminiServiceError {
  if (err instanceof GeminiServiceError) return err;
  const signals = extractGeminiErrorSignals(err);
  const message = signals.rawMessage || 'Unexpected Gemini API error.';
  const status = signals.status;

  const quotaCategory = detectQuotaCategory(signals);
  if (quotaCategory) {
    const codeMap: Record<Exclude<GeminiQuotaCategory, 'other'>, string> = {
      rpm: 'GEMINI_QUOTA_RPM',
      tpm: 'GEMINI_QUOTA_TPM',
      daily: 'GEMINI_QUOTA_DAILY',
      billing_or_quota: 'GEMINI_QUOTA_EXHAUSTED',
      rate_limit: 'GEMINI_RATE_LIMITED',
    };
    const code = quotaCategory === 'other' ? 'GEMINI_RATE_LIMITED' : codeMap[quotaCategory];
    console.info(
      `[PingMate] Gemini quota/rate-limit handled (code=${code}, category=${quotaCategory}, status=${status ?? 'unknown'})`,
    );
    return new GeminiServiceError(
      GEMINI_QUOTA_USER_MESSAGE,
      429,
      false,
      code,
      quotaCategory,
    );
  }

  if (
    status === 400 ||
    message.includes('API_KEY_INVALID') ||
    signals.apiStatus === 'INVALID_ARGUMENT'
  ) {
    return new GeminiServiceError(
      'The uploaded document could not be read by AI. Please verify the file is clear and try again, or enter the details manually.',
      400,
      false,
      'GEMINI_INVALID_REQUEST',
      'other',
    );
  }
  if (
    status === 401 ||
    status === 403 ||
    message.includes('PERMISSION_DENIED') ||
    signals.apiStatus === 'PERMISSION_DENIED'
  ) {
    return new GeminiServiceError(
      'AI service access is currently denied. Please verify server API credentials or enter records manually.',
      403,
      false,
      'GEMINI_AUTH_ERROR',
      'other',
    );
  }
  if (status === 404 || signals.apiStatus === 'NOT_FOUND') {
    return new GeminiServiceError(
      'The configured AI model is unavailable right now. Please try again later or enter records manually.',
      404,
      false,
      'GEMINI_MODEL_NOT_FOUND',
      'other',
    );
  }
  if (status === 503 || signals.apiStatus === 'UNAVAILABLE') {
    return new GeminiServiceError(
      'AI processing is temporarily unavailable due to high demand. Please try again in a moment.',
      503,
      true,
      'GEMINI_SERVICE_UNAVAILABLE',
      'other',
    );
  }
  return new GeminiServiceError(
    `${fallbackContext}. Please retry or enter the details manually.`,
    502,
    true,
    'GEMINI_UPSTREAM_ERROR',
    'other',
  );
}

function mapGeminiSdkError(err: unknown, fallbackContext: string): GeminiServiceError {
  return classifyGeminiSdkError(err, fallbackContext);
}

function sanitizeIsoDate(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : '';
}

function sanitizePriority(raw: unknown): PriorityLevel {
  if (raw === 'High' || raw === 'Medium' || raw === 'Low') return raw;
  return 'unknown';
}

function sanitizeCategory(raw: unknown): NoticeCategory {
  if (typeof raw === 'string') {
    const match = NOTICE_CATEGORIES.find(
      (cat) => cat.toLowerCase() === raw.trim().toLowerCase(),
    );
    if (match) return match;
  }
  return 'General announcements';
}

// ---------------------------------------------------------------------------
// 1. Academic Notice Extraction
// ---------------------------------------------------------------------------

const NOTICE_SYSTEM_INSTRUCTION = `You are PingMate's academic notice intelligence engine for individual students.
Analyze an academic notice (pasted text, PDF, or image) and extract accurate structured information.

STRICT ACCURACY RULES:
1. NEVER invent, guess, or fabricate dates, deadlines, exam times, courses, audiences, or instructions.
2. If subjectOrCourse or targetAudience is not explicitly stated in the notice, set its value to "unknown" and its source to "unknown".
3. Explicitly distinguish EXPLICIT FACTS stated in the document ("explicit") from AI INTERPRETATIONS ("interpreted") or missing info ("unknown"):
   - titleSource: "explicit" if the notice has a clear heading/subject; "interpreted" if synthesized; "unknown" if unreadable.
   - shortSummary: AI summary in 1-3 clear sentences.
   - simplifiedExplanation: Plain-language student-friendly explanation of what this means and why it matters.
   - category: Choose the closest from: "Exams", "Assignments", "Attendance", "Academic instructions", "Events", "Results", "General announcements".
   - importantDates: Extract ONLY dates/deadlines explicitly mentioned in the document. Use isoDateOrEmpty (YYYY-MM-DD) ONLY if a full date is explicitly written or unambiguous from a dated notice; otherwise "". NEVER invent a deadline.
   - primaryDeadline: Return the ISO date (YYYY-MM-DD) ONLY if there is an explicit action, submission, registration, or exam deadline in the document. NEVER use the notice's issued/published date as a deadline, and NEVER invent a deadline if none is explicitly stated (return "").
   - instructions: Step-by-step exam, assignment, project, or administrative instructions found in the notice.
   - requiredActions: Concrete next actions for the student. For each action, set dueDateOrEmpty (YYYY-MM-DD) ONLY if that specific action has an explicit due date, submission deadline, or scheduled exam/event date in the document (e.g. an assignment submission gets the assignment deadline, while an exam ID-card/hall action gets the exam date). NEVER copy another action's deadline or the notice's issued date onto an action. If an action has no identifiable date, set dueDateOrEmpty to "".
   - priority: Assess urgency ("High", "Medium", "Low", or "unknown") and explain your reasoning citing stated facts and noting it is an AI assessment.
   - acknowledgementRequired / acknowledgementText: true only if the notice explicitly asks students to acknowledge, sign, RSVP, or confirm receipt.
   - extractionNotes: Flag any illegible text, clipped scans, or missing/ambiguous information for student review.`;

const NOTICE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    titleSource: { type: Type.STRING, enum: ['explicit', 'interpreted', 'unknown'] },
    category: { type: Type.STRING, enum: NOTICE_CATEGORIES },
    categorySource: { type: Type.STRING, enum: ['explicit', 'interpreted', 'unknown'] },
    shortSummary: { type: Type.STRING },
    simplifiedExplanation: { type: Type.STRING },
    subjectOrCourse: { type: Type.STRING },
    subjectSource: { type: Type.STRING, enum: ['explicit', 'unknown'] },
    targetAudience: { type: Type.STRING },
    audienceSource: { type: Type.STRING, enum: ['explicit', 'unknown'] },
    primaryDeadline: { type: Type.STRING },
    importantDates: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          label: { type: Type.STRING },
          dateText: { type: Type.STRING },
          isoDateOrEmpty: { type: Type.STRING },
          isExplicitlyStated: { type: Type.BOOLEAN },
          verbatimQuote: { type: Type.STRING },
        },
        required: ['label', 'dateText', 'isoDateOrEmpty', 'isExplicitlyStated', 'verbatimQuote'],
      },
    },
    instructions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          text: { type: Type.STRING },
          source: { type: Type.STRING, enum: ['explicit', 'interpreted'] },
        },
        required: ['text', 'source'],
      },
    },
    requiredActions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          text: { type: Type.STRING },
          source: { type: Type.STRING, enum: ['explicit', 'interpreted'] },
          dueDateOrEmpty: { type: Type.STRING },
        },
        required: ['text', 'source', 'dueDateOrEmpty'],
      },
    },
    priority: { type: Type.STRING, enum: ['High', 'Medium', 'Low', 'unknown'] },
    priorityExplanation: { type: Type.STRING },
    acknowledgementRequired: { type: Type.BOOLEAN },
    acknowledgementText: { type: Type.STRING },
    extractionNotes: { type: Type.STRING },
  },
  required: [
    'title',
    'titleSource',
    'category',
    'categorySource',
    'shortSummary',
    'simplifiedExplanation',
    'subjectOrCourse',
    'subjectSource',
    'targetAudience',
    'audienceSource',
    'primaryDeadline',
    'importantDates',
    'instructions',
    'requiredActions',
    'priority',
    'priorityExplanation',
    'acknowledgementRequired',
    'acknowledgementText',
    'extractionNotes',
  ],
};

export async function analyzeNoticeWithGemini(params: {
  mode: 'file' | 'text';
  text?: string;
  fileName?: string;
  mimeType?: 'application/pdf' | 'image/jpeg' | 'image/png';
  base64Data?: string;
  buffer?: Buffer;
  optionalTitle?: string;
  optionalCategory?: string;
  documentId: number | null;
}): Promise<ExtractedNoticeDraft> {
  if (isDemoModeEnabled()) {
    return analyzeNoticeDeterministic(params);
  }
  const ai = getGeminiClient();

  let contents: unknown;
  if (params.mode === 'text') {
    const cleanText = (params.text ?? '').trim();
    contents = `Analyze this academic notice text and extract all structured fields strictly following the rules:\n\n---\n${cleanText}\n---`;
  } else {
    const cleanBase64 = params.buffer
      ? params.buffer.toString('base64')
      : (params.base64Data ?? '').trim().replace(/^data:[^;]+;base64,/, '');
    contents = {
      parts: [
        {
          inlineData: {
            mimeType: params.mimeType!,
            data: cleanBase64,
          },
        },
        {
          text: `Analyze this uploaded academic notice (${params.fileName ?? 'document'}) and extract all structured fields strictly following the rules.`,
        },
      ],
    };
  }

  try {
    const response = await generateWithRetry(() =>
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: contents as string,
        config: {
          systemInstruction: NOTICE_SYSTEM_INSTRUCTION,
          responseMimeType: 'application/json',
          responseSchema: NOTICE_SCHEMA,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      }),
    );

    const parsed = parseGeminiJson(
      response.text ?? '',
      'Gemini returned an empty response. Please retry.',
    );
    const rawDates = Array.isArray(parsed.importantDates) ? parsed.importantDates : [];
    const rawInstructions = Array.isArray(parsed.instructions) ? parsed.instructions : [];
    const rawActions = Array.isArray(parsed.requiredActions) ? parsed.requiredActions : [];

    const importantDates = rawDates
      .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
      .map((d, idx) => ({
        id: `date-${idx + 1}`,
        label: typeof d.label === 'string' && d.label.trim() ? d.label.trim() : 'Mentioned date',
        dateText: typeof d.dateText === 'string' && d.dateText.trim() ? d.dateText.trim() : '',
        isoDateOrEmpty: sanitizeIsoDate(d.isoDateOrEmpty),
        isExplicitlyStated: Boolean(d.isExplicitlyStated),
        verbatimQuote: typeof d.verbatimQuote === 'string' ? d.verbatimQuote.trim() : '',
      }))
      .filter((d) => d.dateText.length > 0);

    const explicitPrimary = sanitizeIsoDate(parsed.primaryDeadline);
    const deadlineKeywords = /deadline|due|submit|submission|last date|closing|registration ends|exam/i;
    const issueKeywords = /issued|published|notice date|circular date|dated/i;
    const inferredExplicitDeadline =
      importantDates.find(
        (d) =>
          d.isoDateOrEmpty &&
          d.isExplicitlyStated &&
          deadlineKeywords.test(d.label) &&
          !issueKeywords.test(d.label),
      )?.isoDateOrEmpty ?? '';
    const primaryDeadline = explicitPrimary || inferredExplicitDeadline;

    const extractedTitle =
      typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : 'unknown';
    const userProvidedTitle = params.optionalTitle?.trim();

    const extractedCategory = sanitizeCategory(parsed.category);
    const userProvidedCategory = params.optionalCategory?.trim();

    return {
      documentId: params.documentId,
      fileName: params.fileName ?? null,
      mimeType: params.mimeType ?? null,
      rawText: params.mode === 'text' ? (params.text ?? '').trim() : '',
      title: userProvidedTitle || extractedTitle,
      category: userProvidedCategory ? sanitizeCategory(userProvidedCategory) : extractedCategory,
      priority: sanitizePriority(parsed.priority),
      priorityExplanation:
        typeof parsed.priorityExplanation === 'string' && parsed.priorityExplanation.trim()
          ? parsed.priorityExplanation.trim()
          : 'No urgency signals were found in the notice.',
      shortSummary:
        typeof parsed.shortSummary === 'string' && parsed.shortSummary.trim()
          ? parsed.shortSummary.trim()
          : 'unknown',
      simplifiedExplanation:
        typeof parsed.simplifiedExplanation === 'string' && parsed.simplifiedExplanation.trim()
          ? parsed.simplifiedExplanation.trim()
          : 'unknown',
      subjectOrCourse:
        typeof parsed.subjectOrCourse === 'string' && parsed.subjectOrCourse.trim()
          ? parsed.subjectOrCourse.trim()
          : 'unknown',
      targetAudience:
        typeof parsed.targetAudience === 'string' && parsed.targetAudience.trim()
          ? parsed.targetAudience.trim()
          : 'unknown',
      importantDates,
      instructions: rawInstructions
        .filter((i): i is Record<string, unknown> => Boolean(i && typeof i === 'object'))
        .map((i, idx) => ({
          id: `inst-${idx + 1}`,
          text: typeof i.text === 'string' ? i.text.trim() : '',
          source: (i.source === 'explicit' ? 'explicit' : 'interpreted') as 'explicit' | 'interpreted',
        }))
        .filter((i) => i.text.length > 0),
      requiredActions: rawActions
        .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
        .map((a, idx) => {
          const text = typeof a.text === 'string' ? a.text.trim() : '';
          const rawActionDue = sanitizeIsoDate(a.dueDateOrEmpty);
          const resolvedDue = resolveActionDueDate(
            { text, dueDateOrEmpty: rawActionDue },
            importantDates,
          );
          return {
            id: `act-${idx + 1}`,
            text,
            source: (a.source === 'explicit' ? 'explicit' : 'interpreted') as
              | 'explicit'
              | 'interpreted',
            dueDateOrEmpty: resolvedDue,
          };
        })
        .filter((a) => a.text.length > 0),
      provenance: {
        titleSource: userProvidedTitle
          ? 'edited'
          : parsed.titleSource === 'explicit' || parsed.titleSource === 'interpreted'
            ? parsed.titleSource
            : 'unknown',
        categorySource: userProvidedCategory
          ? 'edited'
          : parsed.categorySource === 'explicit' || parsed.categorySource === 'interpreted'
            ? parsed.categorySource
            : 'unknown',
        audienceSource: parsed.audienceSource === 'explicit' ? 'explicit' : 'unknown',
        subjectSource: parsed.subjectSource === 'explicit' ? 'explicit' : 'unknown',
        acknowledgementRequired: Boolean(parsed.acknowledgementRequired),
        acknowledgementText:
          typeof parsed.acknowledgementText === 'string' ? parsed.acknowledgementText.trim() : '',
      },
      extractionNotes:
        typeof parsed.extractionNotes === 'string' ? parsed.extractionNotes.trim() : '',
      primaryDeadline,
    };
  } catch (err) {
    throw mapGeminiSdkError(err, 'Failed to analyze notice');
  }
}

// ---------------------------------------------------------------------------
// 2. Marksheet / Report Card AI Extraction
// ---------------------------------------------------------------------------

const MARKSHEET_SYSTEM_INSTRUCTION = `You are PingMate's academic record parser.
Extract academic semester, GPA/CGPA, grading scale, and subject-wise marks, grades, or grade points from an uploaded marksheet, transcript, or report card.

STRICT RULES:
1. NEVER invent marks, grades, grade points, credits, subject names, or GPAs that do not appear in the document.
2. NEVER interpret grade points (e.g., GP 9, 9.0, 3.7, 10) as marksObtained or invent a maxMarks value for grade points! Store explicit grade points strictly in gradePoints, and leave marksObtained and maxMarks as "" when only grades or grade points are present.
3. Preserve the exact recorded grade symbol as printed (e.g., "A+", "O", "B-", "Distinction", "Pass") without converting grades into marks or percentages.
4. If a field is absent or illegible, return "" (empty string) for that field—never guess "0" for missing marks!
5. For each subject, infer a preliminary status ONLY from visible marks, grades, or grade points:
   - "backlog" if explicitly marked F, Fail, Backlog, Absent, or Reappear.
   - "needs_attention" if clearly low performance (e.g., D, C-, < 55%).
   - "strong" if clearly high performance (e.g., A+, A, O, Distinction, >= 80%).
   - "average" otherwise—never downgrade a subject solely because it uses a different grade format.
6. Note any illegible rows, grading scale conventions visible on the document, or uncertainties in extractionNotes so the student can review and fix them.`;

const MARKSHEET_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    semesterName: { type: Type.STRING },
    gpaOrSgpa: { type: Type.STRING },
    overallCgpa: { type: Type.STRING },
    gradingScale: { type: Type.STRING },
    extractionNotes: { type: Type.STRING },
    subjects: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          subjectName: { type: Type.STRING },
          subjectCode: { type: Type.STRING },
          marksObtained: { type: Type.STRING },
          maxMarks: { type: Type.STRING },
          grade: { type: Type.STRING },
          gradePoints: { type: Type.STRING },
          credits: { type: Type.STRING },
          status: {
            type: Type.STRING,
            enum: ['strong', 'average', 'needs_attention', 'backlog'],
          },
        },
        required: [
          'subjectName',
          'subjectCode',
          'marksObtained',
          'maxMarks',
          'grade',
          'gradePoints',
          'credits',
          'status',
        ],
      },
    },
  },
  required: [
    'semesterName',
    'gpaOrSgpa',
    'overallCgpa',
    'gradingScale',
    'extractionNotes',
    'subjects',
  ],
};

function sanitizeSubjectStatus(raw: unknown): SubjectStatus {
  if (raw === 'strong' || raw === 'average' || raw === 'needs_attention' || raw === 'backlog') {
    return raw;
  }
  return 'average';
}

export async function extractMarksheetWithGemini(params: {
  mimeType: 'application/pdf' | 'image/jpeg' | 'image/png';
  base64Data?: string;
  buffer?: Buffer;
  fileName: string;
  documentId: number | null;
}): Promise<ExtractedMarksheetResult> {
  if (isDemoModeEnabled()) {
    return extractMarksheetDeterministic({
      documentId: params.documentId,
      fileName: params.fileName,
    });
  }
  const ai = getGeminiClient();
  const cleanBase64 = params.buffer
    ? params.buffer.toString('base64')
    : (params.base64Data ?? '').trim().replace(/^data:[^;]+;base64,/, '');

  try {
    const response = await generateWithRetry(() =>
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: {
          parts: [
            { inlineData: { mimeType: params.mimeType, data: cleanBase64 } },
            {
              text: `Extract the student's semester, GPA/CGPA, grading scale, and subject-wise marks, grades, and grade points from this marksheet (${params.fileName}). Store grade points in gradePoints—never treat grade points as marks—and leave missing fields blank rather than inventing values.`,
            },
          ],
        },
        config: {
          systemInstruction: MARKSHEET_SYSTEM_INSTRUCTION,
          responseMimeType: 'application/json',
          responseSchema: MARKSHEET_SCHEMA,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      }),
    );

    const parsed = parseGeminiJson(
      response.text ?? '',
      'Gemini returned an empty marksheet extraction.',
    );
    const rawSubjects = Array.isArray(parsed.subjects) ? parsed.subjects : [];

    return {
      documentId: params.documentId,
      semesterName: typeof parsed.semesterName === 'string' ? parsed.semesterName.trim() : '',
      gpaOrSgpa: typeof parsed.gpaOrSgpa === 'string' ? parsed.gpaOrSgpa.trim() : '',
      overallCgpa: typeof parsed.overallCgpa === 'string' ? parsed.overallCgpa.trim() : '',
      gradingScale: typeof parsed.gradingScale === 'string' ? parsed.gradingScale.trim() : '',
      extractionNotes:
        typeof parsed.extractionNotes === 'string' ? parsed.extractionNotes.trim() : '',
      subjects: rawSubjects
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
        .map((s, idx) => ({
          id: `subj-${idx + 1}`,
          subjectName: typeof s.subjectName === 'string' ? s.subjectName.trim() : '',
          subjectCode: typeof s.subjectCode === 'string' ? s.subjectCode.trim() : '',
          marksObtained: typeof s.marksObtained === 'string' ? s.marksObtained.trim() : '',
          maxMarks: typeof s.maxMarks === 'string' ? s.maxMarks.trim() : '',
          grade: typeof s.grade === 'string' ? s.grade.trim() : '',
          gradePoints: typeof s.gradePoints === 'string' ? s.gradePoints.trim() : '',
          credits: typeof s.credits === 'string' ? s.credits.trim() : '',
          status: sanitizeSubjectStatus(s.status),
        }))
        .filter((s) => s.subjectName.length > 0),
    };
  } catch (err) {
    throw mapGeminiSdkError(err, 'Failed to extract marksheet');
  }
}

// ---------------------------------------------------------------------------
// 3. Personalized Academic Briefing & Evidence-Based Insights
// ---------------------------------------------------------------------------

export function buildStudentContextSummary(params: {
  profile: StudentProfile;
  semesters: AcademicSemester[];
  subjects: AcademicSubject[];
  notices: SavedNotice[];
  tasks: StudentTask[];
}): string {
  const { profile, semesters, subjects, notices, tasks } = params;
  const openTasks = tasks.filter((t) => !t.completed);
  const completedTasks = tasks.filter((t) => t.completed);
  const comparison = analyzeSubjectPerformance(subjects, profile.gradingScale);
  const marksById = new Map(comparison.marksEntries.map((m) => [m.subjectId, m]));
  const gradeById = new Map(comparison.gradeEntries.map((g) => [g.subjectId, g]));

  return JSON.stringify(
    {
      todayIso: new Date().toISOString().slice(0, 10),
      student: {
        name: profile.fullName || 'Student',
        institution: profile.institution || 'Not set',
        degree: profile.degree || 'Not set',
        department: profile.department || 'Not set',
        academicYear: profile.academicYear || 'Not set',
        currentSemester: profile.currentSemester || 'Not set',
        currentCgpa: profile.currentCgpa || 'Not recorded',
        targetCgpa: profile.targetCgpa || 'Not set',
        gradingScale: profile.gradingScale || 'unknown',
        backlogs: profile.backlogs || 'None listed',
        improvementAreas: profile.improvementAreas || 'Not set',
      },
      studentDeclaredProfile: {
        note: 'Self-declared by the student during profile/onboarding setup; distinguish from verified academic records below.',
        declaredStrongestSubjects: profile.strongestSubjects,
        declaredWeakestSubjects: profile.weakestSubjects,
        declaredStruggleSubjects: profile.struggleSubjects,
      },
      recordedAcademicResults: {
        semesters: semesters.map((s) => ({
          semesterName: s.semesterName,
          gpa: s.gpa || 'Not recorded',
        })),
        subjectComparisonSummary: {
          mode: comparison.mode,
          marksBasedCount: comparison.marksEntries.length,
          gradeBasedCount: comparison.gradeEntries.length,
          ungradedCount: comparison.ungradedSubjects.length,
          gradingScaleKnown: comparison.scaleInfo.isKnown,
          marksBasedSubjects: comparison.marksEntries.map((m) => ({
            subjectName: m.subjectName,
            semester: m.semesterLabel || 'General',
            marksObtained: m.marksObtained,
            maxMarks: m.maxMarks,
            percentage: m.percentage,
            retainedGrade: m.retainedGrade || 'Not recorded',
            retainedGradePoints: m.retainedGradePoints || 'Not recorded',
            status: m.status,
          })),
          gradeBasedSubjects: comparison.gradeEntries.map((g) => ({
            subjectName: g.subjectName,
            semester: g.semesterLabel || 'General',
            recordedGrade: g.recordedGrade || 'Not recorded',
            recordedGradePoints: g.recordedGradePoints || 'Not recorded',
            comparablePoints: g.comparablePoints,
            status: g.status,
          })),
        },
        subjects: subjects.map((s) => {
          const marksEntry = marksById.get(s.id);
          const gradeEntry = gradeById.get(s.id);
          return {
            semesterLabel: s.semesterLabel || 'General',
            subjectName: s.subjectName,
            subjectCode: s.subjectCode,
            measurementType: marksEntry ? 'marks' : gradeEntry ? 'grade' : 'ungraded',
            marksObtained: s.marksObtained || 'Not recorded',
            maxMarks: s.maxMarks || 'Not recorded',
            percentage: marksEntry ? marksEntry.percentage : null,
            grade: s.grade || 'Not recorded',
            gradePoints: s.gradePoints || 'Not recorded',
            status: s.status,
          };
        }),
      },
      notices: notices
        .filter((n) => !n.isArchived)
        .slice(0, 20)
        .map((n) => ({
          id: n.id,
          title: n.title,
          category: n.category,
          priority: n.priority === 'unknown' ? 'Not specified' : n.priority,
          primaryDeadline: n.primaryDeadline || 'Not specified',
          importantDates: (n.importantDatesJson ?? []).map((d) => ({
            label: d.label,
            dateText: d.dateText,
            isoDate: d.isoDateOrEmpty || 'Not specified',
          })),
          acknowledged: n.acknowledged,
          summary: n.shortSummary,
          subjectOrCourse:
            !n.subjectOrCourse || n.subjectOrCourse === 'unknown' ? 'Not specified' : n.subjectOrCourse,
          targetAudience:
            !n.targetAudience || n.targetAudience === 'unknown' ? 'Not specified' : n.targetAudience,
          instructions: (n.instructionsJson ?? []).map((i) => i.text),
          requiredActions: (n.requiredActionsJson ?? []).map((a) => a.text),
        })),
      openTasks: openTasks.slice(0, 25).map((t) => ({
        id: t.id,
        title: t.title,
        category: t.category,
        priority: t.priority === 'unknown' ? 'Not specified' : t.priority,
        dueDate: t.dueDate || 'Not specified',
        sourceType: t.sourceType,
      })),
      completedTaskCount: completedTasks.length,
    },
    null,
    2,
  );
}

const BRIEFING_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    summary: { type: Type.STRING },
    preparationPriorities: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    insights: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          observation: { type: Type.STRING },
          evidenceBasis: { type: Type.STRING },
          kind: {
            type: Type.STRING,
            enum: ['attention', 'priority', 'improvement', 'deadline'],
          },
        },
        required: ['title', 'observation', 'evidenceBasis', 'kind'],
      },
    },
  },
  required: ['summary', 'preparationPriorities', 'insights'],
};

export async function generateAcademicBriefing(params: {
  profile: StudentProfile;
  semesters: AcademicSemester[];
  subjects: AcademicSubject[];
  notices: SavedNotice[];
  tasks: StudentTask[];
}): Promise<DashboardBriefing> {
  if (isDemoModeEnabled()) {
    return generateAcademicBriefingDeterministic(params);
  }
  const ai = getGeminiClient();
  const contextJson = buildStudentContextSummary(params);

  try {
    const response = await generateWithRetry(() =>
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Generate a calm, concise academic briefing and evidence-based Mate insights for this student based ONLY on their verified saved data below:\n\n${contextJson}`,
        config: {
          systemInstruction: `You are Mate, PingMate's calm academic companion.
Rules:
- Ground every single sentence in the student's actual JSON data provided.
- NEVER invent grades, grade points, marks, percentages, exams, deadlines, or notices.
- Identify strong and weak subjects strictly from the recorded academic evidence (percentages for marks-based subjects, or exact recorded grades/grade points/statuses for grade-based subjects).
- When explaining grade-based subjects, cite the exact recorded grade and/or grade points—NEVER fabricate percentage equivalents or place grades and percentages on the same numerical scale.
- Explicitly distinguish student-declared strengths/weaknesses (studentDeclaredProfile) from verified/recorded academic results (recordedAcademicResults).
- NEVER declare a subject weak solely because it uses a different grade format (e.g., letter grades vs. marks, "O", "Pass", "HD") or has missing marks when a grade is recorded.
- When there is insufficient information to compare subjects (e.g., ungraded subjects, unknown grading scale with incomparable symbols, or fewer than two comparable records), clearly explain what is missing instead of guessing.
- If the student has no notices, tasks, or academic records yet, clearly state what is missing and suggest one practical next step (e.g., uploading a notice or adding semester records).
- Keep tone calm, supportive, concise, and practical—avoid hype or generic cheerleading.
- Each insight must explicitly explain its evidenceBasis (which notice, task, recorded result, or student-declared profile field supports it).`,
          responseMimeType: 'application/json',
          responseSchema: BRIEFING_SCHEMA,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      }),
    );

    const parsed = parseGeminiJson(response.text ?? '', 'AI returned an empty briefing response.');
    const rawPriorities = Array.isArray(parsed.preparationPriorities)
      ? parsed.preparationPriorities
      : [];
    const rawInsights = Array.isArray(parsed.insights) ? parsed.insights : [];

    return {
      summary:
        typeof parsed.summary === 'string' && parsed.summary.trim()
          ? parsed.summary.trim()
          : 'No academic updates recorded yet.',
      preparationPriorities: rawPriorities
        .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        .slice(0, 4),
      insights: rawInsights
        .filter((i): i is Record<string, unknown> => Boolean(i && typeof i === 'object'))
        .map((i): MateInsightItem => ({
          title: typeof i.title === 'string' ? i.title.trim() : 'Academic observation',
          observation: typeof i.observation === 'string' ? i.observation.trim() : '',
          evidenceBasis: typeof i.evidenceBasis === 'string' ? i.evidenceBasis.trim() : '',
          kind:
            i.kind === 'attention' ||
            i.kind === 'priority' ||
            i.kind === 'improvement' ||
            i.kind === 'deadline'
              ? i.kind
              : 'priority',
        }))
        .filter((i) => i.observation.length > 0)
        .slice(0, 4),
    };
  } catch (err) {
    throw mapGeminiSdkError(err, 'Failed to generate academic briefing');
  }
}

// ---------------------------------------------------------------------------
// 4. Mate AI Companion Chat
// ---------------------------------------------------------------------------

export async function chatWithMateGemini(params: {
  question: string;
  history: { role: 'user' | 'assistant'; content: string }[];
  profile: StudentProfile;
  semesters: AcademicSemester[];
  subjects: AcademicSubject[];
  notices: SavedNotice[];
  tasks: StudentTask[];
}): Promise<string> {
  if (isDemoModeEnabled()) {
    return chatWithMateDeterministic(params);
  }
  const ai = getGeminiClient();
  const contextJson = buildStudentContextSummary(params);

  const recentHistory = params.history
    .slice(-12)
    .map((m) => `${m.role === 'user' ? 'Student' : 'Mate'}: ${m.content}`)
    .join('\n');

  try {
    const response = await generateWithRetry(() =>
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Student's authorized academic data:\n${contextJson}\n\nRecent conversation:\n${recentHistory || '(New conversation)'}\n\nStudent question: ${params.question}`,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          systemInstruction: `You are Mate, PingMate's private AI academic companion for a single student.
Personality: friendly, intelligent, supportive, calm, clear, and concise. Avoid excessive enthusiasm or generic motivational cliches.

SAFEGUARDS (STRICT):
1. Use ONLY the student's authorized data provided in the JSON above.
2. NEVER fabricate CGPA, grades, grade points, marks, percentage conversions, deadlines, academic history, or notice contents.
3. NEVER claim to have read or analyzed documents that are not in the student's saved records.
4. Distinguish student-declared strengths/weaknesses (studentDeclaredProfile) from recorded academic results (recordedAcademicResults).
5. Explain grade-based performance using the student's exact recorded grades or grade points—never convert letter grades into percentages, never treat grade points as marks, and never label a subject weak solely because it uses a different grading format.
6. When information is missing, ungraded, or insufficient for comparison (or gradingScale is unknown), explicitly tell the student what is missing instead of guessing.
7. Clearly distinguish stated facts from your recommendations.
8. Format your reply using clean, readable Markdown (short headings, bullet points, and bold text where helpful).`,
        },
      }),
    );

    const reply = (response.text ?? '').trim();
    if (!reply) {
      throw new GeminiServiceError('Mate did not return a response. Please try again.', 502, true);
    }
    return reply;
  } catch (err) {
    throw mapGeminiSdkError(err, 'Mate could not answer right now');
  }
}

// ---------------------------------------------------------------------------
// 5. Mate Voice: Notice-Scoped Question Answering
// ---------------------------------------------------------------------------

const VOICE_QA_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    answer: { type: Type.STRING },
    grounded: { type: Type.BOOLEAN },
    isOnTopic: { type: Type.BOOLEAN },
  },
  required: ['answer', 'grounded', 'isOnTopic'],
};

export async function answerNoticeVoiceQuestionWithGemini(params: {
  notice: SavedNotice;
  studentName: string;
  question: string;
  history?: { role: 'student' | 'assistant'; content: string }[];
}): Promise<{ answer: string; grounded: boolean; isOnTopic: boolean }> {
  if (isDemoModeEnabled()) {
    return answerNoticeVoiceQuestionDeterministic({
      notice: params.notice,
      studentName: params.studentName,
      question: params.question,
    });
  }
  const ai = getGeminiClient();
  const cleanQuestion = params.question.trim();
  if (!cleanQuestion) {
    return {
      answer: 'Could you please repeat your question about this notice?',
      grounded: true,
      isOnTopic: true,
    };
  }

  const verifiedNoticePayload = JSON.stringify(
    {
      studentFirstName: (params.studentName || 'Student').trim().split(/\s+/)[0],
      noticeTitle: params.notice.title,
      category: params.notice.category,
      subjectOrCourse:
        !params.notice.subjectOrCourse || params.notice.subjectOrCourse === 'unknown'
          ? 'Not specified'
          : params.notice.subjectOrCourse,
      targetAudience:
        !params.notice.targetAudience || params.notice.targetAudience === 'unknown'
          ? 'Not specified'
          : params.notice.targetAudience,
      primaryDeadline: params.notice.primaryDeadline || 'Not specified',
      shortSummary: params.notice.shortSummary || 'Not specified',
      simplifiedExplanation: params.notice.simplifiedExplanation || 'Not specified',
      importantDates: (params.notice.importantDatesJson ?? []).map((d) => ({
        label: d.label,
        dateText: d.dateText,
        isoDate: d.isoDateOrEmpty || 'Not specified',
      })),
      instructions: (params.notice.instructionsJson ?? []).map((i) => i.text),
      requiredActions: (params.notice.requiredActionsJson ?? []).map((a) => ({
        text: a.text,
        dueDate: a.dueDateOrEmpty || 'Not specified',
      })),
      rawTextExcerpt: (params.notice.rawText || '').slice(0, 2500),
    },
    null,
    2,
  );

  const recentTurns = (params.history ?? [])
    .slice(-6)
    .map((m) => `${m.role === 'student' ? 'Student' : 'Mate Voice'}: ${m.content}`)
    .join('\n');

  try {
    const response = await generateWithRetry(() =>
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `VERIFIED NOTICE RECORD:\n${verifiedNoticePayload}\n\nRECENT CALL TURNS:\n${recentTurns || '(Start of call)'}\n\nSTUDENT SPOKEN UTTERANCE:\n${cleanQuestion}`,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: VOICE_QA_SCHEMA,
          systemInstruction: `You are Mate Voice, PingMate's AI voice assistant calling a student to explain ONE specific academic notice.

STRICT GROUNDING & VOICE RULES:
1. Answer ONLY using facts explicitly present in the VERIFIED NOTICE RECORD above.
2. NEVER invent dates, room numbers, exam rules, marks, fees, links, phone numbers, or other notices.
3. If the student asks a detail about this notice that is NOT stated in the record (e.g., venue, syllabus, fee, contact email when absent), set grounded: true, isOnTopic: true, and state clearly and calmly: "This notice does not specify that detail."
4. If the student asks about unrelated topics (other subjects not in this notice, personal CGPA/grades, general knowledge, weather, coding homework, or unrelated notices), set grounded: false, isOnTopic: false, and politely refuse: "I can only answer questions about this specific notice (${params.notice.title}). You can ask Mate AI inside PingMate for broader questions."
5. If the student asks you to repeat or simplify the notice, summarize its verified purpose, dates/deadlines, and instructions in 2-4 concise spoken sentences.
6. Keep answers natural, polite, and concise for spoken phone delivery (no markdown bullets or asterisks).`,
        },
      }),
    );

    const parsed = parseGeminiJson(
      response.text ?? '',
      'AI returned an empty voice answer.',
    );

    const answer =
      typeof parsed.answer === 'string' && parsed.answer.trim()
        ? parsed.answer.trim()
        : 'This notice does not specify that detail.';
    return {
      answer,
      grounded: typeof parsed.grounded === 'boolean' ? parsed.grounded : true,
      isOnTopic: typeof parsed.isOnTopic === 'boolean' ? parsed.isOnTopic : true,
    };
  } catch (err) {
    throw mapGeminiSdkError(err, 'Mate Voice could not answer that question right now');
  }
}

