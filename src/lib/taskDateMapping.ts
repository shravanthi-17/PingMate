import type {
  ExtractedNoticeDraft,
  NoticeDateItem,
  NoticeListItem,
} from '../types/pingmate';

export interface GeneratedTaskDraft {
  id: string;
  title: string;
  description: string;
  dueDate: string;
}

const MONTH_MAP: Record<string, number> = {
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

const ISSUE_DATE_LABEL_RE = /\b(issued|published|notice date|circular date|dated on)\b/i;

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'your',
  'from',
  'that',
  'this',
  'must',
  'have',
  'will',
  'been',
  'into',
  'onto',
  'before',
  'after',
  'starting',
  'begins',
  'begin',
  'date',
  'dates',
  'notice',
  'student',
  'students',
  'all',
  'are',
  'please',
  'complete',
  'bring',
  'their',
]);

export function sanitizeIsoDateString(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return '';
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return '';
  }
  return trimmed;
}

function toIsoDate(year: number, month: number, day: number): string {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return '';
  }
  const candidate = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return sanitizeIsoDateString(candidate);
}

function normalizeToken(raw: string): string {
  const t = raw.toLowerCase();
  if (t.startsWith('exam')) return 'exam';
  if (t.startsWith('assign')) return 'assignment';
  if (t.startsWith('submi')) return 'submit';
  if (t.startsWith('regist')) return 'register';
  if (t.startsWith('assess')) return 'assessment';
  if (t.startsWith('present')) return 'presentation';
  if (t.startsWith('attend')) return 'attendance';
  if (t.startsWith('pay') || t === 'fees' || t === 'fee') return 'fee';
  if (t.endsWith('s') && t.length > 4) return t.slice(0, -1);
  return t;
}

function tokenizeMeaningful(text: string): Set<string> {
  const words = text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
  const out = new Set<string>();
  for (const w of words) {
    if (STOP_WORDS.has(w)) continue;
    out.add(normalizeToken(w));
  }
  return out;
}

export function extractExplicitDatesFromText(
  text: string,
  importantDates: NoticeDateItem[] = [],
): string[] {
  const found: string[] = [];
  const pushUnique = (iso: string) => {
    const clean = sanitizeIsoDateString(iso);
    if (clean && !found.includes(clean)) {
      found.push(clean);
    }
  };

  const lowerText = text.toLowerCase();

  // 1. Direct match against extracted importantDates (skips notice issue dates)
  for (const item of importantDates) {
    const iso = sanitizeIsoDateString(item.isoDateOrEmpty);
    if (!iso) continue;
    if (ISSUE_DATE_LABEL_RE.test(item.label)) continue;
    const dateText = (item.dateText ?? '').trim().toLowerCase();
    if ((dateText && lowerText.includes(dateText)) || lowerText.includes(iso)) {
      pushUnique(iso);
    }
  }

  // 2. ISO YYYY-MM-DD
  for (const match of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    pushUnique(toIsoDate(Number(match[1]), Number(match[2]), Number(match[3])));
  }

  // 3. DD Month YYYY (e.g., "12 December 2026", "15th Dec, 2026", "15-Dec-2026")
  const monthNamesPattern = Object.keys(MONTH_MAP).join('|');
  const dmyRe = new RegExp(
    `\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s,-]+(${monthNamesPattern})[\\s,.-]+(\\d{4})\\b`,
    'gi',
  );
  for (const match of text.matchAll(dmyRe)) {
    const day = Number(match[1]);
    const month = MONTH_MAP[match[2].toLowerCase()];
    const year = Number(match[3]);
    if (month) pushUnique(toIsoDate(year, month, day));
  }

  // 4. Month DD YYYY (e.g., "December 12, 2026", "Dec 15th 2026")
  const mdyRe = new RegExp(
    `\\b(${monthNamesPattern})[\\s.-]+(\\d{1,2})(?:st|nd|rd|th)?[\\s,]+(\\d{4})\\b`,
    'gi',
  );
  for (const match of text.matchAll(mdyRe)) {
    const month = MONTH_MAP[match[1].toLowerCase()];
    const day = Number(match[2]);
    const year = Number(match[3]);
    if (month) pushUnique(toIsoDate(year, month, day));
  }

  return found;
}

function findSemanticDateMatch(
  actionText: string,
  importantDates: NoticeDateItem[],
): { isoDate: string; score: number } | null {
  const actionTokens = tokenizeMeaningful(actionText);
  if (actionTokens.size === 0) return null;

  const candidates = importantDates.filter((item) => {
    const iso = sanitizeIsoDateString(item.isoDateOrEmpty);
    return Boolean(iso) && !ISSUE_DATE_LABEL_RE.test(item.label || '');
  });
  if (candidates.length === 0) return null;

  const scored: Array<{ iso: string; score: number }> = [];
  for (const item of candidates) {
    const contextText = `${item.label ?? ''} ${item.verbatimQuote ?? ''}`;
    const dateTokens = tokenizeMeaningful(contextText);
    let overlap = 0;
    for (const tok of actionTokens) {
      if (dateTokens.has(tok)) overlap++;
    }
    if (overlap > 0) {
      scored.push({ iso: sanitizeIsoDateString(item.isoDateOrEmpty), score: overlap });
    }
  }

  if (scored.length === 0) return null;
  scored.sort((a, b) => b.score - a.score);

  const top = scored[0];
  const tiedDistinctDates = new Set(
    scored.filter((s) => s.score === top.score).map((s) => s.iso),
  );
  if (tiedDistinctDates.size === 1) {
    return { isoDate: top.iso, score: top.score };
  }
  return null;
}

/**
 * Resolves the due date for an individual action item without blindly copying
 * primaryDeadline onto unrelated actions.
 *
 * Precedence:
 * 1. Explicit date mentioned directly in the action's text (e.g. "15 December 2026").
 * 2. Unambiguous keyword match against non-issue importantDates entries (when action text
 *    doesn't mention a date, or when AI's dueDateOrEmpty disagrees with the matched event).
 * 3. Explicit dueDateOrEmpty returned by Gemini for this specific action (excluding issue dates).
 * 4. Otherwise "" (unspecified).
 */
export function resolveActionDueDate(
  action: Pick<NoticeListItem, 'text' | 'dueDateOrEmpty'>,
  importantDates: NoticeDateItem[] = [],
): string {
  const text = (action.text ?? '').trim();
  const issueDates = new Set(
    importantDates
      .filter((d) => ISSUE_DATE_LABEL_RE.test(d.label || ''))
      .map((d) => sanitizeIsoDateString(d.isoDateOrEmpty))
      .filter(Boolean),
  );

  // 1. Explicit date inside the action text itself
  if (text) {
    const explicitInAction = extractExplicitDatesFromText(text, importantDates).filter(
      (iso) => !issueDates.has(iso),
    );
    if (explicitInAction.length === 1) {
      return explicitInAction[0];
    }
    if (explicitInAction.length > 1) {
      // If multiple dates appear in a single action string, prefer semantic match among them
      const semanticAmongExplicit = findSemanticDateMatch(
        text,
        importantDates.filter((d) => explicitInAction.includes(sanitizeIsoDateString(d.isoDateOrEmpty))),
      );
      return semanticAmongExplicit?.isoDate ?? explicitInAction[0];
    }
  }

  // 2. Semantic match with an extracted importantDates entry
  const semanticMatch = text ? findSemanticDateMatch(text, importantDates) : null;
  const aiDueDate = sanitizeIsoDateString(action.dueDateOrEmpty);

  if (semanticMatch && (!aiDueDate || aiDueDate !== semanticMatch.isoDate)) {
    return semanticMatch.isoDate;
  }

  // 3. Explicit due date mapped by AI for this specific action (if not an issue date)
  if (aiDueDate && !issueDates.has(aiDueDate)) {
    return aiDueDate;
  }

  if (semanticMatch) {
    return semanticMatch.isoDate;
  }

  // 4. Never invent or blindly copy primaryDeadline when no date applies to this action
  return '';
}

export function buildTaskDraftsFromNotice(
  draft: Pick<
    ExtractedNoticeDraft,
    'title' | 'shortSummary' | 'importantDates' | 'requiredActions' | 'primaryDeadline'
  >,
): GeneratedTaskDraft[] {
  const actions = Array.isArray(draft.requiredActions)
    ? draft.requiredActions.filter((a) => typeof a?.text === 'string' && a.text.trim().length > 0)
    : [];

  const cleanSummary =
    typeof draft.shortSummary === 'string' &&
    draft.shortSummary.trim() &&
    draft.shortSummary.trim().toLowerCase() !== 'unknown'
      ? draft.shortSummary.trim()
      : '';

  const importantDates = Array.isArray(draft.importantDates) ? draft.importantDates : [];

  if (actions.length > 0) {
    return actions.map((action, idx) => ({
      id: `task-draft-${idx + 1}`,
      title: action.text.trim(),
      description: cleanSummary,
      dueDate: resolveActionDueDate(action, importantDates),
    }));
  }

  // If the notice yielded no separate actions, only inherit primaryDeadline when
  // there are no multiple competing non-issue dates.
  const nonIssueIsoDates = new Set(
    importantDates
      .filter((d) => !ISSUE_DATE_LABEL_RE.test(d.label || ''))
      .map((d) => sanitizeIsoDateString(d.isoDateOrEmpty))
      .filter(Boolean),
  );
  const cleanPrimary = sanitizeIsoDateString(draft.primaryDeadline);
  const fallbackDate = nonIssueIsoDates.size <= 1 ? cleanPrimary : '';

  return [
    {
      id: 'task-draft-1',
      title: `Review notice: ${draft.title || 'Untitled notice'}`,
      description: cleanSummary,
      dueDate: fallbackDate,
    },
  ];
}
