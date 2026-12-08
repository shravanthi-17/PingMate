import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import multer from 'multer';
import path from 'path';
import { fileURLToPath } from 'url';
import { and, asc, desc, eq } from 'drizzle-orm';
import { db } from './src/db/index.ts';
import {
  academicDocuments,
  academicSemesters,
  academicSubjects,
  mateConversations,
  mateMessages,
  notices,
  notificationDeliveries,
  notifications,
  students,
  tasks,
} from './src/db/schema.ts';
import { requireAuth, type AuthRequest } from './src/middleware/auth.ts';
import {
  deletePrivateStudentFile,
  PrivateStorageError,
  readPrivateStudentFile,
  runWithStorageRollback,
  savePrivateStudentBuffer,
  savePrivateStudentFile,
  validatePrivateStorageConfig,
} from './server/privateStorage.ts';
import {
  analyzeNoticeWithGemini,
  chatWithMateGemini,
  extractMarksheetWithGemini,
  GeminiServiceError,
  generateAcademicBriefing,
} from './server/geminiService.ts';
import {
  NOTICE_CATEGORIES,
  type AcademicSemester,
  type AcademicSubject,
  type DashboardBriefing,
  type NoticeCategory,
  type PriorityLevel,
  type SavedNotice,
  type StudentProfile,
  type StudentTask,
  type SubjectStatus,
} from './src/types/pingmate.ts';
import { registerCommunicationRoutes } from './server/communicationRoutes.ts';
import { startEscalationWorker } from './server/escalationEngine.ts';
import {
  cancelPendingEscalationsForNotice,
  markNoticeAcknowledgedFromChannel,
} from './server/acknowledgementService.ts';
import { buildAppBaseUrl } from './server/communicationUtils.ts';
import {
  deliverWebsiteNotification,
  ensureCommunicationPreferences,
  markWebsiteNotificationViewed,
} from './server/websiteNotificationService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function parsePositiveId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function toProfileDto(row: typeof students.$inferSelect): StudentProfile {
  return {
    id: row.id,
    uid: row.uid,
    email: row.email,
    fullName: row.fullName,
    institution: row.institution,
    degree: row.degree,
    department: row.department,
    academicYear: row.academicYear,
    currentSemester: row.currentSemester,
    section: row.section,
    currentCgpa: row.currentCgpa,
    targetCgpa: row.targetCgpa,
    gradingScale: row.gradingScale,
    strongestSubjects: Array.isArray(row.strongestSubjects) ? row.strongestSubjects : [],
    weakestSubjects: Array.isArray(row.weakestSubjects) ? row.weakestSubjects : [],
    struggleSubjects: Array.isArray(row.struggleSubjects) ? row.struggleSubjects : [],
    backlogs: row.backlogs,
    improvementAreas: row.improvementAreas,
    onboardingCompleted: row.onboardingCompleted,
  };
}

function toNoticeDto(row: typeof notices.$inferSelect): SavedNotice {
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

function toSemesterDto(row: typeof academicSemesters.$inferSelect): AcademicSemester {
  return {
    id: row.id,
    studentUid: row.studentUid,
    semesterName: row.semesterName,
    semesterOrder: row.semesterOrder,
    gpa: row.gpa,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
  };
}

function toSubjectDto(row: typeof academicSubjects.$inferSelect): AcademicSubject {
  return {
    id: row.id,
    studentUid: row.studentUid,
    semesterId: row.semesterId,
    semesterLabel: row.semesterLabel,
    subjectName: row.subjectName,
    subjectCode: row.subjectCode,
    marksObtained: row.marksObtained,
    maxMarks: row.maxMarks,
    grade: row.grade,
    gradePoints: row.gradePoints,
    credits: row.credits,
    status: row.status as SubjectStatus,
    createdAt: row.createdAt.toISOString(),
  };
}

function toTaskDto(
  row: typeof tasks.$inferSelect,
  noticeTitle?: string | null,
): StudentTask {
  return {
    id: row.id,
    studentUid: row.studentUid,
    noticeId: row.noticeId,
    noticeTitle: noticeTitle ?? null,
    title: row.title,
    description: row.description,
    category: row.category as NoticeCategory,
    priority: row.priority as PriorityLevel,
    dueDate: row.dueDate,
    sourceType: row.sourceType === 'ai_extracted' ? 'ai_extracted' : 'manual',
    completed: row.completed,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function fetchStudentContext(uid: string) {
  const [profileRows, semesterRows, subjectRows, noticeRows, taskRows] = await Promise.all([
    db.select().from(students).where(eq(students.uid, uid)).limit(1),
    db
      .select()
      .from(academicSemesters)
      .where(eq(academicSemesters.studentUid, uid))
      .orderBy(asc(academicSemesters.semesterOrder), asc(academicSemesters.id)),
    db
      .select()
      .from(academicSubjects)
      .where(eq(academicSubjects.studentUid, uid))
      .orderBy(desc(academicSubjects.createdAt)),
    db
      .select()
      .from(notices)
      .where(eq(notices.studentUid, uid))
      .orderBy(desc(notices.isPinned), desc(notices.createdAt)),
    db
      .select()
      .from(tasks)
      .where(eq(tasks.studentUid, uid))
      .orderBy(asc(tasks.completed), asc(tasks.dueDate), desc(tasks.createdAt)),
  ]);

  const profile = profileRows[0] ? toProfileDto(profileRows[0]) : null;
  const noticeTitleMap = new Map(noticeRows.map((n) => [n.id, n.title]));

  return {
    profile,
    semesters: semesterRows.map(toSemesterDto),
    subjects: subjectRows.map(toSubjectDto),
    notices: noticeRows.map(toNoticeDto),
    tasks: taskRows.map((t) => toTaskDto(t, t.noticeId ? noticeTitleMap.get(t.noticeId) ?? null : null)),
  };
}

async function syncDeadlineNotifications(uid: string) {
  try {
    const todayStr = new Date().toISOString().slice(0, 10);
    const soonDate = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    const [openTasks, existingNotifications] = await Promise.all([
      db
        .select()
        .from(tasks)
        .where(and(eq(tasks.studentUid, uid), eq(tasks.completed, false))),
      db
        .select()
        .from(notifications)
        .where(eq(notifications.studentUid, uid)),
    ]);

    const existingKeys = new Set(
      existingNotifications.map((n) => `${n.type}:${n.relatedTaskId ?? 0}`),
    );

    for (const task of openTasks) {
      if (!task.dueDate || !/^\d{4}-\d{2}-\d{2}$/.test(task.dueDate)) continue;

      if (task.dueDate < todayStr && !existingKeys.has(`task_overdue:${task.id}`)) {
        await db.insert(notifications).values({
          studentUid: uid,
          type: 'task_overdue',
          title: 'Overdue task',
          message: `"${task.title}" was due on ${task.dueDate}.`,
          relatedTaskId: task.id,
          relatedNoticeId: task.noticeId,
        });
      } else if (
        task.dueDate >= todayStr &&
        task.dueDate <= soonDate &&
        !existingKeys.has(`deadline_approaching:${task.id}`)
      ) {
        await db.insert(notifications).values({
          studentUid: uid,
          type: 'deadline_approaching',
          title: 'Approaching deadline',
          message: `"${task.title}" is due on ${task.dueDate}.`,
          relatedTaskId: task.id,
          relatedNoticeId: task.noticeId,
        });
      }
    }
  } catch (err) {
    console.error('Notification sync skipped:', err);
  }
}

function inferUploadedMime(declaredMime?: string, fileName?: string): string {
  const lower = (declaredMime ?? '').toLowerCase().trim();
  if (
    lower === 'application/pdf' ||
    lower === 'image/jpeg' ||
    lower === 'image/jpg' ||
    lower === 'image/png'
  ) {
    return lower;
  }
  if (!lower || lower === 'application/octet-stream') {
    const ext = (fileName ?? '').toLowerCase().split('.').pop();
    if (ext === 'pdf') return 'application/pdf';
    if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
    if (ext === 'png') return 'image/png';
  }
  return lower;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

function maybeMultipartFile(req: Request, res: Response, next: NextFunction) {
  if (req.is('multipart/form-data')) {
    upload.single('file')(req, res, next);
    return;
  }
  next();
}

interface PreservedDocumentMeta {
  documentId: number;
  fileName: string;
  mimeType: string;
}

function handleApiError(
  res: Response,
  error: unknown,
  fallbackMessage: string,
  preservedDoc?: PreservedDocumentMeta,
) {
  if (error instanceof GeminiServiceError) {
    res.status(error.statusCode).json({
      error: error.message,
      code: error.code,
      quotaCategory: error.quotaCategory,
      retryable: error.retryable,
      ...(preservedDoc
        ? {
            documentId: preservedDoc.documentId,
            fileName: preservedDoc.fileName,
            mimeType: preservedDoc.mimeType,
          }
        : {}),
    });
    return;
  }
  if (error instanceof PrivateStorageError) {
    res.status(error.statusCode).json({
      error: error.message,
      code: 'STORAGE_ERROR',
      retryable: false,
    });
    return;
  }
  if (error instanceof multer.MulterError) {
    const msg =
      error.code === 'LIMIT_FILE_SIZE'
        ? 'File size exceeds the 15 MB limit.'
        : `File upload error: ${error.message}`;
    res.status(400).json({ error: msg, code: 'UPLOAD_ERROR', retryable: false });
    return;
  }
  console.error(fallbackMessage, error);
  res.status(500).json({
    error: fallbackMessage,
    code: 'INTERNAL_ERROR',
    retryable: false,
    ...(preservedDoc
      ? {
          documentId: preservedDoc.documentId,
          fileName: preservedDoc.fileName,
          mimeType: preservedDoc.mimeType,
        }
      : {}),
  });
}

async function startServer() {
  try {
    validatePrivateStorageConfig();
  } catch {
    // Configuration error is logged server-side; storage endpoints will fail closed with 500.
  }

  const app = express();
  const port = Number(process.env.PORT) || 3000;

  app.use(
    express.json({
      limit: '25mb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'pingmate-api' });
  });

  // -------------------------------------------------------------------------
  // Student Profile & Onboarding
  // -------------------------------------------------------------------------

  app.get('/api/me', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const rows = await db.select().from(students).where(eq(students.uid, uid)).limit(1);
      if (!rows[0]) {
        res.status(404).json({ error: 'Student profile not found.' });
        return;
      }
      res.json({ profile: toProfileDto(rows[0]) });
    } catch (error) {
      handleApiError(res, error, 'Unable to load student profile.');
    }
  });

  app.put('/api/me', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const body = (req.body ?? {}) as Partial<StudentProfile>;

      const sanitizeString = (val: unknown, fallback = '') =>
        typeof val === 'string' ? val.trim().slice(0, 500) : fallback;
      const sanitizeStringList = (val: unknown): string[] =>
        Array.isArray(val)
          ? val
              .filter((v): v is string => typeof v === 'string')
              .map((v) => v.trim())
              .filter(Boolean)
              .slice(0, 30)
          : [];

      const [updated] = await db
        .update(students)
        .set({
          fullName: sanitizeString(body.fullName),
          institution: sanitizeString(body.institution),
          degree: sanitizeString(body.degree),
          department: sanitizeString(body.department),
          academicYear: sanitizeString(body.academicYear),
          currentSemester: sanitizeString(body.currentSemester),
          section: sanitizeString(body.section),
          currentCgpa: sanitizeString(body.currentCgpa),
          targetCgpa: sanitizeString(body.targetCgpa),
          gradingScale: sanitizeString(body.gradingScale, '10.0') || '10.0',
          strongestSubjects: sanitizeStringList(body.strongestSubjects),
          weakestSubjects: sanitizeStringList(body.weakestSubjects),
          struggleSubjects: sanitizeStringList(body.struggleSubjects),
          backlogs: sanitizeString(body.backlogs),
          improvementAreas: sanitizeString(body.improvementAreas),
          onboardingCompleted:
            typeof body.onboardingCompleted === 'boolean' ? body.onboardingCompleted : undefined,
          updatedAt: new Date(),
        })
        .where(eq(students.uid, uid))
        .returning();

      res.json({ profile: toProfileDto(updated) });
    } catch (error) {
      handleApiError(res, error, 'Unable to save student profile.');
    }
  });

  // -------------------------------------------------------------------------
  // Academic Semesters, Subjects & Marksheet AI Extraction
  // -------------------------------------------------------------------------

  app.get('/api/academics', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const [semRows, subjRows] = await Promise.all([
        db
          .select()
          .from(academicSemesters)
          .where(eq(academicSemesters.studentUid, uid))
          .orderBy(asc(academicSemesters.semesterOrder), asc(academicSemesters.id)),
        db
          .select()
          .from(academicSubjects)
          .where(eq(academicSubjects.studentUid, uid))
          .orderBy(desc(academicSubjects.createdAt)),
      ]);
      res.json({
        semesters: semRows.map(toSemesterDto),
        subjects: subjRows.map(toSubjectDto),
      });
    } catch (error) {
      handleApiError(res, error, 'Unable to load academic records.');
    }
  });

  app.post('/api/academics/semesters', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const { semesterName, semesterOrder, gpa, notes } = req.body as {
        semesterName?: string;
        semesterOrder?: number;
        gpa?: string;
        notes?: string;
      };

      if (!semesterName || !semesterName.trim()) {
        res.status(400).json({ error: 'Semester name is required.' });
        return;
      }

      const [created] = await db
        .insert(academicSemesters)
        .values({
          studentUid: uid,
          semesterName: semesterName.trim().slice(0, 120),
          semesterOrder: Number.isFinite(Number(semesterOrder)) ? Number(semesterOrder) : 1,
          gpa: typeof gpa === 'string' ? gpa.trim().slice(0, 20) : '',
          notes: typeof notes === 'string' ? notes.trim().slice(0, 500) : '',
        })
        .returning();

      res.status(201).json({ semester: toSemesterDto(created) });
    } catch (error) {
      handleApiError(res, error, 'Unable to add semester record.');
    }
  });

  app.delete('/api/academics/semesters/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid semester ID.' });
        return;
      }

      const deleted = await db
        .delete(academicSemesters)
        .where(and(eq(academicSemesters.id, id), eq(academicSemesters.studentUid, uid)))
        .returning();

      if (!deleted[0]) {
        res.status(404).json({ error: 'Semester record not found.' });
        return;
      }

      await db
        .delete(academicSubjects)
        .where(and(eq(academicSubjects.semesterId, id), eq(academicSubjects.studentUid, uid)));

      res.json({ ok: true });
    } catch (error) {
      handleApiError(res, error, 'Unable to delete semester record.');
    }
  });

  app.post('/api/academics/subjects', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const body = req.body as Partial<AcademicSubject>;
      if (!body.subjectName || !body.subjectName.trim()) {
        res.status(400).json({ error: 'Subject name is required.' });
        return;
      }

      let verifiedSemesterId: number | null = null;
      if (body.semesterId !== undefined && body.semesterId !== null) {
        const semId = parsePositiveId(String(body.semesterId));
        if (!semId) {
          res.status(400).json({ error: 'Invalid semester ID.' });
          return;
        }
        const semRows = await db
          .select()
          .from(academicSemesters)
          .where(and(eq(academicSemesters.id, semId), eq(academicSemesters.studentUid, uid)))
          .limit(1);
        if (!semRows[0]) {
          res.status(404).json({ error: 'Referenced semester was not found.' });
          return;
        }
        verifiedSemesterId = semRows[0].id;
      }

      const validStatus: SubjectStatus =
        body.status === 'strong' ||
        body.status === 'average' ||
        body.status === 'needs_attention' ||
        body.status === 'backlog'
          ? body.status
          : 'average';

      const [created] = await db
        .insert(academicSubjects)
        .values({
          studentUid: uid,
          semesterId: verifiedSemesterId,
          semesterLabel: typeof body.semesterLabel === 'string' ? body.semesterLabel.trim() : '',
          subjectName: body.subjectName.trim().slice(0, 160),
          subjectCode: typeof body.subjectCode === 'string' ? body.subjectCode.trim().slice(0, 40) : '',
          marksObtained:
            typeof body.marksObtained === 'string' ? body.marksObtained.trim().slice(0, 30) : '',
          maxMarks: typeof body.maxMarks === 'string' ? body.maxMarks.trim().slice(0, 30) : '',
          grade: typeof body.grade === 'string' ? body.grade.trim().slice(0, 20) : '',
          gradePoints:
            typeof body.gradePoints === 'string' ? body.gradePoints.trim().slice(0, 30) : '',
          credits: typeof body.credits === 'string' ? body.credits.trim().slice(0, 20) : '',
          status: validStatus,
        })
        .returning();

      res.status(201).json({ subject: toSubjectDto(created) });
    } catch (error) {
      handleApiError(res, error, 'Unable to add subject record.');
    }
  });

  app.patch('/api/academics/subjects/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid subject ID.' });
        return;
      }

      const body = req.body as Partial<AcademicSubject>;
      const existing = await db
        .select()
        .from(academicSubjects)
        .where(and(eq(academicSubjects.id, id), eq(academicSubjects.studentUid, uid)))
        .limit(1);

      if (!existing[0]) {
        res.status(404).json({ error: 'Subject record not found.' });
        return;
      }

      const [updated] = await db
        .update(academicSubjects)
        .set({
          subjectName:
            typeof body.subjectName === 'string' && body.subjectName.trim()
              ? body.subjectName.trim()
              : existing[0].subjectName,
          subjectCode:
            typeof body.subjectCode === 'string' ? body.subjectCode.trim() : existing[0].subjectCode,
          semesterLabel:
            typeof body.semesterLabel === 'string'
              ? body.semesterLabel.trim()
              : existing[0].semesterLabel,
          marksObtained:
            typeof body.marksObtained === 'string'
              ? body.marksObtained.trim()
              : existing[0].marksObtained,
          maxMarks:
            typeof body.maxMarks === 'string' ? body.maxMarks.trim() : existing[0].maxMarks,
          grade: typeof body.grade === 'string' ? body.grade.trim() : existing[0].grade,
          gradePoints:
            typeof body.gradePoints === 'string'
              ? body.gradePoints.trim().slice(0, 30)
              : existing[0].gradePoints,
          credits: typeof body.credits === 'string' ? body.credits.trim() : existing[0].credits,
          status:
            body.status === 'strong' ||
            body.status === 'average' ||
            body.status === 'needs_attention' ||
            body.status === 'backlog'
              ? body.status
              : existing[0].status,
        })
        .where(and(eq(academicSubjects.id, id), eq(academicSubjects.studentUid, uid)))
        .returning();

      res.json({ subject: toSubjectDto(updated) });
    } catch (error) {
      handleApiError(res, error, 'Unable to update subject record.');
    }
  });

  app.delete('/api/academics/subjects/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid subject ID.' });
        return;
      }

      const deleted = await db
        .delete(academicSubjects)
        .where(and(eq(academicSubjects.id, id), eq(academicSubjects.studentUid, uid)))
        .returning();

      if (!deleted[0]) {
        res.status(404).json({ error: 'Subject record not found.' });
        return;
      }

      res.json({ ok: true });
    } catch (error) {
      handleApiError(res, error, 'Unable to delete subject record.');
    }
  });

  app.post(
    '/api/academics/extract-marksheet',
    requireAuth,
    maybeMultipartFile,
    async (req: AuthRequest, res) => {
      let preservedDoc: PreservedDocumentMeta | undefined;
      try {
        const uid = req.user!.uid;
        const uploadedFile = req.file;
        const { fileName, mimeType, base64Data, documentId } = (req.body ?? {}) as {
          fileName?: string;
          mimeType?: string;
          base64Data?: string;
          documentId?: number | string;
        };

        let docRow: typeof academicDocuments.$inferSelect;
        let bufferForAi: Buffer | undefined = uploadedFile?.buffer;

        if (!uploadedFile && !base64Data && documentId !== undefined && documentId !== null && documentId !== '') {
          const parsedDocId = parsePositiveId(String(documentId));
          if (!parsedDocId) {
            res.status(400).json({ error: 'Invalid document ID.', code: 'INVALID_DOCUMENT_ID' });
            return;
          }
          const existingDocs = await db
            .select()
            .from(academicDocuments)
            .where(and(eq(academicDocuments.id, parsedDocId), eq(academicDocuments.studentUid, uid)))
            .limit(1);
          if (!existingDocs[0]) {
            res.status(404).json({ error: 'Saved marksheet document was not found.', code: 'DOCUMENT_NOT_FOUND' });
            return;
          }
          docRow = existingDocs[0];
          bufferForAi = await readPrivateStudentFile(docRow.storageKey, uid);
        } else {
          const effectiveName = uploadedFile?.originalname || fileName || 'marksheet';
          const effectiveMime = inferUploadedMime(uploadedFile?.mimetype || mimeType, effectiveName);

          if (!uploadedFile && (!effectiveMime || !base64Data)) {
            res.status(400).json({ error: 'Please select a marksheet PDF or image file.' });
            return;
          }

          const saved = uploadedFile
            ? await savePrivateStudentBuffer({
                studentUid: uid,
                mimeType: effectiveMime,
                buffer: uploadedFile.buffer,
              })
            : await savePrivateStudentFile({
                studentUid: uid,
                mimeType: effectiveMime,
                base64Data: base64Data!,
              });

          docRow = await runWithStorageRollback(saved.storageKey, uid, async () => {
            const [inserted] = await db
              .insert(academicDocuments)
              .values({
                studentUid: uid,
                docType: 'marksheet',
                originalName: effectiveName.slice(0, 200),
                mimeType: saved.normalizedMime,
                byteSize: saved.byteSize,
                storageKey: saved.storageKey,
              })
              .returning();
            return inserted;
          });
        }

        // Preserve uploaded document securely so the student can retry or enter manually without re-uploading
        preservedDoc = {
          documentId: docRow.id,
          fileName: docRow.originalName,
          mimeType: docRow.mimeType,
        };

        const extraction = await extractMarksheetWithGemini({
          mimeType: docRow.mimeType as 'application/pdf' | 'image/jpeg' | 'image/png',
          buffer: bufferForAi,
          base64Data,
          fileName: docRow.originalName,
          documentId: docRow.id,
        });
        res.json({ extraction });
      } catch (error) {
        handleApiError(res, error, 'Unable to process marksheet.', preservedDoc);
      }
    },
  );

  app.post('/api/academics/save-marksheet', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const { semesterName, gpaOrSgpa, overallCgpa, gradingScale, subjects, documentId, entryMode } =
        req.body as {
          semesterName?: string;
          gpaOrSgpa?: string;
          overallCgpa?: string;
          gradingScale?: string;
          documentId?: number | null;
          entryMode?: 'ai_review' | 'manual';
          subjects?: Array<{
            subjectName: string;
            subjectCode?: string;
            marksObtained?: string;
            maxMarks?: string;
            grade?: string;
            gradePoints?: string;
            credits?: string;
            status?: SubjectStatus;
          }>;
        };

      if (documentId !== undefined && documentId !== null) {
        const docId = parsePositiveId(String(documentId));
        if (!docId) {
          res.status(400).json({ error: 'Invalid document ID.' });
          return;
        }
        const ownedDocs = await db
          .select({ id: academicDocuments.id })
          .from(academicDocuments)
          .where(and(eq(academicDocuments.id, docId), eq(academicDocuments.studentUid, uid)))
          .limit(1);
        if (!ownedDocs[0]) {
          res.status(404).json({ error: 'Referenced document not found.' });
          return;
        }
      }

      const cleanSemesterName =
        typeof semesterName === 'string' && semesterName.trim()
          ? semesterName.trim()
          : 'Uploaded Marksheet';

      const existingSems = await db
        .select()
        .from(academicSemesters)
        .where(eq(academicSemesters.studentUid, uid));

      const [semester] = await db
        .insert(academicSemesters)
        .values({
          studentUid: uid,
          semesterName: cleanSemesterName,
          semesterOrder: existingSems.length + 1,
          gpa: typeof gpaOrSgpa === 'string' ? gpaOrSgpa.trim() : '',
          notes:
            entryMode === 'manual'
              ? 'Entered manually'
              : 'Imported from marksheet review',
        })
        .returning();

      const createdSubjects: AcademicSubject[] = [];
      if (Array.isArray(subjects)) {
        for (const s of subjects) {
          if (!s.subjectName || !s.subjectName.trim()) continue;
          const [inserted] = await db
            .insert(academicSubjects)
            .values({
              studentUid: uid,
              semesterId: semester.id,
              semesterLabel: cleanSemesterName,
              subjectName: s.subjectName.trim(),
              subjectCode: typeof s.subjectCode === 'string' ? s.subjectCode.trim() : '',
              marksObtained: typeof s.marksObtained === 'string' ? s.marksObtained.trim() : '',
              maxMarks: typeof s.maxMarks === 'string' ? s.maxMarks.trim() : '',
              grade: typeof s.grade === 'string' ? s.grade.trim() : '',
              gradePoints:
                typeof s.gradePoints === 'string' ? s.gradePoints.trim().slice(0, 30) : '',
              credits: typeof s.credits === 'string' ? s.credits.trim() : '',
              status:
                s.status === 'strong' ||
                s.status === 'average' ||
                s.status === 'needs_attention' ||
                s.status === 'backlog'
                  ? s.status
                  : 'average',
            })
            .returning();
          createdSubjects.push(toSubjectDto(inserted));
        }
      }

      if (typeof overallCgpa === 'string' && overallCgpa.trim()) {
        await db
          .update(students)
          .set({
            currentCgpa: overallCgpa.trim(),
            gradingScale:
              typeof gradingScale === 'string' && gradingScale.trim()
                ? gradingScale.trim()
                : undefined,
            updatedAt: new Date(),
          })
          .where(eq(students.uid, uid));
      }

      res.status(201).json({
        semester: toSemesterDto(semester),
        subjects: createdSubjects,
      });
    } catch (error) {
      handleApiError(res, error, 'Unable to save verified marksheet records.');
    }
  });

  // -------------------------------------------------------------------------
  // Private Document Streaming (Strict Ownership Enforcement)
  // -------------------------------------------------------------------------

  app.get('/api/files/:documentId', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const documentId = parsePositiveId(req.params.documentId);
      if (!documentId) {
        res.status(400).json({ error: 'Invalid document ID.' });
        return;
      }

      const rows = await db
        .select()
        .from(academicDocuments)
        .where(
          and(eq(academicDocuments.id, documentId), eq(academicDocuments.studentUid, uid)),
        )
        .limit(1);

      if (!rows[0]) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }

      const fileBuffer = await readPrivateStudentFile(rows[0].storageKey, uid);
      res.setHeader('Content-Type', rows[0].mimeType);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader(
        'Content-Disposition',
        `inline; filename="${rows[0].originalName.replace(/["\\]/g, '_')}"`,
      );
      res.send(fileBuffer);
    } catch (error) {
      handleApiError(res, error, 'Unable to retrieve document.');
    }
  });

  app.delete('/api/documents/:documentId', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const documentId = parsePositiveId(req.params.documentId);
      if (!documentId) {
        res.status(400).json({ error: 'Invalid document ID.' });
        return;
      }

      const linkedNotices = await db
        .select({ id: notices.id })
        .from(notices)
        .where(and(eq(notices.documentId, documentId), eq(notices.studentUid, uid)))
        .limit(1);

      if (linkedNotices[0]) {
        res.status(409).json({ error: 'Document is linked to a saved notice.' });
        return;
      }

      const deleted = await db
        .delete(academicDocuments)
        .where(and(eq(academicDocuments.id, documentId), eq(academicDocuments.studentUid, uid)))
        .returning();

      if (deleted[0]) {
        await deletePrivateStudentFile(deleted[0].storageKey, uid);
      }
      res.json({ ok: true });
    } catch (error) {
      handleApiError(res, error, 'Unable to clean up document.');
    }
  });

  // -------------------------------------------------------------------------
  // Notices: AI Processing, CRUD, Pin/Archive, Acknowledgement
  // -------------------------------------------------------------------------

  app.post(
    '/api/notices/analyze',
    requireAuth,
    maybeMultipartFile,
    async (req: AuthRequest, res) => {
      let preservedDoc: PreservedDocumentMeta | undefined;
      try {
        const uid = req.user!.uid;
        const uploadedFile = req.file;
        const {
          mode,
          text,
          fileName,
          mimeType,
          base64Data,
          documentId,
          optionalTitle,
          optionalCategory,
        } = (req.body ?? {}) as {
          mode?: 'file' | 'text';
          text?: string;
          fileName?: string;
          mimeType?: string;
          base64Data?: string;
          documentId?: number | string;
          optionalTitle?: string;
          optionalCategory?: string;
        };

        const effectiveMode =
          uploadedFile || (documentId !== undefined && documentId !== null && documentId !== '')
            ? 'file'
            : mode;
        if (effectiveMode !== 'file' && effectiveMode !== 'text') {
          res.status(400).json({ error: 'Invalid notice input mode.' });
          return;
        }

        if (effectiveMode === 'text') {
          const cleanText = typeof text === 'string' ? text.trim() : '';
          if (!cleanText) {
            res.status(400).json({ error: 'Please enter or paste notice text to analyze.' });
            return;
          }
          if (cleanText.length > 50_000) {
            res.status(400).json({ error: 'Notice text exceeds the 50,000 character limit.' });
            return;
          }

          const draft = await analyzeNoticeWithGemini({
            mode: 'text',
            text: cleanText,
            optionalTitle,
            optionalCategory,
            documentId: null,
          });
          res.json({ draft });
          return;
        }

        let docRow: typeof academicDocuments.$inferSelect;
        let bufferForAi: Buffer | undefined = uploadedFile?.buffer;

        if (!uploadedFile && !base64Data && documentId !== undefined && documentId !== null && documentId !== '') {
          const parsedDocId = parsePositiveId(String(documentId));
          if (!parsedDocId) {
            res.status(400).json({ error: 'Invalid document ID.', code: 'INVALID_DOCUMENT_ID' });
            return;
          }
          const existingDocs = await db
            .select()
            .from(academicDocuments)
            .where(and(eq(academicDocuments.id, parsedDocId), eq(academicDocuments.studentUid, uid)))
            .limit(1);
          if (!existingDocs[0]) {
            res.status(404).json({ error: 'Saved notice document was not found.', code: 'DOCUMENT_NOT_FOUND' });
            return;
          }
          docRow = existingDocs[0];
          bufferForAi = await readPrivateStudentFile(docRow.storageKey, uid);
        } else {
          const effectiveName = uploadedFile?.originalname || fileName || 'notice';
          const effectiveMime = inferUploadedMime(uploadedFile?.mimetype || mimeType, effectiveName);

          if (!uploadedFile && (!effectiveMime || !base64Data)) {
            res.status(400).json({ error: 'Please select a PDF, JPG, JPEG, or PNG file.' });
            return;
          }

          const saved = uploadedFile
            ? await savePrivateStudentBuffer({
                studentUid: uid,
                mimeType: effectiveMime,
                buffer: uploadedFile.buffer,
              })
            : await savePrivateStudentFile({
                studentUid: uid,
                mimeType: effectiveMime,
                base64Data: base64Data!,
              });

          docRow = await runWithStorageRollback(saved.storageKey, uid, async () => {
            const [inserted] = await db
              .insert(academicDocuments)
              .values({
                studentUid: uid,
                docType: 'notice',
                originalName: effectiveName.slice(0, 200),
                mimeType: saved.normalizedMime,
                byteSize: saved.byteSize,
                storageKey: saved.storageKey,
              })
              .returning();
            return inserted;
          });
        }

        // Preserve uploaded document securely so the student can retry without re-uploading
        preservedDoc = {
          documentId: docRow.id,
          fileName: docRow.originalName,
          mimeType: docRow.mimeType,
        };

        const draft = await analyzeNoticeWithGemini({
          mode: 'file',
          fileName: docRow.originalName,
          mimeType: docRow.mimeType as 'application/pdf' | 'image/jpeg' | 'image/png',
          buffer: bufferForAi,
          base64Data,
          optionalTitle,
          optionalCategory,
          documentId: docRow.id,
        });
        res.json({ draft });
      } catch (error) {
        handleApiError(res, error, 'Unable to analyze notice.', preservedDoc);
      }
    },
  );

  app.get('/api/notices', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const rows = await db
        .select()
        .from(notices)
        .where(eq(notices.studentUid, uid))
        .orderBy(desc(notices.isPinned), desc(notices.createdAt));
      res.json({ notices: rows.map(toNoticeDto) });
    } catch (error) {
      handleApiError(res, error, 'Unable to load notices.');
    }
  });

  app.post('/api/notices', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const body = (req.body ?? {}) as Record<string, unknown>;

      const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : '';
      if (!title) {
        res.status(400).json({ error: 'Notice title is required.' });
        return;
      }

      let verifiedDocumentId: number | null = null;
      if (body.documentId !== undefined && body.documentId !== null && body.documentId !== '') {
        const docId = parsePositiveId(String(body.documentId));
        if (!docId) {
          res.status(400).json({ error: 'Invalid document ID.' });
          return;
        }
        const docRows = await db
          .select()
          .from(academicDocuments)
          .where(and(eq(academicDocuments.id, docId), eq(academicDocuments.studentUid, uid)))
          .limit(1);
        if (!docRows[0]) {
          res.status(404).json({ error: 'Referenced document not found.' });
          return;
        }
        verifiedDocumentId = docRows[0].id;
      }

      const category = NOTICE_CATEGORIES.includes(body.category as NoticeCategory)
        ? (body.category as NoticeCategory)
        : 'General announcements';
      const priority =
        body.priority === 'High' || body.priority === 'Medium' || body.priority === 'Low'
          ? (body.priority as PriorityLevel)
          : 'unknown';

      const tasksToCreateRaw = Array.isArray(body.tasksToCreate) ? body.tasksToCreate : [];

      const result = await db.transaction(async (tx) => {
        const [created] = await tx
          .insert(notices)
          .values({
            studentUid: uid,
            documentId: verifiedDocumentId,
            title,
            category,
            priority,
            priorityExplanation:
              typeof body.priorityExplanation === 'string' ? body.priorityExplanation : '',
            shortSummary: typeof body.shortSummary === 'string' ? body.shortSummary : '',
            simplifiedExplanation:
              typeof body.simplifiedExplanation === 'string' ? body.simplifiedExplanation : '',
            subjectOrCourse:
              typeof body.subjectOrCourse === 'string' && body.subjectOrCourse.trim()
                ? body.subjectOrCourse.trim()
                : 'unknown',
            targetAudience:
              typeof body.targetAudience === 'string' && body.targetAudience.trim()
                ? body.targetAudience.trim()
                : 'unknown',
            importantDatesJson: Array.isArray(body.importantDates) ? body.importantDates : [],
            instructionsJson: Array.isArray(body.instructions) ? body.instructions : [],
            requiredActionsJson: Array.isArray(body.requiredActions) ? body.requiredActions : [],
            provenanceJson:
              body.provenance && typeof body.provenance === 'object' && !Array.isArray(body.provenance)
                ? (body.provenance as typeof notices.$inferInsert.provenanceJson)
                : {
                    titleSource: 'edited',
                    categorySource: 'edited',
                    audienceSource: 'unknown',
                    subjectSource: 'unknown',
                    acknowledgementRequired: false,
                    acknowledgementText: '',
                  },
            rawText: typeof body.rawText === 'string' ? body.rawText : '',
            extractionNotes: typeof body.extractionNotes === 'string' ? body.extractionNotes : '',
            primaryDeadline:
              typeof body.primaryDeadline === 'string' &&
              /^\d{4}-\d{2}-\d{2}$/.test(body.primaryDeadline.trim())
                ? body.primaryDeadline.trim()
                : '',
          })
          .returning();

        const createdTasks: StudentTask[] = [];
        for (const rawTask of tasksToCreateRaw) {
          if (!rawTask || typeof rawTask !== 'object') continue;
          const t = rawTask as Record<string, unknown>;
          const taskTitle = typeof t.title === 'string' ? t.title.trim() : '';
          if (!taskTitle) continue;
          const taskDueDate =
            typeof t.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.dueDate.trim())
              ? t.dueDate.trim()
              : '';
          const taskPriority: PriorityLevel =
            t.priority === 'High' ||
            t.priority === 'Medium' ||
            t.priority === 'Low' ||
            t.priority === 'unknown'
              ? t.priority
              : priority === 'unknown'
                ? 'Medium'
                : priority;

          const [taskRow] = await tx
            .insert(tasks)
            .values({
              studentUid: uid,
              noticeId: created.id,
              title: taskTitle.slice(0, 300),
              description: typeof t.description === 'string' ? t.description.trim() : '',
              category,
              priority: taskPriority,
              dueDate: taskDueDate,
              sourceType: 'ai_extracted',
            })
            .returning();

          createdTasks.push(toTaskDto(taskRow, created.title));
        }

        const now = new Date();
        await tx.insert(notifications).values({
          studentUid: uid,
          type: 'notice_processed',
          title: 'Notice saved',
          message: `"${created.title}" was processed and saved to your private notices.`,
          relatedNoticeId: created.id,
          deliveredAt: now,
          viewedAt: null,
          acknowledgedAt: null,
        });

        return { notice: created, createdTasks };
      });

      if (result.createdTasks.length > 0) {
        await syncDeadlineNotifications(uid);
      }

      // Deliver tracked Website Notification and auto-schedule Vapi escalation if student opted in
      try {
        const prefs = await ensureCommunicationPreferences(uid);
        await deliverWebsiteNotification({
          uid,
          noticeId: result.notice.id,
          baseUrl: buildAppBaseUrl(req),
          mode: 'live',
          createInAppNotification: false,
          scheduleEscalation: Boolean(prefs.autoNotifyOnNewNotice),
        });
      } catch (commErr) {
        console.warn('[MateVoice] Website notification delivery / auto-escalation skipped:', commErr);
      }

      res.status(201).json({
        notice: toNoticeDto(result.notice),
        createdTasks: result.createdTasks,
      });
    } catch (error) {
      handleApiError(res, error, 'Unable to save notice.');
    }
  });

  app.patch('/api/notices/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid notice ID.' });
        return;
      }

      const existing = await db
        .select()
        .from(notices)
        .where(and(eq(notices.id, id), eq(notices.studentUid, uid)))
        .limit(1);

      if (!existing[0]) {
        res.status(404).json({ error: 'Notice not found.' });
        return;
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      const sanitizedPrimaryDeadline =
        typeof body.primaryDeadline === 'string'
          ? /^\d{4}-\d{2}-\d{2}$/.test(body.primaryDeadline.trim())
            ? body.primaryDeadline.trim()
            : ''
          : existing[0].primaryDeadline;

      const [updated] = await db
        .update(notices)
        .set({
          title:
            typeof body.title === 'string' && body.title.trim()
              ? body.title.trim()
              : existing[0].title,
          category: NOTICE_CATEGORIES.includes(body.category as NoticeCategory)
            ? (body.category as string)
            : existing[0].category,
          priority:
            body.priority === 'High' ||
            body.priority === 'Medium' ||
            body.priority === 'Low' ||
            body.priority === 'unknown'
              ? (body.priority as string)
              : existing[0].priority,
          priorityExplanation:
            typeof body.priorityExplanation === 'string'
              ? body.priorityExplanation
              : existing[0].priorityExplanation,
          shortSummary:
            typeof body.shortSummary === 'string' ? body.shortSummary : existing[0].shortSummary,
          simplifiedExplanation:
            typeof body.simplifiedExplanation === 'string'
              ? body.simplifiedExplanation
              : existing[0].simplifiedExplanation,
          subjectOrCourse:
            typeof body.subjectOrCourse === 'string'
              ? body.subjectOrCourse.trim() || 'unknown'
              : existing[0].subjectOrCourse,
          targetAudience:
            typeof body.targetAudience === 'string'
              ? body.targetAudience.trim() || 'unknown'
              : existing[0].targetAudience,
          importantDatesJson: Array.isArray(body.importantDatesJson)
            ? body.importantDatesJson
            : existing[0].importantDatesJson,
          instructionsJson: Array.isArray(body.instructionsJson)
            ? body.instructionsJson
            : existing[0].instructionsJson,
          requiredActionsJson: Array.isArray(body.requiredActionsJson)
            ? body.requiredActionsJson
            : existing[0].requiredActionsJson,
          primaryDeadline: sanitizedPrimaryDeadline,
          isPinned: typeof body.isPinned === 'boolean' ? body.isPinned : existing[0].isPinned,
          isArchived:
            typeof body.isArchived === 'boolean' ? body.isArchived : existing[0].isArchived,
          updatedAt: new Date(),
        })
        .where(and(eq(notices.id, id), eq(notices.studentUid, uid)))
        .returning();

      res.json({ notice: toNoticeDto(updated) });
    } catch (error) {
      handleApiError(res, error, 'Unable to update notice.');
    }
  });

  app.post('/api/notices/:id/acknowledge', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid notice ID.' });
        return;
      }

      const existing = await db
        .select()
        .from(notices)
        .where(and(eq(notices.id, id), eq(notices.studentUid, uid)))
        .limit(1);

      if (!existing[0]) {
        res.status(404).json({ error: 'Notice not found.' });
        return;
      }

      const nextAck =
        typeof req.body?.acknowledged === 'boolean'
          ? req.body.acknowledged
          : !existing[0].acknowledged;

      // IMPORTANT: Acknowledgement records that the student saw the notice.
      // It intentionally does NOT alter or complete any tasks linked to this notice.
      let updated: typeof notices.$inferSelect;
      if (nextAck) {
        await markNoticeAcknowledgedFromChannel({
          noticeId: id,
          studentUid: uid,
          channel: 'app',
          actor: 'student',
          mode: 'live',
        });
        const refreshed = await db
          .select()
          .from(notices)
          .where(and(eq(notices.id, id), eq(notices.studentUid, uid)))
          .limit(1);
        updated = refreshed[0];
      } else {
        const [unacked] = await db
          .update(notices)
          .set({
            acknowledged: false,
            acknowledgedAt: null,
            updatedAt: new Date(),
          })
          .where(and(eq(notices.id, id), eq(notices.studentUid, uid)))
          .returning();
        updated = unacked;
        await db
          .update(notifications)
          .set({ acknowledgedAt: null })
          .where(and(eq(notifications.relatedNoticeId, id), eq(notifications.studentUid, uid)));
        const existingDeliveries = await db
          .select()
          .from(notificationDeliveries)
          .where(and(eq(notificationDeliveries.noticeId, id), eq(notificationDeliveries.studentUid, uid)));
        for (const del of existingDeliveries) {
          if (del.acknowledgedAt || del.status === 'acknowledged') {
            await db
              .update(notificationDeliveries)
              .set({
                acknowledgedAt: null,
                status: del.viewedAt ? 'viewed' : 'delivered',
                updatedAt: new Date(),
              })
              .where(eq(notificationDeliveries.id, del.id));
          }
        }
        await cancelPendingEscalationsForNotice({
          noticeId: id,
          studentUid: uid,
          reason: 'Escalation reset after notice was marked unacknowledged.',
          actor: 'student',
        });
      }

      res.json({ notice: toNoticeDto(updated) });
    } catch (error) {
      handleApiError(res, error, 'Unable to update acknowledgement status.');
    }
  });

  app.delete('/api/notices/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid notice ID.' });
        return;
      }

      const deleted = await db
        .delete(notices)
        .where(and(eq(notices.id, id), eq(notices.studentUid, uid)))
        .returning();

      if (!deleted[0]) {
        res.status(404).json({ error: 'Notice not found.' });
        return;
      }

      if (deleted[0].documentId) {
        const docRows = await db
          .delete(academicDocuments)
          .where(
            and(
              eq(academicDocuments.id, deleted[0].documentId),
              eq(academicDocuments.studentUid, uid),
            ),
          )
          .returning();
        if (docRows[0]) {
          await deletePrivateStudentFile(docRows[0].storageKey, uid);
        }
      }

      await db
        .update(tasks)
        .set({ noticeId: null })
        .where(and(eq(tasks.noticeId, id), eq(tasks.studentUid, uid)));

      res.json({ ok: true });
    } catch (error) {
      handleApiError(res, error, 'Unable to delete notice.');
    }
  });

  // -------------------------------------------------------------------------
  // Student Tasks CRUD
  // -------------------------------------------------------------------------

  app.get('/api/tasks', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const [taskRows, noticeRows] = await Promise.all([
        db
          .select()
          .from(tasks)
          .where(eq(tasks.studentUid, uid))
          .orderBy(asc(tasks.completed), asc(tasks.dueDate), desc(tasks.createdAt)),
        db.select().from(notices).where(eq(notices.studentUid, uid)),
      ]);
      const noticeTitleMap = new Map(noticeRows.map((n) => [n.id, n.title]));
      res.json({
        tasks: taskRows.map((t) =>
          toTaskDto(t, t.noticeId ? noticeTitleMap.get(t.noticeId) ?? null : null),
        ),
      });
    } catch (error) {
      handleApiError(res, error, 'Unable to load tasks.');
    }
  });

  app.post('/api/tasks', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const body = req.body as Partial<StudentTask>;
      if (!body.title || !body.title.trim()) {
        res.status(400).json({ error: 'Task title is required.' });
        return;
      }

      let verifiedNoticeId: number | null = null;
      let verifiedNoticeTitle: string | null = null;
      if (body.noticeId !== undefined && body.noticeId !== null) {
        const nId = parsePositiveId(String(body.noticeId));
        if (!nId) {
          res.status(400).json({ error: 'Invalid notice ID.' });
          return;
        }
        const nRows = await db
          .select()
          .from(notices)
          .where(and(eq(notices.id, nId), eq(notices.studentUid, uid)))
          .limit(1);
        if (!nRows[0]) {
          res.status(404).json({ error: 'Referenced source notice not found.' });
          return;
        }
        verifiedNoticeId = nRows[0].id;
        verifiedNoticeTitle = nRows[0].title;
      }

      const category = NOTICE_CATEGORIES.includes(body.category as NoticeCategory)
        ? (body.category as string)
        : 'General announcements';
      const priority =
        body.priority === 'High' ||
        body.priority === 'Medium' ||
        body.priority === 'Low' ||
        body.priority === 'unknown'
          ? body.priority
          : 'Medium';
      const dueDate =
        typeof body.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.dueDate.trim())
          ? body.dueDate.trim()
          : '';

      const [created] = await db
        .insert(tasks)
        .values({
          studentUid: uid,
          noticeId: verifiedNoticeId,
          title: body.title.trim().slice(0, 300),
          description: typeof body.description === 'string' ? body.description.trim() : '',
          category,
          priority,
          dueDate,
          sourceType: body.sourceType === 'ai_extracted' ? 'ai_extracted' : 'manual',
        })
        .returning();

      await syncDeadlineNotifications(uid);

      res.status(201).json({ task: toTaskDto(created, verifiedNoticeTitle) });
    } catch (error) {
      handleApiError(res, error, 'Unable to create task.');
    }
  });

  app.patch('/api/tasks/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid task ID.' });
        return;
      }

      const existing = await db
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, id), eq(tasks.studentUid, uid)))
        .limit(1);

      if (!existing[0]) {
        res.status(404).json({ error: 'Task not found.' });
        return;
      }

      const body = req.body as Partial<StudentTask>;
      const nextCompleted =
        typeof body.completed === 'boolean' ? body.completed : existing[0].completed;

      const [updated] = await db
        .update(tasks)
        .set({
          title:
            typeof body.title === 'string' && body.title.trim()
              ? body.title.trim()
              : existing[0].title,
          description:
            typeof body.description === 'string' ? body.description : existing[0].description,
          category: NOTICE_CATEGORIES.includes(body.category as NoticeCategory)
            ? (body.category as string)
            : existing[0].category,
          priority:
            body.priority === 'High' ||
            body.priority === 'Medium' ||
            body.priority === 'Low' ||
            body.priority === 'unknown'
              ? body.priority
              : existing[0].priority,
          dueDate:
            typeof body.dueDate === 'string'
              ? /^\d{4}-\d{2}-\d{2}$/.test(body.dueDate.trim())
                ? body.dueDate.trim()
                : ''
              : existing[0].dueDate,
          completed: nextCompleted,
          completedAt: nextCompleted
            ? existing[0].completedAt ?? new Date()
            : null,
          updatedAt: new Date(),
        })
        .where(and(eq(tasks.id, id), eq(tasks.studentUid, uid)))
        .returning();

      let noticeTitle: string | null = null;
      if (updated.noticeId) {
        const nRows = await db
          .select()
          .from(notices)
          .where(and(eq(notices.id, updated.noticeId), eq(notices.studentUid, uid)))
          .limit(1);
        noticeTitle = nRows[0]?.title ?? null;
      }

      res.json({ task: toTaskDto(updated, noticeTitle) });
    } catch (error) {
      handleApiError(res, error, 'Unable to update task.');
    }
  });

  app.delete('/api/tasks/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid task ID.' });
        return;
      }

      const deleted = await db
        .delete(tasks)
        .where(and(eq(tasks.id, id), eq(tasks.studentUid, uid)))
        .returning();

      if (!deleted[0]) {
        res.status(404).json({ error: 'Task not found.' });
        return;
      }

      res.json({ ok: true });
    } catch (error) {
      handleApiError(res, error, 'Unable to delete task.');
    }
  });

  // -------------------------------------------------------------------------
  // In-App Notifications
  // -------------------------------------------------------------------------

  app.get('/api/notifications', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      await syncDeadlineNotifications(uid);
      const [rows, studentNotices] = await Promise.all([
        db
          .select()
          .from(notifications)
          .where(and(eq(notifications.studentUid, uid), eq(notifications.dismissed, false)))
          .orderBy(desc(notifications.createdAt))
          .limit(30),
        db
          .select({ id: notices.id, acknowledged: notices.acknowledged })
          .from(notices)
          .where(eq(notices.studentUid, uid)),
      ]);

      const ackMap = new Map(studentNotices.map((n) => [n.id, n.acknowledged]));
      const mapped = rows.map((r) => ({
        id: r.id,
        studentUid: r.studentUid,
        type: r.type,
        title: r.title,
        message: r.message,
        relatedNoticeId: r.relatedNoticeId,
        relatedTaskId: r.relatedTaskId,
        dismissed: r.dismissed,
        deliveredAt: (r.deliveredAt ?? r.createdAt).toISOString(),
        viewedAt: r.viewedAt ? r.viewedAt.toISOString() : null,
        acknowledgedAt: r.acknowledgedAt ? r.acknowledgedAt.toISOString() : null,
        noticeAcknowledged: r.relatedNoticeId ? Boolean(ackMap.get(r.relatedNoticeId)) : undefined,
        createdAt: r.createdAt.toISOString(),
      }));

      res.json({
        notifications: mapped,
        unreadCount: mapped.filter((n) => !n.viewedAt).length,
      });
    } catch (error) {
      handleApiError(res, error, 'Unable to load notifications.');
    }
  });

  app.post('/api/notifications/:id/view', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid notification ID.' });
        return;
      }

      const result = await markWebsiteNotificationViewed({
        uid,
        notificationId: id,
        actor: 'student',
      });
      res.json({ ok: true, ...result });
    } catch (error) {
      handleApiError(res, error, 'Unable to mark notification as viewed.');
    }
  });

  app.post('/api/notifications/mark-all-viewed', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const now = new Date();
      const unviewed = await db
        .select({ id: notifications.id, relatedNoticeId: notifications.relatedNoticeId })
        .from(notifications)
        .where(and(eq(notifications.studentUid, uid), eq(notifications.dismissed, false)));

      for (const row of unviewed) {
        await markWebsiteNotificationViewed({
          uid,
          notificationId: row.id,
          noticeId: row.relatedNoticeId ?? undefined,
          actor: 'student',
        });
      }
      res.json({ ok: true, viewedAt: now.toISOString() });
    } catch (error) {
      handleApiError(res, error, 'Unable to mark notifications as viewed.');
    }
  });

  app.post('/api/notifications/:id/dismiss', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid notification ID.' });
        return;
      }

      const updated = await db
        .update(notifications)
        .set({ dismissed: true })
        .where(and(eq(notifications.id, id), eq(notifications.studentUid, uid)))
        .returning();

      if (!updated[0]) {
        res.status(404).json({ error: 'Notification not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (error) {
      handleApiError(res, error, 'Unable to dismiss notification.');
    }
  });

  app.post('/api/notifications/dismiss-all', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      await db
        .update(notifications)
        .set({ dismissed: true })
        .where(eq(notifications.studentUid, uid));
      res.json({ ok: true });
    } catch (error) {
      handleApiError(res, error, 'Unable to dismiss notifications.');
    }
  });

  // -------------------------------------------------------------------------
  // AI Briefing & Academic Progress Insights
  // -------------------------------------------------------------------------

  const BRIEFING_CACHE_TTL_MS = 15 * 60 * 1000;
  const briefingCache = new Map<
    string,
    { fingerprint: string; briefing: DashboardBriefing; cachedAt: number }
  >();

  app.post('/api/ai/briefing', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const force = Boolean((req.body as { force?: boolean } | undefined)?.force);
      const ctx = await fetchStudentContext(uid);
      if (!ctx.profile) {
        res.status(404).json({ error: 'Student profile not found.' });
        return;
      }

      const fingerprint = JSON.stringify({
        cgpa: ctx.profile.currentCgpa,
        sem: ctx.profile.currentSemester,
        scale: ctx.profile.gradingScale,
        notices: ctx.notices.map((n) => `${n.id}:${n.updatedAt}:${n.isArchived}`),
        tasks: ctx.tasks.map((t) => `${t.id}:${t.completed}:${t.updatedAt}`),
        semesters: ctx.semesters.map((s) => `${s.id}:${s.gpa}`),
        subjects: ctx.subjects.map(
          (s) => `${s.id}:${s.status}:${s.marksObtained}:${s.maxMarks}:${s.grade}:${s.gradePoints}`,
        ),
      });

      const cached = briefingCache.get(uid);
      if (
        !force &&
        cached &&
        cached.fingerprint === fingerprint &&
        Date.now() - cached.cachedAt < BRIEFING_CACHE_TTL_MS
      ) {
        res.json({ briefing: cached.briefing, cached: true });
        return;
      }

      const briefing = await generateAcademicBriefing({
        profile: ctx.profile,
        semesters: ctx.semesters,
        subjects: ctx.subjects,
        notices: ctx.notices,
        tasks: ctx.tasks,
      });
      briefingCache.set(uid, { fingerprint, briefing, cachedAt: Date.now() });
      res.json({ briefing, cached: false });
    } catch (error) {
      handleApiError(res, error, 'Unable to generate academic briefing.');
    }
  });

  // -------------------------------------------------------------------------
  // Mate AI Companion Conversations
  // -------------------------------------------------------------------------

  app.get('/api/mate/conversations', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const rows = await db
        .select()
        .from(mateConversations)
        .where(eq(mateConversations.studentUid, uid))
        .orderBy(desc(mateConversations.updatedAt));
      res.json({
        conversations: rows.map((c) => ({
          id: c.id,
          studentUid: c.studentUid,
          title: c.title,
          createdAt: c.createdAt.toISOString(),
          updatedAt: c.updatedAt.toISOString(),
        })),
      });
    } catch (error) {
      handleApiError(res, error, 'Unable to load Mate conversations.');
    }
  });

  app.post('/api/mate/conversations', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const title =
        typeof req.body?.title === 'string' && req.body.title.trim()
          ? req.body.title.trim().slice(0, 120)
          : 'New conversation';

      const [created] = await db
        .insert(mateConversations)
        .values({ studentUid: uid, title })
        .returning();

      res.status(201).json({
        conversation: {
          id: created.id,
          studentUid: created.studentUid,
          title: created.title,
          createdAt: created.createdAt.toISOString(),
          updatedAt: created.updatedAt.toISOString(),
        },
      });
    } catch (error) {
      handleApiError(res, error, 'Unable to start conversation.');
    }
  });

  app.get('/api/mate/conversations/:id/messages', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const id = parsePositiveId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Invalid conversation ID.' });
        return;
      }

      const convRows = await db
        .select()
        .from(mateConversations)
        .where(and(eq(mateConversations.id, id), eq(mateConversations.studentUid, uid)))
        .limit(1);

      if (!convRows[0]) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }

      const msgRows = await db
        .select()
        .from(mateMessages)
        .where(and(eq(mateMessages.conversationId, id), eq(mateMessages.studentUid, uid)))
        .orderBy(asc(mateMessages.createdAt), asc(mateMessages.id));

      res.json({
        messages: msgRows.map((m) => ({
          id: m.id,
          conversationId: m.conversationId,
          studentUid: m.studentUid,
          role: m.role as 'user' | 'assistant',
          content: m.content,
          createdAt: m.createdAt.toISOString(),
        })),
      });
    } catch (error) {
      handleApiError(res, error, 'Unable to load conversation messages.');
    }
  });

  app.post('/api/mate/chat', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const { conversationId, message } = req.body as {
        conversationId?: number;
        message?: string;
      };

      const cleanMessage = typeof message === 'string' ? message.trim() : '';
      if (!cleanMessage) {
        res.status(400).json({ error: 'Please enter a message for Mate.' });
        return;
      }

      let activeConversationId: number;
      if (conversationId !== undefined && conversationId !== null) {
        const convId = parsePositiveId(String(conversationId));
        if (!convId) {
          res.status(400).json({ error: 'Invalid conversation ID.' });
          return;
        }
        const convRows = await db
          .select()
          .from(mateConversations)
          .where(
            and(eq(mateConversations.id, convId), eq(mateConversations.studentUid, uid)),
          )
          .limit(1);
        if (!convRows[0]) {
          res.status(404).json({ error: 'Conversation not found.' });
          return;
        }
        activeConversationId = convRows[0].id;
      } else {
        const [createdConv] = await db
          .insert(mateConversations)
          .values({
            studentUid: uid,
            title: cleanMessage.slice(0, 60),
          })
          .returning();
        activeConversationId = createdConv.id;
      }

      const priorMsgs = await db
        .select()
        .from(mateMessages)
        .where(
          and(
            eq(mateMessages.conversationId, activeConversationId),
            eq(mateMessages.studentUid, uid),
          ),
        )
        .orderBy(asc(mateMessages.createdAt), asc(mateMessages.id));

      const ctx = await fetchStudentContext(uid);
      if (!ctx.profile) {
        res.status(404).json({ error: 'Student profile not found.' });
        return;
      }

      const replyText = await chatWithMateGemini({
        question: cleanMessage,
        history: priorMsgs.map((m) => ({
          role: m.role === 'user' ? 'user' : 'assistant',
          content: m.content,
        })),
        profile: ctx.profile,
        semesters: ctx.semesters,
        subjects: ctx.subjects,
        notices: ctx.notices,
        tasks: ctx.tasks,
      });

      const [userMsg] = await db
        .insert(mateMessages)
        .values({
          conversationId: activeConversationId,
          studentUid: uid,
          role: 'user',
          content: cleanMessage,
        })
        .returning();

      const [assistantMsg] = await db
        .insert(mateMessages)
        .values({
          conversationId: activeConversationId,
          studentUid: uid,
          role: 'assistant',
          content: replyText,
        })
        .returning();

      await db
        .update(mateConversations)
        .set({ updatedAt: new Date() })
        .where(
          and(eq(mateConversations.id, activeConversationId), eq(mateConversations.studentUid, uid)),
        );

      res.json({
        conversationId: activeConversationId,
        userMessage: {
          id: userMsg.id,
          conversationId: userMsg.conversationId,
          studentUid: userMsg.studentUid,
          role: 'user',
          content: userMsg.content,
          createdAt: userMsg.createdAt.toISOString(),
        },
        assistantMessage: {
          id: assistantMsg.id,
          conversationId: assistantMsg.conversationId,
          studentUid: assistantMsg.studentUid,
          role: 'assistant',
          content: assistantMsg.content,
          createdAt: assistantMsg.createdAt.toISOString(),
        },
      });
    } catch (error) {
      handleApiError(res, error, 'Unable to send message to Mate.');
    }
  });

  registerCommunicationRoutes(app);

  // Ensure unknown /api/* routes return JSON 404 rather than falling through to SPA HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Express JSON error middleware (catches multer, body-parser, and middleware errors cleanly)
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (req.path.startsWith('/api') || req.originalUrl.startsWith('/api')) {
      const status =
        typeof (err as { status?: number })?.status === 'number'
          ? (err as { status: number }).status
          : 500;
      if (err instanceof multer.MulterError) {
        handleApiError(res, err, 'File upload failed.');
        return;
      }
      if (status === 413 || (err as { type?: string })?.type === 'entity.too.large') {
        res.status(413).json({
          error: 'Upload payload exceeds the size limit. Please upload a file under 15 MB.',
          retryable: false,
        });
        return;
      }
      if (err instanceof SyntaxError && 'body' in err) {
        res.status(400).json({ error: 'Invalid JSON request body.', retryable: false });
        return;
      }
      handleApiError(res, err, 'Unexpected API server error.');
      return;
    }
    next(err);
  });

  // -------------------------------------------------------------------------
  // Vite Middleware (Dev) or Static Dist (Prod)
  // -------------------------------------------------------------------------

  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`PingMate server listening on http://0.0.0.0:${port}`);
    startEscalationWorker(() => buildAppBaseUrl());
  });
}

startServer().catch((err) => {
  console.error('Failed to start PingMate server:', err);
  process.exit(1);
});
