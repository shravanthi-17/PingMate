import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Bell,
  CheckCircle2,
  Eye,
  Loader2,
  PhoneCall,
} from 'lucide-react';
import { apiRequest } from '../lib/apiClient';
import type {
  CommunicationEventDto,
  EscalationJobDto,
  NotificationDeliveryDto,
  ProviderConfigurationStatus,
  SavedNotice,
  VoiceCallAttemptDto,
} from '../types/pingmate';

interface NoticeMateVoicePanelProps {
  demoMode?: boolean;
  notice: SavedNotice;
  onNoticeAcknowledged: () => Promise<void> | void;
  onOpenCommunicationsPage: () => void;
}

interface NoticeCommDetailsResponse {
  deliveries: NotificationDeliveryDto[];
  escalations: EscalationJobDto[];
  callAttempts: VoiceCallAttemptDto[];
  events: CommunicationEventDto[];
}

function formatTs(iso: string | null | undefined): string {
  if (!iso) return '—';
  return iso.slice(0, 16).replace('T', ' ');
}

export function NoticeMateVoicePanel({
  demoMode = false,
  notice,
  onNoticeAcknowledged,
  onOpenCommunicationsPage,
}: NoticeMateVoicePanelProps) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [config, setConfig] = useState<ProviderConfigurationStatus | null>(null);
  const [details, setDetails] = useState<NoticeCommDetailsResponse | null>(null);
  const [ackLinkInfo, setAckLinkInfo] = useState<{
    ackUrl: string;
    rawToken: string;
  } | null>(null);
  const [voiceTranscript, setVoiceTranscript] = useState<
    Array<{ role: 'mate' | 'student'; text: string }>
  >([]);
  const [voiceQuestion, setVoiceQuestion] = useState('');
  const [activeTestCall, setActiveTestCall] = useState<VoiceCallAttemptDto | null>(null);
  const [panelMessage, setPanelMessage] = useState<string | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [cfgRes, detRes] = await Promise.all([
        apiRequest<{ config: ProviderConfigurationStatus }>('/api/communications/config-status'),
        apiRequest<NoticeCommDetailsResponse>(`/api/communications/notices/${notice.id}`),
      ]);
      setConfig(cfgRes.config);
      setDetails(detRes);
      const latestTestCall = detRes.callAttempts.find((c) => c.mode === 'test_mode') ?? null;
      setActiveTestCall(latestTestCall);
    } catch (err) {
      setPanelError(
        err instanceof Error ? err.message : 'Unable to load Mate Voice status for this notice.',
      );
    } finally {
      setLoading(false);
    }
  }, [notice.id]);

  useEffect(() => {
    setAckLinkInfo(null);
    setVoiceTranscript([]);
    setPanelMessage(null);
    setPanelError(null);
    void loadData();
  }, [loadData]);

  const handleDeliverWebsiteTest = async () => {
    setBusy(true);
    setPanelMessage(null);
    setPanelError(null);
    try {
      const res = await apiRequest<{
        delivery: NotificationDeliveryDto;
        ackUrl: string;
        rawToken: string;
        escalationJobId: number | null;
        escalationSkippedReason: string | null;
      }>(`/api/notices/${notice.id}/notify-website`, {
        method: 'POST',
        body: { mode: 'test_mode', scheduleEscalation: true, createAckToken: true },
      });

      if (res.rawToken) {
        setAckLinkInfo({ ackUrl: res.ackUrl, rawToken: res.rawToken });
      }
      setPanelMessage(
        `Website notification delivered (Test Mode)${
          res.escalationJobId
            ? ` and Vapi Test Escalation #${res.escalationJobId} scheduled.`
            : res.escalationSkippedReason
              ? `. ${res.escalationSkippedReason}`
              : '.'
        }`,
      );
      await Promise.all([loadData(), onNoticeAcknowledged()]);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Unable to deliver website notification.');
    } finally {
      setBusy(false);
    }
  };

  const handleRecordViewOnly = async () => {
    setBusy(true);
    setPanelMessage(null);
    setPanelError(null);
    try {
      await apiRequest(`/api/notices/${notice.id}/view`, { method: 'POST' });
      setPanelMessage(
        'Website notification view timestamp recorded. Notice remains unacknowledged until you actively acknowledge it.',
      );
      await loadData();
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Unable to record view.');
    } finally {
      setBusy(false);
    }
  };

  const handleScheduleLiveEscalation = async () => {
    setBusy(true);
    setPanelMessage(null);
    setPanelError(null);
    try {
      const res = await apiRequest<{
        created: boolean;
        reason?: string;
        job: EscalationJobDto | null;
      }>(`/api/notices/${notice.id}/schedule-escalation`, {
        method: 'POST',
        body: { mode: 'live' },
      });
      if (res.created && res.job) {
        setPanelMessage(`Scheduled live Vapi Mate Voice escalation #${res.job.id}.`);
      } else {
        setPanelMessage(res.reason || 'Live Vapi escalation was not scheduled.');
      }
      await loadData();
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Unable to schedule live escalation.');
    } finally {
      setBusy(false);
    }
  };

  const handleSimulateAckFromLink = async () => {
    if (!ackLinkInfo?.rawToken) return;
    setBusy(true);
    setPanelError(null);
    setPanelMessage(null);
    try {
      const res = await fetch(
        `/api/public/acknowledge/${encodeURIComponent(ackLinkInfo.rawToken)}`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' } },
      );
      const data = (await res.json()) as { message?: string; cancelledEscalations?: number };
      setPanelMessage(
        `${data.message ?? 'Acknowledged via link.'} (Cancelled escalations: ${
          data.cancelledEscalations ?? 0
        })`,
      );
      await Promise.all([loadData(), onNoticeAcknowledged()]);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Unable to consume ack link.');
    } finally {
      setBusy(false);
    }
  };

  const handleTriggerTestEscalation = async () => {
    setBusy(true);
    setPanelError(null);
    setPanelMessage(null);
    try {
      const latestTestDel = details?.deliveries.find((d) => d.mode === 'test_mode') ?? null;
      const res = await apiRequest<{
        job: EscalationJobDto | null;
        callAttempt: VoiceCallAttemptDto | null;
        outcomeReason: string;
        openingPrompt: string;
      }>('/api/communications/test/trigger-escalation', {
        method: 'POST',
        body: { noticeId: notice.id, deliveryId: latestTestDel?.id ?? null },
      });

      if (res.callAttempt) {
        setActiveTestCall(res.callAttempt);
        if (res.openingPrompt) {
          setVoiceTranscript([{ role: 'mate', text: res.openingPrompt }]);
        }
        setPanelMessage('Test Mode Mate Voice session started safely (no real phone dialed).');
      } else {
        setPanelMessage(res.outcomeReason);
      }
      await loadData();
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Unable to trigger Test Mode escalation.');
    } finally {
      setBusy(false);
    }
  };

  const handleVoiceTurn = async (
    action:
      | 'verify_identity'
      | 'ask_question'
      | 'repeat_simplify'
      | 'acknowledge'
      | 'decline'
      | 'simulate_failure',
    extra: {
      confirmedIdentity?: boolean;
      question?: string;
      failureType?: 'no_answer' | 'busy' | 'failed';
    } = {},
  ) => {
    if (!activeTestCall) return;
    setBusy(true);
    setPanelError(null);
    try {
      const studentUtterance =
        action === 'verify_identity'
          ? extra.confirmedIdentity
            ? 'Yes, speaking.'
            : 'No, you have the wrong person.'
          : action === 'ask_question'
            ? extra.question || ''
            : action === 'repeat_simplify'
              ? 'Can you repeat and simplify that?'
              : action === 'acknowledge'
                ? 'Yes, I understand and acknowledge this notice.'
                : action === 'decline'
                  ? 'Not right now.'
                  : `Simulate ${extra.failureType}`;

      const res = await apiRequest<{
        attempt: VoiceCallAttemptDto;
        assistantReply: string;
      }>('/api/communications/test/voice-turn', {
        method: 'POST',
        body: {
          noticeId: notice.id,
          callAttemptId: activeTestCall.id,
          action,
          ...extra,
        },
      });

      setActiveTestCall(res.attempt);
      setVoiceTranscript((prev) => [
        ...prev,
        { role: 'student', text: studentUtterance },
        { role: 'mate', text: res.assistantReply },
      ]);
      if (action === 'ask_question') {
        setVoiceQuestion('');
      }
      if (action === 'acknowledge') {
        await onNoticeAcknowledged();
      }
      await loadData();
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Mate Voice simulator step failed.');
    } finally {
      setBusy(false);
    }
  };

  const latestDelivery = details?.deliveries[0] ?? null;
  const latestEscalation = details?.escalations[0] ?? null;
  const latestCall = details?.callAttempts[0] ?? null;

  return (
    <div className="space-y-4 border-t border-[#E7E3D7] pt-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h3 className="font-serif text-lg font-medium text-[#181C19]">
            Website Notification & Mate Voice Escalation
          </h3>
          <p className="text-xs text-[#666D66]">
            In-app website delivery, separate view vs. acknowledgement timestamps, and Vapi voice escalation
          </p>
        </div>

        <button
          type="button"
          onClick={onOpenCommunicationsPage}
          className="text-xs font-semibold text-[#5D7559] hover:underline"
        >
          Open Communications & Preferences
        </button>
      </div>

      {panelError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-[#E2ABA4] bg-[#FDF1EF] p-3 text-xs text-[#6B1F17]"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{panelError}</span>
        </div>
      )}

      {panelMessage && (
        <div className="rounded-lg border border-[#C8D4C5] bg-[#E5EBE3]/70 p-3 text-xs text-[#2F452D]">
          {panelMessage}
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 py-3 text-xs text-[#666D66]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Loading communication status...</span>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Compact Status Strip */}
          <div className="grid grid-cols-1 gap-3 rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 p-3.5 text-xs sm:grid-cols-3">
            <div>
              <p className="font-semibold text-[#666D66]">Website Notification</p>
              <p className="mt-0.5 font-medium text-[#181C19]">
                {latestDelivery
                  ? `${latestDelivery.status} (${latestDelivery.mode === 'test_mode' ? 'Test Mode' : 'Website'})`
                  : 'Not delivered'}
              </p>
              {latestDelivery && (
                <p className="mt-0.5 text-[11px] text-[#666D66] tabular-nums">
                  Del: {formatTs(latestDelivery.deliveredAt)} · View:{' '}
                  {formatTs(latestDelivery.viewedAt)} · Ack:{' '}
                  {formatTs(latestDelivery.acknowledgedAt)}
                </p>
              )}
            </div>
            <div>
              <p className="font-semibold text-[#666D66]">Escalation Engine</p>
              <p className="mt-0.5 font-medium text-[#181C19]">
                {latestEscalation ? latestEscalation.status : 'No escalation scheduled'}
              </p>
            </div>
            <div>
              <p className="font-semibold text-[#666D66]">Latest Mate Voice Call</p>
              <p className="mt-0.5 font-medium text-[#181C19]">
                {latestCall ? `${latestCall.status} · ${latestCall.outcome}` : 'No calls placed'}
              </p>
            </div>
          </div>

          {config && !config.vapiLiveReady && (
            <div className="rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/70 px-3.5 py-2.5 text-xs text-[#484F49]">
              <span className="font-medium text-[#181C19]">Website Notifications:</span> Active ·{' '}
              <span className="font-medium text-[#181C19]">Mate Voice (Vapi):</span>{' '}
              {!config.vapiConfigured
                ? 'Not configured — live outbound calls disabled; Safe Test Mode remains available.'
                : !config.vapiOutboundCallsEnabled
                  ? 'Paused (VAPI_OUTBOUND_CALLS_ENABLED=false) — Safe Test Mode remains available.'
                  : config.vapiValidation?.checked && !config.vapiValidation.valid
                    ? `Validation failed (${config.vapiValidation.issues[0] || 'check Communications page'}) — live calls blocked.`
                    : 'Pending assistant validation in Communications — live calls blocked until validated.'}
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleDeliverWebsiteTest()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#879B83] bg-[#E5EBE3] px-3 py-2 text-xs font-semibold text-[#2F452D] hover:bg-[#D8E2D5] disabled:opacity-50"
            >
              <Bell className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Send Website Notification (Test Mode)</span>
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleRecordViewOnly()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-xs font-medium text-[#181C19] hover:bg-[#ECE9DD] disabled:opacity-50"
            >
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Record View Only</span>
            </button>

            <button
              type="button"
              disabled={busy || notice.acknowledged}
              onClick={() => void handleTriggerTestEscalation()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-xs font-semibold text-[#181C19] hover:bg-[#ECE9DD] disabled:opacity-50"
            >
              <PhoneCall className="h-3.5 w-3.5 text-[#5D7559]" aria-hidden="true" />
              <span>Test Unacknowledged Voice Escalation</span>
            </button>

            <button
              type="button"
              disabled={busy || notice.acknowledged || !config?.vapiLiveReady}
              title={
                config?.vapiLiveReady
                  ? 'Schedule live Vapi voice call escalation'
                  : !config?.vapiConfigured
                    ? 'Mate Voice (Vapi) integration is Not configured'
                    : !config?.vapiOutboundCallsEnabled
                      ? 'Real outbound calls are disabled (VAPI_OUTBOUND_CALLS_ENABLED=false)'
                      : 'Validate Mate Voice assistant setup in Communications first'
              }
              onClick={() => void handleScheduleLiveEscalation()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#5D7559] px-3 py-2 text-xs font-semibold text-white hover:bg-[#4D6249] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <PhoneCall className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {config?.vapiLiveReady
                  ? 'Schedule Live Vapi Escalation'
                  : !config?.vapiConfigured
                    ? 'Schedule Live Vapi Call (Not configured)'
                    : !config?.vapiOutboundCallsEnabled
                      ? 'Schedule Live Vapi Call (Paused)'
                      : 'Schedule Live Vapi Call (Validate Setup)'}
              </span>
            </button>
          </div>

          {/* Test Acknowledgement Link Box */}
          {ackLinkInfo && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/70 p-3.5 text-xs">
              <div className="space-y-0.5">
                <p className="font-semibold text-[#181C19]">Website Acknowledgement Link (Test)</p>
                <p className="text-[11px] text-[#484F49] break-all">{ackLinkInfo.ackUrl}</p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSimulateAckFromLink()}
                className="inline-flex items-center gap-1 rounded bg-[#879B83] px-2.5 py-1.5 font-semibold text-white"
              >
                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                <span>Verify & Acknowledge Link</span>
              </button>
            </div>
          )}

          {/* Interactive Safe Test Mode Mate Voice Simulator */}
          {activeTestCall && activeTestCall.status === 'in_progress' && (
            <div className="space-y-3 rounded-lg border border-[#879B83] bg-[#FCFBF7] p-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E7E3D7] pb-2">
                <p className="font-semibold text-[#181C19]">
                  Simulated Voice Preview — Safe Test Mode (Attempt #{activeTestCall.attemptNumber})
                  {demoMode ? ' · Rule-based Q&A' : ''}
                </p>
                <span className="text-[#5D7559] tabular-nums">
                  Simulated call (no phone dialed) · Identity:{' '}
                  {activeTestCall.identityVerified ? 'Verified' : 'Unverified'} · Recording:{' '}
                  {activeTestCall.recordingEnabled ? 'Enabled (consented)' : 'Off'}
                </span>
              </div>

              {voiceTranscript.length > 0 && (
                <div className="max-h-56 space-y-2 overflow-y-auto rounded border border-[#E7E3D7] bg-[#F5F3EB]/60 p-3">
                  {voiceTranscript.map((turn, idx) => (
                    <div
                      key={idx}
                      className={turn.role === 'mate' ? 'text-[#181C19]' : 'text-[#5D7559]'}
                    >
                      <span className="font-semibold">
                        {turn.role === 'mate' ? 'Mate Voice: ' : 'Student: '}
                      </span>
                      <span>{turn.text}</span>
                    </div>
                  ))}
                </div>
              )}

              {!activeTestCall.identityVerified ? (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void handleVoiceTurn('verify_identity', { confirmedIdentity: true })
                    }
                    className="rounded-lg bg-[#5D7559] px-3 py-1.5 font-semibold text-white"
                  >
                    Confirm Identity (Yes, speaking)
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void handleVoiceTurn('verify_identity', { confirmedIdentity: false })
                    }
                    className="rounded-lg border border-[#DCD8CA] px-3 py-1.5 font-medium text-[#7A352E]"
                  >
                    Wrong Recipient
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={voiceQuestion}
                      onChange={(e) => setVoiceQuestion(e.target.value)}
                      placeholder="Ask Mate Voice a question about this notice (or test an off-topic question)..."
                      className="flex-1 rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-1.5 text-xs focus:border-[#879B83] focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={busy || !voiceQuestion.trim()}
                      onClick={() =>
                        void handleVoiceTurn('ask_question', { question: voiceQuestion.trim() })
                      }
                      className="rounded-lg bg-[#181C19] px-3 py-1.5 font-semibold text-white disabled:opacity-50"
                    >
                      Ask
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleVoiceTurn('repeat_simplify')}
                      className="rounded-lg border border-[#DCD8CA] bg-[#F5F3EB] px-2.5 py-1.5 font-medium text-[#181C19]"
                    >
                      Repeat & Simplify
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleVoiceTurn('acknowledge')}
                      className="rounded-lg bg-[#879B83] px-3 py-1.5 font-semibold text-white"
                    >
                      Acknowledge on Call
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleVoiceTurn('decline')}
                      className="rounded-lg border border-[#DCD8CA] px-2.5 py-1.5 font-medium text-[#484F49]"
                    >
                      Decline
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void handleVoiceTurn('simulate_failure', { failureType: 'no_answer' })
                      }
                      className="rounded-lg border border-[#E2ABA4] bg-[#FDF1EF] px-2.5 py-1.5 font-medium text-[#6B1F17]"
                    >
                      Simulate No Answer (Retry)
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
