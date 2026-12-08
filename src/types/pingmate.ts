export type NoticeCategory =
  | 'Exams'
  | 'Assignments'
  | 'Attendance'
  | 'Academic instructions'
  | 'Events'
  | 'Results'
  | 'General announcements';

export const NOTICE_CATEGORIES: NoticeCategory[] = [
  'Exams',
  'Assignments',
  'Attendance',
  'Academic instructions',
  'Events',
  'Results',
  'General announcements',
];

export type PriorityLevel = 'High' | 'Medium' | 'Low' | 'unknown';
export type ProvenanceSource = 'explicit' | 'interpreted' | 'unknown' | 'edited';

export interface NoticeDateItem {
  id: string;
  label: string;
  dateText: string;
  isoDateOrEmpty: string;
  isExplicitlyStated: boolean;
  verbatimQuote: string;
}

export interface NoticeListItem {
  id: string;
  text: string;
  source: 'explicit' | 'interpreted';
  dueDateOrEmpty?: string;
}

export interface NoticeProvenance {
  titleSource: ProvenanceSource;
  categorySource: ProvenanceSource;
  audienceSource: 'explicit' | 'unknown' | 'edited';
  subjectSource: 'explicit' | 'unknown' | 'edited';
  acknowledgementRequired: boolean;
  acknowledgementText: string;
}

export interface ExtractedNoticeDraft {
  documentId: number | null;
  fileName: string | null;
  mimeType: string | null;
  rawText: string;
  title: string;
  category: NoticeCategory;
  priority: PriorityLevel;
  priorityExplanation: string;
  shortSummary: string;
  simplifiedExplanation: string;
  subjectOrCourse: string;
  targetAudience: string;
  importantDates: NoticeDateItem[];
  instructions: NoticeListItem[];
  requiredActions: NoticeListItem[];
  provenance: NoticeProvenance;
  extractionNotes: string;
  primaryDeadline: string;
  isRuleBasedDemo?: boolean;
  sourceMode?: 'gemini' | 'rule_based_demo' | 'manual';
}

export interface SavedNotice {
  id: number;
  studentUid: string;
  documentId: number | null;
  title: string;
  category: NoticeCategory;
  priority: PriorityLevel;
  priorityExplanation: string;
  shortSummary: string;
  simplifiedExplanation: string;
  subjectOrCourse: string;
  targetAudience: string;
  importantDatesJson: NoticeDateItem[];
  instructionsJson: NoticeListItem[];
  requiredActionsJson: NoticeListItem[];
  provenanceJson: NoticeProvenance;
  rawText: string;
  extractionNotes: string;
  primaryDeadline: string;
  isPinned: boolean;
  isArchived: boolean;
  acknowledged: boolean;
  acknowledgedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StudentProfile {
  id: number;
  uid: string;
  email: string;
  fullName: string;
  institution: string;
  degree: string;
  department: string;
  academicYear: string;
  currentSemester: string;
  section: string;
  currentCgpa: string;
  targetCgpa: string;
  gradingScale: string;
  strongestSubjects: string[];
  weakestSubjects: string[];
  struggleSubjects: string[];
  backlogs: string;
  improvementAreas: string;
  onboardingCompleted: boolean;
}

export interface AcademicSemester {
  id: number;
  studentUid: string;
  semesterName: string;
  semesterOrder: number;
  gpa: string;
  notes: string;
  createdAt: string;
}

export type SubjectStatus = 'strong' | 'average' | 'needs_attention' | 'backlog';

export interface AcademicSubject {
  id: number;
  studentUid: string;
  semesterId: number | null;
  semesterLabel: string;
  subjectName: string;
  subjectCode: string;
  marksObtained: string;
  maxMarks: string;
  grade: string;
  gradePoints: string;
  credits: string;
  status: SubjectStatus;
  createdAt: string;
}

export interface ExtractedMarksheetSubject {
  id: string;
  subjectName: string;
  subjectCode: string;
  marksObtained: string;
  maxMarks: string;
  grade: string;
  gradePoints: string;
  credits: string;
  status: SubjectStatus;
}

export interface ExtractedMarksheetResult {
  documentId: number | null;
  semesterName: string;
  gpaOrSgpa: string;
  overallCgpa: string;
  gradingScale: string;
  extractionNotes: string;
  subjects: ExtractedMarksheetSubject[];
  isRuleBasedDemo?: boolean;
  sourceMode?: 'gemini' | 'rule_based_demo' | 'manual';
}

export interface StudentTask {
  id: number;
  studentUid: string;
  noticeId: number | null;
  noticeTitle?: string | null;
  title: string;
  description: string;
  category: NoticeCategory;
  priority: PriorityLevel;
  dueDate: string;
  sourceType: 'ai_extracted' | 'manual';
  completed: boolean;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AppNotification {
  id: number;
  studentUid: string;
  type: 'notice_processed' | 'deadline_approaching' | 'task_overdue' | 'academic_insight';
  title: string;
  message: string;
  relatedNoticeId: number | null;
  relatedTaskId: number | null;
  dismissed: boolean;
  deliveredAt: string;
  viewedAt: string | null;
  acknowledgedAt: string | null;
  noticeAcknowledged?: boolean;
  createdAt: string;
}

export interface MateInsightItem {
  title: string;
  observation: string;
  evidenceBasis: string;
  kind: 'attention' | 'priority' | 'improvement' | 'deadline';
}

export interface DashboardBriefing {
  summary: string;
  preparationPriorities: string[];
  insights: MateInsightItem[];
  isRuleBasedDemo?: boolean;
  sourceMode?: 'gemini' | 'rule_based_demo';
}

export interface MateConversation {
  id: number;
  studentUid: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface MateMessage {
  id: number;
  conversationId: number;
  studentUid: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
}

export type CommunicationMode = 'live' | 'test_mode';

export type WebsiteNotificationDeliveryStatus =
  | 'pending'
  | 'delivered'
  | 'viewed'
  | 'acknowledged'
  | 'failed'
  | 'opted_out';

export type EscalationJobStatus =
  | 'pending'
  | 'processing'
  | 'cancelled_acknowledged'
  | 'completed'
  | 'retry_scheduled'
  | 'exhausted'
  | 'blocked_opt_out'
  | 'blocked_quiet_hours'
  | 'not_configured'
  | 'failed_validation';

export type VoiceCallStatus =
  | 'queued'
  | 'ringing'
  | 'in_progress'
  | 'completed'
  | 'no_answer'
  | 'busy'
  | 'failed'
  | 'cancelled'
  | 'not_configured';

export type VoiceCallOutcome =
  | 'pending'
  | 'acknowledged'
  | 'answered_unacknowledged'
  | 'declined'
  | 'wrong_recipient'
  | 'no_answer'
  | 'busy'
  | 'failed';

export interface CommunicationPreferencesDto {
  id: number;
  studentUid: string;
  voicePhoneNumber: string;
  voiceConsent: boolean;
  callRecordingConsent: boolean;
  optedOut: boolean;
  preferredLanguage: string;
  quietHoursStart: string;
  quietHoursEnd: string;
  timezone: string;
  escalationCutoffMinutes: number;
  maxCallRetries: number;
  autoNotifyOnNewNotice: boolean;
  testModeEnabled: boolean;
  sandboxPhoneNumber: string;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationDeliveryDto {
  id: number;
  noticeId: number;
  studentUid: string;
  recipientName: string;
  channel: string;
  mode: CommunicationMode;
  status: WebsiteNotificationDeliveryStatus;
  failureReason: string;
  sentAt: string | null;
  deliveredAt: string | null;
  viewedAt: string | null;
  acknowledgedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EscalationJobDto {
  id: number;
  noticeId: number;
  studentUid: string;
  deliveryId: number | null;
  idempotencyKey: string;
  mode: CommunicationMode;
  status: EscalationJobStatus;
  scheduledFor: string;
  retryCount: number;
  maxRetries: number;
  lastError: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VoiceCallQuestionEntry {
  question: string;
  answer: string;
  grounded: boolean;
  timestamp: string;
}

export interface VoiceCallAttemptDto {
  id: number;
  escalationJobId: number;
  noticeId: number;
  studentUid: string;
  idempotencyKey: string;
  mode: CommunicationMode;
  provider: string;
  providerCallId: string | null;
  recipientPhone: string;
  status: VoiceCallStatus;
  outcome: VoiceCallOutcome;
  identityVerified: boolean;
  understoodConfirmed: boolean;
  recordingEnabled: boolean;
  studentQuestionsJson: VoiceCallQuestionEntry[];
  transcriptSummary: string;
  failureReason: string;
  attemptNumber: number;
  startedAt: string | null;
  endedAt: string | null;
  createdAt: string;
}

export interface CommunicationEventDto {
  id: number;
  noticeId: number;
  studentUid: string;
  deliveryId: number | null;
  escalationJobId: number | null;
  callAttemptId: number | null;
  eventType: string;
  actor: string;
  mode: CommunicationMode;
  summary: string;
  metadataJson: Record<string, unknown>;
  createdAt: string;
}

export interface NoticeCommunicationSummaryDto {
  noticeId: number;
  noticeTitle: string;
  primaryDeadline: string;
  acknowledged: boolean;
  acknowledgedAt: string | null;
  recipientName: string;
  latestDelivery: NotificationDeliveryDto | null;
  latestEscalation: EscalationJobDto | null;
  latestCallAttempt: VoiceCallAttemptDto | null;
  events: CommunicationEventDto[];
}

export interface VapiValidationDiagnostic {
  checked: boolean;
  valid: boolean;
  checkedAt: string | null;
  assistantIdConfigured: boolean;
  assistantName: string | null;
  phoneNumberIdConfigured: boolean;
  webhookUrlValid: boolean;
  issues: string[];
  warnings: string[];
}

export interface ProviderConfigurationStatus {
  websiteNotificationsEnabled: boolean;
  vapiConfigured: boolean;
  vapiMissing: string[];
  vapiAssistantIdConfigured: boolean;
  vapiOutboundCallsEnabled: boolean;
  vapiLiveReady: boolean;
  vapiValidation: VapiValidationDiagnostic | null;
  webhookSecretsConfigured: {
    vapiWebhookSecret: boolean;
  };
}

export interface DemoStatusDto {
  demoMode: boolean;
  workspaceMode: 'real' | 'demo';
  demoAccountSeeded: boolean;
  demoStudentName: string | null;
  vapiOutboundCallsEnabled: boolean;
}


