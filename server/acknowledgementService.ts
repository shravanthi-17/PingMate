import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  acknowledgementTokens,
  communicationEvents,
  escalationJobs,
  notices,
  notificationDeliveries,
  notifications,
  students,
} from '../src/db/schema.ts';
import type { CommunicationMode } from '../src/types/pingmate.ts';
import { hashAckToken } from './communicationUtils.ts';

export type AckChannel = 'website_link' | 'voice_call' | 'app' | 'test_simulation';

export interface TokenAckResult {
  ok: boolean;
  status: 'acknowledged' | 'already_acknowledged' | 'expired' | 'invalid';
  message: string;
  noticeTitle: string;
  primaryDeadline: string;
  acknowledgedAt: string | null;
  cancelledEscalations: number;
  mode?: CommunicationMode;
}

export async function cancelPendingEscalationsForNotice(params: {
  noticeId: number;
  studentUid: string;
  reason: string;
  actor: string;
  mode?: CommunicationMode;
}): Promise<number> {
  const now = new Date();
  const activeStatuses = ['pending', 'retry_scheduled', 'blocked_quiet_hours'];
  const cancelledRows = await db
    .update(escalationJobs)
    .set({
      status: 'cancelled_acknowledged',
      completedAt: now,
      lastError: params.reason,
      updatedAt: now,
    })
    .where(
      and(
        eq(escalationJobs.noticeId, params.noticeId),
        eq(escalationJobs.studentUid, params.studentUid),
        inArray(escalationJobs.status, activeStatuses),
      ),
    )
    .returning();

  for (const job of cancelledRows) {
    await db.insert(communicationEvents).values({
      noticeId: params.noticeId,
      studentUid: params.studentUid,
      escalationJobId: job.id,
      deliveryId: job.deliveryId,
      eventType: 'escalation_cancelled_acknowledged',
      actor: params.actor,
      mode: (params.mode ?? job.mode) as CommunicationMode,
      summary: params.reason,
      metadataJson: { jobId: job.id },
    });
  }

  return cancelledRows.length;
}

export async function markNoticeAcknowledgedFromChannel(params: {
  noticeId: number;
  studentUid: string;
  channel: AckChannel;
  deliveryId?: number | null;
  callAttemptId?: number | null;
  actor?: string;
  mode?: CommunicationMode;
}): Promise<{
  noticeTitle: string;
  primaryDeadline: string;
  acknowledgedAt: Date;
  cancelledEscalations: number;
  alreadyAcknowledged: boolean;
}> {
  const now = new Date();
  const actor =
    params.actor ??
    (params.channel === 'voice_call'
      ? 'vapi_webhook'
      : params.channel === 'test_simulation'
        ? 'test_mode'
        : 'student');

  const result = await db.transaction(async (tx) => {
    const existingNoticeRows = await tx
      .select()
      .from(notices)
      .where(and(eq(notices.id, params.noticeId), eq(notices.studentUid, params.studentUid)))
      .limit(1);

    const existingNotice = existingNoticeRows[0];
    if (!existingNotice) {
      throw new Error('Associated notice was not found.');
    }

    // Atomically claim the transition from unacknowledged -> acknowledged so concurrent
    // webhook/link requests cannot record acknowledgement twice.
    // It NEVER marks linked tasks as completed.
    const claimedAckRows = await tx
      .update(notices)
      .set({
        acknowledged: true,
        acknowledgedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(notices.id, existingNotice.id),
          eq(notices.studentUid, params.studentUid),
          eq(notices.acknowledged, false),
        ),
      )
      .returning();

    const alreadyAcknowledged = claimedAckRows.length === 0;
    const notice = claimedAckRows[0] ?? existingNotice;
    const ackAt =
      alreadyAcknowledged && notice.acknowledgedAt ? notice.acknowledgedAt : now;

    if (params.deliveryId) {
      await tx
        .update(notificationDeliveries)
        .set({
          status: 'acknowledged',
          acknowledgedAt: ackAt,
          updatedAt: now,
        })
        .where(
          and(
            eq(notificationDeliveries.id, params.deliveryId),
            eq(notificationDeliveries.studentUid, params.studentUid),
            isNull(notificationDeliveries.acknowledgedAt),
          ),
        );
    } else {
      await tx
        .update(notificationDeliveries)
        .set({
          status: 'acknowledged',
          acknowledgedAt: ackAt,
          updatedAt: now,
        })
        .where(
          and(
            eq(notificationDeliveries.noticeId, notice.id),
            eq(notificationDeliveries.studentUid, params.studentUid),
            isNull(notificationDeliveries.acknowledgedAt),
          ),
        );
    }

    await tx
      .update(notifications)
      .set({
        acknowledgedAt: ackAt,
      })
      .where(
        and(
          eq(notifications.relatedNoticeId, notice.id),
          eq(notifications.studentUid, params.studentUid),
          isNull(notifications.acknowledgedAt),
        ),
      );

    const activeStatuses = ['pending', 'retry_scheduled', 'blocked_quiet_hours'];
    const cancelledRows = await tx
      .update(escalationJobs)
      .set({
        status: 'cancelled_acknowledged',
        completedAt: now,
        lastError: `Cancelled because notice was acknowledged via ${params.channel}.`,
        updatedAt: now,
      })
      .where(
        and(
          eq(escalationJobs.noticeId, notice.id),
          eq(escalationJobs.studentUid, params.studentUid),
          inArray(escalationJobs.status, activeStatuses),
        ),
      )
      .returning();

    await tx.insert(communicationEvents).values({
      noticeId: notice.id,
      studentUid: params.studentUid,
      deliveryId: params.deliveryId ?? null,
      callAttemptId: params.callAttemptId ?? null,
      eventType: alreadyAcknowledged ? 'acknowledgement_duplicate_ignored' : 'notice_acknowledged',
      actor,
      mode: params.mode ?? 'live',
      summary: alreadyAcknowledged
        ? `Notice "${notice.title}" was already acknowledged earlier; duplicate request ignored.`
        : `Notice "${notice.title}" acknowledged via ${params.channel.replace(/_/g, ' ')}.`,
      metadataJson: {
        channel: params.channel,
        cancelledEscalations: cancelledRows.length,
      },
    });

    for (const job of cancelledRows) {
      await tx.insert(communicationEvents).values({
        noticeId: notice.id,
        studentUid: params.studentUid,
        deliveryId: job.deliveryId,
        escalationJobId: job.id,
        eventType: 'escalation_cancelled_acknowledged',
        actor,
        mode: (params.mode ?? job.mode) as CommunicationMode,
        summary: `Pending voice call escalation #${job.id} cancelled after notice acknowledgement.`,
        metadataJson: { channel: params.channel },
      });
    }

    return {
      noticeTitle: notice.title,
      primaryDeadline: notice.primaryDeadline || 'Not specified',
      acknowledgedAt: ackAt,
      cancelledEscalations: cancelledRows.length,
      alreadyAcknowledged,
    };
  });

  return result;
}

export async function inspectAcknowledgementToken(rawToken: string): Promise<{
  valid: boolean;
  status: 'ready' | 'already_acknowledged' | 'expired' | 'invalid';
  noticeTitle: string;
  primaryDeadline: string;
  studentFirstName: string;
  acknowledgedAt: string | null;
  mode?: CommunicationMode;
}> {
  const clean = rawToken.trim();
  if (!clean || clean.length < 16) {
    return {
      valid: false,
      status: 'invalid',
      noticeTitle: '',
      primaryDeadline: 'Not specified',
      studentFirstName: '',
      acknowledgedAt: null,
    };
  }

  const tokenHash = hashAckToken(clean);
  const rows = await db
    .select()
    .from(acknowledgementTokens)
    .where(eq(acknowledgementTokens.tokenHash, tokenHash))
    .limit(1);

  const tokenRow = rows[0];
  if (!tokenRow) {
    return {
      valid: false,
      status: 'invalid',
      noticeTitle: '',
      primaryDeadline: 'Not specified',
      studentFirstName: '',
      acknowledgedAt: null,
    };
  }

  const [noticeRows, studentRows] = await Promise.all([
    db
      .select()
      .from(notices)
      .where(and(eq(notices.id, tokenRow.noticeId), eq(notices.studentUid, tokenRow.studentUid)))
      .limit(1),
    db.select().from(students).where(eq(students.uid, tokenRow.studentUid)).limit(1),
  ]);

  const notice = noticeRows[0];
  if (!notice) {
    return {
      valid: false,
      status: 'invalid',
      noticeTitle: '',
      primaryDeadline: 'Not specified',
      studentFirstName: '',
      acknowledgedAt: null,
    };
  }

  const fullName = studentRows[0]?.fullName?.trim() || 'Student';
  const studentFirstName = fullName.split(/\s+/)[0] || 'Student';

  if (tokenRow.usedAt || notice.acknowledged) {
    return {
      valid: true,
      status: 'already_acknowledged',
      noticeTitle: notice.title,
      primaryDeadline: notice.primaryDeadline || 'Not specified',
      studentFirstName,
      acknowledgedAt: (tokenRow.usedAt ?? notice.acknowledgedAt ?? new Date()).toISOString(),
      mode: tokenRow.mode as CommunicationMode,
    };
  }

  if (tokenRow.expiresAt.getTime() < Date.now()) {
    return {
      valid: false,
      status: 'expired',
      noticeTitle: notice.title,
      primaryDeadline: notice.primaryDeadline || 'Not specified',
      studentFirstName,
      acknowledgedAt: null,
      mode: tokenRow.mode as CommunicationMode,
    };
  }

  return {
    valid: true,
    status: 'ready',
    noticeTitle: notice.title,
    primaryDeadline: notice.primaryDeadline || 'Not specified',
    studentFirstName,
    acknowledgedAt: null,
    mode: tokenRow.mode as CommunicationMode,
  };
}

export async function consumeAcknowledgementToken(
  rawToken: string,
  channelOverride?: AckChannel,
): Promise<TokenAckResult> {
  const clean = rawToken.trim();
  if (!clean || clean.length < 16) {
    return {
      ok: false,
      status: 'invalid',
      message: 'This acknowledgement link is invalid or incomplete.',
      noticeTitle: '',
      primaryDeadline: 'Not specified',
      acknowledgedAt: null,
      cancelledEscalations: 0,
    };
  }

  const tokenHash = hashAckToken(clean);
  const rows = await db
    .select()
    .from(acknowledgementTokens)
    .where(eq(acknowledgementTokens.tokenHash, tokenHash))
    .limit(1);

  const tokenRow = rows[0];
  if (!tokenRow) {
    return {
      ok: false,
      status: 'invalid',
      message: 'This acknowledgement link is invalid or no longer exists.',
      noticeTitle: '',
      primaryDeadline: 'Not specified',
      acknowledgedAt: null,
      cancelledEscalations: 0,
    };
  }

  const noticeRows = await db
    .select()
    .from(notices)
    .where(and(eq(notices.id, tokenRow.noticeId), eq(notices.studentUid, tokenRow.studentUid)))
    .limit(1);

  const notice = noticeRows[0];
  if (!notice) {
    return {
      ok: false,
      status: 'invalid',
      message: 'The notice linked to this acknowledgement could not be found.',
      noticeTitle: '',
      primaryDeadline: 'Not specified',
      acknowledgedAt: null,
      cancelledEscalations: 0,
    };
  }

  if (tokenRow.usedAt) {
    return {
      ok: true,
      status: 'already_acknowledged',
      message: 'This notice has already been acknowledged. No duplicate action was taken.',
      noticeTitle: notice.title,
      primaryDeadline: notice.primaryDeadline || 'Not specified',
      acknowledgedAt: tokenRow.usedAt.toISOString(),
      cancelledEscalations: 0,
      mode: tokenRow.mode as CommunicationMode,
    };
  }

  if (tokenRow.expiresAt.getTime() < Date.now()) {
    return {
      ok: false,
      status: 'expired',
      message: 'This acknowledgement link has expired. Please open PingMate to acknowledge the notice.',
      noticeTitle: notice.title,
      primaryDeadline: notice.primaryDeadline || 'Not specified',
      acknowledgedAt: null,
      cancelledEscalations: 0,
      mode: tokenRow.mode as CommunicationMode,
    };
  }

  const channel: AckChannel =
    channelOverride ?? (tokenRow.mode === 'test_mode' ? 'test_simulation' : 'website_link');

  const now = new Date();
  const claimed = await db
    .update(acknowledgementTokens)
    .set({
      usedAt: now,
      acknowledgedChannel: channel,
    })
    .where(and(eq(acknowledgementTokens.id, tokenRow.id), isNull(acknowledgementTokens.usedAt)))
    .returning();

  if (!claimed[0]) {
    const refreshed = await db
      .select()
      .from(notices)
      .where(and(eq(notices.id, notice.id), eq(notices.studentUid, tokenRow.studentUid)))
      .limit(1);
    return {
      ok: true,
      status: 'already_acknowledged',
      message: 'This notice has already been acknowledged. No duplicate action was taken.',
      noticeTitle: notice.title,
      primaryDeadline: notice.primaryDeadline || 'Not specified',
      acknowledgedAt: (refreshed[0]?.acknowledgedAt ?? now).toISOString(),
      cancelledEscalations: 0,
      mode: tokenRow.mode as CommunicationMode,
    };
  }

  const ackResult = await markNoticeAcknowledgedFromChannel({
    noticeId: tokenRow.noticeId,
    studentUid: tokenRow.studentUid,
    channel,
    deliveryId: tokenRow.deliveryId,
    mode: tokenRow.mode as CommunicationMode,
    actor: tokenRow.mode === 'test_mode' ? 'test_mode' : 'student',
  });

  return {
    ok: true,
    status: ackResult.alreadyAcknowledged ? 'already_acknowledged' : 'acknowledged',
    message: ackResult.alreadyAcknowledged
      ? 'This notice was already acknowledged.'
      : 'Thank you. Notice acknowledged and pending reminder calls have been cancelled.',
    noticeTitle: ackResult.noticeTitle,
    primaryDeadline: ackResult.primaryDeadline,
    acknowledgedAt: ackResult.acknowledgedAt.toISOString(),
    cancelledEscalations: ackResult.cancelledEscalations,
    mode: tokenRow.mode as CommunicationMode,
  };
}
