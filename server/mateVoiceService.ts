import crypto from 'crypto';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  communicationEvents,
  communicationPreferences,
  escalationJobs,
  notices,
  students,
  voiceCallAttempts,
  webhookEvents,
} from '../src/db/schema.ts';
import type {
  CommunicationMode,
  NoticeCategory,
  PriorityLevel,
  SavedNotice,
  VapiValidationDiagnostic,
  VoiceCallAttemptDto,
  VoiceCallOutcome,
  VoiceCallQuestionEntry,
  VoiceCallStatus,
} from '../src/types/pingmate.ts';
import { markNoticeAcknowledgedFromChannel } from './acknowledgementService.ts';
import {
  getLastVapiValidation,
  getProviderConfigStatus,
  isPublicHttpsUrl,
  isVapiOutboundCallsEnabled,
  normalizeE164Phone,
  setLastVapiValidation,
} from './communicationUtils.ts';
import { answerNoticeVoiceQuestionWithGemini } from './geminiService.ts';

function toSavedNotice(row: typeof notices.$inferSelect): SavedNotice {
  return {
    id: row.id,
    studentUid: row.studentUid,
    documentId: row.documentId,
    title: row.title,
    category: row.category as NoticeCategory,
    priority: row.priority as PriorityLevel,
    priorityExplanation: row.priorityExplanation,
    shortSummary: row.shortSummary,
    simplifiedExplanation: row.simplifiedExplanation,
    subjectOrCourse: row.subjectOrCourse,
    targetAudience: row.targetAudience,
    importantDatesJson: Array.isArray(row.importantDatesJson) ? row.importantDatesJson : [],
    instructionsJson: Array.isArray(row.instructionsJson) ? row.instructionsJson : [],
    requiredActionsJson: Array.isArray(row.requiredActionsJson) ? row.requiredActionsJson : [],
    provenanceJson: row.provenanceJson,
    rawText: row.rawText,
    extractionNotes: row.extractionNotes,
    primaryDeadline: row.primaryDeadline,
    isPinned: row.isPinned,
    isArchived: row.isArchived,
    acknowledged: row.acknowledged,
    acknowledgedAt: row.acknowledgedAt ? row.acknowledgedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toCallAttemptDto(
  row: typeof voiceCallAttempts.$inferSelect,
): VoiceCallAttemptDto {
  return {
    id: row.id,
    escalationJobId: row.escalationJobId,
    noticeId: row.noticeId,
    studentUid: row.studentUid,
    idempotencyKey: row.idempotencyKey,
    mode: (row.mode === 'test_mode' ? 'test_mode' : 'live') as CommunicationMode,
    provider: row.provider,
    providerCallId: row.providerCallId,
    recipientPhone: row.recipientPhone,
    status: row.status as VoiceCallStatus,
    outcome: row.outcome as VoiceCallOutcome,
    identityVerified: row.identityVerified,
    understoodConfirmed: row.understoodConfirmed,
    recordingEnabled: row.recordingEnabled,
    studentQuestionsJson: Array.isArray(row.studentQuestionsJson)
      ? row.studentQuestionsJson
      : [],
    transcriptSummary: row.transcriptSummary,
    failureReason: row.failureReason,
    attemptNumber: row.attemptNumber,
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    endedAt: row.endedAt ? row.endedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function buildMateVoiceOpeningBriefing(notice: SavedNotice, studentName: string): string {
  const firstName = (studentName || 'there').trim().split(/\s+/)[0] || 'there';
  const deadline = notice.primaryDeadline?.trim()
    ? `The primary deadline is ${notice.primaryDeadline}.`
    : 'No explicit deadline is specified in this notice.';
  const explanation =
    notice.simplifiedExplanation && notice.simplifiedExplanation !== 'unknown'
      ? notice.simplifiedExplanation
      : notice.shortSummary && notice.shortSummary !== 'unknown'
        ? notice.shortSummary
        : '';
  const instructions = (notice.instructionsJson ?? []).slice(0, 3).map((i) => i.text);
  const instLine =
    instructions.length > 0 ? `Key instructions: ${instructions.join(' ')}` : '';

  return `Hi ${firstName}, here are the details for "${notice.title}". ${explanation} ${deadline} ${instLine} Did everything sound clear, or do you have any questions about this notice?`.replace(
    /\s+/g,
    ' ',
  );
}

export function buildMateVoiceSystemPrompt(notice: SavedNotice, studentName: string): string {
  const firstName = (studentName || 'Student').trim().split(/\s+/)[0] || 'Student';
  const datesText =
    (notice.importantDatesJson ?? []).length > 0
      ? notice.importantDatesJson
          .map((d) => `- ${d.label}: ${d.dateText}${d.isoDateOrEmpty ? ` (${d.isoDateOrEmpty})` : ''}`)
          .join('\n')
      : '- Not specified';
  const instructionsText =
    (notice.instructionsJson ?? []).length > 0
      ? notice.instructionsJson.map((i) => `- ${i.text}`).join('\n')
      : '- Not specified';
  const actionsText =
    (notice.requiredActionsJson ?? []).length > 0
      ? notice.requiredActionsJson
          .map((a) => `- ${a.text}${a.dueDateOrEmpty ? ` (Due: ${a.dueDateOrEmpty})` : ''}`)
          .join('\n')
      : '- Not specified';

  return `You are Mate Voice, PingMate's polite AI academic assistant calling ${firstName} about ONE unacknowledged academic notice.

CALL PROTOCOL:
1. Greet the person as Mate Voice from PingMate and ask to confirm you are speaking with ${firstName} BEFORE sharing notice details. Call verifyStudentIdentity(confirmed=true/false).
2. If the person says they are NOT ${firstName} or asks not to be contacted, call verifyStudentIdentity(confirmed=false), apologize politely, and end the call immediately without revealing notice details.
3. Once identity is confirmed, explain this notice clearly and concisely:
   - Title: ${notice.title}
   - Course/Subject: ${!notice.subjectOrCourse || notice.subjectOrCourse === 'unknown' ? 'Not specified' : notice.subjectOrCourse}
   - Primary Deadline: ${notice.primaryDeadline || 'Not specified'}
   - Summary: ${notice.simplifiedExplanation || notice.shortSummary || 'Not specified'}
4. When the student asks any question, ALWAYS call answerNoticeQuestion(question) and speak ONLY the verified answer returned. Never invent facts, dates, venues, or answers outside this notice.
5. Support repeating or simplifying details if asked.
6. Before ending, ask if they understood the notice and would like to acknowledge receipt now. Call recordNoticeAcknowledgement(acknowledged=true/false, understood=true/false). If they decline to acknowledge, respect their choice politely and end the call.

VERIFIED NOTICE DETAILS:
Important Dates:
${datesText}

Instructions:
${instructionsText}

Required Actions:
${actionsText}`;
}

export function buildMateVoiceVariableValues(
  notice: SavedNotice,
  studentName: string,
): Record<string, string> {
  const cleanName = (studentName || 'Student').trim() || 'Student';
  const firstName = cleanName.split(/\s+/)[0] || 'Student';
  const subject =
    !notice.subjectOrCourse || notice.subjectOrCourse === 'unknown'
      ? 'Not specified'
      : notice.subjectOrCourse;
  const deadline = notice.primaryDeadline?.trim() || 'Not specified';
  const summary =
    (notice.shortSummary && notice.shortSummary !== 'unknown' ? notice.shortSummary : '') ||
    'Not specified';
  const simplified =
    (notice.simplifiedExplanation && notice.simplifiedExplanation !== 'unknown'
      ? notice.simplifiedExplanation
      : summary) || 'Not specified';
  const datesText =
    (notice.importantDatesJson ?? []).length > 0
      ? notice.importantDatesJson
          .map((d) => `${d.label}: ${d.dateText}${d.isoDateOrEmpty ? ` (${d.isoDateOrEmpty})` : ''}`)
          .join('; ')
      : 'Not specified';
  const instructionsText =
    (notice.instructionsJson ?? []).length > 0
      ? notice.instructionsJson.map((i) => i.text).join('; ')
      : 'Not specified';
  const actionsText =
    (notice.requiredActionsJson ?? []).length > 0
      ? notice.requiredActionsJson
          .map((a) => `${a.text}${a.dueDateOrEmpty ? ` (Due: ${a.dueDateOrEmpty})` : ''}`)
          .join('; ')
      : 'Not specified';

  return {
    studentName: cleanName,
    studentFirstName: firstName,
    noticeId: String(notice.id),
    noticeTitle: notice.title,
    noticeCategory: notice.category || 'General announcements',
    noticePriority: notice.priority || 'unknown',
    subjectOrCourse: subject,
    primaryDeadline: deadline,
    shortSummary: summary,
    simplifiedExplanation: simplified,
    importantDates: datesText,
    instructions: instructionsText,
    requiredActions: actionsText,
    verifiedNoticeContext: [
      `Notice #${notice.id}: ${notice.title}`,
      `Course/Subject: ${subject}`,
      `Primary Deadline: ${deadline}`,
      `Summary: ${simplified}`,
      `Important Dates: ${datesText}`,
      `Instructions: ${instructionsText}`,
      `Required Actions: ${actionsText}`,
    ].join('\n'),
  };
}

export function isVapiResourceValidationError(rawReason: string): boolean {
  return /get-resources-validation|call\.start\.error|invalid.*assistant|assistant.*not.*found|phoneNumberId.*not.*found|validation/i.test(
    rawReason,
  );
}

export function formatVapiValidationRemediation(rawReason: string): string {
  if (/get-resources-validation/i.test(rawReason)) {
    return (
      'Vapi rejected call start with call.start.error-get-resources-validation. ' +
      'Verify that the assistant model, voice, transcriber, any attached tool schemas, ' +
      'and server.url (must be public HTTPS, never localhost) pass validation on Vapi.'
    );
  }
  return rawReason;
}

const VALIDATION_CACHE_TTL_MS = 60_000;

export async function validateVapiAssistantResources(params: {
  baseUrl?: string;
  force?: boolean;
} = {}): Promise<VapiValidationDiagnostic> {
  const cached = getLastVapiValidation();
  if (
    !params.force &&
    cached?.checked &&
    cached.checkedAt &&
    Date.now() - Date.parse(cached.checkedAt) < VALIDATION_CACHE_TTL_MS
  ) {
    return cached;
  }

  const vapiApiKey = process.env.VAPI_API_KEY?.trim() ?? '';
  const phoneNumberId = process.env.VAPI_PHONE_NUMBER_ID?.trim() ?? '';
  const assistantId = process.env.VAPI_ASSISTANT_ID?.trim() ?? '';
  const webhookUrl = params.baseUrl
    ? `${params.baseUrl.replace(/\/+$/, '')}/api/webhooks/vapi`
    : '';
  const webhookUrlValid = webhookUrl ? isPublicHttpsUrl(webhookUrl) : false;

  const issues: string[] = [];
  const warnings: string[] = [];

  if (!vapiApiKey) issues.push('Missing VAPI_API_KEY server environment secret.');
  if (!phoneNumberId) issues.push('Missing VAPI_PHONE_NUMBER_ID environment variable.');
  if (!assistantId) issues.push('Missing VAPI_ASSISTANT_ID environment variable.');
  if (!isVapiOutboundCallsEnabled()) {
    warnings.push(
      'VAPI_OUTBOUND_CALLS_ENABLED is false (default safety lock). Real outbound calls remain blocked.',
    );
  }
  if (webhookUrl && !webhookUrlValid) {
    warnings.push(
      'APP_URL / request base URL is not a public HTTPS URL; per-call server.url override will be omitted to avoid call.start.error-get-resources-validation.',
    );
  }

  if (issues.length > 0) {
    const report: VapiValidationDiagnostic = {
      checked: true,
      valid: false,
      checkedAt: new Date().toISOString(),
      assistantIdConfigured: Boolean(assistantId),
      assistantName: null,
      phoneNumberIdConfigured: Boolean(phoneNumberId),
      webhookUrlValid,
      issues,
      warnings,
    };
    setLastVapiValidation(report);
    console.warn('[MateVoice] Vapi validation skipped/failed:', issues.join(' | '));
    return report;
  }

  let assistantName: string | null = null;

  try {
    const [assistantResp, phoneResp] = await Promise.all([
      fetch(`https://api.vapi.ai/assistant/${encodeURIComponent(assistantId)}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${vapiApiKey}` },
      }),
      fetch(`https://api.vapi.ai/phone-number/${encodeURIComponent(phoneNumberId)}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${vapiApiKey}` },
      }),
    ]);

    if (!assistantResp.ok) {
      const errJson = (await assistantResp.json().catch(() => ({}))) as {
        message?: string | string[];
        error?: string;
      };
      const detail = Array.isArray(errJson.message)
        ? errJson.message.join('; ')
        : errJson.message || errJson.error || `HTTP ${assistantResp.status}`;
      issues.push(
        `Failed to fetch Vapi Assistant (${assistantId}): ${detail}. Verify VAPI_API_KEY and VAPI_ASSISTANT_ID.`,
      );
    } else {
      const assistantData = (await assistantResp.json().catch(() => ({}))) as {
        name?: string;
        model?: { provider?: string; model?: string; tools?: unknown[]; toolIds?: unknown[] };
        voice?: { provider?: string; voiceId?: string };
        transcriber?: { provider?: string; model?: string };
        serverUrl?: string;
        server?: { url?: string };
      };
      assistantName = typeof assistantData.name === 'string' ? assistantData.name : null;

      if (!assistantData.model?.provider || !assistantData.model?.model) {
        issues.push(
          'Vapi Assistant is missing model.provider or model.model (causes call.start.error-get-resources-validation).',
        );
      }
      if (!assistantData.voice?.provider || !assistantData.voice?.voiceId) {
        issues.push(
          'Vapi Assistant is missing voice.provider or voice.voiceId (causes call.start.error-get-resources-validation).',
        );
      }
      if (!assistantData.transcriber?.provider) {
        warnings.push(
          'Vapi Assistant does not specify transcriber.provider; verify speech-to-text settings in Vapi dashboard.',
        );
      }

      const configuredServerUrl =
        assistantData.server?.url?.trim() || assistantData.serverUrl?.trim() || '';
      if (configuredServerUrl && !isPublicHttpsUrl(configuredServerUrl)) {
        issues.push(
          'Vapi Assistant server URL is not a valid public HTTPS URL (causes call.start.error-get-resources-validation).',
        );
      }

      if (Array.isArray(assistantData.model?.tools)) {
        assistantData.model.tools.forEach((tool, idx) => {
          if (!tool || typeof tool !== 'object') {
            issues.push(`Assistant model.tools[${idx}] is not a valid object.`);
            return;
          }
          const t = tool as {
            type?: string;
            function?: { name?: string };
            server?: { url?: string };
          };
          if (!t.type) {
            issues.push(`Assistant model.tools[${idx}] is missing required "type" property.`);
          }
          if (t.type === 'function' && !t.function?.name) {
            issues.push(
              `Assistant model.tools[${idx}] has type "function" without function.name (causes call.start.error-get-resources-validation).`,
            );
          }
          if (t.server?.url && !isPublicHttpsUrl(t.server.url)) {
            issues.push(
              `Assistant model.tools[${idx}] has non-HTTPS server.url (causes call.start.error-get-resources-validation).`,
            );
          }
        });
      }
    }

    if (!phoneResp.ok) {
      const errJson = (await phoneResp.json().catch(() => ({}))) as {
        message?: string | string[];
        error?: string;
      };
      const detail = Array.isArray(errJson.message)
        ? errJson.message.join('; ')
        : errJson.message || errJson.error || `HTTP ${phoneResp.status}`;
      issues.push(
        `Failed to fetch Vapi Phone Number (${phoneNumberId}): ${detail}. Verify VAPI_PHONE_NUMBER_ID.`,
      );
    } else {
      const phoneData = (await phoneResp.json().catch(() => ({}))) as {
        serverUrl?: string;
        server?: { url?: string };
      };
      const phoneServerUrl = phoneData.server?.url?.trim() || phoneData.serverUrl?.trim() || '';
      if (phoneServerUrl && !isPublicHttpsUrl(phoneServerUrl)) {
        issues.push(
          'Vapi Phone Number server URL is not a valid public HTTPS URL (causes call.start.error-get-resources-validation).',
        );
      }
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Network error validating Vapi resources.';
    issues.push(`Vapi validation request failed: ${errMsg}`);
  }

  const report: VapiValidationDiagnostic = {
    checked: true,
    valid: issues.length === 0,
    checkedAt: new Date().toISOString(),
    assistantIdConfigured: true,
    assistantName,
    phoneNumberIdConfigured: true,
    webhookUrlValid,
    issues,
    warnings,
  };
  setLastVapiValidation(report);

  if (report.valid) {
    console.info(
      `[MateVoice] Vapi Assistant validation passed (assistant="${assistantName || assistantId}").`,
    );
  } else {
    console.error('[MateVoice] Vapi Assistant validation failed:', issues.join(' | '));
  }

  return report;
}

export interface RetryHandler {
  (params: {
    escalationJobId: number;
    callStatus: 'no_answer' | 'busy' | 'failed';
    reason: string;
  }): Promise<void>;
}

export async function initiateMateVoiceCall(params: {
  escalationJob: typeof escalationJobs.$inferSelect;
  noticeRow: typeof notices.$inferSelect;
  prefs: typeof communicationPreferences.$inferSelect;
  studentName: string;
  baseUrl: string;
  attemptNumber: number;
}): Promise<{
  attempt: VoiceCallAttemptDto;
  dispatchedExternally: boolean;
  shouldRetryImmediately?: boolean;
  disableRetry?: boolean;
  failureStatus?: 'no_answer' | 'busy' | 'failed';
  failureReason?: string;
}> {
  const mode: CommunicationMode =
    params.escalationJob.mode === 'test_mode' ? 'test_mode' : 'live';
  const idempotencyKey = `call:${params.escalationJob.id}:attempt:${params.attemptNumber}`;

  // Duplicate call protection via idempotencyKey
  const existing = await db
    .select()
    .from(voiceCallAttempts)
    .where(eq(voiceCallAttempts.idempotencyKey, idempotencyKey))
    .limit(1);

  if (existing[0]) {
    return {
      attempt: toCallAttemptDto(existing[0]),
      dispatchedExternally: false,
    };
  }

  if (params.noticeRow.studentUid !== params.escalationJob.studentUid) {
    throw new Error('Notice ownership mismatch for Mate Voice call.');
  }

  const notice = toSavedNotice(params.noticeRow);
  const recipientPhone =
    mode === 'test_mode'
      ? normalizeE164Phone(params.prefs.sandboxPhoneNumber) ||
        normalizeE164Phone(params.prefs.voicePhoneNumber) ||
        '+10000000000'
      : normalizeE164Phone(params.prefs.voicePhoneNumber);

  // Respect consent & opt-out rules
  if (params.prefs.optedOut || (mode === 'live' && !params.prefs.voiceConsent)) {
    const reason = params.prefs.optedOut
      ? 'Student has opted out of PingMate communications.'
      : 'Student has not granted AI voice call consent.';
    const [cancelledAttempt] = await db
      .insert(voiceCallAttempts)
      .values({
        escalationJobId: params.escalationJob.id,
        noticeId: notice.id,
        studentUid: params.escalationJob.studentUid,
        idempotencyKey,
        mode,
        recipientPhone,
        status: 'cancelled',
        outcome: 'declined',
        recordingEnabled: false,
        failureReason: reason,
        attemptNumber: params.attemptNumber,
        endedAt: new Date(),
      })
      .returning();

    await db.insert(communicationEvents).values({
      noticeId: notice.id,
      studentUid: params.escalationJob.studentUid,
      escalationJobId: params.escalationJob.id,
      callAttemptId: cancelledAttempt.id,
      eventType: 'voice_call_blocked_consent',
      actor: mode === 'test_mode' ? 'test_mode' : 'system',
      mode,
      summary: reason,
    });

    return {
      attempt: toCallAttemptDto(cancelledAttempt),
      dispatchedExternally: false,
    };
  }

  const recordingEnabled = Boolean(params.prefs.callRecordingConsent);

  // SAFE TEST MODE — never dials real students or claims live Vapi delivery
  if (mode === 'test_mode') {
    const [testAttempt] = await db
      .insert(voiceCallAttempts)
      .values({
        escalationJobId: params.escalationJob.id,
        noticeId: notice.id,
        studentUid: params.escalationJob.studentUid,
        idempotencyKey,
        mode: 'test_mode',
        provider: 'vapi',
        recipientPhone,
        status: 'in_progress',
        outcome: 'pending',
        recordingEnabled,
        attemptNumber: params.attemptNumber,
        startedAt: new Date(),
        transcriptSummary: `Test Mode Mate Voice call initiated for "${notice.title}". Waiting for student response in Safe Test Simulator.`,
      })
      .returning();

    await db.insert(communicationEvents).values({
      noticeId: notice.id,
      studentUid: params.escalationJob.studentUid,
      escalationJobId: params.escalationJob.id,
      callAttemptId: testAttempt.id,
      eventType: 'voice_call_test_mode_initiated',
      actor: 'test_mode',
      mode: 'test_mode',
      summary: `Test Mode Mate Voice session #${testAttempt.id} opened for "${notice.title}" (no live phone call dialed).`,
      metadataJson: { attemptNumber: params.attemptNumber, recordingEnabled },
    });

    return {
      attempt: toCallAttemptDto(testAttempt),
      dispatchedExternally: false,
    };
  }

  // LIVE MODE — safety feature flag must be explicitly enabled
  if (!isVapiOutboundCallsEnabled()) {
    const reason =
      'Real Vapi outbound calls are disabled (VAPI_OUTBOUND_CALLS_ENABLED=false). Use Safe Test Simulator or enable the flag after assistant validation passes.';
    const [blockedAttempt] = await db
      .insert(voiceCallAttempts)
      .values({
        escalationJobId: params.escalationJob.id,
        noticeId: notice.id,
        studentUid: params.escalationJob.studentUid,
        idempotencyKey,
        mode: 'live',
        provider: 'vapi',
        recipientPhone,
        status: 'cancelled',
        outcome: 'failed',
        recordingEnabled,
        failureReason: reason,
        attemptNumber: params.attemptNumber,
        endedAt: new Date(),
      })
      .returning();

    await db
      .update(escalationJobs)
      .set({
        status: 'not_configured',
        lastError: reason,
        updatedAt: new Date(),
      })
      .where(eq(escalationJobs.id, params.escalationJob.id));

    await db.insert(communicationEvents).values({
      noticeId: notice.id,
      studentUid: params.escalationJob.studentUid,
      escalationJobId: params.escalationJob.id,
      callAttemptId: blockedAttempt.id,
      eventType: 'voice_call_blocked_feature_flag',
      actor: 'system',
      mode: 'live',
      summary: reason,
    });

    return {
      attempt: toCallAttemptDto(blockedAttempt),
      dispatchedExternally: false,
      disableRetry: true,
      failureReason: reason,
    };
  }

  // LIVE MODE — check Vapi credentials & assistant ID
  const configStatus = getProviderConfigStatus();
  if (!configStatus.vapiConfigured) {
    const reason = `Vapi voice calling is not configured (${configStatus.vapiMissing.join(', ')} missing).`;
    const [unconfAttempt] = await db
      .insert(voiceCallAttempts)
      .values({
        escalationJobId: params.escalationJob.id,
        noticeId: notice.id,
        studentUid: params.escalationJob.studentUid,
        idempotencyKey,
        mode: 'live',
        provider: 'vapi',
        recipientPhone,
        status: 'not_configured',
        outcome: 'failed',
        recordingEnabled,
        failureReason: reason,
        attemptNumber: params.attemptNumber,
        endedAt: new Date(),
      })
      .returning();

    await db
      .update(escalationJobs)
      .set({
        status: 'not_configured',
        lastError: reason,
        updatedAt: new Date(),
      })
      .where(eq(escalationJobs.id, params.escalationJob.id));

    await db.insert(communicationEvents).values({
      noticeId: notice.id,
      studentUid: params.escalationJob.studentUid,
      escalationJobId: params.escalationJob.id,
      callAttemptId: unconfAttempt.id,
      eventType: 'voice_call_not_configured',
      actor: 'system',
      mode: 'live',
      summary: reason,
      metadataJson: { missingConfig: configStatus.vapiMissing },
    });

    return {
      attempt: toCallAttemptDto(unconfAttempt),
      dispatchedExternally: false,
      disableRetry: true,
      failureReason: reason,
    };
  }

  if (!recipientPhone) {
    const reason = 'Missing valid E.164 phone number for voice call.';
    const [invalidAttempt] = await db
      .insert(voiceCallAttempts)
      .values({
        escalationJobId: params.escalationJob.id,
        noticeId: notice.id,
        studentUid: params.escalationJob.studentUid,
        idempotencyKey,
        mode: 'live',
        provider: 'vapi',
        recipientPhone: '',
        status: 'failed',
        outcome: 'failed',
        recordingEnabled,
        failureReason: reason,
        attemptNumber: params.attemptNumber,
        endedAt: new Date(),
      })
      .returning();

    await db
      .update(escalationJobs)
      .set({
        status: 'exhausted',
        lastError: reason,
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(escalationJobs.id, params.escalationJob.id));

    return {
      attempt: toCallAttemptDto(invalidAttempt),
      dispatchedExternally: false,
      disableRetry: true,
      failureReason: reason,
    };
  }

  // Validate Vapi assistant & phone number resources before placing any live call
  const validation = await validateVapiAssistantResources({ baseUrl: params.baseUrl });
  if (!validation.valid) {
    const reason = `Vapi assistant validation failed: ${validation.issues.join(' ')}`;
    const [valFailedAttempt] = await db
      .insert(voiceCallAttempts)
      .values({
        escalationJobId: params.escalationJob.id,
        noticeId: notice.id,
        studentUid: params.escalationJob.studentUid,
        idempotencyKey,
        mode: 'live',
        provider: 'vapi',
        recipientPhone,
        status: 'failed',
        outcome: 'failed',
        recordingEnabled,
        failureReason: reason,
        attemptNumber: params.attemptNumber,
        endedAt: new Date(),
      })
      .returning();

    await db
      .update(escalationJobs)
      .set({
        status: 'failed_validation',
        lastError: reason,
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(escalationJobs.id, params.escalationJob.id));

    await db.insert(communicationEvents).values({
      noticeId: notice.id,
      studentUid: params.escalationJob.studentUid,
      escalationJobId: params.escalationJob.id,
      callAttemptId: valFailedAttempt.id,
      eventType: 'voice_call_resource_validation_error',
      actor: 'system',
      mode: 'live',
      summary: reason,
      metadataJson: { issues: validation.issues, warnings: validation.warnings },
    });

    return {
      attempt: toCallAttemptDto(valFailedAttempt),
      dispatchedExternally: false,
      disableRetry: true,
      failureReason: reason,
    };
  }

  const [queuedAttempt] = await db
    .insert(voiceCallAttempts)
    .values({
      escalationJobId: params.escalationJob.id,
      noticeId: notice.id,
      studentUid: params.escalationJob.studentUid,
      idempotencyKey,
      mode: 'live',
      provider: 'vapi',
      recipientPhone,
      status: 'queued',
      outcome: 'pending',
      recordingEnabled,
      attemptNumber: params.attemptNumber,
      startedAt: new Date(),
    })
    .returning();

  const vapiApiKey = process.env.VAPI_API_KEY?.trim() ?? '';
  const vapiPhoneNumberId = process.env.VAPI_PHONE_NUMBER_ID?.trim() ?? '';
  const configuredAssistantId = process.env.VAPI_ASSISTANT_ID?.trim() ?? '';
  const vapiWebhookSecret = process.env.VAPI_WEBHOOK_SECRET?.trim() ?? '';
  if (!vapiApiKey || !vapiPhoneNumberId || !configuredAssistantId) {
    return {
      attempt: toCallAttemptDto({
        ...queuedAttempt,
        status: 'not_configured',
        outcome: 'failed',
        failureReason: 'Vapi integration is Not configured.',
        endedAt: new Date(),
      }),
      dispatchedExternally: false,
      disableRetry: true,
    };
  }

  const webhookUrl = `${params.baseUrl.replace(/\/+$/, '')}/api/webhooks/vapi`;
  const firstName = (params.studentName || 'Student').trim().split(/\s+/)[0] || 'Student';
  const variableValues = buildMateVoiceVariableValues(notice, params.studentName);

  // Use Vapi's validated AssistantOverrides schema (variableValues, artifactPlan, and HTTPS server.url)
  // without blindly overwriting the assistant's configured model/provider/tools.
  const assistantOverrides: Record<string, unknown> = {
    firstMessage: `Hello, this is Mate Voice calling from PingMate with an academic notice update. May I confirm if I am speaking with ${firstName}?`,
    variableValues,
    artifactPlan: {
      recordingEnabled,
    },
  };
  if (isPublicHttpsUrl(webhookUrl)) {
    assistantOverrides.server = {
      url: webhookUrl,
      ...(vapiWebhookSecret ? { secret: vapiWebhookSecret } : {}),
    };
  }

  const requestBody: Record<string, unknown> = {
    assistantId: configuredAssistantId,
    phoneNumberId: vapiPhoneNumberId,
    customer: {
      number: recipientPhone,
      name: params.studentName || 'Student',
    },
    metadata: {
      noticeId: notice.id,
      studentUid: params.escalationJob.studentUid,
      escalationJobId: params.escalationJob.id,
      callAttemptId: queuedAttempt.id,
    },
    assistantOverrides,
  };

  try {
    const resp = await fetch('https://api.vapi.ai/call', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${vapiApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(requestBody),
    });

    const respJson = (await resp.json().catch(() => ({}))) as {
      id?: string;
      status?: string;
      message?: string | string[];
      error?: string;
    };

    if (!resp.ok || !respJson.id) {
      const rawErr = Array.isArray(respJson.message)
        ? respJson.message.join('; ')
        : respJson.message || respJson.error || `Vapi returned HTTP ${resp.status}.`;
      const isValidationErr = isVapiResourceValidationError(rawErr) || resp.status === 400 || resp.status === 422;
      const msgText = formatVapiValidationRemediation(rawErr);

      console.error(
        `[MateVoice] Vapi outbound call failed (httpStatus=${resp.status}, validationError=${isValidationErr}): ${msgText}`,
      );

      const [failedAttempt] = await db
        .update(voiceCallAttempts)
        .set({
          status: 'failed',
          outcome: 'failed',
          failureReason: msgText,
          endedAt: new Date(),
        })
        .where(eq(voiceCallAttempts.id, queuedAttempt.id))
        .returning();

      if (isValidationErr) {
        await db
          .update(escalationJobs)
          .set({
            status: 'failed_validation',
            lastError: msgText,
            completedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(escalationJobs.id, params.escalationJob.id));
      }

      await db.insert(communicationEvents).values({
        noticeId: notice.id,
        studentUid: params.escalationJob.studentUid,
        escalationJobId: params.escalationJob.id,
        callAttemptId: failedAttempt.id,
        eventType: isValidationErr ? 'voice_call_resource_validation_error' : 'voice_call_failed',
        actor: 'system',
        mode: 'live',
        summary: `Vapi outbound call failed: ${msgText}`,
        metadataJson: { httpStatus: resp.status, validationError: isValidationErr },
      });

      return {
        attempt: toCallAttemptDto(failedAttempt),
        dispatchedExternally: false,
        shouldRetryImmediately: !isValidationErr,
        disableRetry: isValidationErr,
        failureStatus: 'failed',
        failureReason: msgText,
      };
    }

    const [activeAttempt] = await db
      .update(voiceCallAttempts)
      .set({
        providerCallId: respJson.id,
        status: 'ringing',
      })
      .where(eq(voiceCallAttempts.id, queuedAttempt.id))
      .returning();

    await db.insert(communicationEvents).values({
      noticeId: notice.id,
      studentUid: params.escalationJob.studentUid,
      escalationJobId: params.escalationJob.id,
      callAttemptId: activeAttempt.id,
      eventType: 'voice_call_initiated',
      actor: 'system',
      mode: 'live',
      summary: `Initiated Mate Voice call attempt #${params.attemptNumber} via Vapi.`,
      metadataJson: { providerCallId: respJson.id, recordingEnabled },
    });

    return {
      attempt: toCallAttemptDto(activeAttempt),
      dispatchedExternally: true,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Network error calling Vapi API.';
    const [failedAttempt] = await db
      .update(voiceCallAttempts)
      .set({
        status: 'failed',
        outcome: 'failed',
        failureReason: errMsg,
        endedAt: new Date(),
      })
      .where(eq(voiceCallAttempts.id, queuedAttempt.id))
      .returning();

    await db.insert(communicationEvents).values({
      noticeId: notice.id,
      studentUid: params.escalationJob.studentUid,
      escalationJobId: params.escalationJob.id,
      callAttemptId: failedAttempt.id,
      eventType: 'voice_call_failed',
      actor: 'system',
      mode: 'live',
      summary: errMsg,
    });

    return {
      attempt: toCallAttemptDto(failedAttempt),
      dispatchedExternally: false,
      shouldRetryImmediately: true,
      failureStatus: 'failed',
      failureReason: errMsg,
    };
  }
}

async function resolveCallAttemptFromVapiMessage(msg: Record<string, unknown>) {
  const callObj = (msg.call && typeof msg.call === 'object' ? msg.call : {}) as Record<
    string,
    unknown
  >;
  const metadata = (
    (callObj.metadata && typeof callObj.metadata === 'object' ? callObj.metadata : null) ??
    (msg.metadata && typeof msg.metadata === 'object' ? msg.metadata : {})
  ) as Record<string, unknown>;

  const attemptId = Number(metadata.callAttemptId);
  const metaStudentUid = typeof metadata.studentUid === 'string' ? metadata.studentUid.trim() : '';
  const metaNoticeId = Number(metadata.noticeId);

  const matchesMetadataOwnership = (row: typeof voiceCallAttempts.$inferSelect) => {
    if (metaStudentUid && row.studentUid !== metaStudentUid) return false;
    if (Number.isInteger(metaNoticeId) && metaNoticeId > 0 && row.noticeId !== metaNoticeId) {
      return false;
    }
    return true;
  };

  if (Number.isInteger(attemptId) && attemptId > 0) {
    const rows = await db
      .select()
      .from(voiceCallAttempts)
      .where(eq(voiceCallAttempts.id, attemptId))
      .limit(1);
    if (rows[0] && matchesMetadataOwnership(rows[0])) return rows[0];
    if (rows[0]) return null;
  }

  const providerCallId = typeof callObj.id === 'string' ? callObj.id.trim() : '';
  if (providerCallId) {
    const rows = await db
      .select()
      .from(voiceCallAttempts)
      .where(eq(voiceCallAttempts.providerCallId, providerCallId))
      .limit(1);
    if (rows[0] && matchesMetadataOwnership(rows[0])) return rows[0];
  }

  return null;
}

export function mapVapiEndedReason(
  endedReasonRaw: string,
): {
  status: VoiceCallStatus;
  outcome: VoiceCallOutcome;
  isFailure: boolean;
  isValidationError: boolean;
} {
  const reason = endedReasonRaw.toLowerCase();
  if (
    reason.includes('no-answer') ||
    reason.includes('did-not-answer') ||
    reason.includes('timeout') ||
    reason.includes('voicemail')
  ) {
    return { status: 'no_answer', outcome: 'no_answer', isFailure: true, isValidationError: false };
  }
  if (reason.includes('busy')) {
    return { status: 'busy', outcome: 'busy', isFailure: true, isValidationError: false };
  }
  if (isVapiResourceValidationError(reason)) {
    return { status: 'failed', outcome: 'failed', isFailure: true, isValidationError: true };
  }
  if (reason.includes('error') || reason.includes('failed') || reason.includes('rejected')) {
    return { status: 'failed', outcome: 'failed', isFailure: true, isValidationError: false };
  }
  return {
    status: 'completed',
    outcome: 'answered_unacknowledged',
    isFailure: false,
    isValidationError: false,
  };
}

export async function processVapiWebhookPayload(params: {
  payload: Record<string, unknown>;
  dedupeKey?: string;
  onRetryNeeded?: RetryHandler;
}): Promise<{
  status: number;
  body: Record<string, unknown>;
  duplicate?: boolean;
}> {
  const message = (
    params.payload.message && typeof params.payload.message === 'object'
      ? params.payload.message
      : params.payload
  ) as Record<string, unknown>;
  const msgType = typeof message.type === 'string' ? message.type : 'unknown';

  const isToolMessage = msgType === 'tool-calls' || msgType === 'function-call';

  if (params.dedupeKey) {
    const claimed = await db
      .insert(webhookEvents)
      .values({ provider: 'vapi', eventKey: params.dedupeKey })
      .onConflictDoNothing({ target: webhookEvents.eventKey })
      .returning();
    if (!claimed[0]) {
      return {
        status: 200,
        body: isToolMessage ? { ok: true, duplicate: true, results: [] } : { ok: true, duplicate: true },
        duplicate: true,
      };
    }
  }

  const callAttempt = await resolveCallAttemptFromVapiMessage(message);
  if (!callAttempt) {
    return { status: 200, body: { ok: true, ignored: 'No matching call attempt found.' } };
  }

  const [noticeRows, studentRows] = await Promise.all([
    db
      .select()
      .from(notices)
      .where(
        and(eq(notices.id, callAttempt.noticeId), eq(notices.studentUid, callAttempt.studentUid)),
      )
      .limit(1),
    db.select().from(students).where(eq(students.uid, callAttempt.studentUid)).limit(1),
  ]);

  const noticeRow = noticeRows[0];
  const studentName = studentRows[0]?.fullName?.trim() || 'Student';

  if (isToolMessage) {
    const toolCallsRaw = Array.isArray(message.toolCalls)
      ? message.toolCalls
      : Array.isArray(message.toolCallList)
        ? message.toolCallList
        : Array.isArray(message.toolWithToolCallList)
          ? message.toolWithToolCallList.map((entry) =>
              entry && typeof entry === 'object' && 'toolCall' in entry
                ? (entry as { toolCall?: unknown }).toolCall
                : entry,
            )
          : message.functionCall
            ? [{ id: '', function: message.functionCall }]
            : [];

    const msgTs =
      typeof message.timestamp === 'string' || typeof message.timestamp === 'number'
        ? String(message.timestamp)
        : '';
    const results: Array<{ toolCallId: string; result: string }> = [];
    let anyDuplicateToolCall = false;
    let runningQuestions: VoiceCallQuestionEntry[] = Array.isArray(callAttempt.studentQuestionsJson)
      ? [...callAttempt.studentQuestionsJson]
      : [];

    for (const rawTc of toolCallsRaw) {
      if (!rawTc || typeof rawTc !== 'object') continue;
      const tc = rawTc as Record<string, unknown>;
      const explicitToolCallId = typeof tc.id === 'string' ? tc.id.trim() : '';
      const toolCallId = explicitToolCallId || 'tool-1';
      const fn = (tc.function && typeof tc.function === 'object' ? tc.function : tc) as Record<
        string,
        unknown
      >;
      const fnName = typeof fn.name === 'string' ? fn.name.trim() : '';
      let args: Record<string, unknown> = {};
      if (typeof fn.arguments === 'string') {
        try {
          args = JSON.parse(fn.arguments) as Record<string, unknown>;
        } catch {
          args = {};
        }
      } else if (fn.arguments && typeof fn.arguments === 'object') {
        args = fn.arguments as Record<string, unknown>;
      } else if (tc.parameters && typeof tc.parameters === 'object') {
        args = tc.parameters as Record<string, unknown>;
      }

      const argsDigest = crypto
        .createHash('sha256')
        .update(JSON.stringify(args))
        .digest('hex')
        .slice(0, 16);
      const toolEventKey = explicitToolCallId
        ? `vapi:tool:${callAttempt.id}:${fnName}:${explicitToolCallId}`
        : `vapi:tool:${callAttempt.id}:${fnName}:${msgTs}:${argsDigest}`;

      const claimedTool = await db
        .insert(webhookEvents)
        .values({ provider: 'vapi', eventKey: toolEventKey })
        .onConflictDoNothing({ target: webhookEvents.eventKey })
        .returning();

      if (!claimedTool[0]) {
        anyDuplicateToolCall = true;
        results.push({
          toolCallId,
          result: 'Duplicate tool call ignored; previously processed.',
        });
        continue;
      }

      if (fnName === 'verifyStudentIdentity') {
        const confirmed = Boolean(args.confirmed);
        await db
          .update(voiceCallAttempts)
          .set({
            identityVerified: confirmed,
            status: confirmed ? 'in_progress' : 'completed',
            outcome: confirmed ? callAttempt.outcome : 'wrong_recipient',
          })
          .where(eq(voiceCallAttempts.id, callAttempt.id));

        await db.insert(communicationEvents).values({
          noticeId: callAttempt.noticeId,
          studentUid: callAttempt.studentUid,
          escalationJobId: callAttempt.escalationJobId,
          callAttemptId: callAttempt.id,
          eventType: confirmed ? 'voice_identity_verified' : 'voice_wrong_recipient',
          actor: 'vapi_webhook',
          mode: callAttempt.mode as CommunicationMode,
          summary: confirmed
            ? 'Student confirmed identity on Mate Voice call.'
            : 'Recipient did not confirm student identity; notice details withheld.',
        });

        results.push({
          toolCallId,
          result: confirmed
            ? `Identity confirmed for ${studentName}. Proceed to explain the notice.`
            : 'Wrong recipient. Apologize politely and end the call without disclosing notice details.',
        });
      } else if (fnName === 'answerNoticeQuestion') {
        const questionText = typeof args.question === 'string' ? args.question.trim() : '';
        if (!noticeRow) {
          results.push({ toolCallId, result: 'Notice data is unavailable right now.' });
          continue;
        }
        const savedNotice = toSavedNotice(noticeRow);
        let qaResult: { answer: string; grounded: boolean; isOnTopic: boolean };
        try {
          qaResult = await answerNoticeVoiceQuestionWithGemini({
            notice: savedNotice,
            studentName,
            question: questionText,
          });
        } catch {
          qaResult = {
            answer:
              'I cannot verify extra details right now. Please check the full notice inside PingMate.',
            grounded: false,
            isOnTopic: true,
          };
        }

        runningQuestions = [
          ...runningQuestions,
          {
            question: questionText,
            answer: qaResult.answer,
            grounded: qaResult.grounded,
            timestamp: new Date().toISOString(),
          },
        ];

        await db
          .update(voiceCallAttempts)
          .set({ studentQuestionsJson: runningQuestions })
          .where(eq(voiceCallAttempts.id, callAttempt.id));

        results.push({ toolCallId, result: qaResult.answer });
      } else if (fnName === 'recordNoticeAcknowledgement') {
        const acked = args.acknowledged === true;
        const understood = args.understood === true;

        if (acked && understood) {
          const ackRes = await markNoticeAcknowledgedFromChannel({
            noticeId: callAttempt.noticeId,
            studentUid: callAttempt.studentUid,
            channel: 'voice_call',
            callAttemptId: callAttempt.id,
            actor: 'vapi_webhook',
            mode: callAttempt.mode as CommunicationMode,
          });
          await db
            .update(voiceCallAttempts)
            .set({
              understoodConfirmed: true,
              outcome: 'acknowledged',
              status: 'completed',
              endedAt: new Date(),
            })
            .where(eq(voiceCallAttempts.id, callAttempt.id));

          await db
            .update(escalationJobs)
            .set({
              status: 'completed',
              completedAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(escalationJobs.id, callAttempt.escalationJobId));

          results.push({
            toolCallId,
            result: ackRes.alreadyAcknowledged
              ? 'Notice was already acknowledged earlier. Thank the student and end the call politely.'
              : 'Notice acknowledged and saved. Thank the student and end the call politely.',
          });
        } else if (acked && !understood) {
          results.push({
            toolCallId,
            result:
              'Explicit understanding confirmation is required before recording acknowledgement. Clarify the notice and confirm the student understands first.',
          });
        } else {
          await db
            .update(voiceCallAttempts)
            .set({
              understoodConfirmed: understood,
              outcome: 'declined',
            })
            .where(eq(voiceCallAttempts.id, callAttempt.id));

          await db.insert(communicationEvents).values({
            noticeId: callAttempt.noticeId,
            studentUid: callAttempt.studentUid,
            escalationJobId: callAttempt.escalationJobId,
            callAttemptId: callAttempt.id,
            eventType: 'voice_acknowledgement_declined',
            actor: 'vapi_webhook',
            mode: callAttempt.mode as CommunicationMode,
            summary: 'Student declined to acknowledge during Mate Voice call.',
          });

          results.push({
            toolCallId,
            result: 'Respect the student’s choice, remind them they can acknowledge in PingMate later, and end politely.',
          });
        }
      }
    }

    return {
      status: 200,
      body: anyDuplicateToolCall ? { results, duplicate: true } : { results },
      ...(anyDuplicateToolCall ? { duplicate: true } : {}),
    };
  }

  if (msgType === 'status-update') {
    const statusStr = typeof message.status === 'string' ? message.status.toLowerCase() : '';
    if (statusStr === 'ringing' || statusStr === 'in-progress') {
      const nextStatus: VoiceCallStatus = statusStr === 'in-progress' ? 'in_progress' : 'ringing';
      await db
        .update(voiceCallAttempts)
        .set({
          status: nextStatus,
          ...(nextStatus === 'in_progress' && !callAttempt.startedAt ? { startedAt: new Date() } : {}),
        })
        .where(eq(voiceCallAttempts.id, callAttempt.id));

      if (nextStatus === 'in_progress' && callAttempt.status !== 'in_progress') {
        await db.insert(communicationEvents).values({
          noticeId: callAttempt.noticeId,
          studentUid: callAttempt.studentUid,
          escalationJobId: callAttempt.escalationJobId,
          callAttemptId: callAttempt.id,
          eventType: 'voice_call_started',
          actor: 'vapi_webhook',
          mode: callAttempt.mode as CommunicationMode,
          summary: 'Mate Voice call answered and started.',
        });
      }
    }
    return { status: 200, body: { ok: true } };
  }

  if (msgType === 'end-of-call-report') {
    const endedReason = typeof message.endedReason === 'string' ? message.endedReason : '';
    const mapped = mapVapiEndedReason(endedReason);
    const summaryText =
      typeof message.summary === 'string'
        ? message.summary
        : typeof message.transcript === 'string'
          ? message.transcript.slice(0, 1500)
          : callAttempt.transcriptSummary;

    const finalOutcome: VoiceCallOutcome =
      callAttempt.outcome === 'acknowledged' ||
      callAttempt.outcome === 'declined' ||
      callAttempt.outcome === 'wrong_recipient'
        ? callAttempt.outcome
        : mapped.outcome;

    const finalStatus: VoiceCallStatus =
      callAttempt.outcome === 'acknowledged' ? 'completed' : mapped.status;

    const diagnosticFailureReason = mapped.isValidationError
      ? formatVapiValidationRemediation(endedReason)
      : mapped.isFailure
        ? endedReason || mapped.status
        : callAttempt.failureReason;

    if (mapped.isValidationError) {
      console.error(
        `[MateVoice] Vapi ended call attempt #${callAttempt.id} with resource validation error (${endedReason}): ${diagnosticFailureReason}`,
      );
    }

    await db
      .update(voiceCallAttempts)
      .set({
        status: finalStatus,
        outcome: finalOutcome,
        transcriptSummary: summaryText,
        failureReason: diagnosticFailureReason,
        endedAt: new Date(),
      })
      .where(eq(voiceCallAttempts.id, callAttempt.id));

    await db.insert(communicationEvents).values({
      noticeId: callAttempt.noticeId,
      studentUid: callAttempt.studentUid,
      escalationJobId: callAttempt.escalationJobId,
      callAttemptId: callAttempt.id,
      eventType: mapped.isValidationError
        ? 'voice_call_resource_validation_error'
        : `voice_call_${finalStatus}`,
      actor: 'vapi_webhook',
      mode: callAttempt.mode as CommunicationMode,
      summary: mapped.isValidationError
        ? diagnosticFailureReason
        : `Mate Voice call ended (${finalStatus}, outcome=${finalOutcome}).`,
      metadataJson: { endedReason, validationError: mapped.isValidationError },
    });

    if (mapped.isValidationError) {
      await db
        .update(escalationJobs)
        .set({
          status: 'failed_validation',
          lastError: diagnosticFailureReason,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(escalationJobs.id, callAttempt.escalationJobId));
    } else if (
      mapped.isFailure &&
      callAttempt.outcome !== 'acknowledged' &&
      params.onRetryNeeded
    ) {
      await params.onRetryNeeded({
        escalationJobId: callAttempt.escalationJobId,
        callStatus: mapped.status as 'no_answer' | 'busy' | 'failed',
        reason: endedReason || mapped.status,
      });
    } else if (!mapped.isFailure) {
      await db
        .update(escalationJobs)
        .set({
          status: 'completed',
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(escalationJobs.id, callAttempt.escalationJobId));
    }

    return { status: 200, body: { ok: true } };
  }

  return { status: 200, body: { ok: true } };
}

export async function processTestVoiceTurn(params: {
  uid: string;
  noticeId: number;
  callAttemptId: number;
  action:
    | 'verify_identity'
    | 'ask_question'
    | 'repeat_simplify'
    | 'acknowledge'
    | 'decline'
    | 'simulate_failure';
  confirmedIdentity?: boolean;
  question?: string;
  failureType?: 'no_answer' | 'busy' | 'failed';
  onRetryNeeded?: RetryHandler;
}): Promise<{
  attempt: VoiceCallAttemptDto;
  assistantReply: string;
  grounded: boolean;
  isOnTopic: boolean;
}> {
  const [attemptRows, noticeRows, studentRows] = await Promise.all([
    db
      .select()
      .from(voiceCallAttempts)
      .where(
        and(
          eq(voiceCallAttempts.id, params.callAttemptId),
          eq(voiceCallAttempts.noticeId, params.noticeId),
          eq(voiceCallAttempts.studentUid, params.uid),
        ),
      )
      .limit(1),
    db
      .select()
      .from(notices)
      .where(and(eq(notices.id, params.noticeId), eq(notices.studentUid, params.uid)))
      .limit(1),
    db.select().from(students).where(eq(students.uid, params.uid)).limit(1),
  ]);

  const attempt = attemptRows[0];
  const noticeRow = noticeRows[0];
  if (!attempt || !noticeRow) {
    throw new Error('Test Mode voice session or notice was not found.');
  }
  if (attempt.mode !== 'test_mode') {
    throw new Error('Interactive simulator is restricted to Test Mode voice sessions.');
  }

  const savedNotice = toSavedNotice(noticeRow);
  const studentName = studentRows[0]?.fullName?.trim() || 'Student';

  if (params.action === 'verify_identity') {
    const confirmed = Boolean(params.confirmedIdentity);
    const reply = confirmed
      ? buildMateVoiceOpeningBriefing(savedNotice, studentName)
      : 'Thank you for letting me know. For student privacy, I cannot share notice details with another recipient. Goodbye.';

    const [updated] = await db
      .update(voiceCallAttempts)
      .set({
        identityVerified: confirmed,
        status: confirmed ? 'in_progress' : 'completed',
        outcome: confirmed ? 'pending' : 'wrong_recipient',
        endedAt: confirmed ? null : new Date(),
        transcriptSummary: reply,
      })
      .where(eq(voiceCallAttempts.id, attempt.id))
      .returning();

    if (!confirmed) {
      await db
        .update(escalationJobs)
        .set({ status: 'completed', completedAt: new Date(), updatedAt: new Date() })
        .where(eq(escalationJobs.id, attempt.escalationJobId));
    }

    await db.insert(communicationEvents).values({
      noticeId: savedNotice.id,
      studentUid: params.uid,
      escalationJobId: attempt.escalationJobId,
      callAttemptId: attempt.id,
      eventType: confirmed ? 'voice_identity_verified' : 'voice_wrong_recipient',
      actor: 'test_mode',
      mode: 'test_mode',
      summary: confirmed
        ? 'Test Mode: Student identity verified; notice briefing delivered.'
        : 'Test Mode: Wrong recipient indicated; notice details withheld.',
    });

    return {
      attempt: toCallAttemptDto(updated),
      assistantReply: reply,
      grounded: true,
      isOnTopic: true,
    };
  }

  if (params.action === 'ask_question' || params.action === 'repeat_simplify') {
    if (!attempt.identityVerified) {
      return {
        attempt: toCallAttemptDto(attempt),
        assistantReply:
          'Before I share or discuss notice details, please confirm that you are the intended student.',
        grounded: true,
        isOnTopic: true,
      };
    }

    const qText =
      params.action === 'repeat_simplify'
        ? 'Please repeat and simplify the key deadlines and instructions of this notice.'
        : (params.question ?? '').trim();

    const history = (attempt.studentQuestionsJson ?? []).flatMap((item) => [
      { role: 'student' as const, content: item.question },
      { role: 'assistant' as const, content: item.answer },
    ]);

    const qa = await answerNoticeVoiceQuestionWithGemini({
      notice: savedNotice,
      studentName,
      question: qText,
      history,
    });

    const nextQuestions: VoiceCallQuestionEntry[] = [
      ...(attempt.studentQuestionsJson ?? []),
      {
        question: qText,
        answer: qa.answer,
        grounded: qa.grounded,
        timestamp: new Date().toISOString(),
      },
    ];

    const [updated] = await db
      .update(voiceCallAttempts)
      .set({
        studentQuestionsJson: nextQuestions,
        transcriptSummary: qa.answer,
      })
      .where(eq(voiceCallAttempts.id, attempt.id))
      .returning();

    return {
      attempt: toCallAttemptDto(updated),
      assistantReply: qa.answer,
      grounded: qa.grounded,
      isOnTopic: qa.isOnTopic,
    };
  }

  if (params.action === 'acknowledge') {
    await markNoticeAcknowledgedFromChannel({
      noticeId: savedNotice.id,
      studentUid: params.uid,
      channel: 'voice_call',
      callAttemptId: attempt.id,
      actor: 'test_mode',
      mode: 'test_mode',
    });

    const reply = `Thank you! I have recorded your acknowledgement for "${savedNotice.title}". Any remaining reminder calls for this notice have been cancelled.`;
    const [updated] = await db
      .update(voiceCallAttempts)
      .set({
        identityVerified: true,
        understoodConfirmed: true,
        status: 'completed',
        outcome: 'acknowledged',
        endedAt: new Date(),
        transcriptSummary: reply,
      })
      .where(eq(voiceCallAttempts.id, attempt.id))
      .returning();

    await db
      .update(escalationJobs)
      .set({
        status: 'completed',
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(escalationJobs.id, attempt.escalationJobId));

    return {
      attempt: toCallAttemptDto(updated),
      assistantReply: reply,
      grounded: true,
      isOnTopic: true,
    };
  }

  if (params.action === 'decline') {
    const reply =
      'No problem. I will not mark this notice acknowledged right now. You can review and acknowledge it anytime inside PingMate.';
    const [updated] = await db
      .update(voiceCallAttempts)
      .set({
        status: 'completed',
        outcome: 'declined',
        endedAt: new Date(),
        transcriptSummary: reply,
      })
      .where(eq(voiceCallAttempts.id, attempt.id))
      .returning();

    await db
      .update(escalationJobs)
      .set({
        status: 'completed',
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(escalationJobs.id, attempt.escalationJobId));

    await db.insert(communicationEvents).values({
      noticeId: savedNotice.id,
      studentUid: params.uid,
      escalationJobId: attempt.escalationJobId,
      callAttemptId: attempt.id,
      eventType: 'voice_acknowledgement_declined',
      actor: 'test_mode',
      mode: 'test_mode',
      summary: 'Test Mode: Student declined acknowledgement on voice call; ended politely.',
    });

    return {
      attempt: toCallAttemptDto(updated),
      assistantReply: reply,
      grounded: true,
      isOnTopic: true,
    };
  }

  // simulate_failure: no_answer | busy | failed
  const failureType = params.failureType ?? 'no_answer';
  const reasonMap = {
    no_answer: 'Simulated no answer after ring timeout.',
    busy: 'Simulated line busy signal.',
    failed: 'Simulated carrier/provider call failure.',
  };
  const reason = reasonMap[failureType];

  const [updated] = await db
    .update(voiceCallAttempts)
    .set({
      status: failureType,
      outcome: failureType,
      failureReason: reason,
      endedAt: new Date(),
      transcriptSummary: reason,
    })
    .where(eq(voiceCallAttempts.id, attempt.id))
    .returning();

  await db.insert(communicationEvents).values({
    noticeId: savedNotice.id,
    studentUid: params.uid,
    escalationJobId: attempt.escalationJobId,
    callAttemptId: attempt.id,
    eventType: `voice_call_${failureType}`,
    actor: 'test_mode',
    mode: 'test_mode',
    summary: `Test Mode simulated call outcome: ${failureType}.`,
  });

  if (params.onRetryNeeded) {
    await params.onRetryNeeded({
      escalationJobId: attempt.escalationJobId,
      callStatus: failureType,
      reason,
    });
  }

  return {
    attempt: toCallAttemptDto(updated),
    assistantReply: reason,
    grounded: true,
    isOnTopic: true,
  };
}
