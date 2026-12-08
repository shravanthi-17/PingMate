import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  Edit3,
  Pin,
  Plus,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiRequest } from '../lib/apiClient';
import {
  NOTICE_CATEGORIES,
  type NoticeCategory,
  type PriorityLevel,
  type SavedNotice,
  type StudentTask,
} from '../types/pingmate';
import { resolveActionDueDate } from '../lib/taskDateMapping';
import { PrivateFileViewer } from './PrivateFileViewer';
import { NoticeMateVoicePanel } from './NoticeMateVoicePanel';

function displayOrNotSpecified(val?: string | null): string {
  if (!val) return 'Not specified';
  const trimmed = val.trim();
  if (!trimmed || trimmed.toLowerCase() === 'unknown') return 'Not specified';
  return trimmed;
}

interface NoticesPageProps {
  demoMode?: boolean;
  notices: SavedNotice[];
  selectedNoticeId: number | null;
  onSelectNotice: (id: number | null) => void;
  onOpenUpload: () => void;
  onNoticeUpdated: (updated: SavedNotice) => void;
  onNoticeDeleted: (id: number) => void;
  onTaskCreated: (task: StudentTask) => void;
  onRefreshNotices?: () => Promise<void>;
  onOpenCommunicationsPage?: () => void;
}

export function NoticesPage({
  demoMode = false,
  notices,
  selectedNoticeId,
  onSelectNotice,
  onOpenUpload,
  onNoticeUpdated,
  onNoticeDeleted,
  onTaskCreated,
  onRefreshNotices,
  onOpenCommunicationsPage,
}: NoticesPageProps) {
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  const [showArchived, setShowArchived] = useState(false);

  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editCategory, setEditCategory] = useState<NoticeCategory>('General announcements');
  const [editPriority, setEditPriority] = useState<PriorityLevel>('Medium');
  const [editSummary, setEditSummary] = useState('');
  const [editExplanation, setEditExplanation] = useState('');
  const [editCourse, setEditCourse] = useState('');
  const [editAudience, setEditAudience] = useState('');
  const [editDeadline, setEditDeadline] = useState('');
  const [editDates, setEditDates] = useState<SavedNotice['importantDatesJson']>([]);
  const [editInstructions, setEditInstructions] = useState<SavedNotice['instructionsJson']>([]);
  const [editActions, setEditActions] = useState<SavedNotice['requiredActionsJson']>([]);

  const [creatingTask, setCreatingTask] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskDate, setNewTaskDate] = useState('');
  const [busyAction, setBusyAction] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const safeNotices = Array.isArray(notices) ? notices.filter(Boolean) : [];
  const selectedNotice = safeNotices.find((n) => n.id === selectedNoticeId) ?? null;

  useEffect(() => {
    setEditing(false);
    setCreatingTask(false);
    setActionMsg(null);
    setActionError(null);
    if (selectedNotice) {
      setEditTitle(selectedNotice.title || '');
      setEditCategory(selectedNotice.category || 'General announcements');
      setEditPriority(selectedNotice.priority || 'unknown');
      setEditSummary(selectedNotice.shortSummary || '');
      setEditExplanation(selectedNotice.simplifiedExplanation || '');
      setEditCourse(
        selectedNotice.subjectOrCourse === 'unknown' ? '' : selectedNotice.subjectOrCourse || '',
      );
      setEditAudience(
        selectedNotice.targetAudience === 'unknown' ? '' : selectedNotice.targetAudience || '',
      );
      setEditDeadline(selectedNotice.primaryDeadline || '');
      setEditDates(
        Array.isArray(selectedNotice.importantDatesJson) ? selectedNotice.importantDatesJson : [],
      );
      setEditInstructions(
        Array.isArray(selectedNotice.instructionsJson) ? selectedNotice.instructionsJson : [],
      );
      setEditActions(
        Array.isArray(selectedNotice.requiredActionsJson)
          ? selectedNotice.requiredActionsJson
          : [],
      );
      const actions = Array.isArray(selectedNotice.requiredActionsJson)
        ? selectedNotice.requiredActionsJson
        : [];
      const dates = Array.isArray(selectedNotice.importantDatesJson)
        ? selectedNotice.importantDatesJson
        : [];
      setNewTaskTitle(actions[0]?.text || `Follow up: ${selectedNotice.title}`);
      setNewTaskDate(
        actions[0]
          ? resolveActionDueDate(actions[0], dates)
          : dates.length <= 1
            ? selectedNotice.primaryDeadline || ''
            : '',
      );
      void apiRequest(`/api/notices/${selectedNotice.id}/view`, { method: 'POST' }).catch(() => {});
    }
  }, [selectedNoticeId, selectedNotice?.updatedAt]);

  const filteredNotices = safeNotices.filter((n) => {
    if (n.isArchived !== showArchived) return false;
    if (categoryFilter !== 'all' && n.category !== categoryFilter) return false;
    if (priorityFilter !== 'all' && n.priority !== priorityFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const hay = `${n.title} ${n.shortSummary} ${n.subjectOrCourse} ${n.category}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const handleToggleAcknowledge = async (notice: SavedNotice) => {
    setBusyAction(true);
    setActionMsg(null);
    setActionError(null);
    try {
      const res = await apiRequest<{ notice: SavedNotice }>(
        `/api/notices/${notice.id}/acknowledge`,
        {
          method: 'POST',
          body: { acknowledged: !notice.acknowledged },
        },
      );
      if (!res?.notice) throw new Error('Unexpected server response.');
      onNoticeUpdated(res.notice);
      setActionMsg(
        res.notice.acknowledged
          ? 'Notice acknowledged. Related tasks remain independent.'
          : 'Notice marked as unacknowledged.',
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to update acknowledgement.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleTogglePin = async (notice: SavedNotice) => {
    setBusyAction(true);
    setActionError(null);
    try {
      const res = await apiRequest<{ notice: SavedNotice }>(`/api/notices/${notice.id}`, {
        method: 'PATCH',
        body: { isPinned: !notice.isPinned },
      });
      if (!res?.notice) throw new Error('Unexpected server response.');
      onNoticeUpdated(res.notice);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to update pin state.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleToggleArchive = async (notice: SavedNotice) => {
    setBusyAction(true);
    setActionError(null);
    try {
      const res = await apiRequest<{ notice: SavedNotice }>(`/api/notices/${notice.id}`, {
        method: 'PATCH',
        body: { isArchived: !notice.isArchived },
      });
      if (!res?.notice) throw new Error('Unexpected server response.');
      onNoticeUpdated(res.notice);
      onSelectNotice(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to update archive state.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!selectedNotice || !editTitle.trim()) return;
    setBusyAction(true);
    setActionError(null);
    try {
      const res = await apiRequest<{ notice: SavedNotice }>(
        `/api/notices/${selectedNotice.id}`,
        {
          method: 'PATCH',
          body: {
            title: editTitle.trim(),
            category: editCategory,
            priority: editPriority,
            shortSummary: editSummary.trim(),
            simplifiedExplanation: editExplanation.trim(),
            subjectOrCourse: editCourse.trim() || 'unknown',
            targetAudience: editAudience.trim() || 'unknown',
            primaryDeadline: editDeadline.trim(),
            importantDatesJson: editDates.filter(
              (d) => d.dateText.trim() || d.isoDateOrEmpty.trim(),
            ),
            instructionsJson: editInstructions.filter((i) => i.text.trim().length > 0),
            requiredActionsJson: editActions.filter((a) => a.text.trim().length > 0),
          },
        },
      );
      if (!res?.notice) throw new Error('Unexpected server response.');
      onNoticeUpdated(res.notice);
      setEditing(false);
      setActionMsg('Notice details updated.');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to save notice edits.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleDelete = async (id: number) => {
    setBusyAction(true);
    setActionError(null);
    try {
      await apiRequest(`/api/notices/${id}`, { method: 'DELETE' });
      onNoticeDeleted(id);
      if (selectedNoticeId === id) {
        onSelectNotice(null);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to delete notice.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleCreateTask = async () => {
    if (!selectedNotice || !newTaskTitle.trim()) return;
    setBusyAction(true);
    setActionError(null);
    try {
      const res = await apiRequest<{ task: StudentTask }>('/api/tasks', {
        method: 'POST',
        body: {
          noticeId: selectedNotice.id,
          title: newTaskTitle.trim(),
          description: selectedNotice.shortSummary || '',
          category: selectedNotice.category,
          priority: selectedNotice.priority === 'unknown' ? 'Medium' : selectedNotice.priority,
          dueDate: newTaskDate.trim(),
          sourceType: 'ai_extracted',
        },
      });
      if (!res?.task) throw new Error('Unexpected server response.');
      onTaskCreated(res.task);
      setCreatingTask(false);
      setActionMsg(`Task "${res.task.title}" created and linked to this notice.`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to create task.');
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#DCD8CA] pb-5">
        <div className="space-y-1">
          <h1 className="font-serif text-3xl font-medium text-[#181C19]">Notices & Circulars</h1>
          <p className="text-sm text-[#484F49]">
            Private to your account · Review extractions, acknowledge updates, and keep originals handy
          </p>
        </div>

        <button
          type="button"
          onClick={onOpenUpload}
          className="inline-flex items-center gap-2 rounded-lg bg-[#F36F61] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#E25B4D]"
        >
          <Upload className="h-4 w-4" aria-hidden="true" />
          <span>Add / Upload Notice</span>
        </button>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[220px] flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#666D66]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search your notices..."
            className="w-full rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] py-2 pr-3 pl-9 text-sm text-[#181C19] focus:border-[#879B83] focus:outline-none"
          />
        </div>

        <select
          aria-label="Filter by category"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm text-[#181C19]"
        >
          <option value="all">All categories</option>
          {NOTICE_CATEGORIES.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by priority"
          value={priorityFilter}
          onChange={(e) => setPriorityFilter(e.target.value)}
          className="rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm text-[#181C19]"
        >
          <option value="all">All priorities</option>
          <option value="High">High</option>
          <option value="Medium">Medium</option>
          <option value="Low">Low</option>
          <option value="unknown">Not specified</option>
        </select>

        <div className="inline-flex rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] p-1 text-xs">
          <button
            type="button"
            onClick={() => setShowArchived(false)}
            className={`rounded-md px-3 py-1.5 font-medium ${
              !showArchived ? 'bg-[#E5EBE3] text-[#181C19]' : 'text-[#484F49]'
            }`}
          >
            Active
          </button>
          <button
            type="button"
            onClick={() => setShowArchived(true)}
            className={`rounded-md px-3 py-1.5 font-medium ${
              showArchived ? 'bg-[#E5EBE3] text-[#181C19]' : 'text-[#484F49]'
            }`}
          >
            Archived
          </button>
        </div>
      </div>

      {safeNotices.length === 0 ? (
        <div className="rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] px-6 py-16 text-center">
          <h2 className="font-serif text-2xl font-medium text-[#181C19]">
            No notices uploaded yet
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-[#484F49]">
            Upload a circular PDF, screenshot, or pasted announcement to extract deadlines,
            instructions, and tasks privately.
          </p>
          <button
            type="button"
            onClick={onOpenUpload}
            className="mt-6 inline-flex items-center gap-2 rounded-lg bg-[#F36F61] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#E25B4D]"
          >
            <Upload className="h-4 w-4" aria-hidden="true" />
            <span>Upload Your First Notice</span>
          </button>
        </div>
      ) : filteredNotices.length === 0 ? (
        <div className="rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-12 text-center text-sm text-[#484F49]">
          No notices match your current search or filter selection.
        </div>
      ) : (
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
          {/* Feed */}
          <div className="space-y-3 lg:col-span-5">
            {filteredNotices.map((notice) => {
              const isSelected = selectedNotice?.id === notice.id;
              return (
                <button
                  key={notice.id}
                  type="button"
                  onClick={() => onSelectNotice(notice.id)}
                  className={`block w-full rounded-xl border p-4 text-left transition-colors ${
                    isSelected
                      ? 'border-[#879B83] bg-[#E5EBE3]/45'
                      : 'border-[#DCD8CA] bg-[#FCFBF7] hover:bg-[#F5F3EB]/70'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#666D66]">
                    <span>
                      {notice.category} · {displayOrNotSpecified(notice.priority)}
                      {notice.isPinned ? ' · Pinned' : ''}
                    </span>
                    <span className="tabular-nums">{notice.createdAt.slice(0, 10)}</span>
                  </div>
                  <h3 className="mt-1 font-serif text-lg font-medium text-[#181C19]">
                    {notice.title}
                  </h3>
                  <p className="mt-1 line-clamp-2 text-xs text-[#484F49]">
                    {displayOrNotSpecified(notice.shortSummary)}
                  </p>
                  <div className="mt-2 flex items-center justify-between text-xs">
                    <span className="text-[#5D7559]">
                      {notice.acknowledged ? 'Acknowledged' : 'Unacknowledged'}
                    </span>
                    <span className="text-[#484F49] tabular-nums">
                      Deadline: {notice.primaryDeadline || 'Not specified'}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Detail & Original Viewer */}
          <div className="lg:col-span-7">
            {selectedNotice ? (
              <div className="space-y-6 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6">
                {actionError && (
                  <div
                    role="alert"
                    className="flex items-center gap-2 rounded-lg border border-[#E2ABA4] bg-[#FDF1EF] p-3 text-xs text-[#6B1F17]"
                  >
                    <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{actionError}</span>
                  </div>
                )}

                {actionMsg && (
                  <div className="rounded-lg border border-[#C8D4C5] bg-[#E5EBE3]/70 p-3 text-xs text-[#2F452D]">
                    {actionMsg}
                  </div>
                )}

                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#E7E3D7] pb-4">
                  <div className="space-y-1">
                    <p className="text-xs text-[#666D66]">
                      {selectedNotice.category} · Priority:{' '}
                      {displayOrNotSpecified(selectedNotice.priority)} · Course:{' '}
                      {displayOrNotSpecified(selectedNotice.subjectOrCourse)}
                    </p>
                    <h2 className="font-serif text-2xl font-medium text-[#181C19]">
                      {selectedNotice.title}
                    </h2>
                    <p className="text-xs text-[#666D66] tabular-nums">
                      Uploaded {selectedNotice.createdAt.slice(0, 10)} · Deadline:{' '}
                      {selectedNotice.primaryDeadline || 'Not specified'} · Audience:{' '}
                      {displayOrNotSpecified(selectedNotice.targetAudience)}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => handleTogglePin(selectedNotice)}
                      aria-label={selectedNotice.isPinned ? 'Unpin notice' : 'Pin notice'}
                      className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                        selectedNotice.isPinned
                          ? 'border-[#879B83] bg-[#E5EBE3] text-[#181C19]'
                          : 'border-[#DCD8CA] text-[#484F49]'
                      }`}
                    >
                      <Pin className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditing(!editing)}
                      aria-label="Edit notice"
                      className="rounded-lg border border-[#DCD8CA] px-2.5 py-1.5 text-xs font-medium text-[#484F49] hover:text-[#181C19]"
                    >
                      <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => handleToggleArchive(selectedNotice)}
                      aria-label={selectedNotice.isArchived ? 'Restore notice' : 'Archive notice'}
                      className="rounded-lg border border-[#DCD8CA] px-2.5 py-1.5 text-xs font-medium text-[#484F49] hover:text-[#181C19]"
                    >
                      <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => handleDelete(selectedNotice.id)}
                      aria-label="Delete notice"
                      className="rounded-lg border border-[#DCD8CA] px-2.5 py-1.5 text-xs font-medium text-[#7A352E] hover:bg-[#FDF1EF]"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {editing ? (
                  <div className="space-y-3 rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 p-4">
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-[#181C19]">Title</label>
                      <input
                        type="text"
                        value={editTitle}
                        onChange={(e) => setEditTitle(e.target.value)}
                        className="w-full rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm"
                      />
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <select
                        value={editCategory}
                        onChange={(e) => setEditCategory(e.target.value as NoticeCategory)}
                        className="rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm"
                      >
                        {NOTICE_CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                      <select
                        value={editPriority}
                        onChange={(e) => setEditPriority(e.target.value as PriorityLevel)}
                        className="rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm"
                      >
                        <option value="High">High</option>
                        <option value="Medium">Medium</option>
                        <option value="Low">Low</option>
                        <option value="unknown">Not specified</option>
                      </select>
                      <input
                        type="date"
                        value={editDeadline}
                        onChange={(e) => setEditDeadline(e.target.value)}
                        className="rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm tabular-nums"
                      />
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <input
                        type="text"
                        value={editCourse}
                        onChange={(e) => setEditCourse(e.target.value)}
                        placeholder="Course / Subject (optional)"
                        className="rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm"
                      />
                      <input
                        type="text"
                        value={editAudience}
                        onChange={(e) => setEditAudience(e.target.value)}
                        placeholder="Target audience (optional)"
                        className="rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-[#181C19]">Summary / Description</label>
                      <textarea
                        rows={2}
                        value={editSummary}
                        onChange={(e) => setEditSummary(e.target.value)}
                        className="w-full rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-[#181C19]">Simplified Explanation</label>
                      <textarea
                        rows={2}
                        value={editExplanation}
                        onChange={(e) => setEditExplanation(e.target.value)}
                        className="w-full rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm"
                      />
                    </div>
                    <div className="space-y-2 rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] p-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-[#181C19]">
                          Important Dates ({editDates.length})
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setEditDates([
                              ...editDates,
                              {
                                id: `edate-${Date.now()}`,
                                label: 'Important date',
                                dateText: '',
                                isoDateOrEmpty: '',
                                isExplicitlyStated: true,
                                verbatimQuote: '',
                              },
                            ])
                          }
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#2F452D]"
                        >
                          <Plus className="h-3 w-3" aria-hidden="true" />
                          <span>Add date</span>
                        </button>
                      </div>
                      {editDates.map((d, idx) => (
                        <div key={d.id} className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                          <input
                            type="text"
                            value={d.label}
                            placeholder="Label"
                            onChange={(e) => {
                              const next = [...editDates];
                              next[idx] = { ...d, label: e.target.value };
                              setEditDates(next);
                            }}
                            className="rounded border border-[#DCD8CA] px-2 py-1 text-xs"
                          />
                          <input
                            type="text"
                            value={d.dateText}
                            placeholder="Date text"
                            onChange={(e) => {
                              const next = [...editDates];
                              next[idx] = { ...d, dateText: e.target.value };
                              setEditDates(next);
                            }}
                            className="rounded border border-[#DCD8CA] px-2 py-1 text-xs"
                          />
                          <div className="flex items-center gap-1">
                            <input
                              type="date"
                              value={d.isoDateOrEmpty || ''}
                              onChange={(e) => {
                                const next = [...editDates];
                                next[idx] = {
                                  ...d,
                                  isoDateOrEmpty: e.target.value,
                                  dateText: d.dateText || e.target.value,
                                };
                                setEditDates(next);
                              }}
                              className="flex-1 rounded border border-[#DCD8CA] px-2 py-1 text-xs tabular-nums"
                            />
                            <button
                              type="button"
                              onClick={() => setEditDates(editDates.filter((item) => item.id !== d.id))}
                              aria-label="Remove edited date"
                              className="text-[#7A352E]"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                    <div className="space-y-2 rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] p-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-[#181C19]">
                          Instructions ({editInstructions.length})
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setEditInstructions([
                              ...editInstructions,
                              { id: `einst-${Date.now()}`, text: '', source: 'explicit' },
                            ])
                          }
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#2F452D]"
                        >
                          <Plus className="h-3 w-3" aria-hidden="true" />
                          <span>Add instruction</span>
                        </button>
                      </div>
                      {editInstructions.map((inst, idx) => (
                        <div key={inst.id} className="flex items-center gap-2">
                          <input
                            type="text"
                            value={inst.text}
                            onChange={(e) => {
                              const next = [...editInstructions];
                              next[idx] = { ...inst, text: e.target.value };
                              setEditInstructions(next);
                            }}
                            className="flex-1 rounded border border-[#DCD8CA] px-2 py-1 text-xs"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setEditInstructions(editInstructions.filter((i) => i.id !== inst.id))
                            }
                            aria-label="Remove edited instruction"
                            className="text-[#7A352E]"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                    <div className="space-y-2 rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] p-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-[#181C19]">
                          Required Actions ({editActions.length})
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setEditActions([
                              ...editActions,
                              { id: `eact-${Date.now()}`, text: '', source: 'explicit' },
                            ])
                          }
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#2F452D]"
                        >
                          <Plus className="h-3 w-3" aria-hidden="true" />
                          <span>Add action</span>
                        </button>
                      </div>
                      {editActions.map((act, idx) => (
                        <div key={act.id} className="flex items-center gap-2">
                          <input
                            type="text"
                            value={act.text}
                            onChange={(e) => {
                              const next = [...editActions];
                              next[idx] = { ...act, text: e.target.value };
                              setEditActions(next);
                            }}
                            className="flex-1 rounded border border-[#DCD8CA] px-2 py-1 text-xs"
                          />
                          <button
                            type="button"
                            onClick={() => setEditActions(editActions.filter((a) => a.id !== act.id))}
                            aria-label="Remove edited action"
                            className="text-[#7A352E]"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditing(false)}
                        className="rounded-lg border border-[#DCD8CA] px-3 py-1.5 text-xs font-medium"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSaveEdit()}
                        className="rounded-lg bg-[#F36F61] px-4 py-1.5 text-xs font-semibold text-white"
                      >
                        Save Edits
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div>
                      <p className="text-xs font-semibold text-[#5D7559]">Simplified Explanation</p>
                      <p className="mt-1 text-sm leading-relaxed text-[#181C19]">
                        {displayOrNotSpecified(selectedNotice.simplifiedExplanation)}
                      </p>
                    </div>

                    <div>
                      <p className="text-xs font-semibold text-[#666D66]">
                        {selectedNotice.extractionNotes?.includes('Manual')
                          ? 'Notice Description'
                          : demoMode || selectedNotice.extractionNotes?.includes('Rule-based')
                            ? 'Summary (Rule-based demo / Student edit)'
                            : 'Summary'}
                      </p>
                      <p className="mt-1 text-sm leading-relaxed text-[#353B36]">
                        {displayOrNotSpecified(selectedNotice.shortSummary)}
                      </p>
                    </div>

                    {selectedNotice.priorityExplanation && (
                      <div>
                        <p className="text-xs font-semibold text-[#666D66]">
                          {selectedNotice.priorityExplanation.startsWith('Rule-based') || demoMode
                            ? 'Priority Reasoning (Rule-based demo)'
                            : selectedNotice.priorityExplanation.startsWith('Manually')
                              ? 'Priority Notes (Student entry)'
                              : 'Priority Reasoning (AI assessment)'}
                        </p>
                        <p className="mt-1 text-sm leading-relaxed text-[#353B36]">
                          {selectedNotice.priorityExplanation}
                        </p>
                      </div>
                    )}

                    <div>
                      <p className="text-xs font-semibold text-[#666D66]">Extracted Dates</p>
                      {(selectedNotice.importantDatesJson ?? []).length > 0 ? (
                        <ul className="mt-1.5 space-y-1 text-sm text-[#181C19]">
                          {selectedNotice.importantDatesJson.map((d) => (
                            <li key={d.id} className="tabular-nums">
                              {d.label}: <span className="font-medium">{d.dateText}</span>
                              {d.isoDateOrEmpty ? ` (${d.isoDateOrEmpty})` : ''}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-1 text-sm text-[#666D66]">Not specified</p>
                      )}
                    </div>

                    <div>
                      <p className="text-xs font-semibold text-[#666D66]">Required Actions</p>
                      {(selectedNotice.requiredActionsJson ?? []).length > 0 ? (
                        <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm text-[#353B36]">
                          {selectedNotice.requiredActionsJson.map((a) => (
                            <li key={a.id}>{a.text}</li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-1 text-sm text-[#666D66]">Not specified</p>
                      )}
                    </div>

                    <div>
                      <p className="text-xs font-semibold text-[#666D66]">Instructions</p>
                      {(selectedNotice.instructionsJson ?? []).length > 0 ? (
                        <ol className="mt-1.5 list-decimal space-y-1 pl-5 text-sm text-[#353B36]">
                          {selectedNotice.instructionsJson.map((i) => (
                            <li key={i.id}>{i.text}</li>
                          ))}
                        </ol>
                      ) : (
                        <p className="mt-1 text-sm text-[#666D66]">Not specified</p>
                      )}
                    </div>
                  </div>
                )}

                {/* Acknowledgement & Create Task Controls */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#E7E3D7] pt-4">
                  <div className="space-y-0.5">
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => handleToggleAcknowledge(selectedNotice)}
                      className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
                        selectedNotice.acknowledged
                          ? 'border border-[#879B83] bg-[#E5EBE3] text-[#2F452D]'
                          : 'bg-[#879B83] text-white hover:bg-[#758A71]'
                      }`}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {selectedNotice.acknowledged ? 'Acknowledged' : 'Mark as Acknowledged'}
                      </span>
                    </button>
                    {selectedNotice.acknowledged && selectedNotice.acknowledgedAt && (
                      <p className="text-xs text-[#666D66] tabular-nums">
                        Acknowledged {selectedNotice.acknowledgedAt.slice(0, 16).replace('T', ' ')}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => setCreatingTask(!creatingTask)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#F36F61] px-4 py-2 text-xs font-semibold text-white hover:bg-[#E25B4D]"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Create Task from Notice</span>
                  </button>
                </div>

                {creatingTask && (
                  <div className="space-y-3 rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 p-4">
                    <p className="text-xs font-semibold text-[#181C19]">New Task from Notice</p>
                    <input
                      type="text"
                      value={newTaskTitle}
                      onChange={(e) => setNewTaskTitle(e.target.value)}
                      placeholder="Task title"
                      className="w-full rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm"
                    />
                    <div className="flex flex-wrap items-center gap-3">
                      <input
                        type="date"
                        value={newTaskDate}
                        onChange={(e) => setNewTaskDate(e.target.value)}
                        className="rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm tabular-nums"
                      />
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={handleCreateTask}
                        className="rounded-lg bg-[#F36F61] px-4 py-2 text-xs font-semibold text-white"
                      >
                        Save Task
                      </button>
                    </div>
                  </div>
                )}

                <NoticeMateVoicePanel
                  demoMode={demoMode}
                  notice={selectedNotice}
                  onNoticeAcknowledged={async () => {
                    if (onRefreshNotices) {
                      await onRefreshNotices();
                    }
                  }}
                  onOpenCommunicationsPage={() => {
                    if (onOpenCommunicationsPage) {
                      onOpenCommunicationsPage();
                    }
                  }}
                />

                {/* Original Document Viewer */}
                <div className="border-t border-[#E7E3D7] pt-5">
                  <h3 className="mb-3 font-serif text-lg font-medium text-[#181C19]">
                    Original Document
                  </h3>
                  {selectedNotice.documentId ? (
                    <PrivateFileViewer
                      documentId={selectedNotice.documentId}
                      title={selectedNotice.title}
                    />
                  ) : selectedNotice.rawText ? (
                    <div className="max-h-72 overflow-y-auto rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 p-4 text-sm whitespace-pre-wrap text-[#181C19]">
                      {selectedNotice.rawText}
                    </div>
                  ) : (
                    <p className="text-xs text-[#666D66]">No source attachment stored.</p>
                  )}
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-12 text-center text-sm text-[#484F49]">
                Select a notice from the list to inspect extracted details, acknowledge it, or view
                your original document.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
