/// <reference types="node" />
import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import http from 'http';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { and, eq, like, or } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  acknowledgementTokens,
  communicationEvents,
  communicationPreferences,
  escalationJobs,
  notices,
  notificationDeliveries,
  notifications,
  students,
  tasks,
  voiceCallAttempts,
  webhookEvents,
} from '../src/db/schema.ts';
import {
  computeNextAllowedCallTime,
  generateAckToken,
  getProviderConfigStatus,
  isWithinQuietHours,
  normalizeE164Phone,
  setLastVapiValidation,
  verifyVapiWebhookSignature,
} from '../server/communicationUtils.ts';
import {
  deliverWebsiteNotification,
  markWebsiteNotificationViewed,
} from '../server/websiteNotificationService.ts';
import {
  consumeAcknowledgementToken,
  inspectAcknowledgementToken,
} from '../server/acknowledgementService.ts';
import {
  handleCallFailureAndScheduleRetry,
  processSingleEscalationJob,
  scheduleEscalationJob,
} from '../server/escalationEngine.ts';
import {
  initiateMateVoiceCall,
  mapVapiEndedReason,
  processVapiWebhookPayload,
  validateVapiAssistantResources,
} from '../server/mateVoiceService.ts';

import { registerCommunicationRoutes } from '../server/communicationRoutes.ts';

const TEST_RUN_ID = `mvtest-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
const STUDENT_A = `${TEST_RUN_ID}-student-a`;
const STUDENT_B = `${TEST_RUN_ID}-student-b`;
const CREATED_WEBHOOK_KEYS: string[] = [];

after(async () => {
  try {
    const attemptRows = await db
      .select({ id: voiceCallAttempts.id })
      .from(voiceCallAttempts)
      .where(or(eq(voiceCallAttempts.studentUid, STUDENT_A), eq(voiceCallAttempts.studentUid, STUDENT_B)));
    for (const row of attemptRows) {
      await db.delete(webhookEvents).where(like(webhookEvents.eventKey, `vapi:tool:${row.id}:%`));
    }
    await db.delete(notifications).where(eq(notifications.studentUid, STUDENT_A));
    await db.delete(notifications).where(eq(notifications.studentUid, STUDENT_B));
    await db.delete(notices).where(eq(notices.studentUid, STUDENT_A));
    await db.delete(notices).where(eq(notices.studentUid, STUDENT_B));
    await db.delete(tasks).where(eq(tasks.studentUid, STUDENT_A));
    await db.delete(communicationPreferences).where(eq(communicationPreferences.studentUid, STUDENT_A));
    await db.delete(communicationPreferences).where(eq(communicationPreferences.studentUid, STUDENT_B));
    await db.delete(students).where(eq(students.uid, STUDENT_A));
    await db.delete(students).where(eq(students.uid, STUDENT_B));
    for (const k of CREATED_WEBHOOK_KEYS) {
      await db.delete(webhookEvents).where(eq(webhookEvents.eventKey, k));
    }
  } catch (err) {
    console.error('Cleanup error in mateVoice.test.ts:', err);
  }
});

async function seedStudentAndNotice(params: {
  uid: string;
  name: string;
  title: string;
  deadline?: string;
}) {
  await db
    .insert(students)
    .values({
      uid: params.uid,
      email: `${params.uid}@example.test`,
      fullName: params.name,
      onboardingCompleted: true,
    })
    .onConflictDoNothing({ target: students.uid });

  const [notice] = await db
    .insert(notices)
    .values({
      studentUid: params.uid,
      title: params.title,
      category: 'Exams',
      priority: 'High',
      shortSummary: 'Test notice summary.',
      simplifiedExplanation: 'Read carefully and follow dates.',
      primaryDeadline: params.deadline ?? '',
      provenanceJson: {
        titleSource: 'explicit',
        categorySource: 'explicit',
        audienceSource: 'unknown',
        subjectSource: 'unknown',
        acknowledgementRequired: true,
        acknowledgementText: 'Please acknowledge receipt.',
      },
    })
    .returning();

  return notice;
}

test('1. Website notification delivery creates in-app notification and delivery record with separate timestamps', async () => {
  const notice = await seedStudentAndNotice({
    uid: STUDENT_A,
    name: 'Ananya Sharma',
    title: 'Lab Equipment Guidelines',
    deadline: '2026-12-12',
  });

  const result = await deliverWebsiteNotification({
    uid: STUDENT_A,
    noticeId: notice.id,
    baseUrl: 'http://localhost:3000',
    mode: 'test_mode',
    scheduleEscalation: false,
    createInAppNotification: true,
    createAckToken: true,
  });

  assert.equal(result.delivery.channel, 'website');
  assert.equal(result.delivery.status, 'delivered');
  assert.ok(result.delivery.deliveredAt);
  assert.equal(result.delivery.viewedAt, null);
  assert.equal(result.delivery.acknowledgedAt, null);
  assert.ok(result.rawToken.length >= 32);
  assert.match(result.ackUrl, /\/acknowledge\//);

  const [bellRow] = await db
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.studentUid, STUDENT_A),
        eq(notifications.relatedNoticeId, notice.id),
      ),
    );
  assert.ok(bellRow);
  assert.ok(bellRow.deliveredAt);
  assert.equal(bellRow.viewedAt, null);
  assert.equal(bellRow.acknowledgedAt, null);

  assert.equal(normalizeE164Phone('+91 987-654-3210'), '+919876543210');
  assert.equal(normalizeE164Phone('invalid-phone'), '');
});

test('2. Quiet hours evaluation and deferral across overnight and daytime ranges', () => {
  const lateNightUtc = new Date('2026-12-10T23:30:00Z');
  assert.equal(isWithinQuietHours(lateNightUtc, '22:00', '08:00', 'UTC'), true);

  const resumed = computeNextAllowedCallTime(lateNightUtc, '22:00', '08:00', 'UTC');
  assert.equal(resumed.toISOString(), '2026-12-11T08:00:00.000Z');

  const middayUtc = new Date('2026-12-10T14:00:00Z');
  assert.equal(isWithinQuietHours(middayUtc, '22:00', '08:00', 'UTC'), false);
  assert.equal(
    computeNextAllowedCallTime(middayUtc, '22:00', '08:00', 'UTC').toISOString(),
    middayUtc.toISOString(),
  );
});

test('3. Vapi webhook signature verification rejects forged/missing credentials and accepts valid ones', () => {
  const rawBody = Buffer.from(JSON.stringify({ message: { type: 'status-update' } }), 'utf8');
  const vapiSecret = 'test_vapi_secret_456';

  assert.equal(
    verifyVapiWebhookSignature({ 'x-vapi-secret': vapiSecret }, rawBody, vapiSecret).valid,
    true,
  );
  assert.equal(
    verifyVapiWebhookSignature({ authorization: `Bearer ${vapiSecret}` }, rawBody, vapiSecret).valid,
    true,
  );
  const hmacSig = crypto.createHmac('sha256', vapiSecret).update(rawBody).digest('hex');
  assert.equal(
    verifyVapiWebhookSignature({ 'x-vapi-signature': `sha256=${hmacSig}` }, rawBody, vapiSecret).valid,
    true,
  );
  assert.equal(
    verifyVapiWebhookSignature({ 'x-vapi-secret': 'wrong' }, rawBody, vapiSecret).valid,
    false,
  );
  assert.equal(verifyVapiWebhookSignature({}, rawBody, vapiSecret).valid, false);
  assert.equal(verifyVapiWebhookSignature({ 'x-vapi-secret': vapiSecret }, rawBody, '').valid, false);
});

test('4. Viewing a website notification records viewedAt but NEVER counts as active acknowledgement', async () => {
  const notice = await seedStudentAndNotice({
    uid: STUDENT_A,
    name: 'Rohan Verma',
    title: 'Website Notification View vs Ack Test',
  });

  const delivered = await deliverWebsiteNotification({
    uid: STUDENT_A,
    noticeId: notice.id,
    baseUrl: 'http://localhost:3000',
    mode: 'test_mode',
    scheduleEscalation: true,
    cutoffMinutesOverride: 30,
    createInAppNotification: true,
  });

  assert.ok(delivered.escalationJobId);

  const viewed = await markWebsiteNotificationViewed({
    uid: STUDENT_A,
    noticeId: notice.id,
    actor: 'student',
  });

  assert.ok(viewed.viewedAt);
  assert.equal(viewed.updatedNotifications, 1);
  assert.equal(viewed.updatedDeliveries, 1);
  assert.equal(viewed.latestDelivery?.status, 'viewed');
  assert.ok(viewed.latestDelivery?.viewedAt);
  assert.equal(viewed.latestDelivery?.acknowledgedAt, null);

  const [bellRow] = await db
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.studentUid, STUDENT_A),
        eq(notifications.relatedNoticeId, notice.id),
      ),
    );
  assert.ok(bellRow.deliveredAt);
  assert.ok(bellRow.viewedAt);
  assert.equal(bellRow.acknowledgedAt, null);

  const [unchangedNotice] = await db.select().from(notices).where(eq(notices.id, notice.id));
  assert.equal(unchangedNotice.acknowledged, false);
  assert.equal(unchangedNotice.acknowledgedAt, null);

  // Pending escalation must remain active until explicitly acknowledged
  const [pendingJob] = await db
    .select()
    .from(escalationJobs)
    .where(eq(escalationJobs.id, delivered.escalationJobId!));
  assert.equal(pendingJob.status, 'pending');
});

test('5. Acknowledgement link validation, duplicate prevention, task independence, and pending call cancellation', async () => {
  const notice = await seedStudentAndNotice({
    uid: STUDENT_A,
    name: 'Rohan Verma',
    title: 'Semester Fee & Exam Notice',
    deadline: '2026-12-18',
  });

  // Create a task linked to the notice — acknowledging MUST NOT complete this task!
  const [linkedTask] = await db
    .insert(tasks)
    .values({
      studentUid: STUDENT_A,
      noticeId: notice.id,
      title: 'Pay semester examination fee before 18 December 2026',
      dueDate: '2026-12-18',
      sourceType: 'ai_extracted',
      completed: false,
    })
    .returning();

  const dispatched = await deliverWebsiteNotification({
    uid: STUDENT_A,
    noticeId: notice.id,
    baseUrl: 'http://localhost:3000',
    mode: 'test_mode',
    scheduleEscalation: true,
    cutoffMinutesOverride: 30,
    createAckToken: true,
  });

  assert.ok(dispatched.rawToken.length >= 32);
  assert.ok(dispatched.escalationJobId);

  const inspected = await inspectAcknowledgementToken(dispatched.rawToken);
  assert.equal(inspected.valid, true);
  assert.equal(inspected.status, 'ready');
  assert.equal(inspected.noticeTitle, 'Semester Fee & Exam Notice');

  // Consume token -> acknowledges notice, updates delivery & bell timestamps, cancels escalation, leaves linked task untouched
  const consumed = await consumeAcknowledgementToken(dispatched.rawToken);
  assert.equal(consumed.ok, true);
  assert.equal(consumed.status, 'acknowledged');
  assert.equal(consumed.cancelledEscalations, 1);

  const [updatedNotice] = await db.select().from(notices).where(eq(notices.id, notice.id));
  assert.equal(updatedNotice.acknowledged, true);
  assert.ok(updatedNotice.acknowledgedAt);

  const [updatedDelivery] = await db
    .select()
    .from(notificationDeliveries)
    .where(eq(notificationDeliveries.id, dispatched.delivery.id));
  assert.equal(updatedDelivery.status, 'acknowledged');
  assert.ok(updatedDelivery.acknowledgedAt);

  const [updatedBell] = await db
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.studentUid, STUDENT_A),
        eq(notifications.relatedNoticeId, notice.id),
      ),
    );
  assert.ok(updatedBell.acknowledgedAt);

  const [unchangedTask] = await db.select().from(tasks).where(eq(tasks.id, linkedTask.id));
  assert.equal(unchangedTask.completed, false);

  const [cancelledJob] = await db
    .select()
    .from(escalationJobs)
    .where(eq(escalationJobs.id, dispatched.escalationJobId!));
  assert.equal(cancelledJob.status, 'cancelled_acknowledged');

  // Duplicate acknowledgement returns already_acknowledged idempotently
  const duplicateConsume = await consumeAcknowledgementToken(dispatched.rawToken);
  assert.equal(duplicateConsume.ok, true);
  assert.equal(duplicateConsume.status, 'already_acknowledged');
  assert.equal(duplicateConsume.cancelledEscalations, 0);
});

test('6. Expired and invalid acknowledgement tokens are rejected cleanly', async () => {
  const notice = await seedStudentAndNotice({
    uid: STUDENT_A,
    name: 'Rohan Verma',
    title: 'Expired Token Notice',
  });

  const { rawToken, tokenHash } = generateAckToken();
  await db.insert(acknowledgementTokens).values({
    tokenHash,
    noticeId: notice.id,
    studentUid: STUDENT_A,
    mode: 'test_mode',
    expiresAt: new Date(Date.now() - 60_000),
  });

  const expiredRes = await consumeAcknowledgementToken(rawToken);
  assert.equal(expiredRes.ok, false);
  assert.equal(expiredRes.status, 'expired');

  const invalidRes = await consumeAcknowledgementToken('non-existent-random-token-value-123456');
  assert.equal(invalidRes.ok, false);
  assert.equal(invalidRes.status, 'invalid');
});

test('7. Unacknowledged escalation, duplicate-call prevention, and failure retry limits', async () => {
  const notice = await seedStudentAndNotice({
    uid: STUDENT_A,
    name: 'Rohan Verma',
    title: 'Mandatory Practical Viva Schedule',
    deadline: '2026-12-20',
  });

  await db
    .update(communicationPreferences)
    .set({ maxCallRetries: 1, optedOut: false })
    .where(eq(communicationPreferences.studentUid, STUDENT_A));

  const sched1 = await scheduleEscalationJob({
    noticeId: notice.id,
    studentUid: STUDENT_A,
    mode: 'test_mode',
    cutoffMinutes: 0,
  });
  assert.equal(sched1.created, true);
  assert.ok(sched1.job);

  // Scheduling again for the same active notice prevents duplicate escalation jobs
  const sched2 = await scheduleEscalationJob({
    noticeId: notice.id,
    studentUid: STUDENT_A,
    mode: 'test_mode',
    cutoffMinutes: 0,
  });
  assert.equal(sched2.created, false);
  assert.equal(sched2.job?.id, sched1.job?.id);

  // Process job once -> creates call attempt #1
  const processed1 = await processSingleEscalationJob({
    jobId: sched1.job!.id,
    baseUrl: 'http://localhost:3000',
    bypassScheduleCheck: true,
  });
  assert.ok(processed1.callAttempt);
  assert.equal(processed1.callAttempt?.attemptNumber, 1);

  // Re-processing same job directly does NOT duplicate call attempt #1
  const processedDup = await processSingleEscalationJob({
    jobId: sched1.job!.id,
    baseUrl: 'http://localhost:3000',
    bypassScheduleCheck: true,
  });
  assert.equal(processedDup.callAttempt, null);

  // Calling initiateMateVoiceCall with same attemptNumber returns existing row via idempotencyKey
  const [noticeRow] = await db.select().from(notices).where(eq(notices.id, notice.id));
  const [jobRow] = await db
    .select()
    .from(escalationJobs)
    .where(eq(escalationJobs.id, sched1.job!.id));
  const [prefRow] = await db
    .select()
    .from(communicationPreferences)
    .where(eq(communicationPreferences.studentUid, STUDENT_A));

  const idempCall = await initiateMateVoiceCall({
    escalationJob: jobRow,
    noticeRow,
    prefs: prefRow,
    studentName: 'Rohan Verma',
    baseUrl: 'http://localhost:3000',
    attemptNumber: 1,
  });
  assert.equal(idempCall.attempt.id, processed1.callAttempt!.id);

  // Simulate call failure -> schedules retry #1 (since maxRetries = 1)
  const retry1 = await handleCallFailureAndScheduleRetry({
    escalationJobId: jobRow.id,
    callStatus: 'no_answer',
    reason: 'Simulated no answer',
  });
  assert.equal(retry1?.status, 'retry_scheduled');
  assert.equal(retry1?.retryCount, 1);

  // Second failure exceeds maxRetries (1) -> marks exhausted
  const retry2 = await handleCallFailureAndScheduleRetry({
    escalationJobId: jobRow.id,
    callStatus: 'busy',
    reason: 'Simulated busy line',
  });
  assert.equal(retry2?.status, 'exhausted');
});

test('8. Student opt-out blocks Vapi escalations, cross-student isolation holds, and Vapi webhook deduplicates', async () => {
  const noticeA = await seedStudentAndNotice({
    uid: STUDENT_A,
    name: 'Rohan Verma',
    title: 'Private Student A Notice',
  });
  await seedStudentAndNotice({
    uid: STUDENT_B,
    name: 'Other Student B',
    title: 'Private Student B Notice',
  });

  // Student B attempting to deliver or schedule for Student A's notice throws not found
  await assert.rejects(
    () =>
      deliverWebsiteNotification({
        uid: STUDENT_B,
        noticeId: noticeA.id,
        baseUrl: 'http://localhost:3000',
        mode: 'test_mode',
      }),
    /Notice not found/,
  );

  // Opt out Student A -> website notification still delivers in-app, while voice escalation is blocked
  await db
    .update(communicationPreferences)
    .set({ optedOut: true })
    .where(eq(communicationPreferences.studentUid, STUDENT_A));

  const optOutDelivery = await deliverWebsiteNotification({
    uid: STUDENT_A,
    noticeId: noticeA.id,
    baseUrl: 'http://localhost:3000',
    mode: 'test_mode',
    scheduleEscalation: true,
  });
  assert.equal(optOutDelivery.delivery.status, 'delivered');
  assert.equal(optOutDelivery.escalationJobId, null);
  assert.match(optOutDelivery.escalationSkippedReason ?? '', /opted out/i);

  const blockedEscalation = await scheduleEscalationJob({
    noticeId: noticeA.id,
    studentUid: STUDENT_A,
    mode: 'test_mode',
    cutoffMinutes: 0,
  });
  assert.equal(blockedEscalation.created, false);
  assert.match(blockedEscalation.reason ?? '', /opted out/i);

  // Vapi ended reason mapper sanity check
  assert.equal(mapVapiEndedReason('customer-did-not-answer').status, 'no_answer');
  assert.equal(mapVapiEndedReason('customer-busy').status, 'busy');
  assert.equal(mapVapiEndedReason('pipeline-error').status, 'failed');

  // Verify Vapi webhook idempotency rejects duplicate end-of-call reports
  const vapiEventKey = `vapi:${TEST_RUN_ID}:end:1`;
  CREATED_WEBHOOK_KEYS.push(vapiEventKey);
  const v1 = await processVapiWebhookPayload({
    payload: { message: { type: 'end-of-call-report', call: { id: 'nonexistent' } } },
    dedupeKey: vapiEventKey,
  });
  assert.equal(v1.duplicate, undefined);
  const v2 = await processVapiWebhookPayload({
    payload: { message: { type: 'end-of-call-report', call: { id: 'nonexistent' } } },
    dedupeKey: vapiEventKey,
  });
  assert.equal(v2.duplicate, true);
});

test('9. Missing Vapi credentials behave cleanly as Not configured while Website Notifications stay active', async () => {
  const savedEnv = {
    VAPI_API_KEY: process.env.VAPI_API_KEY,
    VAPI_PHONE_NUMBER_ID: process.env.VAPI_PHONE_NUMBER_ID,
    VAPI_ASSISTANT_ID: process.env.VAPI_ASSISTANT_ID,
    VAPI_OUTBOUND_CALLS_ENABLED: process.env.VAPI_OUTBOUND_CALLS_ENABLED,
  };
  delete process.env.VAPI_API_KEY;
  delete process.env.VAPI_PHONE_NUMBER_ID;
  delete process.env.VAPI_ASSISTANT_ID;
  delete process.env.VAPI_OUTBOUND_CALLS_ENABLED;
  setLastVapiValidation(null);

  const originalFetch = globalThis.fetch;
  let externalFetchCalled = false;
  globalThis.fetch = (async () => {
    externalFetchCalled = true;
    throw new Error('External fetch must NOT be called when Vapi credentials are missing!');
  }) as typeof fetch;

  try {
    const cfg = getProviderConfigStatus();
    assert.equal(cfg.websiteNotificationsEnabled, true);
    assert.equal(cfg.vapiConfigured, false);
    assert.equal(cfg.vapiOutboundCallsEnabled, false);
    assert.equal(cfg.vapiLiveReady, false);
    assert.deepEqual(cfg.vapiMissing, ['VAPI_API_KEY', 'VAPI_PHONE_NUMBER_ID', 'VAPI_ASSISTANT_ID']);

    const notice = await seedStudentAndNotice({
      uid: STUDENT_A,
      name: 'Rohan Verma',
      title: 'Unconfigured Vapi Provider Notice',
      deadline: '2026-12-22',
    });

    await db
      .update(communicationPreferences)
      .set({
        optedOut: false,
        voiceConsent: true,
        voicePhoneNumber: '+919876543210',
      })
      .where(eq(communicationPreferences.studentUid, STUDENT_A));

    const liveWebsiteResult = await deliverWebsiteNotification({
      uid: STUDENT_A,
      noticeId: notice.id,
      baseUrl: 'http://localhost:3000',
      mode: 'live',
      scheduleEscalation: true,
    });
    assert.equal(liveWebsiteResult.delivery.channel, 'website');
    assert.equal(liveWebsiteResult.delivery.status, 'delivered');
    assert.equal(liveWebsiteResult.escalationJobId, null);
    assert.match(liveWebsiteResult.escalationSkippedReason ?? '', /Not configured/i);

    const liveEscResult = await scheduleEscalationJob({
      noticeId: notice.id,
      studentUid: STUDENT_A,
      mode: 'live',
      cutoffMinutes: 10,
    });
    assert.equal(liveEscResult.created, false);
    assert.match(liveEscResult.reason ?? '', /Not configured/i);
    assert.equal(externalFetchCalled, false);
  } finally {
    globalThis.fetch = originalFetch;
    setLastVapiValidation(null);
    if (savedEnv.VAPI_API_KEY !== undefined) process.env.VAPI_API_KEY = savedEnv.VAPI_API_KEY;
    else delete process.env.VAPI_API_KEY;
    if (savedEnv.VAPI_PHONE_NUMBER_ID !== undefined) process.env.VAPI_PHONE_NUMBER_ID = savedEnv.VAPI_PHONE_NUMBER_ID;
    else delete process.env.VAPI_PHONE_NUMBER_ID;
    if (savedEnv.VAPI_ASSISTANT_ID !== undefined) process.env.VAPI_ASSISTANT_ID = savedEnv.VAPI_ASSISTANT_ID;
    else delete process.env.VAPI_ASSISTANT_ID;
    if (savedEnv.VAPI_OUTBOUND_CALLS_ENABLED !== undefined) process.env.VAPI_OUTBOUND_CALLS_ENABLED = savedEnv.VAPI_OUTBOUND_CALLS_ENABLED;
    else delete process.env.VAPI_OUTBOUND_CALLS_ENABLED;
  }
});

test('10. VAPI_OUTBOUND_CALLS_ENABLED=false blocks real outbound calls even when credentials exist', async () => {
  const savedEnv = {
    VAPI_API_KEY: process.env.VAPI_API_KEY,
    VAPI_PHONE_NUMBER_ID: process.env.VAPI_PHONE_NUMBER_ID,
    VAPI_ASSISTANT_ID: process.env.VAPI_ASSISTANT_ID,
    VAPI_OUTBOUND_CALLS_ENABLED: process.env.VAPI_OUTBOUND_CALLS_ENABLED,
  };
  process.env.VAPI_API_KEY = 'test-vapi-key';
  process.env.VAPI_PHONE_NUMBER_ID = 'test-phone-id';
  process.env.VAPI_ASSISTANT_ID = '80490a6c-a353-428e-bb2f-113ea2efa3b0';
  process.env.VAPI_OUTBOUND_CALLS_ENABLED = 'false';
  setLastVapiValidation(null);

  const originalFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error('fetch must NOT be called when VAPI_OUTBOUND_CALLS_ENABLED=false');
  }) as typeof fetch;

  try {
    const cfg = getProviderConfigStatus();
    assert.equal(cfg.vapiConfigured, true);
    assert.equal(cfg.vapiOutboundCallsEnabled, false);
    assert.equal(cfg.vapiLiveReady, false);

    const notice = await seedStudentAndNotice({
      uid: STUDENT_A,
      name: 'Ananya Sharma',
      title: 'Feature Flag Safety Test Notice',
      deadline: '2026-12-23',
    });

    await db
      .update(communicationPreferences)
      .set({
        optedOut: false,
        voiceConsent: true,
        voicePhoneNumber: '+919876543210',
      })
      .where(eq(communicationPreferences.studentUid, STUDENT_A));

    const sched = await scheduleEscalationJob({
      noticeId: notice.id,
      studentUid: STUDENT_A,
      mode: 'live',
      cutoffMinutes: 0,
    });
    assert.equal(sched.created, false);
    assert.match(sched.reason ?? '', /VAPI_OUTBOUND_CALLS_ENABLED=false/i);

    const [jobRow] = await db
      .insert(escalationJobs)
      .values({
        noticeId: notice.id,
        studentUid: STUDENT_A,
        idempotencyKey: `flag-test:${TEST_RUN_ID}:${notice.id}`,
        mode: 'live',
        status: 'pending',
        scheduledFor: new Date(),
        maxRetries: 2,
      })
      .returning();
    const [prefRow] = await db
      .select()
      .from(communicationPreferences)
      .where(eq(communicationPreferences.studentUid, STUDENT_A));

    const callRes = await initiateMateVoiceCall({
      escalationJob: jobRow,
      noticeRow: notice,
      prefs: prefRow,
      studentName: 'Ananya Sharma',
      baseUrl: 'https://pingmate.example.com',
      attemptNumber: 1,
    });
    assert.equal(callRes.dispatchedExternally, false);
    assert.equal(callRes.disableRetry, true);
    assert.equal(callRes.attempt.status, 'cancelled');
    assert.equal(fetchCalled, false);
  } finally {
    globalThis.fetch = originalFetch;
    setLastVapiValidation(null);
    if (savedEnv.VAPI_API_KEY !== undefined) process.env.VAPI_API_KEY = savedEnv.VAPI_API_KEY;
    else delete process.env.VAPI_API_KEY;
    if (savedEnv.VAPI_PHONE_NUMBER_ID !== undefined) process.env.VAPI_PHONE_NUMBER_ID = savedEnv.VAPI_PHONE_NUMBER_ID;
    else delete process.env.VAPI_PHONE_NUMBER_ID;
    if (savedEnv.VAPI_ASSISTANT_ID !== undefined) process.env.VAPI_ASSISTANT_ID = savedEnv.VAPI_ASSISTANT_ID;
    else delete process.env.VAPI_ASSISTANT_ID;
    if (savedEnv.VAPI_OUTBOUND_CALLS_ENABLED !== undefined) process.env.VAPI_OUTBOUND_CALLS_ENABLED = savedEnv.VAPI_OUTBOUND_CALLS_ENABLED;
    else delete process.env.VAPI_OUTBOUND_CALLS_ENABLED;
  }
});

test('11. validateVapiAssistantResources diagnoses resource validation issues and passes on healthy Mate Voice assistant', async () => {
  const savedEnv = {
    VAPI_API_KEY: process.env.VAPI_API_KEY,
    VAPI_PHONE_NUMBER_ID: process.env.VAPI_PHONE_NUMBER_ID,
    VAPI_ASSISTANT_ID: process.env.VAPI_ASSISTANT_ID,
  };
  process.env.VAPI_API_KEY = 'test-vapi-key';
  process.env.VAPI_PHONE_NUMBER_ID = 'phone-123';
  process.env.VAPI_ASSISTANT_ID = '80490a6c-a353-428e-bb2f-113ea2efa3b0';
  setLastVapiValidation(null);

  const originalFetch = globalThis.fetch;

  try {
    // Case A: Assistant missing voice & using http://localhost serverUrl -> flags exact validation issues
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/assistant/')) {
        return new Response(
          JSON.stringify({
            id: '80490a6c-a353-428e-bb2f-113ea2efa3b0',
            name: 'Mate Voice',
            model: { provider: 'openai', model: 'gpt-4o-mini' },
            serverUrl: 'http://localhost:3000/api/webhooks/vapi',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ id: 'phone-123' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const badReport = await validateVapiAssistantResources({
      baseUrl: 'https://pingmate.example.com',
      force: true,
    });
    assert.equal(badReport.valid, false);
    assert.equal(badReport.assistantName, 'Mate Voice');
    assert.ok(badReport.issues.some((i) => /voice\.provider/i.test(i)));
    assert.ok(badReport.issues.some((i) => /public HTTPS URL/i.test(i)));

    // Case B: Healthy Mate Voice assistant + phone number -> passes validation
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/assistant/')) {
        return new Response(
          JSON.stringify({
            id: '80490a6c-a353-428e-bb2f-113ea2efa3b0',
            name: 'Mate Voice',
            model: { provider: 'openai', model: 'gpt-4o-mini', tools: [] },
            voice: { provider: '11labs', voiceId: 'voice-abc' },
            transcriber: { provider: 'deepgram', model: 'nova-2' },
            server: { url: 'https://pingmate.example.com/api/webhooks/vapi' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ id: 'phone-123' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const goodReport = await validateVapiAssistantResources({
      baseUrl: 'https://pingmate.example.com',
      force: true,
    });
    assert.equal(goodReport.valid, true);
    assert.equal(goodReport.issues.length, 0);
    assert.equal(goodReport.assistantName, 'Mate Voice');
    assert.equal(goodReport.webhookUrlValid, true);
  } finally {
    globalThis.fetch = originalFetch;
    setLastVapiValidation(null);
    if (savedEnv.VAPI_API_KEY !== undefined) process.env.VAPI_API_KEY = savedEnv.VAPI_API_KEY;
    else delete process.env.VAPI_API_KEY;
    if (savedEnv.VAPI_PHONE_NUMBER_ID !== undefined) process.env.VAPI_PHONE_NUMBER_ID = savedEnv.VAPI_PHONE_NUMBER_ID;
    else delete process.env.VAPI_PHONE_NUMBER_ID;
    if (savedEnv.VAPI_ASSISTANT_ID !== undefined) process.env.VAPI_ASSISTANT_ID = savedEnv.VAPI_ASSISTANT_ID;
    else delete process.env.VAPI_ASSISTANT_ID;
  }
});

test('12. Personalized live Vapi call passes dynamic notice variables, enforces ownership, and disables retries on call.start.error-get-resources-validation', async () => {
  const savedEnv = {
    VAPI_API_KEY: process.env.VAPI_API_KEY,
    VAPI_PHONE_NUMBER_ID: process.env.VAPI_PHONE_NUMBER_ID,
    VAPI_ASSISTANT_ID: process.env.VAPI_ASSISTANT_ID,
    VAPI_WEBHOOK_SECRET: process.env.VAPI_WEBHOOK_SECRET,
    VAPI_OUTBOUND_CALLS_ENABLED: process.env.VAPI_OUTBOUND_CALLS_ENABLED,
  };
  process.env.VAPI_API_KEY = 'test-vapi-key';
  process.env.VAPI_PHONE_NUMBER_ID = 'phone-123';
  process.env.VAPI_ASSISTANT_ID = '80490a6c-a353-428e-bb2f-113ea2efa3b0';
  process.env.VAPI_WEBHOOK_SECRET = 'webhook-secret-xyz';
  process.env.VAPI_OUTBOUND_CALLS_ENABLED = 'true';
  setLastVapiValidation({
    checked: true,
    valid: true,
    checkedAt: new Date().toISOString(),
    assistantIdConfigured: true,
    assistantName: 'Mate Voice',
    phoneNumberIdConfigured: true,
    webhookUrlValid: true,
    issues: [],
    warnings: [],
  });

  const originalFetch = globalThis.fetch;
  const capturedBodies: Array<Record<string, unknown>> = [];

  try {
    const notice = await seedStudentAndNotice({
      uid: STUDENT_A,
      name: 'Kabir Mehta',
      title: 'CS301 Midsem Seating Plan',
      deadline: '2026-12-25',
    });
    await db
      .update(communicationPreferences)
      .set({
        optedOut: false,
        voiceConsent: true,
        callRecordingConsent: false,
        voicePhoneNumber: '+919876543210',
        quietHoursStart: '00:00',
        quietHoursEnd: '00:00',
      })
      .where(eq(communicationPreferences.studentUid, STUDENT_A));
    const [prefRow] = await db
      .select()
      .from(communicationPreferences)
      .where(eq(communicationPreferences.studentUid, STUDENT_A));

    const [jobRow] = await db
      .insert(escalationJobs)
      .values({
        noticeId: notice.id,
        studentUid: STUDENT_A,
        idempotencyKey: `live-call-ok:${TEST_RUN_ID}:${notice.id}`,
        mode: 'live',
        status: 'processing',
        scheduledFor: new Date(),
        maxRetries: 2,
      })
      .returning();

    // Cross-student ownership mismatch throws before dispatching
    await assert.rejects(
      () =>
        initiateMateVoiceCall({
          escalationJob: { ...jobRow, studentUid: STUDENT_B },
          noticeRow: notice,
          prefs: prefRow,
          studentName: 'Wrong Student',
          baseUrl: 'https://pingmate.example.com',
          attemptNumber: 1,
        }),
      /Notice ownership mismatch/,
    );

    // Mock Vapi POST /call success
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://api.vapi.ai/call') {
        capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        return new Response(JSON.stringify({ id: 'vapi-call-999', status: 'queued' }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    const okCall = await initiateMateVoiceCall({
      escalationJob: jobRow,
      noticeRow: notice,
      prefs: prefRow,
      studentName: 'Kabir Mehta',
      baseUrl: 'https://pingmate.example.com',
      attemptNumber: 1,
    });
    assert.equal(okCall.dispatchedExternally, true);
    assert.equal(okCall.attempt.providerCallId, 'vapi-call-999');
    assert.equal(okCall.attempt.status, 'ringing');
    const capturedCallBody = capturedBodies[0];
    assert.ok(capturedCallBody);
    assert.equal(capturedCallBody.assistantId, '80490a6c-a353-428e-bb2f-113ea2efa3b0');
    assert.equal(capturedCallBody.phoneNumberId, 'phone-123');

    const overrides = capturedCallBody.assistantOverrides as Record<string, unknown>;
    assert.equal(overrides.model, undefined);
    assert.equal(overrides.serverUrl, undefined);
    assert.deepEqual(overrides.artifactPlan, { recordingEnabled: false });
    assert.deepEqual(overrides.server, {
      url: 'https://pingmate.example.com/api/webhooks/vapi',
      secret: 'webhook-secret-xyz',
    });
    const vars = overrides.variableValues as Record<string, string>;
    assert.equal(vars.studentName, 'Kabir Mehta');
    assert.equal(vars.noticeId, String(notice.id));
    assert.equal(vars.noticeTitle, 'CS301 Midsem Seating Plan');
    assert.equal(vars.primaryDeadline, '2026-12-25');

    // Mock Vapi HTTP 400 call.start.error-get-resources-validation -> sets failed_validation & disables retry
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          message: 'call.start.error-get-resources-validation',
          error: 'Bad Request',
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    const [jobFailRow] = await db
      .insert(escalationJobs)
      .values({
        noticeId: notice.id,
        studentUid: STUDENT_A,
        idempotencyKey: `live-call-valfail:${TEST_RUN_ID}:${notice.id}`,
        mode: 'live',
        status: 'pending',
        scheduledFor: new Date(),
        maxRetries: 2,
      })
      .returning();

    const failProcessed = await processSingleEscalationJob({
      jobId: jobFailRow.id,
      baseUrl: 'https://pingmate.example.com',
      bypassScheduleCheck: true,
    });
    assert.equal(failProcessed.callAttempt?.status, 'failed');
    assert.equal(failProcessed.job?.status, 'failed_validation');
    assert.match(failProcessed.outcomeReason, /call\.start\.error-get-resources-validation/i);
  } finally {
    globalThis.fetch = originalFetch;
    setLastVapiValidation(null);
    if (savedEnv.VAPI_API_KEY !== undefined) process.env.VAPI_API_KEY = savedEnv.VAPI_API_KEY;
    else delete process.env.VAPI_API_KEY;
    if (savedEnv.VAPI_PHONE_NUMBER_ID !== undefined) process.env.VAPI_PHONE_NUMBER_ID = savedEnv.VAPI_PHONE_NUMBER_ID;
    else delete process.env.VAPI_PHONE_NUMBER_ID;
    if (savedEnv.VAPI_ASSISTANT_ID !== undefined) process.env.VAPI_ASSISTANT_ID = savedEnv.VAPI_ASSISTANT_ID;
    else delete process.env.VAPI_ASSISTANT_ID;
    if (savedEnv.VAPI_WEBHOOK_SECRET !== undefined) process.env.VAPI_WEBHOOK_SECRET = savedEnv.VAPI_WEBHOOK_SECRET;
    else delete process.env.VAPI_WEBHOOK_SECRET;
    if (savedEnv.VAPI_OUTBOUND_CALLS_ENABLED !== undefined) process.env.VAPI_OUTBOUND_CALLS_ENABLED = savedEnv.VAPI_OUTBOUND_CALLS_ENABLED;
    else delete process.env.VAPI_OUTBOUND_CALLS_ENABLED;
  }
});

test('13. Vapi webhooks record call started, require explicit agreement+understanding for ack, and map voicemail & validation endedReasons', async () => {
  assert.equal(mapVapiEndedReason('voicemail').status, 'no_answer');
  assert.equal(
    mapVapiEndedReason('call.start.error-get-resources-validation').isValidationError,
    true,
  );

  const notice = await seedStudentAndNotice({
    uid: STUDENT_A,
    name: 'Meera Iyer',
    title: 'Convocation Gown Registration',
    deadline: '2026-12-28',
  });

  const [jobRow] = await db
    .insert(escalationJobs)
    .values({
      noticeId: notice.id,
      studentUid: STUDENT_A,
      idempotencyKey: `webhook-test:${TEST_RUN_ID}:${notice.id}`,
      mode: 'live',
      status: 'processing',
      scheduledFor: new Date(),
      maxRetries: 2,
    })
    .returning();

  const [attemptRow] = await db
    .insert(voiceCallAttempts)
    .values({
      escalationJobId: jobRow.id,
      noticeId: notice.id,
      studentUid: STUDENT_A,
      idempotencyKey: `call:${jobRow.id}:attempt:1`,
      mode: 'live',
      provider: 'vapi',
      providerCallId: `vapi-wh-${TEST_RUN_ID}`,
      recipientPhone: '+919876543210',
      status: 'ringing',
      outcome: 'pending',
      recordingEnabled: false,
      attemptNumber: 1,
    })
    .returning();

  // 1. status-update in-progress -> marks in_progress and logs voice_call_started
  await processVapiWebhookPayload({
    payload: {
      message: {
        type: 'status-update',
        status: 'in-progress',
        call: { id: attemptRow.providerCallId, metadata: { callAttemptId: attemptRow.id } },
      },
    },
  });
  const startedEvents = await db
    .select()
    .from(communicationEvents)
    .where(
      and(
        eq(communicationEvents.callAttemptId, attemptRow.id),
        eq(communicationEvents.eventType, 'voice_call_started'),
      ),
    );
  assert.equal(startedEvents.length, 1);

  // 2. acknowledged=true without understood=true MUST NOT mark notice acknowledged
  const partialToolRes = await processVapiWebhookPayload({
    payload: {
      message: {
        type: 'tool-calls',
        call: { id: attemptRow.providerCallId, metadata: { callAttemptId: attemptRow.id } },
        toolCalls: [
          {
            id: 'tc-partial',
            function: {
              name: 'recordNoticeAcknowledgement',
              arguments: JSON.stringify({ acknowledged: true, understood: false }),
            },
          },
        ],
      },
    },
  });
  const [noticeStillUnacked] = await db.select().from(notices).where(eq(notices.id, notice.id));
  assert.equal(noticeStillUnacked.acknowledged, false);
  assert.match(
    JSON.stringify(partialToolRes.body),
    /understanding confirmation is required/i,
  );

  // 3. acknowledged=true AND understood=true -> records acknowledgement
  await processVapiWebhookPayload({
    payload: {
      message: {
        type: 'tool-calls',
        call: { id: attemptRow.providerCallId, metadata: { callAttemptId: attemptRow.id } },
        toolCalls: [
          {
            id: 'tc-full',
            function: {
              name: 'recordNoticeAcknowledgement',
              arguments: JSON.stringify({ acknowledged: true, understood: true }),
            },
          },
        ],
      },
    },
  });
  const [noticeAcked] = await db.select().from(notices).where(eq(notices.id, notice.id));
  assert.equal(noticeAcked.acknowledged, true);
});

function signVapiPayload(secret: string, timestamp: string, rawBody: Buffer): string {
  return crypto
    .createHmac('sha256', Buffer.from(secret, 'utf8'))
    .update(Buffer.concat([Buffer.from(`${timestamp}.`, 'utf8'), rawBody]))
    .digest('hex');
}

test('14. Vapi HMAC-SHA256 verification (x-signature + x-timestamp), timestamp freshness, tampered body, and legacy compatibility', () => {
  const secret = 'test-vapi-hmac-secret-987';
  const rawBody = Buffer.from('{"message":{"type":"status-update","status":"in-progress"}}', 'utf8');
  const nowMs = Date.UTC(2026, 11, 7, 12, 0, 0);
  const tsSec = String(Math.floor(nowMs / 1000));
  const tsMs = String(nowMs);
  const tsIso = new Date(nowMs).toISOString();

  // 1. Valid HMAC request (Unix seconds, milliseconds, and ISO-8601)
  assert.equal(
    verifyVapiWebhookSignature(
      { 'x-signature': signVapiPayload(secret, tsSec, rawBody), 'x-timestamp': tsSec },
      rawBody,
      secret,
      { nowMs },
    ).valid,
    true,
  );
  assert.equal(
    verifyVapiWebhookSignature(
      { 'x-signature': signVapiPayload(secret, tsMs, rawBody), 'x-timestamp': tsMs },
      rawBody,
      secret,
      { nowMs },
    ).valid,
    true,
  );
  assert.equal(
    verifyVapiWebhookSignature(
      { 'x-signature': signVapiPayload(secret, tsIso, rawBody), 'x-timestamp': tsIso },
      rawBody,
      secret,
      { nowMs },
    ).valid,
    true,
  );

  // 2. Invalid signature
  assert.equal(
    verifyVapiWebhookSignature(
      { 'x-signature': '0'.repeat(64), 'x-timestamp': tsSec },
      rawBody,
      secret,
      { nowMs },
    ).valid,
    false,
  );

  // 3. Missing signature
  const missingSig = verifyVapiWebhookSignature({ 'x-timestamp': tsSec }, rawBody, secret, { nowMs });
  assert.equal(missingSig.valid, false);
  assert.match(missingSig.reason ?? '', /x-signature/i);

  // 4. Missing timestamp (must fail closed and NOT fall back to legacy)
  const missingTs = verifyVapiWebhookSignature(
    {
      'x-signature': signVapiPayload(secret, tsSec, rawBody),
      'x-vapi-secret': secret,
    },
    rawBody,
    secret,
    { nowMs },
  );
  assert.equal(missingTs.valid, false);
  assert.match(missingTs.reason ?? '', /x-timestamp/i);

  // 5. Malformed timestamp
  const malformedTs = verifyVapiWebhookSignature(
    {
      'x-signature': signVapiPayload(secret, 'not-a-timestamp', rawBody),
      'x-timestamp': 'not-a-timestamp',
    },
    rawBody,
    secret,
    { nowMs },
  );
  assert.equal(malformedTs.valid, false);
  assert.match(malformedTs.reason ?? '', /malformed/i);

  // 6. Expired timestamp (> 5 minutes default)
  const expiredTs = String(Math.floor((nowMs - 301_000) / 1000));
  const expiredRes = verifyVapiWebhookSignature(
    { 'x-signature': signVapiPayload(secret, expiredTs, rawBody), 'x-timestamp': expiredTs },
    rawBody,
    secret,
    { nowMs },
  );
  assert.equal(expiredRes.valid, false);
  assert.match(expiredRes.reason ?? '', /expired/i);

  // 7. Future timestamp outside allowed tolerance (> 5 minutes ahead)
  const futureTs = String(Math.floor((nowMs + 301_000) / 1000));
  const futureRes = verifyVapiWebhookSignature(
    { 'x-signature': signVapiPayload(secret, futureTs, rawBody), 'x-timestamp': futureTs },
    rawBody,
    secret,
    { nowMs },
  );
  assert.equal(futureRes.valid, false);
  assert.match(futureRes.reason ?? '', /future tolerance/i);

  // 8. Tampered request body (even whitespace difference fails HMAC)
  const tamperedBody = Buffer.from('{ "message": {"type":"status-update","status":"in-progress"}}', 'utf8');
  assert.equal(
    verifyVapiWebhookSignature(
      { 'x-signature': signVapiPayload(secret, tsSec, rawBody), 'x-timestamp': tsSec },
      tamperedBody,
      secret,
      { nowMs },
    ).valid,
    false,
  );

  // 9. Missing rawBody buffer fails closed
  assert.equal(
    verifyVapiWebhookSignature(
      { 'x-signature': signVapiPayload(secret, tsSec, rawBody), 'x-timestamp': tsSec },
      undefined,
      secret,
      { nowMs },
    ).valid,
    false,
  );

  // 10. Legacy authentication compatibility still works when x-signature/x-timestamp are absent
  const legacyHmac = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  assert.equal(
    verifyVapiWebhookSignature({ 'x-vapi-signature': legacyHmac }, rawBody, secret).valid,
    true,
  );
  assert.equal(
    verifyVapiWebhookSignature({ 'x-vapi-signature': `sha256=${legacyHmac}` }, rawBody, secret).valid,
    true,
  );
  assert.equal(
    verifyVapiWebhookSignature({ 'x-vapi-secret': secret }, rawBody, secret).valid,
    true,
  );
  assert.equal(
    verifyVapiWebhookSignature({ authorization: `Bearer ${secret}` }, rawBody, secret).valid,
    true,
  );
});

test('15. HTTP POST /api/webhooks/vapi preserves rawBody bytes and enforces replay protection, duplicate tool-call blocks, and single acknowledgement', async () => {
  const savedSecret = process.env.VAPI_WEBHOOK_SECRET;
  const webhookSecret = `http-wh-secret-${TEST_RUN_ID}`;
  process.env.VAPI_WEBHOOK_SECRET = webhookSecret;

  const app = express();
  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );
  registerCommunicationRoutes(app);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const notice = await seedStudentAndNotice({
      uid: STUDENT_A,
      name: 'Siddharth Nair',
      title: 'Thesis Defense Schedule',
      deadline: '2026-12-30',
    });

    const [jobRow] = await db
      .insert(escalationJobs)
      .values({
        noticeId: notice.id,
        studentUid: STUDENT_A,
        idempotencyKey: `http-wh-job:${TEST_RUN_ID}:${notice.id}`,
        mode: 'live',
        status: 'processing',
        scheduledFor: new Date(),
        maxRetries: 2,
      })
      .returning();

    const [attemptRow] = await db
      .insert(voiceCallAttempts)
      .values({
        escalationJobId: jobRow.id,
        noticeId: notice.id,
        studentUid: STUDENT_A,
        idempotencyKey: `call:${jobRow.id}:attempt:1`,
        mode: 'live',
        provider: 'vapi',
        providerCallId: `vapi-http-${TEST_RUN_ID}`,
        recipientPhone: '+919876543210',
        status: 'ringing',
        outcome: 'pending',
        recordingEnabled: false,
        attemptNumber: 1,
      })
      .returning();

    const postSignedWebhook = async (
      rawJson: string,
      tsSeconds: string,
      sigOverride?: string,
    ) => {
      const rawBuf = Buffer.from(rawJson, 'utf8');
      const sig = sigOverride ?? signVapiPayload(webhookSecret, tsSeconds, rawBuf);
      const reqKey = (() => {
        try {
          const parsed = JSON.parse(rawJson) as {
            message?: { type?: string; timestamp?: string | number; call?: { id?: string } };
          };
          const msgType = parsed.message?.type ?? 'unknown';
          const msgTs = parsed.message?.timestamp !== undefined ? String(parsed.message.timestamp) : '';
          const callId = parsed.message?.call?.id ?? '';
          const rawHash = crypto.createHash('sha256').update(rawBuf).digest('hex').slice(0, 24);
          if (msgType === 'tool-calls' || msgType === 'function-call') {
            return `vapi:req:${msgType}:${tsSeconds || msgTs}:${rawHash}`;
          }
          if (callId && msgTs) return `vapi:${callId}:${msgType}:${msgTs}`;
          return `vapi:req:${msgType}:${tsSeconds}:${rawHash}`;
        } catch {
          return '';
        }
      })();
      if (reqKey && !CREATED_WEBHOOK_KEYS.includes(reqKey)) {
        CREATED_WEBHOOK_KEYS.push(reqKey);
      }
      const resp = await fetch(`${baseUrl}/api/webhooks/vapi`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-timestamp': tsSeconds,
          'x-signature': sig,
        },
        body: rawBuf,
      });
      const json = (await resp.json()) as Record<string, unknown>;
      return { status: resp.status, json };
    };

    const nowSec = () => String(Math.floor(Date.now() / 1000));

    // A. Non-canonical whitespace rawBody verifies cleanly (proves rawBody bytes are used, not re-serialized JSON)
    const statusRaw = `{  "message": { "type": "status-update", "status": "in-progress", "timestamp": "1733580001", "call": { "id": "${attemptRow.providerCallId}", "metadata": { "callAttemptId": ${attemptRow.id}, "studentUid": "${STUDENT_A}", "noticeId": ${notice.id} } } } }`;
    const statusRes1 = await postSignedWebhook(statusRaw, nowSec());
    assert.equal(statusRes1.status, 200);
    assert.equal(statusRes1.json.duplicate, undefined);

    // B. Duplicate status-update webhook event is blocked
    const statusRes2 = await postSignedWebhook(statusRaw, nowSec());
    assert.equal(statusRes2.status, 200);
    assert.equal(statusRes2.json.duplicate, true);

    const startedEvents = await db
      .select()
      .from(communicationEvents)
      .where(
        and(
          eq(communicationEvents.callAttemptId, attemptRow.id),
          eq(communicationEvents.eventType, 'voice_call_started'),
        ),
      );
    assert.equal(startedEvents.length, 1);

    // C. Tampered body with valid signature for original body returns 401
    const origSig = signVapiPayload(webhookSecret, nowSec(), Buffer.from(statusRaw, 'utf8'));
    const tamperedStatusRaw = statusRaw.replace('in-progress', 'completed');
    const tamperedRes = await postSignedWebhook(tamperedStatusRaw, nowSec(), origSig);
    assert.equal(tamperedRes.status, 401);

    // D. Cross-student metadata mismatch is ignored and never updates Student A's call
    const crossStudentRaw = JSON.stringify({
      message: {
        type: 'tool-calls',
        call: {
          id: attemptRow.providerCallId,
          metadata: { callAttemptId: attemptRow.id, studentUid: STUDENT_B, noticeId: notice.id },
        },
        toolCalls: [
          {
            id: `tc-cross-${TEST_RUN_ID}`,
            function: { name: 'verifyStudentIdentity', arguments: JSON.stringify({ confirmed: true }) },
          },
        ],
      },
    });
    const crossRes = await postSignedWebhook(crossStudentRaw, nowSec());
    assert.equal(crossRes.status, 200);
    assert.match(String(crossRes.json.ignored ?? ''), /No matching call attempt/i);

    // E. Duplicate tool-call (verifyStudentIdentity) executes only once even across new HTTP timestamps
    const verifyToolRaw = JSON.stringify({
      message: {
        type: 'tool-calls',
        call: { id: attemptRow.providerCallId, metadata: { callAttemptId: attemptRow.id } },
        toolCalls: [
          {
            id: `tc-verify-${TEST_RUN_ID}`,
            function: { name: 'verifyStudentIdentity', arguments: JSON.stringify({ confirmed: true }) },
          },
        ],
      },
    });
    const tsV1 = String(Math.floor(Date.now() / 1000) - 2);
    const tsV2 = String(Math.floor(Date.now() / 1000) - 1);
    const vRes1 = await postSignedWebhook(verifyToolRaw, tsV1);
    assert.equal(vRes1.status, 200);
    assert.equal(vRes1.json.duplicate, undefined);

    const vRes2 = await postSignedWebhook(verifyToolRaw, tsV2);
    assert.equal(vRes2.status, 200);
    assert.equal(vRes2.json.duplicate, true);

    const verifyEvents = await db
      .select()
      .from(communicationEvents)
      .where(
        and(
          eq(communicationEvents.callAttemptId, attemptRow.id),
          eq(communicationEvents.eventType, 'voice_identity_verified'),
        ),
      );
    assert.equal(verifyEvents.length, 1);

    // F. Duplicate answerNoticeQuestion tool-call executes only once
    const qaToolRaw = JSON.stringify({
      message: {
        type: 'tool-calls',
        call: { id: attemptRow.providerCallId, metadata: { callAttemptId: attemptRow.id } },
        toolCalls: [
          {
            id: `tc-qa-${TEST_RUN_ID}`,
            function: {
              name: 'answerNoticeQuestion',
              arguments: JSON.stringify({ question: 'What is the deadline for this notice?' }),
            },
          },
        ],
      },
    });
    const qaRes1 = await postSignedWebhook(qaToolRaw, String(Math.floor(Date.now() / 1000) - 3));
    assert.equal(qaRes1.status, 200);
    assert.equal(qaRes1.json.duplicate, undefined);

    const qaRes2 = await postSignedWebhook(qaToolRaw, String(Math.floor(Date.now() / 1000) - 1));
    assert.equal(qaRes2.status, 200);
    assert.equal(qaRes2.json.duplicate, true);

    const [attemptAfterQa] = await db
      .select()
      .from(voiceCallAttempts)
      .where(eq(voiceCallAttempts.id, attemptRow.id));
    assert.equal(attemptAfterQa.studentQuestionsJson.length, 1);

    // G. Duplicate recordNoticeAcknowledgement (both same toolCallId AND a second toolCallId) never records acknowledgement twice
    const makeAckRaw = (tcId: string) =>
      JSON.stringify({
        message: {
          type: 'tool-calls',
          call: { id: attemptRow.providerCallId, metadata: { callAttemptId: attemptRow.id } },
          toolCalls: [
            {
              id: tcId,
              function: {
                name: 'recordNoticeAcknowledgement',
                arguments: JSON.stringify({ acknowledged: true, understood: true }),
              },
            },
          ],
        },
      });

    const ackRes1 = await postSignedWebhook(
      makeAckRaw(`tc-ack-1-${TEST_RUN_ID}`),
      String(Math.floor(Date.now() / 1000) - 4),
    );
    assert.equal(ackRes1.status, 200);
    assert.equal(ackRes1.json.duplicate, undefined);

    const [noticeAfterAck1] = await db.select().from(notices).where(eq(notices.id, notice.id));
    assert.equal(noticeAfterAck1.acknowledged, true);
    const firstAckAt = noticeAfterAck1.acknowledgedAt?.toISOString();
    assert.ok(firstAckAt);

    // Same toolCallId replay
    const ackRes2 = await postSignedWebhook(
      makeAckRaw(`tc-ack-1-${TEST_RUN_ID}`),
      String(Math.floor(Date.now() / 1000) - 2),
    );
    assert.equal(ackRes2.status, 200);
    assert.equal(ackRes2.json.duplicate, true);

    // Brand-new toolCallId attempting duplicate acknowledgement
    const ackRes3 = await postSignedWebhook(
      makeAckRaw(`tc-ack-2-${TEST_RUN_ID}`),
      String(Math.floor(Date.now() / 1000) - 1),
    );
    assert.equal(ackRes3.status, 200);
    assert.match(JSON.stringify(ackRes3.json), /already acknowledged/i);

    const [noticeAfterAck3] = await db.select().from(notices).where(eq(notices.id, notice.id));
    assert.equal(noticeAfterAck3.acknowledgedAt?.toISOString(), firstAckAt);

    const ackEvents = await db
      .select()
      .from(communicationEvents)
      .where(
        and(
          eq(communicationEvents.noticeId, notice.id),
          eq(communicationEvents.eventType, 'notice_acknowledged'),
        ),
      );
    assert.equal(ackEvents.length, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (savedSecret !== undefined) process.env.VAPI_WEBHOOK_SECRET = savedSecret;
    else delete process.env.VAPI_WEBHOOK_SECRET;
  }
});


