import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Database,
  Edit3,
  FileSearch,
  FileText,
  Layers,
  Loader2,
  Search,
  Sparkles,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { useData } from '../context/DataContext.tsx';
import { formatBytes, SUBJECT_OPTIONS } from '../lib/utils.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import type { DocumentChunk, NavSection, StudyMaterial } from '../types.ts';

interface MaterialsViewProps {
  onNavigate: (section: NavSection, subTab?: string) => void;
  globalSearch: string;
  registerGuard?: (guard: (() => string | null) | null) => void;
}

export function MaterialsView({ onNavigate, globalSearch, registerGuard }: MaterialsViewProps) {
  const {
    materials,
    uploadJobs,
    startMaterialUpload,
    cancelMaterialUpload,
    dismissUploadJob,
    renameMaterial,
    deleteMaterial,
    searchRagChunks,
  } = useData();
  const deferredSearch = useDeferredValue(globalSearch);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedSubject, setSelectedSubject] = useState('Mathematics');
  const [filterSubject, setFilterSubject] = useState('All');
  const [dragActive, setDragActive] = useState(false);
  const [uploadNoticeError, setUploadNoticeError] = useState('');

  // RAG search
  const [ragQuery, setRagQuery] = useState('');
  const [ragBusy, setRagBusy] = useState(false);
  const [ragResults, setRagResults] = useState<DocumentChunk[] | null>(null);
  const [ragError, setRagError] = useState('');

  // Inspector / Rename modals
  const [inspectMaterial, setInspectMaterial] = useState<StudyMaterial | null>(null);
  const [renameTarget, setRenameTarget] = useState<StudyMaterial | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [renameSubject, setRenameSubject] = useState('');
  const [confirmDiscardRename, setConfirmDiscardRename] = useState(false);

  const isRenameDirty = Boolean(
    renameTarget &&
      (renameTitle.trim() !== renameTarget.title || renameSubject !== renameTarget.subject)
  );

  const requestCloseRename = () => {
    if (isRenameDirty) {
      setConfirmDiscardRename(true);
    } else {
      setRenameTarget(null);
    }
  };

  // Register navigation guard only for unsaved rename edits (uploads continue in background)
  const guardStateRef = useRef({ isRenameDirty });
  guardStateRef.current = { isRenameDirty };
  const registerGuardRef = useRef(registerGuard);
  registerGuardRef.current = registerGuard;
  useEffect(() => {
    registerGuardRef.current?.(() => {
      if (guardStateRef.current.isRenameDirty) {
        return 'You have unsaved changes to a material title or subject. Discard them and leave?';
      }
      return null;
    });
    return () => registerGuardRef.current?.(null);
  }, []);

  // Escape key closes open modals
  useEffect(() => {
    if (!inspectMaterial && !renameTarget) return;
    if (confirmDiscardRename) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (renameTarget) {
          requestCloseRename();
        } else if (inspectMaterial) {
          setInspectMaterial(null);
        }
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [inspectMaterial, renameTarget, confirmDiscardRename, isRenameDirty]);

  const subjectsInLibrary = useMemo(() => {
    const s = new Set<string>(['All']);
    materials.forEach((m) => s.add(m.subject));
    return [...s];
  }, [materials]);

  const filteredMaterials = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return materials.filter((m) => {
      if (filterSubject !== 'All' && m.subject !== filterSubject) return false;
      if (!q) return true;
      return (
        m.title.toLowerCase().includes(q) ||
        m.subject.toLowerCase().includes(q) ||
        m.fileName.toLowerCase().includes(q)
      );
    });
  }, [materials, filterSubject, deferredSearch]);

  const activeUploadCount = useMemo(
    () =>
      uploadJobs.filter(
        (j) => j.status === 'uploading' || j.status === 'extracting' || j.status === 'indexing'
      ).length,
    [uploadJobs]
  );

  const handleUploadFile = (file: File) => {
    setUploadNoticeError('');
    const result = startMaterialUpload(file, selectedSubject);
    if (!result.started && result.error) {
      setUploadNoticeError(result.error);
    }
  };

  const handleRagSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ragQuery.trim()) return;
    setRagError('');
    setRagBusy(true);
    try {
      const results = await searchRagChunks(ragQuery.trim(), undefined, 6);
      setRagResults(results);
    } catch (err) {
      setRagError(err instanceof Error ? err.message : 'Semantic search failed.');
    } finally {
      setRagBusy(false);
    }
  };

  const handleSaveRename = async () => {
    if (!renameTarget || !renameTitle.trim()) return;
    await renameMaterial(renameTarget.id, renameTitle.trim(), renameSubject);
    setRenameTarget(null);
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#141A33] dark:text-white tracking-tight">
            My Materials &amp; RAG Library
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Upload PDFs, DOCX, PPTX, TXT, or scanned notes — indexed with Google Gemini embeddings for grounded AI answers.
          </p>
        </div>
        <button
          onClick={() => onNavigate('studio')}
          className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#6D4AFF] text-white text-sm font-semibold inline-flex items-center gap-2 shadow-md shadow-indigo-500/20 hover:opacity-95 transition cursor-pointer"
        >
          <Sparkles className="w-4 h-4" />
          Open AI Studio
        </button>
      </div>

      {/* Upload Dropzone Card */}
      <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2 text-sm font-bold text-[#141A33] dark:text-white">
            <UploadCloud className="w-5 h-5 text-[#4F46E5]" />
            <span>Upload Study Material</span>
          </div>
          <div className="flex items-center gap-2">
            <label className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Subject:
            </label>
            <select
              value={selectedSubject}
              onChange={(e) => setSelectedSubject(e.target.value)}
              className="h-9 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
            >
              {SUBJECT_OPTIONS.map((subj) => (
                <option key={subj} value={subj}>
                  {subj}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            const f = e.dataTransfer.files?.[0];
            if (f) void handleUploadFile(f);
          }}
          className={`rounded-2xl border-2 border-dashed p-8 text-center transition ${
            dragActive
              ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-500/10'
              : 'border-indigo-200 dark:border-indigo-500/30 bg-[#F8F9FE] dark:bg-indigo-500/[0.04]'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.docx,.pptx,.txt,.png,.jpg,.jpeg,.webp"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleUploadFile(f);
              e.target.value = '';
            }}
          />
          <div className="w-14 h-14 rounded-2xl bg-indigo-100 dark:bg-indigo-500/20 text-[#4F46E5] mx-auto flex items-center justify-center">
            {activeUploadCount > 0 ? (
              <Loader2 className="w-7 h-7 animate-spin" />
            ) : (
              <UploadCloud className="w-7 h-7" />
            )}
          </div>
          <div className="mt-3 text-sm font-bold text-[#141A33] dark:text-white">
            {activeUploadCount > 0
              ? `Processing ${activeUploadCount} file(s) in background — you can continue studying`
              : 'Drop your study file here, or browse'}
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Supports PDF (with AI OCR for scanned pages), DOCX, PPTX, TXT, PNG/JPG notes · Max 20 MB
          </p>

          <button
            onClick={() => fileInputRef.current?.click()}
            className="mt-4 px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#3B5BFF] to-[#6B3DF5] text-white text-xs font-semibold shadow-md shadow-indigo-500/20 hover:opacity-95 transition cursor-pointer"
          >
            {activeUploadCount > 0 ? 'Add Another File' : 'Select File to Upload'}
          </button>
        </div>

        {uploadNoticeError && (
          <div className="mt-4 p-3 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{uploadNoticeError}</span>
            </div>
            <button
              type="button"
              onClick={() => setUploadNoticeError('')}
              aria-label="Dismiss error"
              className="p-1 rounded-lg hover:bg-rose-100 dark:hover:bg-rose-500/20 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {uploadJobs.length > 0 && (
          <div className="mt-4 space-y-2">
            {uploadJobs.map((job) => {
              const isRunning =
                job.status === 'uploading' ||
                job.status === 'extracting' ||
                job.status === 'indexing';
              return (
                <div
                  key={job.id}
                  className={`p-3 rounded-xl border text-xs ${
                    job.status === 'error'
                      ? 'bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300'
                      : job.status === 'done'
                      ? 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                      : job.status === 'cancelled'
                      ? 'bg-slate-50 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400'
                      : 'bg-indigo-50/50 dark:bg-indigo-500/10 border-indigo-200/80 dark:border-indigo-500/30 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2 min-w-0">
                      {isRunning ? (
                        <Loader2 className="w-4 h-4 animate-spin text-indigo-600 shrink-0 mt-0.5" />
                      ) : job.status === 'done' ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                      ) : (
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0">
                        <div className="font-semibold truncate">{job.fileName}</div>
                        <div className="mt-0.5 opacity-90">
                          {job.status === 'done' && job.message
                            ? job.message
                            : job.status === 'error'
                            ? job.error || 'Failed to process material.'
                            : job.stageLabel}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        isRunning ? cancelMaterialUpload(job.id) : dismissUploadJob(job.id)
                      }
                      aria-label={isRunning ? 'Cancel upload' : 'Dismiss job'}
                      className="p-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  {job.status === 'uploading' && job.uploadPercent !== null && (
                    <div className="mt-2">
                      <div className="h-1.5 rounded-full bg-indigo-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-[#2563EB] to-[#6D4AFF] transition-all duration-150"
                          style={{ width: `${job.uploadPercent}%` }}
                        />
                      </div>
                      <div className="mt-1 flex items-center justify-between text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums">
                        <span>
                          {formatBytes(job.bytesTransferred)} / {formatBytes(job.totalBytes)}
                        </span>
                        <span>{job.uploadPercent}% uploaded</span>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Semantic RAG Search */}
      <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-5 shadow-sm">
        <div className="flex items-center gap-2 text-sm font-bold text-[#141A33] dark:text-white mb-3">
          <FileSearch className="w-4 h-4 text-[#4F46E5]" />
          <span>Semantic Knowledge Search (RAG Embeddings)</span>
        </div>
        <form onSubmit={handleRagSearch} className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={ragQuery}
              onChange={(e) => setRagQuery(e.target.value)}
              placeholder="Ask for a concept across all uploaded notes (e.g. backpropagation gradient rule)..."
              className="w-full h-10 pl-10 pr-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-[#0F152B] text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
            />
          </div>
          <button
            type="submit"
            disabled={ragBusy || materials.length === 0}
            className="h-10 px-5 rounded-xl bg-[#141A33] dark:bg-indigo-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            {ragBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Database className="w-4 h-4" />}
            Search Library
          </button>
        </form>
        {ragError && (
          <div className="mt-2 flex items-center justify-between gap-2 text-xs text-rose-600">
            <span>{ragError}</span>
            <button
              type="button"
              onClick={() => setRagError('')}
              aria-label="Dismiss search error"
              className="p-0.5 rounded hover:bg-rose-50 dark:hover:bg-rose-500/10 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {ragResults && (
          <div className="mt-4 space-y-2.5 animate-section-fade">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Search Results ({ragResults.length})
              </span>
              <button
                type="button"
                onClick={() => setRagResults(null)}
                aria-label="Close search results"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold text-slate-500 hover:text-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                Close
              </button>
            </div>
            {ragResults.length === 0 ? (
              <div className="text-xs text-slate-500 dark:text-slate-400">
                No matching passages found in your uploaded documents.
              </div>
            ) : (
              ragResults.map((chunk) => (
                <div
                  key={`${chunk.materialId}-${chunk.id}`}
                  className="p-3.5 rounded-xl bg-indigo-50/50 dark:bg-indigo-500/10 border border-indigo-100 dark:border-indigo-500/20"
                >
                  <div className="flex items-center justify-between text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 mb-1">
                    <span>
                      {chunk.materialTitle || 'Material'} · Page {chunk.pageNumber ?? 1}
                    </span>
                    <span className="text-slate-500 dark:text-slate-400">{chunk.chapter}</span>
                  </div>
                  <p className="text-xs text-slate-700 dark:text-slate-200 leading-relaxed line-clamp-3">
                    {chunk.text}
                  </p>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Subject Filters + Library List */}
      <div>
        <div className="flex flex-wrap items-center gap-1.5 mb-4">
          {subjectsInLibrary.map((subj) => (
            <button
              key={subj}
              onClick={() => setFilterSubject(subj)}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                filterSubject === subj
                  ? 'bg-[#4F46E5] text-white shadow-sm'
                  : 'bg-white dark:bg-[#131932] text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:border-indigo-300'
              }`}
            >
              {subj}
            </button>
          ))}
        </div>

        {filteredMaterials.length === 0 ? (
          <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 p-10 text-center">
            <BookOpen className="w-10 h-10 text-indigo-300 mx-auto mb-2" />
            <div className="text-sm font-bold text-[#141A33] dark:text-white">
              No study materials yet
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Upload your first textbook chapter, lecture slide deck, or notes above.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {filteredMaterials.map((m) => {
              const qr = m.qualityReport;
              return (
                <div
                  key={m.id}
                  className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-5 shadow-sm flex flex-col justify-between gap-4"
                >
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-500/15 text-[#4F46E5] dark:text-indigo-300 flex items-center justify-center shrink-0">
                        <FileText className="w-5 h-5" />
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => {
                            setRenameTarget(m);
                            setRenameTitle(m.title);
                            setRenameSubject(m.subject);
                          }}
                          aria-label="Rename material"
                          className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => void deleteMaterial(m.id)}
                          aria-label="Delete material"
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <h3 className="mt-3 text-[15px] font-bold text-[#141A33] dark:text-white leading-snug line-clamp-2">
                      {m.title}
                    </h3>
                    <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      {m.subject} · {m.fileType.toUpperCase()} · {formatBytes(m.fileSize)}
                    </div>

                    <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                      <div className="rounded-xl bg-slate-50 dark:bg-[#0F152B] py-2">
                        <div className="text-xs font-bold text-slate-900 dark:text-white tabular-nums">
                          {m.pageCount ?? 1}
                        </div>
                        <div className="text-[10.5px] text-slate-500">Pages</div>
                      </div>
                      <div className="rounded-xl bg-slate-50 dark:bg-[#0F152B] py-2">
                        <div className="text-xs font-bold text-slate-900 dark:text-white tabular-nums">
                          {m.chunkCount ?? 0}
                        </div>
                        <div className="text-[10.5px] text-slate-500">Chunks</div>
                      </div>
                      <div className="rounded-xl bg-slate-50 dark:bg-[#0F152B] py-2">
                        <div className="text-xs font-bold text-emerald-600 dark:text-emerald-400 capitalize">
                          {qr?.score ?? 'high'}
                        </div>
                        <div className="text-[10.5px] text-slate-500">Quality</div>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <button
                      onClick={() => setInspectMaterial(m)}
                      className="flex-1 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                    >
                      Quality Report
                    </button>
                    <button
                      onClick={() => onNavigate('studio')}
                      className="flex-1 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <span>Study</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Quality Report Modal */}
      {inspectMaterial && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs animate-modal-backdrop"
          onClick={() => setInspectMaterial(null)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="max-w-lg w-full rounded-3xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 shadow-2xl p-6 max-h-[85vh] overflow-y-auto animate-modal-panel"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                  Document Quality Report
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {inspectMaterial.fileName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectMaterial(null)}
                aria-label="Close quality report"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#0F152B]">
                <span className="text-slate-500">Extraction Method</span>
                <div className="font-bold text-slate-900 dark:text-white mt-0.5 capitalize">
                  {inspectMaterial.qualityReport?.extractionMethod === 'ocr_gemini'
                    ? 'AI OCR Extraction'
                    : 'Native Text Parser'}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#0F152B]">
                <span className="text-slate-500">Readable / Empty Pages</span>
                <div className="font-bold text-slate-900 dark:text-white mt-0.5 tabular-nums">
                  {inspectMaterial.qualityReport?.readablePages ?? inspectMaterial.pageCount ?? 1} /{' '}
                  {inspectMaterial.qualityReport?.emptyPages ?? 0}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#0F152B]">
                <span className="text-slate-500">Total Words</span>
                <div className="font-bold text-slate-900 dark:text-white mt-0.5 tabular-nums">
                  {(inspectMaterial.wordCount ?? 0).toLocaleString()}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#0F152B]">
                <span className="text-slate-500">Deduplicated Passages</span>
                <div className="font-bold text-slate-900 dark:text-white mt-0.5 tabular-nums">
                  {inspectMaterial.qualityReport?.duplicateChunks ?? 0}
                </div>
              </div>
            </div>

            {(inspectMaterial.chapters ?? []).length > 0 && (
              <div className="mt-4">
                <div className="text-xs font-bold text-slate-800 dark:text-slate-200 mb-2">
                  Detected Chapters &amp; Sections
                </div>
                <div className="space-y-1 max-h-40 overflow-y-auto">
                  {inspectMaterial.chapters?.map((ch, i) => (
                    <div
                      key={i}
                      className="text-xs px-3 py-1.5 rounded-lg bg-indigo-50/70 dark:bg-indigo-500/10 text-slate-700 dark:text-slate-300"
                    >
                      {ch}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {(inspectMaterial.qualityReport?.warnings ?? []).length > 0 && (
              <div className="mt-4 p-3 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30">
                <div className="text-xs font-bold text-amber-800 dark:text-amber-200 mb-1">
                  Processing Notes
                </div>
                <ul className="list-disc pl-4 space-y-1 text-xs text-amber-700 dark:text-amber-300">
                  {inspectMaterial.qualityReport?.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => {
                  setInspectMaterial(null);
                  onNavigate('flashcards');
                }}
                className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5" />
                Generate Flashcards
              </button>
              <button
                onClick={() => setInspectMaterial(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rename Modal */}
      {renameTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs animate-modal-backdrop"
          onClick={requestCloseRename}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="max-w-sm w-full rounded-2xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 p-5 shadow-2xl animate-modal-panel"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 mb-4">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Edit Material Details
              </h3>
              <button
                type="button"
                onClick={requestCloseRename}
                aria-label="Close edit dialog"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <input
                value={renameTitle}
                onChange={(e) => setRenameTitle(e.target.value)}
                placeholder="Document title"
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0F152B] text-sm"
              />
              <select
                value={renameSubject}
                onChange={(e) => setRenameSubject(e.target.value)}
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0F152B] text-sm"
              >
                {SUBJECT_OPTIONS.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={requestCloseRename}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleSaveRename()}
                className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold cursor-pointer"
              >
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmDiscardRename}
        title="Discard edits?"
        message="You have unsaved changes to this material's details. Closing will discard them."
        confirmLabel="Discard"
        cancelLabel="Keep Editing"
        variant="danger"
        onConfirm={() => {
          setConfirmDiscardRename(false);
          setRenameTarget(null);
        }}
        onCancel={() => setConfirmDiscardRename(false)}
      />
    </div>
  );
}
