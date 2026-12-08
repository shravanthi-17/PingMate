import crypto from 'crypto';
import type { Request } from 'express';
import type {
  ProviderConfigurationStatus,
  VapiValidationDiagnostic,
} from '../src/types/pingmate.ts';

let lastVapiValidation: VapiValidationDiagnostic | null = null;

export function setLastVapiValidation(report: VapiValidationDiagnostic | null) {
  lastVapiValidation = report;
}

export function getLastVapiValidation(): VapiValidationDiagnostic | null {
  return lastVapiValidation;
}

export function isVapiOutboundCallsEnabled(): boolean {
  return process.env.VAPI_OUTBOUND_CALLS_ENABLED?.trim().toLowerCase() === 'true';
}

export function isPublicHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.endsWith('.local')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function getProviderConfigStatus(): ProviderConfigurationStatus {
  const vapiMissing: string[] = [];
  if (!process.env.VAPI_API_KEY?.trim()) vapiMissing.push('VAPI_API_KEY');
  if (!process.env.VAPI_PHONE_NUMBER_ID?.trim()) vapiMissing.push('VAPI_PHONE_NUMBER_ID');
  const vapiAssistantIdConfigured = Boolean(process.env.VAPI_ASSISTANT_ID?.trim());
  if (!vapiAssistantIdConfigured) vapiMissing.push('VAPI_ASSISTANT_ID');

  const vapiConfigured = vapiMissing.length === 0;
  const vapiOutboundCallsEnabled = isVapiOutboundCallsEnabled();
  const validationPassed = Boolean(lastVapiValidation?.checked && lastVapiValidation.valid);

  return {
    websiteNotificationsEnabled: true,
    vapiConfigured,
    vapiMissing,
    vapiAssistantIdConfigured,
    vapiOutboundCallsEnabled,
    vapiLiveReady: vapiConfigured && vapiOutboundCallsEnabled && validationPassed,
    vapiValidation: lastVapiValidation,
    webhookSecretsConfigured: {
      vapiWebhookSecret: Boolean(process.env.VAPI_WEBHOOK_SECRET?.trim()),
    },
  };
}

export function normalizeE164Phone(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const stripped = raw.trim().replace(/[\s\-().]/g, '');
  if (!stripped) return '';
  const withPlus = stripped.startsWith('00') ? `+${stripped.slice(2)}` : stripped;
  if (/^\+[1-9]\d{6,14}$/.test(withPlus)) {
    return withPlus;
  }
  return '';
}

export function maskPhoneNumber(phone: string): string {
  const trimmed = phone.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 6) return '••••';
  return `${trimmed.slice(0, 3)}••••${trimmed.slice(-4)}`;
}

export function generateAckToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  return {
    rawToken,
    tokenHash: hashAckToken(rawToken),
  };
}

export function hashAckToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
}

export function sanitizeHHMM(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  return /^([01]\d|2[0-3]):([0-5]\d)$/.test(trimmed) ? trimmed : fallback;
}

export function sanitizeTimezone(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return 'UTC';
  const candidate = raw.trim();
  try {
    Intl.DateTimeFormat('en-US', { timeZone: candidate });
    return candidate;
  } catch {
    return 'UTC';
  }
}

function parseMinutes(hhmm: string): number {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!match) return 0;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function getMinutesInTimezone(date: Date, timezone: string): number {
  const tz = sanitizeTimezone(timezone);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const hourPart = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const minutePart = parts.find((p) => p.type === 'minute')?.value ?? '00';
  const hour = Number(hourPart) % 24;
  const minute = Number(minutePart) % 60;
  return hour * 60 + minute;
}

export function isWithinQuietHours(
  date: Date,
  quietStartHHMM: string,
  quietEndHHMM: string,
  timezone: string,
): boolean {
  const start = parseMinutes(sanitizeHHMM(quietStartHHMM, '22:00'));
  const end = parseMinutes(sanitizeHHMM(quietEndHHMM, '08:00'));
  if (start === end) return false;
  const current = getMinutesInTimezone(date, timezone);

  if (start < end) {
    // Daytime window e.g. 13:00 -> 15:00
    return current >= start && current < end;
  }
  // Overnight window e.g. 22:00 -> 08:00
  return current >= start || current < end;
}

export function computeNextAllowedCallTime(
  targetDate: Date,
  quietStartHHMM: string,
  quietEndHHMM: string,
  timezone: string,
): Date {
  const tz = sanitizeTimezone(timezone);
  const start = sanitizeHHMM(quietStartHHMM, '22:00');
  const end = sanitizeHHMM(quietEndHHMM, '08:00');
  if (!isWithinQuietHours(targetDate, start, end, tz)) {
    return targetDate;
  }

  const endMin = parseMinutes(end);
  const currentMin = getMinutesInTimezone(targetDate, tz);
  let deltaMinutes = endMin - currentMin;
  if (deltaMinutes <= 0) {
    deltaMinutes += 24 * 60;
  }
  return new Date(targetDate.getTime() + deltaMinutes * 60_000);
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export const DEFAULT_VAPI_WEBHOOK_TOLERANCE_SECONDS = 300;

export function getVapiWebhookToleranceSeconds(): number {
  const raw = process.env.VAPI_WEBHOOK_TOLERANCE_SECONDS?.trim();
  if (!raw) return DEFAULT_VAPI_WEBHOOK_TOLERANCE_SECONDS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_VAPI_WEBHOOK_TOLERANCE_SECONDS;
  }
  return Math.min(3600, Math.max(30, Math.round(parsed)));
}

export interface VapiWebhookVerifyOptions {
  toleranceSeconds?: number;
  nowMs?: number;
}

function parseVapiTimestampMs(rawTimestamp: string): number | null {
  const trimmed = rawTimestamp.trim();
  if (!trimmed) return null;

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num <= 0) return null;
    return num < 1e12 ? Math.round(num * 1000) : Math.round(num);
  }

  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/.test(trimmed)) {
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? ms : null;
  }

  return null;
}

export function verifyVapiWebhookSignature(
  headers: Record<string, string | string[] | undefined>,
  rawBody: Buffer | undefined,
  configuredSecret: string | undefined,
  options?: VapiWebhookVerifyOptions,
): { valid: boolean; reason?: string } {
  const secret = configuredSecret?.trim();
  if (!secret) {
    return { valid: false, reason: 'VAPI_WEBHOOK_SECRET is not configured.' };
  }

  const getHeader = (name: string): string => {
    const lower = name.toLowerCase();
    let val = headers[lower];
    if (val === undefined) {
      for (const [key, entry] of Object.entries(headers)) {
        if (key.toLowerCase() === lower) {
          val = entry;
          break;
        }
      }
    }
    if (Array.isArray(val)) return (val[0] ?? '').trim();
    return typeof val === 'string' ? val.trim() : '';
  };

  const xSignature = getHeader('x-signature');
  const xTimestamp = getHeader('x-timestamp');
  const legacyHmac = getHeader('x-vapi-signature');
  const legacySecret = getHeader('x-vapi-secret');
  const authHeader = getHeader('authorization');
  const bearerSecret = /^Bearer\s+(.+)$/i.test(authHeader)
    ? authHeader.replace(/^Bearer\s+/i, '').trim()
    : '';

  // Primary Vapi HMAC-SHA256 verification: x-signature + x-timestamp over `${timestamp}.${rawBody}`
  if (xSignature || xTimestamp) {
    if (!xSignature) {
      return { valid: false, reason: 'Missing x-signature header for Vapi webhook signature.' };
    }
    if (!xTimestamp) {
      return { valid: false, reason: 'Missing x-timestamp header for Vapi webhook signature.' };
    }
    if (!rawBody || !Buffer.isBuffer(rawBody)) {
      return { valid: false, reason: 'Raw request body is required for webhook signature verification.' };
    }

    const timestampMs = parseVapiTimestampMs(xTimestamp);
    if (timestampMs === null) {
      return { valid: false, reason: 'Invalid or malformed Vapi webhook timestamp.' };
    }

    const toleranceSec =
      options?.toleranceSeconds && options.toleranceSeconds > 0
        ? options.toleranceSeconds
        : getVapiWebhookToleranceSeconds();
    const toleranceMs = toleranceSec * 1000;
    const nowMs = options?.nowMs ?? Date.now();

    if (timestampMs < nowMs - toleranceMs) {
      return { valid: false, reason: 'Vapi webhook timestamp has expired.' };
    }
    if (timestampMs > nowMs + toleranceMs) {
      return { valid: false, reason: 'Vapi webhook timestamp is outside allowed future tolerance.' };
    }

    const normalizedSig = xSignature.toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(normalizedSig)) {
      return { valid: false, reason: 'Invalid Vapi webhook signature.' };
    }

    const signedPayload = Buffer.concat([Buffer.from(`${xTimestamp}.`, 'utf8'), rawBody]);
    const expectedHex = crypto
      .createHmac('sha256', Buffer.from(secret, 'utf8'))
      .update(signedPayload)
      .digest('hex')
      .toLowerCase();

    if (!timingSafeEqualStrings(normalizedSig, expectedHex)) {
      return { valid: false, reason: 'Invalid Vapi webhook signature.' };
    }

    if (legacySecret && !timingSafeEqualStrings(legacySecret, secret)) {
      return { valid: false, reason: 'Invalid Vapi webhook secret header.' };
    }

    return { valid: true };
  }

  // Legacy raw-body HMAC-SHA256 verification via x-vapi-signature
  if (legacyHmac) {
    if (!rawBody || !Buffer.isBuffer(rawBody)) {
      return { valid: false, reason: 'Raw request body is required for webhook signature verification.' };
    }
    const cleanProvided = legacyHmac.replace(/^sha256=/i, '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(cleanProvided)) {
      return { valid: false, reason: 'Invalid Vapi webhook HMAC signature.' };
    }
    const expectedHex = crypto
      .createHmac('sha256', Buffer.from(secret, 'utf8'))
      .update(rawBody)
      .digest('hex')
      .toLowerCase();
    if (timingSafeEqualStrings(cleanProvided, expectedHex)) {
      return { valid: true };
    }
    return { valid: false, reason: 'Invalid Vapi webhook HMAC signature.' };
  }

  // Legacy static secret / Bearer token verification
  const secretHeader = legacySecret || bearerSecret;
  if (secretHeader) {
    if (timingSafeEqualStrings(secretHeader, secret)) {
      return { valid: true };
    }
    return { valid: false, reason: 'Invalid Vapi webhook secret header.' };
  }

  return { valid: false, reason: 'Missing Vapi webhook verification header.' };
}

export function buildAppBaseUrl(req?: Request): string {
  const configured = process.env.APP_URL?.trim();
  if (configured && configured !== 'MY_APP_URL') {
    return configured.replace(/\/+$/, '');
  }
  if (req) {
    const proto = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim() || req.protocol || 'http';
    const host = (req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0]?.trim() || req.get('host');
    if (host) {
      return `${proto}://${host}`.replace(/\/+$/, '');
    }
  }
  return `http://localhost:${Number(process.env.PORT) || 3000}`;
}
