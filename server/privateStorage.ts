import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const UPLOAD_ROOT = path.resolve(process.cwd(), '.pingmate_private_uploads');
const MAX_FILE_BYTES = 15 * 1024 * 1024;
const ALLOWED_MIME_TO_EXT: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

export type PrivateStorageBackend = 'local' | 'supabase';

export interface PrivateStorageConfig {
  backend: PrivateStorageBackend;
  supabaseUrl?: string;
  bucketName?: string;
}

export interface SupabaseStorageFileApiLike {
  upload(
    path: string,
    fileBody: Buffer,
    fileOptions?: {
      cacheControl?: string;
      contentType?: string;
      upsert?: boolean;
      metadata?: Record<string, string>;
    },
  ): Promise<{ data: { path: string } | null; error: unknown | null }>;
  download(
    path: string,
    options?: Record<string, unknown>,
    parameters?: { cache?: RequestCache },
  ): Promise<{ data: Blob | null; error: unknown | null }>;
  remove(paths: string[]): Promise<{ data: unknown[] | null; error: unknown | null }>;
}

export interface SupabaseStorageClientLike {
  storage: {
    from(bucketName: string): SupabaseStorageFileApiLike;
  };
}

let customSupabaseClientForTests: SupabaseStorageClientLike | null = null;
let cachedSupabaseClient: { cacheKey: string; client: SupabaseClient } | null = null;

export function setSupabaseStorageClientForTesting(client: SupabaseStorageClientLike | null): void {
  customSupabaseClientForTests = client;
}

export class PrivateStorageError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'PrivateStorageError';
    this.statusCode = statusCode;
  }
}

function resolveSupabaseConfig(): { supabaseUrl: string; supabaseSecretKey: string; bucketName: string } {
  const supabaseUrl = (process.env.SUPABASE_URL ?? '').trim();
  const supabaseSecretKey = (process.env.SUPABASE_SECRET_KEY ?? '').trim();
  const bucketName = (process.env.SUPABASE_BUCKET_NAME ?? '').trim();

  const missing: string[] = [];
  if (!supabaseUrl) missing.push('SUPABASE_URL');
  if (!supabaseSecretKey) missing.push('SUPABASE_SECRET_KEY');
  if (!bucketName) missing.push('SUPABASE_BUCKET_NAME');

  if (missing.length > 0) {
    console.error(
      `[PrivateStorage] Configuration error: STORAGE_BACKEND=supabase requires ${missing.join(', ')} to be configured.`,
    );
    throw new PrivateStorageError('Private document storage is not configured on the server.', 500);
  }

  try {
    const parsedUrl = new URL(supabaseUrl);
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      throw new Error('Invalid protocol');
    }
  } catch {
    console.error('[PrivateStorage] Configuration error: SUPABASE_URL must be a valid HTTP(S) URL.');
    throw new PrivateStorageError('Private document storage is misconfigured on the server.', 500);
  }

  if (bucketName.includes('/') || bucketName.includes('\\') || bucketName.includes('..')) {
    console.error('[PrivateStorage] Configuration error: SUPABASE_BUCKET_NAME contains invalid characters.');
    throw new PrivateStorageError('Private document storage is misconfigured on the server.', 500);
  }

  return { supabaseUrl, supabaseSecretKey, bucketName };
}

export function getPrivateStorageConfig(): PrivateStorageConfig {
  const rawBackend = (process.env.STORAGE_BACKEND ?? '').trim().toLowerCase();
  const backend: PrivateStorageBackend = !rawBackend ? 'local' : (rawBackend as PrivateStorageBackend);

  if (backend !== 'local' && backend !== 'supabase') {
    console.error(
      `[PrivateStorage] Configuration error: Unsupported STORAGE_BACKEND "${rawBackend}". Expected "local" or "supabase".`,
    );
    throw new PrivateStorageError('Private document storage is misconfigured on the server.', 500);
  }

  if (backend === 'local') {
    return { backend: 'local' };
  }

  const { supabaseUrl, bucketName } = resolveSupabaseConfig();
  return {
    backend: 'supabase',
    supabaseUrl,
    bucketName,
  };
}

export function validatePrivateStorageConfig(): PrivateStorageConfig {
  return getPrivateStorageConfig();
}

function getSupabaseStorageClient(supabaseUrl: string, supabaseSecretKey: string): SupabaseStorageClientLike {
  if (customSupabaseClientForTests) {
    return customSupabaseClientForTests;
  }
  const cacheKey = `${supabaseUrl}::${crypto
    .createHash('sha256')
    .update(supabaseSecretKey)
    .digest('hex')}`;
  if (!cachedSupabaseClient || cachedSupabaseClient.cacheKey !== cacheKey) {
    cachedSupabaseClient = {
      cacheKey,
      client: createClient(supabaseUrl, supabaseSecretKey, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
      }),
    };
  }
  return cachedSupabaseClient.client as unknown as SupabaseStorageClientLike;
}

function sanitizeUidSegment(uid: string): string {
  const clean = uid.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!clean) {
    throw new PrivateStorageError('Invalid student identifier.', 400);
  }
  return clean;
}

function normalizeAndValidateStorageKey(storageKey: string, expectedStudentUid?: string): string {
  if (typeof storageKey !== 'string' || !storageKey || storageKey.includes('\0')) {
    throw new PrivateStorageError('Invalid document storage path.', 403);
  }

  const posixKey = storageKey.replace(/\\/g, '/');
  if (posixKey.startsWith('/')) {
    throw new PrivateStorageError('Invalid document storage path.', 403);
  }

  const segments = posixKey.split('/');
  if (segments.length < 2 || segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    throw new PrivateStorageError('Invalid document storage path.', 403);
  }

  if (expectedStudentUid !== undefined) {
    const safeExpectedUid = sanitizeUidSegment(expectedStudentUid);
    if (segments[0] !== safeExpectedUid) {
      throw new PrivateStorageError('Access denied for this private document.', 403);
    }
  }

  return segments.join('/');
}

function resolveConfinedPath(relativeStorageKey: string, expectedStudentUid?: string): string {
  const normalizedKey = normalizeAndValidateStorageKey(relativeStorageKey, expectedStudentUid);
  const resolved = path.resolve(UPLOAD_ROOT, normalizedKey);
  if (!resolved.startsWith(UPLOAD_ROOT + path.sep)) {
    throw new PrivateStorageError('Invalid document storage path.', 403);
  }
  return resolved;
}

function getNumericStatus(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const e = err as { statusCode?: unknown; status?: unknown; code?: unknown };
  for (const candidate of [e.statusCode, e.status, e.code]) {
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return candidate;
    if (typeof candidate === 'string' && /^\d{3}$/.test(candidate.trim())) {
      return Number(candidate.trim());
    }
  }
  return undefined;
}

function getSafeErrorCode(err: unknown): string {
  if (!err || typeof err !== 'object') return 'UNKNOWN';
  const e = err as { statusCode?: unknown; status?: unknown; code?: unknown; name?: unknown };
  if (e.statusCode !== undefined) return String(e.statusCode);
  if (e.status !== undefined) return String(e.status);
  if (e.code !== undefined) return String(e.code);
  if (e.name !== undefined) return String(e.name);
  return 'UNKNOWN';
}

function isSupabaseNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  if (getNumericStatus(err) === 404) return true;
  const msg = typeof (err as { message?: unknown }).message === 'string'
    ? ((err as { message: string }).message)
    : '';
  const errorLabel = typeof (err as { error?: unknown }).error === 'string'
    ? ((err as { error: string }).error)
    : '';
  return /not[_\s-]?found|no such object/i.test(`${msg} ${errorLabel}`);
}

function mapSupabaseStorageError(operation: 'upload' | 'read', err: unknown): PrivateStorageError {
  if (err instanceof PrivateStorageError) {
    return err;
  }
  if (operation === 'read' && isSupabaseNotFoundError(err)) {
    return new PrivateStorageError('Document file was not found.', 404);
  }
  console.error(`[PrivateStorage] Supabase ${operation} failed (code=${getSafeErrorCode(err)}).`);
  return new PrivateStorageError(
    'Private document storage is temporarily unavailable. Please try again shortly.',
    503,
  );
}

export function normalizeAllowedMimeType(mimeType: string): 'application/pdf' | 'image/jpeg' | 'image/png' {
  const lower = mimeType.toLowerCase().trim();
  if (lower === 'image/jpg') return 'image/jpeg';
  if (lower === 'application/pdf' || lower === 'image/jpeg' || lower === 'image/png') {
    return lower;
  }
  throw new PrivateStorageError(
    'Unsupported file format. Only PDF, JPG, JPEG, and PNG files are accepted.',
    400,
  );
}

export function validateFileMagicBytes(
  normalizedMime: 'application/pdf' | 'image/jpeg' | 'image/png',
  buffer: Buffer,
): void {
  if (buffer.length === 0) {
    throw new PrivateStorageError('Uploaded file appears empty.', 400);
  }
  if (buffer.length > MAX_FILE_BYTES) {
    throw new PrivateStorageError('File size exceeds the 15 MB limit.', 400);
  }

  if (normalizedMime === 'application/pdf') {
    const headerSlice = buffer.subarray(0, Math.min(1024, buffer.length));
    if (!headerSlice.includes(Buffer.from('%PDF-'))) {
      throw new PrivateStorageError(
        'The uploaded file is not a valid PDF document. Please check the file and try again.',
        400,
      );
    }
    return;
  }

  if (normalizedMime === 'image/png') {
    const isPng =
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a;
    if (!isPng) {
      throw new PrivateStorageError(
        'The uploaded file is not a valid PNG image. Please upload a real PNG file.',
        400,
      );
    }
    return;
  }

  if (normalizedMime === 'image/jpeg') {
    const isJpeg =
      buffer.length >= 3 &&
      buffer[0] === 0xff &&
      buffer[1] === 0xd8 &&
      buffer[2] === 0xff;
    if (!isJpeg) {
      throw new PrivateStorageError(
        'The uploaded file is not a valid JPG/JPEG image. Please upload a real JPEG file.',
        400,
      );
    }
  }
}

export async function savePrivateStudentBuffer(params: {
  studentUid: string;
  mimeType: string;
  buffer: Buffer;
}): Promise<{ storageKey: string; byteSize: number; normalizedMime: 'application/pdf' | 'image/jpeg' | 'image/png' }> {
  const normalizedMime = normalizeAllowedMimeType(params.mimeType);
  validateFileMagicBytes(normalizedMime, params.buffer);

  const ext = ALLOWED_MIME_TO_EXT[normalizedMime];
  const safeUid = sanitizeUidSegment(params.studentUid);
  const fileName = `${crypto.randomUUID()}.${ext}`;
  const storageKey = `${safeUid}/${fileName}`;

  const config = getPrivateStorageConfig();

  if (config.backend === 'supabase') {
    const { supabaseUrl, supabaseSecretKey, bucketName } = resolveSupabaseConfig();
    const objectPath = normalizeAndValidateStorageKey(storageKey, safeUid);
    try {
      const client = getSupabaseStorageClient(supabaseUrl, supabaseSecretKey);
      const { error } = await client.storage.from(bucketName).upload(objectPath, params.buffer, {
        contentType: normalizedMime,
        cacheControl: '0',
        upsert: false,
        metadata: {
          studentUid: safeUid,
        },
      });
      if (error) {
        throw error;
      }
      return {
        storageKey,
        byteSize: params.buffer.length,
        normalizedMime,
      };
    } catch (err) {
      throw mapSupabaseStorageError('upload', err);
    }
  }

  const studentDir = path.resolve(UPLOAD_ROOT, safeUid);
  if (!studentDir.startsWith(UPLOAD_ROOT + path.sep)) {
    throw new PrivateStorageError('Invalid storage directory.', 403);
  }

  await fs.promises.mkdir(studentDir, { recursive: true });
  const targetPath = resolveConfinedPath(storageKey, safeUid);

  await fs.promises.writeFile(targetPath, params.buffer);
  return {
    storageKey,
    byteSize: params.buffer.length,
    normalizedMime,
  };
}

export async function savePrivateStudentFile(params: {
  studentUid: string;
  mimeType: string;
  base64Data: string;
}): Promise<{ storageKey: string; byteSize: number; normalizedMime: 'application/pdf' | 'image/jpeg' | 'image/png' }> {
  const cleanedBase64 = params.base64Data.trim().replace(/^data:[^;]+;base64,/, '');
  if (!cleanedBase64) {
    throw new PrivateStorageError('Uploaded file appears empty.', 400);
  }

  const buffer = Buffer.from(cleanedBase64, 'base64');
  if (buffer.length === 0) {
    throw new PrivateStorageError('Uploaded file could not be decoded.', 400);
  }
  return savePrivateStudentBuffer({
    studentUid: params.studentUid,
    mimeType: params.mimeType,
    buffer,
  });
}

export async function readPrivateStudentFile(
  storageKey: string,
  expectedStudentUid?: string,
): Promise<Buffer> {
  const normalizedKey = normalizeAndValidateStorageKey(storageKey, expectedStudentUid);
  const config = getPrivateStorageConfig();

  if (config.backend === 'supabase') {
    const { supabaseUrl, supabaseSecretKey, bucketName } = resolveSupabaseConfig();
    try {
      const client = getSupabaseStorageClient(supabaseUrl, supabaseSecretKey);
      const { data, error } = await client.storage
        .from(bucketName)
        .download(normalizedKey, {}, { cache: 'no-store' });
      if (error) {
        throw error;
      }
      if (!data) {
        throw new PrivateStorageError('Document file was not found.', 404);
      }
      const arrayBuf = await data.arrayBuffer();
      return Buffer.from(arrayBuf);
    } catch (err) {
      throw mapSupabaseStorageError('read', err);
    }
  }

  const targetPath = resolveConfinedPath(normalizedKey, expectedStudentUid);
  if (!fs.existsSync(targetPath)) {
    throw new PrivateStorageError('Document file was not found.', 404);
  }
  return fs.promises.readFile(targetPath);
}

export async function deletePrivateStudentFile(
  storageKey: string,
  expectedStudentUid?: string,
): Promise<void> {
  const normalizedKey = normalizeAndValidateStorageKey(storageKey, expectedStudentUid);
  const config = getPrivateStorageConfig();

  if (config.backend === 'supabase') {
    const { supabaseUrl, supabaseSecretKey, bucketName } = resolveSupabaseConfig();
    try {
      const client = getSupabaseStorageClient(supabaseUrl, supabaseSecretKey);
      const { error } = await client.storage.from(bucketName).remove([normalizedKey]);
      if (error && !isSupabaseNotFoundError(error)) {
        console.error(
          `[PrivateStorage] Failed to delete Supabase private file (code=${getSafeErrorCode(error)}).`,
        );
      }
    } catch (err) {
      console.error(
        `[PrivateStorage] Failed to delete Supabase private file (code=${getSafeErrorCode(err)}).`,
      );
    }
    return;
  }

  try {
    const targetPath = resolveConfinedPath(normalizedKey, expectedStudentUid);
    if (fs.existsSync(targetPath)) {
      await fs.promises.unlink(targetPath);
    }
  } catch (err) {
    console.error('[PrivateStorage] Failed to delete local private file:', err);
  }
}

export async function runWithStorageRollback<T>(
  storageKey: string,
  studentUid: string,
  persistFn: () => Promise<T>,
): Promise<T> {
  try {
    return await persistFn();
  } catch (err) {
    await deletePrivateStudentFile(storageKey, studentUid).catch((cleanupErr) => {
      console.error('[PrivateStorage] Compensating cleanup failed:', cleanupErr);
    });
    throw err;
  }
}
