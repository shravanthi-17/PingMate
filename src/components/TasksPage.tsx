import { useState, type FormEvent } from 'react';
import { AlertCircle, Calendar, Check, Edit3, Plus, Search, Trash2 } from 'lucide-react';
import { apiRequest } from '../lib/apiClient';
import {
  NOTICE_CATEGORIES,
  type NoticeCategory,
  type PriorityLevel,
  type StudentTask,
} from '../types/pingmate';

interface TasksPageProps {
  tasks: StudentTask[];
  onTaskCreated: (task: StudentTask) => void;
  onTaskUpdated: (task: StudentTask) => void;
  onTaskDeleted: (id: number) => void;
  onOpenNotice: (noticeId: number) => void;
}

type TaskBucket = 'all' | 'today' | 'upcoming' | 'overdue' | 'completed';

export function TasksPage({
  tasks,
  onTaskCreated,
  onTaskUpdated,
  onTaskDeleted,
  onOpenNotice,
}: TasksPageProps) {
  const [bucket, setBucket] = useState<TaskBucket>('all');
  const [search, setSearch] = useState('');
  const [priorityFilter, setPriorityFilter] = useState<string>('all');

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<NoticeCategory>('General announcements');
  const [priority, setPriority] = useState<PriorityLevel>('Medium');
  const [dueDate, setDueDate] = useState('');
  const [saving, setSaving] = useState(false);
  const [taskError, setTaskError] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editDueDate, setEditDueDate] = useState('');
  const [editPriority, setEditPriority] = useState<PriorityLevel>('Medium');

  const todayStr = new Date().toISOString().slice(0, 10);
  const safeTasks = Array.isArray(tasks) ? tasks.filter(Boolean) : [];

  const countByBucket = {
    all: safeTasks.length,
    today: safeTasks.filter((t) => !t.completed && t.dueDate === todayStr).length,
    upcoming: safeTasks.filter((t) => !t.completed && (!t.dueDate || t.dueDate > todayStr)).length,
    overdue: safeTasks.filter((t) => !t.completed && Boolean(t.dueDate && t.dueDate < todayStr)).length,
    completed: safeTasks.filter((t) => t.completed).length,
  };

  const filteredTasks = safeTasks.filter((t) => {
    if (bucket === 'today' && (t.completed || t.dueDate !== todayStr)) return false;
    if (bucket === 'upcoming' && (t.completed || (t.dueDate && t.dueDate <= todayStr))) return false;
    if (bucket === 'overdue' && (t.completed || !t.dueDate || t.dueDate >= todayStr)) return false;
    if (bucket === 'completed' && !t.completed) return false;
    if (priorityFilter !== 'all' && t.priority !== priorityFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const hay = `${t.title} ${t.description} ${t.category} ${t.noticeTitle ?? ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setSaving(true);
    setTaskError(null);
    try {
      const res = await apiRequest<{ task: StudentTask }>('/api/tasks', {
        method: 'POST',
        body: {
          title: title.trim(),
          description: description.trim(),
          category,
          priority,
          dueDate,
          sourceType: 'manual',
        },
      });
      if (!res?.task) throw new Error('Unexpected server response.');
      onTaskCreated(res.task);
      setTitle('');
      setDescription('');
      setDueDate('');
      setShowCreateForm(false);
    } catch (err) {
      setTaskError(err instanceof Error ? err.message : 'Unable to create task.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleComplete = async (task: StudentTask) => {
    setTaskError(null);
    try {
      const res = await apiRequest<{ task: StudentTask }>(`/api/tasks/${task.id}`, {
        method: 'PATCH',
        body: { completed: !task.completed },
      });
      if (!res?.task) throw new Error('Unexpected server response.');
      onTaskUpdated(res.task);
    } catch (err) {
      setTaskError(err instanceof Error ? err.message : 'Unable to update task.');
    }
  };

  const handleSaveEdit = async (id: number) => {
    if (!editTitle.trim()) return;
    setTaskError(null);
    try {
      const res = await apiRequest<{ task: StudentTask }>(`/api/tasks/${id}`, {
        method: 'PATCH',
        body: {
          title: editTitle.trim(),
          description: editDescription.trim(),
          dueDate: editDueDate.trim(),
          priority: editPriority,
        },
      });
      if (!res?.task) throw new Error('Unexpected server response.');
      onTaskUpdated(res.task);
      setEditingId(null);
    } catch (err) {
      setTaskError(err instanceof Error ? err.message : 'Unable to save task changes.');
    }
  };

  const handleDelete = async (id: number) => {
    setTaskError(null);
    try {
      await apiRequest(`/api/tasks/${id}`, { method: 'DELETE' });
      onTaskDeleted(id);
    } catch (err) {
      setTaskError(err instanceof Error ? err.message : 'Unable to delete task.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#DCD8CA] pb-5">
        <div className="space-y-1">
          <h1 className="font-serif text-3xl font-medium text-[#181C19]">My Tasks</h1>
          <p className="text-sm text-[#484F49]">
            Combine notice action items and your own academic reminders
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowCreateForm(!showCreateForm)}
          className="inline-flex items-center gap-2 rounded-lg bg-[#F36F61] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#E25B4D]"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>New Task</span>
        </button>
      </div>

      {taskError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-lg border border-[#E2ABA4] bg-[#FDF1EF] p-3.5 text-sm text-[#6B1F17]"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{taskError}</span>
        </div>
      )}

      {showCreateForm && (
        <form
          onSubmit={handleCreate}
          className="space-y-4 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6"
        >
          <h2 className="font-serif text-lg font-medium text-[#181C19]">Create Manual Task</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1 sm:col-span-2">
              <label className="text-xs font-medium text-[#181C19]">Task Title *</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Revise Calculus Module 3 problem set"
                className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2 text-sm"
              />
            </div>
            <div className="space-y-1 sm:col-span-2">
              <label className="text-xs font-medium text-[#181C19]">Description</label>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[#181C19]">Category</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as NoticeCategory)}
                className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm"
              >
                {NOTICE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-[#181C19]">Priority</label>
                <select
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as PriorityLevel)}
                  className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm"
                >
                  <option value="High">High</option>
                  <option value="Medium">Medium</option>
                  <option value="Low">Low</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-[#181C19]">Due Date</label>
                <input
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm tabular-nums"
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="rounded-lg border border-[#DCD8CA] px-4 py-2 text-xs font-medium"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !title.trim()}
              className="rounded-lg bg-[#F36F61] px-5 py-2 text-xs font-semibold text-white disabled:opacity-50"
            >
              Save Task
            </button>
          </div>
        </form>
      )}

      {/* Tabs + Search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Task buckets"
          className="inline-flex flex-wrap rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] p-1 text-xs"
        >
          {(
            [
              ['all', 'All'],
              ['today', 'Today'],
              ['upcoming', 'Upcoming'],
              ['overdue', 'Overdue'],
              ['completed', 'Completed'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={bucket === key}
              onClick={() => setBucket(key)}
              className={`rounded-md px-3 py-1.5 font-medium whitespace-nowrap tabular-nums ${
                bucket === key ? 'bg-[#E5EBE3] text-[#181C19]' : 'text-[#484F49]'
              }`}
            >
              {label} ({countByBucket[key]})
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#666D66]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search tasks..."
              className="rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] py-2 pr-3 pl-9 text-sm"
            />
          </div>
          <select
            aria-label="Filter priority"
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
            className="rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm"
          >
            <option value="all">All priorities</option>
            <option value="High">High</option>
            <option value="Medium">Medium</option>
            <option value="Low">Low</option>
          </select>
        </div>
      </div>

      {filteredTasks.length === 0 ? (
        <div className="rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] px-6 py-14 text-center">
          <p className="font-serif text-xl font-medium text-[#181C19]">
            {tasks.length === 0 ? 'No tasks created yet' : `No ${bucket} tasks found`}
          </p>
          <p className="mt-1.5 text-sm text-[#484F49]">
            Create a manual task above or upload a notice to extract verified action items.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredTasks.map((task) => {
            const isOverdue = !task.completed && Boolean(task.dueDate && task.dueDate < todayStr);
            const isEditing = editingId === task.id;

            return (
              <div
                key={task.id}
                className="rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-5"
              >
                {isEditing ? (
                  <div className="space-y-3">
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="w-full rounded-lg border border-[#DCD8CA] px-3 py-2 text-sm"
                    />
                    <textarea
                      rows={2}
                      value={editDescription}
                      onChange={(e) => setEditDescription(e.target.value)}
                      className="w-full rounded-lg border border-[#DCD8CA] px-3 py-2 text-sm"
                    />
                    <div className="flex flex-wrap items-center gap-3">
                      <input
                        type="date"
                        value={editDueDate}
                        onChange={(e) => setEditDueDate(e.target.value)}
                        className="rounded-lg border border-[#DCD8CA] px-3 py-1.5 text-sm tabular-nums"
                      />
                      <select
                        value={editPriority}
                        onChange={(e) => setEditPriority(e.target.value as PriorityLevel)}
                        className="rounded-lg border border-[#DCD8CA] px-3 py-1.5 text-sm"
                      >
                        <option value="High">High</option>
                        <option value="Medium">Medium</option>
                        <option value="Low">Low</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => handleSaveEdit(task.id)}
                        className="rounded-lg bg-[#F36F61] px-4 py-1.5 text-xs font-semibold text-white"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="rounded-lg border border-[#DCD8CA] px-3 py-1.5 text-xs"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex min-w-0 items-start gap-3.5">
                      <button
                        type="button"
                        onClick={() => handleToggleComplete(task)}
                        aria-label={task.completed ? 'Mark incomplete' : 'Mark complete'}
                        className={`mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded border ${
                          task.completed
                            ? 'border-[#5D7559] bg-[#879B83] text-white'
                            : 'border-[#A7A395] hover:border-[#5D7559]'
                        }`}
                      >
                        {task.completed && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                      </button>

                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-[#666D66]">
                          <span>{task.category}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            Priority:{' '}
                            {!task.priority || task.priority === 'unknown'
                              ? 'Not specified'
                              : task.priority}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={`inline-flex items-center gap-1 tabular-nums ${
                              isOverdue ? 'font-semibold text-[#8A2920]' : ''
                            }`}
                          >
                            <Calendar className="h-3 w-3" aria-hidden="true" />
                            {task.dueDate
                              ? isOverdue
                                ? `Overdue (${task.dueDate})`
                                : `Due ${task.dueDate}`
                              : 'Deadline: Not specified'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {task.noticeId || task.sourceType === 'ai_extracted'
                              ? 'From notice'
                              : 'Manual task'}
                          </span>
                        </div>

                        <h2
                          className={`font-serif text-lg font-medium ${
                            task.completed ? 'text-[#666D66] line-through' : 'text-[#181C19]'
                          }`}
                        >
                          {task.title}
                        </h2>

                        {task.description && (
                          <p className="text-sm text-[#484F49]">{task.description}</p>
                        )}

                        {task.noticeId && task.noticeTitle && (
                          <button
                            type="button"
                            onClick={() => onOpenNotice(task.noticeId!)}
                            className="text-xs font-medium text-[#2F452D] underline underline-offset-4"
                          >
                            Source notice: {task.noticeTitle}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(task.id);
                          setEditTitle(task.title);
                          setEditDescription(task.description);
                          setEditDueDate(task.dueDate);
                          setEditPriority(task.priority);
                        }}
                        aria-label="Edit task"
                        className="rounded-lg border border-[#DCD8CA] p-2 text-[#484F49] hover:text-[#181C19]"
                      >
                        <Edit3 className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(task.id)}
                        aria-label="Delete task"
                        className="rounded-lg border border-[#DCD8CA] p-2 text-[#7A352E] hover:bg-[#FDF1EF]"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
