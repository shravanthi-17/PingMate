import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { apiRequest } from '../lib/apiClient';
import type {
  CommunicationEventDto,
  CommunicationPreferencesDto,
  NoticeCommunicationSummaryDto,
  ProviderConfigurationStatus,
  VapiValidationDiagnostic,
} from '../types/pingmate';

interface CommunicationsPageProps {
  onOpenNotice: (noticeId: number) => void;
}

function formatTs(iso: string | null | undefined): string {
  if (!iso) return '—';
  return iso.slice(0, 16).replace('T', ' ');
}

export function CommunicationsPage({ onOpenNotice }: CommunicationsPageProps) {
  const [loading, setLoading] = useState(true);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [prefs, setPrefs] = useState<CommunicationPreferencesDto | null>(null);
  const [config, setConfig] = useState<ProviderConfigurationStatus | null>(null);
  const [summaries, setSummaries] = useState<NoticeCommunicationSummaryDto[]>([]);
  const [recentEvents, setRecentEvents] = useState<CommunicationEventDto[]>([]);
  const [selectedNoticeId, setSelectedNoticeId] = useState<number | null>(null);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'unacknowledged' | 'acknowledged' | 'escalated'
  >('all');

  const [voicePhoneNumber, setVoicePhoneNumber] = useState('');
  const [sandboxPhoneNumber, setSandboxPhoneNumber] = useState('');
  const [voiceConsent, setVoiceConsent] = useState(false);
  const [callRecordingConsent, setCallRecordingConsent] = useState(false);
  const [optedOut, setOptedOut] = useState(false);
  const [autoNotifyOnNewNotice, setAutoNotifyOnNewNotice] = useState(false);
  const [testModeEnabled, setTestModeEnabled] = useState(true);
  const [escalationCutoffMinutes, setEscalationCutoffMinutes] = useState('60');
  const [maxCallRetries, setMaxCallRetries] = useState('2');
  const [quietHoursStart, setQuietHoursStart] = useState('22:00');
  const [quietHoursEnd, setQuietHoursEnd] = useState('08:00');
  const [timezone, setTimezone] = useState('UTC');

  const hasEditedPrefsRef = useRef(false);

  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [validatingVapi, setValidatingVapi] = useState(false);

  const applyPreferencesToForm = useCallback((p: CommunicationPreferencesDto) => {
    setVoicePhoneNumber(p.voicePhoneNumber);
    setSandboxPhoneNumber(p.sandboxPhoneNumber);
    setVoiceConsent(p.voiceConsent);
    setCallRecordingConsent(p.callRecordingConsent);
    setOptedOut(p.optedOut);
    setAutoNotifyOnNewNotice(p.autoNotifyOnNewNotice);
    setTestModeEnabled(p.testModeEnabled);
    setEscalationCutoffMinutes(String(p.escalationCutoffMinutes));
    setMaxCallRetries(String(p.maxCallRetries));
    setQuietHoursStart(p.quietHoursStart);
    setQuietHoursEnd(p.quietHoursEnd);
    setTimezone(p.timezone);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [prefRes, histRes] = await Promise.all([
        apiRequest<{
          preferences: CommunicationPreferencesDto;
          config: ProviderConfigurationStatus;
        }>('/api/communications/preferences'),
        apiRequest<{
          summaries: NoticeCommunicationSummaryDto[];
          recentEvents: CommunicationEventDto[];
          config: ProviderConfigurationStatus;
        }>('/api/communications/history'),
      ]);

      const p = prefRes.preferences;
      setPrefs(p);
      if (!hasEditedPrefsRef.current) {
        applyPreferencesToForm(p);
      }

      setConfig(histRes.config);
      setSummaries(Array.isArray(histRes.summaries) ? histRes.summaries : []);
      setRecentEvents(Array.isArray(histRes.recentEvents) ? histRes.recentEvents : []);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load communications data.');
    } finally {
      setLoading(false);
    }
  }, [applyPreferencesToForm]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSavePreferences = async (e: FormEvent) => {
    e.preventDefault();
    setBannerMsg(null);
    setErrorMsg(null);

    const rawCutoff = escalationCutoffMinutes.trim();
    const parsedCutoff = rawCutoff === '' ? NaN : Number(rawCutoff);
    if (!Number.isFinite(parsedCutoff)) {
      setErrorMsg('Escalation cutoff must be a valid number between 0 and 10080 minutes.');
      return;
    }
    const clampedCutoff = Math.max(0, Math.min(10080, Math.round(parsedCutoff)));

    const rawRetries = maxCallRetries.trim();
    const parsedRetries = rawRetries === '' ? NaN : Number(rawRetries);
    if (!Number.isFinite(parsedRetries)) {
      setErrorMsg('Max call retries must be a valid number between 0 and 5.');
      return;
    }
    const clampedRetries = Math.max(0, Math.min(5, Math.round(parsedRetries)));

    setSavingPrefs(true);
    try {
      const res = await apiRequest<{
        preferences: CommunicationPreferencesDto;
        config: ProviderConfigurationStatus;
      }>('/api/communications/preferences', {
        method: 'PUT',
        body: {
          voicePhoneNumber: voicePhoneNumber.trim(),
          sandboxPhoneNumber: sandboxPhoneNumber.trim(),
          voiceConsent,
          callRecordingConsent,
          optedOut,
          autoNotifyOnNewNotice,
          testModeEnabled,
          escalationCutoffMinutes: clampedCutoff,
          maxCallRetries: clampedRetries,
          quietHoursStart,
          quietHoursEnd,
          timezone: timezone.trim() || 'UTC',
        },
      });
      hasEditedPrefsRef.current = false;
      setPrefs(res.preferences);
      applyPreferencesToForm(res.preferences);
      setConfig(res.config);
      setBannerMsg('Communication preferences and Mate Voice rules saved.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save communication preferences.');
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleValidateVapi = async () => {
    setValidatingVapi(true);
    setBannerMsg(null);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{
        validation: VapiValidationDiagnostic;
        config: ProviderConfigurationStatus;
      }>('/api/communications/vapi/validate', { method: 'POST' });
      setConfig(res.config);
      if (res.validation.valid) {
        setBannerMsg(
          `Mate Voice validation passed${
            res.validation.assistantName ? ` (${res.validation.assistantName})` : ''
          }.`,
        );
      } else {
        setErrorMsg(res.validation.issues.join(' '));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to validate Mate Voice setup.');
    } finally {
      setValidatingVapi(false);
    }
  };

  const filteredSummaries = summaries.filter((row) => {
    if (statusFilter === 'unacknowledged' && row.acknowledged) return false;
    if (statusFilter === 'acknowledged' && !row.acknowledged) return false;
    if (statusFilter === 'escalated' && !row.latestEscalation && !row.latestCallAttempt) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      if (!row.noticeTitle.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const selectedSummary =
    summaries.find((s) => s.noticeId === selectedNoticeId) ?? filteredSummaries[0] ?? null;

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#DCD8CA] pb-5">
        <div className="space-y-1">
          <h1 className="font-serif text-3xl font-medium text-[#181C19]">
            Mate Voice & Communications
          </h1>
          <p className="text-sm text-[#484F49]">
            Website notifications, acknowledgement tracking, Vapi voice escalation settings, and audit logs
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadAll()}
          className="inline-flex items-center gap-2 rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-4 py-2 text-xs font-medium text-[#181C19] hover:bg-[#ECE9DD] whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>Refresh Logs</span>
        </button>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-[#E2ABA4] bg-[#FDF1EF] p-3.5 text-sm text-[#6B1F17]"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {bannerMsg && (
        <div className="flex items-center gap-2 rounded-lg border border-[#C8D4C5] bg-[#E5EBE3]/70 p-3.5 text-sm text-[#2F452D]">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{bannerMsg}</span>
        </div>
      )}

      {/* Provider Configuration Diagnostics */}
      {config && (
        <div className="grid grid-cols-1 gap-4 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-5 sm:grid-cols-2">
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-xs font-semibold text-[#181C19]">
              <span>PingMate Website Notifications</span>
              <span className="font-medium text-[#16A34A]">Active</span>
            </div>
            <p className="text-xs text-[#484F49]">
              In-app notifications with unread indicators and separate delivery, viewed, and acknowledgement timestamps.
            </p>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs font-semibold text-[#181C19]">
              <span>Mate Voice AI Calling — Vapi</span>
              <span
                className={`font-medium ${
                  config.vapiLiveReady
                    ? 'text-[#16A34A]'
                    : config.vapiValidation?.checked && !config.vapiValidation.valid
                      ? 'text-[#A8382C]'
                      : 'text-[#666D66]'
                }`}
              >
                {!config.vapiConfigured
                  ? 'Not configured'
                  : config.vapiValidation?.checked && !config.vapiValidation.valid
                    ? 'Validation failed'
                    : !config.vapiOutboundCallsEnabled
                      ? 'Paused (Flag off)'
                      : config.vapiLiveReady
                        ? 'Live Ready'
                        : 'Configured (Unvalidated)'}
              </span>
            </div>
            <p className="text-xs text-[#484F49]">
              {!config.vapiConfigured
                ? `Missing server secrets: ${config.vapiMissing.join(', ')}. Safe Test Simulator and notice workflows remain active.`
                : !config.vapiOutboundCallsEnabled
                  ? 'Credentials detected, but VAPI_OUTBOUND_CALLS_ENABLED is false (default safety lock). Real outbound calls remain blocked.'
                  : config.vapiLiveReady
                    ? `Assistant "${config.vapiValidation?.assistantName || 'Mate Voice'}" passed validation and is ready for live escalation.`
                    : 'Run validation to verify Mate Voice assistant resources before enabling live calls.'}
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-[#666D66]">
              <span>
                Outbound Flag:{' '}
                <strong className="font-semibold text-[#181C19]">
                  {config.vapiOutboundCallsEnabled ? 'Enabled' : 'Disabled (false)'}
                </strong>
                {config.vapiValidation?.checked && (
                  <>
                    {' · '}Validation:{' '}
                    <strong
                      className={
                        config.vapiValidation.valid ? 'text-[#16A34A]' : 'text-[#A8382C]'
                      }
                    >
                      {config.vapiValidation.valid ? 'Passed' : 'Failed'}
                    </strong>
                  </>
                )}
              </span>
              <button
                type="button"
                disabled={validatingVapi}
                onClick={() => void handleValidateVapi()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCD8CA] bg-[#F5F3EB] px-2.5 py-1 text-[11px] font-medium text-[#181C19] hover:bg-[#ECE9DD] disabled:opacity-50"
              >
                {validatingVapi ? (
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                ) : (
                  <ShieldCheck className="h-3 w-3 text-[#5D7559]" aria-hidden="true" />
                )}
                <span>Validate Mate Voice Setup</span>
              </button>
            </div>
            {config.vapiValidation?.issues && config.vapiValidation.issues.length > 0 && (
              <div className="rounded-lg border border-[#E2ABA4] bg-[#FDF1EF] px-2.5 py-2 text-[11px] text-[#6B1F17]">
                {config.vapiValidation.issues.map((issue, idx) => (
                  <div key={idx}>{issue}</div>
                ))}
              </div>
            )}
            {config.vapiValidation?.warnings && config.vapiValidation.warnings.length > 0 && (
              <div className="rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/70 px-2.5 py-1.5 text-[11px] text-[#484F49]">
                {config.vapiValidation.warnings.map((w, idx) => (
                  <div key={idx}>{w}</div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Preferences & Consent Form */}
      <form
        onSubmit={handleSavePreferences}
        className="space-y-5 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E7E3D7] pb-3">
          <div>
            <h2 className="font-serif text-xl font-medium text-[#181C19]">
              Student Contact, Consent & Escalation Policy
            </h2>
            <p className="text-xs text-[#666D66]">
              Private to your student account. Mate Voice respects quiet hours, opt-outs, and recording rules.
            </p>
          </div>
          {prefs?.optedOut && (
            <span className="border border-[#E2ABA4] bg-[#FDF1EF] px-2.5 py-1 text-xs font-semibold text-[#6B1F17]">
              Opted Out of Automated Voice Calls
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor="comm-voice-phone" className="text-xs font-medium text-[#181C19]">
              Voice Call Number (E.164)
            </label>
            <input
              id="comm-voice-phone"
              type="tel"
              value={voicePhoneNumber}
              onChange={(e) => {
                hasEditedPrefsRef.current = true;
                setVoicePhoneNumber(e.target.value);
              }}
              placeholder="+919876543210"
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm text-[#181C19] tabular-nums focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="comm-sandbox-phone" className="text-xs font-medium text-[#181C19]">
              Sandbox / Test Number
            </label>
            <input
              id="comm-sandbox-phone"
              type="tel"
              value={sandboxPhoneNumber}
              onChange={(e) => {
                hasEditedPrefsRef.current = true;
                setSandboxPhoneNumber(e.target.value);
              }}
              placeholder="+15551234567"
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm text-[#181C19] tabular-nums focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-5">
          <div className="space-y-1">
            <label htmlFor="comm-escalation-cutoff" className="text-xs font-medium text-[#181C19]">
              Escalation Cutoff (mins)
            </label>
            <input
              id="comm-escalation-cutoff"
              type="number"
              min={0}
              max={10080}
              value={escalationCutoffMinutes}
              onChange={(e) => {
                hasEditedPrefsRef.current = true;
                setEscalationCutoffMinutes(e.target.value);
              }}
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm text-[#181C19] tabular-nums focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="comm-max-retries" className="text-xs font-medium text-[#181C19]">
              Max Call Retries
            </label>
            <input
              id="comm-max-retries"
              type="number"
              min={0}
              max={5}
              value={maxCallRetries}
              onChange={(e) => {
                hasEditedPrefsRef.current = true;
                setMaxCallRetries(e.target.value);
              }}
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm text-[#181C19] tabular-nums focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="comm-quiet-start" className="text-xs font-medium text-[#181C19]">
              Quiet Hours Start
            </label>
            <input
              id="comm-quiet-start"
              type="time"
              value={quietHoursStart}
              onChange={(e) => {
                hasEditedPrefsRef.current = true;
                setQuietHoursStart(e.target.value);
              }}
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm text-[#181C19] tabular-nums focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="comm-quiet-end" className="text-xs font-medium text-[#181C19]">
              Quiet Hours End
            </label>
            <input
              id="comm-quiet-end"
              type="time"
              value={quietHoursEnd}
              onChange={(e) => {
                hasEditedPrefsRef.current = true;
                setQuietHoursEnd(e.target.value);
              }}
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm text-[#181C19] tabular-nums focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="comm-timezone" className="text-xs font-medium text-[#181C19]">
              Timezone (IANA)
            </label>
            <input
              id="comm-timezone"
              type="text"
              value={timezone}
              onChange={(e) => {
                hasEditedPrefsRef.current = true;
                setTimezone(e.target.value);
              }}
              placeholder="Asia/Kolkata"
              className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm text-[#181C19] focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 border-t border-[#E7E3D7] pt-4 text-xs sm:grid-cols-2 lg:grid-cols-3">
          <label className="flex cursor-pointer items-center gap-2 text-[#181C19]">
            <input
              type="checkbox"
              checked={voiceConsent}
              onChange={(e) => {
                hasEditedPrefsRef.current = true;
                setVoiceConsent(e.target.checked);
              }}
              className="h-4 w-4 accent-[#5D7559]"
            />
            <span>Consent to Mate Voice escalation calls</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-[#181C19]">
            <input
              type="checkbox"
              checked={callRecordingConsent}
              onChange={(e) => {
                hasEditedPrefsRef.current = true;
                setCallRecordingConsent(e.target.checked);
              }}
              className="h-4 w-4 accent-[#5D7559]"
            />
            <span>Consent to call audio recording (off by default)</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-[#181C19]">
            <input
              type="checkbox"
              checked={autoNotifyOnNewNotice}
              onChange={(e) => {
                hasEditedPrefsRef.current = true;
                setAutoNotifyOnNewNotice(e.target.checked);
              }}
              className="h-4 w-4 accent-[#5D7559]"
            />
            <span>Auto-schedule Mate Voice escalation for new notices</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-[#181C19]">
            <input
              type="checkbox"
              checked={testModeEnabled}
              onChange={(e) => {
                hasEditedPrefsRef.current = true;
                setTestModeEnabled(e.target.checked);
              }}
              className="h-4 w-4 accent-[#5D7559]"
            />
            <span>Enable Safe Test Mode controls</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-[#7A352E] font-medium">
            <input
              type="checkbox"
              checked={optedOut}
              onChange={(e) => {
                hasEditedPrefsRef.current = true;
                setOptedOut(e.target.checked);
              }}
              className="h-4 w-4 accent-[#A8382C]"
            />
            <span>Opt out of automated Mate Voice calls</span>
          </label>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={savingPrefs}
            className="inline-flex items-center gap-2 rounded-lg bg-[#F36F61] px-5 py-2 text-xs font-semibold text-white hover:bg-[#E25B4D] disabled:opacity-50"
          >
            {savingPrefs ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>Save Communication Preferences</span>
          </button>
        </div>
      </form>

      {/* Communication History Table */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-serif text-2xl font-medium text-[#181C19]">
            Notice Communication & Escalation History
          </h2>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[#666D66]"
                aria-hidden="true"
              />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter by notice title..."
                className="rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] py-1.5 pr-3 pl-8 text-xs text-[#181C19]"
              />
            </div>

            <select
              aria-label="Filter communication status"
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(
                  e.target.value as 'all' | 'unacknowledged' | 'acknowledged' | 'escalated',
                )
              }
              className="rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-1.5 text-xs text-[#181C19]"
            >
              <option value="all">All notices</option>
              <option value="unacknowledged">Unacknowledged</option>
              <option value="acknowledged">Acknowledged</option>
              <option value="escalated">Voice escalated</option>
            </select>
          </div>
        </div>

        {loading ? (
          <div className="space-y-2 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6">
            <div className="h-9 animate-pulse rounded bg-[#ECE9DD]" />
            <div className="h-9 animate-pulse rounded bg-[#ECE9DD]" />
            <div className="h-9 animate-pulse rounded bg-[#ECE9DD]" />
          </div>
        ) : filteredSummaries.length === 0 ? (
          <div className="rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-10 text-center text-sm text-[#484F49]">
            No notices match your current filter. Open any notice to view website notification timestamps and Mate Voice escalation.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[#DCD8CA] bg-[#FCFBF7]">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#DCD8CA] bg-[#F5F3EB]/80 text-[#484F49]">
                  <th className="px-4 py-3 font-semibold">Notice</th>
                  <th className="px-3 py-3 font-semibold">Recipient</th>
                  <th className="px-3 py-3 font-semibold">Website Notification</th>
                  <th className="px-3 py-3 font-semibold">Delivered / Viewed / Ack</th>
                  <th className="px-3 py-3 font-semibold">Acknowledgement</th>
                  <th className="px-3 py-3 font-semibold">Voice Call & Outcome</th>
                  <th className="px-3 py-3 font-semibold">Escalation</th>
                  <th className="px-4 py-3 text-right font-semibold">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E7E3D7]">
                {filteredSummaries.map((row) => {
                  const isSelected = selectedSummary?.noticeId === row.noticeId;
                  return (
                    <tr
                      key={row.noticeId}
                      onClick={() => setSelectedNoticeId(row.noticeId)}
                      className={`cursor-pointer transition-colors ${
                        isSelected ? 'bg-[#E5EBE3]/45' : 'hover:bg-[#F5F3EB]/60'
                      }`}
                    >
                      <td className="px-4 py-3 font-medium text-[#181C19]">
                        <div>{row.noticeTitle}</div>
                        <div className="text-[11px] text-[#666D66] tabular-nums">
                          Deadline: {row.primaryDeadline || 'Not specified'}
                        </div>
                      </td>
                      <td className="px-3 py-3 text-[#484F49]">{row.recipientName}</td>
                      <td className="px-3 py-3 text-[#181C19]">
                        {row.latestDelivery
                          ? `${row.latestDelivery.status} (${
                              row.latestDelivery.mode === 'test_mode' ? 'Test' : 'Website'
                            })`
                          : 'Not delivered'}
                      </td>
                      <td className="px-3 py-3 text-[11px] text-[#484F49] tabular-nums">
                        <div>D: {formatTs(row.latestDelivery?.deliveredAt)}</div>
                        <div>V: {formatTs(row.latestDelivery?.viewedAt)}</div>
                        <div>A: {formatTs(row.latestDelivery?.acknowledgedAt)}</div>
                      </td>
                      <td className="px-3 py-3 tabular-nums">
                        <div
                          className={
                            row.acknowledged
                              ? 'font-semibold text-[#16A34A]'
                              : 'font-medium text-[#D97706]'
                          }
                        >
                          {row.acknowledged ? 'Acknowledged' : 'Pending'}
                        </div>
                        <div className="text-[11px] text-[#666D66]">
                          {formatTs(row.acknowledgedAt)}
                        </div>
                      </td>
                      <td className="px-3 py-3 tabular-nums">
                        {row.latestCallAttempt ? (
                          <div>
                            <span className="font-medium text-[#181C19]">
                              {row.latestCallAttempt.status}
                            </span>{' '}
                            · <span>{row.latestCallAttempt.outcome}</span>
                            <div className="text-[11px] text-[#666D66]">
                              {formatTs(
                                row.latestCallAttempt.startedAt ?? row.latestCallAttempt.createdAt,
                              )}
                            </div>
                          </div>
                        ) : (
                          <span className="text-[#666D66]">None</span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-[#484F49]">
                        {row.latestEscalation ? row.latestEscalation.status : '—'}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenNotice(row.noticeId);
                          }}
                          className="font-semibold text-[#5D7559] hover:underline whitespace-nowrap"
                        >
                          Open Notice
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Audit Timeline for Selected Notice or Recent Events */}
      <div className="rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E7E3D7] pb-3">
          <h3 className="font-serif text-lg font-medium text-[#181C19]">
            {selectedSummary
              ? `Communication Audit Log — ${selectedSummary.noticeTitle}`
              : 'Recent Communication Audit Events'}
          </h3>
          {selectedSummary && (
            <button
              type="button"
              onClick={() => onOpenNotice(selectedSummary.noticeId)}
              className="text-xs font-semibold text-[#F36F61] hover:underline"
            >
              Test / View in Notice
            </button>
          )}
        </div>

        {(selectedSummary ? selectedSummary.events : recentEvents).length === 0 ? (
          <p className="py-6 text-center text-xs text-[#666D66]">
            No communication events recorded yet. Open a notice to view website notification logs or test Mate Voice escalation.
          </p>
        ) : (
          <ul className="divide-y divide-[#E7E3D7] text-xs">
            {(selectedSummary ? selectedSummary.events : recentEvents).map((ev) => (
              <li key={ev.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div className="space-y-0.5">
                  <span className="font-semibold text-[#181C19]">{ev.summary}</span>
                  <div className="text-[11px] text-[#666D66]">
                    Event: {ev.eventType} · Actor: {ev.actor} ·{' '}
                    {ev.mode === 'test_mode' ? 'Safe Test Mode' : 'Live'}
                  </div>
                </div>
                <span className="text-[11px] text-[#666D66] tabular-nums">
                  {formatTs(ev.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
