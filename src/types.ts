export type NavSection =
  | 'dashboard'
  | 'materials'
  | 'studio'
  | 'flashcards'
  | 'quizzes'
  | 'planner'
  | 'analytics'
  | 'settings';

export type LanguageCode = 'en' | 'hi' | 'te';

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  photoURL?: string;
  studyGoal?: string;
  examDate?: string;
  dailyStudyHours?: number;
  preferredLanguage?: LanguageCode;
  theme?: 'light' | 'dark';
  streakDays?: number;
  lastActiveDate?: string;
  totalStudyMinutes?: number;
  onboardingCompleted?: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface QualityReport {
  extractionMethod: 'native' | 'ocr_gemini' | 'mixed';
  pageCount: number;
  readablePages: number;
  emptyPages: number;
  duplicateChunks: number;
  wordCount: number;
  warnings: string[];
  score: 'high' | 'medium' | 'low';
}

export interface StudyMaterial {
  id: string;
  ownerId: string;
  title: string;
  fileName: string;
  fileType: 'pdf' | 'docx' | 'pptx' | 'txt';
  fileSize?: number;
  subject: string;
  storagePath?: string;
  downloadUrl?: string;
  status: 'processing' | 'ready' | 'warning' | 'error';
  wordCount?: number;
  pageCount?: number;
  chunkCount?: number;
  chapters?: string[];
  topics?: string[];
  qualityReport?: QualityReport;
  excerpt?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface DocumentChunk {
  id: string;
  ownerId: string;
  materialId: string;
  materialTitle?: string;
  chunkIndex: number;
  pageNumber?: number;
  chapter?: string;
  text: string;
  embedding?: number[];
  createdAt?: unknown;
}

export interface SourceCitation {
  index: number;
  materialTitle: string;
  pageNumber: number;
  chapter?: string;
  snippet?: string;
}

export interface StudyArtifact {
  id: string;
  ownerId: string;
  materialId?: string;
  kind: 'summary' | 'notes' | 'mindmap' | 'questions' | 'exam_analysis' | 'feynman';
  title: string;
  subject?: string;
  content: string;
  structuredData?: Record<string, unknown>;
  sources?: SourceCitation[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface TutorSession {
  id: string;
  ownerId: string;
  title: string;
  materialId?: string;
  language?: LanguageCode;
  level?: 'beginner' | 'intermediate' | 'advanced' | 'eli10';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface TutorMessage {
  id: string;
  ownerId: string;
  role: 'user' | 'assistant';
  text: string;
  language?: LanguageCode;
  viaVoice?: boolean;
  sources?: SourceCitation[];
  createdAt?: unknown;
}

export interface Flashcard {
  id: string;
  ownerId: string;
  materialId?: string;
  subject: string;
  topic: string;
  question: string;
  answer: string;
  explanation?: string;
  difficulty: 'easy' | 'medium' | 'hard';
  bookmarked?: boolean;
  easeFactor?: number;
  intervalDays?: number;
  repetitions?: number;
  reviewCount?: number;
  lastQuality?: number;
  nextReviewAt?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface QuizQuestion {
  id: string;
  type: 'mcq' | 'true_false' | 'short_answer';
  topic: string;
  difficulty: 'easy' | 'medium' | 'hard';
  question: string;
  options: string[];
  correctAnswer: string;
  explanation: string;
}

export interface QuizTopicStat {
  topic: string;
  correct: number;
  total: number;
  accuracy: number;
}

export interface QuizRecord {
  id: string;
  ownerId: string;
  materialId?: string;
  title: string;
  subject: string;
  difficulty: 'easy' | 'medium' | 'hard' | 'mixed';
  status: 'in_progress' | 'completed';
  totalQuestions: number;
  correctCount?: number;
  accuracy?: number;
  durationSeconds?: number;
  questions?: QuizQuestion[];
  answers?: Record<string, string>;
  topicStats?: QuizTopicStat[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface StudySession {
  id: string;
  ownerId: string;
  title: string;
  subject: string;
  topic?: string;
  date: string;
  startTime?: string;
  durationMinutes: number;
  priority?: 'low' | 'medium' | 'high';
  sessionType?: 'study' | 'revision' | 'quiz' | 'flashcards' | 'exam_prep';
  completed: boolean;
  notes?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface TopicMastery {
  id: string;
  ownerId: string;
  subject: string;
  topic: string;
  quizAttempts?: number;
  quizCorrect?: number;
  quizTotal?: number;
  flashcardReviews?: number;
  flashcardScoreSum?: number;
  masteryScore: number;
  isWeak: boolean;
  updatedAt?: unknown;
}

export interface LearningPathStep {
  order: number;
  topic: string;
  prerequisite: string;
  estimatedMinutes: number;
  focus: string;
  status: 'upcoming' | 'recommended' | 'completed';
}

export interface LearningPath {
  id: string;
  ownerId: string;
  title: string;
  subject: string;
  steps: LearningPathStep[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface NotificationItem {
  id: string;
  ownerId: string;
  title: string;
  message: string;
  category?: 'material' | 'quiz' | 'planner' | 'streak' | 'recommendation';
  read: boolean;
  createdAt?: unknown;
}
