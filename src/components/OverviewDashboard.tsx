import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Sparkles,
  Upload,
} from 'lucide-react';
import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type {
  AcademicSemester,
  AcademicSubject,
  DashboardBriefing,
  SavedNotice,
  StudentProfile,
  StudentTask,
} from '../types/pingmate';

interface OverviewDashboardProps {
  demoMode?: boolean;
  profile: StudentProfile;
  notices: SavedNotice[];
  tasks: StudentTask[];
  semesters: AcademicSemester[];
  subjects: AcademicSubject[];
  briefing: DashboardBriefing | null;
  briefingLoading: boolean;
  briefingError: string | null;
  onRefreshBriefing: () => void;
  onOpenUploadNotice: () => void;
  onNavigatePage: (page: 'notices' | 'tasks' | 'progress' | 'mate' | 'profile') => void;
  onSelectNotice: (noticeId: number) => void;
  onToggleTaskComplete: (taskId: number, completed: boolean) => void;
}

export function OverviewDashboard({
  demoMode = false,
  profile,
  notices,
  tasks,
  semesters,
  subjects,
  briefing,
  briefingLoading,
  briefingError,
  onRefreshBriefing,
  onOpenUploadNotice,
  onNavigatePage,
  onSelectNotice,
  onToggleTaskComplete,
}: OverviewDashboardProps) {
  const todayStr = new Date().toISOString().slice(0, 10);

  const safeNotices = Array.isArray(notices) ? notices.filter(Boolean) : [];
  const safeTasks = Array.isArray(tasks) ? tasks.filter(Boolean) : [];
  const safeSemesters = Array.isArray(semesters) ? semesters.filter(Boolean) : [];
  const safeSubjects = Array.isArray(subjects) ? subjects.filter(Boolean) : [];

  const activeNotices = safeNotices.filter((n) => !n.isArchived);
  const importantNotices = [...activeNotices]
    .sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      const pWeight = (p: string) => (p === 'High' ? 0 : p === 'Medium' ? 1 : 2);
      return pWeight(a.priority) - pWeight(b.priority);
    })
    .slice(0, 5);

  const openTasks = safeTasks.filter((t) => !t.completed);
  const todayTasks = openTasks.filter((t) => t.dueDate === todayStr);
  const overdueTasks = openTasks.filter((t) => t.dueDate && t.dueDate < todayStr);
  const upcomingTasks = openTasks.filter((t) => !t.dueDate || t.dueDate > todayStr);
  const completedTasks = safeTasks.filter((t) => t.completed);

  const semesterTrendData = safeSemesters
    .map((s) => ({
      name: s.semesterName,
      gpa: Number.parseFloat(s.gpa),
    }))
    .filter((d) => Number.isFinite(d.gpa));

  const attentionSubjects = safeSubjects.filter(
    (s) => s.status === 'needs_attention' || s.status === 'backlog',
  );
  const strongSubjects = safeSubjects.filter((s) => s.status === 'strong');

  const firstName = profile.fullName.trim().split(/\s+/)[0] || 'there';

  return (
    <div className="space-y-8">
      {/* A. Welcome Section */}
      <section className="flex flex-col justify-between gap-6 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6 sm:flex-row sm:items-center sm:p-8">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#5D7559]">
            <span>{profile.currentSemester || 'Current semester not set'}</span>
            {profile.degree && (
              <>
                <span aria-hidden="true">·</span>
                <span>{profile.degree}</span>
              </>
            )}
            {profile.institution && (
              <>
                <span aria-hidden="true">·</span>
                <span>{profile.institution}</span>
              </>
            )}
          </div>
          <h1 className="font-serif text-3xl font-medium text-[#181C19]">
            Good to see you, {firstName}
          </h1>
          <p className="max-w-2xl text-sm text-[#484F49]">
            {activeNotices.length === 0 && openTasks.length === 0
              ? 'Upload your first academic notice or add semester records to populate your personal academic overview.'
              : `${activeNotices.length} active notice(s) · ${openTasks.length} open task(s)${
                  overdueTasks.length > 0 ? ` · ${overdueTasks.length} overdue` : ''
                }`}
          </p>
        </div>

        <button
          type="button"
          onClick={onOpenUploadNotice}
          className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-[#F36F61] px-5 py-3 text-sm font-semibold text-white whitespace-nowrap transition-colors hover:bg-[#E25B4D] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#181C19]"
        >
          <Upload className="h-4 w-4" aria-hidden="true" />
          <span>Upload Notice</span>
        </button>
      </section>

      {/* B. AI Academic Briefing */}
      <section className="rounded-xl border border-[#C8D4C5] bg-[#E5EBE3]/45 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="h-4 w-4 text-[#2F452D]" aria-hidden="true" />
            <h2 className="font-serif text-xl font-medium text-[#181C19]">
              {demoMode || briefing?.isRuleBasedDemo
                ? 'Academic Briefing (Rule-based Demo)'
                : 'AI Academic Briefing'}
            </h2>
            {(demoMode || briefing?.isRuleBasedDemo) && (
              <span className="rounded border border-[#C8D4C5] bg-[#FCFBF7] px-2 py-0.5 text-[11px] font-medium text-[#2F452D]">
                Gemini AI paused · DB-grounded rules
              </span>
            )}
          </div>

          <button
            type="button"
            disabled={briefingLoading}
            onClick={onRefreshBriefing}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#B6C5B2] bg-[#FCFBF7] px-3 py-1.5 text-xs font-medium text-[#181C19] hover:bg-[#F5F3EB] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${briefingLoading ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Refresh briefing</span>
          </button>
        </div>

        <div className="mt-4">
          {briefingLoading && !briefing ? (
            <div className="flex items-center gap-2 text-sm text-[#484F49]">
              <Loader2 className="h-4 w-4 animate-spin text-[#2F452D]" aria-hidden="true" />
              <span>Preparing briefing from your saved notices, tasks, and academic records...</span>
            </div>
          ) : briefingError ? (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-[#E2ABA4] bg-[#FDF1EF] p-3.5 text-sm text-[#6B1F17]">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{briefingError}</span>
              </div>
              <button
                type="button"
                onClick={onRefreshBriefing}
                className="shrink-0 rounded border border-[#D4978F] bg-[#FCFBF7] px-2.5 py-1 text-xs font-medium text-[#181C19]"
              >
                Retry
              </button>
            </div>
          ) : briefing ? (
            <div className="space-y-4">
              <p className="text-sm leading-relaxed text-[#181C19]">{briefing.summary}</p>
              {briefing.preparationPriorities.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold text-[#2F452D]">
                    Suggested preparation priorities
                  </p>
                  <ul className="list-disc space-y-1 pl-5 text-sm text-[#353B36]">
                    {briefing.preparationPriorities.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ) : (
            <p className="text-sm text-[#484F49]">
              Click "Refresh briefing" to generate a concise summary from your saved data.
            </p>
          )}
        </div>
      </section>

      {/* Main 2-Column Workspace Grid */}
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* C. Important Announcements */}
        <section className="space-y-4 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6 lg:col-span-7">
          <div className="flex items-center justify-between gap-3 border-b border-[#E7E3D7] pb-3">
            <h2 className="font-serif text-xl font-medium text-[#181C19]">
              Important Announcements
            </h2>
            <button
              type="button"
              onClick={() => onNavigatePage('notices')}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#2F452D] hover:underline"
            >
              <span>View all notices</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          {importantNotices.length === 0 ? (
            <div className="space-y-3 py-8 text-center">
              <p className="text-sm text-[#484F49]">
                No notices uploaded yet. Upload a circular, PDF, or screenshot to extract key
                deadlines and instructions.
              </p>
              <button
                type="button"
                onClick={onOpenUploadNotice}
                className="rounded-lg bg-[#F36F61] px-4 py-2 text-xs font-semibold text-white hover:bg-[#E25B4D]"
              >
                Upload First Notice
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[#E7E3D7]">
              {importantNotices.map((notice) => (
                <button
                  key={notice.id}
                  type="button"
                  onClick={() => onSelectNotice(notice.id)}
                  className="block w-full py-4 text-left transition-colors hover:bg-[#F5F3EB]/50 first:pt-1 last:pb-1"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#666D66]">
                    <span>
                      {notice.category} · Priority:{' '}
                      {!notice.priority || notice.priority === 'unknown'
                        ? 'Not specified'
                        : notice.priority}
                      {notice.isPinned ? ' · Pinned' : ''}
                    </span>
                    <span className="tabular-nums">
                      {notice.primaryDeadline
                        ? `Deadline ${notice.primaryDeadline}`
                        : 'Deadline: Not specified'}
                    </span>
                  </div>
                  <h3 className="mt-1 font-serif text-lg font-medium text-[#181C19]">
                    {notice.title}
                  </h3>
                  <p className="mt-1 line-clamp-2 text-sm text-[#484F49]">
                    {!notice.shortSummary || notice.shortSummary === 'unknown'
                      ? 'Not specified'
                      : notice.shortSummary}
                  </p>
                  <p className="mt-1.5 text-xs font-medium text-[#5D7559]">
                    {notice.acknowledged ? 'Acknowledged' : 'Unacknowledged'}
                  </p>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* D. Upcoming Tasks */}
        <section className="space-y-4 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6 lg:col-span-5">
          <div className="flex items-center justify-between gap-3 border-b border-[#E7E3D7] pb-3">
            <h2 className="font-serif text-xl font-medium text-[#181C19]">Upcoming Tasks</h2>
            <button
              type="button"
              onClick={() => onNavigatePage('tasks')}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#2F452D] hover:underline"
            >
              <span>Manage tasks</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="grid grid-cols-4 gap-2 text-center text-xs tabular-nums">
            <div className="rounded-lg border border-[#E7E3D7] bg-[#F5F3EB]/60 p-2.5">
              <p className="font-semibold text-[#181C19]">{todayTasks.length}</p>
              <p className="text-[#666D66]">Today</p>
            </div>
            <div className="rounded-lg border border-[#E7E3D7] bg-[#F5F3EB]/60 p-2.5">
              <p className="font-semibold text-[#181C19]">{upcomingTasks.length}</p>
              <p className="text-[#666D66]">Upcoming</p>
            </div>
            <div className="rounded-lg border border-[#E7E3D7] bg-[#FDF1EF] p-2.5">
              <p className="font-semibold text-[#8A2920]">{overdueTasks.length}</p>
              <p className="text-[#8A2920]">Overdue</p>
            </div>
            <div className="rounded-lg border border-[#E7E3D7] bg-[#E5EBE3]/60 p-2.5">
              <p className="font-semibold text-[#2F452D]">{completedTasks.length}</p>
              <p className="text-[#2F452D]">Done</p>
            </div>
          </div>

          {openTasks.length === 0 ? (
            <div className="py-8 text-center">
              <p className="text-sm text-[#484F49]">
                No open tasks right now. Create one manually or extract tasks from a notice.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-[#E7E3D7]">
              {openTasks.slice(0, 6).map((task) => {
                const isOverdue = Boolean(task.dueDate && task.dueDate < todayStr);
                return (
                  <li key={task.id} className="flex items-start gap-3 py-3 first:pt-1 last:pb-1">
                    <button
                      type="button"
                      onClick={() => onToggleTaskComplete(task.id, !task.completed)}
                      aria-label={`Mark ${task.title} complete`}
                      className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border border-[#A7A395] hover:border-[#5D7559]"
                    >
                      {task.completed && <Check className="h-3 w-3" aria-hidden="true" />}
                    </button>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-[#181C19]">{task.title}</p>
                      <p className="mt-0.5 text-xs text-[#666D66] tabular-nums">
                        {task.dueDate
                          ? isOverdue
                            ? `Overdue · ${task.dueDate}`
                            : `Due ${task.dueDate}`
                          : 'Deadline: Not specified'}
                        {` · ${!task.priority || task.priority === 'unknown' ? 'Not specified' : task.priority}`}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      {/* Bottom 2-Column Row: E. Academic Snapshot + F. Mate Insights */}
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* E. Academic Performance Snapshot */}
        <section className="space-y-4 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6 lg:col-span-6">
          <div className="flex items-center justify-between gap-3 border-b border-[#E7E3D7] pb-3">
            <h2 className="font-serif text-xl font-medium text-[#181C19]">
              Academic Performance Snapshot
            </h2>
            <button
              type="button"
              onClick={() => onNavigatePage('progress')}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#2F452D] hover:underline"
            >
              <span>Full analytics</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <div>
              <p className="text-xs text-[#666D66]">Current CGPA</p>
              <p className="mt-1 font-serif text-2xl font-medium text-[#181C19] tabular-nums">
                {profile.currentCgpa || '—'}
              </p>
            </div>
            <div>
              <p className="text-xs text-[#666D66]">Target CGPA</p>
              <p className="mt-1 font-serif text-2xl font-medium text-[#181C19] tabular-nums">
                {profile.targetCgpa || '—'}
              </p>
            </div>
            <div>
              <p className="text-xs text-[#666D66]">Recorded Semesters</p>
              <p className="mt-1 font-serif text-2xl font-medium text-[#181C19] tabular-nums">
                {semesters.length}
              </p>
            </div>
          </div>

          {semesterTrendData.length >= 2 ? (
            <div className="h-44 pt-2">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={semesterTrendData}>
                  <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#666D66' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#666D66' }} width={32} />
                  <Tooltip />
                  <Line
                    type="monotone"
                    dataKey="gpa"
                    stroke="#5D7559"
                    strokeWidth={2}
                    dot={{ r: 3, fill: '#F36F61' }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="rounded-lg border border-[#E7E3D7] bg-[#F5F3EB]/60 p-3.5 text-xs text-[#484F49]">
              Add at least two semesters with GPA scores to visualize your GPA progression chart.
            </p>
          )}

          <div className="grid grid-cols-1 gap-3 border-t border-[#E7E3D7] pt-3 text-xs sm:grid-cols-2">
            <div>
              <p className="font-semibold text-[#2F452D]">Strongest subjects</p>
              <p className="mt-1 text-[#484F49]">
                {strongSubjects.length > 0
                  ? strongSubjects.map((s) => s.subjectName).slice(0, 3).join(', ')
                  : profile.strongestSubjects.length > 0
                    ? profile.strongestSubjects.join(', ')
                    : 'Not recorded yet'}
              </p>
            </div>
            <div>
              <p className="font-semibold text-[#8A2920]">Needs attention</p>
              <p className="mt-1 text-[#484F49]">
                {attentionSubjects.length > 0
                  ? attentionSubjects.map((s) => s.subjectName).slice(0, 3).join(', ')
                  : profile.weakestSubjects.length > 0
                    ? profile.weakestSubjects.join(', ')
                    : 'None flagged'}
              </p>
            </div>
          </div>
        </section>

        {/* F. Mate Insights */}
        <section className="space-y-4 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6 lg:col-span-6">
          <div className="flex items-center justify-between gap-3 border-b border-[#E7E3D7] pb-3">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-serif text-xl font-medium text-[#181C19]">Mate Insights</h2>
              {(demoMode || briefing?.isRuleBasedDemo) && (
                <span className="text-[11px] text-[#5D7559]">· Rule-based demo</span>
              )}
            </div>
            <button
              type="button"
              onClick={() => onNavigatePage('mate')}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#2F452D] hover:underline"
            >
              <span>Ask Mate</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          {!briefing || briefing.insights.length === 0 ? (
            <div className="py-8 text-center text-sm text-[#484F49]">
              Mate will surface evidence-based observations once you save notices, tasks, or
              academic records.
            </div>
          ) : (
            <div className="space-y-3">
              {briefing.insights.map((insight, idx) => (
                <div
                  key={idx}
                  className="rounded-lg border border-[#E7E3D7] bg-[#F5F3EB]/50 p-4 space-y-1"
                >
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#5D7559]" aria-hidden="true" />
                    <p className="text-sm font-semibold text-[#181C19]">{insight.title}</p>
                  </div>
                  <p className="text-sm text-[#353B36]">{insight.observation}</p>
                  <p className="text-xs text-[#666D66]">Basis: {insight.evidenceBasis}</p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
