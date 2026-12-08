import crypto from 'crypto';
import type { Express, Request, Response } from 'express';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  communicationEvents,
  communicationPreferences,
  escalationJobs,
  notices,
  notificationDeliveries,
  students,
  voiceCallAttempts,
} from '../src/db/schema.ts';
import { requireAuth, type AuthRequest } from '../src/middleware/auth.ts';
import type {
  CommunicationEventDto,
  CommunicationMode,
  CommunicationPreferencesDto,
  NoticeCategory,
  NoticeCommunicationSummaryDto,
  PriorityLevel,
  SavedNotice,
} from '../src/types/pingmate.ts';
import {
  cancelPendingEscalationsForNotice,
  consumeAcknowledgementToken,
  inspectAcknowledgementToken,
} from './acknowledgementService.ts';
import {
  buildAppBaseUrl,
  getProviderConfigStatus,
  normalizeE164Phone,
  sanitizeHHMM,
  sanitizeTimezone,
  verifyVapiWebhookSignature,
} from './communicationUtils.ts';
import {
  handleCallFailureAndScheduleRetry,
  processSingleEscalationJob,
  scheduleEscalationJob,
  toEscalationJobDto,
} from './escalationEngine.ts';
import {
  buildMateVoiceOpeningBriefing,
  processTestVoiceTurn,
  processVapiWebhookPayload,
  toCallAttemptDto,
  validateVapiAssistantResources,
} from './mateVoiceService.ts';
import {
  deliverWebsiteNotification,
  ensureCommunicationPreferences,
  markWebsiteNotificationViewed,
  toDeliveryDto,
} from './websiteNotificationService.ts';
import { GeminiServiceError } from './geminiService.ts';

type RawBodyRequest = Request & { rawBody?: Buffer };

function parsePositiveId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function toPreferencesDto(
  row: typeof communicationPreferences.$inferSelect,
): CommunicationPreferencesDto {
  return {
    id: row.id,
    studentUid: row.studentUid,
    voicePhoneNumber: row.voicePhoneNumber,
    voiceConsent: row.voiceConsent,
    callRecordingConsent: row.callRecordingConsent,
    optedOut: row.optedOut,
    preferredLanguage: row.preferredLanguage,
    quietHoursStart: row.quietHoursStart,
    quietHoursEnd: row.quietHoursEnd,
    timezone: row.timezone,
    escalationCutoffMinutes: row.escalationCutoffMinutes,
    maxCallRetries: row.maxCallRetries,
    autoNotifyOnNewNotice: row.autoNotifyOnNewNotice,
    testModeEnabled: row.testModeEnabled,
    sandboxPhoneNumber: row.sandboxPhoneNumber,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toEventDto(row: typeof communicationEvents.$inferSelect): CommunicationEventDto {
  return {
    id: row.id,
    noticeId: row.noticeId,
    studentUid: row.studentUid,
    deliveryId: row.deliveryId,
    escalationJobId: row.escalationJobId,
    callAttemptId: row.callAttemptId,
    eventType: row.eventType,
    actor: row.actor,
    mode: (row.mode === 'test_mode' ? 'test_mode' : 'live') as CommunicationMode,
    summary: row.summary,
    metadataJson: row.metadataJson ?? {},
    createdAt: row.createdAt.toISOString(),
  };
}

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

function sendRouteError(res: Response, err: unknown, fallbackMessage: string) {
  if (err instanceof GeminiServiceError) {
    res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
      quotaCategory: err.quotaCategory,
      retryable: err.retryable,
    });
    return;
  }
  const msg = err instanceof Error ? err.message : fallbackMessage;
  const status = msg.toLowerCase().includes('not found') ? 404 : 400;
  res.status(status).json({ error: msg || fallbackMessage });
}

export function registerCommunicationRoutes(app: Express) {
  // -------------------------------------------------------------------------
  // Configuration Status & Student Communication Preferences
  // -------------------------------------------------------------------------

  app.get('/api/communications/config-status', requireAuth, (_req: AuthRequest, res) => {
    res.json({ config: getProviderConfigStatus() });
  });

  app.post('/api/communications/vapi/validate', requireAuth, async (req: AuthRequest, res) => {
    try {
      const validation = await validateVapiAssistantResources({
        baseUrl: buildAppBaseUrl(req),
        force: true,
      });
      res.json({
        validation,
        config: getProviderConfigStatus(),
      });
    } catch (err) {
      sendRouteError(res, err, 'Unable to validate Vapi Mate Voice resources.');
    }
  });

  app.get('/api/communications/preferences', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const prefs = await ensureCommunicationPreferences(uid);
      res.json({
        preferences: toPreferencesDto(prefs),
        config: getProviderConfigStatus(),
      });
    } catch (err) {
      sendRouteError(res, err, 'Unable to load communication preferences.');
    }
  });

  app.put('/api/communications/preferences', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const existing = await ensureCommunicationPreferences(uid);
      const body = (req.body ?? {}) as Record<string, unknown>;

      let voicePhoneNumber = existing.voicePhoneNumber;
      if (typeof body.voicePhoneNumber === 'string') {
        const trimmed = body.voicePhoneNumber.trim();
        if (!trimmed) {
          voicePhoneNumber = '';
        } else {
          const normalized = normalizeE164Phone(trimmed);
          if (!normalized) {
            res.status(400).json({
              error: 'Voice phone number must be in valid E.164 format (for example, +919876543210).',
            });
            return;
          }
          voicePhoneNumber = normalized;
        }
      }

      let sandboxPhoneNumber = existing.sandboxPhoneNumber;
      if (typeof body.sandboxPhoneNumber === 'string') {
        const trimmed = body.sandboxPhoneNumber.trim();
        if (!trimmed) {
          sandboxPhoneNumber = '';
        } else {
          const normalized = normalizeE164Phone(trimmed);
          if (!normalized) {
            res.status(400).json({
              error: 'Sandbox phone number must be in valid E.164 format (for example, +15551234567).',
            });
            return;
          }
          sandboxPhoneNumber = normalized;
        }
      }

      const optedOut =
        typeof body.optedOut === 'boolean' ? body.optedOut : existing.optedOut;
      const cutoffRaw = Number(body.escalationCutoffMinutes);
      const escalationCutoffMinutes = Number.isFinite(cutoffRaw)
        ? Math.max(0, Math.min(10080, Math.round(cutoffRaw)))
        : existing.escalationCutoffMinutes;
      const retriesRaw = Number(body.maxCallRetries);
      const maxCallRetries = Number.isFinite(retriesRaw)
        ? Math.max(0, Math.min(5, Math.round(retriesRaw)))
        : existing.maxCallRetries;

      const [updated] = await db
        .update(communicationPreferences)
        .set({
          voicePhoneNumber,
          sandboxPhoneNumber,
          voiceConsent:
            typeof body.voiceConsent === 'boolean' ? body.voiceConsent : existing.voiceConsent,
          callRecordingConsent:
            typeof body.callRecordingConsent === 'boolean'
              ? body.callRecordingConsent
              : existing.callRecordingConsent,
          optedOut,
          preferredLanguage:
            typeof body.preferredLanguage === 'string' && body.preferredLanguage.trim()
              ? body.preferredLanguage.trim().slice(0, 12)
              : existing.preferredLanguage,
          quietHoursStart: sanitizeHHMM(body.quietHoursStart, existing.quietHoursStart),
          quietHoursEnd: sanitizeHHMM(body.quietHoursEnd, existing.quietHoursEnd),
          timezone:
            typeof body.timezone === 'string'
              ? sanitizeTimezone(body.timezone)
              : existing.timezone,
          escalationCutoffMinutes,
          maxCallRetries,
          autoNotifyOnNewNotice:
            typeof body.autoNotifyOnNewNotice === 'boolean'
              ? body.autoNotifyOnNewNotice
              : existing.autoNotifyOnNewNotice,
          testModeEnabled:
            typeof body.testModeEnabled === 'boolean'
              ? body.testModeEnabled
              : existing.testModeEnabled,
          updatedAt: new Date(),
        })
        .where(eq(communicationPreferences.studentUid, uid))
        .returning();

      if (optedOut && !existing.optedOut) {
        await db
          .update(escalationJobs)
          .set({
            status: 'blocked_opt_out',
            lastError: 'Student opted out in Communication Preferences.',
            completedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(escalationJobs.studentUid, uid),
              inArray(escalationJobs.status, ['pending', 'retry_scheduled', 'blocked_quiet_hours']),
            ),
          );
      }

      res.json({
        preferences: toPreferencesDto(updated),
        config: getProviderConfigStatus(),
      });
    } catch (err) {
      sendRouteError(res, err, 'Unable to update communication preferences.');
    }
  });

  // -------------------------------------------------------------------------
  // Communication History & Audit Timeline (Strict Student Ownership)
  // -------------------------------------------------------------------------

  app.get('/api/communications/history', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const [studentRows, noticeRows, deliveries, escalations, callAttempts, events] =
        await Promise.all([
          db.select().from(students).where(eq(students.uid, uid)).limit(1),
          db
            .select()
            .from(notices)
            .where(eq(notices.studentUid, uid))
            .orderBy(desc(notices.createdAt)),
          db
            .select()
            .from(notificationDeliveries)
            .where(eq(notificationDeliveries.studentUid, uid))
            .orderBy(desc(notificationDeliveries.createdAt)),
          db
            .select()
            .from(escalationJobs)
            .where(eq(escalationJobs.studentUid, uid))
            .orderBy(desc(escalationJobs.createdAt)),
          db
            .select()
            .from(voiceCallAttempts)
            .where(eq(voiceCallAttempts.studentUid, uid))
            .orderBy(desc(voiceCallAttempts.createdAt)),
          db
            .select()
            .from(communicationEvents)
            .where(eq(communicationEvents.studentUid, uid))
            .orderBy(desc(communicationEvents.createdAt))
            .limit(150),
        ]);

      const recipientName =
        studentRows[0]?.fullName?.trim() || studentRows[0]?.email || 'Student';

      const summaries: NoticeCommunicationSummaryDto[] = noticeRows.map((n) => {
        const latestDeliveryRow = deliveries.find((d) => d.noticeId === n.id) ?? null;
        const latestEscalationRow = escalations.find((e) => e.noticeId === n.id) ?? null;
        const latestCallRow = callAttempts.find((c) => c.noticeId === n.id) ?? null;
        const noticeEvents = events.filter((ev) => ev.noticeId === n.id).slice(0, 20);

        return {
          noticeId: n.id,
          noticeTitle: n.title,
          primaryDeadline: n.primaryDeadline || '',
          acknowledged: n.acknowledged,
          acknowledgedAt: n.acknowledgedAt ? n.acknowledgedAt.toISOString() : null,
          recipientName,
          latestDelivery: latestDeliveryRow ? toDeliveryDto(latestDeliveryRow) : null,
          latestEscalation: latestEscalationRow ? toEscalationJobDto(latestEscalationRow) : null,
          latestCallAttempt: latestCallRow ? toCallAttemptDto(latestCallRow) : null,
          events: noticeEvents.map(toEventDto),
        };
      });

      res.json({
        summaries,
        recentEvents: events.slice(0, 50).map(toEventDto),
        config: getProviderConfigStatus(),
      });
    } catch (err) {
      sendRouteError(res, err, 'Unable to load communication history.');
    }
  });

  app.get('/api/communications/notices/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const noticeId = parsePositiveId(req.params.id);
      if (!noticeId) {
        res.status(400).json({ error: 'Invalid notice ID.' });
        return;
      }

      const [noticeRows, studentRows, deliveries, escalations, calls, events] = await Promise.all([
        db
          .select()
          .from(notices)
          .where(and(eq(notices.id, noticeId), eq(notices.studentUid, uid)))
          .limit(1),
        db.select().from(students).where(eq(students.uid, uid)).limit(1),
        db
          .select()
          .from(notificationDeliveries)
          .where(
            and(
              eq(notificationDeliveries.noticeId, noticeId),
              eq(notificationDeliveries.studentUid, uid),
            ),
          )
          .orderBy(desc(notificationDeliveries.createdAt)),
        db
          .select()
          .from(escalationJobs)
          .where(
            and(eq(escalationJobs.noticeId, noticeId), eq(escalationJobs.studentUid, uid)),
          )
          .orderBy(desc(escalationJobs.createdAt)),
        db
          .select()
          .from(voiceCallAttempts)
          .where(
            and(eq(voiceCallAttempts.noticeId, noticeId), eq(voiceCallAttempts.studentUid, uid)),
          )
          .orderBy(desc(voiceCallAttempts.createdAt)),
        db
          .select()
          .from(communicationEvents)
          .where(
            and(
              eq(communicationEvents.noticeId, noticeId),
              eq(communicationEvents.studentUid, uid),
            ),
          )
          .orderBy(desc(communicationEvents.createdAt))
          .limit(40),
      ]);

      const n = noticeRows[0];
      if (!n) {
        res.status(404).json({ error: 'Notice not found.' });
        return;
      }

      const recipientName =
        studentRows[0]?.fullName?.trim() || studentRows[0]?.email || 'Student';

      res.json({
        summary: {
          noticeId: n.id,
          noticeTitle: n.title,
          primaryDeadline: n.primaryDeadline || '',
          acknowledged: n.acknowledged,
          acknowledgedAt: n.acknowledgedAt ? n.acknowledgedAt.toISOString() : null,
          recipientName,
          latestDelivery: deliveries[0] ? toDeliveryDto(deliveries[0]) : null,
          latestEscalation: escalations[0] ? toEscalationJobDto(escalations[0]) : null,
          latestCallAttempt: calls[0] ? toCallAttemptDto(calls[0]) : null,
          events: events.map(toEventDto),
        } satisfies NoticeCommunicationSummaryDto,
        deliveries: deliveries.map(toDeliveryDto),
        escalations: escalations.map(toEscalationJobDto),
        callAttempts: calls.map(toCallAttemptDto),
        events: events.map(toEventDto),
      });
    } catch (err) {
      sendRouteError(res, err, 'Unable to load notice communication details.');
    }
  });

  // -------------------------------------------------------------------------
  // Website Notification Delivery, View Tracking & Live Vapi Scheduling
  // -------------------------------------------------------------------------

  app.post('/api/notices/:id/notify-website', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const noticeId = parsePositiveId(req.params.id);
      if (!noticeId) {
        res.status(400).json({ error: 'Invalid notice ID.' });
        return;
      }

      const body = (req.body ?? {}) as {
        mode?: 'live' | 'test_mode';
        cutoffMinutesOverride?: number;
        scheduleEscalation?: boolean;
        createAckToken?: boolean;
      };
      const mode: CommunicationMode = body.mode === 'test_mode' ? 'test_mode' : 'live';

      const result = await deliverWebsiteNotification({
        uid,
        noticeId,
        baseUrl: buildAppBaseUrl(req),
        mode,
        cutoffMinutesOverride:
          typeof body.cutoffMinutesOverride === 'number'
            ? body.cutoffMinutesOverride
            : undefined,
        scheduleEscalation: body.scheduleEscalation,
        createAckToken: body.createAckToken,
      });

      res.json(result);
    } catch (err) {
      sendRouteError(res, err, 'Unable to deliver website notification.');
    }
  });

  app.post('/api/notices/:id/view', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const noticeId = parsePositiveId(req.params.id);
      if (!noticeId) {
        res.status(400).json({ error: 'Invalid notice ID.' });
        return;
      }

      const noticeRows = await db
        .select({ id: notices.id })
        .from(notices)
        .where(and(eq(notices.id, noticeId), eq(notices.studentUid, uid)))
        .limit(1);

      if (!noticeRows[0]) {
        res.status(404).json({ error: 'Notice not found.' });
        return;
      }

      const result = await markWebsiteNotificationViewed({
        uid,
        noticeId,
        actor: 'student',
      });
      res.json(result);
    } catch (err) {
      sendRouteError(res, err, 'Unable to record notice view.');
    }
  });

  app.post('/api/notices/:id/schedule-escalation', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const noticeId = parsePositiveId(req.params.id);
      if (!noticeId) {
        res.status(400).json({ error: 'Invalid notice ID.' });
        return;
      }

      const body = (req.body ?? {}) as {
        mode?: 'live' | 'test_mode';
        cutoffMinutesOverride?: number;
      };
      const mode: CommunicationMode = body.mode === 'test_mode' ? 'test_mode' : 'live';

      const latestDeliveries = await db
        .select()
        .from(notificationDeliveries)
        .where(
          and(
            eq(notificationDeliveries.noticeId, noticeId),
            eq(notificationDeliveries.studentUid, uid),
          ),
        )
        .orderBy(desc(notificationDeliveries.createdAt))
        .limit(1);

      const scheduled = await scheduleEscalationJob({
        noticeId,
        studentUid: uid,
        deliveryId: latestDeliveries[0]?.id ?? null,
        mode,
        cutoffMinutes:
          typeof body.cutoffMinutesOverride === 'number'
            ? body.cutoffMinutesOverride
            : undefined,
      });

      res.json(scheduled);
    } catch (err) {
      sendRouteError(res, err, 'Unable to schedule Vapi voice escalation.');
    }
  });

  // -------------------------------------------------------------------------
  // Safe Test Mode Controls & Mate Voice Interactive Simulator
  // -------------------------------------------------------------------------

  app.post(
    '/api/communications/test/trigger-escalation',
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        const uid = req.user!.uid;
        const body = (req.body ?? {}) as { noticeId?: number; deliveryId?: number | null };
        const noticeId = parsePositiveId(String(body.noticeId ?? ''));
        if (!noticeId) {
          res.status(400).json({ error: 'Valid noticeId is required.' });
          return;
        }

        const [noticeRows, studentRows] = await Promise.all([
          db
            .select()
            .from(notices)
            .where(and(eq(notices.id, noticeId), eq(notices.studentUid, uid)))
            .limit(1),
          db.select().from(students).where(eq(students.uid, uid)).limit(1),
        ]);

        const noticeRow = noticeRows[0];
        if (!noticeRow) {
          res.status(404).json({ error: 'Notice not found.' });
          return;
        }

        const scheduled = await scheduleEscalationJob({
          noticeId,
          studentUid: uid,
          deliveryId: body.deliveryId ?? null,
          mode: 'test_mode',
          cutoffMinutes: 0,
        });

        if (!scheduled.job) {
          res.json({
            job: null,
            callAttempt: null,
            outcomeReason: scheduled.reason ?? 'Escalation not scheduled.',
            openingPrompt: '',
          });
          return;
        }

        const processed = await processSingleEscalationJob({
          jobId: scheduled.job.id,
          baseUrl: buildAppBaseUrl(req),
          bypassScheduleCheck: true,
        });

        const studentName =
          studentRows[0]?.fullName?.trim() || studentRows[0]?.email || 'Student';
        const firstName = studentName.split(/\s+/)[0] || 'Student';

        res.json({
          ...processed,
          openingPrompt:
            processed.callAttempt && processed.callAttempt.status === 'in_progress'
              ? `Hello, this is Mate Voice calling from PingMate with an academic notice update. May I confirm if I am speaking with ${firstName}?`
              : '',
          briefingPreview: buildMateVoiceOpeningBriefing(toSavedNotice(noticeRow), studentName),
        });
      } catch (err) {
        sendRouteError(res, err, 'Unable to trigger Test Mode escalation.');
      }
    },
  );

  app.post('/api/communications/test/voice-turn', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const body = (req.body ?? {}) as {
        noticeId?: number;
        callAttemptId?: number;
        action?:
          | 'verify_identity'
          | 'ask_question'
          | 'repeat_simplify'
          | 'acknowledge'
          | 'decline'
          | 'simulate_failure';
        confirmedIdentity?: boolean;
        question?: string;
        failureType?: 'no_answer' | 'busy' | 'failed';
      };

      const noticeId = parsePositiveId(String(body.noticeId ?? ''));
      const callAttemptId = parsePositiveId(String(body.callAttemptId ?? ''));
      if (!noticeId || !callAttemptId || !body.action) {
        res.status(400).json({ error: 'noticeId, callAttemptId, and action are required.' });
        return;
      }

      const turnResult = await processTestVoiceTurn({
        uid,
        noticeId,
        callAttemptId,
        action: body.action,
        confirmedIdentity: body.confirmedIdentity,
        question: body.question,
        failureType: body.failureType,
        onRetryNeeded: async (retryInfo) => {
          await handleCallFailureAndScheduleRetry(retryInfo);
        },
      });

      const jobRows = await db
        .select()
        .from(escalationJobs)
        .where(eq(escalationJobs.id, turnResult.attempt.escalationJobId))
        .limit(1);

      res.json({
        ...turnResult,
        escalationJob: jobRows[0] ? toEscalationJobDto(jobRows[0]) : null,
      });
    } catch (err) {
      sendRouteError(res, err, 'Unable to process Mate Voice simulator turn.');
    }
  });

  app.post(
    '/api/communications/test/cancel-escalations',
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        const uid = req.user!.uid;
        const noticeId = parsePositiveId(String(req.body?.noticeId ?? ''));
        if (!noticeId) {
          res.status(400).json({ error: 'Valid noticeId is required.' });
          return;
        }
        const cancelled = await cancelPendingEscalationsForNotice({
          noticeId,
          studentUid: uid,
          reason: 'Manually cancelled from Mate Voice panel.',
          actor: 'student',
        });
        res.json({ cancelled });
      } catch (err) {
        sendRouteError(res, err, 'Unable to cancel pending escalations.');
      }
    },
  );

  // -------------------------------------------------------------------------
  // Public Token-Verified Website Acknowledgement Endpoints
  // -------------------------------------------------------------------------

  app.get('/api/public/acknowledge/:token', async (req, res) => {
    try {
      const inspection = await inspectAcknowledgementToken(req.params.token ?? '');
      res.status(inspection.status === 'invalid' ? 404 : 200).json(inspection);
    } catch {
      res.status(500).json({
        valid: false,
        status: 'invalid',
        noticeTitle: '',
        primaryDeadline: 'Not specified',
        studentFirstName: '',
        acknowledgedAt: null,
      });
    }
  });

  app.post('/api/public/acknowledge/:token', async (req, res) => {
    try {
      const result = await consumeAcknowledgementToken(req.params.token ?? '');
      const httpStatus =
        result.status === 'invalid' ? 404 : result.status === 'expired' ? 410 : 200;
      res.status(httpStatus).json(result);
    } catch {
      res.status(500).json({
        ok: false,
        status: 'invalid',
        message: 'Unable to verify acknowledgement link right now.',
      });
    }
  });

  // -------------------------------------------------------------------------
  // External Vapi Webhook (Signature-Verified)
  // -------------------------------------------------------------------------

  app.post('/api/webhooks/vapi', async (req: RawBodyRequest, res) => {
    const verified = verifyVapiWebhookSignature(
      req.headers,
      req.rawBody,
      process.env.VAPI_WEBHOOK_SECRET,
    );

    if (!verified.valid) {
      res.status(401).json({ error: verified.reason || 'Invalid Vapi webhook credentials.' });
      return;
    }

    try {
      const payload = (req.body ?? {}) as Record<string, unknown>;
      const message = (
        payload.message && typeof payload.message === 'object' ? payload.message : payload
      ) as Record<string, unknown>;
      const callObj = (
        message.call && typeof message.call === 'object' ? message.call : {}
      ) as Record<string, unknown>;
      const callId = typeof callObj.id === 'string' ? callObj.id : '';
      const msgType = typeof message.type === 'string' ? message.type : 'unknown';
      const msgTs =
        typeof message.timestamp === 'string' || typeof message.timestamp === 'number'
          ? String(message.timestamp)
          : '';
      const headerTs =
        typeof req.headers['x-timestamp'] === 'string' ? req.headers['x-timestamp'].trim() : '';
      const rawHash = req.rawBody
        ? crypto.createHash('sha256').update(req.rawBody).digest('hex').slice(0, 24)
        : '';
      const dedupeKey =
        msgType === 'tool-calls' || msgType === 'function-call'
          ? rawHash
            ? `vapi:req:${msgType}:${headerTs || msgTs}:${rawHash}`
            : undefined
          : callId && msgTs
            ? `vapi:${callId}:${msgType}:${msgTs}`
            : rawHash
              ? `vapi:req:${msgType}:${headerTs}:${rawHash}`
              : undefined;

      const out = await processVapiWebhookPayload({
        payload,
        dedupeKey,
        onRetryNeeded: async (retryInfo) => {
          await handleCallFailureAndScheduleRetry(retryInfo);
        },
      });
      res.status(out.status).json(out.body);
    } catch (err) {
      sendRouteError(res, err, 'Failed to process Vapi webhook.');
    }
  });
}
