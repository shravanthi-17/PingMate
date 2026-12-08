import { useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileText,
  Image as ImageIcon,
  Loader2,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ApiClientError, apiRequest } from '../lib/apiClient';
import {
  NOTICE_CATEGORIES,
  type ExtractedNoticeDraft,
  type NoticeCategory,
  type PriorityLevel,
  type SavedNotice,
} from '../types/pingmate';
import {
  buildTaskDraftsFromNotice,
  sanitizeIsoDateString,
  type GeneratedTaskDraft,
} from '../lib/taskDateMapping';
import { PrivateFileViewer } from './PrivateFileViewer';

interface NoticeUploadModalProps {
  demoMode?: boolean;
  onClose: () => void;
  onNoticeSaved: (notice: SavedNotice, createdTaskCount: number) => void;
}

type PendingTaskDraft = GeneratedTaskDraft;

function normalizeTextOrEmpty(val: unknown): string {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  return trimmed.toLowerCase() === 'unknown' ? '' : trimmed;
}

function normalizeExtractedDraft(raw: unknown): ExtractedNoticeDraft {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Notice analysis returned an unexpected format. Please retry.');
  }
  const d = raw as Record<string, unknown>;
  const rawProv =
    d.provenance && typeof d.provenance === 'object'
      ? (d.provenance as Record<string, unknown>)
      : {};

  const priority: PriorityLevel =
    d.priority === 'High' || d.priority === 'Medium' || d.priority === 'Low'
      ? d.priority
      : 'unknown';

  const category: NoticeCategory = NOTICE_CATEGORIES.includes(d.category as NoticeCategory)
    ? (d.category as NoticeCategory)
    : 'General announcements';

  const primaryDeadline =
    typeof d.primaryDeadline === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.primaryDeadline.trim())
      ? d.primaryDeadline.trim()
      : '';

  return {
    documentId: typeof d.documentId === 'number' ? d.documentId : null,
    fileName: typeof d.fileName === 'string' ? d.fileName : null,
    mimeType: typeof d.mimeType === 'string' ? d.mimeType : null,
    rawText: typeof d.rawText === 'string' ? d.rawText : '',
    title: typeof d.title === 'string' && d.title.trim() ? d.title.trim() : 'Untitled notice',
    category,
    priority,
    priorityExplanation:
      typeof d.priorityExplanation === 'string' ? d.priorityExplanation.trim() : '',
    shortSummary: typeof d.shortSummary === 'string' ? d.shortSummary.trim() : '',
    simplifiedExplanation:
      typeof d.simplifiedExplanation === 'string' ? d.simplifiedExplanation.trim() : '',
    subjectOrCourse: normalizeTextOrEmpty(d.subjectOrCourse) || 'unknown',
    targetAudience: normalizeTextOrEmpty(d.targetAudience) || 'unknown',
    importantDates: Array.isArray(d.importantDates)
      ? d.importantDates
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item, idx) => ({
            id: typeof item.id === 'string' ? item.id : `date-${idx + 1}`,
            label: typeof item.label === 'string' ? item.label : 'Mentioned date',
            dateText: typeof item.dateText === 'string' ? item.dateText : '',
            isoDateOrEmpty:
              typeof item.isoDateOrEmpty === 'string' &&
              /^\d{4}-\d{2}-\d{2}$/.test(item.isoDateOrEmpty.trim())
                ? item.isoDateOrEmpty.trim()
                : '',
            isExplicitlyStated: Boolean(item.isExplicitlyStated),
            verbatimQuote: typeof item.verbatimQuote === 'string' ? item.verbatimQuote : '',
          }))
          .filter((item) => item.dateText.trim().length > 0)
      : [],
    instructions: Array.isArray(d.instructions)
      ? d.instructions
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item, idx) => ({
            id: typeof item.id === 'string' ? item.id : `inst-${idx + 1}`,
            text: typeof item.text === 'string' ? item.text : '',
            source: (item.source === 'explicit' ? 'explicit' : 'interpreted') as
              | 'explicit'
              | 'interpreted',
          }))
      : [],
    requiredActions: Array.isArray(d.requiredActions)
      ? d.requiredActions
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item, idx) => ({
            id: typeof item.id === 'string' ? item.id : `act-${idx + 1}`,
            text: typeof item.text === 'string' ? item.text : '',
            source: (item.source === 'explicit' ? 'explicit' : 'interpreted') as
              | 'explicit'
              | 'interpreted',
            dueDateOrEmpty: sanitizeIsoDateString(item.dueDateOrEmpty),
          }))
      : [],
    provenance: {
      titleSource:
        rawProv.titleSource === 'explicit' ||
        rawProv.titleSource === 'interpreted' ||
        rawProv.titleSource === 'edited'
          ? rawProv.titleSource
          : 'unknown',
      categorySource:
        rawProv.categorySource === 'explicit' ||
        rawProv.categorySource === 'interpreted' ||
        rawProv.categorySource === 'edited'
          ? rawProv.categorySource
          : 'unknown',
      audienceSource:
        rawProv.audienceSource === 'explicit' || rawProv.audienceSource === 'edited'
          ? rawProv.audienceSource
          : 'unknown',
      subjectSource:
        rawProv.subjectSource === 'explicit' || rawProv.subjectSource === 'edited'
          ? rawProv.subjectSource
          : 'unknown',
      acknowledgementRequired: Boolean(rawProv.acknowledgementRequired),
      acknowledgementText:
        typeof rawProv.acknowledgementText === 'string' ? rawProv.acknowledgementText : '',
    },
    extractionNotes: typeof d.extractionNotes === 'string' ? d.extractionNotes.trim() : '',
    primaryDeadline,
    isRuleBasedDemo: Boolean(d.isRuleBasedDemo),
    sourceMode:
      d.sourceMode === 'rule_based_demo' || d.sourceMode === 'manual' || d.sourceMode === 'gemini'
        ? d.sourceMode
        : undefined,
  };
}

export function NoticeUploadModal({
  demoMode = false,
  onClose,
  onNoticeSaved,
}: NoticeUploadModalProps) {
  const [step, setStep] = useState<'input' | 'review'>('input');
  const [mode, setMode] = useState<'file' | 'text' | 'manual'>(demoMode ? 'text' : 'file');
  const [selectedFile, setSelectedFile] = useState<{
    file: File;
    mimeType: 'application/pdf' | 'image/jpeg' | 'image/png';
  } | null>(null);
  const [pastedText, setPastedText] = useState('');
  const [optionalTitle, setOptionalTitle] = useState('');
  const [optionalCategory, setOptionalCategory] = useState('');
  const [isDragging, setIsDragging] = useState(false);

  // Manual Notice Form state
  const [manualTitle, setManualTitle] = useState('');
  const [manualCategory, setManualCategory] = useState<NoticeCategory>('General announcements');
  const [manualPriority, setManualPriority] = useState<PriorityLevel>('Medium');
  const [manualDeadline, setManualDeadline] = useState('');
  const [manualCourse, setManualCourse] = useState('');
  const [manualAudience, setManualAudience] = useState('');
  const [manualDescription, setManualDescription] = useState('');
  const [manualDates, setManualDates] = useState<
    Array<{ id: string; label: string; dateText: string; isoDateOrEmpty: string }>
  >([]);
  const [manualInstructions, setManualInstructions] = useState<Array<{ id: string; text: string }>>(
    [],
  );
  const [manualActions, setManualActions] = useState<
    Array<{ id: string; text: string; dueDateOrEmpty: string }>
  >([]);

  const [analyzing, setAnalyzing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [canRetry, setCanRetry] = useState(false);

  const [draft, setDraft] = useState<ExtractedNoticeDraft | null>(null);
  const [preservedDocument, setPreservedDocument] = useState<{
    documentId: number;
    fileName: string;
  } | null>(null);
  const [createTasksFromActions, setCreateTasksFromActions] = useState(true);
  const [taskDrafts, setTaskDrafts] = useState<PendingTaskDraft[]>([]);
  const [savedNoticeId, setSavedNoticeId] = useState<number | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const cleanupTempDocument = (docId: number | null | undefined) => {
    if (!docId || savedNoticeId) return;
    void apiRequest(`/api/documents/${docId}`, { method: 'DELETE' }).catch(() => {
      // Non-fatal background cleanup
    });
  };

  const resolveMime = (file: File): 'application/pdf' | 'image/jpeg' | 'image/png' | null => {
    const t = file.type.toLowerCase();
    if (t === 'application/pdf') return 'application/pdf';
    if (t === 'image/jpeg' || t === 'image/jpg') return 'image/jpeg';
    if (t === 'image/png') return 'image/png';
    const ext = file.name.toLowerCase().split('.').pop();
    if (ext === 'pdf') return 'application/pdf';
    if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
    if (ext === 'png') return 'image/png';
    return null;
  };

  const acceptFile = (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setCanRetry(false);
    const mime = resolveMime(file);
    if (!mime) {
      setError('Unsupported file format. Please upload a PDF, JPG, JPEG, or PNG file.');
      return;
    }
    if (file.size === 0) {
      setError('The selected file is empty (0 bytes).');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setError('File exceeds the 15 MB limit.');
      return;
    }
    if (preservedDocument) {
      cleanupTempDocument(preservedDocument.documentId);
      setPreservedDocument(null);
    }
    setSelectedFile({ file, mimeType: mime });
  };

  const buildInitialTaskDrafts = (normalized: ExtractedNoticeDraft): PendingTaskDraft[] =>
    buildTaskDraftsFromNotice(normalized);

  const handleReviewManualNotice = () => {
    setError(null);
    setCanRetry(false);
    if (!manualTitle.trim()) {
      setError('Please enter a notice title.');
      return;
    }
    const cleanImportantDates = manualDates
      .filter((d) => d.dateText.trim() || d.isoDateOrEmpty.trim())
      .map((d, idx) => ({
        id: d.id || `date-${idx + 1}`,
        label: d.label.trim() || 'Important date',
        dateText: d.dateText.trim() || d.isoDateOrEmpty.trim(),
        isoDateOrEmpty: sanitizeIsoDateString(d.isoDateOrEmpty),
        isExplicitlyStated: true,
        verbatimQuote: `${d.label.trim() || 'Date'}: ${d.dateText.trim() || d.isoDateOrEmpty.trim()}`,
      }));
    const cleanInstructions = manualInstructions
      .filter((i) => i.text.trim().length > 0)
      .map((i, idx) => ({
        id: i.id || `inst-${idx + 1}`,
        text: i.text.trim(),
        source: 'explicit' as const,
      }));
    const cleanActions = manualActions
      .filter((a) => a.text.trim().length > 0)
      .map((a, idx) => ({
        id: a.id || `act-${idx + 1}`,
        text: a.text.trim(),
        source: 'explicit' as const,
        dueDateOrEmpty: sanitizeIsoDateString(a.dueDateOrEmpty),
      }));
    const cleanSummary =
      manualDescription.trim() || `${manualTitle.trim()} (entered manually).`;

    const manualDraft: ExtractedNoticeDraft = {
      documentId: null,
      fileName: null,
      mimeType: null,
      rawText: manualDescription.trim(),
      title: manualTitle.trim(),
      category: manualCategory,
      priority: manualPriority,
      priorityExplanation: `Manually set by student (${manualPriority} priority).`,
      shortSummary: cleanSummary,
      simplifiedExplanation: cleanSummary,
      subjectOrCourse: manualCourse.trim() || 'unknown',
      targetAudience: manualAudience.trim() || 'unknown',
      importantDates: cleanImportantDates,
      instructions: cleanInstructions,
      requiredActions: cleanActions,
      provenance: {
        titleSource: 'edited',
        categorySource: 'edited',
        audienceSource: manualAudience.trim() ? 'edited' : 'unknown',
        subjectSource: manualCourse.trim() ? 'edited' : 'unknown',
        acknowledgementRequired: false,
        acknowledgementText: '',
      },
      extractionNotes: 'Entered manually via PingMate Manual Notice Form.',
      primaryDeadline: sanitizeIsoDateString(manualDeadline),
      isRuleBasedDemo: false,
      sourceMode: 'manual',
    };

    setDraft(manualDraft);
    setTaskDrafts(buildInitialTaskDrafts(manualDraft));
    setCreateTasksFromActions(cleanActions.length > 0 || Boolean(manualDraft.primaryDeadline));
    setSavedNoticeId(null);
    setStep('review');
  };

  const handleAnalyze = async () => {
    if (mode === 'manual') {
      handleReviewManualNotice();
      return;
    }
    setError(null);
    setCanRetry(false);
    if (draft?.documentId) {
      cleanupTempDocument(draft.documentId);
      setDraft(null);
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setAnalyzing(true);

    try {
      let body: FormData | Record<string, unknown>;
      if (mode === 'file') {
        if (preservedDocument) {
          body = {
            mode: 'file',
            documentId: preservedDocument.documentId,
            optionalTitle: optionalTitle.trim(),
            optionalCategory: optionalCategory.trim(),
          };
        } else {
          if (!selectedFile) throw new Error('Please choose a PDF, JPG, JPEG, or PNG file.');
          const formData = new FormData();
          formData.append('mode', 'file');
          formData.append('file', selectedFile.file, selectedFile.file.name);
          if (optionalTitle.trim()) formData.append('optionalTitle', optionalTitle.trim());
          if (optionalCategory.trim()) formData.append('optionalCategory', optionalCategory.trim());
          body = formData;
        }
      } else {
        if (!pastedText.trim()) throw new Error('Please enter or paste notice text.');
        body = {
          mode: 'text',
          text: pastedText.trim(),
          optionalTitle: optionalTitle.trim(),
          optionalCategory: optionalCategory.trim(),
        };
      }

      const res = await apiRequest<{ draft?: unknown }>('/api/notices/analyze', {
        method: 'POST',
        body,
        signal: controller.signal,
        timeoutMs: 75_000,
      });

      const normalized = normalizeExtractedDraft(res?.draft);
      setPreservedDocument(null);
      setDraft(normalized);
      setTaskDrafts(buildInitialTaskDrafts(normalized));
      setCreateTasksFromActions(normalized.requiredActions.some((a) => a.text.trim().length > 0));
      setSavedNoticeId(null);
      setStep('review');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setError('Analysis cancelled.');
        return;
      }
      if (err instanceof ApiClientError && err.documentId) {
        setPreservedDocument({
          documentId: err.documentId,
          fileName: err.fileName || selectedFile?.file.name || 'Uploaded document',
        });
      }
      setError(err instanceof Error ? err.message : 'Unable to analyze notice.');
      setCanRetry(true);
    } finally {
      setAnalyzing(false);
      abortRef.current = null;
    }
  };

  const handleSave = async () => {
    if (!draft || saving) return;
    if (!draft.title.trim()) {
      setError('Please enter a notice title.');
      return;
    }

    setError(null);
    setSaving(true);
    try {
      // Prevent duplicate notices if a previous save already committed
      if (savedNoticeId) {
        const res = await apiRequest<{ notice: SavedNotice }>(`/api/notices/${savedNoticeId}`);
        onNoticeSaved(res.notice, 0);
        return;
      }

      const validTaskPayloads = createTasksFromActions
        ? taskDrafts
            .filter((t) => t.title.trim().length > 0)
            .map((t) => ({
              title: t.title.trim(),
              description: t.description.trim(),
              dueDate: t.dueDate.trim(),
              priority: draft.priority === 'unknown' ? 'Medium' : draft.priority,
            }))
        : [];

      const saveRes = await apiRequest<{ notice: SavedNotice; createdTasks?: unknown[] }>(
        '/api/notices',
        {
          method: 'POST',
          body: {
            documentId: draft.documentId,
            title: draft.title.trim(),
            category: draft.category,
            priority: draft.priority,
            priorityExplanation: draft.priorityExplanation,
            shortSummary: draft.shortSummary,
            simplifiedExplanation: draft.simplifiedExplanation,
            subjectOrCourse: normalizeTextOrEmpty(draft.subjectOrCourse) || 'unknown',
            targetAudience: normalizeTextOrEmpty(draft.targetAudience) || 'unknown',
            importantDates: draft.importantDates,
            instructions: draft.instructions.filter((i) => i.text.trim().length > 0),
            requiredActions: draft.requiredActions.filter((a) => a.text.trim().length > 0),
            provenance: draft.provenance,
            rawText: draft.rawText,
            extractionNotes: draft.extractionNotes,
            primaryDeadline: draft.primaryDeadline || '',
            tasksToCreate: validTaskPayloads,
          },
        },
      );

      if (!saveRes?.notice) {
        throw new Error('The server did not return the saved notice. Please check your notices.');
      }

      setSavedNoticeId(saveRes.notice.id);
      const createdCount = Array.isArray(saveRes.createdTasks)
        ? saveRes.createdTasks.length
        : validTaskPayloads.length;
      onNoticeSaved(saveRes.notice, createdCount);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save verified notice.');
    } finally {
      setSaving(false);
    }
  };

  const handleClose = () => {
    abortRef.current?.abort();
    cleanupTempDocument(draft?.documentId ?? preservedDocument?.documentId);
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Upload and analyze academic notice"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4"
    >
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-[#DCD8CA] bg-[#F5F3EB] text-[#181C19]">
        <div className="flex items-center justify-between border-b border-[#DCD8CA] bg-[#FCFBF7] px-6 py-4">
          <div>
            <h2 className="font-serif text-xl font-medium text-[#181C19]">
              {step === 'input' ? 'Add Academic Notice' : 'Review & Confirm Notice'}
            </h2>
            <p className="text-xs text-[#666D66]">
              {step === 'input'
                ? 'Private to your account · PDF/Image upload, pasted text, or manual entry form'
                : draft?.sourceMode === 'manual'
                  ? 'Review your manual notice details and generated tasks before saving'
                  : draft?.isRuleBasedDemo || demoMode
                    ? 'Rule-based demo extraction (Gemini AI paused) — review and edit any field before saving'
                    : 'Review facts vs. AI interpretations and edit any field before saving'}
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close modal"
            className="rounded-lg border border-[#DCD8CA] p-2 text-[#484F49] hover:bg-[#ECE9DD]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="overflow-y-auto p-6">
          {error && (
            <div
              role="alert"
              className="mb-5 flex items-center justify-between gap-3 rounded-lg border border-[#E2ABA4] bg-[#FDF1EF] p-3.5 text-sm text-[#6B1F17]"
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{error}</span>
                </div>
                {preservedDocument && (
                  <p className="pl-6 text-xs text-[#484F49]">
                    Your document ({preservedDocument.fileName}) is saved privately — retry without
                    re-uploading.
                  </p>
                )}
              </div>
              {canRetry && !analyzing && step === 'input' && (
                <button
                  type="button"
                  onClick={() => void handleAnalyze()}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-[#D4978F] bg-[#FCFBF7] px-2.5 py-1 text-xs font-medium text-[#181C19]"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  <span>Retry</span>
                </button>
              )}
            </div>
          )}

          {step === 'input' ? (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('file');
                      setError(null);
                    }}
                    className={`rounded-md px-3.5 py-1.5 text-xs font-medium ${
                      mode === 'file' ? 'bg-[#E5EBE3] text-[#181C19]' : 'text-[#484F49]'
                    }`}
                  >
                    Upload PDF / Image
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('text');
                      setError(null);
                    }}
                    className={`rounded-md px-3.5 py-1.5 text-xs font-medium ${
                      mode === 'text' ? 'bg-[#E5EBE3] text-[#181C19]' : 'text-[#484F49]'
                    }`}
                  >
                    Paste Text
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('manual');
                      setError(null);
                    }}
                    className={`rounded-md px-3.5 py-1.5 text-xs font-medium ${
                      mode === 'manual' ? 'bg-[#E5EBE3] text-[#181C19]' : 'text-[#484F49]'
                    }`}
                  >
                    Manual Form
                  </button>
                </div>
                <span className="text-xs text-[#666D66]">
                  {mode === 'manual' ? 'Direct database entry · No AI needed' : 'Max 15 MB · Stored privately'}
                </span>
              </div>

              {mode === 'file' ? (
                <div className="space-y-3">
                  {demoMode && (
                    <div className="rounded-lg border border-[#D8C79B] bg-[#FBF7EA] px-3.5 py-2.5 text-xs text-[#5E4C1B]">
                      Demo Mode is active (Gemini AI paused): PDF/image uploads are stored privately,
                      while automatic OCR extraction is skipped. Use <strong>Paste Text</strong> or{' '}
                      <strong>Manual Form</strong> for instant notice parsing.
                    </div>
                  )}
                  {selectedFile ? (
                    <div className="flex items-center justify-between rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-4">
                      <div className="flex items-center gap-3">
                        {selectedFile.mimeType === 'application/pdf' ? (
                          <FileText className="h-5 w-5 text-[#5D7559]" aria-hidden="true" />
                        ) : (
                          <ImageIcon className="h-5 w-5 text-[#5D7559]" aria-hidden="true" />
                        )}
                        <div>
                          <p className="text-sm font-medium">{selectedFile.file.name}</p>
                          <p className="text-xs text-[#666D66] tabular-nums">
                            {(selectedFile.file.size / 1024).toFixed(1)} KB
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          if (preservedDocument) {
                            cleanupTempDocument(preservedDocument.documentId);
                            setPreservedDocument(null);
                          }
                          setSelectedFile(null);
                        }}
                        className="text-xs font-medium text-[#7A352E] hover:underline"
                      >
                        Remove
                      </button>
                    </div>
                  ) : (
                    <div
                      onDragOver={(e: DragEvent<HTMLDivElement>) => {
                        e.preventDefault();
                        setIsDragging(true);
                      }}
                      onDragLeave={() => setIsDragging(false)}
                      onDrop={(e: DragEvent<HTMLDivElement>) => {
                        e.preventDefault();
                        setIsDragging(false);
                        acceptFile(e.dataTransfer.files?.[0]);
                      }}
                      className={`flex flex-col items-center justify-center rounded-xl border border-dashed px-6 py-12 text-center ${
                        isDragging
                          ? 'border-[#879B83] bg-[#E5EBE3]/60'
                          : 'border-[#C9C4B4] bg-[#FCFBF7]'
                      }`}
                    >
                      <Upload className="h-6 w-6 text-[#5D7559]" aria-hidden="true" />
                      <p className="mt-3 text-sm font-medium text-[#181C19]">
                        Drag and drop your notice PDF, JPG, JPEG, or PNG
                      </p>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="mt-4 rounded-lg border border-[#DCD8CA] bg-[#F5F3EB] px-4 py-2 text-xs font-medium hover:bg-[#ECE9DD]"
                      >
                        Choose file
                      </button>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                        onChange={(e: ChangeEvent<HTMLInputElement>) => {
                          acceptFile(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                        className="hidden"
                      />
                    </div>
                  )}
                </div>
              ) : mode === 'text' ? (
                <textarea
                  rows={8}
                  value={pastedText}
                  onChange={(e) => setPastedText(e.target.value)}
                  placeholder="Paste email notice, circular, exam schedule, or academic instructions..."
                  className="w-full rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-4 text-sm leading-relaxed focus:border-[#879B83] focus:outline-none"
                />
              ) : (
                <div className="space-y-4 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1 sm:col-span-2">
                      <label className="text-xs font-medium text-[#181C19]">Notice Title *</label>
                      <input
                        type="text"
                        value={manualTitle}
                        onChange={(e) => setManualTitle(e.target.value)}
                        placeholder="e.g. CS304 End-Semester Lab Practical & Project Viva"
                        className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-[#181C19]">Category</label>
                      <select
                        value={manualCategory}
                        onChange={(e) => setManualCategory(e.target.value as NoticeCategory)}
                        className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm"
                      >
                        {NOTICE_CATEGORIES.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="text-xs font-medium text-[#181C19]">Priority</label>
                        <select
                          value={manualPriority}
                          onChange={(e) => setManualPriority(e.target.value as PriorityLevel)}
                          className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm"
                        >
                          <option value="High">High</option>
                          <option value="Medium">Medium</option>
                          <option value="Low">Low</option>
                        </select>
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-medium text-[#181C19]">Primary Deadline</label>
                        <input
                          type="date"
                          value={manualDeadline}
                          onChange={(e) => setManualDeadline(e.target.value)}
                          className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm tabular-nums"
                        />
                      </div>
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-[#181C19]">Course / Subject</label>
                      <input
                        type="text"
                        value={manualCourse}
                        onChange={(e) => setManualCourse(e.target.value)}
                        placeholder="e.g. CS304 Operating Systems"
                        className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-[#181C19]">Target Audience</label>
                      <input
                        type="text"
                        value={manualAudience}
                        onChange={(e) => setManualAudience(e.target.value)}
                        placeholder="e.g. B.Tech CSE Semester 6"
                        className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm"
                      />
                    </div>
                    <div className="space-y-1 sm:col-span-2">
                      <label className="text-xs font-medium text-[#181C19]">
                        Description / Summary
                      </label>
                      <textarea
                        rows={3}
                        value={manualDescription}
                        onChange={(e) => setManualDescription(e.target.value)}
                        placeholder="Summarize the key details, schedule, or context..."
                        className="w-full rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3 py-2 text-sm"
                      />
                    </div>
                  </div>

                  {/* Manual Important Dates */}
                  <div className="space-y-2 rounded-lg border border-[#E7E3D7] bg-[#F5F3EB]/50 p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#181C19]">
                        Important Dates ({manualDates.length})
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setManualDates([
                            ...manualDates,
                            { id: `mdate-${Date.now()}`, label: '', dateText: '', isoDateOrEmpty: '' },
                          ])
                        }
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#2F452D]"
                      >
                        <Plus className="h-3 w-3" aria-hidden="true" />
                        <span>Add date</span>
                      </button>
                    </div>
                    {manualDates.map((d, idx) => (
                      <div key={d.id} className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                        <input
                          type="text"
                          value={d.label}
                          placeholder="Label (e.g. Submission deadline)"
                          onChange={(e) => {
                            const next = [...manualDates];
                            next[idx] = { ...d, label: e.target.value };
                            setManualDates(next);
                          }}
                          className="rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2.5 py-1.5 text-xs"
                        />
                        <input
                          type="text"
                          value={d.dateText}
                          placeholder="Date text (e.g. 18 Dec 2026)"
                          onChange={(e) => {
                            const next = [...manualDates];
                            next[idx] = { ...d, dateText: e.target.value };
                            setManualDates(next);
                          }}
                          className="rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2.5 py-1.5 text-xs"
                        />
                        <div className="flex items-center gap-1.5">
                          <input
                            type="date"
                            value={d.isoDateOrEmpty}
                            onChange={(e) => {
                              const next = [...manualDates];
                              next[idx] = {
                                ...d,
                                isoDateOrEmpty: e.target.value,
                                dateText: d.dateText || e.target.value,
                              };
                              setManualDates(next);
                            }}
                            className="flex-1 rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2 py-1 text-xs tabular-nums"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setManualDates(manualDates.filter((item) => item.id !== d.id))
                            }
                            aria-label="Remove manual date"
                            className="text-[#7A352E]"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Manual Instructions */}
                  <div className="space-y-2 rounded-lg border border-[#E7E3D7] bg-[#F5F3EB]/50 p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#181C19]">
                        Instructions ({manualInstructions.length})
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setManualInstructions([
                            ...manualInstructions,
                            { id: `minst-${Date.now()}`, text: '' },
                          ])
                        }
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#2F452D]"
                      >
                        <Plus className="h-3 w-3" aria-hidden="true" />
                        <span>Add instruction</span>
                      </button>
                    </div>
                    {manualInstructions.map((inst, idx) => (
                      <div key={inst.id} className="flex items-center gap-2">
                        <input
                          type="text"
                          value={inst.text}
                          placeholder="e.g. Carry printed lab manual and student ID card"
                          onChange={(e) => {
                            const next = [...manualInstructions];
                            next[idx] = { ...inst, text: e.target.value };
                            setManualInstructions(next);
                          }}
                          className="flex-1 rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2.5 py-1.5 text-xs"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setManualInstructions(
                              manualInstructions.filter((i) => i.id !== inst.id),
                            )
                          }
                          aria-label="Remove manual instruction"
                          className="text-[#7A352E]"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>

                  {/* Manual Required Actions */}
                  <div className="space-y-2 rounded-lg border border-[#E7E3D7] bg-[#F5F3EB]/50 p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#181C19]">
                        Required Actions / Tasks ({manualActions.length})
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setManualActions([
                            ...manualActions,
                            { id: `mact-${Date.now()}`, text: '', dueDateOrEmpty: manualDeadline },
                          ])
                        }
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#2F452D]"
                      >
                        <Plus className="h-3 w-3" aria-hidden="true" />
                        <span>Add action</span>
                      </button>
                    </div>
                    {manualActions.map((act, idx) => (
                      <div key={act.id} className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={act.text}
                          placeholder="e.g. Submit signed practical record before 4 PM"
                          onChange={(e) => {
                            const next = [...manualActions];
                            next[idx] = { ...act, text: e.target.value };
                            setManualActions(next);
                          }}
                          className="min-w-[200px] flex-1 rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2.5 py-1.5 text-xs"
                        />
                        <input
                          type="date"
                          value={act.dueDateOrEmpty}
                          onChange={(e) => {
                            const next = [...manualActions];
                            next[idx] = { ...act, dueDateOrEmpty: e.target.value };
                            setManualActions(next);
                          }}
                          className="rounded border border-[#DCD8CA] bg-[#FCFBF7] px-2 py-1 text-xs tabular-nums"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setManualActions(manualActions.filter((a) => a.id !== act.id))
                          }
                          aria-label="Remove manual action"
                          className="text-[#7A352E]"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {mode !== 'manual' && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[#484F49]">
                      Optional Title Override
                    </label>
                    <input
                      type="text"
                      value={optionalTitle}
                      onChange={(e) => setOptionalTitle(e.target.value)}
                      placeholder={
                        demoMode
                          ? 'Leave blank for rule-based extraction'
                          : 'Leave blank for AI extraction'
                      }
                      className="w-full rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[#484F49]">
                      Optional Category Override
                    </label>
                    <select
                      value={optionalCategory}
                      onChange={(e) => setOptionalCategory(e.target.value)}
                      className="w-full rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm"
                    >
                      <option value="">Auto-detect category</option>
                      {NOTICE_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
            </div>
          ) : (
            draft && (
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                <div className="lg:col-span-5">
                  {draft.documentId ? (
                    <PrivateFileViewer documentId={draft.documentId} title={draft.title} compact />
                  ) : (
                    <div className="rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] p-4">
                      <p className="text-xs font-medium text-[#666D66]">Original Pasted Text</p>
                      <p className="mt-2 max-h-96 overflow-y-auto text-sm whitespace-pre-wrap text-[#181C19]">
                        {draft.rawText || 'Not specified'}
                      </p>
                    </div>
                  )}
                </div>

                <div className="space-y-4 lg:col-span-7">
                  {draft.extractionNotes && (
                    <div className="rounded-lg border border-[#D8C79B] bg-[#FBF7EA] p-3 text-xs text-[#5E4C1B]">
                      Flagged for review: {draft.extractionNotes}
                    </div>
                  )}

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <label className="font-medium text-[#181C19]">Notice Title</label>
                      <span className="text-[#5D7559]">
                        Source:{' '}
                        {draft.provenance.titleSource === 'explicit'
                          ? 'Stated in notice'
                          : draft.provenance.titleSource === 'interpreted'
                            ? draft.isRuleBasedDemo || demoMode
                              ? 'Rule-based demo extraction'
                              : 'AI interpretation'
                            : draft.provenance.titleSource === 'edited'
                              ? 'Student entered / edited'
                              : 'Not specified'}
                      </span>
                    </div>
                    <input
                      type="text"
                      value={draft.title}
                      onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                      className="w-full rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-[#181C19]">Category</label>
                      <select
                        value={draft.category}
                        onChange={(e) =>
                          setDraft({ ...draft, category: e.target.value as NoticeCategory })
                        }
                        className="w-full rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm"
                      >
                        {NOTICE_CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-[#181C19]">
                        {draft.sourceMode === 'manual'
                          ? 'Priority'
                          : draft.isRuleBasedDemo || demoMode
                            ? 'Priority (Rule-based demo)'
                            : 'Priority (AI assessment)'}
                      </label>
                      <select
                        value={draft.priority}
                        onChange={(e) =>
                          setDraft({ ...draft, priority: e.target.value as PriorityLevel })
                        }
                        className="w-full rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm"
                      >
                        <option value="High">High</option>
                        <option value="Medium">Medium</option>
                        <option value="Low">Low</option>
                        <option value="unknown">Not specified</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-[#181C19]">
                        Primary Deadline
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          type="date"
                          value={draft.primaryDeadline || ''}
                          onChange={(e) =>
                            setDraft({ ...draft, primaryDeadline: e.target.value })
                          }
                          className="w-full rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm tabular-nums"
                        />
                        {!draft.primaryDeadline && (
                          <span className="shrink-0 text-[11px] text-[#666D66]">Not specified</span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <label className="font-medium text-[#181C19]">Course / Subject</label>
                        <span className="text-[#5D7559]">
                          {draft.provenance.subjectSource === 'explicit'
                            ? 'Stated'
                            : 'Not specified'}
                        </span>
                      </div>
                      <input
                        type="text"
                        value={normalizeTextOrEmpty(draft.subjectOrCourse)}
                        placeholder="Not specified"
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            subjectOrCourse: e.target.value || 'unknown',
                            provenance: { ...draft.provenance, subjectSource: 'edited' },
                          })
                        }
                        className="w-full rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm"
                      />
                    </div>
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <label className="font-medium text-[#181C19]">Target Audience</label>
                        <span className="text-[#5D7559]">
                          {draft.provenance.audienceSource === 'explicit'
                            ? 'Stated'
                            : 'Not specified'}
                        </span>
                      </div>
                      <input
                        type="text"
                        value={normalizeTextOrEmpty(draft.targetAudience)}
                        placeholder="Not specified"
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            targetAudience: e.target.value || 'unknown',
                            provenance: { ...draft.provenance, audienceSource: 'edited' },
                          })
                        }
                        className="w-full rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[#181C19]">
                      {draft.sourceMode === 'manual'
                        ? 'Priority Notes'
                        : draft.isRuleBasedDemo || demoMode
                          ? 'Priority Explanation (Rule-based demo)'
                          : 'Priority Explanation (AI interpretation)'}
                    </label>
                    <input
                      type="text"
                      value={draft.priorityExplanation}
                      placeholder="Not specified"
                      onChange={(e) =>
                        setDraft({ ...draft, priorityExplanation: e.target.value })
                      }
                      className="w-full rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-xs"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[#181C19]">
                      {draft.sourceMode === 'manual'
                        ? 'Short Summary'
                        : draft.isRuleBasedDemo || demoMode
                          ? 'Short Summary (Rule-based demo)'
                          : 'Short Summary (AI interpretation)'}
                    </label>
                    <textarea
                      rows={2}
                      value={normalizeTextOrEmpty(draft.shortSummary)}
                      placeholder="Not specified"
                      onChange={(e) => setDraft({ ...draft, shortSummary: e.target.value })}
                      className="w-full rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[#181C19]">
                      {draft.sourceMode === 'manual'
                        ? 'Simplified Explanation'
                        : draft.isRuleBasedDemo || demoMode
                          ? 'Simplified Explanation (Rule-based demo)'
                          : 'Simplified Explanation (AI interpretation)'}
                    </label>
                    <textarea
                      rows={2}
                      value={normalizeTextOrEmpty(draft.simplifiedExplanation)}
                      placeholder="Not specified"
                      onChange={(e) =>
                        setDraft({ ...draft, simplifiedExplanation: e.target.value })
                      }
                      className="w-full rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] px-3 py-2 text-sm"
                    />
                  </div>

                  {/* Extracted Dates */}
                  <div className="space-y-2 rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] p-3.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#181C19]">
                        Important Dates & Deadlines ({draft.importantDates.length})
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setDraft({
                            ...draft,
                            importantDates: [
                              ...draft.importantDates,
                              {
                                id: `date-${Date.now()}`,
                                label: 'Important date',
                                dateText: '',
                                isoDateOrEmpty: '',
                                isExplicitlyStated: true,
                                verbatimQuote: '',
                              },
                            ],
                          })
                        }
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#2F452D]"
                      >
                        <Plus className="h-3 w-3" aria-hidden="true" />
                        <span>Add</span>
                      </button>
                    </div>
                    {draft.importantDates.length === 0 ? (
                      <p className="text-xs text-[#666D66]">Not specified</p>
                    ) : (
                      <div className="space-y-2">
                        {draft.importantDates.map((d, idx) => (
                          <div key={d.id} className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                            <input
                              type="text"
                              value={d.label}
                              onChange={(e) => {
                                const next = [...draft.importantDates];
                                next[idx] = { ...d, label: e.target.value };
                                setDraft({ ...draft, importantDates: next });
                              }}
                              className="rounded border border-[#DCD8CA] px-2.5 py-1.5 text-xs"
                            />
                            <input
                              type="text"
                              value={d.dateText}
                              onChange={(e) => {
                                const next = [...draft.importantDates];
                                next[idx] = { ...d, dateText: e.target.value };
                                setDraft({ ...draft, importantDates: next });
                              }}
                              className="rounded border border-[#DCD8CA] px-2.5 py-1.5 text-xs"
                            />
                            <div className="flex items-center gap-1.5">
                              <input
                                type="date"
                                value={d.isoDateOrEmpty || ''}
                                onChange={(e) => {
                                  const next = [...draft.importantDates];
                                  next[idx] = { ...d, isoDateOrEmpty: e.target.value };
                                  setDraft({ ...draft, importantDates: next });
                                }}
                                className="flex-1 rounded border border-[#DCD8CA] px-2 py-1 text-xs tabular-nums"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  setDraft({
                                    ...draft,
                                    importantDates: draft.importantDates.filter(
                                      (item) => item.id !== d.id,
                                    ),
                                  })
                                }
                                aria-label="Remove date"
                                className="text-[#7A352E]"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Instructions */}
                  <div className="space-y-2 rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] p-3.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#181C19]">
                        Instructions ({draft.instructions.length})
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setDraft({
                            ...draft,
                            instructions: [
                              ...draft.instructions,
                              { id: `inst-${Date.now()}`, text: '', source: 'explicit' },
                            ],
                          })
                        }
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#2F452D]"
                      >
                        <Plus className="h-3 w-3" aria-hidden="true" />
                        <span>Add</span>
                      </button>
                    </div>
                    {draft.instructions.length === 0 ? (
                      <p className="text-xs text-[#666D66]">Not specified</p>
                    ) : (
                      draft.instructions.map((inst, idx) => (
                        <div key={inst.id} className="flex items-center gap-2">
                          <input
                            type="text"
                            value={inst.text}
                            onChange={(e) => {
                              const next = [...draft.instructions];
                              next[idx] = { ...inst, text: e.target.value };
                              setDraft({ ...draft, instructions: next });
                            }}
                            className="flex-1 rounded border border-[#DCD8CA] px-2.5 py-1.5 text-xs"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setDraft({
                                ...draft,
                                instructions: draft.instructions.filter((i) => i.id !== inst.id),
                              })
                            }
                            aria-label="Remove instruction"
                            className="text-[#7A352E]"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>

                  {/* Required Actions */}
                  <div className="space-y-2 rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] p-3.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#181C19]">
                        Required Actions ({draft.requiredActions.length})
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setDraft({
                            ...draft,
                            requiredActions: [
                              ...draft.requiredActions,
                              { id: `act-${Date.now()}`, text: '', source: 'explicit' },
                            ],
                          })
                        }
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#2F452D]"
                      >
                        <Plus className="h-3 w-3" aria-hidden="true" />
                        <span>Add</span>
                      </button>
                    </div>
                    {draft.requiredActions.length === 0 ? (
                      <p className="text-xs text-[#666D66]">Not specified</p>
                    ) : (
                      draft.requiredActions.map((act, idx) => (
                        <div key={act.id} className="flex items-center gap-2">
                          <input
                            type="text"
                            value={act.text}
                            onChange={(e) => {
                              const next = [...draft.requiredActions];
                              next[idx] = { ...act, text: e.target.value };
                              setDraft({ ...draft, requiredActions: next });
                            }}
                            className="flex-1 rounded border border-[#DCD8CA] px-2.5 py-1.5 text-xs"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setDraft({
                                ...draft,
                                requiredActions: draft.requiredActions.filter(
                                  (a) => a.id !== act.id,
                                ),
                              })
                            }
                            aria-label="Remove action"
                            className="text-[#7A352E]"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>

                  {/* Editable Task Generation Preview */}
                  <div className="space-y-3 rounded-lg border border-[#C8D4C5] bg-[#E5EBE3]/50 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-[#181C19]">
                        <input
                          type="checkbox"
                          checked={createTasksFromActions}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setCreateTasksFromActions(checked);
                            if (checked && taskDrafts.length === 0) {
                              setTaskDrafts(buildInitialTaskDrafts(draft));
                            }
                          }}
                          className="h-4 w-4 accent-[#5D7559]"
                        />
                        <span>Create actionable task(s) from this verified notice</span>
                      </label>
                      {createTasksFromActions && (
                        <button
                          type="button"
                          onClick={() =>
                            setTaskDrafts([
                              ...taskDrafts,
                              {
                                id: `task-draft-${Date.now()}`,
                                title: '',
                                description: normalizeTextOrEmpty(draft.shortSummary),
                                dueDate: '',
                              },
                            ])
                          }
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#2F452D]"
                        >
                          <Plus className="h-3 w-3" aria-hidden="true" />
                          <span>Add task</span>
                        </button>
                      )}
                    </div>

                    {createTasksFromActions && (
                      <div className="space-y-2.5">
                        {taskDrafts.map((task, idx) => (
                          <div
                            key={task.id}
                            className="space-y-2 rounded-lg border border-[#C8D4C5] bg-[#FCFBF7] p-3"
                          >
                            <div className="flex items-center justify-between gap-2 text-[11px] text-[#5D7559]">
                              <span>Source notice: {draft.title || 'Untitled notice'}</span>
                              <button
                                type="button"
                                onClick={() =>
                                  setTaskDrafts(taskDrafts.filter((t) => t.id !== task.id))
                                }
                                aria-label="Remove task draft"
                                className="text-[#7A352E]"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                            <input
                              type="text"
                              value={task.title}
                              placeholder="Task title"
                              onChange={(e) => {
                                const next = [...taskDrafts];
                                next[idx] = { ...task, title: e.target.value };
                                setTaskDrafts(next);
                              }}
                              className="w-full rounded border border-[#DCD8CA] px-2.5 py-1.5 text-xs font-medium"
                            />
                            <textarea
                              rows={2}
                              value={task.description}
                              placeholder="Task description (optional)"
                              onChange={(e) => {
                                const next = [...taskDrafts];
                                next[idx] = { ...task, description: e.target.value };
                                setTaskDrafts(next);
                              }}
                              className="w-full rounded border border-[#DCD8CA] px-2.5 py-1.5 text-xs"
                            />
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <label className="text-[#484F49]">Due date:</label>
                              <input
                                type="date"
                                value={task.dueDate}
                                onChange={(e) => {
                                  const next = [...taskDrafts];
                                  next[idx] = { ...task, dueDate: e.target.value };
                                  setTaskDrafts(next);
                                }}
                                className="rounded border border-[#DCD8CA] bg-[#F5F3EB]/60 px-2 py-1 text-xs tabular-nums"
                              />
                              {!task.dueDate && (
                                <span className="text-[#666D66]">Not specified</span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[#DCD8CA] bg-[#FCFBF7] px-6 py-4">
          {step === 'input' ? (
            <>
              <button
                type="button"
                onClick={handleClose}
                className="rounded-lg border border-[#DCD8CA] px-4 py-2 text-xs font-medium text-[#181C19] hover:bg-[#ECE9DD]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  analyzing ||
                  (mode === 'file'
                    ? !selectedFile
                    : mode === 'text'
                      ? pastedText.trim().length === 0
                      : manualTitle.trim().length === 0)
                }
                onClick={() => void handleAnalyze()}
                className="inline-flex items-center gap-2 rounded-lg bg-[#F36F61] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#E25B4D] disabled:opacity-45"
              >
                {analyzing && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                <span>
                  {mode === 'manual'
                    ? 'Review & Preview Tasks'
                    : analyzing
                      ? demoMode
                        ? 'Extracting (Rule-based Demo)...'
                        : 'Analyzing with Gemini...'
                      : demoMode
                        ? 'Extract Notice (Rule-based Demo)'
                        : 'Analyze Notice'}
                </span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  cleanupTempDocument(draft?.documentId);
                  setDraft(null);
                  setStep('input');
                }}
                className="rounded-lg border border-[#DCD8CA] px-4 py-2 text-xs font-medium text-[#181C19] hover:bg-[#ECE9DD] disabled:opacity-50"
              >
                Back
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave()}
                className="inline-flex items-center gap-2 rounded-lg bg-[#F36F61] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#E25B4D] disabled:opacity-50"
              >
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>Confirm & Save Privately</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
