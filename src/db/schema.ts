import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const students = pgTable('students', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  fullName: text('full_name').notNull().default(''),
  institution: text('institution').notNull().default(''),
  degree: text('degree').notNull().default(''),
  department: text('department').notNull().default(''),
  academicYear: text('academic_year').notNull().default(''),
  currentSemester: text('current_semester').notNull().default(''),
  section: text('section').notNull().default(''),
  currentCgpa: text('current_cgpa').notNull().default(''),
  targetCgpa: text('target_cgpa').notNull().default(''),
  gradingScale: text('grading_scale').notNull().default('10.0'),
  strongestSubjects: jsonb('strongest_subjects').$type<string[]>().notNull().default([]),
  weakestSubjects: jsonb('weakest_subjects').$type<string[]>().notNull().default([]),
  struggleSubjects: jsonb('struggle_subjects').$type<string[]>().notNull().default([]),
  backlogs: text('backlogs').notNull().default(''),
  improvementAreas: text('improvement_areas').notNull().default(''),
  onboardingCompleted: boolean('onboarding_completed').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const academicSemesters = pgTable('academic_semesters', {
  id: serial('id').primaryKey(),
  studentUid: text('student_uid').notNull(),
  semesterName: text('semester_name').notNull(),
  semesterOrder: integer('semester_order').notNull().default(1),
  gpa: text('gpa').notNull().default(''),
  notes: text('notes').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const academicSubjects = pgTable('academic_subjects', {
  id: serial('id').primaryKey(),
  studentUid: text('student_uid').notNull(),
  semesterId: integer('semester_id'),
  semesterLabel: text('semester_label').notNull().default(''),
  subjectName: text('subject_name').notNull(),
  subjectCode: text('subject_code').notNull().default(''),
  marksObtained: text('marks_obtained').notNull().default(''),
  maxMarks: text('max_marks').notNull().default(''),
  grade: text('grade').notNull().default(''),
  gradePoints: text('grade_points').notNull().default(''),
  credits: text('credits').notNull().default(''),
  status: text('status').notNull().default('average'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const academicDocuments = pgTable('academic_documents', {
  id: serial('id').primaryKey(),
  studentUid: text('student_uid').notNull(),
  docType: text('doc_type').notNull().default('notice'),
  originalName: text('original_name').notNull(),
  mimeType: text('mime_type').notNull(),
  byteSize: integer('byte_size').notNull().default(0),
  storageKey: text('storage_key').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export interface StoredNoticeDateItem {
  id: string;
  label: string;
  dateText: string;
  isoDateOrEmpty: string;
  isExplicitlyStated: boolean;
  verbatimQuote: string;
}

export interface StoredNoticeListItem {
  id: string;
  text: string;
  source: 'explicit' | 'interpreted';
  dueDateOrEmpty?: string;
}

export interface StoredNoticeProvenance {
  titleSource: 'explicit' | 'interpreted' | 'unknown' | 'edited';
  categorySource: 'explicit' | 'interpreted' | 'unknown' | 'edited';
  audienceSource: 'explicit' | 'unknown' | 'edited';
  subjectSource: 'explicit' | 'unknown' | 'edited';
  acknowledgementRequired: boolean;
  acknowledgementText: string;
}

export const notices = pgTable('notices', {
  id: serial('id').primaryKey(),
  studentUid: text('student_uid').notNull(),
  documentId: integer('document_id'),
  title: text('title').notNull(),
  category: text('category').notNull().default('General announcements'),
  priority: text('priority').notNull().default('unknown'),
  priorityExplanation: text('priority_explanation').notNull().default(''),
  shortSummary: text('short_summary').notNull().default(''),
  simplifiedExplanation: text('simplified_explanation').notNull().default(''),
  subjectOrCourse: text('subject_or_course').notNull().default('unknown'),
  targetAudience: text('target_audience').notNull().default('unknown'),
  importantDatesJson: jsonb('important_dates_json')
    .$type<StoredNoticeDateItem[]>()
    .notNull()
    .default([]),
  instructionsJson: jsonb('instructions_json')
    .$type<StoredNoticeListItem[]>()
    .notNull()
    .default([]),
  requiredActionsJson: jsonb('required_actions_json')
    .$type<StoredNoticeListItem[]>()
    .notNull()
    .default([]),
  provenanceJson: jsonb('provenance_json')
    .$type<StoredNoticeProvenance>()
    .notNull(),
  rawText: text('raw_text').notNull().default(''),
  extractionNotes: text('extraction_notes').notNull().default(''),
  primaryDeadline: text('primary_deadline').notNull().default(''),
  isPinned: boolean('is_pinned').notNull().default(false),
  isArchived: boolean('is_archived').notNull().default(false),
  acknowledged: boolean('acknowledged').notNull().default(false),
  acknowledgedAt: timestamp('acknowledged_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const tasks = pgTable('tasks', {
  id: serial('id').primaryKey(),
  studentUid: text('student_uid').notNull(),
  noticeId: integer('notice_id'),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  category: text('category').notNull().default('General announcements'),
  priority: text('priority').notNull().default('Medium'),
  dueDate: text('due_date').notNull().default(''),
  sourceType: text('source_type').notNull().default('manual'),
  completed: boolean('completed').notNull().default(false),
  completedAt: timestamp('completed_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const notifications = pgTable('notifications', {
  id: serial('id').primaryKey(),
  studentUid: text('student_uid').notNull(),
  type: text('type').notNull().default('notice_processed'),
  title: text('title').notNull(),
  message: text('message').notNull(),
  relatedNoticeId: integer('related_notice_id'),
  relatedTaskId: integer('related_task_id'),
  dismissed: boolean('dismissed').notNull().default(false),
  deliveredAt: timestamp('delivered_at').defaultNow().notNull(),
  viewedAt: timestamp('viewed_at'),
  acknowledgedAt: timestamp('acknowledged_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const mateConversations = pgTable('mate_conversations', {
  id: serial('id').primaryKey(),
  studentUid: text('student_uid').notNull(),
  title: text('title').notNull().default('Academic Companion'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const mateMessages = pgTable('mate_messages', {
  id: serial('id').primaryKey(),
  conversationId: integer('conversation_id').notNull(),
  studentUid: text('student_uid').notNull(),
  role: text('role').notNull(),
  content: text('content').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export interface StoredVoiceQuestionEntry {
  question: string;
  answer: string;
  grounded: boolean;
  timestamp: string;
}

export const communicationPreferences = pgTable('communication_preferences', {
  id: serial('id').primaryKey(),
  studentUid: text('student_uid').notNull().unique(),
  voicePhoneNumber: text('voice_phone_number').notNull().default(''),
  voiceConsent: boolean('voice_consent').notNull().default(false),
  callRecordingConsent: boolean('call_recording_consent').notNull().default(false),
  optedOut: boolean('opted_out').notNull().default(false),
  preferredLanguage: text('preferred_language').notNull().default('en'),
  quietHoursStart: text('quiet_hours_start').notNull().default('22:00'),
  quietHoursEnd: text('quiet_hours_end').notNull().default('08:00'),
  timezone: text('timezone').notNull().default('UTC'),
  escalationCutoffMinutes: integer('escalation_cutoff_minutes').notNull().default(60),
  maxCallRetries: integer('max_call_retries').notNull().default(2),
  autoNotifyOnNewNotice: boolean('auto_notify_on_new_notice').notNull().default(false),
  testModeEnabled: boolean('test_mode_enabled').notNull().default(true),
  sandboxPhoneNumber: text('sandbox_phone_number').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const notificationDeliveries = pgTable(
  'notification_deliveries',
  {
    id: serial('id').primaryKey(),
    noticeId: integer('notice_id')
      .notNull()
      .references(() => notices.id, { onDelete: 'cascade' }),
    studentUid: text('student_uid').notNull(),
    recipientName: text('recipient_name').notNull().default(''),
    channel: text('channel').notNull().default('website'),
    mode: text('mode').notNull().default('live'),
    status: text('status').notNull().default('delivered'),
    failureReason: text('failure_reason').notNull().default(''),
    sentAt: timestamp('sent_at'),
    deliveredAt: timestamp('delivered_at'),
    viewedAt: timestamp('viewed_at'),
    acknowledgedAt: timestamp('acknowledged_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_notif_deliveries_student_notice').on(table.studentUid, table.noticeId),
  ],
);

export const acknowledgementTokens = pgTable(
  'acknowledgement_tokens',
  {
    id: serial('id').primaryKey(),
    tokenHash: text('token_hash').notNull().unique(),
    noticeId: integer('notice_id')
      .notNull()
      .references(() => notices.id, { onDelete: 'cascade' }),
    studentUid: text('student_uid').notNull(),
    deliveryId: integer('delivery_id'),
    mode: text('mode').notNull().default('live'),
    expiresAt: timestamp('expires_at').notNull(),
    usedAt: timestamp('used_at'),
    acknowledgedChannel: text('acknowledged_channel').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('idx_ack_tokens_student_notice').on(table.studentUid, table.noticeId)],
);

export const escalationJobs = pgTable(
  'escalation_jobs',
  {
    id: serial('id').primaryKey(),
    noticeId: integer('notice_id')
      .notNull()
      .references(() => notices.id, { onDelete: 'cascade' }),
    studentUid: text('student_uid').notNull(),
    deliveryId: integer('delivery_id'),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    mode: text('mode').notNull().default('live'),
    status: text('status').notNull().default('pending'),
    scheduledFor: timestamp('scheduled_for').notNull(),
    retryCount: integer('retry_count').notNull().default(0),
    maxRetries: integer('max_retries').notNull().default(2),
    lastError: text('last_error').notNull().default(''),
    lockedAt: timestamp('locked_at'),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_escalation_jobs_status_sched').on(table.status, table.scheduledFor),
    index('idx_escalation_jobs_student_notice').on(table.studentUid, table.noticeId),
  ],
);

export const voiceCallAttempts = pgTable(
  'voice_call_attempts',
  {
    id: serial('id').primaryKey(),
    escalationJobId: integer('escalation_job_id')
      .notNull()
      .references(() => escalationJobs.id, { onDelete: 'cascade' }),
    noticeId: integer('notice_id')
      .notNull()
      .references(() => notices.id, { onDelete: 'cascade' }),
    studentUid: text('student_uid').notNull(),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    mode: text('mode').notNull().default('live'),
    provider: text('provider').notNull().default('vapi'),
    providerCallId: text('provider_call_id'),
    recipientPhone: text('recipient_phone').notNull().default(''),
    status: text('status').notNull().default('queued'),
    outcome: text('outcome').notNull().default('pending'),
    identityVerified: boolean('identity_verified').notNull().default(false),
    understoodConfirmed: boolean('understood_confirmed').notNull().default(false),
    recordingEnabled: boolean('recording_enabled').notNull().default(false),
    studentQuestionsJson: jsonb('student_questions_json')
      .$type<StoredVoiceQuestionEntry[]>()
      .notNull()
      .default([]),
    transcriptSummary: text('transcript_summary').notNull().default(''),
    failureReason: text('failure_reason').notNull().default(''),
    attemptNumber: integer('attempt_number').notNull().default(1),
    startedAt: timestamp('started_at'),
    endedAt: timestamp('ended_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_voice_calls_student_notice').on(table.studentUid, table.noticeId),
    index('idx_voice_calls_provider_id').on(table.providerCallId),
  ],
);

export const communicationEvents = pgTable(
  'communication_events',
  {
    id: serial('id').primaryKey(),
    noticeId: integer('notice_id')
      .notNull()
      .references(() => notices.id, { onDelete: 'cascade' }),
    studentUid: text('student_uid').notNull(),
    deliveryId: integer('delivery_id'),
    escalationJobId: integer('escalation_job_id'),
    callAttemptId: integer('call_attempt_id'),
    eventType: text('event_type').notNull(),
    actor: text('actor').notNull().default('system'),
    mode: text('mode').notNull().default('live'),
    summary: text('summary').notNull().default(''),
    metadataJson: jsonb('metadata_json')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('idx_comm_events_student_notice').on(table.studentUid, table.noticeId)],
);

export const webhookEvents = pgTable('webhook_events', {
  id: serial('id').primaryKey(),
  provider: text('provider').notNull(),
  eventKey: text('event_key').notNull().unique(),
  processedAt: timestamp('processed_at').defaultNow().notNull(),
});

