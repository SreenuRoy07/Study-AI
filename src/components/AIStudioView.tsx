import { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  BookOpen,
  Bot,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileSpreadsheet,
  HelpCircle,
  Loader2,
  Mic,
  MicOff,
  Network,
  Printer,
  RefreshCw,
  Save,
  Send,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { useData } from '../context/DataContext.tsx';
import {
  analyzeExamPaper,
  evaluateFeynman,
  generateImportantQuestions,
  generateMindMap,
  generateSummary,
  sampleContext,
  streamNotes,
  streamTutorChat,
  synthesizeSpeech,
  transcribeAudio,
} from '../lib/api.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import type { LanguageCode, SourceCitation, StudyArtifact } from '../types.ts';

type StudioTab = 'tutor' | 'summarizer' | 'notes' | 'mindmap' | 'questions' | 'feynman';

interface ChatMsg {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  sources?: SourceCitation[];
  viaVoice?: boolean;
}

interface MindMapData {
  centralTopic: string;
  overview: string;
  branches: Array<{
    id: string;
    label: string;
    summary: string;
    color?: string;
    children: Array<{ label: string; detail: string }>;
  }>;
}

const BRANCH_COLORS = ['#2563EB', '#6D4AFF', '#10B981', '#F59E0B', '#EC4899', '#0EA5E9'];

interface AIStudioViewProps {
  initialTab?: string;
  onCloseSection?: () => void;
  registerGuard?: (guard: (() => string | null) | null) => void;
}

export function AIStudioView({
  initialTab = 'tutor',
  onCloseSection,
  registerGuard,
}: AIStudioViewProps) {
  const { profile, addStudyMinutes } = useAuth();
  const { materials, artifacts, topicMastery, loadMaterialChunks, saveArtifact, deleteArtifact } = useData();
  const weakTopicNames = useMemo(
    () => topicMastery.filter((t) => t.isWeak).map((t) => t.topic).slice(0, 8),
    [topicMastery]
  );

  const validTabs: StudioTab[] = ['tutor', 'summarizer', 'notes', 'mindmap', 'questions', 'feynman'];
  const [tab, setTab] = useState<StudioTab>(
    validTabs.includes(initialTab as StudioTab) ? (initialTab as StudioTab) : 'tutor'
  );
  const [selectedMaterialId, setSelectedMaterialId] = useState<string>('');
  const [selectedChapter, setSelectedChapter] = useState<string>('');
  const [customContext, setCustomContext] = useState('');
  const [busy, setBusy] = useState(false);
  const [busyStage, setBusyStage] = useState('');
  const [error, setError] = useState('');
  const [savedNotice, setSavedNotice] = useState('');

  // Tutor & Voice state
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [tutorInput, setTutorInput] = useState('');
  const [tutorLevel, setTutorLevel] = useState<'beginner' | 'intermediate' | 'advanced' | 'eli10'>('intermediate');
  const [tutorStyle, setTutorStyle] = useState<'standard' | 'step_by_step' | 'analogy' | 'compare'>('standard');
  const [language, setLanguage] = useState<LanguageCode>(profile?.preferredLanguage ?? 'en');
  const [streaming, setStreaming] = useState(false);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [voiceError, setVoiceError] = useState('');
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Summarizer state
  const [summaryType, setSummaryType] = useState<'concise' | 'detailed' | 'chapter' | 'exam'>('concise');
  const [summaryDiff, setSummaryDiff] = useState<'beginner' | 'intermediate' | 'advanced'>('intermediate');
  const [summaryLength, setSummaryLength] = useState<'short' | 'medium' | 'long'>('medium');
  const [summaryResult, setSummaryResult] = useState<{
    headline: string;
    overview: string;
    keyPoints: string[];
    definitions: Array<{ term: string; definition: string }>;
    conclusions?: string[];
    revisionNotes: string[];
    examTips: string[];
    missingFromSource?: string[];
  } | null>(null);

  // Notes state (3 professional academic modes)
  const [noteStyle, setNoteStyle] = useState<'comprehensive' | 'exam_oriented' | 'quick_revision'>('comprehensive');
  const [noteLevel, setNoteLevel] = useState<'beginner' | 'intermediate' | 'advanced'>('intermediate');
  const [notesText, setNotesText] = useState('');
  const [notesSavedSnapshot, setNotesSavedSnapshot] = useState('');
  const [notesTitle, setNotesTitle] = useState('');
  const [notesCopied, setNotesCopied] = useState(false);
  const [notesStatus, setNotesStatus] = useState('');
  const [confirmClearNotes, setConfirmClearNotes] = useState(false);

  // Artifact preview modal
  const [previewArtifact, setPreviewArtifact] = useState<StudyArtifact | null>(null);

  // Mind Map state
  const [mindMap, setMindMap] = useState<MindMapData | null>(null);
  const [expandedBranches, setExpandedBranches] = useState<Record<string, boolean>>({});

  // Questions & Exam Paper Analyzer state
  const [qMode, setQMode] = useState<'questions' | 'exam_paper'>('questions');
  const [qCount, setQCount] = useState(8);
  const [generatedQuestions, setGeneratedQuestions] = useState<
    Array<{
      type: string;
      difficulty: string;
      marks: number;
      topic: string;
      question: string;
      modelAnswer: string;
    }>
  >([]);
  const [revealedAns, setRevealedAns] = useState<Record<number, boolean>>({});
  const [examAnalysis, setExamAnalysis] = useState<{
    summary: string;
    repeatedTopics: Array<{ topic: string; frequency: string; priority: string; pattern: string }>;
    questionPatterns: string[];
    inferredPredictions?: string[];
    revisionChecklist: string[];
  } | null>(null);

  // Feynman state
  const [feynmanTopic, setFeynmanTopic] = useState('');
  const [feynmanText, setFeynmanText] = useState('');
  const [feynmanResult, setFeynmanResult] = useState<{
    accuracyScore: number;
    clarityScore: number;
    strengths: string[];
    missingConcepts: string[];
    misconceptions: string[];
    improvedExplanation: string;
    nextTip: string;
  } | null>(null);

  useEffect(() => {
    if (validTabs.includes(initialTab as StudioTab)) {
      setTab(initialTab as StudioTab);
    }
  }, [initialTab]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streaming]);

  const isNotesDirty = notesText.trim().length > 0 && notesText !== notesSavedSnapshot;
  const guardRef = useRef({ isNotesDirty, streaming });
  guardRef.current = { isNotesDirty, streaming };
  const registerGuardRef = useRef(registerGuard);
  registerGuardRef.current = registerGuard;
  useEffect(() => {
    registerGuardRef.current?.(() => {
      if (guardRef.current.streaming) {
        return 'The AI Tutor is currently streaming a response. Leaving now will stop the response.';
      }
      if (guardRef.current.isNotesDirty) {
        return 'You have unsaved edits in your generated notes. Leave without saving?';
      }
      return null;
    });
    return () => registerGuardRef.current?.(null);
  }, []);

  useEffect(() => {
    if (!previewArtifact) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewArtifact(null);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [previewArtifact]);

  useEffect(() => {
    return () => {
      stopPlayback();
      abortRef.current?.abort();
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stream.getTracks().forEach((t) => t.stop());
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore teardown errors
        }
      }
    };
  }, []);

  const selectedMaterial = useMemo(
    () => materials.find((m) => m.id === selectedMaterialId) ?? null,
    [materials, selectedMaterialId]
  );

  const resolveContext = async (maxChars = 20000): Promise<{ title: string; text: string; subject: string }> => {
    if (selectedMaterial) {
      const allChunks = await loadMaterialChunks(selectedMaterial.id);
      const filteredChunks = selectedChapter
        ? allChunks.filter((c) => c.chapter === selectedChapter)
        : allChunks;
      const chunksToUse = filteredChunks.length > 0 ? filteredChunks : allChunks;
      const joined = chunksToUse
        .map((c) => {
          const ch = c.chapter && c.chapter !== 'Section 1' ? ` | ${c.chapter}` : '';
          return `[p.${c.pageNumber ?? 1}${ch}] ${c.text}`;
        })
        .join('\n\n');
      const raw = joined || selectedMaterial.excerpt || '';
      return {
        title: selectedChapter
          ? `${selectedMaterial.title} — ${selectedChapter}`
          : selectedMaterial.title,
        subject: selectedMaterial.subject,
        text: selectedChapter ? raw.slice(0, maxChars) : sampleContext(raw, maxChars),
      };
    }
    return {
      title: 'Study Notes',
      subject: 'General',
      text: sampleContext(customContext.trim(), maxChars),
    };
  };

  const stopPlayback = () => {
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current.src = '';
      audioElRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setSpeakingMsgId(null);
  };

  const speakMessage = async (msgId: string, text: string) => {
    stopPlayback();
    setVoiceError('');
    setSpeakingMsgId(msgId);

    try {
      const res = await synthesizeSpeech({ text, language, voice: 'Kore' });
      const audio = new Audio(`data:${res.mimeType};base64,${res.audioBase64}`);
      audioElRef.current = audio;
      audio.onended = () => setSpeakingMsgId(null);
      audio.onerror = () => setSpeakingMsgId(null);
      await audio.play();
    } catch {
      // Graceful browser SpeechSynthesis fallback
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        const plain = text.replace(/\[Source\s+\d+\]/gi, '').replace(/[#*_`>]/g, '');
        const utter = new SpeechSynthesisUtterance(plain);
        utter.lang = language === 'hi' ? 'hi-IN' : language === 'te' ? 'te-IN' : 'en-US';
        utter.rate = 0.98;
        utter.onend = () => setSpeakingMsgId(null);
        utter.onerror = () => setSpeakingMsgId(null);
        window.speechSynthesis.speak(utter);
      } else {
        setVoiceError('Audio playback is unavailable in this browser.');
        setSpeakingMsgId(null);
      }
    }
  };

  const handleSendTutor = async (overrideText?: string, viaVoice = false) => {
    const question = (overrideText ?? tutorInput).trim();
    if (!question || streaming) return;
    setError('');
    setVoiceError('');
    setTutorInput('');

    const userMsg: ChatMsg = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: question,
      viaVoice,
    };
    const botId = `a_${Date.now()}`;
    const botMsg: ChatMsg = { id: botId, role: 'assistant', text: '', sources: [] };
    const priorHistory = messages.slice(-6).map((m) => ({ role: m.role, text: m.text.slice(0, 1200) }));

    setMessages((prev) => [...prev, userMsg, botMsg]);
    setStreaming(true);

    try {
      let candidateChunks: Array<{
        materialTitle?: string;
        pageNumber?: number;
        chapter?: string;
        text: string;
        embedding?: number[];
      }> = [];
      if (selectedMaterialId) {
        const all = await loadMaterialChunks(selectedMaterialId);
        const chapterFiltered = selectedChapter
          ? all.filter((c) => c.chapter === selectedChapter)
          : all;
        candidateChunks = chapterFiltered.length > 0 ? chapterFiltered : all;
      } else if (materials.length > 0) {
        const firstTwo = materials.slice(0, 2);
        const groups = await Promise.all(firstTwo.map((m) => loadMaterialChunks(m.id)));
        candidateChunks = groups.flat().slice(0, 60);
      }

      abortRef.current = new AbortController();
      let fullReply = '';

      await streamTutorChat(
        {
          question,
          history: priorHistory,
          chunks: candidateChunks.map((c) => ({
            materialTitle: c.materialTitle,
            pageNumber: c.pageNumber,
            chapter: c.chapter,
            text: c.text,
            embedding: c.embedding,
          })),
          level: tutorLevel,
          style: tutorStyle,
          language,
          weakTopics: weakTopicNames,
          learningGoal: profile?.studyGoal,
        },
        {
          onSources: (sources) => {
            setMessages((prev) =>
              prev.map((m) => (m.id === botId ? { ...m, sources } : m))
            );
          },
          onDelta: (delta) => {
            fullReply += delta;
            setMessages((prev) =>
              prev.map((m) => (m.id === botId ? { ...m, text: fullReply } : m))
            );
          },
          onDone: () => {
            void addStudyMinutes(2);
            if ((viaVoice || autoSpeak) && fullReply.trim()) {
              void speakMessage(botId, fullReply);
            }
          },
        },
        abortRef.current.signal
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        const msg = err instanceof Error ? err.message : 'AI Tutor failed to respond.';
        setError(msg);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === botId
              ? { ...m, text: `I ran into an error: ${msg}` }
              : m
          )
        );
      }
    } finally {
      setStreaming(false);
    }
  };

  const toggleRecording = async () => {
    setVoiceError('');
    if (recording && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setRecording(false);
      return;
    }

    stopPlayback();
    if (!navigator.mediaDevices?.getUserMedia) {
      setVoiceError('Microphone recording is not supported in this browser. You can type your question instead.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : 'audio/mp4';
      const recorder = new MediaRecorder(stream, { mimeType });
      mediaRecorderRef.current = recorder;
      audioChunksRef.current = [];

      recorder.ondataavailable = (evt) => {
        if (evt.data.size > 0) audioChunksRef.current.push(evt.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(audioChunksRef.current, { type: mimeType });
        if (blob.size < 400) {
          setVoiceError('No speech detected. Hold or speak clearly and try again.');
          return;
        }
        setTranscribing(true);
        try {
          const base64 = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
              const str = String(reader.result || '');
              resolve(str.split(',')[1] || '');
            };
            reader.onerror = () => reject(new Error('Audio encoding failed.'));
            reader.readAsDataURL(blob);
          });
          const res = await transcribeAudio({
            audioBase64: base64,
            mimeType: mimeType.split(';')[0],
            language,
          });
          if (res.text) {
            setTutorInput(res.text);
            await handleSendTutor(res.text, true);
          } else {
            setVoiceError('Could not transcribe clearly. Please try again or type your question.');
          }
        } catch (err) {
          setVoiceError(err instanceof Error ? err.message : 'Voice transcription failed.');
        } finally {
          setTranscribing(false);
        }
      };

      recorder.start();
      setRecording(true);
    } catch (err) {
      setVoiceError(
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'Microphone permission was denied. Allow microphone access in your browser settings or type below.'
          : 'Could not start microphone. Please type your question below.'
      );
    }
  };

  const runSummarizer = async (forceRegenerate = false) => {
    if (busy) return;
    setError('');
    setSavedNotice('');
    setBusy(true);
    setBusyStage('Loading source material…');
    abortRef.current?.abort();
    abortRef.current = new AbortController();
    try {
      const ctx = await resolveContext(16000);
      if (ctx.text.length < 15) {
        throw new Error('Select an uploaded material or paste at least a short paragraph of study notes.');
      }
      setBusyStage('Synthesizing structured summary…');
      const data = await generateSummary(
        {
          title: ctx.title,
          context: ctx.text,
          summaryType,
          difficulty: summaryDiff,
          length: summaryLength,
          weakTopics: weakTopicNames,
          forceRegenerate,
        },
        abortRef.current.signal
      );
      setSummaryResult(data);
      void addStudyMinutes(3);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'Summarization failed.');
      }
    } finally {
      setBusy(false);
      setBusyStage('');
    }
  };

  const runNotes = async (forceRegenerate = false) => {
    if (busy) return;
    setError('');
    setSavedNotice('');
    setNotesStatus('');
    setBusy(true);
    setBusyStage('Loading source material…');
    try {
      const maxChars = noteStyle === 'comprehensive' ? 24000 : noteStyle === 'exam_oriented' ? 20000 : 16000;
      const ctx = await resolveContext(maxChars);
      if (ctx.text.length < 15) {
        throw new Error('Select an uploaded material or paste study text first.');
      }
      const modeLabel =
        noteStyle === 'exam_oriented'
          ? 'Exam-Oriented Notes'
          : noteStyle === 'quick_revision'
          ? 'Quick Revision Notes'
          : 'Comprehensive Notes';
      setNotesTitle(`${ctx.title} — ${modeLabel}`);
      setNotesText('');
      setNotesSavedSnapshot('');
      setBusyStage('Streaming academic notes…');
      abortRef.current?.abort();
      abortRef.current = new AbortController();

      let acc = '';
      await streamNotes(
        {
          title: ctx.title,
          context: ctx.text,
          noteStyle,
          learningLevel: noteLevel,
          weakTopics: weakTopicNames,
          chapterLabel: selectedChapter || undefined,
          forceRegenerate,
        },
        {
          onDelta: (delta) => {
            acc += delta;
            setNotesText(acc);
          },
          onDone: (meta) => {
            setNotesSavedSnapshot(acc);
            setNotesStatus(
              meta?.cached
                ? 'Loaded from cache'
                : meta?.incomplete
                ? 'Stream ended early — partial notes preserved (click Regenerate to retry)'
                : 'Notes complete'
            );
            void addStudyMinutes(3);
          },
        },
        abortRef.current.signal
      );
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        setNotesStatus('Generation stopped — partial notes preserved');
      } else {
        setError(err instanceof Error ? err.message : 'Note generation failed.');
      }
    } finally {
      setBusy(false);
      setBusyStage('');
    }
  };

  const handleCopyNotes = async () => {
    if (!notesText.trim()) return;
    try {
      await navigator.clipboard.writeText(notesText);
      setNotesCopied(true);
      setTimeout(() => setNotesCopied(false), 2000);
    } catch {
      setError('Could not copy to clipboard in this browser.');
    }
  };

  const handleDownloadNotes = () => {
    if (!notesText.trim()) return;
    const safeName = (notesTitle || 'StudyAI-Notes')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60);
    const blob = new Blob([notesText], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName || 'studyai-notes'}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setSavedNotice('Downloaded notes as Markdown (.md).');
  };

  const handlePrintNotes = () => {
    window.print();
  };

  const runMindMap = async () => {
    if (busy) return;
    setError('');
    setSavedNotice('');
    setBusy(true);
    setBusyStage('Loading source material…');
    abortRef.current?.abort();
    abortRef.current = new AbortController();
    try {
      const ctx = await resolveContext(14000);
      if (ctx.text.length < 15) {
        throw new Error('Select an uploaded material or paste content to generate a mind map.');
      }
      setBusyStage('Organizing concept hierarchy…');
      const data = await generateMindMap(
        { title: ctx.title, context: ctx.text },
        abortRef.current.signal
      );
      setMindMap(data);
      const initial: Record<string, boolean> = {};
      data.branches.forEach((b, i) => {
        initial[b.id || String(i)] = true;
      });
      setExpandedBranches(initial);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'Mind map generation failed.');
      }
    } finally {
      setBusy(false);
      setBusyStage('');
    }
  };

  const runQuestionsOrPaper = async () => {
    if (busy) return;
    setError('');
    setSavedNotice('');
    setBusy(true);
    setBusyStage('Loading source material…');
    abortRef.current?.abort();
    abortRef.current = new AbortController();
    try {
      const ctx = await resolveContext(18000);
      if (ctx.text.length < 20) {
        throw new Error('Select a material or paste text first.');
      }
      if (qMode === 'questions') {
        setBusyStage('Crafting exam-style questions…');
        const res = await generateImportantQuestions(
          {
            title: ctx.title,
            context: ctx.text,
            count: qCount,
          },
          abortRef.current.signal
        );
        setGeneratedQuestions(res.questions);
        setRevealedAns({});
      } else {
        setBusyStage('Analyzing paper structure & observed patterns…');
        const res = await analyzeExamPaper(
          { title: ctx.title, context: ctx.text },
          abortRef.current.signal
        );
        setExamAnalysis(res);
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'Analysis failed.');
      }
    } finally {
      setBusy(false);
      setBusyStage('');
    }
  };

  const runFeynman = async () => {
    if (busy) return;
    setError('');
    setSavedNotice('');
    setBusy(true);
    setBusyStage('Evaluating your explanation…');
    abortRef.current?.abort();
    abortRef.current = new AbortController();
    try {
      const ctx = await resolveContext(8000);
      const res = await evaluateFeynman(
        {
          topic: feynmanTopic.trim(),
          explanation: feynmanText.trim(),
          context: ctx.text ? sampleContext(ctx.text, 8000) : undefined,
        },
        abortRef.current.signal
      );
      setFeynmanResult(res);
      void addStudyMinutes(4);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'Feynman evaluation failed.');
      }
    } finally {
      setBusy(false);
      setBusyStage('');
    }
  };

  const handleSaveArtifact = async (
    kind: 'summary' | 'notes' | 'mindmap' | 'questions' | 'exam_analysis' | 'feynman',
    title: string,
    content: string,
    structuredData?: Record<string, unknown>
  ) => {
    try {
      await saveArtifact({
        materialId: selectedMaterialId || undefined,
        kind,
        title,
        subject: selectedMaterial?.subject || 'General',
        content,
        structuredData,
      });
      if (kind === 'notes') {
        setNotesSavedSnapshot(content);
      }
      setSavedNotice('Saved to your StudyAI library!');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save artifact.');
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#141A33] dark:text-white tracking-tight">
            AI Learning Studio
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            One unified studio for Voice Tutoring, Summaries, Notes, Mind Maps, Exam Paper Analysis, and Feynman Mode.
          </p>
        </div>

        {/* Source Material & Optional Chapter Selector */}
        <div className="flex flex-wrap items-center gap-2">
          <BookOpen className="w-4 h-4 text-[#4F46E5]" />
          <select
            value={selectedMaterialId}
            onChange={(e) => {
              setSelectedMaterialId(e.target.value);
              setSelectedChapter('');
            }}
            className="h-10 px-3.5 rounded-xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-white max-w-[260px]"
          >
            <option value="">All Materials / Paste Text</option>
            {materials.map((m) => (
              <option key={m.id} value={m.id}>
                {m.title} ({m.subject})
              </option>
            ))}
          </select>
          {selectedMaterial && (selectedMaterial.chapters ?? []).length > 1 && (
            <select
              value={selectedChapter}
              onChange={(e) => setSelectedChapter(e.target.value)}
              aria-label="Filter by chapter"
              className="h-10 px-3 rounded-xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-white max-w-[210px]"
            >
              <option value="">All Chapters</option>
              {selectedMaterial.chapters?.map((ch) => (
                <option key={ch} value={ch}>
                  {ch}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Mode Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 p-1.5 rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 shadow-sm">
        {[
          { id: 'tutor', label: 'AI Voice Tutor', icon: Bot },
          { id: 'summarizer', label: 'Summarizer', icon: Sparkles },
          { id: 'notes', label: 'Notes Generator', icon: FileSpreadsheet },
          { id: 'mindmap', label: 'Mind Map', icon: Network },
          { id: 'questions', label: 'Questions & Papers', icon: HelpCircle },
          { id: 'feynman', label: 'Feynman Mode', icon: Brain },
        ].map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => {
                setTab(t.id as StudioTab);
                setError('');
                setSavedNotice('');
              }}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-2 transition whitespace-nowrap cursor-pointer ${
                active
                  ? 'bg-gradient-to-r from-[#2563EB] to-[#6D4AFF] text-white shadow-md shadow-indigo-500/20'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="w-4 h-4" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Optional pasted source text when no material selected */}
      {!selectedMaterialId && tab !== 'tutor' && tab !== 'feynman' && (
        <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-4">
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
            Paste study notes or select an uploaded material above
          </label>
          <textarea
            value={customContext}
            onChange={(e) => setCustomContext(e.target.value)}
            rows={4}
            placeholder="Paste lecture notes, a textbook chapter, or a previous exam paper here..."
            className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-[#0F152B] text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
          />
        </div>
      )}

      {busy && tab !== 'tutor' && (
        <div className="p-3 rounded-xl bg-indigo-50 dark:bg-indigo-500/10 border border-indigo-200/80 dark:border-indigo-500/30 flex items-center justify-between gap-3 text-xs text-indigo-800 dark:text-indigo-200 animate-section-fade">
          <span className="inline-flex items-center gap-2.5 font-medium">
            <span className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400" aria-hidden="true">
              <span className="ai-thinking-dot" />
              <span className="ai-thinking-dot" />
              <span className="ai-thinking-dot" />
            </span>
            {busyStage || 'Generating response…'}
          </span>
          <button
            type="button"
            onClick={() => abortRef.current?.abort()}
            className="px-3 py-1 rounded-lg border border-indigo-300 dark:border-indigo-500/40 bg-white dark:bg-[#131932] text-xs font-semibold text-indigo-700 dark:text-indigo-200 hover:bg-indigo-100/60 cursor-pointer"
          >
            Cancel
          </button>
        </div>
      )}

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2">
          <span>{error}</span>
          <div className="flex items-center gap-1.5 shrink-0">
            {tab !== 'tutor' && !busy && (
              <button
                type="button"
                onClick={() => {
                  if (tab === 'summarizer') void runSummarizer(false);
                  else if (tab === 'notes') void runNotes(false);
                  else if (tab === 'mindmap') void runMindMap();
                  else if (tab === 'questions') void runQuestionsOrPaper();
                  else if (tab === 'feynman') void runFeynman();
                }}
                className="px-2.5 py-1 rounded-lg border border-rose-300 dark:border-rose-500/40 bg-white dark:bg-[#131932] text-rose-700 dark:text-rose-200 font-semibold hover:bg-rose-100/60 cursor-pointer"
              >
                Retry
              </button>
            )}
            <button
              type="button"
              onClick={() => setError('')}
              aria-label="Dismiss error"
              className="p-1 rounded-lg hover:bg-rose-100 dark:hover:bg-rose-500/20 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
      {savedNotice && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{savedNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setSavedNotice('')}
            aria-label="Dismiss notification"
            className="p-1 rounded-lg hover:bg-emerald-100 dark:hover:bg-emerald-500/20 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* TAB 1: AI PERSONAL & VOICE TUTOR */}
      {tab === 'tutor' && (
        <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 shadow-sm flex flex-col h-[610px]">
          {/* Controls Strip */}
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={tutorLevel}
                onChange={(e) => setTutorLevel(e.target.value as typeof tutorLevel)}
                className="h-8 px-2.5 rounded-lg bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs font-semibold"
              >
                <option value="eli10">Teach Me Like I&apos;m 10</option>
                <option value="beginner">Beginner Level</option>
                <option value="intermediate">Intermediate Level</option>
                <option value="advanced">Advanced Level</option>
              </select>
              <select
                value={tutorStyle}
                onChange={(e) => setTutorStyle(e.target.value as typeof tutorStyle)}
                className="h-8 px-2.5 rounded-lg bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs font-semibold"
              >
                <option value="standard">Standard Tutor</option>
                <option value="step_by_step">Step-by-Step</option>
                <option value="analogy">Real-World Analogy</option>
                <option value="compare">Compare Concepts</option>
              </select>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value as LanguageCode)}
                className="h-8 px-2.5 rounded-lg bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs font-semibold"
              >
                <option value="en">English</option>
                <option value="hi">Hindi (हिन्दी)</option>
                <option value="te">Telugu (తెలుగు)</option>
              </select>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={() => setAutoSpeak((v) => !v)}
                className={`h-8 px-2.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                  autoSpeak
                    ? 'bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                }`}
              >
                {autoSpeak ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
                <span>Auto-Voice</span>
              </button>
              {speakingMsgId && (
                <button
                  onClick={stopPlayback}
                  className="h-8 px-2.5 rounded-lg bg-rose-50 dark:bg-rose-500/20 text-rose-600 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  <Square className="w-3 h-3 fill-current" />
                  Stop Audio
                </button>
              )}
              <button
                onClick={() => {
                  stopPlayback();
                  setMessages([]);
                }}
                className="h-8 px-2.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear
              </button>
              {onCloseSection && (
                <button
                  type="button"
                  onClick={() => {
                    stopPlayback();
                    abortRef.current?.abort();
                    onCloseSection();
                  }}
                  aria-label="Close AI Tutor"
                  className="h-8 w-8 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 dark:hover:text-slate-200 inline-flex items-center justify-center transition cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {/* Messages */}
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {messages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto">
                <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-[#2563EB] to-[#6D4AFF] text-white flex items-center justify-center shadow-lg shadow-indigo-500/25">
                  <Bot className="w-7 h-7" />
                </div>
                <h3 className="mt-4 text-lg font-bold text-[#141A33] dark:text-white">
                  Ask or speak to your StudyAI Tutor
                </h3>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  Answers are grounded in your uploaded materials with page citations. Tap the microphone to ask in English, Hindi, or Telugu!
                </p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  {[
                    'Explain this chapter like I am 10',
                    'Give me 3 exam questions on my notes',
                    'Compare key definitions step by step',
                  ].map((sample) => (
                    <button
                      key={sample}
                      onClick={() => void handleSendTutor(sample)}
                      className="px-3 py-1.5 rounded-full bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-xs font-medium hover:bg-indigo-100 transition cursor-pointer"
                    >
                      {sample}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((m) => (
                <div
                  key={m.id}
                  className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                      m.role === 'user'
                        ? 'bg-gradient-to-r from-[#2563EB] to-[#6D4AFF] text-white'
                        : 'bg-slate-50 dark:bg-[#0F152B] border border-slate-200/80 dark:border-slate-800 text-slate-800 dark:text-slate-100'
                    }`}
                  >
                    {m.role === 'user' ? (
                      <div>
                        {m.viaVoice && (
                          <div className="text-[10.5px] text-blue-100 mb-1 flex items-center gap-1">
                            <Mic className="w-3 h-3" /> Voice question
                          </div>
                        )}
                        {m.text}
                      </div>
                    ) : (
                      <div>
                        <div className="prose prose-sm dark:prose-invert max-w-none">
                          {m.text ? (
                            <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.text}</ReactMarkdown>
                          ) : streaming ? (
                            <span
                              className="inline-flex items-center gap-1.5 py-1 text-indigo-600 dark:text-indigo-400"
                              aria-label="AI Tutor is thinking"
                            >
                              <span className="ai-thinking-dot" />
                              <span className="ai-thinking-dot" />
                              <span className="ai-thinking-dot" />
                            </span>
                          ) : null}
                        </div>
                        {m.sources && m.sources.length > 0 && (
                          <div className="mt-3 pt-2.5 border-t border-slate-200/80 dark:border-slate-800">
                            <div className="text-[11px] font-bold text-slate-500 mb-1">
                              Source References
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {m.sources.map((s) => (
                                <span
                                  key={s.index}
                                  className="text-[10.5px] px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300"
                                >
                                  [{s.index}] {s.materialTitle} · p.{s.pageNumber}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                        {m.text && (
                          <div className="mt-2.5 flex items-center gap-2.5">
                            {speakingMsgId === m.id ? (
                              <>
                                <button
                                  onClick={stopPlayback}
                                  className="text-[11px] font-semibold text-rose-600 inline-flex items-center gap-1 cursor-pointer btn-press"
                                >
                                  <Square className="w-3 h-3 fill-current" /> Stop
                                </button>
                                <span
                                  className="inline-flex items-center gap-0.5 text-indigo-500 dark:text-indigo-400"
                                  aria-label="Speaking audio"
                                >
                                  <span className="voice-wave-bar" />
                                  <span className="voice-wave-bar" />
                                  <span className="voice-wave-bar" />
                                  <span className="voice-wave-bar" />
                                </span>
                              </>
                            ) : (
                              <button
                                onClick={() => void speakMessage(m.id, m.text)}
                                className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 inline-flex items-center gap-1 cursor-pointer btn-press"
                              >
                                <Volume2 className="w-3.5 h-3.5" /> Play Voice
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
            <div ref={chatEndRef} />
          </div>

          {voiceError && (
            <div className="mx-4 mb-2 px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 text-xs text-amber-800 dark:text-amber-200 flex items-center justify-between gap-2">
              <span>{voiceError}</span>
              <button
                type="button"
                onClick={() => setVoiceError('')}
                aria-label="Dismiss voice notice"
                className="p-0.5 rounded hover:bg-amber-100 dark:hover:bg-amber-500/20 cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Composer */}
          <div className="p-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2.5">
            <div className="relative shrink-0">
              {recording && (
                <span
                  className="absolute inset-0 rounded-xl bg-rose-500/40 animate-listen-ring pointer-events-none"
                  aria-hidden="true"
                />
              )}
              <button
                type="button"
                onClick={() => void toggleRecording()}
                disabled={transcribing || streaming}
                aria-label={recording ? 'Stop recording' : 'Start voice question'}
                className={`relative h-11 w-11 rounded-xl flex items-center justify-center transition-all duration-200 cursor-pointer btn-press ${
                  recording
                    ? 'bg-rose-600 text-white shadow-lg shadow-rose-500/30'
                    : 'bg-indigo-50 dark:bg-indigo-500/20 text-[#4F46E5] dark:text-indigo-300 hover:bg-indigo-100'
                }`}
              >
                {transcribing ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : recording ? (
                  <MicOff className="w-5 h-5" />
                ) : (
                  <Mic className="w-5 h-5" />
                )}
              </button>
            </div>
            <input
              type="text"
              value={tutorInput}
              onChange={(e) => setTutorInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSendTutor();
                }
              }}
              placeholder={
                recording
                  ? 'Listening... tap mic again to send'
                  : transcribing
                  ? 'Transcribing speech...'
                  : 'Ask anything about your study materials...'
              }
              className="flex-1 h-11 px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-[#0F152B] text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
            />
            <button
              type="button"
              onClick={() => void handleSendTutor()}
              disabled={streaming || !tutorInput.trim()}
              className="h-11 px-5 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#6D4AFF] text-white font-semibold text-sm inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {streaming ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              <span className="hidden sm:inline">Send</span>
            </button>
          </div>
        </div>
      )}

      {/* TAB 2: AI SUMMARIZER */}
      {tab === 'summarizer' && (
        <div className="space-y-4">
          <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-5 flex flex-wrap items-center gap-3">
            <select
              value={summaryType}
              onChange={(e) => setSummaryType(e.target.value as typeof summaryType)}
              className="h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs font-semibold"
            >
              <option value="concise">Concise Summary</option>
              <option value="detailed">Detailed Summary</option>
              <option value="chapter">Chapter Summary</option>
              <option value="exam">Exam-Oriented</option>
            </select>
            <select
              value={summaryDiff}
              onChange={(e) => setSummaryDiff(e.target.value as typeof summaryDiff)}
              className="h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs font-semibold"
            >
              <option value="beginner">Beginner</option>
              <option value="intermediate">Intermediate</option>
              <option value="advanced">Advanced</option>
            </select>
            <select
              value={summaryLength}
              onChange={(e) => setSummaryLength(e.target.value as typeof summaryLength)}
              className="h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs font-semibold"
            >
              <option value="short">Short</option>
              <option value="medium">Medium</option>
              <option value="long">Long</option>
            </select>
            <button
              onClick={() => void runSummarizer(false)}
              disabled={busy}
              className="h-10 px-5 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#6D4AFF] text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
              Generate Summary
            </button>
            {summaryResult && (
              <button
                type="button"
                onClick={() => void runSummarizer(true)}
                disabled={busy}
                className="h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Regenerate
              </button>
            )}
          </div>

          {summaryResult && (
            <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-6 space-y-5 animate-section-fade">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold text-[#141A33] dark:text-white">
                    {summaryResult.headline}
                  </h2>
                  <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                    {summaryResult.overview}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() =>
                      void handleSaveArtifact(
                        'summary',
                        summaryResult.headline,
                        summaryResult.overview,
                        summaryResult
                      )
                    }
                    className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" /> Save Summary
                  </button>
                  <button
                    type="button"
                    onClick={() => setSummaryResult(null)}
                    aria-label="Close summary"
                    className="p-2 rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="grid md:grid-cols-2 gap-5">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 mb-2">
                    Key Points
                  </h3>
                  <ul className="space-y-2 text-sm text-slate-700 dark:text-slate-300 list-disc pl-5">
                    {summaryResult.keyPoints.map((pt, i) => (
                      <li key={i}>{pt}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400 mb-2">
                    Important Definitions
                  </h3>
                  <div className="space-y-2">
                    {summaryResult.definitions.map((d, i) => (
                      <div key={i} className="p-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] text-xs">
                        <span className="font-bold text-slate-900 dark:text-white">{d.term}:</span>{' '}
                        <span className="text-slate-600 dark:text-slate-300">{d.definition}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="grid md:grid-cols-2 gap-5 pt-3 border-t border-slate-100 dark:border-slate-800">
                <div>
                  <h3 className="text-xs font-bold text-slate-800 dark:text-white mb-2">
                    Quick Revision Notes
                  </h3>
                  <ul className="space-y-1.5 text-xs text-slate-600 dark:text-slate-300 list-disc pl-5">
                    {summaryResult.revisionNotes.map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <h3 className="text-xs font-bold text-amber-600 dark:text-amber-400 mb-2">
                    Exam Tips
                  </h3>
                  <ul className="space-y-1.5 text-xs text-slate-600 dark:text-slate-300 list-disc pl-5">
                    {summaryResult.examTips.map((t, i) => (
                      <li key={i}>{t}</li>
                    ))}
                  </ul>
                </div>
              </div>
              {summaryResult.conclusions && summaryResult.conclusions.length > 0 && (
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
                  <h3 className="text-xs font-bold text-slate-800 dark:text-white mb-2">
                    Key Conclusions
                  </h3>
                  <ul className="space-y-1.5 text-xs text-slate-600 dark:text-slate-300 list-disc pl-5">
                    {summaryResult.conclusions.map((c, i) => (
                      <li key={i}>{c}</li>
                    ))}
                  </ul>
                </div>
              )}

              {summaryResult.missingFromSource && summaryResult.missingFromSource.length > 0 && (
                <div className="p-3 rounded-xl bg-amber-50/70 dark:bg-amber-500/10 border border-amber-200/70 dark:border-amber-500/30 text-xs text-amber-800 dark:text-amber-200">
                  <strong>Not covered in source:</strong> {summaryResult.missingFromSource.join(' · ')}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: PROFESSIONAL ACADEMIC NOTES GENERATOR */}
      {tab === 'notes' && (
        <div className="space-y-4">
          <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-5 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  {
                    id: 'comprehensive',
                    label: 'Comprehensive Notes',
                    desc: 'Full chapter coverage with definitions, tables, examples & exam Qs',
                  },
                  {
                    id: 'exam_oriented',
                    label: 'Exam-Oriented Notes',
                    desc: 'High-yield topics, key definitions & structured practice answers',
                  },
                  {
                    id: 'quick_revision',
                    label: 'Quick Revision Notes',
                    desc: 'Ultra-scannable bullets, formulas & rapid recall check',
                  },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setNoteStyle(m.id)}
                  className={`flex-1 min-w-[190px] text-left p-3 rounded-xl border transition cursor-pointer ${
                    noteStyle === m.id
                      ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-500/15'
                      : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-[#0F152B]'
                  }`}
                >
                  <div className={`text-xs font-bold ${noteStyle === m.id ? 'text-indigo-700 dark:text-indigo-300' : 'text-slate-900 dark:text-white'}`}>
                    {m.label}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                    {m.desc}
                  </div>
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <select
                value={noteLevel}
                onChange={(e) => setNoteLevel(e.target.value as typeof noteLevel)}
                aria-label="Academic level"
                className="h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs font-semibold"
              >
                <option value="beginner">Beginner Level</option>
                <option value="intermediate">Intermediate Level</option>
                <option value="advanced">Advanced Level</option>
              </select>
              <button
                onClick={() => void runNotes(false)}
                disabled={busy}
                className="h-10 px-5 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#6D4AFF] text-white text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-60 cursor-pointer"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileSpreadsheet className="w-4 h-4" />}
                Generate Notes
              </button>
              {notesText && (
                <>
                  <button
                    type="button"
                    onClick={() => void runNotes(true)}
                    disabled={busy}
                    className="h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Regenerate
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopyNotes()}
                    className="h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" /> {notesCopied ? 'Copied!' : 'Copy'}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadNotes}
                    className="h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" /> Export .md
                  </button>
                  <button
                    type="button"
                    onClick={handlePrintNotes}
                    className="h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" /> Print / PDF
                  </button>
                  <button
                    onClick={() => void handleSaveArtifact('notes', notesTitle || 'Study Notes', notesText)}
                    className="h-10 px-4 rounded-xl bg-emerald-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" /> Save Notes
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (isNotesDirty) setConfirmClearNotes(true);
                      else {
                        setNotesText('');
                        setNotesSavedSnapshot('');
                        setNotesStatus('');
                      }
                    }}
                    aria-label="Close notes editor"
                    className="h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" /> Close
                  </button>
                </>
              )}
            </div>
            {(notesStatus || notesText) && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                <span>{notesTitle}</span>
                <span>
                  {notesStatus ? `${notesStatus} · ` : ''}
                  {notesText.trim() ? `${notesText.trim().split(/\s+/).length} words` : ''}
                </span>
              </div>
            )}
          </div>

          {notesText && (
            <div className="grid lg:grid-cols-2 gap-4 animate-section-fade">
              <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-5">
                <div className="text-xs font-bold text-slate-500 mb-2">Edit Markdown</div>
                <textarea
                  value={notesText}
                  onChange={(e) => setNotesText(e.target.value)}
                  rows={22}
                  className="w-full p-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs font-mono leading-relaxed focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
              </div>
              <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-6 overflow-y-auto max-h-[580px]">
                <div className="text-xs font-bold text-slate-500 mb-3">Formatted Academic Preview</div>
                <div className="prose prose-sm dark:prose-invert max-w-none prose-headings:tracking-tight prose-table:text-xs prose-th:bg-slate-50 dark:prose-th:bg-slate-800/60">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{notesText}</ReactMarkdown>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: INTERACTIVE MIND MAP */}
      {tab === 'mindmap' && (
        <div className="space-y-4">
          <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-5 flex items-center justify-between gap-3">
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Convert uploaded chapters into an interactive concept map with expandable branches.
            </p>
            <div className="flex items-center gap-2">
              <button
                onClick={() => void runMindMap()}
                disabled={busy}
                className="h-10 px-5 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#6D4AFF] text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Network className="w-4 h-4" />}
                Generate Mind Map
              </button>
              {mindMap && (
                <>
                  <button
                    onClick={() =>
                      void handleSaveArtifact(
                        'mindmap',
                        mindMap.centralTopic,
                        mindMap.overview,
                        mindMap as unknown as Record<string, unknown>
                      )
                    }
                    className="h-10 px-4 rounded-xl bg-emerald-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" /> Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setMindMap(null)}
                    aria-label="Close mind map"
                    className="h-10 w-10 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </>
              )}
            </div>
          </div>

          {mindMap && (
            <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-6 animate-section-fade">
              <div className="text-center max-w-xl mx-auto mb-7">
                <div className="inline-block px-6 py-3 rounded-2xl bg-gradient-to-r from-[#2563EB] to-[#6D4AFF] text-white font-bold text-lg shadow-lg shadow-indigo-500/25">
                  {mindMap.centralTopic}
                </div>
                <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                  {mindMap.overview}
                </p>
              </div>
              <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
                {mindMap.branches.map((branch, idx) => {
                  const key = branch.id || String(idx);
                  const open = Boolean(expandedBranches[key]);
                  const accent = BRANCH_COLORS[idx % BRANCH_COLORS.length];
                  return (
                    <div
                      key={key}
                      className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-[#0F152B] p-4"
                    >
                      <button
                        onClick={() =>
                          setExpandedBranches((p) => ({ ...p, [key]: !p[key] }))
                        }
                        className="w-full flex items-center justify-between gap-2 text-left cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            className="w-3 h-3 rounded-full shrink-0"
                            style={{ backgroundColor: accent }}
                          />
                          <span className="font-bold text-sm text-[#141A33] dark:text-white truncate">
                            {branch.label}
                          </span>
                        </div>
                        {open ? (
                          <ChevronDown className="w-4 h-4 text-slate-400" />
                        ) : (
                          <ChevronRight className="w-4 h-4 text-slate-400" />
                        )}
                      </button>
                      <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                        {branch.summary}
                      </p>
                      {open && (
                        <div className="mt-3 space-y-2 pt-3 border-t border-slate-200/80 dark:border-slate-800">
                          {branch.children.map((ch, cIdx) => (
                            <div
                              key={cIdx}
                              className="p-2.5 rounded-xl bg-white dark:bg-[#161E3D] border border-slate-100 dark:border-slate-800"
                            >
                              <div className="text-xs font-bold text-slate-900 dark:text-white">
                                {ch.label}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                {ch.detail}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 5: IMPORTANT QUESTIONS & EXAM PAPER ANALYZER */}
      {tab === 'questions' && (
        <div className="space-y-4">
          <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
              <button
                onClick={() => setQMode('questions')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                  qMode === 'questions' ? 'bg-white dark:bg-[#1E2749] text-slate-900 dark:text-white shadow-sm' : 'text-slate-500'
                }`}
              >
                Important Questions
              </button>
              <button
                onClick={() => setQMode('exam_paper')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                  qMode === 'exam_paper' ? 'bg-white dark:bg-[#1E2749] text-slate-900 dark:text-white shadow-sm' : 'text-slate-500'
                }`}
              >
                Exam Paper Analyzer
              </button>
            </div>
            <div className="flex items-center gap-2">
              {qMode === 'questions' && (
                <select
                  value={qCount}
                  onChange={(e) => setQCount(Number(e.target.value))}
                  className="h-10 px-3 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-200 dark:border-slate-700 text-xs font-semibold"
                >
                  {[5, 8, 12, 15].map((n) => (
                    <option key={n} value={n}>
                      {n} Questions
                    </option>
                  ))}
                </select>
              )}
              <button
                onClick={() => void runQuestionsOrPaper()}
                disabled={busy}
                className="h-10 px-5 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#6D4AFF] text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                {qMode === 'questions' ? 'Generate Questions' : 'Analyze Paper'}
              </button>
            </div>
          </div>

          {qMode === 'questions' && generatedQuestions.length > 0 && (
            <div className="space-y-3 animate-section-fade">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-600 dark:text-slate-300">
                  Generated Questions ({generatedQuestions.length})
                </span>
                <button
                  type="button"
                  onClick={() => setGeneratedQuestions([])}
                  aria-label="Close generated questions"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold text-slate-500 hover:text-slate-700 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" /> Clear
                </button>
              </div>
              {generatedQuestions.map((q, idx) => (
                <div
                  key={idx}
                  className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-5"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                    <span className="capitalize">
                      Q{idx + 1} · {q.type} · {q.difficulty} · {q.topic}
                    </span>
                    <span className="tabular-nums">{q.marks} marks</span>
                  </div>
                  <p className="mt-2 text-sm font-semibold text-[#141A33] dark:text-white">
                    {q.question}
                  </p>
                  <button
                    onClick={() => setRevealedAns((p) => ({ ...p, [idx]: !p[idx] }))}
                    className="mt-3 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                  >
                    {revealedAns[idx] ? 'Hide Model Answer' : 'Show Model Answer'}
                  </button>
                  {revealedAns[idx] && (
                    <div className="mt-2 p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-500/10 text-xs text-slate-700 dark:text-slate-200 leading-relaxed">
                      {q.modelAnswer}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {qMode === 'exam_paper' && examAnalysis && (
            <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-6 space-y-5 animate-section-fade">
              <div className="flex items-start justify-between gap-3">
                <p className="text-sm text-slate-700 dark:text-slate-200">{examAnalysis.summary}</p>
                <button
                  type="button"
                  onClick={() => setExamAnalysis(null)}
                  aria-label="Close exam paper analysis"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid md:grid-cols-2 gap-4">
                {examAnalysis.repeatedTopics.map((t, i) => (
                  <div key={i} className="p-4 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-100 dark:border-slate-800">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-sm text-slate-900 dark:text-white">
                        {t.topic}
                      </span>
                      <span className="text-[11px] font-semibold capitalize text-indigo-600">
                        {t.priority} priority
                      </span>
                    </div>
                    <div className="text-xs text-slate-500 mt-1">{t.frequency} · {t.pattern}</div>
                  </div>
                ))}
              </div>
              <div className="grid md:grid-cols-2 gap-4 pt-3 border-t border-slate-100 dark:border-slate-800">
                <div>
                  <h4 className="text-xs font-bold text-slate-800 dark:text-white mb-2">
                    Observed Question Patterns
                  </h4>
                  <ul className="list-disc pl-5 text-xs text-slate-600 dark:text-slate-300 space-y-1">
                    {examAnalysis.questionPatterns.map((p, i) => (
                      <li key={i}>{p}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <h4 className="text-xs font-bold text-emerald-600 mb-2">
                    Prioritized Revision Checklist
                  </h4>
                  <ul className="list-disc pl-5 text-xs text-slate-600 dark:text-slate-300 space-y-1">
                    {examAnalysis.revisionChecklist.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                </div>
              </div>
              {examAnalysis.inferredPredictions && examAnalysis.inferredPredictions.length > 0 && (
                <div className="p-4 rounded-xl bg-indigo-50/60 dark:bg-indigo-500/10 border border-indigo-200/70 dark:border-indigo-500/25">
                  <h4 className="text-xs font-bold text-indigo-700 dark:text-indigo-300 mb-1.5">
                    Suggested Study Priorities (Inferred, not guaranteed)
                  </h4>
                  <ul className="list-disc pl-5 text-xs text-slate-700 dark:text-slate-200 space-y-1">
                    {examAnalysis.inferredPredictions.map((p, i) => (
                      <li key={i}>{p}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 6: FEYNMAN LEARNING MODE */}
      {tab === 'feynman' && (
        <div className="grid lg:grid-cols-2 gap-5">
          <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-6 space-y-4">
            <div>
              <h3 className="text-lg font-bold text-[#141A33] dark:text-white">
                Feynman Learning Mode
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Explain a concept in your own simple words. StudyAI will evaluate accuracy, clarity, missing links, and misconceptions.
              </p>
            </div>
            <input
              value={feynmanTopic}
              onChange={(e) => setFeynmanTopic(e.target.value)}
              placeholder="Concept name (e.g. Photosynthesis, Gradient Descent)"
              className="w-full h-11 px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0F152B] text-sm"
            />
            <textarea
              value={feynmanText}
              onChange={(e) => setFeynmanText(e.target.value)}
              rows={7}
              placeholder="Explain it as simply as you would to a friend..."
              className="w-full p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0F152B] text-sm"
            />
            <button
              onClick={() => void runFeynman()}
              disabled={busy || !feynmanTopic.trim() || feynmanText.trim().length < 10}
              className="w-full h-11 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#6D4AFF] text-white font-semibold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Brain className="w-4 h-4" />}
              Evaluate My Explanation
            </button>
          </div>

          <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-6">
            {!feynmanResult ? (
              <div className="h-full flex flex-col items-center justify-center text-center text-slate-400 py-12">
                <Brain className="w-10 h-10 mb-2 opacity-50" />
                <p className="text-sm">Your conceptual feedback will appear here.</p>
              </div>
            ) : (
              <div className="space-y-4 animate-section-fade">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                    Evaluation Feedback
                  </span>
                  <button
                    type="button"
                    onClick={() => setFeynmanResult(null)}
                    aria-label="Close Feynman feedback"
                    className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="p-4 rounded-xl bg-blue-50 dark:bg-blue-500/10 text-center">
                    <div className="text-2xl font-bold text-[#2563EB] tabular-nums">
                      {feynmanResult.accuracyScore}%
                    </div>
                    <div className="text-xs font-medium text-slate-600 dark:text-slate-300">
                      Accuracy
                    </div>
                  </div>
                  <div className="p-4 rounded-xl bg-indigo-50 dark:bg-indigo-500/10 text-center">
                    <div className="text-2xl font-bold text-[#6D4AFF] tabular-nums">
                      {feynmanResult.clarityScore}%
                    </div>
                    <div className="text-xs font-medium text-slate-600 dark:text-slate-300">
                      Clarity
                    </div>
                  </div>
                </div>
                <div>
                  <h4 className="text-xs font-bold text-emerald-600 mb-1">Strengths</h4>
                  <ul className="list-disc pl-5 text-xs text-slate-700 dark:text-slate-300 space-y-1">
                    {feynmanResult.strengths.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                </div>
                {feynmanResult.misconceptions.length > 0 && (
                  <div>
                    <h4 className="text-xs font-bold text-rose-600 mb-1">Misconceptions to Fix</h4>
                    <ul className="list-disc pl-5 text-xs text-slate-700 dark:text-slate-300 space-y-1">
                      {feynmanResult.misconceptions.map((s, i) => (
                        <li key={i}>{s}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <div>
                  <h4 className="text-xs font-bold text-amber-600 mb-1">Missing Pieces</h4>
                  <ul className="list-disc pl-5 text-xs text-slate-700 dark:text-slate-300 space-y-1">
                    {feynmanResult.missingConcepts.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                </div>
                <div className="p-3.5 rounded-xl bg-indigo-50/70 dark:bg-indigo-500/10 text-xs text-slate-700 dark:text-slate-200 leading-relaxed">
                  <strong>Crystal-clear version:</strong> {feynmanResult.improvedExplanation}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Saved Artifacts Drawer */}
      {artifacts.length > 0 && (
        <div className="rounded-2xl bg-white dark:bg-[#131932] border border-slate-200/80 dark:border-slate-800 p-5">
          <h3 className="text-sm font-bold text-[#141A33] dark:text-white mb-3">
            Saved Studio Artifacts ({artifacts.length})
          </h3>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {artifacts.slice(0, 6).map((a) => (
              <div
                key={a.id}
                onClick={() => setPreviewArtifact(a)}
                className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#0F152B] border border-slate-100 dark:border-slate-800 hover:border-indigo-300 dark:hover:border-indigo-500/40 flex items-start justify-between gap-2 transition cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="text-[10.5px] uppercase font-bold text-indigo-600 dark:text-indigo-400">
                    {a.kind.replace('_', ' ')}
                  </div>
                  <div className="text-xs font-bold text-slate-900 dark:text-white truncate mt-0.5">
                    {a.title}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void deleteArtifact(a.id);
                  }}
                  className="text-slate-400 hover:text-rose-500 cursor-pointer shrink-0"
                  aria-label="Delete artifact"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Saved Artifact Preview Modal */}
      {previewArtifact && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs animate-modal-backdrop"
          onClick={() => setPreviewArtifact(null)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="max-w-2xl w-full rounded-3xl bg-white dark:bg-[#131932] border border-slate-200 dark:border-slate-800 shadow-2xl p-6 max-h-[85vh] flex flex-col animate-modal-panel"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
              <div className="min-w-0">
                <div className="text-[10.5px] uppercase font-bold text-indigo-600 dark:text-indigo-400">
                  {previewArtifact.kind.replace('_', ' ')} · {previewArtifact.subject}
                </div>
                <h3 className="text-lg font-bold text-slate-900 dark:text-white mt-0.5 truncate">
                  {previewArtifact.title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPreviewArtifact(null)}
                aria-label="Close artifact preview"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto py-4 prose prose-sm dark:prose-invert max-w-none">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>
                {previewArtifact.content || ''}
              </ReactMarkdown>
            </div>
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex justify-end">
              <button
                type="button"
                onClick={() => setPreviewArtifact(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmClearNotes}
        title="Close unsaved notes?"
        message="You have unsaved edits in your notes editor. Closing now will discard your changes."
        confirmLabel="Discard & Close"
        cancelLabel="Keep Editing"
        variant="danger"
        onConfirm={() => {
          setConfirmClearNotes(false);
          setNotesText('');
          setNotesSavedSnapshot('');
        }}
        onCancel={() => setConfirmClearNotes(false)}
      />
    </div>
  );
}
