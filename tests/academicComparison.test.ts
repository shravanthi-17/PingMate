/// <reference types="node" />
import 'dotenv/config';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import {
  analyzeSubjectPerformance,
  parseOfficialGradingScale,
} from '../src/lib/academicComparison.ts';
import { buildStudentContextSummary } from '../server/geminiService.ts';
import { createPool, db } from '../src/db/index.ts';
import { academicSemesters, academicSubjects, students } from '../src/db/schema.ts';
import type { AcademicSubject, StudentProfile } from '../src/types/pingmate.ts';

function makeSubject(overrides: Partial<AcademicSubject>): AcademicSubject {
  return {
    id: overrides.id ?? 1,
    studentUid: overrides.studentUid ?? 'uid-test',
    semesterId: overrides.semesterId ?? 1,
    semesterLabel: overrides.semesterLabel ?? 'Semester 4',
    subjectName: overrides.subjectName ?? 'Algorithms',
    subjectCode: overrides.subjectCode ?? '',
    marksObtained: overrides.marksObtained ?? '',
    maxMarks: overrides.maxMarks ?? '',
    grade: overrides.grade ?? '',
    gradePoints: overrides.gradePoints ?? '',
    credits: overrides.credits ?? '',
    status: overrides.status ?? 'average',
    createdAt: overrides.createdAt ?? '2026-12-01T00:00:00.000Z',
  };
}

test('Scenario A: Two subjects with marks and maximum marks compute exact percentages without double-counting grades', () => {
  const subjects: AcademicSubject[] = [
    makeSubject({
      id: 1,
      subjectName: 'Algorithms',
      marksObtained: '85',
      maxMarks: '100',
      grade: 'A',
      status: 'strong',
    }),
    makeSubject({
      id: 2,
      subjectName: 'Computer Networks',
      marksObtained: '36',
      maxMarks: '50',
      grade: 'B+',
      status: 'average',
    }),
  ];

  const result = analyzeSubjectPerformance(subjects, '10.0');
  assert.equal(result.mode, 'marks_only');
  assert.equal(result.marksEntries.length, 2);
  assert.equal(result.gradeEntries.length, 0);
  assert.equal(result.ungradedSubjects.length, 0);

  assert.equal(result.marksEntries[0].percentage, 85);
  assert.equal(result.marksEntries[0].retainedGrade, 'A');
  assert.equal(result.marksEntries[1].percentage, 72);
  assert.equal(result.marksEntries[1].retainedGrade, 'B+');
});

test('Scenario B: Two subjects with grades only are compared using recorded grades without fabricating percentages', () => {
  const subjects: AcademicSubject[] = [
    makeSubject({
      id: 10,
      subjectName: 'Operating Systems',
      grade: 'A+',
      status: 'strong',
    }),
    makeSubject({
      id: 11,
      subjectName: 'Database Systems',
      grade: 'B',
      status: 'average',
    }),
  ];

  const result = analyzeSubjectPerformance(subjects, '10.0');
  assert.equal(result.mode, 'grades_only');
  assert.equal(result.marksEntries.length, 0);
  assert.equal(result.gradeEntries.length, 2);
  assert.equal(result.gradeEntries[0].recordedGrade, 'A+');
  assert.equal(result.gradeEntries[1].recordedGrade, 'B');
  // Without explicit grade points or documented grade mapping, no fake numeric scores are invented
  assert.equal(result.gradeEntries[0].comparablePoints, null);
  assert.equal(result.gradeEntries[1].comparablePoints, null);
  assert.equal(result.hasGradePointChart, false);
});

test('Scenario C: Mixed records separate marks-based percentages and grade-based records cleanly', () => {
  const subjects: AcademicSubject[] = [
    makeSubject({
      id: 20,
      subjectName: 'Linear Algebra',
      marksObtained: '92',
      maxMarks: '100',
      status: 'strong',
    }),
    makeSubject({
      id: 21,
      subjectName: 'Compiler Design',
      grade: 'O',
      status: 'strong',
    }),
  ];

  const result = analyzeSubjectPerformance(subjects, 'unknown');
  assert.equal(result.mode, 'mixed');
  assert.equal(result.marksEntries.length, 1);
  assert.equal(result.gradeEntries.length, 1);
  assert.equal(result.marksEntries[0].subjectName, 'Linear Algebra');
  assert.equal(result.marksEntries[0].percentage, 92);
  assert.equal(result.gradeEntries[0].subjectName, 'Compiler Design');
  assert.equal(result.gradeEntries[0].recordedGrade, 'O');
});

test('Scenario D: A subject with grade points and no marks uses grade-based comparison, never marks or percentage', () => {
  const subjects: AcademicSubject[] = [
    makeSubject({
      id: 30,
      subjectName: 'Machine Learning',
      grade: 'A+',
      gradePoints: '9.0',
      status: 'strong',
    }),
    makeSubject({
      id: 31,
      subjectName: 'Software Engineering',
      gradePoints: '8.0',
      status: 'average',
    }),
  ];

  const result = analyzeSubjectPerformance(subjects, '10.0');
  assert.equal(result.mode, 'grades_only');
  assert.equal(result.marksEntries.length, 0);
  assert.equal(result.hasGradePointChart, true);
  assert.equal(result.gradePointScaleMax, 10);
  assert.equal(result.gradeEntries[0].explicitNumericPoints, 9);
  assert.equal(result.gradeEntries[0].displayLabel, 'A+ (9.0 pts)');
  assert.equal(result.gradeEntries[1].explicitNumericPoints, 8);
  assert.equal(result.gradeEntries[1].displayLabel, '8.0 pts');
});

test('Scenario E: A subject with neither marks nor grades produces empty comparison mode without plotting zero', () => {
  const subjects: AcademicSubject[] = [
    makeSubject({
      id: 40,
      subjectName: 'Elective Seminar',
      marksObtained: '',
      maxMarks: '',
      grade: '',
      gradePoints: '',
    }),
  ];

  const result = analyzeSubjectPerformance(subjects, '10.0');
  assert.equal(result.mode, 'empty');
  assert.equal(result.marksEntries.length, 0);
  assert.equal(result.gradeEntries.length, 0);
  assert.equal(result.ungradedSubjects.length, 1);
});

test('Scenario F: Different university grading systems preserve original grades and only apply documented rules', () => {
  const unknownScale = parseOfficialGradingScale('unknown');
  assert.equal(unknownScale.isKnown, false);
  assert.equal(unknownScale.numericMax, null);

  // Unknown scale preserves grades verbatim without converting A+, HD, or O
  const unknownSubjects = [
    makeSubject({ id: 50, subjectName: 'Course 1', grade: 'HD' }),
    makeSubject({ id: 51, subjectName: 'Course 2', grade: 'O' }),
  ];
  const unknownComparison = analyzeSubjectPerformance(unknownSubjects, 'unknown');
  assert.equal(unknownComparison.scaleInfo.isKnown, false);
  assert.equal(unknownComparison.gradeEntries[0].recordedGrade, 'HD');
  assert.equal(unknownComparison.gradeEntries[0].comparablePoints, null);
  assert.equal(unknownComparison.gradeEntries[1].recordedGrade, 'O');
  assert.equal(unknownComparison.gradeEntries[1].comparablePoints, null);

  // Explicit documented university scale maps only documented rules, still never converting to %
  const documentedScaleText = '10.0 (O=10, A+=9, A=8, B+=7)';
  const documentedComparison = analyzeSubjectPerformance(
    [
      makeSubject({ id: 52, subjectName: 'Physics', grade: 'B+' }),
      makeSubject({ id: 53, subjectName: 'Chemistry', grade: 'O' }),
    ],
    documentedScaleText,
  );
  assert.equal(documentedComparison.scaleInfo.isKnown, true);
  assert.equal(documentedComparison.gradePointScaleMax, 10);
  assert.equal(documentedComparison.gradeEntries[0].recordedGrade, 'O');
  assert.equal(documentedComparison.gradeEntries[0].documentedScalePoints, 10);
  assert.equal(documentedComparison.gradeEntries[1].recordedGrade, 'B+');
  assert.equal(documentedComparison.gradeEntries[1].documentedScalePoints, 7);

  // US 4.0 numeric scale without letter mappings does not guess letter points
  const us4Comparison = analyzeSubjectPerformance(
    [makeSubject({ id: 54, subjectName: 'Calculus', grade: 'A-' })],
    '4.0',
  );
  assert.equal(us4Comparison.gradeEntries[0].recordedGrade, 'A-');
  assert.equal(us4Comparison.gradeEntries[0].documentedScalePoints, null);
});

const hasSqlConfig = Boolean(
  process.env.SQL_HOST && process.env.SQL_USER && process.env.SQL_DB_NAME,
);

test(
  'Scenario G: Saved grade-only, grade-point, marks-based, and mixed records persist and reload accurately across refresh',
  { skip: !hasSqlConfig },
  async () => {
    const testUid = `test-comp-${crypto.randomUUID()}`;
    try {
      await db.insert(students).values({
        uid: testUid,
        email: `${testUid}@example.test`,
        fullName: 'Comparison Test Student',
        gradingScale: '10.0 (O=10, A+=9, A=8)',
        strongestSubjects: ['Self-declared Calculus'],
        weakestSubjects: ['Self-declared Physics'],
        onboardingCompleted: true,
      });

      const [semester] = await db
        .insert(academicSemesters)
        .values({
          studentUid: testUid,
          semesterName: 'Semester 5',
          semesterOrder: 1,
          gpa: '8.9',
          notes: 'Entered manually',
        })
        .returning();

      await db.insert(academicSubjects).values([
        {
          studentUid: testUid,
          semesterId: semester.id,
          semesterLabel: 'Semester 5',
          subjectName: 'Distributed Systems',
          marksObtained: '88',
          maxMarks: '100',
          grade: 'A+',
          gradePoints: '',
          status: 'strong',
        },
        {
          studentUid: testUid,
          semesterId: semester.id,
          semesterLabel: 'Semester 5',
          subjectName: 'Theory of Computation',
          marksObtained: '',
          maxMarks: '',
          grade: 'O',
          gradePoints: '',
          status: 'strong',
        },
        {
          studentUid: testUid,
          semesterId: semester.id,
          semesterLabel: 'Semester 5',
          subjectName: 'Cyber Security',
          marksObtained: '',
          maxMarks: '',
          grade: '',
          gradePoints: '8.5',
          status: 'average',
        },
        {
          studentUid: testUid,
          semesterId: semester.id,
          semesterLabel: 'Semester 5',
          subjectName: 'Open Elective',
          marksObtained: '',
          maxMarks: '',
          grade: '',
          gradePoints: '',
          status: 'average',
        },
      ]);

      // Simulate page refresh / GET /api/academics reload
      const [profileRow] = await db
        .select()
        .from(students)
        .where(eq(students.uid, testUid))
        .limit(1);
      const reloadedRows = await db
        .select()
        .from(academicSubjects)
        .where(eq(academicSubjects.studentUid, testUid))
        .orderBy(asc(academicSubjects.id));

      assert.equal(reloadedRows.length, 4);

      const reloadedDtos: AcademicSubject[] = reloadedRows.map((r) => ({
        id: r.id,
        studentUid: r.studentUid,
        semesterId: r.semesterId,
        semesterLabel: r.semesterLabel,
        subjectName: r.subjectName,
        subjectCode: r.subjectCode,
        marksObtained: r.marksObtained,
        maxMarks: r.maxMarks,
        grade: r.grade,
        gradePoints: r.gradePoints,
        credits: r.credits,
        status: r.status as AcademicSubject['status'],
        createdAt: r.createdAt.toISOString(),
      }));

      const comparison = analyzeSubjectPerformance(reloadedDtos, profileRow.gradingScale);
      assert.equal(comparison.mode, 'mixed');
      assert.equal(comparison.marksEntries.length, 1);
      assert.equal(comparison.marksEntries[0].percentage, 88);
      assert.equal(comparison.marksEntries[0].retainedGrade, 'A+');
      assert.equal(comparison.gradeEntries.length, 2);
      assert.equal(comparison.ungradedSubjects.length, 1);

      // Verify Mate AI context summary separates declared strengths from recorded results and keeps grade-only percentage null
      const profileDto: StudentProfile = {
        id: profileRow.id,
        uid: profileRow.uid,
        email: profileRow.email,
        fullName: profileRow.fullName,
        institution: profileRow.institution,
        degree: profileRow.degree,
        department: profileRow.department,
        academicYear: profileRow.academicYear,
        currentSemester: profileRow.currentSemester,
        section: profileRow.section,
        currentCgpa: profileRow.currentCgpa,
        targetCgpa: profileRow.targetCgpa,
        gradingScale: profileRow.gradingScale,
        strongestSubjects: profileRow.strongestSubjects,
        weakestSubjects: profileRow.weakestSubjects,
        struggleSubjects: profileRow.struggleSubjects,
        backlogs: profileRow.backlogs,
        improvementAreas: profileRow.improvementAreas,
        onboardingCompleted: profileRow.onboardingCompleted,
      };

      const contextObj = JSON.parse(
        buildStudentContextSummary({
          profile: profileDto,
          semesters: [
            {
              id: semester.id,
              studentUid: testUid,
              semesterName: semester.semesterName,
              semesterOrder: semester.semesterOrder,
              gpa: semester.gpa,
              notes: semester.notes,
              createdAt: semester.createdAt.toISOString(),
            },
          ],
          subjects: reloadedDtos,
          notices: [],
          tasks: [],
        }),
      );

      assert.deepEqual(contextObj.studentDeclaredProfile.declaredStrongestSubjects, [
        'Self-declared Calculus',
      ]);
      assert.equal(contextObj.recordedAcademicResults.subjectComparisonSummary.mode, 'mixed');
      const toc = contextObj.recordedAcademicResults.subjects.find(
        (s: { subjectName: string }) => s.subjectName === 'Theory of Computation',
      );
      assert.equal(toc.measurementType, 'grade');
      assert.equal(toc.percentage, null);
      assert.equal(toc.grade, 'O');

      const cyber = contextObj.recordedAcademicResults.subjects.find(
        (s: { subjectName: string }) => s.subjectName === 'Cyber Security',
      );
      assert.equal(cyber.measurementType, 'grade');
      assert.equal(cyber.percentage, null);
      assert.equal(cyber.gradePoints, '8.5');
    } finally {
      await db.delete(academicSubjects).where(eq(academicSubjects.studentUid, testUid));
      await db.delete(academicSemesters).where(eq(academicSemesters.studentUid, testUid));
      await db.delete(students).where(eq(students.uid, testUid));
    }
  },
);

test.after(async () => {
  await createPool().end();
});
