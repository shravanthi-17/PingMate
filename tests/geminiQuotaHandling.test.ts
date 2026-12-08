/// <reference types="node" />
import 'dotenv/config';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import {
  classifyGeminiSdkError,
  GEMINI_QUOTA_USER_MESSAGE,
  generateWithRetry,
  isTransientError,
} from '../server/geminiService.ts';
import {
  deletePrivateStudentFile,
  readPrivateStudentFile,
  savePrivateStudentBuffer,
} from '../server/privateStorage.ts';
import { createPool, db } from '../src/db/index.ts';
import {
  academicDocuments,
  academicSemesters,
  academicSubjects,
  students,
} from '../src/db/schema.ts';

const EXPECTED_USER_MESSAGE =
  'AI processing is temporarily unavailable because the service has reached its usage limit. Please try again later.';

test('classifies RPM limit error as 429 GEMINI_QUOTA_RPM with non-retryable flag', () => {
  const sdkError = Object.assign(
    new Error(
      `got status: 429 Too Many Requests. ${JSON.stringify({
        error: {
          code: 429,
          status: 'RESOURCE_EXHAUSTED',
          message: 'Quota exceeded for quota metric Requests per minute.',
          details: [
            {
              '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
              violations: [
                {
                  quotaMetric:
                    'generativelanguage.googleapis.com/generate_content_requests_per_minute',
                  quotaId: 'GenerateRequestsPerMinutePerProjectPerModel',
                },
              ],
            },
          ],
        },
      })}`,
    ),
    { status: 429 },
  );

  const classified = classifyGeminiSdkError(sdkError, 'Failed to extract marksheet');
  assert.equal(classified.statusCode, 429);
  assert.equal(classified.code, 'GEMINI_QUOTA_RPM');
  assert.equal(classified.quotaCategory, 'rpm');
  assert.equal(classified.retryable, false);
  assert.equal(classified.message, EXPECTED_USER_MESSAGE);
  assert.equal(classified.message, GEMINI_QUOTA_USER_MESSAGE);
});

test('classifies TPM limit error as 429 GEMINI_QUOTA_TPM', () => {
  const sdkError = {
    status: 429,
    error: {
      code: 429,
      status: 'RESOURCE_EXHAUSTED',
      message: 'Resource has been exhausted (e.g. check quota).',
      details: [
        {
          violations: [
            {
              quotaMetric: 'generativelanguage.googleapis.com/input_tokens_per_minute',
              quotaId: 'InputTokensPerMinutePerModel',
            },
          ],
        },
      ],
    },
  };

  const classified = classifyGeminiSdkError(sdkError, 'Failed to analyze notice');
  assert.equal(classified.statusCode, 429);
  assert.equal(classified.code, 'GEMINI_QUOTA_TPM');
  assert.equal(classified.quotaCategory, 'tpm');
  assert.equal(classified.retryable, false);
  assert.equal(classified.message, EXPECTED_USER_MESSAGE);
});

test('classifies daily request limit error as 429 GEMINI_QUOTA_DAILY even when FreeTier is mentioned', () => {
  const sdkError = new Error(
    JSON.stringify({
      error: {
        code: 429,
        status: 'RESOURCE_EXHAUSTED',
        message: 'You exceeded your current quota for requests per day.',
        details: [
          {
            violations: [
              {
                quotaMetric: 'generativelanguage.googleapis.com/generate_requests_per_day',
                quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier',
              },
            ],
          },
        ],
      },
    }),
  );

  const classified = classifyGeminiSdkError(sdkError, 'Failed to extract marksheet');
  assert.equal(classified.statusCode, 429);
  assert.equal(classified.code, 'GEMINI_QUOTA_DAILY');
  assert.equal(classified.quotaCategory, 'daily');
  assert.equal(classified.retryable, false);
  assert.equal(classified.message, EXPECTED_USER_MESSAGE);
});

test('classifies billing/quota exhaustion error as 429 GEMINI_QUOTA_EXHAUSTED', () => {
  const sdkError = Object.assign(
    new Error(
      '{"error":{"code":429,"message":"You exceeded your current quota, please check your plan and billing details. Quota exceeded, limit: 0","status":"RESOURCE_EXHAUSTED"}}',
    ),
    { status: 429 },
  );

  const classified = classifyGeminiSdkError(sdkError, 'Failed to extract marksheet');
  assert.equal(classified.statusCode, 429);
  assert.equal(classified.code, 'GEMINI_QUOTA_EXHAUSTED');
  assert.equal(classified.quotaCategory, 'billing_or_quota');
  assert.equal(classified.retryable, false);
  assert.equal(classified.message, EXPECTED_USER_MESSAGE);
});

test('classifies generic 429 RESOURCE_EXHAUSTED and non-quota API errors accurately', () => {
  const genericRateLimit = classifyGeminiSdkError(
    { status: 429, message: 'RESOURCE_EXHAUSTED' },
    'Failed',
  );
  assert.equal(genericRateLimit.statusCode, 429);
  assert.equal(genericRateLimit.code, 'GEMINI_RATE_LIMITED');
  assert.equal(genericRateLimit.quotaCategory, 'rate_limit');
  assert.equal(genericRateLimit.retryable, false);
  assert.equal(genericRateLimit.message, EXPECTED_USER_MESSAGE);

  const badRequest = classifyGeminiSdkError(
    { status: 400, message: 'INVALID_ARGUMENT: Unable to process input image' },
    'Failed',
  );
  assert.equal(badRequest.statusCode, 400);
  assert.equal(badRequest.code, 'GEMINI_INVALID_REQUEST');
  assert.equal(badRequest.retryable, false);

  const permissionDenied = classifyGeminiSdkError(
    { status: 403, message: 'PERMISSION_DENIED' },
    'Failed',
  );
  assert.equal(permissionDenied.statusCode, 403);
  assert.equal(permissionDenied.code, 'GEMINI_AUTH_ERROR');
  assert.equal(permissionDenied.retryable, false);

  const unavailable = classifyGeminiSdkError(
    { status: 503, message: 'UNAVAILABLE: Model overloaded' },
    'Failed',
  );
  assert.equal(unavailable.statusCode, 503);
  assert.equal(unavailable.code, 'GEMINI_SERVICE_UNAVAILABLE');
  assert.equal(unavailable.retryable, true);
});

test('never retries quota-exceeded errors in generateWithRetry while still retrying 503', async () => {
  const quotaErr = Object.assign(
    new Error('{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"RPM exceeded"}}'),
    { status: 429 },
  );
  assert.equal(isTransientError(quotaErr), false);

  let quotaCalls = 0;
  await assert.rejects(
    () =>
      generateWithRetry(async () => {
        quotaCalls += 1;
        throw quotaErr;
      }, 3),
    (err: unknown) => err === quotaErr,
  );
  assert.equal(quotaCalls, 1, '429 quota error must never be retried');

  const transientErr = Object.assign(new Error('503 Service Unavailable'), { status: 503 });
  assert.equal(isTransientError(transientErr), true);

  let transientCalls = 0;
  const okResult = await generateWithRetry(async () => {
    transientCalls += 1;
    if (transientCalls === 1) {
      throw transientErr;
    }
    return { text: '{"ok":true}' } as never;
  }, 2);
  assert.equal(transientCalls, 2);
  assert.equal(okResult.text, '{"ok":true}');
});

const hasSqlConfig = Boolean(
  process.env.SQL_HOST && process.env.SQL_USER && process.env.SQL_DB_NAME,
);

test(
  'preserves uploaded private marksheet on AI failure and persists manual fallback records per student',
  { skip: !hasSqlConfig },
  async () => {
    const testUid = `test-quota-${crypto.randomUUID()}`;
    const otherUid = `test-quota-other-${crypto.randomUUID()}`;
    const fakePdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'utf8');
    let savedStorageKey: string | null = null;

    try {
      await db.insert(students).values([
        {
          uid: testUid,
          email: `${testUid}@example.test`,
          fullName: 'Quota Test Student',
          gradingScale: '10.0',
        },
        {
          uid: otherUid,
          email: `${otherUid}@example.test`,
          fullName: 'Other Test Student',
          gradingScale: '10.0',
        },
      ]);

      // Simulate saving uploaded file before Gemini call (preserved on 429 failure)
      const stored = await savePrivateStudentBuffer({
        studentUid: testUid,
        mimeType: 'application/pdf',
        buffer: fakePdf,
      });
      savedStorageKey = stored.storageKey;

      const [docRow] = await db
        .insert(academicDocuments)
        .values({
          studentUid: testUid,
          docType: 'marksheet',
          originalName: 'sem4-marksheet.pdf',
          mimeType: stored.normalizedMime,
          byteSize: stored.byteSize,
          storageKey: stored.storageKey,
        })
        .returning();

      // Retry path: read preserved document by documentId scoped to owning student UID
      const ownedRows = await db
        .select()
        .from(academicDocuments)
        .where(and(eq(academicDocuments.id, docRow.id), eq(academicDocuments.studentUid, testUid)))
        .limit(1);
      assert.equal(ownedRows.length, 1);

      const unauthorizedRows = await db
        .select()
        .from(academicDocuments)
        .where(and(eq(academicDocuments.id, docRow.id), eq(academicDocuments.studentUid, otherUid)))
        .limit(1);
      assert.equal(unauthorizedRows.length, 0);

      const rereadBytes = await readPrivateStudentFile(ownedRows[0].storageKey);
      assert.deepEqual(rereadBytes, fakePdf);

      // Manual academic fallback persistence when Gemini is unavailable
      const [sem] = await db
        .insert(academicSemesters)
        .values({
          studentUid: testUid,
          semesterName: 'Semester 4',
          semesterOrder: 1,
          gpa: '8.75',
          notes: 'Entered manually',
        })
        .returning();

      const [subj] = await db
        .insert(academicSubjects)
        .values({
          studentUid: testUid,
          semesterId: sem.id,
          semesterLabel: 'Semester 4',
          subjectName: 'Operating Systems',
          subjectCode: 'CS401',
          marksObtained: '84',
          maxMarks: '100',
          grade: 'A',
          credits: '4',
          status: 'strong',
        })
        .returning();

      assert.equal(sem.notes, 'Entered manually');
      assert.equal(sem.gpa, '8.75');
      assert.equal(subj.semesterId, sem.id);
      assert.equal(subj.subjectName, 'Operating Systems');
    } finally {
      if (savedStorageKey) {
        await deletePrivateStudentFile(savedStorageKey);
      }
      const tempDir = path.resolve(process.cwd(), '.pingmate_private_uploads', testUid);
      if (fs.existsSync(tempDir)) {
        await fs.promises.rm(tempDir, { recursive: true, force: true });
      }
      await db.delete(academicSubjects).where(eq(academicSubjects.studentUid, testUid));
      await db.delete(academicSemesters).where(eq(academicSemesters.studentUid, testUid));
      await db.delete(academicDocuments).where(eq(academicDocuments.studentUid, testUid));
      await db.delete(students).where(eq(students.uid, testUid));
      await db.delete(students).where(eq(students.uid, otherUid));
    }
  },
);

test.after(async () => {
  await createPool().end();
});
