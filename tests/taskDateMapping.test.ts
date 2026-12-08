/// <reference types="node" />
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTaskDraftsFromNotice,
  extractExplicitDatesFromText,
  resolveActionDueDate,
} from '../src/lib/taskDateMapping.ts';
import type { NoticeDateItem } from '../src/types/pingmate.ts';

const MULTI_DATE_ITEMS: NoticeDateItem[] = [
  {
    id: 'date-0',
    label: 'Notice Issued',
    dateText: '01 December 2026',
    isoDateOrEmpty: '2026-12-01',
    isExplicitlyStated: true,
    verbatimQuote: 'Issued on 01 December 2026',
  },
  {
    id: 'date-1',
    label: 'Assignment submission deadline',
    dateText: '12 December 2026',
    isoDateOrEmpty: '2026-12-12',
    isExplicitlyStated: true,
    verbatimQuote: 'Students must submit their assignment by 12 December 2026.',
  },
  {
    id: 'date-2',
    label: 'Internal Assessment Examination start date',
    dateText: '15 December 2026',
    isoDateOrEmpty: '2026-12-15',
    isExplicitlyStated: true,
    verbatimQuote: 'Internal assessment examination begins on 15 December 2026.',
  },
];

test('maps multi-date actions to their own explicit dates instead of copying primaryDeadline', () => {
  const drafts = buildTaskDraftsFromNotice({
    title: 'Internal Assessment Notice',
    shortSummary: 'Assignment deadline and internal assessment examination schedule.',
    primaryDeadline: '2026-12-12',
    importantDates: MULTI_DATE_ITEMS,
    requiredActions: [
      {
        id: 'act-1',
        text: 'Complete and submit assignments before 12 December 2026',
        source: 'explicit',
        dueDateOrEmpty: '2026-12-12',
      },
      {
        id: 'act-2',
        text: 'Bring your college ID card to the examination hall for the Internal Assessment Examination starting 15 December 2026',
        source: 'explicit',
        // Simulate legacy/buggy payload where AI omitted or copied primaryDeadline
        dueDateOrEmpty: '2026-12-12',
      },
    ],
  });

  assert.equal(drafts.length, 2);
  assert.equal(
    drafts[0].title,
    'Complete and submit assignments before 12 December 2026',
  );
  assert.equal(drafts[0].dueDate, '2026-12-12');

  assert.equal(
    drafts[1].title,
    'Bring your college ID card to the examination hall for the Internal Assessment Examination starting 15 December 2026',
  );
  assert.equal(drafts[1].dueDate, '2026-12-15');
});

test('semantically associates dateless exam action with the examination date rather than primaryDeadline', () => {
  const dueDate = resolveActionDueDate(
    {
      text: 'Bring your college ID card to the examination hall',
      dueDateOrEmpty: '',
    },
    MULTI_DATE_ITEMS,
  );

  assert.equal(dueDate, '2026-12-15');
});

test('leaves due date empty when an action has no identifiable date in a multi-date notice', () => {
  const drafts = buildTaskDraftsFromNotice({
    title: 'Internal Assessment Notice',
    shortSummary: 'Assignment deadline and internal assessment examination schedule.',
    primaryDeadline: '2026-12-12',
    importantDates: MULTI_DATE_ITEMS,
    requiredActions: [
      {
        id: 'act-1',
        text: 'Complete and submit assignments before 12 December 2026',
        source: 'explicit',
      },
      {
        id: 'act-2',
        text: 'Keep checking the department notice board for seating updates',
        source: 'interpreted',
        dueDateOrEmpty: '',
      },
    ],
  });

  assert.equal(drafts[0].dueDate, '2026-12-12');
  assert.equal(drafts[1].dueDate, '');
});

test('ignores notice issue dates when extracting explicit action dates', () => {
  const dueDate = resolveActionDueDate(
    {
      text: 'Read the circular issued on 01 December 2026 carefully',
      dueDateOrEmpty: '2026-12-01',
    },
    MULTI_DATE_ITEMS,
  );

  assert.equal(dueDate, '');
  assert.deepEqual(
    extractExplicitDatesFromText(
      'Submit before 12 December 2026; exam starts December 15, 2026',
      MULTI_DATE_ITEMS,
    ),
    ['2026-12-12', '2026-12-15'],
  );
});

test('fallback review task leaves due date empty when multiple competing dates exist without actions', () => {
  const multiDateFallback = buildTaskDraftsFromNotice({
    title: 'Internal Assessment Notice',
    shortSummary: 'Multiple important dates listed.',
    primaryDeadline: '2026-12-12',
    importantDates: MULTI_DATE_ITEMS,
    requiredActions: [],
  });
  assert.equal(multiDateFallback[0].dueDate, '');

  const singleDateFallback = buildTaskDraftsFromNotice({
    title: 'Single Deadline Notice',
    shortSummary: 'One assignment deadline.',
    primaryDeadline: '2026-12-12',
    importantDates: MULTI_DATE_ITEMS.slice(0, 2),
    requiredActions: [],
  });
  assert.equal(singleDateFallback[0].dueDate, '2026-12-12');
});
