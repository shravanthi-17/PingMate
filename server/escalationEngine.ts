import { and, asc, eq, inArray, lte } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  communicationEvents,
  escalationJobs,
  notices,
  students,
  voiceCallAttempts,
} from '../src/db/schema.ts';
import type {
  CommunicationMode,
  EscalationJobDto,
  EscalationJobStatus,
  VoiceCallAttemptDto,
} from '../src/types/pingmate.ts';
import {
  computeNextAllowedCallTime,
  getProviderConfigStatus,
  isVapiOutboundCallsEnabled,
  isWithinQuietHours,
} from './communicationUtils.ts';
import { initiateMateVoiceCall } from './mateVoiceService.ts';
import { ensureCommunicationPreferences } from './websiteNotificationService.ts';

export function toEscalationJobDto(
  row: typeof escalationJobs.$inferSelect,
): EscalationJobDto {
  return {
    id: row.id,
    noticeId: row.noticeId,
    studentUid: row.studentUid,
    deliveryId: row.deliveryId,
    idempotencyKey: row.idempotencyKey,
    mode: (row.mode === 'test_mode' ? 'test_mode' : 'live') as CommunicationMode,
    status: row.status as EscalationJobStatus,
    scheduledFor: row.scheduledFor.toISOString(),
    retryCount: row.retryCount,
    maxRetries: row.maxRetries,
    lastError: row.lastError,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function handleCallFailureAndScheduleRetry(params: {
  escalationJobId: number;
  callStatus: 'no_answer' | 'busy' | 'failed';
  reason: string;
}): Promise<EscalationJobDto | null> {
  const jobRows = await db
    .select()
    .from(escalationJobs)
    .where(eq(escalationJobs.id, params.escalationJobId))
    .limit(1);

  const job = jobRows[0];
  if (!job) return null;

  if (
    job.status === 'cancelled_acknowledged' ||
    job.status === 'completed' ||
    job.status === 'blocked_opt_out'
  ) {
    return toEscalationJobDto(job);
  }

  const noticeRows = await db
    .select()
    .from(notices)
    .where(and(eq(notices.id, job.noticeId), eq(notices.studentUid, job.studentUid)))
    .limit(1);

  if (noticeRows[0]?.acknowledged) {
    const [cancelled] = await db
      .update(escalationJobs)
      .set({
        status: 'cancelled_acknowledged',
        completedAt: new Date(),
        lastError: 'Notice acknowledged before retry.',
        updatedAt: new Date(),
      })
      .where(eq(escalationJobs.id, job.id))
      .returning();
    return toEscalationJobDto(cancelled);
  }

  const nextRetryCount = job.retryCount + 1;
  if (nextRetryCount > job.maxRetries) {
    const [exhausted] = await db
      .update(escalationJobs)
      .set({
        status: 'exhausted',
        retryCount: job.retryCount,
        lastError: `${params.callStatus}: ${params.reason} (retry limit reached)`,
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(escalationJobs.id, job.id))
      .returning();

    await db.insert(communicationEvents).values({
      noticeId: job.noticeId,
      studentUid: job.studentUid,
      escalationJobId: job.id,
      eventType: 'escalation_retries_exhausted',
      actor: job.mode === 'test_mode' ? 'test_mode' : 'system',
      mode: job.mode as CommunicationMode,
      summary: `Mate Voice retry limit (${job.maxRetries}) reached after ${params.callStatus}.`,
      metadataJson: { reason: params.reason },
    });

    return toEscalationJobDto(exhausted);
  }

  const prefs = await ensureCommunicationPreferences(job.studentUid);
  const rawRetryAt =
    job.mode === 'test_mode'
      ? new Date(Date.now() + 5_000)
      : computeNextAllowedCallTime(
          new Date(Date.now() + 15 * 60_000),
          prefs.quietHoursStart,
          prefs.quietHoursEnd,
          prefs.timezone,
        );

  const [retried] = await db
    .update(escalationJobs)
    .set({
      status: 'retry_scheduled',
      retryCount: nextRetryCount,
      scheduledFor: rawRetryAt,
      lastError: `${params.callStatus}: ${params.reason}`,
      lockedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(escalationJobs.id, job.id))
    .returning();

  await db.insert(communicationEvents).values({
    noticeId: job.noticeId,
    studentUid: job.studentUid,
    escalationJobId: job.id,
    eventType: 'escalation_retry_scheduled',
    actor: job.mode === 'test_mode' ? 'test_mode' : 'system',
    mode: job.mode as CommunicationMode,
    summary: `Scheduled retry #${nextRetryCount} for ${rawRetryAt.toISOString()} after ${params.callStatus}.`,
    metadataJson: { retryCount: nextRetryCount, maxRetries: job.maxRetries },
  });

  return toEscalationJobDto(retried);
}

export async function scheduleEscalationJob(params: {
  noticeId: number;
  studentUid: string;
  deliveryId?: number | null;
  mode: CommunicationMode;
  cutoffMinutes?: number;
  idempotencyKey?: string;
}): Promise<{
  created: boolean;
  reason?: string;
  job: EscalationJobDto | null;
}> {
  const [noticeRows, prefs] = await Promise.all([
    db
      .select()
      .from(notices)
      .where(and(eq(notices.id, params.noticeId), eq(notices.studentUid, params.studentUid)))
      .limit(1),
    ensureCommunicationPreferences(params.studentUid),
  ]);

  const notice = noticeRows[0];
  if (!notice) {
    throw new Error('Notice not found.');
  }

  if (notice.acknowledged) {
    return {
      created: false,
      reason: 'Notice is already acknowledged; voice escalation not needed.',
      job: null,
    };
  }

  if (prefs.optedOut || (params.mode === 'live' && !prefs.voiceConsent)) {
    return {
      created: false,
      reason: prefs.optedOut
        ? 'Student has opted out of communications.'
        : 'Student has not granted AI voice call consent.',
      job: null,
    };
  }

  if (params.mode === 'live' && !getProviderConfigStatus().vapiConfigured) {
    return {
      created: false,
      reason: 'Vapi voice integration is Not configured.',
      job: null,
    };
  }

  if (params.mode === 'live' && !isVapiOutboundCallsEnabled()) {
    return {
      created: false,
      reason: 'Real Vapi outbound calls are disabled (VAPI_OUTBOUND_CALLS_ENABLED=false).',
      job: null,
    };
  }

  const activeExisting = await db
    .select()
    .from(escalationJobs)
    .where(
      and(
        eq(escalationJobs.noticeId, params.noticeId),
        eq(escalationJobs.studentUid, params.studentUid),
        eq(escalationJobs.mode, params.mode),
        inArray(escalationJobs.status, ['pending', 'processing', 'retry_scheduled', 'blocked_quiet_hours']),
      ),
    )
    .limit(1);

  if (activeExisting[0]) {
    return {
      created: false,
      reason: 'An active escalation job already exists for this notice.',
      job: toEscalationJobDto(activeExisting[0]),
    };
  }

  const cutoff =
    typeof params.cutoffMinutes === 'number' && params.cutoffMinutes >= 0
      ? params.cutoffMinutes
      : prefs.escalationCutoffMinutes;
  const rawTarget = new Date(Date.now() + cutoff * 60_000);
  const scheduledFor =
    params.mode === 'live'
      ? computeNextAllowedCallTime(
          rawTarget,
          prefs.quietHoursStart,
          prefs.quietHoursEnd,
          prefs.timezone,
        )
      : rawTarget;

  const key =
    params.idempotencyKey ??
    `esc:${params.mode}:${params.noticeId}:${params.studentUid}:${params.deliveryId ?? 'manual'}`;

  const [inserted] = await db
    .insert(escalationJobs)
    .values({
      noticeId: params.noticeId,
      studentUid: params.studentUid,
      deliveryId: params.deliveryId ?? null,
      idempotencyKey: key,
      mode: params.mode,
      status: 'pending',
      scheduledFor,
      maxRetries: prefs.maxCallRetries,
    })
    .onConflictDoNothing({ target: escalationJobs.idempotencyKey })
    .returning();

  if (!inserted) {
    const fallback = await db
      .select()
      .from(escalationJobs)
      .where(eq(escalationJobs.idempotencyKey, key))
      .limit(1);
    return {
      created: false,
      reason: 'Duplicate escalation prevented by idempotency key.',
      job: fallback[0] ? toEscalationJobDto(fallback[0]) : null,
    };
  }

  await db.insert(communicationEvents).values({
    noticeId: params.noticeId,
    studentUid: params.studentUid,
    deliveryId: params.deliveryId ?? null,
    escalationJobId: inserted.id,
    eventType: 'escalation_scheduled',
    actor: params.mode === 'test_mode' ? 'test_mode' : 'system',
    mode: params.mode,
    summary: `Scheduled Mate Voice escalation #${inserted.id} for ${scheduledFor.toISOString()}.`,
    metadataJson: { cutoffMinutes: cutoff },
  });

  return { created: true, job: toEscalationJobDto(inserted) };
}

export async function processSingleEscalationJob(params: {
  jobId: number;
  baseUrl: string;
  bypassScheduleCheck?: boolean;
}): Promise<{
  job: EscalationJobDto | null;
  callAttempt: VoiceCallAttemptDto | null;
  outcomeReason: string;
}> {
  const now = new Date();

  const whereClause = params.bypassScheduleCheck
    ? and(
        eq(escalationJobs.id, params.jobId),
        inArray(escalationJobs.status, ['pending', 'retry_scheduled', 'blocked_quiet_hours']),
      )
    : and(
        eq(escalationJobs.id, params.jobId),
        inArray(escalationJobs.status, ['pending', 'retry_scheduled', 'blocked_quiet_hours']),
        lte(escalationJobs.scheduledFor, now),
      );

  const claimed = await db
    .update(escalationJobs)
    .set({
      status: 'processing',
      lockedAt: now,
      updatedAt: now,
    })
    .where(whereClause)
    .returning();

  const job = claimed[0];
  if (!job) {
    const existing = await db
      .select()
      .from(escalationJobs)
      .where(eq(escalationJobs.id, params.jobId))
      .limit(1);
    return {
      job: existing[0] ? toEscalationJobDto(existing[0]) : null,
      callAttempt: null,
      outcomeReason: 'Escalation job was already claimed, cancelled, completed, or not yet due.',
    };
  }

  const [noticeRows, studentRows, prefs] = await Promise.all([
    db
      .select()
      .from(notices)
      .where(and(eq(notices.id, job.noticeId), eq(notices.studentUid, job.studentUid)))
      .limit(1),
    db.select().from(students).where(eq(students.uid, job.studentUid)).limit(1),
    ensureCommunicationPreferences(job.studentUid),
  ]);

  const noticeRow = noticeRows[0];
  if (!noticeRow) {
    const [done] = await db
      .update(escalationJobs)
      .set({
        status: 'exhausted',
        lastError: 'Associated notice no longer exists.',
        completedAt: now,
        updatedAt: now,
      })
      .where(eq(escalationJobs.id, job.id))
      .returning();
    return {
      job: toEscalationJobDto(done),
      callAttempt: null,
      outcomeReason: 'Associated notice not found.',
    };
  }

  // Cancel immediately if already acknowledged
  if (noticeRow.acknowledged) {
    const [cancelled] = await db
      .update(escalationJobs)
      .set({
        status: 'cancelled_acknowledged',
        lastError: 'Notice already acknowledged before voice escalation.',
        completedAt: now,
        updatedAt: now,
      })
      .where(eq(escalationJobs.id, job.id))
      .returning();

    await db.insert(communicationEvents).values({
      noticeId: job.noticeId,
      studentUid: job.studentUid,
      escalationJobId: job.id,
      eventType: 'escalation_cancelled_acknowledged',
      actor: job.mode === 'test_mode' ? 'test_mode' : 'system',
      mode: job.mode as CommunicationMode,
      summary: `Escalation #${job.id} cancelled automatically because notice was acknowledged.`,
    });

    return {
      job: toEscalationJobDto(cancelled),
      callAttempt: null,
      outcomeReason: 'Cancelled because notice was already acknowledged.',
    };
  }

  // Respect opt-out and voice consent
  if (prefs.optedOut || (job.mode === 'live' && !prefs.voiceConsent)) {
    const reason = prefs.optedOut
      ? 'Student opted out of communications.'
      : 'Student has not granted AI voice call consent.';
    const [blocked] = await db
      .update(escalationJobs)
      .set({
        status: 'blocked_opt_out',
        lastError: reason,
        completedAt: now,
        updatedAt: now,
      })
      .where(eq(escalationJobs.id, job.id))
      .returning();

    await db.insert(communicationEvents).values({
      noticeId: job.noticeId,
      studentUid: job.studentUid,
      escalationJobId: job.id,
      eventType: 'escalation_blocked_consent',
      actor: job.mode === 'test_mode' ? 'test_mode' : 'system',
      mode: job.mode as CommunicationMode,
      summary: reason,
    });

    return {
      job: toEscalationJobDto(blocked),
      callAttempt: null,
      outcomeReason: reason,
    };
  }

  // Enforce quiet hours in live mode (defer rather than failing)
  if (
    job.mode === 'live' &&
    isWithinQuietHours(now, prefs.quietHoursStart, prefs.quietHoursEnd, prefs.timezone)
  ) {
    const resumeAt = computeNextAllowedCallTime(
      now,
      prefs.quietHoursStart,
      prefs.quietHoursEnd,
      prefs.timezone,
    );
    const [deferred] = await db
      .update(escalationJobs)
      .set({
        status: 'blocked_quiet_hours',
        scheduledFor: resumeAt,
        lastError: `Deferred due to quiet hours (${prefs.quietHoursStart}–${prefs.quietHoursEnd} ${prefs.timezone}).`,
        lockedAt: null,
        updatedAt: now,
      })
      .where(eq(escalationJobs.id, job.id))
      .returning();

    await db.insert(communicationEvents).values({
      noticeId: job.noticeId,
      studentUid: job.studentUid,
      escalationJobId: job.id,
      eventType: 'escalation_deferred_quiet_hours',
      actor: 'system',
      mode: 'live',
      summary: `Escalation #${job.id} deferred until ${resumeAt.toISOString()} due to student quiet hours.`,
    });

    return {
      job: toEscalationJobDto(deferred),
      callAttempt: null,
      outcomeReason: 'Deferred due to quiet hours.',
    };
  }

  const attemptNumber = job.retryCount + 1;
  const studentName = studentRows[0]?.fullName?.trim() || studentRows[0]?.email || 'Student';

  const callResult = await initiateMateVoiceCall({
    escalationJob: job,
    noticeRow,
    prefs,
    studentName,
    baseUrl: params.baseUrl,
    attemptNumber,
  });

  if (callResult.shouldRetryImmediately && callResult.failureStatus && !callResult.disableRetry) {
    const retriedJob = await handleCallFailureAndScheduleRetry({
      escalationJobId: job.id,
      callStatus: callResult.failureStatus,
      reason: callResult.failureReason ?? 'Call initiation failed.',
    });
    return {
      job: retriedJob,
      callAttempt: callResult.attempt,
      outcomeReason: callResult.failureReason ?? 'Call failed and retry evaluated.',
    };
  }

  const latestJobRows = await db
    .select()
    .from(escalationJobs)
    .where(eq(escalationJobs.id, job.id))
    .limit(1);

  return {
    job: latestJobRows[0] ? toEscalationJobDto(latestJobRows[0]) : toEscalationJobDto(job),
    callAttempt: callResult.attempt,
    outcomeReason:
      callResult.failureReason ||
      (callResult.attempt.status === 'not_configured'
        ? callResult.attempt.failureReason
        : 'Mate Voice call initiated.'),
  };
}

let workerRunning = false;

export async function runDueEscalations(baseUrl: string): Promise<number> {
  if (workerRunning) return 0;
  workerRunning = true;
  try {
    const now = new Date();
    const dueJobs = await db
      .select()
      .from(escalationJobs)
      .where(
        and(
          inArray(escalationJobs.status, ['pending', 'retry_scheduled', 'blocked_quiet_hours']),
          lte(escalationJobs.scheduledFor, now),
        ),
      )
      .orderBy(asc(escalationJobs.scheduledFor))
      .limit(10);

    let processed = 0;
    for (const job of dueJobs) {
      await processSingleEscalationJob({ jobId: job.id, baseUrl });
      processed++;
    }
    return processed;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/connection terminated unexpectedly|ECONNRESET|ETIMEDOUT|57P01/i.test(msg)) {
      console.warn(`[MateVoice] Escalation worker skipped tick during SQL reconnect: ${msg}`);
    } else {
      console.error('[MateVoice] Escalation worker tick failed:', msg);
    }
    return 0;
  } finally {
    workerRunning = false;
  }
}

export function startEscalationWorker(getBaseUrl: () => string): () => void {
  const timer = setInterval(() => {
    void runDueEscalations(getBaseUrl());
  }, 30_000);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
  return () => clearInterval(timer);
}
