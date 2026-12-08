import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Clock, Loader2, ShieldCheck } from 'lucide-react';
import type { CommunicationMode } from '../types/pingmate';

interface TokenInspectionState {
  valid: boolean;
  status: 'ready' | 'already_acknowledged' | 'expired' | 'invalid';
  noticeTitle: string;
  primaryDeadline: string;
  studentFirstName: string;
  acknowledgedAt: string | null;
  mode?: CommunicationMode;
}

interface PublicAcknowledgePageProps {
  token: string;
  onGoToApp: () => void;
}

export function PublicAcknowledgePage({ token, onGoToApp }: PublicAcknowledgePageProps) {
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [info, setInfo] = useState<TokenInspectionState | null>(null);
  const [resultMessage, setResultMessage] = useState<string | null>(null);
  const [cancelledEscalations, setCancelledEscalations] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    fetch(`/api/public/acknowledge/${encodeURIComponent(token)}`)
      .then(async (res) => {
        const data = (await res.json().catch(() => null)) as TokenInspectionState | null;
        if (!active) return;
        if (!data) {
          setError('Unable to verify this acknowledgement link right now.');
          return;
        }
        setInfo(data);
      })
      .catch(() => {
        if (active) setError('Network error while checking your acknowledgement link.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [token]);

  const handleConfirm = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/public/acknowledge/${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        status?: 'acknowledged' | 'already_acknowledged' | 'expired' | 'invalid';
        message?: string;
        noticeTitle?: string;
        primaryDeadline?: string;
        acknowledgedAt?: string | null;
        cancelledEscalations?: number;
        mode?: CommunicationMode;
      } | null;

      if (!data) {
        throw new Error('Unexpected response from PingMate.');
      }

      setResultMessage(data.message ?? null);
      setCancelledEscalations(data.cancelledEscalations ?? 0);
      setInfo((prev) => ({
        valid: Boolean(data.ok),
        status:
          data.status === 'acknowledged' || data.status === 'already_acknowledged'
            ? 'already_acknowledged'
            : data.status === 'expired'
              ? 'expired'
              : 'invalid',
        noticeTitle: data.noticeTitle ?? prev?.noticeTitle ?? '',
        primaryDeadline: data.primaryDeadline ?? prev?.primaryDeadline ?? 'Not specified',
        studentFirstName: prev?.studentFirstName ?? 'Student',
        acknowledgedAt: data.acknowledgedAt ?? prev?.acknowledgedAt ?? null,
        mode: data.mode ?? prev?.mode,
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to confirm acknowledgement.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#F5F3EB] px-4 py-12 text-[#181C19]">
      <div className="w-full max-w-lg space-y-6 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6 sm:p-8">
        <div className="flex items-center justify-between border-b border-[#E7E3D7] pb-4">
          <div className="space-y-0.5">
            <span className="font-serif text-xl font-semibold text-[#181C19]">PingMate</span>
            <p className="text-xs text-[#666D66]">Notice Receipt Acknowledgement</p>
          </div>
          {info?.mode === 'test_mode' && (
            <span className="border border-[#D5CFB8] bg-[#F5F3EB] px-2.5 py-1 text-[11px] font-medium text-[#5D7559]">
              Safe Test Mode
            </span>
          )}
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-3 py-10 text-sm text-[#484F49]">
            <Loader2 className="h-5 w-5 animate-spin text-[#5D7559]" aria-hidden="true" />
            <span>Verifying acknowledgement link...</span>
          </div>
        ) : error ? (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-lg border border-[#E2ABA4] bg-[#FDF1EF] p-4 text-sm text-[#6B1F17]"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : info?.status === 'invalid' ? (
          <div className="space-y-3 py-4 text-center">
            <AlertCircle className="mx-auto h-7 w-7 text-[#A8382C]" aria-hidden="true" />
            <h1 className="font-serif text-2xl font-medium">Invalid Acknowledgement Link</h1>
            <p className="text-sm text-[#484F49]">
              This link does not match a valid notice acknowledgement token. Please sign in to
              PingMate to view your notices.
            </p>
          </div>
        ) : info?.status === 'expired' ? (
          <div className="space-y-3 py-4 text-center">
            <Clock className="mx-auto h-7 w-7 text-[#9A5B13]" aria-hidden="true" />
            <h1 className="font-serif text-2xl font-medium">Acknowledgement Link Expired</h1>
            <p className="text-sm text-[#484F49]">
              This link for <span className="font-medium text-[#181C19]">{info.noticeTitle}</span>{' '}
              has expired. Please sign in to PingMate to review and acknowledge this notice.
            </p>
          </div>
        ) : info?.status === 'already_acknowledged' ? (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-lg border border-[#C8D4C5] bg-[#E5EBE3]/70 p-4 text-[#2F452D]">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <div className="space-y-1">
                <p className="text-sm font-semibold">Notice Acknowledged</p>
                <p className="text-xs leading-relaxed">
                  {resultMessage ||
                    'Your receipt of this notice has been recorded. Any pending Mate Voice reminder calls for this notice have been cancelled.'}
                </p>
                {cancelledEscalations > 0 && (
                  <p className="text-xs font-medium tabular-nums">
                    Cancelled pending voice escalation(s): {cancelledEscalations}
                  </p>
                )}
              </div>
            </div>

            <div className="space-y-2 rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 p-4 text-sm">
              <p className="text-xs font-semibold text-[#666D66]">Notice</p>
              <p className="font-serif text-lg font-medium text-[#181C19]">{info.noticeTitle}</p>
              <div className="flex flex-wrap gap-x-6 gap-y-1 pt-1 text-xs text-[#484F49] tabular-nums">
                <span>Deadline: {info.primaryDeadline || 'Not specified'}</span>
                {info.acknowledgedAt && (
                  <span>Acknowledged: {info.acknowledgedAt.slice(0, 16).replace('T', ' ')}</span>
                )}
              </div>
            </div>

            <p className="text-xs text-[#666D66]">
              Note: Acknowledging a notice confirms you saw it. Tasks created from this notice
              remain open until you complete them.
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs font-medium text-[#5D7559]">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                <span>Verified Link for {info?.studentFirstName || 'Student'}</span>
              </div>
              <h1 className="font-serif text-2xl font-medium text-[#181C19]">
                {info?.noticeTitle}
              </h1>
              <p className="text-xs text-[#484F49] tabular-nums">
                Primary deadline: {info?.primaryDeadline || 'Not specified'}
              </p>
            </div>

            <p className="text-sm leading-relaxed text-[#353B36]">
              Confirm below to mark that you have received and read this academic notice. Pending
              Mate Voice reminder calls for this notice will be cancelled automatically.
            </p>

            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleConfirm()}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#879B83] px-5 py-3 text-sm font-semibold text-white hover:bg-[#758A71] disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              )}
              <span>Confirm Notice Acknowledgement</span>
            </button>
          </div>
        )}

        <div className="border-t border-[#E7E3D7] pt-4 text-center">
          <button
            type="button"
            onClick={onGoToApp}
            className="text-xs font-semibold text-[#5D7559] hover:underline"
          >
            Open PingMate Workspace
          </button>
        </div>
      </div>
    </div>
  );
}
