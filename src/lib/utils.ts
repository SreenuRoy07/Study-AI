export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(' ');
}

export function makeSafeId(prefix = 'id'): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/[^a-zA-Z0-9]/g, '').slice(0, 14)
      : Math.random().toString(36).slice(2, 12);
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'id';
  return `${safePrefix}_${Date.now().toString(36)}_${rand}`;
}

export function toTopicDocId(subject: string, topic: string): string {
  const clean = `${subject}_${topic}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 96);
  return clean || makeSafeId('topic');
}

export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good Morning';
  if (hour < 17) return 'Good Afternoon';
  return 'Good Evening';
}

export function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function formatDateShort(iso?: string): string {
  if (!iso) return '';
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function formatRelativeTime(value: unknown): string {
  if (!value) return 'Just now';
  let ms = Date.now();
  if (typeof value === 'object' && value !== null && 'toMillis' in value && typeof (value as { toMillis: () => number }).toMillis === 'function') {
    ms = (value as { toMillis: () => number }).toMillis();
  } else if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) ms = parsed;
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

// SM-2 Spaced Repetition Algorithm
export function computeNextReview(
  quality: number, // 1 = Again, 3 = Hard, 4 = Good, 5 = Easy
  prevEase = 2.5,
  prevInterval = 0,
  prevReps = 0
): {
  easeFactor: number;
  intervalDays: number;
  repetitions: number;
  nextReviewAt: string;
} {
  let repetitions = prevReps;
  let intervalDays = prevInterval;
  let easeFactor = prevEase;

  if (quality < 3) {
    repetitions = 0;
    intervalDays = 1;
  } else {
    if (repetitions === 0) intervalDays = 1;
    else if (repetitions === 1) intervalDays = 3;
    else intervalDays = Math.max(1, Math.round(prevInterval * prevEase));
    repetitions += 1;
  }

  easeFactor = Math.max(
    1.3,
    Math.min(3.5, prevEase + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02)))
  );

  const next = new Date();
  next.setDate(next.getDate() + intervalDays);

  return {
    easeFactor: Math.round(easeFactor * 100) / 100,
    intervalDays,
    repetitions,
    nextReviewAt: next.toISOString(),
  };
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a?.length || !b?.length || a.length !== b.length) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  return denom === 0 ? 0 : dot / denom;
}

export function parseAuthError(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code: string }).code)
      : '';
  switch (code) {
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Try signing in instead.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Incorrect email or password. Please try again.';
    case 'auth/weak-password':
      return 'Choose a stronger password (at least 6 characters).';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not yet enabled in Firebase Console (Authentication → Sign-in method). You can sign in instantly with Google!';
    case 'auth/popup-closed-by-user':
      return 'Sign-in popup was closed before completing.';
    case 'auth/popup-blocked':
      return 'Browser blocked the sign-in popup. Allow popups for this site and retry.';
    case 'auth/network-request-failed':
      return 'Network error. Please check your internet connection and try again.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a minute and try again.';
    default:
      return err instanceof Error ? err.message : 'Authentication failed. Please try again.';
  }
}

export const SUBJECT_OPTIONS = [
  'Mathematics',
  'Science',
  'Generative AI',
  'Computer Science',
  'Physics',
  'Chemistry',
  'Biology',
  'History',
  'Economics',
  'Others',
];

export const SUBJECT_COLORS: Record<string, string> = {
  Mathematics: '#2589FF',
  Science: '#6E56F9',
  'Generative AI': '#1CC88A',
  'Computer Science': '#3B82F6',
  Physics: '#6366F1',
  Chemistry: '#10B981',
  Biology: '#14B8A6',
  History: '#F59E0B',
  Economics: '#8B5CF6',
  Others: '#FF9F43',
};

export function getSubjectColor(subject: string): string {
  return SUBJECT_COLORS[subject] ?? '#6E56F9';
}
