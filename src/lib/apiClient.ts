import { auth } from './firebase';

export const GEMINI_QUOTA_FRIENDLY_MESSAGE =
  'AI processing is temporarily unavailable because the service has reached its usage limit. Please try again later.';

export interface ApiClientErrorMeta {
  code?: string;
  quotaCategory?: string | null;
  documentId?: number | null;
  fileName?: string | null;
  mimeType?: string | null;
}

export class ApiClientError extends Error {
  status: number;
  retryable: boolean;
  code: string;
  quotaCategory: string | null;
  documentId: number | null;
  fileName: string | null;
  mimeType: string | null;

  constructor(
    message: string,
    status = 500,
    retryable = false,
    meta: ApiClientErrorMeta = {},
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.retryable = retryable;
    this.code = meta.code ?? 'API_ERROR';
    this.quotaCategory = meta.quotaCategory ?? null;
    this.documentId = typeof meta.documentId === 'number' ? meta.documentId : null;
    this.fileName = typeof meta.fileName === 'string' ? meta.fileName : null;
    this.mimeType = typeof meta.mimeType === 'string' ? meta.mimeType : null;
  }
}

async function getBearerToken(forceRefresh = false): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new ApiClientError('You must be signed in to continue.', 401, false);
  }
  try {
    return await user.getIdToken(forceRefresh);
  } catch {
    throw new ApiClientError(
      'Unable to refresh your session token. Please check your connection or sign in again.',
      401,
      true,
    );
  }
}

function linkAbortSignals(external?: AbortSignal, timeoutMs?: number): {
  signal: AbortSignal;
  wasTimedOut: () => boolean;
  cleanup: () => void;
} {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort();
  };

  if (external) {
    if (external.aborted) {
      controller.abort();
    } else {
      external.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  if (timeoutMs && timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  return {
    signal: controller.signal,
    wasTimedOut: () => timedOut,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      if (external) {
        external.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

function defaultTimeoutForUrl(url: string): number {
  if (
    url.includes('/api/notices/analyze') ||
    url.includes('/api/academics/extract-marksheet')
  ) {
    return 75_000;
  }
  if (url.includes('/api/mate/chat') || url.includes('/api/ai/briefing')) {
    return 60_000;
  }
  return 30_000;
}

export async function apiRequest<T>(
  url: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    signal?: AbortSignal;
    timeoutMs?: number;
  } = {},
): Promise<T> {
  const executeFetch = async (forceRefreshToken: boolean): Promise<Response> => {
    const token = await getBearerToken(forceRefreshToken);
    const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
    const timeoutMs = options.timeoutMs ?? defaultTimeoutForUrl(url);
    const linked = linkAbortSignals(options.signal, timeoutMs);

    try {
      return await fetch(url, {
        method: options.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          ...(options.body !== undefined && !isFormData
            ? { 'Content-Type': 'application/json' }
            : {}),
        },
        body:
          options.body === undefined
            ? undefined
            : isFormData
              ? (options.body as FormData)
              : JSON.stringify(options.body),
        signal: linked.signal,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        if (linked.wasTimedOut() && !options.signal?.aborted) {
          throw new ApiClientError(
            'The server took too long to respond. Please retry.',
            504,
            true,
          );
        }
        throw err;
      }
      throw new ApiClientError(
        'Could not reach the PingMate server. Please check your connection, verify your file is under 15 MB, and retry.',
        0,
        true,
      );
    } finally {
      linked.cleanup();
    }
  };

  let response = await executeFetch(false);
  if (response.status === 401 && auth.currentUser) {
    response = await executeFetch(true);
  }

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const rawText = await response.text().catch(() => '');

  let payload: Record<string, unknown> | null = null;
  if (rawText.trim()) {
    try {
      const parsed = JSON.parse(rawText);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        payload = parsed as Record<string, unknown>;
      }
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const isQuotaStatus =
      response.status === 429 ||
      (typeof payload?.code === 'string' && payload.code.startsWith('GEMINI_QUOTA')) ||
      (!payload && /resource_exhausted|quota|rate.?limit/i.test(rawText));

    const errMsg =
      payload && typeof payload.error === 'string' && payload.error.trim()
        ? payload.error
        : isQuotaStatus
          ? GEMINI_QUOTA_FRIENDLY_MESSAGE
          : response.status >= 500
            ? `The server could not complete your request (status ${response.status}). Please try again.`
            : `Request failed with status ${response.status}.`;

    throw new ApiClientError(
      errMsg,
      isQuotaStatus ? 429 : response.status,
      isQuotaStatus
        ? false
        : Boolean(payload?.retryable) || (response.status >= 500 && response.status !== 501),
      {
        code:
          payload && typeof payload.code === 'string'
            ? payload.code
            : isQuotaStatus
              ? 'GEMINI_QUOTA_EXHAUSTED'
              : 'API_ERROR',
        quotaCategory:
          payload && typeof payload.quotaCategory === 'string'
            ? payload.quotaCategory
            : isQuotaStatus
              ? 'billing_or_quota'
              : null,
        documentId:
          payload && typeof payload.documentId === 'number' ? payload.documentId : null,
        fileName: payload && typeof payload.fileName === 'string' ? payload.fileName : null,
        mimeType: payload && typeof payload.mimeType === 'string' ? payload.mimeType : null,
      },
    );
  }

  if (!payload || (!contentType.includes('application/json') && rawText.trim().startsWith('<'))) {
    throw new ApiClientError(
      'The server returned an unexpected response format. Please try again.',
      502,
      true,
      { code: 'UNEXPECTED_RESPONSE_FORMAT' },
    );
  }

  return payload as T;
}

export async function fetchPrivateDocumentBlobUrl(
  documentId: number,
  signal?: AbortSignal,
): Promise<string> {
  const token = await getBearerToken(false);
  const linked = linkAbortSignals(signal, 30_000);
  let response: Response;
  try {
    response = await fetch(`/api/files/${documentId}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
      },
      signal: linked.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      if (linked.wasTimedOut() && !signal?.aborted) {
        throw new ApiClientError('Loading the document timed out. Please retry.', 504, true);
      }
      throw err;
    }
    throw new ApiClientError('Network error while loading your private document.', 0, true);
  } finally {
    linked.cleanup();
  }

  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as { error?: string };
    throw new ApiClientError(
      payload.error || 'Unable to load private document.',
      response.status,
      false,
    );
  }

  const blob = await response.blob();
  return URL.createObjectURL(blob);
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read the selected file.'));
    reader.readAsDataURL(file);
  });
}
