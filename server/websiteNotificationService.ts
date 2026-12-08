import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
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
} from '../src/db/schema.ts';
import type {
  CommunicationMode,
  NotificationDeliveryDto,
  WebsiteNotificationDeliveryStatus,
} from '../src/types/pingmate.ts';
import {
  computeNextAllowedCallTime,
  generateAckToken,
  getProviderConfigStatus,
} from './communicationUtils.ts';

export function toDeliveryDto(
  row: typeof notificationDeliveries.$inferSelect,
): NotificationDeliveryDto {
  return {
    id: row.id,
    noticeId: row.noticeId,
    studentUid: row.studentUid,
    recipientName: row.recipientName,
    channel: row.channel,
    mode: (row.mode === 'test_mode' ? 'test_mode' : 'live') as CommunicationMode,
    status: row.status as WebsiteNotificationDeliveryStatus,
    failureReason: row.failureReason,
    sentAt: row.sentAt ? row.sentAt.toISOString() : null,
    deliveredAt: row.deliveredAt ? row.deliveredAt.toISOString() : null,
    viewedAt: row.viewedAt ? row.viewedAt.toISOString() : null,
    acknowledgedAt: row.acknowledgedAt ? row.acknowledgedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function ensureCommunicationPreferences(studentUid: string) {
  const existing = await db
    .select()
    .from(communicationPreferences)
    .where(eq(communicationPreferences.studentUid, studentUid))
    .limit(1);

  if (existing[0]) {
    return existing[0];
  }

  const [created] = await db
    .insert(communicationPreferences)
    .values({ studentUid })
    .onConflictDoNothing({ target: communicationPreferences.studentUid })
    .returning();

  if (created) return created;

  const fallback = await db
    .select()
    .from(communicationPreferences)
    .where(eq(communicationPreferences.studentUid, studentUid))
    .limit(1);
  return fallback[0];
}

export async function deliverWebsiteNotification(params: {
  uid: string;
  noticeId: number;
  baseUrl?: string;
  mode?: CommunicationMode;
  scheduleEscalation?: boolean;
  cutoffMinutesOverride?: number;
  createInAppNotification?: boolean;
  createAckToken?: boolean;
}): Promise<{
  delivery: NotificationDeliveryDto;
  escalationJobId: number | null;
  escalationScheduledFor: string | null;
  escalationSkippedReason: string | null;
  ackUrl: string;
  rawToken: string;
}> {
  const [noticeRows, studentRows, prefs] = await Promise.all([
    db
      .select()
      .from(notices)
      .where(and(eq(notices.id, params.noticeId), eq(notices.studentUid, params.uid)))
      .limit(1),
    db.select().from(students).where(eq(students.uid, params.uid)).limit(1),
    ensureCommunicationPreferences(params.uid),
  ]);

  const notice = noticeRows[0];
  if (!notice) {
    throw new Error('Notice not found.');
  }

  const mode: CommunicationMode = params.mode === 'test_mode' ? 'test_mode' : 'live';
  const studentName = studentRows[0]?.fullName?.trim() || studentRows[0]?.email || 'Student';
  const now = new Date();

  if (params.createInAppNotification !== false) {
    const existingBell = await db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.studentUid, params.uid),
          eq(notifications.relatedNoticeId, notice.id),
          eq(notifications.type, 'notice_processed'),
        ),
      )
      .limit(1);

    if (!existingBell[0]) {
      await db.insert(notifications).values({
        studentUid: params.uid,
        type: 'notice_processed',
        title: notice.title,
        message: notice.primaryDeadline
          ? `New academic notice delivered. Deadline: ${notice.primaryDeadline}. Open to review and acknowledge.`
          : 'New academic notice delivered. Open to review and acknowledge.',
        relatedNoticeId: notice.id,
        deliveredAt: now,
        viewedAt: null,
        acknowledgedAt: notice.acknowledged ? notice.acknowledgedAt ?? now : null,
      });
    } else if (existingBell[0].dismissed) {
      await db
        .update(notifications)
        .set({
          dismissed: false,
          deliveredAt: existingBell[0].deliveredAt ?? now,
        })
        .where(eq(notifications.id, existingBell[0].id));
    }
  }

  const [delivery] = await db
    .insert(notificationDeliveries)
    .values({
      noticeId: notice.id,
      studentUid: params.uid,
      recipientName: studentName,
      channel: 'website',
      mode,
      status: notice.acknowledged ? 'acknowledged' : 'delivered',
      sentAt: now,
      deliveredAt: now,
      viewedAt: null,
      acknowledgedAt: notice.acknowledged ? notice.acknowledgedAt ?? now : null,
    })
    .returning();

  let rawToken = '';
  let ackUrl = '';
  if (params.createAckToken) {
    const generated = generateAckToken();
    rawToken = generated.rawToken;
    const base = (params.baseUrl || 'http://localhost:3000').replace(/\/+$/, '');
    ackUrl = `${base}/acknowledge/${rawToken}`;
    await db.insert(acknowledgementTokens).values({
      tokenHash: generated.tokenHash,
      noticeId: notice.id,
      studentUid: params.uid,
      deliveryId: delivery.id,
      mode,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
  }

  await db.insert(communicationEvents).values({
    noticeId: notice.id,
    studentUid: params.uid,
    deliveryId: delivery.id,
    eventType: 'website_notification_delivered',
    actor: mode === 'test_mode' ? 'test_mode' : 'system',
    mode,
    summary: `Website notification delivered for "${notice.title}" (awaiting student view and explicit acknowledgement).`,
  });

  let escalationJobId: number | null = null;
  let escalationScheduledFor: string | null = null;
  let escalationSkippedReason: string | null = null;

  if (params.scheduleEscalation !== false) {
    const providerCfg = getProviderConfigStatus();
    if (notice.acknowledged) {
      escalationSkippedReason = 'Notice is already acknowledged.';
    } else if (prefs.optedOut) {
      escalationSkippedReason = 'Student has opted out of automated Vapi voice calls.';
    } else if (mode === 'live' && !prefs.voiceConsent) {
      escalationSkippedReason = 'Student has not granted Vapi voice call consent.';
    } else if (mode === 'live' && !providerCfg.vapiConfigured) {
      escalationSkippedReason = 'Vapi voice integration is Not configured.';
    } else if (mode === 'live' && !providerCfg.vapiOutboundCallsEnabled) {
      escalationSkippedReason =
        'Real Vapi outbound calls are disabled (VAPI_OUTBOUND_CALLS_ENABLED=false).';
    } else {
      const activeExisting = await db
        .select()
        .from(escalationJobs)
        .where(
          and(
            eq(escalationJobs.noticeId, notice.id),
            eq(escalationJobs.studentUid, params.uid),
            eq(escalationJobs.mode, mode),
            inArray(escalationJobs.status, [
              'pending',
              'processing',
              'retry_scheduled',
              'blocked_quiet_hours',
            ]),
          ),
        )
        .limit(1);

      if (activeExisting[0]) {
        escalationJobId = activeExisting[0].id;
        escalationScheduledFor = activeExisting[0].scheduledFor.toISOString();
      } else {
        const cutoffMins =
          typeof params.cutoffMinutesOverride === 'number' && params.cutoffMinutesOverride >= 0
            ? params.cutoffMinutesOverride
            : prefs.escalationCutoffMinutes;
        const rawTarget = new Date(Date.now() + cutoffMins * 60_000);
        const scheduled =
          mode === 'live'
            ? computeNextAllowedCallTime(
                rawTarget,
                prefs.quietHoursStart,
                prefs.quietHoursEnd,
                prefs.timezone,
              )
            : rawTarget;
        const idempotencyKey = `esc:${mode}:${notice.id}:${params.uid}:del-${delivery.id}`;

        const [job] = await db
          .insert(escalationJobs)
          .values({
            noticeId: notice.id,
            studentUid: params.uid,
            deliveryId: delivery.id,
            idempotencyKey,
            mode,
            status: 'pending',
            scheduledFor: scheduled,
            maxRetries: prefs.maxCallRetries,
          })
          .onConflictDoNothing({ target: escalationJobs.idempotencyKey })
          .returning();

        if (job) {
          escalationJobId = job.id;
          escalationScheduledFor = job.scheduledFor.toISOString();
          await db.insert(communicationEvents).values({
            noticeId: notice.id,
            studentUid: params.uid,
            deliveryId: delivery.id,
            escalationJobId: job.id,
            eventType: 'escalation_scheduled',
            actor: mode === 'test_mode' ? 'test_mode' : 'system',
            mode,
            summary: `Scheduled Mate Voice (Vapi) escalation #${job.id} for ${job.scheduledFor.toISOString()} if unacknowledged.`,
            metadataJson: { cutoffMinutes: cutoffMins },
          });
        }
      }
    }
  }

  return {
    delivery: toDeliveryDto(delivery),
    escalationJobId,
    escalationScheduledFor,
    escalationSkippedReason,
    ackUrl,
    rawToken,
  };
}

export async function markWebsiteNotificationViewed(params: {
  uid: string;
  noticeId?: number;
  notificationId?: number;
  actor?: string;
}): Promise<{
  viewedAt: string;
  updatedNotifications: number;
  updatedDeliveries: number;
  latestDelivery: NotificationDeliveryDto | null;
}> {
  const now = new Date();
  let targetNoticeId = params.noticeId ?? null;
  let updatedNotifications = 0;

  if (params.notificationId) {
    const existingNotifRows = await db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.id, params.notificationId),
          eq(notifications.studentUid, params.uid),
        ),
      )
      .limit(1);

    if (!existingNotifRows[0]) {
      throw new Error('Notification not found.');
    }
    targetNoticeId = targetNoticeId ?? existingNotifRows[0].relatedNoticeId ?? null;

    if (!existingNotifRows[0].viewedAt) {
      await db
        .update(notifications)
        .set({ viewedAt: now })
        .where(
          and(
            eq(notifications.id, params.notificationId),
            eq(notifications.studentUid, params.uid),
            isNull(notifications.viewedAt),
          ),
        );
      updatedNotifications++;
    }
  }

  if (targetNoticeId) {
    const noticeNotifsUpdated = await db
      .update(notifications)
      .set({ viewedAt: now })
      .where(
        and(
          eq(notifications.studentUid, params.uid),
          eq(notifications.relatedNoticeId, targetNoticeId),
          isNull(notifications.viewedAt),
        ),
      )
      .returning();
    updatedNotifications += noticeNotifsUpdated.length;
  }

  let updatedDeliveries = 0;
  let latestDelivery: NotificationDeliveryDto | null = null;

  if (targetNoticeId) {
    // IMPORTANT: Viewing a website notification NEVER marks the notice as acknowledged.
    const unviewedDeliveries = await db
      .update(notificationDeliveries)
      .set({
        viewedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(notificationDeliveries.studentUid, params.uid),
          eq(notificationDeliveries.noticeId, targetNoticeId),
          isNull(notificationDeliveries.viewedAt),
        ),
      )
      .returning();

    for (const del of unviewedDeliveries) {
      if (del.status === 'delivered' || del.status === 'pending') {
        await db
          .update(notificationDeliveries)
          .set({ status: 'viewed', updatedAt: now })
          .where(eq(notificationDeliveries.id, del.id));
      }
    }

    updatedDeliveries = unviewedDeliveries.length;

    if (unviewedDeliveries.length > 0) {
      const latestDel = unviewedDeliveries[0];
      await db.insert(communicationEvents).values({
        noticeId: targetNoticeId,
        studentUid: params.uid,
        deliveryId: latestDel.id,
        eventType: 'website_notification_viewed',
        actor: params.actor ?? 'student',
        mode: (latestDel.mode === 'test_mode' ? 'test_mode' : 'live') as CommunicationMode,
        summary:
          'Website notification opened/viewed by student (does NOT count as active acknowledgement).',
      });
    }

    const latestRows = await db
      .select()
      .from(notificationDeliveries)
      .where(
        and(
          eq(notificationDeliveries.studentUid, params.uid),
          eq(notificationDeliveries.noticeId, targetNoticeId),
        ),
      )
      .orderBy(desc(notificationDeliveries.createdAt))
      .limit(1);

    if (latestRows[0]) {
      latestDelivery = toDeliveryDto(latestRows[0]);
    }
  }

  return {
    viewedAt: now.toISOString(),
    updatedNotifications,
    updatedDeliveries,
    latestDelivery,
  };
}
