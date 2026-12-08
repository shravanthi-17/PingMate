/// <reference types="node" />
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  deletePrivateStudentFile,
  getPrivateStorageConfig,
  PrivateStorageError,
  readPrivateStudentFile,
  runWithStorageRollback,
  savePrivateStudentBuffer,
  savePrivateStudentFile,
  setSupabaseStorageClientForTesting,
  type SupabaseStorageClientLike,
} from '../server/privateStorage.ts';

function withStorageEnv(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<void> | void,
) {
  const keys = [
    'STORAGE_BACKEND',
    'SUPABASE_URL',
    'SUPABASE_SECRET_KEY',
    'SUPABASE_BUCKET_NAME',
  ];
  const prev: Record<string, string | undefined> = {};
  for (const k of keys) {
    prev[k] = process.env[k];
    if (k in overrides) {
      const val = overrides[k];
      if (val === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = val;
      }
    }
  }
  return Promise.resolve()
    .then(() => fn())
    .finally(() => {
      setSupabaseStorageClientForTesting(null);
      for (const k of keys) {
        if (prev[k] === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = prev[k];
        }
      }
    });
}

function createMockSupabaseStorage() {
  const objects = new Map<
    string,
    {
      data: Buffer;
      options: Record<string, unknown>;
    }
  >();
  const calls: Array<{ op: string; bucket: string; objectPath: string }> = [];
  let failUploadWith: unknown = null;
  let failDownloadWith: unknown = null;
  let failRemoveWith: unknown = null;

  const client: SupabaseStorageClientLike = {
    storage: {
      from(bucketName: string) {
        return {
          async upload(objectPath: string, fileBody: Buffer, fileOptions?: Record<string, unknown>) {
            calls.push({ op: 'upload', bucket: bucketName, objectPath });
            if (failUploadWith) {
              return { data: null, error: failUploadWith };
            }
            const fullKey = `${bucketName}/${objectPath}`;
            objects.set(fullKey, {
              data: Buffer.from(fileBody),
              options: fileOptions ?? {},
            });
            return { data: { path: objectPath }, error: null };
          },
          async download(objectPath: string) {
            calls.push({ op: 'download', bucket: bucketName, objectPath });
            if (failDownloadWith) {
              return { data: null, error: failDownloadWith };
            }
            const fullKey = `${bucketName}/${objectPath}`;
            const entry = objects.get(fullKey);
            if (!entry) {
              return {
                data: null,
                error: Object.assign(new Error('Object not found'), {
                  name: 'StorageApiError',
                  status: 400,
                  statusCode: '404',
                }),
              };
            }
            return {
              data: new Blob([new Uint8Array(entry.data)], {
                type: (entry.options.contentType as string) || 'application/octet-stream',
              }),
              error: null,
            };
          },
          async remove(paths: string[]) {
            for (const p of paths) {
              calls.push({ op: 'remove', bucket: bucketName, objectPath: p });
            }
            if (failRemoveWith) {
              return { data: null, error: failRemoveWith };
            }
            const removed: Array<{ name: string }> = [];
            for (const p of paths) {
              const fullKey = `${bucketName}/${p}`;
              if (objects.delete(fullKey)) {
                removed.push({ name: p });
              }
            }
            return { data: removed, error: null };
          },
        };
      },
    },
  };

  return {
    client,
    objects,
    calls,
    setFailUpload(err: unknown) {
      failUploadWith = err;
    },
    setFailDownload(err: unknown) {
      failDownloadWith = err;
    },
    setFailRemove(err: unknown) {
      failRemoveWith = err;
    },
  };
}

test('defaults to local backend without Supabase credentials and enforces expectedStudentUid', async () => {
  await withStorageEnv(
    {
      STORAGE_BACKEND: undefined,
      SUPABASE_URL: undefined,
      SUPABASE_SECRET_KEY: undefined,
      SUPABASE_BUCKET_NAME: undefined,
    },
    async () => {
      const cfg = getPrivateStorageConfig();
      assert.equal(cfg.backend, 'local');

      const ownerUid = `local-owner-${crypto.randomBytes(3).toString('hex')}`;
      const otherUid = `local-other-${crypto.randomBytes(3).toString('hex')}`;
      const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF', 'utf8');

      try {
        const saved = await savePrivateStudentBuffer({
          studentUid: ownerUid,
          mimeType: 'application/pdf',
          buffer: pdfBytes,
        });
        assert.match(saved.storageKey, new RegExp(`^${ownerUid}/[0-9a-f-]+\\.pdf$`));

        const reread = await readPrivateStudentFile(saved.storageKey, ownerUid);
        assert.deepEqual(reread, pdfBytes);

        await assert.rejects(
          () => readPrivateStudentFile(saved.storageKey, otherUid),
          (err: unknown) => err instanceof PrivateStorageError && err.statusCode === 403,
        );

        await assert.rejects(
          () => deletePrivateStudentFile(saved.storageKey, otherUid),
          (err: unknown) => err instanceof PrivateStorageError && err.statusCode === 403,
        );

        await assert.rejects(
          () => readPrivateStudentFile(`../${ownerUid}/secret.pdf`, ownerUid),
          (err: unknown) => err instanceof PrivateStorageError && err.statusCode === 403,
        );

        await deletePrivateStudentFile(saved.storageKey, ownerUid);
        await assert.rejects(
          () => readPrivateStudentFile(saved.storageKey, ownerUid),
          (err: unknown) => err instanceof PrivateStorageError && err.statusCode === 404,
        );
      } finally {
        const dir = path.resolve(process.cwd(), '.pingmate_private_uploads', ownerUid);
        if (fs.existsSync(dir)) {
          await fs.promises.rm(dir, { recursive: true, force: true });
        }
      }
    },
  );
});

test('fails safely when STORAGE_BACKEND=supabase is missing required config or backend is unsupported', async () => {
  for (const envOverrides of [
    {
      STORAGE_BACKEND: 'supabase',
      SUPABASE_URL: '',
      SUPABASE_SECRET_KEY: 'sb_secret_dummy',
      SUPABASE_BUCKET_NAME: 'pingmate-private',
    },
    {
      STORAGE_BACKEND: 'supabase',
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SECRET_KEY: '',
      SUPABASE_BUCKET_NAME: 'pingmate-private',
    },
    {
      STORAGE_BACKEND: 'supabase',
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SECRET_KEY: 'sb_secret_dummy',
      SUPABASE_BUCKET_NAME: '',
    },
    {
      STORAGE_BACKEND: 'supabase',
      SUPABASE_URL: 'not-a-valid-url',
      SUPABASE_SECRET_KEY: 'sb_secret_dummy',
      SUPABASE_BUCKET_NAME: 'pingmate-private',
    },
  ]) {
    await withStorageEnv(envOverrides, async () => {
      assert.throws(
        () => getPrivateStorageConfig(),
        (err: unknown) =>
          err instanceof PrivateStorageError &&
          err.statusCode === 500 &&
          !err.message.includes('sb_secret_dummy') &&
          !err.message.includes('SUPABASE_SECRET_KEY'),
      );

      const pdfBytes = Buffer.from('%PDF-1.4\n%%EOF', 'utf8');
      await assert.rejects(
        () =>
          savePrivateStudentBuffer({
            studentUid: 'student-1',
            mimeType: 'application/pdf',
            buffer: pdfBytes,
          }),
        (err: unknown) => err instanceof PrivateStorageError && err.statusCode === 500,
      );
    });
  }

  for (const unsupported of ['gcs', 's3']) {
    await withStorageEnv({ STORAGE_BACKEND: unsupported }, async () => {
      assert.throws(
        () => getPrivateStorageConfig(),
        (err: unknown) => err instanceof PrivateStorageError && err.statusCode === 500,
      );
    });
  }
});

test('validates 15MB size limit, MIME type, and magic bytes BEFORE calling Supabase Storage', async () => {
  await withStorageEnv(
    {
      STORAGE_BACKEND: 'supabase',
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SECRET_KEY: 'sb_secret_dummy',
      SUPABASE_BUCKET_NAME: 'pingmate-private',
    },
    async () => {
      const mock = createMockSupabaseStorage();
      setSupabaseStorageClientForTesting(mock.client);

      await assert.rejects(
        () =>
          savePrivateStudentBuffer({
            studentUid: 'student-1',
            mimeType: 'text/plain',
            buffer: Buffer.from('hello'),
          }),
        (err: unknown) => err instanceof PrivateStorageError && err.statusCode === 400,
      );

      await assert.rejects(
        () =>
          savePrivateStudentBuffer({
            studentUid: 'student-1',
            mimeType: 'application/pdf',
            buffer: Buffer.from('not-a-real-pdf'),
          }),
        (err: unknown) => err instanceof PrivateStorageError && err.statusCode === 400,
      );

      await assert.rejects(
        () =>
          savePrivateStudentBuffer({
            studentUid: 'student-1',
            mimeType: 'image/png',
            buffer: Buffer.alloc(15 * 1024 * 1024 + 1, 0x89),
          }),
        (err: unknown) => err instanceof PrivateStorageError && err.statusCode === 400,
      );

      assert.equal(mock.calls.length, 0);
    },
  );
});

test('Supabase upload, private metadata, download, expectedStudentUid isolation, and deletion work end-to-end', async () => {
  await withStorageEnv(
    {
      STORAGE_BACKEND: 'supabase',
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SECRET_KEY: 'sb_secret_dummy',
      SUPABASE_BUCKET_NAME: 'pingmate-private',
    },
    async () => {
      const mock = createMockSupabaseStorage();
      setSupabaseStorageClientForTesting(mock.client);

      const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
      const base64Data = `data:image/png;base64,${pngHeader.toString('base64')}`;

      const saved = await savePrivateStudentFile({
        studentUid: 'student_abc',
        mimeType: 'image/png',
        base64Data,
      });

      assert.match(saved.storageKey, /^student_abc\/[0-9a-f-]+\.png$/);
      assert.equal(saved.normalizedMime, 'image/png');
      assert.equal(saved.byteSize, pngHeader.length);

      const storedEntry = mock.objects.get(`pingmate-private/${saved.storageKey}`);
      assert.ok(storedEntry);
      assert.deepEqual(storedEntry.data, pngHeader);
      assert.equal(storedEntry.options.contentType, 'image/png');
      assert.equal(storedEntry.options.cacheControl, '0');
      assert.equal(storedEntry.options.upsert, false);
      assert.deepEqual(storedEntry.options.metadata, { studentUid: 'student_abc' });

      const downloaded = await readPrivateStudentFile(saved.storageKey, 'student_abc');
      assert.deepEqual(downloaded, pngHeader);

      await assert.rejects(
        () => readPrivateStudentFile(saved.storageKey, 'student_other'),
        (err: unknown) => err instanceof PrivateStorageError && err.statusCode === 403,
      );

      await assert.rejects(
        () => deletePrivateStudentFile(saved.storageKey, 'student_other'),
        (err: unknown) => err instanceof PrivateStorageError && err.statusCode === 403,
      );
      assert.ok(mock.objects.has(`pingmate-private/${saved.storageKey}`));

      await deletePrivateStudentFile(saved.storageKey, 'student_abc');
      assert.equal(mock.objects.has(`pingmate-private/${saved.storageKey}`), false);

      // Deleting an already-absent object is idempotent
      await deletePrivateStudentFile(saved.storageKey, 'student_abc');
    },
  );
});

test('maps missing Supabase objects to 404 and transient Supabase failures to 503 without leaking secrets or bucket details', async () => {
  await withStorageEnv(
    {
      STORAGE_BACKEND: 'supabase',
      SUPABASE_URL: 'https://secret-proj.supabase.co',
      SUPABASE_SECRET_KEY: 'sb_secret_top_secret_token',
      SUPABASE_BUCKET_NAME: 'pingmate-private',
    },
    async () => {
      const mock = createMockSupabaseStorage();
      setSupabaseStorageClientForTesting(mock.client);

      await assert.rejects(
        () => readPrivateStudentFile('student1/missing.pdf', 'student1'),
        (err: unknown) =>
          err instanceof PrivateStorageError &&
          err.statusCode === 404 &&
          !err.message.includes('secret-proj') &&
          !err.message.includes('sb_secret_top_secret_token') &&
          !err.message.includes('pingmate-private'),
      );

      mock.setFailDownload(
        Object.assign(
          new Error('503 Upstream timeout at https://secret-proj.supabase.co/pingmate-private'),
          { status: 503, statusCode: '503' },
        ),
      );
      await assert.rejects(
        () => readPrivateStudentFile('student1/doc.pdf', 'student1'),
        (err: unknown) =>
          err instanceof PrivateStorageError &&
          err.statusCode === 503 &&
          !err.message.includes('secret-proj') &&
          !err.message.includes('sb_secret_top_secret_token') &&
          !err.message.includes('pingmate-private'),
      );

      mock.setFailUpload(
        Object.assign(new Error('ETIMEDOUT https://secret-proj.supabase.co'), { code: 'ETIMEDOUT' }),
      );
      const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
      await assert.rejects(
        () =>
          savePrivateStudentBuffer({
            studentUid: 'student1',
            mimeType: 'image/jpg',
            buffer: jpegBytes,
          }),
        (err: unknown) =>
          err instanceof PrivateStorageError &&
          err.statusCode === 503 &&
          !err.message.includes('secret-proj') &&
          !err.message.includes('sb_secret_top_secret_token'),
      );

      // Delete errors should be logged without throwing and aborting notice cleanup
      mock.setFailRemove(new Error('503 temporary remove error'));
      await deletePrivateStudentFile('student1/doc.pdf', 'student1');
    },
  );
});

test('runWithStorageRollback cleans up Supabase object when PostgreSQL metadata insert fails', async () => {
  await withStorageEnv(
    {
      STORAGE_BACKEND: 'supabase',
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SECRET_KEY: 'sb_secret_dummy',
      SUPABASE_BUCKET_NAME: 'pingmate-private',
    },
    async () => {
      const mock = createMockSupabaseStorage();
      setSupabaseStorageClientForTesting(mock.client);

      const pdfBytes = Buffer.from('%PDF-1.4\n%%EOF', 'utf8');
      const saved = await savePrivateStudentBuffer({
        studentUid: 'student_rb',
        mimeType: 'application/pdf',
        buffer: pdfBytes,
      });

      assert.equal(mock.objects.size, 1);

      await assert.rejects(
        () =>
          runWithStorageRollback(saved.storageKey, 'student_rb', async () => {
            throw new Error('Simulated PostgreSQL insert failure');
          }),
        /Simulated PostgreSQL insert failure/,
      );

      assert.equal(mock.objects.size, 0);
      assert.equal(mock.calls.filter((c) => c.op === 'remove').length, 1);
    },
  );
});
