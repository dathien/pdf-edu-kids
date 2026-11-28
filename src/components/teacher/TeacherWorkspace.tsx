import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Copy,
  Download,
  Eye,
  FileEdit,
  FileText,
  Filter,
  FolderOpen,
  GitCompare,
  HelpCircle,
  Inbox,
  KeyRound,
  Layers,
  Lock,
  LogOut,
  Maximize2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ScanText,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import type * as pdfjsLib from 'pdfjs-dist';
import {
  INTERACTION_META,
  type AnswerMap,
  type Assignment,
  type Classroom,
  type PageAnalysisStatus,
  type Question,
  type RecognitionMode,
  type RelativeRegion,
  type SubmissionRecord,
  type Worksheet,
} from '../../types/edu';
import {
  ALL_SUBJECT_NAMES,
  ELEMENTARY_GRADES,
  INTERACTION_SHOWCASE_ITEMS,
  formatSubjectDisplay,
  getSubjectsForGrade,
} from '../../constants/curriculum';
import {
  deleteWorksheetOffline,
  getPdfOffline,
  listWorksheetsOffline,
  savePdfOffline,
  saveWorksheetOffline,
} from '../../storage/offlineDb';
import {
  cropCanvasRegionToDataUrl,
  loadPdfDocument,
  ocrPdfRegionVietnamese,
  parsePdfPagesHybrid,
  renderPdfPageToCanvas,
  renderPdfPageToDataUrl,
  type ParsedPdfPage,
} from '../../pdf/pdfParser';
import {
  VBT3_CHECKLIST_LESSONS,
  buildDefaultConfigForType,
  detectQuestionsWithReport,
  reparseComponentFromOcr,
  reparseQuestionFromOcrText,
  validateQuestionIntegrity,
  validateWorksheetQuality,
} from '../../pdf/questionDetector';
import { clearExpiredRecognitionCache, computeDocumentHash } from '../../pdf/recognitionCache';
import { runWithOcrPoolWorker, warmUpVietnameseOcrOnIdle } from '../../pdf/ocrWorkerPool';
import { PerformanceMonitor, formatDurationVietnamese } from '../../pdf/performanceMonitor';
import { exportAnsweredPdf } from '../../pdf/pdfExporter';
import {
  createBlankAuthoringPdfAndWorksheet,
  generateInteractiveTestPdfAndWorksheet,
} from '../../pdf/sampleWorksheetGenerator';
import { gradeWorksheetAnswers } from '../../engine/gradingEngine';
import { useSpeechVN } from '../../hooks/useSpeechVN';
import {
  assignmentApi,
  classApi,
  teacherAuthApi,
  teacherSubmissionApi,
  worksheetApi,
} from '../../services/api';
import { PdfPageViewer } from '../pdf/PdfPageViewer';
import { QuestionInteractionCard } from '../interactions/InteractionRenderer';
import { QuestionEditorPanel, type QuestionEditorTab } from './QuestionEditorPanel';
import { ClassAndAssignmentPanel } from './ClassAndAssignmentPanel';
import { SubmissionGradingPanel } from './SubmissionGradingPanel';

type TeacherTab = 'create' | 'library' | 'classes' | 'inbox';
type WizardStep = 1 | 2 | 3 | 4 | 5;
type AnalysisStage =
  | 'idle'
  | 'pdf_read'
  | 'ocr_vi'
  | 'layout'
  | 'classify'
  | 'create'
  | 'done'
  | 'needs_review';

const ANALYSIS_STAGE_STEPS: { id: AnalysisStage; label: string }[] = [
  { id: 'pdf_read', label: 'Đang đọc PDF' },
  { id: 'ocr_vi', label: 'Đang nhận diện tiếng Việt' },
  { id: 'layout', label: 'Đang phân tích bố cục' },
  { id: 'classify', label: 'Đang xác định dạng bài' },
  { id: 'create', label: 'Đang tạo tương tác' },
  { id: 'done', label: 'Hoàn tất / Cần kiểm tra' },
];

function getAnalysisStageIndex(stage: AnalysisStage): number {
  switch (stage) {
    case 'pdf_read':
      return 0;
    case 'ocr_vi':
      return 1;
    case 'layout':
      return 2;
    case 'classify':
      return 3;
    case 'create':
      return 4;
    case 'done':
    case 'needs_review':
      return 5;
    default:
      return -1;
  }
}

interface TeacherWorkspaceProps {
  onLibraryChanged?: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const TeacherWorkspace: React.FC<TeacherWorkspaceProps> = ({ onLibraryChanged }) => {
  const [activeTab, setActiveTab] = useState<TeacherTab>('create');
  const [step, setStep] = useState<WizardStep>(1);

  // Saved offline + server library
  const [worksheets, setWorksheets] = useState<Worksheet[]>([]);

  // Active worksheet wizard state
  const [pdfId, setPdfId] = useState<string>('');
  const [pdfName, setPdfName] = useState<string>('');
  const [pdfSize, setPdfSize] = useState<number>(0);
  const [pdfBytes, setPdfBytes] = useState<ArrayBuffer | null>(null);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [totalPages, setTotalPages] = useState<number>(0);
  const [thumbnails, setThumbnails] = useState<Record<number, string>>({});
  const [loadingThumbs, setLoadingThumbs] = useState(false);

  const [selectedPages, setSelectedPages] = useState<number[]>([]);
  const [rangeStart, setRangeStart] = useState<number>(1);
  const [rangeEnd, setRangeEnd] = useState<number>(1);
  const [rangeMode, setRangeMode] = useState<'replace' | 'append'>('replace');
  const [showSelectedOnly, setShowSelectedOnly] = useState<boolean>(false);
  const [previewModalPage, setPreviewModalPage] = useState<number | null>(null);
  const [previewModalUrl, setPreviewModalUrl] = useState<string | null>(null);
  const [previewModalLoading, setPreviewModalLoading] = useState<boolean>(false);

  const [worksheetId, setWorksheetId] = useState<string>('');
  const [title, setTitle] = useState<string>('');
  const [grade, setGrade] = useState<number>(3);
  const [subject, setSubject] = useState<string>('');
  const [topic, setTopic] = useState<string>('');
  const [isVbtTinHoc3, setIsVbtTinHoc3] = useState<boolean>(false);

  // Library filters & Explorer / Guide modals
  const [librarySearch, setLibrarySearch] = useState<string>('');
  const [libraryGradeFilter, setLibraryGradeFilter] = useState<string>('all');
  const [librarySubjectFilter, setLibrarySubjectFilter] = useState<string>('all');
  const [libraryStatusFilter, setLibraryStatusFilter] = useState<'all' | 'ready' | 'draft' | 'needs_fix'>('all');
  const [librarySortOrder, setLibrarySortOrder] = useState<'newest' | 'oldest'>('newest');
  const [showInteractionsModal, setShowInteractionsModal] = useState<boolean>(false);
  const [showGuideModal, setShowGuideModal] = useState<boolean>(false);

  // Questions + Per-page analysis statuses + Undo/Redo stack + Re-analyze Comparison modal
  const [questions, setQuestions] = useState<Question[]>([]);
  const [pageStatuses, setPageStatuses] = useState<PageAnalysisStatus[]>([]);
  const [undoStack, setUndoStack] = useState<Question[][]>([]);
  const [redoStack, setRedoStack] = useState<Question[][]>([]);
  const [activeQuestionId, setActiveQuestionId] = useState<string | null>(null);
  const [currentViewerPage, setCurrentViewerPage] = useState<number>(1);
  const [editorTab, setEditorTab] = useState<QuestionEditorTab>('content');
  const [ocrTrigger, setOcrTrigger] = useState<{ questionId: string; seq: number } | null>(null);
  const [autoSavedAt, setAutoSavedAt] = useState<string | null>(null);
  const [showQualityDetails, setShowQualityDetails] = useState(false);
  const [compareModal, setCompareModal] = useState<{
    rows: {
      key: string;
      oldQuestion: Question | null;
      newQuestion: Question;
      protectedVerified: boolean;
      acceptNew: boolean;
    }[];
    newPageStatuses: PageAnalysisStatus[];
  } | null>(null);

  // Parsing / Hybrid OCR / Split-Pane / Preview / Export state
  const [pdfDocHash, setPdfDocHash] = useState<string>('');
  const [recognitionMode, setRecognitionMode] = useState<RecognitionMode>('auto');
  const [showAdvancedRecognition, setShowAdvancedRecognition] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisStage, setAnalysisStage] = useState<AnalysisStage>('idle');
  const [analyzeProgress, setAnalyzeProgress] = useState('');
  const [analyzePercent, setAnalyzePercent] = useState(0);
  const [liveProgress, setLiveProgress] = useState<{
    completedPages: number;
    totalPages: number;
    createdQuestions: number;
    reviewQuestions: number;
    cacheHitCount: number;
    elapsedMs: number;
    etaMs: number | null;
    unfinishedPages: number[];
  }>({
    completedPages: 0,
    totalPages: 0,
    createdQuestions: 0,
    reviewQuestions: 0,
    cacheHitCount: 0,
    elapsedMs: 0,
    etaMs: null,
    unfinishedPages: [],
  });
  const [lastAnalyzeRetry, setLastAnalyzeRetry] = useState<{
    compareWithExisting: boolean;
    targetPages?: number[];
  } | null>(null);
  const analyzeAbortRef = useRef<AbortController | null>(null);
  const thumbsAbortRef = useRef<boolean>(false);
  const perfMonitorRef = useRef<PerformanceMonitor | null>(null);

  // Desktop resizable split-pane (30%–70%) & Mobile/Tablet switcher
  const [splitPct, setSplitPct] = useState<number>(48);
  const [splitLayoutMode, setSplitLayoutMode] = useState<'split' | 'pdf' | 'editor'>('split');
  const [mobileStep3Pane, setMobileStep3Pane] = useState<'pdf' | 'editor'>('editor');
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);

  const [previewAnswers, setPreviewAnswers] = useState<AnswerMap>({});
  const [showPreviewGrade, setShowPreviewGrade] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const autoSaveTimerRef = useRef<number | null>(null);

  // Smooth desktop split-pane drag handler (30%–70%)
  useEffect(() => {
    if (!isDraggingSplit) return;
    const handleMove = (e: PointerEvent) => {
      const container = splitContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      setSplitPct(Math.max(30, Math.min(70, Math.round(pct))));
    };
    const handleUp = () => setIsDraggingSplit(false);
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
  }, [isDraggingSplit]);

  // Safely invalidate ONLY stale recognitionCache rows from older parser/OCR versions on mount
  // (NEVER deletes teacher worksheets, edits, answer keys, or student submissions!)
  useEffect(() => {
    void clearExpiredRecognitionCache();
  }, []);

  // Server auth & online classroom state (only used for online class/assignment/inbox tabs)
  const [authChecked, setAuthChecked] = useState<boolean>(false);
  const [authConfigured, setAuthConfigured] = useState<boolean>(false);
  const [authAuthenticated, setAuthAuthenticated] = useState<boolean>(false);
  const [passcodeInput, setPasscodeInput] = useState('');
  const [confirmPasscodeInput, setConfirmPasscodeInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [classes, setClasses] = useState<Classroom[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([]);

  const speech = useSpeechVN();

  const loadLocalLibrary = useCallback(async () => {
    const local = await listWorksheetsOffline();
    setWorksheets(local);
    onLibraryChanged?.();
  }, [onLibraryChanged]);

  const loadServerData = useCallback(async () => {
    try {
      const [clsRes, asgRes, subRes, wsRes] = await Promise.all([
        classApi.list(),
        assignmentApi.listTeacher(),
        teacherSubmissionApi.list(),
        worksheetApi.list(),
      ]);
      setClasses(clsRes.classes);
      setAssignments(asgRes.assignments);
      setSubmissions(subRes.submissions);
      // Merge server worksheets into local offline cache
      for (const w of wsRes.worksheets) {
        await saveWorksheetOffline(w);
      }
      await loadLocalLibrary();
    } catch {
      // Offline or unauthenticated
    }
  }, [loadLocalLibrary]);

  useEffect(() => {
    loadLocalLibrary();
    teacherAuthApi
      .status()
      .then((st) => {
        setAuthConfigured(st.configured);
        setAuthAuthenticated(st.authenticated);
        if (st.authenticated) loadServerData();
      })
      .catch(() => {})
      .finally(() => setAuthChecked(true));
  }, [loadLocalLibrary, loadServerData]);

  // Helper to update questions with Undo/Redo history
  const updateQuestionsWithHistory = (next: Question[]) => {
    setUndoStack((prev) => [...prev.slice(-20), questions]);
    setRedoStack([]);
    setQuestions(next);
  };

  // Debounced auto-save to IndexedDB so every Vietnamese edit, option, answer key, and score survives reloads
  useEffect(() => {
    if (!pdfId || !worksheetId || questions.length === 0 || step < 3) return;
    if (autoSaveTimerRef.current) {
      window.clearTimeout(autoSaveTimerRef.current);
    }
    autoSaveTimerRef.current = window.setTimeout(async () => {
      try {
        const now = new Date().toISOString();
        const existing = worksheets.find((w) => w.id === worksheetId);
        const ws: Worksheet = {
          id: worksheetId,
          pdfId,
          pdfName,
          pdfSize,
          totalPages,
          title: title.trim() || pdfName.replace(/\.pdf$/i, ''),
          grade,
          subject,
          topic: topic.trim(),
          selectedPages: [...selectedPages].sort((a, b) => a - b),
          questions,
          pageStatuses,
          isDraft: existing ? existing.isDraft : true,
          isVbtTinHoc3,
          createdAt: existing?.createdAt || now,
          updatedAt: now,
        };
        await saveWorksheetOffline(ws);
        setAutoSavedAt(new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      } catch {
        // Ignore transient offline save errors
      }
    }, 650);
    return () => {
      if (autoSaveTimerRef.current) {
        window.clearTimeout(autoSaveTimerRef.current);
      }
    };
  }, [questions, pageStatuses, title, grade, subject, topic, selectedPages, pdfId, worksheetId, pdfName, pdfSize, totalPages, isVbtTinHoc3, step, worksheets]);

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setRedoStack((r) => [...r, questions]);
    setUndoStack((u) => u.slice(0, -1));
    setQuestions(prev);
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setUndoStack((u) => [...u, questions]);
    setRedoStack((r) => r.slice(0, -1));
    setQuestions(next);
  };

  // Live elapsed timer tick during analysis (purely reflects real wall-clock elapsedMs)
  useEffect(() => {
    if (!analyzing) return;
    const timer = window.setInterval(() => {
      const perf = perfMonitorRef.current;
      if (!perf) return;
      setLiveProgress((prev) => ({
        ...prev,
        elapsedMs: perf.getElapsedMs(),
        etaMs: perf.estimateRemainingMs(prev.completedPages, prev.totalPages),
      }));
    }, 500);
    return () => window.clearInterval(timer);
  }, [analyzing]);

  // Lazy-render thumbnails in small batches, pausable immediately when PDF analysis starts
  const renderThumbnailsForDoc = useCallback(async (doc: pdfjsLib.PDFDocumentProxy) => {
    thumbsAbortRef.current = false;
    setLoadingThumbs(true);
    setThumbnails({});
    const count = doc.numPages;
    for (let p = 1; p <= count; p++) {
      if (thumbsAbortRef.current) break;
      try {
        const url = await renderPdfPageToDataUrl(doc, p, 0.26);
        if (thumbsAbortRef.current) break;
        setThumbnails((prev) => ({ ...prev, [p]: url }));
      } catch {
        // skip individual page error
      }
      // Yield to browser UI thread every 3 pages
      if (p % 3 === 0) {
        await new Promise((r) => setTimeout(r, 18));
      }
    }
    setLoadingThumbs(false);
  }, []);

  // STEP 1: Upload real PDF file
  const handlePdfFile = async (file: File) => {
    setErrorMessage(null);
    setStatusMessage(null);
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      setErrorMessage('Vui lòng chọn tệp có định dạng PDF (.pdf).');
      return;
    }
    if (file.size > 50 * 1024 * 1024) {
      setErrorMessage('Dung lượng tệp vượt quá 50MB. Vui lòng chọn tệp nhỏ hơn.');
      return;
    }
    try {
      const buffer = await file.arrayBuffer();
      const [loaded, docHash] = await Promise.all([
        loadPdfDocument(buffer),
        computeDocumentHash(buffer),
      ]);
      const newPdfId = crypto.randomUUID();
      await savePdfOffline({
        id: newPdfId,
        name: file.name,
        size: file.size,
        pageCount: loaded.numPages,
        data: buffer,
        createdAt: new Date().toISOString(),
      });

      const isVbt3 = /vbt3|tinhoc|tin_hoc|tin hoc 3/i.test(file.name);
      const newWsId = crypto.randomUUID();
      setPdfId(newPdfId);
      setPdfDocHash(docHash);
      setPdfName(file.name);
      setPdfSize(file.size);
      setPdfBytes(buffer);
      setPdfDoc(loaded.doc);
      setTotalPages(loaded.numPages);
      setWorksheetId(newWsId);
      setIsVbtTinHoc3(isVbt3);
      setTitle(file.name.replace(/\.pdf$/i, ''));
      // NEVER default-select cover page (page 1) or arbitrary first pages — let teacher explicitly pick!
      setSelectedPages([]);
      setRangeStart(loaded.numPages > 1 ? 2 : 1);
      setRangeEnd(Math.min(loaded.numPages, loaded.numPages > 1 ? 5 : 1));
      setRangeMode('replace');
      setShowSelectedOnly(false);
      setPreviewModalPage(null);
      setPreviewModalUrl(null);
      setAnalysisStage('idle');
      setQuestions([]);
      setPageStatuses([]);
      setUndoStack([]);
      setRedoStack([]);
      setPreviewAnswers({});
      setStep(2);
      setStatusMessage(
        `Đã đọc thành công tệp "${file.name}" (${loaded.numPages} trang, ${formatBytes(file.size)}). Hãy chọn các trang chứa bài tập bên dưới (hệ thống không tự chọn trang bìa).`
      );
      void renderThumbnailsForDoc(loaded.doc);
      // Lazily warm up 1 Vietnamese OCR worker on idle while teacher picks pages
      warmUpVietnameseOcrOnIdle();
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Không thể đọc tệp PDF này.');
    }
  };

  // Toggle a single page in Step 2 selection
  const togglePageSelection = useCallback((pageNum: number) => {
    setSelectedPages((prev) =>
      prev.includes(pageNum)
        ? prev.filter((x) => x !== pageNum)
        : [...prev, pageNum].sort((a, b) => a - b)
    );
  }, []);

  // Apply range selection (Từ trang -> Đến trang) with explicit Replace vs Append mode
  const applyPageRangeSelection = () => {
    if (totalPages <= 0) return;
    const clampedStart = Math.max(1, Math.min(totalPages, rangeStart));
    const clampedEnd = Math.max(1, Math.min(totalPages, rangeEnd));
    const a = Math.min(clampedStart, clampedEnd);
    const b = Math.max(clampedStart, clampedEnd);
    const range = Array.from({ length: b - a + 1 }, (_, i) => a + i);
    if (rangeMode === 'replace') {
      setSelectedPages(range);
      setStatusMessage(
        a === b
          ? `Đã chọn Trang ${a} (thay thế danh sách cũ).`
          : `Đã chọn ${range.length} trang từ Trang ${a} đến Trang ${b} (${range.join(', ')}).`
      );
    } else {
      setSelectedPages((prev) => {
        const merged = Array.from(new Set([...prev, ...range])).sort((x, y) => x - y);
        setStatusMessage(
          `Đã thêm khoảng Trang ${a}–${b} vào danh sách hiện tại (tổng cộng ${merged.length} trang đã chọn).`
        );
        return merged;
      });
    }
  };

  // Open high-resolution preview modal for a PDF page in Step 2
  const openPagePreviewModal = useCallback(
    async (pageNum: number) => {
      if (!pdfDoc || pageNum < 1 || pageNum > totalPages) return;
      setPreviewModalPage(pageNum);
      setPreviewModalLoading(true);
      setPreviewModalUrl(thumbnails[pageNum] || null);
      try {
        const hiRes = await renderPdfPageToDataUrl(pdfDoc, pageNum, 1.35);
        setPreviewModalUrl(hiRes);
      } catch {
        // Fallback to thumbnail if high-res render fails
      } finally {
        setPreviewModalLoading(false);
      }
    },
    [pdfDoc, totalPages, thumbnails]
  );

  // Load a real pdf-lib generated multi-subject sample worksheet covering all 18 interaction types
  const handleCreateSampleTestPdf = async () => {
    setErrorMessage(null);
    setShowInteractionsModal(false);
    setStatusMessage('Đang tạo phiếu mẫu khám phá 18 dạng tương tác Tiểu học...');
    try {
      const { pdfBytes: bytes, worksheet: ws } = await generateInteractiveTestPdfAndWorksheet();
      await savePdfOffline({
        id: ws.pdfId,
        name: ws.pdfName,
        size: ws.pdfSize,
        pageCount: ws.totalPages,
        data: bytes,
        createdAt: ws.createdAt,
      });
      await saveWorksheetOffline(ws);
      await loadLocalLibrary();

      const loaded = await loadPdfDocument(bytes);
      setPdfId(ws.pdfId);
      setPdfName(ws.pdfName);
      setPdfSize(ws.pdfSize);
      setPdfBytes(bytes);
      setPdfDoc(loaded.doc);
      setTotalPages(ws.totalPages);
      setWorksheetId(ws.id);
      setTitle(ws.title);
      setGrade(ws.grade);
      setSubject(ws.subject);
      setTopic(ws.topic || '');
      setIsVbtTinHoc3(false);
      setSelectedPages(ws.selectedPages);
      setQuestions(ws.questions);
      setPageStatuses([]);
      setActiveQuestionId(ws.questions[0]?.id || null);
      setCurrentViewerPage(ws.selectedPages[0] || 1);
      setActiveTab('create');
      setStep(3);
      setStatusMessage(
        'Đã tạo phiếu mẫu khám phá 18 dạng tương tác (3 trang, kèm câu hỏi nhiều ý). Thầy/cô có thể chỉnh sửa hoặc nhấn Xem thử ngay.'
      );
      renderThumbnailsForDoc(loaded.doc);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Không thể tạo tệp PDF mẫu.');
    }
  };

  // Direct blank worksheet authoring ("Tự biên soạn bài tập") without needing an existing PDF
  const handleCreateBlankAuthoringWorksheet = async () => {
    setErrorMessage(null);
    setStatusMessage('Đang khởi tạo phiếu bài tập tự biên soạn...');
    try {
      const { pdfBytes: bytes, worksheet: ws } = await createBlankAuthoringPdfAndWorksheet({
        grade,
        subject,
        topic,
      });
      await savePdfOffline({
        id: ws.pdfId,
        name: ws.pdfName,
        size: ws.pdfSize,
        pageCount: ws.totalPages,
        data: bytes,
        createdAt: ws.createdAt,
      });
      await saveWorksheetOffline(ws);
      await loadLocalLibrary();

      const loaded = await loadPdfDocument(bytes);
      setPdfId(ws.pdfId);
      setPdfName(ws.pdfName);
      setPdfSize(ws.pdfSize);
      setPdfBytes(bytes);
      setPdfDoc(loaded.doc);
      setTotalPages(ws.totalPages);
      setWorksheetId(ws.id);
      setTitle(ws.title);
      setGrade(ws.grade);
      setSubject(ws.subject);
      setTopic(ws.topic || '');
      setIsVbtTinHoc3(false);
      setSelectedPages(ws.selectedPages);
      setQuestions(ws.questions);
      setPageStatuses([]);
      setUndoStack([]);
      setRedoStack([]);
      setActiveQuestionId(ws.questions[0]?.id || null);
      setCurrentViewerPage(1);
      setActiveTab('create');
      setStep(3);
      setStatusMessage('Đã tạo phiếu tự biên soạn mới. Thầy/cô có thể soạn câu hỏi, thêm phương án và chọn 1 trong 18 dạng tương tác.');
      renderThumbnailsForDoc(loaded.doc);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Không thể tạo phiếu bài tập tự biên soạn.');
    }
  };

  // Duplicate an existing worksheet in Library
  const handleDuplicateWorksheet = async (source: Worksheet) => {
    setErrorMessage(null);
    try {
      const now = new Date().toISOString();
      const clonedQuestions: Question[] = JSON.parse(JSON.stringify(source.questions));
      const duplicated: Worksheet = {
        ...source,
        id: crypto.randomUUID(),
        title: `${source.title} (Bản sao)`,
        questions: clonedQuestions,
        isDraft: true,
        createdAt: now,
        updatedAt: now,
      };
      await saveWorksheetOffline(duplicated);
      await loadLocalLibrary();
      setStatusMessage(`Đã sao chép bài tập "${source.title}" thành bản mới trong Thư viện.`);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Không thể sao chép bài tập.');
    }
  };

  // Open an existing saved worksheet from Library
  const handleOpenSavedWorksheet = async (ws: Worksheet, targetStep: WizardStep = 3) => {
    setErrorMessage(null);
    try {
      let pdfRec = await getPdfOffline(ws.pdfId);
      let bytes = pdfRec?.data;
      if (!bytes && authAuthenticated) {
        bytes = await worksheetApi.downloadPdf(ws.pdfId, 'teacher');
        await savePdfOffline({
          id: ws.pdfId,
          name: ws.pdfName,
          size: bytes.byteLength,
          pageCount: ws.totalPages,
          data: bytes,
          createdAt: ws.createdAt,
        });
      }
      if (!bytes) {
        setErrorMessage('Không tìm thấy tệp PDF gốc trên máy cho bài tập này.');
        return;
      }
      const [loaded, docHash] = await Promise.all([
        loadPdfDocument(bytes),
        computeDocumentHash(bytes),
      ]);
      setPdfId(ws.pdfId);
      setPdfDocHash(docHash);
      setPdfName(ws.pdfName);
      setPdfSize(ws.pdfSize);
      setPdfBytes(bytes);
      setPdfDoc(loaded.doc);
      setTotalPages(ws.totalPages);
      setWorksheetId(ws.id);
      setTitle(ws.title);
      setGrade(ws.grade);
      setSubject(ws.subject || '');
      setTopic(ws.topic || '');
      setIsVbtTinHoc3(Boolean(ws.isVbtTinHoc3));
      setSelectedPages(ws.selectedPages);
      setQuestions(ws.questions);
      setPageStatuses(ws.pageStatuses || []);
      setUndoStack([]);
      setRedoStack([]);
      setActiveQuestionId(ws.questions[0]?.id || null);
      setCurrentViewerPage(ws.selectedPages[0] || 1);
      setPreviewAnswers({});
      setActiveTab('create');
      setStep(targetStep);
      void renderThumbnailsForDoc(loaded.doc);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'Lỗi khi mở bài tập.');
    }
  };

  // Cancel an active PDF analysis / OCR run cleanly
  const handleCancelAnalysis = () => {
    if (analyzeAbortRef.current) {
      analyzeAbortRef.current.abort();
    }
  };

  // STEP 2 -> STEP 3: Smart Hybrid PDF Engine with Layered Cache, Persistent Worker Pool,
  // Adaptive DPI, Selective Region OCR, Progressive Page-by-Page Streaming, and Targeted Integrity Recovery
  const handleAnalyzeSelectedPages = async (
    compareWithExisting = false,
    targetPagesOverride?: number[],
    appendToExisting = false
  ) => {
    const pagesToScan =
      targetPagesOverride && targetPagesOverride.length > 0 ? targetPagesOverride : selectedPages;
    if (!pdfDoc || pagesToScan.length === 0) {
      setErrorMessage('Vui lòng chọn ít nhất 1 trang PDF để phân tích.');
      return;
    }

    // Pause background thumbnail rendering immediately so PDF/OCR gets 100% CPU & canvas budget
    thumbsAbortRef.current = true;

    const sorted = [...pagesToScan].sort((a, b) => a - b);
    const controller = new AbortController();
    analyzeAbortRef.current = controller;

    const perf = new PerformanceMonitor('teacher_analyze', sorted.length);
    perfMonitorRef.current = perf;

    setAnalyzing(true);
    setAnalysisStage('pdf_read');
    setAnalyzePercent(4);
    setAnalyzeProgress(`Đang chuẩn bị phân tích ${sorted.length} trang PDF...`);
    setErrorMessage(null);
    setStatusMessage(null);
    setLastAnalyzeRetry(null);
    setLiveProgress({
      completedPages: 0,
      totalPages: sorted.length,
      createdQuestions: appendToExisting ? questions.length : 0,
      reviewQuestions: appendToExisting
        ? questions.filter((q) => q.detectionStatus !== 'detected').length
        : 0,
      cacheHitCount: 0,
      elapsedMs: 0,
      etaMs: null,
      unfinishedPages: [...sorted],
    });

    const VISUAL_BG_TYPES = new Set([
      'circle_target',
      'coloring',
      'image_marker',
      'draw_write',
      'image_text_match',
    ]);

    const verifiedByKey = new Map<string, Question>();
    for (const existingQ of questions) {
      if (existingQ.teacherVerifiedText) {
        verifiedByKey.set(
          `${existingQ.pageNumber}::${existingQ.questionNumber.trim().toLowerCase()}`,
          existingQ
        );
      }
    }

    const completedPageNums = new Set<number>();
    const streamedQuestionsByPage = new Map<number, Question[]>();
    const streamedStatusByPage = new Map<number, PageAnalysisStatus>();
    let autoOcrFixedCount = 0;
    let cacheHitCount = 0;

    // Seed existing pages if resuming unfinished pages
    if (appendToExisting) {
      for (const q of questions) {
        const arr = streamedQuestionsByPage.get(q.pageNumber) || [];
        arr.push(q);
        streamedQuestionsByPage.set(q.pageNumber, arr);
      }
      for (const ps of pageStatuses) {
        streamedStatusByPage.set(ps.pageNumber, ps);
      }
    }

    const collectOrderedStreamed = () => {
      const allQs = Array.from(streamedQuestionsByPage.values())
        .flat()
        .sort((a, b) => a.pageNumber - b.pageNumber || a.region.y - b.region.y);
      const allSt = Array.from(streamedStatusByPage.values()).sort(
        (a, b) => a.pageNumber - b.pageNumber
      );
      return { allQs, allSt };
    };

    const pageCanvasCache = new Map<number, HTMLCanvasElement>();
    const getPageCanvas = async (pNum: number): Promise<HTMLCanvasElement> => {
      const cached = pageCanvasCache.get(pNum);
      if (cached) return cached;
      const canvas = await renderPdfPageToCanvas(pdfDoc, pNum, 1.9);
      pageCanvasCache.set(pNum, canvas);
      return canvas;
    };

    const freePageCanvas = (pNum: number) => {
      const c = pageCanvasCache.get(pNum);
      if (c) {
        c.width = 1;
        c.height = 1;
        pageCanvasCache.delete(pNum);
      }
    };

    try {
      const effectiveHash =
        pdfDocHash || (pdfBytes ? await computeDocumentHash(pdfBytes) : undefined);
      if (effectiveHash && !pdfDocHash) setPdfDocHash(effectiveHash);

      const { pages: parsedPages, ocrUsedPages, cacheHitPages } = await parsePdfPagesHybrid(
        pdfDoc,
        sorted,
        recognitionMode,
        {
          docHash: effectiveHash,
          signal: controller.signal,
          perf,
          onProgress: (p) => {
            if (p.phase === 'ocr') setAnalysisStage('ocr_vi');
            else if (p.phase === 'layout') setAnalysisStage('layout');
            else if (p.phase === 'pdf_text') setAnalysisStage('pdf_read');
            setAnalyzeProgress(p.message);
            setAnalyzePercent(Math.min(92, Math.max(5, Math.round(p.percent * 0.92))));
          },
          onPageReady: async (parsedPage: ParsedPdfPage, meta) => {
            if (controller.signal.aborted) return;
            if (meta.fromCache) cacheHitCount += 1;

            setAnalysisStage('classify');
            const { questions: pageDetected, pageStatuses: pageSt } = perf.measureSync(
              'questionParseMs',
              () => detectQuestionsWithReport([parsedPage])
            );

            // Crop original PDF snippets + run Question Integrity Validator + max-1 targeted missing-option OCR
            const enrichedPageQs: Question[] = [];
            for (const q of pageDetected) {
              if (controller.signal.aborted) break;
              let currentQ = q;
              try {
                const tCrop = perf.startStage();
                const canvas = await getPageCanvas(q.pageNumber);
                const snippet = cropCanvasRegionToDataUrl(canvas, q.region, 'image/jpeg', 0.85, 0.8);
                perf.endStage('snippetCropMs', tCrop);
                currentQ = {
                  ...q,
                  sourceImageDataUrl: snippet,
                  config: VISUAL_BG_TYPES.has(q.interactionType)
                    ? { ...q.config, backgroundImageDataUrl: q.config.backgroundImageDataUrl || snippet }
                    : q.config,
                };
              } catch {
                // Keep question even if snippet crop fails
              }

              // Targeted single-retry recovery ONLY for missing option bands or remaining garbled question
              const integrity = perf.measureSync('integrityValidateMs', () =>
                validateQuestionIntegrity(currentQ, parsedPage.layoutFeatures)
              );

              if (recognitionMode === 'auto' && !controller.signal.aborted) {
                const needsMissingOptionOcr =
                  integrity.needsTargetedRetry && integrity.missingOptionRegions.length > 0;
                const needsGarbledQuestionOcr =
                  currentQ.textSource !== 'ocr' &&
                  (currentQ.hasGarbledVietnamese ||
                    ((currentQ.interactionType === 'single_choice' ||
                      currentQ.interactionType === 'multiple_choice') &&
                      (currentQ.config.options || []).filter((o) => o.text.trim().length > 0)
                        .length < 2));

                if (needsMissingOptionOcr) {
                  try {
                    const targetBand = integrity.missingOptionRegions[0];
                    const tReg = perf.startStage();
                    const optOcr = await runWithOcrPoolWorker(
                      (worker) =>
                        ocrPdfRegionVietnamese(
                          pdfDoc,
                          currentQ.pageNumber,
                          targetBand,
                          undefined,
                          worker
                        ),
                      { desiredPoolSize: 1, signal: controller.signal }
                    );
                    perf.endStage('ocrRegionMs', tReg);
                    perf.recordOcrRegion(1);

                    if (optOcr.text.trim().length >= 4) {
                      const fixedQ = reparseComponentFromOcr(
                        'options',
                        optOcr.text,
                        currentQ,
                        optOcr.confidence,
                        optOcr.lines,
                        parsedPage.layoutFeatures
                      );
                      const afterInt = validateQuestionIntegrity(fixedQ, parsedPage.layoutFeatures);
                      if (
                        afterInt.extractedOptionCount >= integrity.extractedOptionCount &&
                        (afterInt.extractedOptionCount > integrity.extractedOptionCount ||
                          afterInt.isValid)
                      ) {
                        currentQ = fixedQ;
                        autoOcrFixedCount += 1;
                      }
                    }
                  } catch (e) {
                    if (e instanceof DOMException && e.name === 'AbortError') throw e;
                  }
                } else if (needsGarbledQuestionOcr) {
                  try {
                    const tReg = perf.startStage();
                    const ocrRes = await runWithOcrPoolWorker(
                      (worker) =>
                        ocrPdfRegionVietnamese(
                          pdfDoc,
                          currentQ.pageNumber,
                          currentQ.region,
                          undefined,
                          worker
                        ),
                      { desiredPoolSize: 1, signal: controller.signal }
                    );
                    perf.endStage('ocrRegionMs', tReg);
                    perf.recordOcrRegion(1);

                    if (ocrRes.text.trim().length >= 8) {
                      const reparsed = reparseQuestionFromOcrText(
                        ocrRes.text,
                        currentQ,
                        ocrRes.confidence,
                        true,
                        ocrRes.lines,
                        parsedPage.layoutFeatures
                      );
                      currentQ = {
                        ...reparsed,
                        textSource: 'ocr',
                        sourceImageDataUrl: currentQ.sourceImageDataUrl || ocrRes.croppedImageDataUrl,
                        config: VISUAL_BG_TYPES.has(reparsed.interactionType)
                          ? {
                              ...reparsed.config,
                              backgroundImageDataUrl:
                                reparsed.config.backgroundImageDataUrl ||
                                currentQ.sourceImageDataUrl ||
                                ocrRes.croppedImageDataUrl,
                            }
                          : reparsed.config,
                      };
                      autoOcrFixedCount += 1;
                    }
                  } catch (e) {
                    if (e instanceof DOMException && e.name === 'AbortError') throw e;
                  }
                }
              }

              // Preserve teacher-verified question if matching key exists
              const key = `${currentQ.pageNumber}::${currentQ.questionNumber.trim().toLowerCase()}`;
              const preserved = !compareWithExisting ? verifiedByKey.get(key) : undefined;
              enrichedPageQs.push(preserved ? { ...preserved } : currentQ);
            }

            // Free this page's render canvas immediately to keep RAM low on 20+ page PDFs!
            freePageCanvas(parsedPage.pageNumber);

            completedPageNums.add(parsedPage.pageNumber);
            streamedQuestionsByPage.set(parsedPage.pageNumber, enrichedPageQs);
            if (pageSt[0]) {
              streamedStatusByPage.set(parsedPage.pageNumber, pageSt[0]);
            }

            const { allQs, allSt } = collectOrderedStreamed();
            const unfinished = sorted.filter((p) => !completedPageNums.has(p));
            const doneCount = completedPageNums.size;
            const reviewCountNow = allQs.filter((x) => x.detectionStatus !== 'detected').length;

            // Stream completed page results live into state when not in Compare modal mode
            if (!compareWithExisting) {
              setQuestions(allQs);
              setPageStatuses(allSt);
              if (allQs.length > 0) {
                setActiveQuestionId((cur) => cur || allQs[0].id);
                setCurrentViewerPage((cur) => cur || allQs[0].pageNumber);
              }
            }

            setLiveProgress({
              completedPages: doneCount,
              totalPages: sorted.length,
              createdQuestions: allQs.length,
              reviewQuestions: reviewCountNow,
              cacheHitCount,
              elapsedMs: perf.getElapsedMs(),
              etaMs: perf.estimateRemainingMs(doneCount, sorted.length),
              unfinishedPages: unfinished,
            });
            setAnalyzePercent(Math.min(98, Math.round((doneCount / sorted.length) * 98)));
          },
        }
      );

      if (controller.signal.aborted) {
        throw new DOMException('Đã hủy phân tích PDF.', 'AbortError');
      }

      // Final ordered results
      const { allQs: enrichedRaw, allSt: detectedStatuses } = collectOrderedStreamed();
      setAnalyzePercent(100);

      // Re-analyze & Compare mode (either all selected pages or a single page)
      if (compareWithExisting && questions.length > 0) {
        const scannedPageSet = new Set(sorted);
        const existingByKey = new Map<string, Question>();
        for (const existingQ of questions) {
          if (scannedPageSet.has(existingQ.pageNumber)) {
            existingByKey.set(
              `${existingQ.pageNumber}::${existingQ.questionNumber.trim().toLowerCase()}`,
              existingQ
            );
          }
        }
        const rows = enrichedRaw
          .filter((newQ) => scannedPageSet.has(newQ.pageNumber))
          .map((newQ) => {
            const key = `${newQ.pageNumber}::${newQ.questionNumber.trim().toLowerCase()}`;
            const oldQ = existingByKey.get(key) || null;
            const protectedVerified = Boolean(oldQ?.teacherVerifiedText);
            const oldHasIssue = Boolean(
              oldQ &&
                (oldQ.hasGarbledVietnamese ||
                  oldQ.detectionStatus !== 'detected' ||
                  (oldQ.interactionType === 'short_answer' &&
                    newQ.interactionType !== 'short_answer'))
            );
            return {
              key: `${key}_${newQ.id}`,
              oldQuestion: oldQ,
              newQuestion: newQ,
              protectedVerified,
              acceptNew: protectedVerified ? false : !oldQ || oldHasIssue,
            };
          });
        const mergedStatuses = [
          ...pageStatuses.filter((ps) => !scannedPageSet.has(ps.pageNumber)),
          ...detectedStatuses.filter((ps) => scannedPageSet.has(ps.pageNumber)),
        ].sort((a, b) => a.pageNumber - b.pageNumber);
        setCompareModal({ rows, newPageStatuses: mergedStatuses });
        setStep(3);
        if (rows.length === 0) {
          setStatusMessage(
            targetPagesOverride
              ? `Không phát hiện thêm câu hỏi mới trên Trang ${sorted[0]}. Dữ liệu cũ vẫn được giữ nguyên.`
              : 'Không phát hiện thêm câu hỏi mới trên các trang đã chọn. Dữ liệu cũ vẫn được giữ nguyên.'
          );
        }
        return;
      }

      setQuestions(enrichedRaw);
      setPageStatuses(detectedStatuses);
      setUndoStack([]);
      setRedoStack([]);
      setActiveQuestionId(enrichedRaw[0]?.id || null);
      setCurrentViewerPage(enrichedRaw[0]?.pageNumber || sorted[0]);
      setEditorTab('content');
      setStep(3);

      // Auto-save draft to IndexedDB immediately
      const draft: Worksheet = {
        id: worksheetId || crypto.randomUUID(),
        pdfId,
        pdfName,
        pdfSize,
        totalPages,
        title: title.trim() || pdfName.replace(/\.pdf$/i, ''),
        grade,
        subject,
        topic: topic.trim(),
        selectedPages: [...selectedPages].sort((a, b) => a - b),
        questions: enrichedRaw,
        pageStatuses: detectedStatuses,
        isDraft: true,
        isVbtTinHoc3,
        createdAt:
          worksheets.find((w) => w.id === worksheetId)?.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setWorksheetId(draft.id);
      await saveWorksheetOffline(draft);
      await loadLocalLibrary();

      const report = perf.snapshot();
      const noQPages = detectedStatuses.filter((s) => s.status === 'no_questions').length;
      const scannedPages = detectedStatuses.filter((s) => s.status === 'scanned_image').length;
      const reviewCount = enrichedRaw.filter((q) => q.detectionStatus !== 'detected').length;
      const garbledCount = enrichedRaw.filter(
        (q) => q.hasGarbledVietnamese && !q.teacherVerifiedText
      ).length;
      setAnalysisStage(
        reviewCount > 0 || garbledCount > 0 || enrichedRaw.length === 0 ? 'needs_review' : 'done'
      );

      const summaryParts: string[] = [];
      if (cacheHitPages.length > 0) summaryParts.push(`${cacheHitPages.length} trang từ bộ nhớ đệm`);
      if (ocrUsedPages.length > 0) summaryParts.push(`OCR ${ocrUsedPages.length} trang`);
      if (autoOcrFixedCount > 0) summaryParts.push(`OCR bổ sung ${autoOcrFixedCount} câu`);
      const elapsedSec = (report.totalMs / 1000).toFixed(1);

      if (enrichedRaw.length === 0) {
        setStatusMessage(
          `Đã quét ${parsedPages.length} trang trong ${elapsedSec} giây nhưng chưa phát hiện câu hỏi tự động (${noQPages} trang bìa/mục lục, ${scannedPages} trang ảnh quét). Thầy/cô có thể chuyển sang "Nhận diện chuyên sâu" hoặc bấm "Thêm câu hỏi".`
        );
      } else {
        setStatusMessage(
          `Đã phân tích ${parsedPages.length} trang trong ${elapsedSec} giây và tạo ${enrichedRaw.length} câu hỏi${
            summaryParts.length > 0 ? ` (${summaryParts.join(', ')})` : ''
          } · ${reviewCount} câu cần kiểm tra${
            garbledCount > 0 ? `, ${garbledCount} câu còn lỗi dấu cần đối chiếu PDF` : ''
          }.`
        );
      }
    } catch (err: unknown) {
      const isAborted =
        (err instanceof DOMException && err.name === 'AbortError') || controller.signal.aborted;
      const unfinished = sorted.filter((p) => !completedPageNums.has(p));
      setLastAnalyzeRetry({
        compareWithExisting,
        targetPages: unfinished.length > 0 ? unfinished : targetPagesOverride,
      });
      setLiveProgress((prev) => ({
        ...prev,
        unfinishedPages: unfinished,
        etaMs: null,
      }));
      if (isAborted) {
        const doneCount = completedPageNums.size;
        setStatusMessage(
          doneCount > 0
            ? `Đã dừng xử lý sau khi hoàn thành ${doneCount}/${sorted.length} trang. Kết quả đã tạo vẫn được giữ nguyên — thầy/cô có thể nhấn "Tiếp tục xử lý" cho ${unfinished.length} trang còn lại.`
            : 'Đã hủy quá trình nhận diện PDF. Thầy/cô có thể nhấn "Thử lại" bất cứ lúc nào.'
        );
      } else {
        setErrorMessage(
          err instanceof Error ? err.message : 'Lỗi khi phân tích tài liệu PDF.'
        );
      }
    } finally {
      pageCanvasCache.forEach((c) => {
        c.width = 1;
        c.height = 1;
      });
      pageCanvasCache.clear();
      analyzeAbortRef.current = null;
      perfMonitorRef.current = null;
      setAnalyzing(false);
      setAnalyzeProgress('');
      setAnalyzePercent(0);
    }
  };

  // Re-recognize ONLY the currently displayed PDF page without reloading the file or touching other pages
  const handleReanalyzeCurrentPage = () => {
    const pageNum = currentViewerPage || selectedPages[0];
    if (!pageNum) return;
    void handleAnalyzeSelectedPages(questions.length > 0, [pageNum]);
  };

  // Apply selective replacements from the Re-analyze & Compare modal (preserves previousSnapshot for 1-click restore)
  const handleApplyComparison = () => {
    if (!compareModal) return;
    const replacedOldIds = new Set<string>();
    const acceptedNewQuestions: Question[] = [];

    for (const row of compareModal.rows) {
      if (row.acceptNew) {
        if (row.oldQuestion) replacedOldIds.add(row.oldQuestion.id);
        const prevSnap = row.oldQuestion
          ? {
              savedAt: new Date().toISOString(),
              prompt: row.oldQuestion.prompt,
              promptHtml: row.oldQuestion.promptHtml,
              instructionPrompt: row.oldQuestion.instructionPrompt,
              interactionType: row.oldQuestion.interactionType,
              config: JSON.parse(JSON.stringify(row.oldQuestion.config)),
              subQuestions: JSON.parse(JSON.stringify(row.oldQuestion.subQuestions)),
              textSource: row.oldQuestion.textSource,
            }
          : undefined;
        acceptedNewQuestions.push(
          row.oldQuestion
            ? { ...row.newQuestion, id: row.oldQuestion.id, previousSnapshot: prevSnap }
            : row.newQuestion
        );
      }
    }

    const keptOld = questions.filter((q) => !replacedOldIds.has(q.id));
    const merged = [...keptOld, ...acceptedNewQuestions].sort((a, b) => {
      if (a.pageNumber !== b.pageNumber) return a.pageNumber - b.pageNumber;
      return a.region.y - b.region.y;
    });

    updateQuestionsWithHistory(merged);
    setPageStatuses(compareModal.newPageStatuses);
    if (merged[0]) {
      setActiveQuestionId(merged[0].id);
      setCurrentViewerPage(merged[0].pageNumber);
    }
    setCompareModal(null);
    setStatusMessage(
      `Đã áp dụng ${acceptedNewQuestions.length} câu hỏi nhận diện mới và giữ nguyên ${keptOld.length} câu hỏi đã chọn (có thể khôi phục bản trước từng câu trong Trình biên soạn).`
    );
  };

  const handleAddBlankQuestionOnCurrentPage = () => {
    const pageNum = currentViewerPage || selectedPages[0] || 1;
    const nextNum = questions.length + 1;
    const newQ: Question = {
      id: `q_manual_${Date.now().toString(36)}`,
      lessonTitle: 'Bài tập tự soạn',
      pageNumber: pageNum,
      questionNumber: `Câu ${nextNum}`,
      prompt: `Câu ${nextNum}. Nhập nội dung câu hỏi theo trang ${pageNum} PDF gốc`,
      interactionType: 'single_choice',
      subQuestions: [],
      region: { x: 8, y: 18, w: 84, h: 18 },
      config: buildDefaultConfigForType('single_choice', ''),
      points: 1,
      answerConfirmed: false,
      gradingMode: 'auto',
      detectionStatus: 'needs_review',
      confidence: 1,
    };
    const next = [...questions, newQ];
    updateQuestionsWithHistory(next);
    setActiveQuestionId(newQ.id);
    setCurrentViewerPage(pageNum);
    setEditorTab('content');
  };

  const handleSaveWorksheet = async (asDraft = false) => {
    if (!pdfId || !worksheetId) return;
    setErrorMessage(null);
    const qualityCheck = validateWorksheetQuality({ questions });
    const effectiveDraft = asDraft || !qualityCheck.ready;
    const now = new Date().toISOString();
    const ws: Worksheet = {
      id: worksheetId,
      pdfId,
      pdfName,
      pdfSize,
      totalPages,
      title: title.trim() || pdfName.replace(/\.pdf$/i, ''),
      grade,
      subject,
      topic: topic.trim(),
      selectedPages: [...selectedPages].sort((a, b) => a - b),
      questions,
      pageStatuses,
      isDraft: effectiveDraft,
      isVbtTinHoc3,
      createdAt: worksheets.find((w) => w.id === worksheetId)?.createdAt || now,
      updatedAt: now,
    };
    await saveWorksheetOffline(ws);
    if (!asDraft && !qualityCheck.ready) {
      setStatusMessage(
        `Đã lưu tạm dưới dạng Bản nháp vì bài tập còn ${qualityCheck.errors.length} lỗi cần hoàn thiện trước khi đánh dấu Hoàn chỉnh.`
      );
      await loadLocalLibrary();
      return;
    }
    if (authAuthenticated && navigator.onLine && pdfBytes) {
      try {
        await worksheetApi.uploadPdf(pdfId, pdfName, totalPages, pdfBytes);
        await worksheetApi.save(ws);
        setStatusMessage(
          effectiveDraft
            ? 'Đã lưu bản nháp vào máy và đồng bộ máy chủ.'
            : 'Đã lưu bài tập hoàn chỉnh vào Thư viện offline và máy chủ.'
        );
      } catch {
        setStatusMessage('Đã lưu bài tập vào Thư viện offline trên máy (chưa đồng bộ máy chủ).');
      }
    } else {
      setStatusMessage(
        effectiveDraft
          ? 'Đã lưu bản nháp vào bộ nhớ ngoại tuyến trên máy (IndexedDB).'
          : 'Đã lưu bài tập vào Thư viện ngoại tuyến trên máy.'
      );
    }
    await loadLocalLibrary();
  };

  const handleDeleteCurrentDraft = async () => {
    if (worksheetId) {
      await deleteWorksheetOffline(worksheetId);
      await loadLocalLibrary();
    }
    setPdfId('');
    setPdfName('');
    setPdfSize(0);
    setPdfBytes(null);
    setPdfDoc(null);
    setTotalPages(0);
    setSelectedPages([]);
    setQuestions([]);
    setWorksheetId('');
    setStep(1);
    setStatusMessage('Đã xóa bản nháp hiện tại.');
  };

  const handleUpdateRegion = (qId: string, region: RelativeRegion) => {
    setQuestions((prev) => prev.map((q) => (q.id === qId ? { ...q, region } : q)));
  };

  const handleExportPreviewPdf = async () => {
    if (!pdfBytes) return;
    setExporting(true);
    try {
      const ws: Worksheet = {
        id: worksheetId,
        pdfId,
        pdfName,
        pdfSize,
        totalPages,
        title: title.trim() || pdfName,
        grade,
        subject,
        topic: topic.trim(),
        selectedPages,
        questions,
        isDraft: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const graded = showPreviewGrade ? gradeWorksheetAnswers(questions, previewAnswers) : undefined;
      const out = await exportAnsweredPdf({
        originalPdfBytes: pdfBytes,
        worksheet: ws,
        answers: previewAnswers,
        studentName: 'Bản xem thử giáo viên',
        className: `Khối ${grade}`,
        itemGrades: graded?.itemGrades,
        finalScore: graded?.autoScore,
        maxScore: graded?.maxScore,
      });
      const blob = new Blob([out.buffer as ArrayBuffer], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(title || 'BaiTapTuongTac').replace(/\s+/g, '_')}_PDFEduKids.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  // Teacher account setup / login handler (only for online class, assignment & submission inbox)
  const handleTeacherAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (!authConfigured) {
      if (passcodeInput.trim().length < 6) {
        setAuthError('Mật khẩu giáo viên cần có ít nhất 6 ký tự.');
        return;
      }
      if (passcodeInput.trim() !== confirmPasscodeInput.trim()) {
        setAuthError('Mật khẩu xác nhận không khớp. Thầy/cô vui lòng kiểm tra lại.');
        return;
      }
    }
    setAuthBusy(true);
    try {
      if (!authConfigured) {
        await teacherAuthApi.setup(passcodeInput.trim());
        setAuthConfigured(true);
      } else {
        await teacherAuthApi.login(passcodeInput.trim());
      }
      setAuthAuthenticated(true);
      setPasscodeInput('');
      setConfirmPasscodeInput('');
      await loadServerData();
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : 'Xác thực thất bại.');
    } finally {
      setAuthBusy(false);
    }
  };

  const activeQuestion = useMemo(
    () => questions.find((q) => q.id === activeQuestionId) || questions[0] || null,
    [questions, activeQuestionId]
  );

  const worksheetQuality = useMemo(() => validateWorksheetQuality({ questions }), [questions]);

  const previewGradeResult = useMemo(
    () => (showPreviewGrade ? gradeWorksheetAnswers(questions, previewAnswers) : null),
    [showPreviewGrade, questions, previewAnswers]
  );

  const vbtWorksheet = useMemo(
    () => worksheets.find((w) => w.isVbtTinHoc3 || /vbt3|tin học 3/i.test(w.title)),
    [worksheets]
  );

  const gradeSubjects = useMemo(() => getSubjectsForGrade(grade), [grade]);

  const filteredLibraryWorksheets = useMemo(() => {
    const q = librarySearch.trim().toLowerCase();
    const list = worksheets.filter((w) => {
      if (libraryGradeFilter !== 'all' && String(w.grade) !== libraryGradeFilter) return false;
      if (librarySubjectFilter !== 'all') {
        const subj = (w.subject || '').trim();
        if (librarySubjectFilter === '__unselected__') {
          if (subj !== '') return false;
        } else if (subj !== librarySubjectFilter) {
          return false;
        }
      }
      if (libraryStatusFilter !== 'all') {
        const rep = validateWorksheetQuality(w);
        if (libraryStatusFilter === 'needs_fix' && rep.ready) return false;
        if (libraryStatusFilter === 'draft' && (!w.isDraft || !rep.ready)) return false;
        if (libraryStatusFilter === 'ready' && (w.isDraft || !rep.ready)) return false;
      }
      if (q) {
        const haystack = `${w.title} ${w.topic || ''} ${w.subject || ''} ${w.pdfName}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      const ta = new Date(a.createdAt || a.updatedAt).getTime();
      const tb = new Date(b.createdAt || b.updatedAt).getTime();
      return librarySortOrder === 'newest' ? tb - ta : ta - tb;
    });
  }, [
    worksheets,
    librarySearch,
    libraryGradeFilter,
    librarySubjectFilter,
    libraryStatusFilter,
    librarySortOrder,
  ]);

  const renderTeacherAuthGate = (sectionName: string) => (
    <div className="max-w-lg mx-auto rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 space-y-5">
      <div className="space-y-1.5">
        <div className="inline-flex items-center gap-2 text-blue-700 font-semibold text-sm">
          <Lock className="w-4 h-4" />
          Bảo vệ dữ liệu lớp học & bài nộp học sinh
        </div>
        <h3 className="text-xl font-bold text-slate-900">
          {!authChecked
            ? 'Đang kiểm tra trạng thái kết nối...'
            : authConfigured
            ? `Đăng nhập Giáo viên để mở ${sectionName}`
            : 'Tạo mật khẩu Giáo viên cho lần đầu sử dụng online'}
        </h3>
        <p className="text-base text-slate-600">
          {authConfigured
            ? 'Nhập mật khẩu giáo viên của thầy/cô để quản lý lớp học, cấp mã PIN học sinh, giao bài và chấm bài trực tuyến.'
            : 'Chức năng tạo, sửa và lưu bài tập PDF trên thiết bị luôn dùng ngay không cần đăng nhập. Để bảo vệ dữ liệu lớp học và bài nộp online, thầy/cô hãy tự tạo một mật khẩu riêng (từ 6 ký tự).'}
        </p>
      </div>

      {authError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-medium text-rose-800">
          {authError}
        </div>
      )}

      {authChecked && (
        <form onSubmit={handleTeacherAuthSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1.5">
              {authConfigured ? 'Mật khẩu giáo viên' : 'Tạo mật khẩu giáo viên (tối thiểu 6 ký tự)'}
            </label>
            <input
              type="password"
              value={passcodeInput}
              onChange={(e) => setPasscodeInput(e.target.value)}
              placeholder={authConfigured ? 'Nhập mật khẩu của thầy/cô...' : 'Ví dụ: CoLanLop3A@2026'}
              className="w-full min-h-[48px] px-4 py-2.5 rounded-xl border border-slate-300 text-base"
              required
              minLength={authConfigured ? 4 : 6}
            />
          </div>
          {!authConfigured && (
            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1.5">
                Nhập lại mật khẩu để xác nhận
              </label>
              <input
                type="password"
                value={confirmPasscodeInput}
                onChange={(e) => setConfirmPasscodeInput(e.target.value)}
                placeholder="Nhập lại đúng mật khẩu vừa tạo..."
                className="w-full min-h-[48px] px-4 py-2.5 rounded-xl border border-slate-300 text-base"
                required
                minLength={6}
              />
            </div>
          )}
          <button
            type="submit"
            disabled={
              authBusy ||
              passcodeInput.trim().length < (authConfigured ? 4 : 6) ||
              (!authConfigured && confirmPasscodeInput.trim().length < 6)
            }
            className="w-full min-h-[48px] px-5 py-3 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-semibold text-base disabled:opacity-50 inline-flex items-center justify-center gap-2"
          >
            <KeyRound className="w-5 h-5" />
            {authBusy
              ? 'Đang xác thực...'
              : authConfigured
              ? 'Đăng nhập Giáo viên'
              : 'Tạo mật khẩu & Mở quản lý lớp'}
          </button>
        </form>
      )}
    </div>
  );

  return (
    <div className="space-y-6">
      {/* Workspace Header & Tab Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">Góc Giáo Viên</h1>
          <p className="text-base text-slate-600">
            Soạn bài tập PDF tương tác 5 bước, quản lý lớp học, giao bài và chấm bài trực tuyến.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex flex-wrap p-1 rounded-xl bg-slate-100 gap-1">
            {[
              { id: 'create', label: 'Tạo bài tập', icon: <Plus className="w-4 h-4" /> },
              { id: 'library', label: `Thư viện (${worksheets.length})`, icon: <FolderOpen className="w-4 h-4" /> },
              { id: 'classes', label: 'Lớp học & Giao bài', icon: <Users className="w-4 h-4" /> },
              { id: 'inbox', label: `Hộp thu bài (${submissions.length})`, icon: <Inbox className="w-4 h-4" /> },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id as TeacherTab)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap ${
                  activeTab === t.id
                    ? 'bg-white text-blue-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {t.icon}
                {t.label}
              </button>
            ))}
          </div>

          {authAuthenticated && (
            <button
              type="button"
              onClick={async () => {
                await teacherAuthApi.logout();
                setAuthAuthenticated(false);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm font-medium text-slate-600 hover:text-rose-600 whitespace-nowrap"
              title="Đăng xuất phiên giáo viên"
            >
              <LogOut className="w-4 h-4" /> Đăng xuất
            </button>
          )}
        </div>
      </div>

      {errorMessage && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-base font-medium text-rose-800">
          {errorMessage}
        </div>
      )}
      {statusMessage && (
        <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-base font-medium text-blue-900">
          {statusMessage}
        </div>
      )}

      {/* TAB 1: 5-STEP WORKSHEET CREATOR */}
      {activeTab === 'create' && (
        <div className="space-y-6">
          {/* 5-Step Progress Bar */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            {[
              { n: 1 as WizardStep, label: '1. Tải PDF' },
              { n: 2 as WizardStep, label: '2. Chọn bài / trang' },
              { n: 3 as WizardStep, label: '3. Tạo tương tác' },
              { n: 4 as WizardStep, label: '4. Xem thử' },
              { n: 5 as WizardStep, label: '5. Lưu / Giao bài' },
            ].map((s) => {
              const unlocked = s.n === 1 || (s.n === 2 && Boolean(pdfDoc)) || (s.n >= 3 && Boolean(pdfDoc));
              const isCurrent = step === s.n;
              return (
                <button
                  key={s.n}
                  type="button"
                  disabled={!unlocked}
                  onClick={() => unlocked && setStep(s.n)}
                  className={`min-h-[44px] px-3 py-2.5 rounded-xl border text-sm font-semibold transition-colors whitespace-nowrap truncate ${
                    isCurrent
                      ? 'bg-blue-700 border-blue-700 text-white'
                      : unlocked
                      ? 'bg-white border-slate-200 text-slate-800 hover:border-blue-400'
                      : 'bg-slate-50 border-slate-200 text-slate-400 cursor-not-allowed'
                  }`}
                >
                  {s.label}
                </button>
              );
            })}
          </div>

          {/* STEP 1: UPLOAD PDF (MULTI-SUBJECT ELEMENTARY GDPT 2018) */}
          {step === 1 && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <div className="lg:col-span-8 space-y-5">
                <div
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const f = e.dataTransfer.files?.[0];
                    if (f) handlePdfFile(f);
                  }}
                  className="rounded-2xl border-2 border-dashed border-blue-300 bg-white p-8 sm:p-10 text-center space-y-5"
                >
                  <div className="w-16 h-16 rounded-2xl bg-blue-50 text-blue-700 flex items-center justify-center mx-auto">
                    <Upload className="w-8 h-8" />
                  </div>
                  <div className="space-y-2">
                    <h2 className="text-2xl font-bold text-slate-900">
                      Tạo bài tập PDF tương tác
                    </h2>
                    <p className="text-base text-slate-600 max-w-xl mx-auto leading-relaxed">
                      Biến sách giáo khoa, vở bài tập, phiếu học tập, đề kiểm tra và tài liệu PDF thành bài tập tương tác dành cho học sinh tiểu học lớp 1–5.
                    </p>
                    <p className="text-sm font-medium text-blue-800 pt-1">
                      Kéo thả tệp PDF vào đây hoặc nhấn để chọn tệp.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="application/pdf,.pdf"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) handlePdfFile(f);
                        e.target.value = '';
                      }}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="min-h-[48px] px-6 py-3 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-semibold text-base inline-flex items-center gap-2"
                    >
                      <Upload className="w-5 h-5" /> Chọn tệp PDF từ máy
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowInteractionsModal(true)}
                      className="min-h-[48px] px-5 py-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 font-semibold text-base inline-flex items-center gap-2"
                    >
                      <Sparkles className="w-5 h-5 text-amber-600" /> Khám phá 18 dạng bài tương tác
                    </button>
                  </div>
                </div>

                {/* Optional pre-upload Grade / Subject / Topic selector (NOT required before uploading PDF) */}
                <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-slate-900">
                      Thông tin môn học theo Chương trình GDPT 2018 (tuỳ chọn — có thể sửa sau khi tải PDF)
                    </h3>
                    <span className="text-xs text-slate-500">Hỗ trợ đầy đủ Lớp 1 – Lớp 5</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                    <div className="sm:col-span-3">
                      <label className="block text-xs font-semibold text-slate-600 mb-1">Khối lớp</label>
                      <select
                        value={grade}
                        onChange={(e) => setGrade(Number(e.target.value))}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm font-medium text-slate-900"
                      >
                        {ELEMENTARY_GRADES.map((g) => (
                          <option key={g} value={g}>
                            Lớp {g}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-5">
                      <label className="block text-xs font-semibold text-slate-600 mb-1">Môn học / Hoạt động GD</label>
                      <select
                        value={subject}
                        onChange={(e) => setSubject(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm font-medium text-slate-900"
                      >
                        <option value="">-- Chọn môn học (có thể chọn sau) --</option>
                        <optgroup label={`Môn học & HĐGD Lớp ${grade}`}>
                          {gradeSubjects.core.map((s) => (
                            <option key={s.name} value={s.name}>
                              {s.name}
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="Môn tự chọn / Nội dung khác">
                          {gradeSubjects.optional.map((s) => (
                            <option key={s.name} value={s.name}>
                              {s.name}
                            </option>
                          ))}
                        </optgroup>
                      </select>
                    </div>
                    <div className="sm:col-span-4">
                      <label className="block text-xs font-semibold text-slate-600 mb-1">Chủ đề / Tuần học</label>
                      <input
                        type="text"
                        value={topic}
                        onChange={(e) => setTopic(e.target.value)}
                        placeholder="VD: Tuần 5, Phép cộng, Unit 3..."
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm text-slate-900"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Right Column: 5-Step Guide + 5 Working Quick Shortcuts (Section V) */}
              <div className="lg:col-span-4 rounded-2xl border border-slate-200 bg-white p-6 space-y-5">
                <div className="space-y-3">
                  <h3 className="text-base font-extrabold tracking-tight text-slate-900 flex items-center gap-2 uppercase">
                    <BookOpen className="w-5 h-5 text-blue-700 shrink-0" />
                    TẠO BÀI TẬP CHỈ VỚI 5 BƯỚC
                  </h3>
                  <ol className="space-y-2.5 text-sm text-slate-700">
                    {[
                      'Tải tài liệu PDF.',
                      'Chọn bài hoặc trang.',
                      'Tự động tạo bài tập tương tác.',
                      'Kiểm tra, chỉnh sửa và xem thử.',
                      'Lưu hoặc giao bài cho học sinh.',
                    ].map((text, idx) => (
                      <li key={text} className="flex items-start gap-2.5">
                        <span className="w-6 h-6 rounded-full bg-blue-50 border border-blue-200 text-blue-700 font-bold text-xs flex items-center justify-center shrink-0 mt-0.5 font-mono-tabular">
                          {idx + 1}
                        </span>
                        <span className="leading-snug pt-0.5">{text}</span>
                      </li>
                    ))}
                  </ol>
                </div>

                <div className="pt-4 border-t border-slate-100 space-y-2">
                  <p className="text-xs font-bold uppercase tracking-wide text-slate-500">
                    Lối tắt làm việc nhanh
                  </p>
                  <div className="grid grid-cols-1 gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold inline-flex items-center gap-2 text-left transition-colors"
                    >
                      <Upload className="w-4 h-4 shrink-0" />
                      <span>Tạo bài tập mới</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCreateBlankAuthoringWorksheet}
                      className="w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-300 text-slate-800 text-sm font-semibold inline-flex items-center gap-2 text-left transition-colors"
                    >
                      <FileEdit className="w-4 h-4 text-blue-700 shrink-0" />
                      <span>Tự biên soạn bài tập</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('library')}
                      className="w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold inline-flex items-center justify-between gap-2 text-left transition-colors"
                    >
                      <span className="inline-flex items-center gap-2">
                        <FolderOpen className="w-4 h-4 text-emerald-700 shrink-0" />
                        Thư viện bài tập
                      </span>
                      <span className="text-xs font-mono-tabular text-slate-500">
                        {worksheets.length}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowInteractionsModal(true)}
                      className="w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold inline-flex items-center gap-2 text-left transition-colors"
                    >
                      <Layers className="w-4 h-4 text-amber-600 shrink-0" />
                      <span>Khám phá 18 dạng tương tác</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowGuideModal(true)}
                      className="w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold inline-flex items-center gap-2 text-left transition-colors"
                    >
                      <HelpCircle className="w-4 h-4 text-slate-600 shrink-0" />
                      <span>Hướng dẫn sử dụng</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: REDESIGNED VISUAL PAGE SELECTION WITH THUMBNAILS & STICKY CTA */}
          {step === 2 && pdfDoc && (
            <div className="space-y-5 pb-4">
              <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1">
                    <h2 className="text-xl font-bold text-slate-900">
                      Bước 2. Chọn trang cần tạo bài tập
                    </h2>
                    <p className="text-sm text-slate-600 flex flex-wrap items-center gap-1.5">
                      <FileText className="w-4 h-4 text-blue-700 shrink-0" />
                      <span className="font-semibold text-slate-800">{pdfName}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular">{totalPages} trang</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular">{formatBytes(pdfSize)}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Đã chọn{' '}
                        <strong className="font-mono-tabular text-blue-700">
                          {selectedPages.length}
                        </strong>{' '}
                        trang
                      </span>
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedPages(Array.from({ length: totalPages }, (_, i) => i + 1))
                      }
                      className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-sm font-semibold text-slate-800 whitespace-nowrap"
                    >
                      Chọn tất cả
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPages([]);
                        setShowSelectedOnly(false);
                      }}
                      className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-sm font-semibold text-slate-800 whitespace-nowrap"
                    >
                      Bỏ chọn tất cả
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowSelectedOnly((v) => !v)}
                      disabled={selectedPages.length === 0 && !showSelectedOnly}
                      className={`px-3.5 py-2 rounded-xl border text-sm font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors disabled:opacity-45 ${
                        showSelectedOnly
                          ? 'border-blue-600 bg-blue-50 text-blue-800'
                          : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-800'
                      }`}
                    >
                      <Filter className="w-4 h-4" />
                      Chỉ xem trang đã chọn ({selectedPages.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPages([]);
                        setShowSelectedOnly(false);
                        setRangeStart(totalPages > 1 ? 2 : 1);
                        setRangeEnd(Math.min(totalPages, totalPages > 1 ? 5 : 1));
                      }}
                      className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-sm font-semibold text-slate-700 inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <RotateCcw className="w-4 h-4" /> Chọn lại trang
                    </button>
                    <button
                      type="button"
                      onClick={handleDeleteCurrentDraft}
                      className="px-3.5 py-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-sm font-semibold text-rose-700 inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <Trash2 className="w-4 h-4" /> Xóa bản nháp
                    </button>
                  </div>
                </div>

                {/* Metadata (Title, Grade, Subject, Topic) */}
                <div className="grid grid-cols-1 md:grid-cols-12 gap-3 pt-3 border-t border-slate-100 items-end">
                  <div className="md:col-span-4">
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Tên bài tập
                    </label>
                    <input
                      type="text"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-base"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Khối lớp
                    </label>
                    <select
                      value={grade}
                      onChange={(e) => setGrade(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base"
                    >
                      {ELEMENTARY_GRADES.map((g) => (
                        <option key={g} value={g}>
                          Lớp {g}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="md:col-span-3">
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Môn học / HĐGD
                    </label>
                    <select
                      value={subject}
                      onChange={(e) => setSubject(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base"
                    >
                      <option value="">-- Chưa chọn môn --</option>
                      <optgroup label={`Môn học & HĐGD Lớp ${grade}`}>
                        {gradeSubjects.core.map((s) => (
                          <option key={s.name} value={s.name}>
                            {s.name}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="Môn tự chọn / Nội dung khác">
                        {gradeSubjects.optional.map((s) => (
                          <option key={s.name} value={s.name}>
                            {s.name}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  </div>
                  <div className="md:col-span-3">
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Chủ đề / Tuần học
                    </label>
                    <input
                      type="text"
                      value={topic}
                      onChange={(e) => setTopic(e.target.value)}
                      placeholder="VD: Ôn tập giữa kì, Unit 2..."
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-base"
                    />
                  </div>
                </div>

                {/* Clear Range Selection Bar: Từ trang -> Đến trang + Replace vs Append + Chọn khoảng trang */}
                <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 flex flex-wrap items-end gap-3">
                  <div className="min-w-[118px]">
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Từ trang
                    </label>
                    <select
                      aria-label="Từ trang"
                      value={rangeStart}
                      onChange={(e) => setRangeStart(Number(e.target.value))}
                      className="w-full px-2.5 py-2 rounded-xl border border-slate-300 bg-white text-sm font-mono-tabular"
                    >
                      {Array.from({ length: totalPages }, (_, i) => i + 1).map((p) => (
                        <option key={p} value={p}>
                          Trang {p}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="min-w-[118px]">
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Đến trang
                    </label>
                    <select
                      aria-label="Đến trang"
                      value={rangeEnd}
                      onChange={(e) => setRangeEnd(Number(e.target.value))}
                      className="w-full px-2.5 py-2 rounded-xl border border-slate-300 bg-white text-sm font-mono-tabular"
                    >
                      {Array.from({ length: totalPages }, (_, i) => i + 1).map((p) => (
                        <option key={p} value={p}>
                          Trang {p}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <span className="block text-xs font-semibold text-slate-700">
                      Cách áp dụng khoảng trang
                    </span>
                    <div className="inline-flex p-1 rounded-xl bg-white border border-slate-200 gap-1">
                      <button
                        type="button"
                        onClick={() => setRangeMode('replace')}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                          rangeMode === 'replace'
                            ? 'bg-blue-700 text-white'
                            : 'text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        Thay thế danh sách đã chọn
                      </button>
                      <button
                        type="button"
                        onClick={() => setRangeMode('append')}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                          rangeMode === 'append'
                            ? 'bg-blue-700 text-white'
                            : 'text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        Thêm vào danh sách hiện tại
                      </button>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={applyPageRangeSelection}
                    className="min-h-[40px] px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold whitespace-nowrap"
                  >
                    Chọn khoảng trang ({Math.min(rangeStart, rangeEnd)}–{Math.max(rangeStart, rangeEnd)})
                  </button>
                </div>
              </div>

              {/* Explicit Teacher Instruction + Synchronized Selected Pages List right above thumbnails */}
              <div className="rounded-2xl border border-blue-200 bg-blue-50/70 px-4 py-3 space-y-2">
                <p className="text-sm font-semibold text-blue-950">
                  Nhấn vào hình thu nhỏ hoặc ô tích để chọn trang cần sử dụng. Nhấn lại để bỏ chọn. Có thể chọn nhiều trang cùng lúc.
                </p>
                {selectedPages.length === 0 ? (
                  <p className="text-xs text-blue-900/85">
                    Chưa có trang nào được chọn. Hãy nhấn trực tiếp vào từng trang bên dưới hoặc dùng thanh <strong>Chọn khoảng trang</strong> (ví dụ: Từ trang 2 đến trang 5).
                  </p>
                ) : (
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="font-semibold text-blue-950 mr-1">
                      Danh sách {selectedPages.length} trang đã chọn:
                    </span>
                    {selectedPages.map((p) => (
                      <span
                        key={p}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-blue-300 text-blue-900 font-semibold font-mono-tabular"
                      >
                        Trang {p}
                        <button
                          type="button"
                          onClick={() => togglePageSelection(p)}
                          aria-label={`Bỏ chọn trang ${p}`}
                          className="text-blue-600 hover:text-rose-600"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Thumbnail Grid (Interactive, Keyboard & Touch Accessible, Always-Visible Checkboxes + Preview) */}
              {showSelectedOnly && selectedPages.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center space-y-2">
                  <p className="text-sm font-medium text-slate-600">
                    Chưa có trang nào được chọn để lọc xem.
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowSelectedOnly(false)}
                    className="px-4 py-2 rounded-xl bg-blue-700 text-white text-sm font-semibold"
                  >
                    Hiển thị tất cả {totalPages} trang
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
                  {(showSelectedOnly
                    ? selectedPages
                    : Array.from({ length: totalPages }, (_, i) => i + 1)
                  ).map((p) => {
                    const isSelected = selectedPages.includes(p);
                    return (
                      <div
                        key={p}
                        role="checkbox"
                        aria-checked={isSelected}
                        aria-label={`Trang ${p}, ${isSelected ? 'Đã chọn' : 'Nhấn để chọn'}`}
                        tabIndex={0}
                        onClick={() => togglePageSelection(p)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            togglePageSelection(p);
                          }
                        }}
                        className={`group rounded-xl border-2 overflow-hidden bg-white text-left cursor-pointer transition-all focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                          isSelected
                            ? 'border-blue-600 ring-2 ring-blue-100 shadow-xs'
                            : 'border-slate-200 hover:border-blue-400 hover:shadow-xs'
                        }`}
                      >
                        <div className="aspect-[3/4] bg-slate-100 relative overflow-hidden">
                          {thumbnails[p] ? (
                            <img
                              src={thumbnails[p]}
                              alt={`Trang ${p}`}
                              className="w-full h-full object-contain bg-white"
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-xs text-slate-400">
                              {loadingThumbs ? 'Đang tải...' : `Trang ${p}`}
                            </div>
                          )}

                          {/* Always-visible top-right checkbox so teachers instantly see every page is selectable */}
                          <span
                            aria-hidden="true"
                            className={`absolute top-2 right-2 w-7 h-7 rounded-lg border-2 flex items-center justify-center transition-colors shadow-xs ${
                              isSelected
                                ? 'bg-blue-700 border-blue-700 text-white'
                                : 'bg-white/95 border-slate-400 text-transparent group-hover:border-blue-600'
                            }`}
                          >
                            <Check className="w-4 h-4 stroke-[3]" />
                          </span>

                          {/* Quick Page Preview button without toggling selection */}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void openPagePreviewModal(p);
                            }}
                            title={`Xem trước Trang ${p}`}
                            className="absolute bottom-2 right-2 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-900/80 hover:bg-slate-900 text-white text-[11px] font-semibold backdrop-blur-xs transition-opacity sm:opacity-90 sm:group-hover:opacity-100"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            Xem trước trang
                          </button>
                        </div>

                        <div
                          className={`px-2.5 py-2 flex items-center justify-between text-xs font-semibold border-t ${
                            isSelected
                              ? 'bg-blue-50/70 border-blue-100'
                              : 'bg-white border-slate-100'
                          }`}
                        >
                          <span className="font-mono-tabular text-slate-900">Trang {p}</span>
                          <span className={isSelected ? 'text-blue-700' : 'text-slate-500'}>
                            {isSelected ? 'Đã chọn' : 'Nhấn để chọn'}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Collapsible Advanced Recognition Mode Panel (Default: Nhận diện thông minh) */}
              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowAdvancedRecognition((v) => !v)}
                  className="w-full px-4 py-2.5 flex items-center justify-between text-left text-sm font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
                >
                  <span className="inline-flex items-center gap-2">
                    <SlidersHorizontal className="w-4 h-4 text-slate-500" />
                    Tùy chọn nhận diện nâng cao
                    <span className="text-xs font-medium text-blue-700">
                      ·{' '}
                      {recognitionMode === 'auto'
                        ? 'Nhận diện thông minh (Mặc định)'
                        : recognitionMode === 'pdf_text'
                        ? 'Nhận diện nhanh'
                        : 'Nhận diện chuyên sâu'}
                    </span>
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 text-slate-500 transition-transform ${
                      showAdvancedRecognition ? 'rotate-180' : ''
                    }`}
                  />
                </button>
                {showAdvancedRecognition && (
                  <div className="px-4 pb-4 pt-2 border-t border-slate-100 grid grid-cols-1 md:grid-cols-3 gap-2.5">
                    {(
                      [
                        {
                          id: 'auto' as RecognitionMode,
                          title: 'Nhận diện thông minh (Mặc định)',
                          desc: 'Tự động kết hợp lớp chữ PDF, bộ nhớ đệm thông minh và OCR tiếng Việt có chọn lọc cho vùng sai dấu hoặc trang ảnh quét.',
                        },
                        {
                          id: 'pdf_text' as RecognitionMode,
                          title: 'Nhận diện nhanh',
                          desc: 'Chỉ đọc lớp chữ nhúng sẵn trong tệp PDF. Nhanh nhất với tài liệu chuẩn Unicode (vẫn cảnh báo nếu phát hiện lỗi dấu).',
                        },
                        {
                          id: 'ocr_all' as RecognitionMode,
                          title: 'Nhận diện chuyên sâu',
                          desc: 'Chạy OCR tiếng Việt độ nét cao (300 DPI) cho toàn bộ trang đã chọn. Phù hợp với PDF lỗi font nặng hoặc bản chụp/scan.',
                        },
                      ]
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setRecognitionMode(opt.id)}
                        className={`text-left p-3 rounded-xl border transition-colors ${
                          recognitionMode === opt.id
                            ? 'border-blue-600 bg-blue-50/70'
                            : 'border-slate-200 bg-white hover:border-blue-300'
                        }`}
                      >
                        <p className="text-sm font-bold text-slate-900">{opt.title}</p>
                        <p className="text-xs text-slate-600 mt-1 leading-relaxed">{opt.desc}</p>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Real-Time Progressive Progress Card with Live Stats, Real ETA, View Completed & Cancel */}
              {analyzing && (
                <div className="rounded-2xl border border-blue-200 bg-blue-50/85 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-blue-950 inline-flex items-center gap-2">
                      <RefreshCw className="w-4 h-4 animate-spin text-blue-700 shrink-0" />
                      {analyzeProgress || 'Đang đọc PDF...'}
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {liveProgress.completedPages > 0 && liveProgress.createdQuestions > 0 && (
                        <button
                          type="button"
                          onClick={() => setStep(3)}
                          className="px-3 py-1 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold"
                        >
                          Xem {liveProgress.createdQuestions} câu đã hoàn thành
                        </button>
                      )}
                      <span className="text-sm font-mono-tabular font-bold text-blue-800">
                        {analyzePercent}%
                      </span>
                      <button
                        type="button"
                        onClick={handleCancelAnalysis}
                        className="px-3 py-1 rounded-lg border border-rose-300 bg-white hover:bg-rose-50 text-xs font-semibold text-rose-700"
                      >
                        Hủy xử lý
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-medium text-blue-950">
                    <span className="font-mono-tabular">
                      Trang: <strong>{liveProgress.completedPages}/{liveProgress.totalPages}</strong>
                    </span>
                    <span className="font-mono-tabular">
                      Đã tạo: <strong>{liveProgress.createdQuestions} câu hỏi</strong>
                    </span>
                    <span className="font-mono-tabular">
                      Cần kiểm tra: <strong>{liveProgress.reviewQuestions} câu</strong>
                    </span>
                    <span className="font-mono-tabular">
                      Đã chạy: <strong>{formatDurationVietnamese(liveProgress.elapsedMs) || '0 giây'}</strong>
                    </span>
                    {liveProgress.etaMs !== null && liveProgress.completedPages >= 1 && (
                      <span className="font-mono-tabular text-blue-800">
                        Ước tính còn lại: <strong>~{formatDurationVietnamese(liveProgress.etaMs)}</strong>
                      </span>
                    )}
                  </div>
                  <div className="w-full h-2 rounded-full bg-blue-100 overflow-hidden">
                    <div
                      className="h-full bg-blue-700 transition-all duration-300"
                      style={{ width: `${Math.max(4, analyzePercent)}%` }}
                    />
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 pt-1">
                    {ANALYSIS_STAGE_STEPS.map((st, idx) => {
                      const activeIdx = getAnalysisStageIndex(analysisStage);
                      const isDone = activeIdx > idx;
                      const isCurrent = activeIdx === idx;
                      return (
                        <div
                          key={st.id}
                          className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 ${
                            isCurrent
                              ? 'border-blue-600 bg-white text-blue-800 shadow-xs'
                              : isDone
                              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800'
                              : 'border-slate-200/80 bg-white/60 text-slate-400'
                          }`}
                        >
                          {isDone ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          ) : (
                            <span className="font-mono-tabular text-[11px]">{idx + 1}.</span>
                          )}
                          <span className="truncate">{st.label}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {!analyzing && lastAnalyzeRetry && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium text-amber-950">
                    {liveProgress.unfinishedPages.length > 0 && liveProgress.completedPages > 0
                      ? `Đã hoàn thành ${liveProgress.completedPages}/${liveProgress.totalPages} trang (${liveProgress.createdQuestions} câu hỏi). Còn ${liveProgress.unfinishedPages.length} trang chưa xử lý.`
                      : 'Quá trình nhận diện trước đó chưa hoàn tất.'}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {questions.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setStep(3)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-300 bg-white hover:bg-amber-100 text-amber-950 text-xs font-semibold"
                      >
                        <Eye className="w-3.5 h-3.5" /> Xem kết quả đã hoàn thành
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        handleAnalyzeSelectedPages(
                          lastAnalyzeRetry.compareWithExisting,
                          liveProgress.unfinishedPages.length > 0
                            ? liveProgress.unfinishedPages
                            : lastAnalyzeRetry.targetPages,
                          liveProgress.unfinishedPages.length > 0 && liveProgress.completedPages > 0
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      {liveProgress.unfinishedPages.length > 0 && liveProgress.completedPages > 0
                        ? `Tiếp tục xử lý (${liveProgress.unfinishedPages.length} trang còn lại)`
                        : 'Thử lại'}
                    </button>
                  </div>
                </div>
              )}

              {/* Sticky Bottom Action Bar: Always reachable while scrolling multi-page PDF thumbnails */}
              <div className="sticky bottom-3 z-30 rounded-2xl border border-slate-200 bg-white/95 backdrop-blur-md shadow-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setStep(1)}
                    className="px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 font-semibold text-sm text-slate-800 whitespace-nowrap"
                  >
                    Đổi tệp PDF khác
                  </button>
                  <p className="text-sm text-slate-600">
                    {selectedPages.length === 0 ? (
                      <span className="text-amber-800 font-medium">
                        Hãy chọn ít nhất 1 trang để tạo bài tập tương tác.
                      </span>
                    ) : (
                      <span>
                        Sẵn sàng tạo bài tập từ{' '}
                        <strong className="font-mono-tabular text-blue-700">
                          {selectedPages.length}
                        </strong>{' '}
                        trang đã chọn
                      </span>
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={analyzing || selectedPages.length === 0}
                  onClick={() => handleAnalyzeSelectedPages(false)}
                  className="min-h-[46px] px-6 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-semibold text-base disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center gap-2 whitespace-nowrap shadow-xs"
                >
                  {analyzing ? (
                    <RefreshCw className="w-5 h-5 animate-spin" />
                  ) : (
                    <Play className="w-5 h-5" />
                  )}
                  {analyzing
                    ? `Đang xử lý (${analyzePercent}%)...`
                    : `Tạo bài tập từ ${selectedPages.length} trang đã chọn`}
                </button>
              </div>
            </div>
          )}

          {/* STEP 3: INTERACTION EDITOR + PDF VISUAL OVERLAY + INVENTORY */}
          {step === 3 && pdfDoc && (
            <div className="space-y-5">
              <div className="rounded-2xl border border-slate-200 bg-white px-5 py-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="text-sm text-slate-600 flex flex-wrap items-center gap-2">
                    <strong className="text-slate-900 text-base">{title}</strong>
                    <span>
                      · {selectedPages.length} trang · {questions.length} câu hỏi
                    </span>
                    {autoSavedAt && (
                      <span className="text-xs font-medium text-emerald-700">
                        · Đã tự động lưu {autoSavedAt}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setStep(2)}
                      className="px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      Chọn lại trang
                    </button>
                    <button
                      type="button"
                      disabled={analyzing}
                      onClick={handleReanalyzeCurrentPage}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-sm font-semibold text-slate-700 disabled:opacity-50 whitespace-nowrap"
                      title={`Nhận diện lại chỉ riêng Trang ${currentViewerPage} bằng chế độ nhận diện hiện tại`}
                    >
                      <ScanText className="w-4 h-4" /> Nhận diện lại trang {currentViewerPage}
                    </button>
                    {questions.length === 0 ? (
                      <button
                        type="button"
                        disabled={analyzing || selectedPages.length === 0}
                        onClick={() => handleAnalyzeSelectedPages(false)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-bold disabled:opacity-50 whitespace-nowrap"
                      >
                        {analyzing ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                        {analyzing ? `Đang nhận diện (${analyzePercent}%)...` : 'TẠO BÀI TẬP TỪ TRANG ĐÃ CHỌN'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={analyzing || selectedPages.length === 0}
                        onClick={() => handleAnalyzeSelectedPages(true)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-blue-200 bg-blue-50 hover:bg-blue-100 text-sm font-semibold text-blue-800 disabled:opacity-50 whitespace-nowrap"
                        title="Quét lại toàn bộ các trang đã chọn và so sánh với bản hiện tại (bảo vệ câu đã sửa)"
                      >
                        {analyzing ? <RefreshCw className="w-4 h-4 animate-spin" /> : <GitCompare className="w-4 h-4" />}
                        Nhận diện lại các trang đã chọn
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowAdvancedRecognition((v) => !v)}
                      className={`p-2 rounded-xl border text-slate-600 transition-colors ${
                        showAdvancedRecognition
                          ? 'border-blue-300 bg-blue-50 text-blue-700'
                          : 'border-slate-300 bg-white hover:bg-slate-50'
                      }`}
                      title="Tùy chọn chế độ nhận diện (Tự động / PDF / OCR toàn trang)"
                      aria-label="Tùy chọn nhận diện nâng cao"
                    >
                      <SlidersHorizontal className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSaveWorksheet(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                    >
                      <Save className="w-4 h-4" /> Lưu nháp
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPreviewAnswers({});
                        setShowPreviewGrade(false);
                        setStep(4);
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold whitespace-nowrap"
                    >
                      <Play className="w-4 h-4" /> Bước 4: Xem thử
                    </button>
                  </div>
                </div>

                {/* Collapsible Recognition Mode Bar in Step 3 */}
                {showAdvancedRecognition && (
                  <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-700">Chế độ nhận diện khi quét lại:</span>
                    <div className="inline-flex flex-wrap p-1 rounded-xl bg-slate-100 gap-1">
                      {(
                        [
                          { id: 'auto' as RecognitionMode, label: 'Nhận diện thông minh (Mặc định)' },
                          { id: 'pdf_text' as RecognitionMode, label: 'Nhận diện nhanh' },
                          { id: 'ocr_all' as RecognitionMode, label: 'Nhận diện chuyên sâu' },
                        ]
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setRecognitionMode(opt.id)}
                          className={`px-3 py-1 rounded-lg font-semibold transition-colors ${
                            recognitionMode === opt.id
                              ? 'bg-white text-blue-700 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Progress bar when re-recognizing inside Step 3 */}
                {analyzing && (
                  <div className="pt-3 border-t border-slate-100 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-blue-900 inline-flex items-center gap-1.5">
                        <RefreshCw className="w-3.5 h-3.5 animate-spin text-blue-700" />
                        {analyzeProgress || 'Đang nhận diện trang PDF...'}
                      </span>
                      <div className="flex items-center gap-2.5">
                        <span className="font-mono-tabular font-bold text-blue-800">{analyzePercent}%</span>
                        <button
                          type="button"
                          onClick={handleCancelAnalysis}
                          className="px-2.5 py-1 rounded-lg border border-rose-300 bg-white hover:bg-rose-50 text-rose-700 font-semibold"
                        >
                          Hủy
                        </button>
                      </div>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-blue-100 overflow-hidden">
                      <div
                        className="h-full bg-blue-700 transition-all duration-300"
                        style={{ width: `${Math.max(4, analyzePercent)}%` }}
                      />
                    </div>
                  </div>
                )}

                {!analyzing && lastAnalyzeRetry && (
                  <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2 text-xs">
                    <span className="text-amber-900 font-medium">Lần nhận diện trước chưa hoàn tất.</span>
                    <button
                      type="button"
                      onClick={() =>
                        handleAnalyzeSelectedPages(
                          lastAnalyzeRetry.compareWithExisting,
                          lastAnalyzeRetry.targetPages
                        )
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-700 hover:bg-amber-800 text-white font-semibold"
                    >
                      <RotateCcw className="w-3.5 h-3.5" /> Thử lại
                    </button>
                  </div>
                )}
              </div>

              {/* Per-Page Analysis Status Strip */}
              {pageStatuses.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1.5 items-center">
                    <span className="text-xs font-semibold text-slate-600 mr-1">Trang đã quét:</span>
                    {pageStatuses.map((ps) => (
                      <button
                        key={ps.pageNumber}
                        type="button"
                        onClick={() => setCurrentViewerPage(ps.pageNumber)}
                        title={ps.message}
                        className={`px-2.5 py-1 rounded-lg border text-xs font-semibold transition-colors ${
                          currentViewerPage === ps.pageNumber ? 'ring-2 ring-blue-300 ' : ''
                        }${
                          ps.status === 'questions_found'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : ps.status === 'scanned_image'
                            ? 'bg-amber-50 border-amber-200 text-amber-900'
                            : 'bg-white border-slate-200 text-slate-600'
                        }`}
                      >
                        Tr.{ps.pageNumber}:{' '}
                        {ps.status === 'questions_found'
                          ? `${ps.questionCount} câu${ps.recognitionSource === 'ocr' ? ' (OCR)' : ''}`
                          : ps.status === 'scanned_image'
                          ? 'Ảnh quét'
                          : 'Không có câu'}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Pre-assignment Quality Check Bar (Section XII) */}
              {questions.length > 0 && (
                <div
                  className={`rounded-xl border px-4 py-3 space-y-2 ${
                    !worksheetQuality.ready
                      ? 'border-rose-200 bg-rose-50'
                      : worksheetQuality.warnings.length > 0
                      ? 'border-amber-200 bg-amber-50'
                      : 'border-emerald-200 bg-emerald-50'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm font-semibold flex items-center gap-2">
                      {!worksheetQuality.ready ? (
                        <>
                          <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                          <span className="text-rose-900">
                            Kiểm tra chất lượng: Còn {worksheetQuality.errors.length} lỗi cần sửa
                            {worksheetQuality.warnings.length > 0
                              ? ` và ${worksheetQuality.warnings.length} mục khuyến nghị xác nhận`
                              : ''}
                          </span>
                        </>
                      ) : worksheetQuality.warnings.length > 0 ? (
                        <>
                          <ShieldCheck className="w-4 h-4 text-amber-700 shrink-0" />
                          <span className="text-amber-900">
                            Không có lỗi nghiêm trọng · {worksheetQuality.warnings.length} câu cần xác nhận dạng bài hoặc đáp án
                          </span>
                        </>
                      ) : (
                        <>
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                          <span className="text-emerald-900">
                            Tất cả {questions.length} câu hỏi đạt kiểm tra chất lượng (tiếng Việt chuẩn, đủ phương án và đáp án).
                          </span>
                        </>
                      )}
                    </div>
                    {(worksheetQuality.errors.length > 0 || worksheetQuality.warnings.length > 0) && (
                      <button
                        type="button"
                        onClick={() => setShowQualityDetails((v) => !v)}
                        className="text-xs font-bold underline text-slate-800"
                      >
                        {showQualityDetails ? 'Thu gọn danh sách' : 'Xem chi tiết câu cần sửa'}
                      </button>
                    )}
                  </div>

                  {showQualityDetails && (
                    <div className="space-y-1.5 pt-2 border-t border-black/10 max-h-48 overflow-y-auto">
                      {[...worksheetQuality.errors, ...worksheetQuality.warnings].map((issue) => (
                        <div
                          key={issue.id}
                          className="flex items-center justify-between gap-2 text-xs bg-white/80 rounded-lg px-3 py-1.5"
                        >
                          <span
                            className={
                              issue.severity === 'error'
                                ? 'text-rose-800 font-medium'
                                : 'text-amber-900'
                            }
                          >
                            {issue.severity === 'error' ? '● Lỗi: ' : '▲ Lưu ý: '}
                            {issue.message}
                          </span>
                          {issue.questionId && (
                            <button
                              type="button"
                              onClick={() => {
                                setActiveQuestionId(issue.questionId!);
                                const found = questions.find((q) => q.id === issue.questionId);
                                if (found) setCurrentViewerPage(found.pageNumber);
                                setEditorTab(issue.id.endsWith('_no_key') ? 'grading' : 'content');
                              }}
                              className="text-blue-700 font-semibold hover:underline whitespace-nowrap shrink-0"
                            >
                              Đi tới câu →
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Clear Guided CTA when 0 questions exist on Step 3 (eliminates dead-end!) */}
              {questions.length === 0 && (
                <div className="rounded-2xl border-2 border-dashed border-blue-300 bg-blue-50/60 p-6 sm:p-8 text-center space-y-4">
                  <h3 className="text-xl font-bold text-slate-900">
                    {pageStatuses.length === 0
                      ? `Đã giữ nguyên ${selectedPages.length} trang bạn đã chọn — sẵn sàng tạo bài tập`
                      : `Chưa phát hiện câu hỏi tự động trên ${selectedPages.length} trang đã chọn`}
                  </h3>
                  <p className="text-base text-slate-700 max-w-2xl mx-auto">
                    {pageStatuses.length === 0
                      ? 'Nhấn nút chính bên dưới để hệ thống đọc bố cục các trang đã chọn, nhận diện câu hỏi, tách phương án, câu hỏi nhiều ý (a, b, c) và tạo vùng tương tác.'
                      : 'Các trang bạn chọn có thể là trang bìa, mục lục, lời nói đầu hoặc trang ảnh quét không có lớp chữ. Thầy/cô có thể chọn thêm các trang bài tập (ví dụ trang 4–10), hoặc thêm câu hỏi thủ công và dùng OCR tiếng Việt trực tiếp trên hình ảnh PDF gốc.'}
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      disabled={analyzing || selectedPages.length === 0}
                      onClick={() => handleAnalyzeSelectedPages(false)}
                      className="min-h-[48px] px-6 py-3 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-bold text-base disabled:opacity-50 inline-flex items-center gap-2"
                    >
                      {analyzing ? <RefreshCw className="w-5 h-5 animate-spin" /> : <Sparkles className="w-5 h-5" />}
                      {analyzing ? analyzeProgress || 'Đang phân tích...' : 'TẠO BÀI TẬP TỪ TRANG ĐÃ CHỌN'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setStep(2)}
                      className="min-h-[48px] px-5 py-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 font-semibold text-base"
                    >
                      Chọn lại trang bài tập
                    </button>
                    <button
                      type="button"
                      onClick={handleAddBlankQuestionOnCurrentPage}
                      className="min-h-[48px] px-5 py-3 rounded-xl border border-blue-300 bg-white hover:bg-blue-50 text-blue-800 font-semibold text-base inline-flex items-center gap-1.5"
                    >
                      <Plus className="w-5 h-5" /> Thêm câu hỏi thủ công
                    </button>
                  </div>
                </div>
              )}

              {/* Split-Pane Layout Controls: Desktop (Chia đôi / Mở rộng PDF / Mở rộng Trình biên soạn) & Mobile Switcher */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                {/* Mobile / Tablet Pane Switcher (< xl) */}
                <div className="inline-flex xl:hidden p-1 rounded-xl bg-slate-100 gap-1">
                  <button
                    type="button"
                    onClick={() => setMobileStep3Pane('pdf')}
                    className={`px-3.5 py-1.5 rounded-lg text-sm font-semibold transition-colors ${
                      mobileStep3Pane === 'pdf' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    PDF gốc (Tr.{currentViewerPage})
                  </button>
                  <button
                    type="button"
                    onClick={() => setMobileStep3Pane('editor')}
                    className={`px-3.5 py-1.5 rounded-lg text-sm font-semibold transition-colors ${
                      mobileStep3Pane === 'editor' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    Trình biên soạn ({questions.length})
                  </button>
                </div>

                {/* Desktop Split-Pane Controls (xl+) */}
                <div className="hidden xl:flex items-center justify-between w-full">
                  <span className="text-xs text-slate-500">
                    Kéo thanh ngăn giữa để điều chỉnh độ rộng khung PDF và Trình biên soạn ({splitPct}% / {100 - splitPct}%).
                  </span>
                  <div className="inline-flex p-1 rounded-xl bg-slate-100 gap-1">
                    <button
                      type="button"
                      onClick={() => setSplitLayoutMode('split')}
                      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
                        splitLayoutMode === 'split'
                          ? 'bg-white text-blue-700 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Columns2 className="w-3.5 h-3.5" /> Chia đôi
                    </button>
                    <button
                      type="button"
                      onClick={() => setSplitLayoutMode('pdf')}
                      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
                        splitLayoutMode === 'pdf'
                          ? 'bg-white text-blue-700 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Maximize2 className="w-3.5 h-3.5" /> Mở rộng PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => setSplitLayoutMode('editor')}
                      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
                        splitLayoutMode === 'editor'
                          ? 'bg-white text-blue-700 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <FileEdit className="w-3.5 h-3.5" /> Mở rộng Trình biên soạn
                    </button>
                  </div>
                </div>
              </div>

              {/* Resizable Desktop Split-Pane + Clean Mobile/Tablet View */}
              <div
                ref={splitContainerRef}
                className={`flex flex-col xl:flex-row items-start gap-4 xl:gap-0 ${
                  isDraggingSplit ? 'select-none' : ''
                }`}
              >
                {/* Left Pane: PDF Viewer */}
                <div
                  className={`w-full xl:sticky xl:top-4 ${
                    mobileStep3Pane === 'pdf' ? 'block' : 'hidden xl:block'
                  } ${splitLayoutMode === 'editor' ? 'xl:hidden' : ''}`}
                  style={
                    splitLayoutMode === 'split'
                      ? { flexBasis: `${splitPct}%`, maxWidth: '100%' }
                      : { flexBasis: '100%' }
                  }
                >
                  <PdfPageViewer
                    pdfDoc={pdfDoc}
                    pageNumber={currentViewerPage}
                    availablePages={selectedPages}
                    onPageChange={setCurrentViewerPage}
                    questionsOnPage={questions.filter((q) => q.pageNumber === currentViewerPage)}
                    activeQuestionId={activeQuestion?.id}
                    onSelectQuestion={(id) => {
                      setActiveQuestionId(id);
                      setMobileStep3Pane('editor');
                    }}
                    editableRegions
                    onUpdateRegion={handleUpdateRegion}
                    onQuickAction={(qId, action) => {
                      setActiveQuestionId(qId);
                      setMobileStep3Pane('editor');
                      if (action === 'grading') {
                        setEditorTab('grading');
                      } else if (action === 'edit') {
                        setEditorTab('content');
                      } else if (action === 'ocr') {
                        setEditorTab('content');
                        setOcrTrigger({ questionId: qId, seq: Date.now() });
                      }
                    }}
                  />
                </div>

                {/* Draggable Vertical Divider (Desktop xl+ in split mode) */}
                {splitLayoutMode === 'split' && (
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Kéo để thay đổi tỉ lệ khung PDF và Trình biên soạn"
                    onPointerDown={(e) => {
                      e.preventDefault();
                      setIsDraggingSplit(true);
                    }}
                    className="hidden xl:flex w-4 shrink-0 self-stretch items-center justify-center cursor-col-resize group"
                    title="Kéo trái hoặc phải để điều chỉnh độ rộng"
                  >
                    <div
                      className={`w-1 h-24 rounded-full transition-colors ${
                        isDraggingSplit
                          ? 'bg-blue-600'
                          : 'bg-slate-200 group-hover:bg-blue-400'
                      }`}
                    />
                  </div>
                )}

                {/* Right Pane: Question Editor */}
                <div
                  className={`w-full min-w-0 ${
                    mobileStep3Pane === 'editor' ? 'block' : 'hidden xl:block'
                  } ${splitLayoutMode === 'pdf' ? 'xl:hidden' : ''}`}
                  style={
                    splitLayoutMode === 'split'
                      ? { flexBasis: `${100 - splitPct}%`, flexGrow: 1 }
                      : { flexBasis: '100%' }
                  }
                >
                  <QuestionEditorPanel
                    questions={questions}
                    activeQuestionId={activeQuestion?.id || null}
                    onSelectQuestion={(id) => {
                      setActiveQuestionId(id);
                      const found = questions.find((q) => q.id === id);
                      if (found) setCurrentViewerPage(found.pageNumber);
                    }}
                    onChangeQuestions={updateQuestionsWithHistory}
                    canUndo={undoStack.length > 0}
                    canRedo={redoStack.length > 0}
                    onUndo={handleUndo}
                    onRedo={handleRedo}
                    selectedPages={selectedPages}
                    pdfDoc={pdfDoc}
                    pdfDocHash={pdfDocHash}
                    editorTab={editorTab}
                    onEditorTabChange={setEditorTab}
                    ocrTrigger={ocrTrigger}
                    onSaveDraft={() => handleSaveWorksheet(true)}
                    autoSavedAt={autoSavedAt}
                  />
                </div>
              </div>
            </div>
          )}

          {/* STEP 4: TEACHER PREVIEW AS STUDENT */}
          {step === 4 && pdfDoc && (
            <div className="space-y-5">
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold text-emerald-950">Chế độ Xem thử như Học sinh</h2>
                  <p className="text-sm text-emerald-800">
                    Thầy/cô hãy làm thử các thao tác nối, kéo thả, điền, tô màu, vẽ và nghe hướng dẫn trước khi lưu hoặc giao bài.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setStep(3)}
                    className="px-4 py-2 rounded-xl border border-emerald-300 bg-white text-sm font-semibold text-emerald-900"
                  >
                    Quay lại sửa
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowPreviewGrade((v) => !v)}
                    className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold"
                  >
                    {showPreviewGrade ? 'Ẩn chấm thử' : 'Chấm thử tự động'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setStep(5)}
                    className="px-4 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold"
                  >
                    Sang Bước 5: Lưu / Giao bài
                  </button>
                </div>
              </div>

              {previewGradeResult && (
                <div className="rounded-2xl border border-blue-200 bg-white p-5 flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1">
                    <p className="text-base font-bold text-slate-900">
                      Kết quả chấm thử tự động:{' '}
                      <span className="font-mono-tabular text-blue-700">
                        {previewGradeResult.autoScore} / {previewGradeResult.maxScore} điểm
                      </span>
                    </p>
                    <p className="text-sm text-slate-600">
                      {previewGradeResult.manualPendingCount > 0
                        ? `Có ${previewGradeResult.manualPendingCount} câu/ý cần giáo viên chấm thủ công (tự luận, vẽ, tô màu hoặc chưa xác nhận đáp án).`
                        : 'Tất cả các câu đều đã có đáp án xác nhận và chấm tự động.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={exporting}
                    onClick={handleExportPreviewPdf}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-sm font-semibold text-slate-800"
                  >
                    <Download className="w-4 h-4" />
                    {exporting ? 'Đang xuất PDF...' : 'Xuất thử PDF bài làm'}
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
                <div className="xl:col-span-6 xl:sticky xl:top-4">
                  <PdfPageViewer
                    pdfDoc={pdfDoc}
                    pageNumber={currentViewerPage}
                    availablePages={selectedPages}
                    onPageChange={setCurrentViewerPage}
                    questionsOnPage={questions.filter((q) => q.pageNumber === currentViewerPage)}
                  />
                </div>
                <div className="xl:col-span-6 space-y-4">
                  {questions.map((q) => (
                    <QuestionInteractionCard
                      key={q.id}
                      question={q}
                      answers={previewAnswers}
                      onAnswerChange={(itemId, next) =>
                        setPreviewAnswers((prev) => ({ ...prev, [itemId]: next }))
                      }
                      showCorrectKey={showPreviewGrade}
                      itemGrades={previewGradeResult?.itemGrades}
                      speech={speech}
                      onSelectQuestion={() => setCurrentViewerPage(q.pageNumber)}
                    />
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* STEP 5: SAVE TO LIBRARY, EXPORT PDF, OR ASSIGN TO CLASS */}
          {step === 5 && (
            <div className="max-w-3xl mx-auto rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 space-y-6">
              <div className="space-y-3">
                <div className="space-y-1">
                  <h2 className="text-2xl font-bold text-slate-900">Bước 5: Kiểm tra chất lượng, Lưu &amp; Giao bài</h2>
                  <p className="text-base text-slate-600">
                    Bài tập <strong>{title}</strong> ({selectedPages.length} trang, {questions.length} câu hỏi).
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 pt-2 border-t border-slate-100">
                  <div className="sm:col-span-3">
                    <label className="block text-xs font-semibold text-slate-600 mb-1">Khối lớp</label>
                    <select
                      value={grade}
                      onChange={(e) => setGrade(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm"
                    >
                      {ELEMENTARY_GRADES.map((g) => (
                        <option key={g} value={g}>
                          Lớp {g}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-5">
                    <label className="block text-xs font-semibold text-slate-600 mb-1">Môn học / HĐGD</label>
                    <select
                      value={subject}
                      onChange={(e) => setSubject(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm"
                    >
                      <option value="">-- Chưa chọn môn --</option>
                      <optgroup label={`Môn học & HĐGD Lớp ${grade}`}>
                        {gradeSubjects.core.map((s) => (
                          <option key={s.name} value={s.name}>
                            {s.name}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="Môn tự chọn / Nội dung khác">
                        {gradeSubjects.optional.map((s) => (
                          <option key={s.name} value={s.name}>
                            {s.name}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  </div>
                  <div className="sm:col-span-4">
                    <label className="block text-xs font-semibold text-slate-600 mb-1">Chủ đề / Tuần học</label>
                    <input
                      type="text"
                      value={topic}
                      onChange={(e) => setTopic(e.target.value)}
                      placeholder="Tuỳ chọn..."
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm"
                    />
                  </div>
                </div>
              </div>

              {/* Mandatory Quality Check Before Marking Ready / Assigning (Section XII) */}
              {!worksheetQuality.ready ? (
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 space-y-3">
                  <p className="text-base font-bold text-rose-900 flex items-center gap-2">
                    <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0" />
                    Chưa thể đánh dấu Hoàn chỉnh — còn {worksheetQuality.errors.length} lỗi cần sửa trước khi giao học sinh
                  </p>
                  <div className="space-y-1.5 max-h-52 overflow-y-auto">
                    {worksheetQuality.errors.map((err) => (
                      <div
                        key={err.id}
                        className="flex items-center justify-between gap-2 text-sm bg-white rounded-lg px-3 py-2 border border-rose-100"
                      >
                        <span className="text-rose-900">{err.message}</span>
                        {err.questionId && (
                          <button
                            type="button"
                            onClick={() => {
                              setActiveQuestionId(err.questionId!);
                              const found = questions.find((q) => q.id === err.questionId);
                              if (found) setCurrentViewerPage(found.pageNumber);
                              setEditorTab('content');
                              setStep(3);
                            }}
                            className="text-xs font-bold text-blue-700 hover:underline shrink-0"
                          >
                            Sửa câu này →
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900 flex items-center gap-2">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                  Đạt kiểm tra chất lượng! Bài tập sẵn sàng lưu hoàn chỉnh và giao cho học sinh.
                  {worksheetQuality.warnings.length > 0 && (
                    <span className="text-amber-800 ml-1">
                      (Có {worksheetQuality.warnings.length} lưu ý xác nhận đáp án/dạng bài)
                    </span>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <button
                  type="button"
                  onClick={() => handleSaveWorksheet(!worksheetQuality.ready)}
                  className="p-5 rounded-2xl border border-blue-200 bg-blue-50 hover:bg-blue-100 text-left space-y-2 transition-colors"
                >
                  <Save className="w-6 h-6 text-blue-700" />
                  <h3 className="font-bold text-slate-900 text-base">
                    {worksheetQuality.ready ? 'Lưu vào Thư viện' : 'Lưu bản nháp'}
                  </h3>
                  <p className="text-sm text-slate-600">
                    {worksheetQuality.ready
                      ? 'Lưu ngoại tuyến (IndexedDB) và đồng bộ máy chủ để tái sử dụng lâu dài.'
                      : 'Lưu tạm bản nháp để tiếp tục sửa các câu hỏi còn lỗi sau.'}
                  </p>
                </button>

                <button
                  type="button"
                  disabled={!worksheetQuality.ready}
                  onClick={async () => {
                    await handleSaveWorksheet(false);
                    setActiveTab('classes');
                  }}
                  className="p-5 rounded-2xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-left space-y-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Users className="w-6 h-6 text-emerald-700" />
                  <h3 className="font-bold text-slate-900 text-base">Giao bài cho lớp</h3>
                  <p className="text-sm text-slate-600">
                    {worksheetQuality.ready
                      ? 'Tạo bản chụp cố định và giao theo lớp hoặc từng học sinh, có mã QR & thu bài.'
                      : 'Cần sửa hết lỗi nghiêm trọng ở trên trước khi giao cho học sinh.'}
                  </p>
                </button>

                <button
                  type="button"
                  disabled={exporting || !pdfBytes}
                  onClick={handleExportPreviewPdf}
                  className="p-5 rounded-2xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-left space-y-2 transition-colors disabled:opacity-50"
                >
                  <Download className="w-6 h-6 text-slate-800" />
                  <h3 className="font-bold text-slate-900 text-base">
                    {exporting ? 'Đang xuất...' : 'Xuất tệp PDF'}
                  </h3>
                  <p className="text-sm text-slate-600">
                    Giữ nguyên PDF gốc kèm lớp câu trả lời xem được trên mọi trình đọc PDF.
                  </p>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: MULTI-SUBJECT WORKSHEET LIBRARY (Section VIII) */}
      {activeTab === 'library' && (
        <div className="space-y-6">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-xl font-bold text-slate-900">
                  Thư viện bài tập ({filteredLibraryWorksheets.length}/{worksheets.length})
                </h2>
                <p className="text-sm text-slate-600">
                  Quản lý, tìm kiếm, lọc theo khối lớp, môn học, chủ đề, trạng thái và tái sử dụng toàn bộ bài tập đã lưu.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('create');
                    setStep(1);
                  }}
                  className="px-4 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold inline-flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" /> Tạo bài tập mới
                </button>
                <button
                  type="button"
                  onClick={handleCreateBlankAuthoringWorksheet}
                  className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold inline-flex items-center gap-1.5"
                >
                  <FileEdit className="w-4 h-4" /> Tự biên soạn
                </button>
              </div>
            </div>

            {/* Filter & Sort Controls */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 pt-2 border-t border-slate-100">
              <div className="lg:col-span-4 relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={librarySearch}
                  onChange={(e) => setLibrarySearch(e.target.value)}
                  placeholder="Tìm theo tên bài, chủ đề hoặc tên tệp PDF..."
                  className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-300 text-sm"
                />
              </div>
              <div className="lg:col-span-2">
                <select
                  value={libraryGradeFilter}
                  onChange={(e) => setLibraryGradeFilter(e.target.value)}
                  aria-label="Lọc theo khối lớp"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm"
                >
                  <option value="all">Tất cả khối lớp</option>
                  {ELEMENTARY_GRADES.map((g) => (
                    <option key={g} value={String(g)}>
                      Lớp {g}
                    </option>
                  ))}
                </select>
              </div>
              <div className="lg:col-span-2">
                <select
                  value={librarySubjectFilter}
                  onChange={(e) => setLibrarySubjectFilter(e.target.value)}
                  aria-label="Lọc theo môn học"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm"
                >
                  <option value="all">Tất cả môn học</option>
                  {ALL_SUBJECT_NAMES.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                  <option value="__unselected__">Chưa chọn môn</option>
                </select>
              </div>
              <div className="lg:col-span-2">
                <select
                  value={libraryStatusFilter}
                  onChange={(e) =>
                    setLibraryStatusFilter(e.target.value as 'all' | 'ready' | 'draft' | 'needs_fix')
                  }
                  aria-label="Lọc theo trạng thái"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm"
                >
                  <option value="all">Mọi trạng thái</option>
                  <option value="ready">Hoàn chỉnh</option>
                  <option value="draft">Bản nháp</option>
                  <option value="needs_fix">Cần sửa lỗi</option>
                </select>
              </div>
              <div className="lg:col-span-2">
                <select
                  value={librarySortOrder}
                  onChange={(e) => setLibrarySortOrder(e.target.value as 'newest' | 'oldest')}
                  aria-label="Sắp xếp theo ngày tạo"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm"
                >
                  <option value="newest">Mới nhất trước</option>
                  <option value="oldest">Cũ nhất trước</option>
                </select>
              </div>
            </div>
          </div>

          {/* Saved Worksheets Grid */}
          {worksheets.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-slate-500 space-y-3">
              <p className="text-base">Thư viện chưa có bài tập nào.</p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('create');
                    setStep(1);
                  }}
                  className="px-4 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold"
                >
                  Tải tệp PDF đầu tiên
                </button>
                <button
                  type="button"
                  onClick={() => setShowInteractionsModal(true)}
                  className="px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold"
                >
                  Khám phá 18 dạng tương tác
                </button>
              </div>
            </div>
          ) : filteredLibraryWorksheets.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-slate-500 space-y-3">
              <p>Không tìm thấy bài tập phù hợp với bộ lọc hiện tại.</p>
              <button
                type="button"
                onClick={() => {
                  setLibrarySearch('');
                  setLibraryGradeFilter('all');
                  setLibrarySubjectFilter('all');
                  setLibraryStatusFilter('all');
                }}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Xóa bộ lọc
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredLibraryWorksheets.map((w) => {
                const qReport = validateWorksheetQuality(w);
                return (
                  <div
                    key={w.id}
                    className="rounded-2xl border border-slate-200 bg-white p-5 flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span className="font-semibold text-slate-700">Lớp {w.grade}</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatSubjectDisplay(w.subject)}</span>
                        {w.topic && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-blue-700 font-medium">{w.topic}</span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular">
                          {w.selectedPages.length}/{w.totalPages} trang
                        </span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={
                            !qReport.ready
                              ? 'text-rose-700 font-semibold'
                              : w.isDraft
                              ? 'text-amber-700 font-semibold'
                              : 'text-emerald-700 font-semibold'
                          }
                        >
                          {!qReport.ready
                            ? `Cần sửa ${qReport.errors.length} lỗi`
                            : w.isDraft
                            ? 'Bản nháp'
                            : 'Hoàn chỉnh'}
                        </span>
                      </div>
                      <h3 className="text-lg font-bold text-slate-900">{w.title}</h3>
                      <p className="text-sm text-slate-600">
                        Tệp gốc: {w.pdfName} · {w.questions.length} câu hỏi
                      </p>
                      <p className="text-xs text-slate-400 font-mono-tabular">
                        Ngày tạo: {new Date(w.createdAt || w.updatedAt).toLocaleDateString('vi-VN')}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleOpenSavedWorksheet(w, 3)}
                          className="px-3.5 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold"
                        >
                          {!qReport.ready ? 'Mở sửa / Nhận diện lại' : 'Chỉnh sửa'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenSavedWorksheet(w, 2)}
                          className="px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50"
                        >
                          Chọn lại trang
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDuplicateWorksheet(w)}
                          className="px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1"
                          title="Sao chép thành bản mới"
                        >
                          <Copy className="w-3.5 h-3.5" /> Sao chép
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          await deleteWorksheetOffline(w.id);
                          if (authAuthenticated) {
                            await worksheetApi.remove(w.id).catch(() => {});
                          }
                          await loadLocalLibrary();
                        }}
                        className="p-2 text-slate-400 hover:text-rose-600"
                        title="Xóa bài tập"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Discreet collapsible Sample & Internal Testing Area (never prominent on home/upload) */}
          <details className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
            <summary className="cursor-pointer list-none flex items-center justify-between gap-2 text-sm font-semibold text-slate-700">
              <span>Tài liệu mẫu &amp; Kiểm thử nội bộ</span>
              <ChevronDown className="w-4 h-4 text-slate-500" />
            </summary>
            <div className="pt-4 mt-3 border-t border-slate-200 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 bg-white rounded-xl border border-slate-200 p-4">
                <div className="space-y-0.5">
                  <p className="text-sm font-bold text-slate-900">
                    Phiếu mẫu khám phá 18 dạng tương tác Tiểu học (Đa môn)
                  </p>
                  <p className="text-xs text-slate-600">
                    Tạo nhanh tài liệu PDF 3 trang để trải nghiệm trực tiếp toàn bộ 18 dạng bài tương tác và câu hỏi nhiều ý.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleCreateSampleTestPdf}
                  className="px-4 py-2 rounded-xl border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-800 text-xs font-semibold whitespace-nowrap"
                >
                  Tạo phiếu mẫu 18 dạng
                </button>
              </div>

              {vbtWorksheet && (
                <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-bold text-slate-900">
                        Bảng đối chiếu tài liệu kiểm thử đã mở: {vbtWorksheet.pdfName}
                      </p>
                      <p className="text-xs text-slate-600">
                        {vbtWorksheet.totalPages} trang · {vbtWorksheet.questions.length} câu hỏi đã nhận diện.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleOpenSavedWorksheet(vbtWorksheet, 3)}
                      className="px-3.5 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-semibold"
                    >
                      Mở kiểm tra
                    </button>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {VBT3_CHECKLIST_LESSONS.map((lesson) => {
                      const matchedCount = vbtWorksheet.questions.filter((q) =>
                        new RegExp(`bài\\s*${lesson.lessonNum}\\b`, 'i').test(q.lessonTitle)
                      ).length;
                      return (
                        <div
                          key={lesson.lessonNum}
                          className="p-2.5 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-between gap-2 text-xs"
                        >
                          <span className="font-medium text-slate-800">{lesson.title}</span>
                          <span
                            className={
                              matchedCount > 0
                                ? 'font-semibold text-emerald-700'
                                : 'text-slate-400'
                            }
                          >
                            {matchedCount > 0 ? `${matchedCount} câu` : 'Chưa chọn trang'}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </details>
        </div>
      )}

      {/* TAB 3: CLASSES & ASSIGNMENTS */}
      {activeTab === 'classes' &&
        (authAuthenticated ? (
          <ClassAndAssignmentPanel
            worksheets={worksheets}
            classes={classes}
            assignments={assignments}
            onRefreshAll={loadServerData}
            onEditWorksheet={(ws) => handleOpenSavedWorksheet(ws, 3)}
          />
        ) : (
          renderTeacherAuthGate('Lớp học & Giao bài')
        ))}

      {/* TAB 4: SUBMISSION INBOX & GRADING */}
      {activeTab === 'inbox' &&
        (authAuthenticated ? (
          <SubmissionGradingPanel
            classes={classes}
            assignments={assignments}
            worksheets={worksheets}
            submissions={submissions}
            onRefreshSubmissions={loadServerData}
          />
        ) : (
          renderTeacherAuthGate('Hộp thu bài & Chấm điểm')
        ))}

      {/* RE-ANALYZE & SIDE-BY-SIDE COMPARISON MODAL (Section IX) */}
      {compareModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4">
          <div className="w-full max-w-4xl max-h-[88vh] flex flex-col rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                  <GitCompare className="w-5 h-5 text-blue-700" />
                  So sánh bản cũ & bản nhận diện mới từ PDF gốc
                </h3>
                <p className="text-sm text-slate-600">
                  Các câu giáo viên đã xác nhận sửa tiếng Việt được tự động bảo vệ (bỏ chọn thay thế). Tích chọn từng câu muốn cập nhật; bài học sinh đã nộp không bị ảnh hưởng.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCompareModal(null)}
                className="p-2 rounded-lg text-slate-500 hover:bg-slate-100"
                aria-label="Đóng"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-3">
              {compareModal.rows.length === 0 ? (
                <p className="text-center text-slate-600 py-8">
                  Không nhận diện được câu hỏi mới trên các trang đã chọn. Dữ liệu hiện tại được giữ nguyên.
                </p>
              ) : (
                compareModal.rows.map((row, idx) => (
                  <div
                    key={row.key}
                    className={`rounded-xl border p-4 space-y-3 ${
                      row.acceptNew ? 'border-blue-400 bg-blue-50/40' : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="inline-flex items-center gap-2.5 cursor-pointer text-sm font-bold text-slate-900">
                        <input
                          type="checkbox"
                          checked={row.acceptNew}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setCompareModal((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    rows: prev.rows.map((r, i) =>
                                      i === idx ? { ...r, acceptNew: checked } : r
                                    ),
                                  }
                                : null
                            );
                          }}
                          className="w-4 h-4 accent-blue-700"
                        />
                        <span>
                          Trang {row.newQuestion.pageNumber} · {row.newQuestion.questionNumber}
                        </span>
                      </label>
                      <div className="flex items-center gap-2 text-xs">
                        {row.protectedVerified && (
                          <span className="font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
                            Đã được giáo viên xác nhận (bảo vệ)
                          </span>
                        )}
                        {!row.oldQuestion && (
                          <span className="font-semibold text-blue-700 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded">
                            Câu mới phát hiện
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1">
                        <p className="text-xs font-bold text-slate-500 uppercase">Bản hiện tại (Cũ)</p>
                        {row.oldQuestion ? (
                          <>
                            <p className="text-xs font-semibold text-slate-700">
                              Dạng: {INTERACTION_META[row.oldQuestion.interactionType].label}
                              {row.oldQuestion.subQuestions.length > 0
                                ? ` (${row.oldQuestion.subQuestions.length} ý)`
                                : ''}
                            </p>
                            <p className="text-slate-800 line-clamp-3">{row.oldQuestion.prompt}</p>
                          </>
                        ) : (
                          <p className="text-slate-400 italic">Chưa có trong bản cũ</p>
                        )}
                      </div>

                      <div className="rounded-lg border border-blue-200 bg-white p-3 space-y-1">
                        <p className="text-xs font-bold text-blue-700 uppercase">Bản nhận diện mới</p>
                        <p className="text-xs font-semibold text-blue-900">
                          Dạng: {INTERACTION_META[row.newQuestion.interactionType].label}
                          {row.newQuestion.subQuestions.length > 0
                            ? ` (${row.newQuestion.subQuestions.length} ý)`
                            : ''}
                          {row.newQuestion.config.options
                            ? ` · ${row.newQuestion.config.options.length} phương án`
                            : ''}
                          {row.newQuestion.config.leftItems
                            ? ` · ${row.newQuestion.config.leftItems.length} cặp nối`
                            : ''}
                        </p>
                        <p className="text-slate-900 line-clamp-3">{row.newQuestion.prompt}</p>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
              <span className="text-sm text-slate-600">
                Đang chọn cập nhật{' '}
                <strong className="text-blue-700">
                  {compareModal.rows.filter((r) => r.acceptNew).length}/{compareModal.rows.length}
                </strong>{' '}
                câu hỏi.
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCompareModal(null)}
                  className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700"
                >
                  Hủy giữ bản cũ
                </button>
                <button
                  type="button"
                  onClick={handleApplyComparison}
                  className="px-5 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-bold"
                >
                  Áp dụng các câu đã chọn
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 18 INTERACTION TYPES EXPLORER MODAL */}
      {showInteractionsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4">
          <div className="w-full max-w-4xl max-h-[88vh] flex flex-col rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                  <Sparkles className="w-5 h-5 text-amber-600" />
                  Khám phá 18 dạng bài tương tác Tiểu học (Lớp 1–5)
                </h3>
                <p className="text-sm text-slate-600">
                  Áp dụng linh hoạt cho Toán, Tiếng Việt, Tiếng Anh, Tự nhiên &amp; Xã hội, Khoa học, Lịch sử &amp; Địa lí, Tin học, Công nghệ và các môn năng khiếu.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowInteractionsModal(false)}
                className="p-2 rounded-lg text-slate-500 hover:bg-slate-100"
                aria-label="Đóng"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 grid grid-cols-1 md:grid-cols-2 gap-3">
              {INTERACTION_SHOWCASE_ITEMS.map((item) => {
                const meta = INTERACTION_META[item.type];
                return (
                  <div
                    key={item.type}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-slate-900">
                        {meta.code}. {meta.label}
                      </span>
                      <span
                        className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                          meta.autoGradable
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-amber-50 text-amber-800 border border-amber-200'
                        }`}
                      >
                        {meta.autoGradable ? 'Tự động chấm' : 'Giáo viên chấm'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-700 leading-relaxed">{item.classroomUse}</p>
                    <p className="text-xs text-blue-700 font-medium">
                      Phù hợp: {item.subjectExamples}
                    </p>
                  </div>
                );
              })}
            </div>

            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-slate-600">
                Mọi câu hỏi đều hỗ trợ tách thành nhiều ý (a, b, c) và gán dạng tương tác riêng cho từng ý.
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowInteractionsModal(false)}
                  className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700"
                >
                  Đóng
                </button>
                <button
                  type="button"
                  onClick={handleCreateSampleTestPdf}
                  className="px-4 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold inline-flex items-center gap-1.5"
                >
                  <Play className="w-4 h-4" /> Mở phiếu mẫu thử 18 dạng ngay
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* USER GUIDE MODAL */}
      {showGuideModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4">
          <div className="w-full max-w-2xl max-h-[86vh] flex flex-col rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <HelpCircle className="w-5 h-5 text-blue-700" />
                Hướng dẫn sử dụng PDF EDU KIDS
              </h3>
              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                className="p-2 rounded-lg text-slate-500 hover:bg-slate-100"
                aria-label="Đóng"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-6 space-y-4 text-sm text-slate-700 leading-relaxed">
              <div className="space-y-1">
                <h4 className="font-bold text-slate-900">1. Tạo bài tập từ mọi tài liệu PDF Tiểu học</h4>
                <p>
                  Tải lên sách giáo khoa, vở bài tập, phiếu bài tập hoặc đề kiểm tra PDF bất kỳ của lớp 1–5. Hệ thống giữ nguyên nội dung, hình ảnh và bảng biểu gốc của PDF, cho phép chọn từng trang hoặc khoảng trang cần giao.
                </p>
              </div>
              <div className="space-y-1">
                <h4 className="font-bold text-slate-900">2. Chỉnh sửa trực quan, không cần mã nguồn</h4>
                <p>
                  Ở Bước 3, thầy/cô có thể sửa trực tiếp đề bài, định dạng đậm/nghiêng/phân số/bảng, thêm hoặc xóa phương án, tách câu thành nhiều ý (a, b, c), đính kèm tệp âm thanh MP3/WAV cho bài nghe Tiếng Anh, và dùng OCR tiếng Việt nếu PDF gốc bị lỗi phông chữ.
                </p>
              </div>
              <div className="space-y-1">
                <h4 className="font-bold text-slate-900">3. Tự biên soạn không cần PDF có sẵn</h4>
                <p>
                  Nhấn <strong>Tự biên soạn bài tập</strong> để khởi tạo ngay phiếu mới và xây dựng câu hỏi bằng đầy đủ 18 dạng tương tác trực quan.
                </p>
              </div>
              <div className="space-y-1">
                <h4 className="font-bold text-slate-900">4. Sử dụng ngoại tuyến &amp; Giao bài trực tuyến</h4>
                <p>
                  Tất cả bước soạn, sửa, xem thử và lưu vào Thư viện hoạt động hoàn toàn trên máy mà không cần đăng nhập. Khi muốn tạo lớp học, cấp mã PIN 4 số/QR và thu bài online, thầy/cô mở mục <strong>Lớp học &amp; Giao bài</strong> để tạo mật khẩu giáo viên riêng.
                </p>
              </div>
            </div>
            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex justify-end">
              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                className="px-5 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold"
              >
                Đã hiểu
              </button>
            </div>
          </div>
        </div>
      )}

      {/* STEP 2 HIGH-RESOLUTION PAGE PREVIEW MODAL */}
      {previewModalPage !== null && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/65 p-4"
          onClick={() => setPreviewModalPage(null)}
        >
          <div
            className="w-full max-w-3xl max-h-[90vh] flex flex-col rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={previewModalPage <= 1}
                  onClick={() => void openPagePreviewModal(previewModalPage - 1)}
                  className="p-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40"
                  aria-label="Trang trước"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <h3 className="text-base font-bold text-slate-900 font-mono-tabular">
                  Xem trước Trang {previewModalPage} / {totalPages}
                </h3>
                <button
                  type="button"
                  disabled={previewModalPage >= totalPages}
                  onClick={() => void openPagePreviewModal(previewModalPage + 1)}
                  className="p-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40"
                  aria-label="Trang sau"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => togglePageSelection(previewModalPage)}
                  className={`px-3.5 py-2 rounded-xl text-sm font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                    selectedPages.includes(previewModalPage)
                      ? 'bg-blue-700 hover:bg-blue-800 text-white'
                      : 'border border-blue-300 bg-blue-50 hover:bg-blue-100 text-blue-800'
                  }`}
                >
                  <Check className="w-4 h-4" />
                  {selectedPages.includes(previewModalPage) ? 'Đã chọn trang này' : 'Chọn trang này'}
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewModalPage(null)}
                  className="p-2 rounded-lg text-slate-500 hover:bg-slate-100"
                  aria-label="Đóng xem trước"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto bg-slate-100 p-4 flex items-center justify-center min-h-[380px]">
              {previewModalUrl ? (
                <img
                  src={previewModalUrl}
                  alt={`Xem trước trang ${previewModalPage}`}
                  className="max-w-full h-auto rounded-lg shadow bg-white border border-slate-200"
                />
              ) : (
                <p className="text-sm text-slate-500">
                  {previewModalLoading ? 'Đang hiển thị trang PDF...' : 'Không thể hiển thị trang này.'}
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
