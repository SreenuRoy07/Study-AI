import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  User,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  reload,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as firebaseSignOut,
  updateProfile as firebaseUpdateProfile,
} from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { auth, db, googleProvider, handleFirestoreError, OperationType } from '../lib/firebase.ts';
import { getTodayIso, parseAuthError } from '../lib/utils.ts';
import type { UserProfile } from '../types.ts';

interface AuthContextValue {
  user: User | null;
  profile: UserProfile | null;
  authReady: boolean;
  theme: 'light' | 'dark';
  toggleTheme: () => void;
  setThemeMode: (mode: 'light' | 'dark') => void;
  signInWithGoogle: () => Promise<void>;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  registerWithEmail: (name: string, email: string, password: string) => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  resendVerification: () => Promise<void>;
  refreshUser: () => Promise<boolean>;
  updateUserProfile: (patch: Partial<UserProfile>) => Promise<void>;
  addStudyMinutes: (minutes: number) => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function getInitialTheme(): 'light' | 'dark' {
  if (typeof window === 'undefined') return 'light';
  const stored = window.localStorage.getItem('studyai_theme');
  return stored === 'dark' ? 'dark' : 'light';
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [, setUserRevision] = useState(0);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(getInitialTheme);

  // Apply dark mode class cleanly to <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    window.localStorage.setItem('studyai_theme', theme);
  }, [theme]);

  const ensureProfileDocument = useCallback(async (u: User) => {
    if (!u.emailVerified) {
      setProfile({
        uid: u.uid,
        displayName: u.displayName || u.email?.split('@')[0] || 'Student',
        email: u.email || '',
        photoURL: u.photoURL || '',
        streakDays: 0,
        totalStudyMinutes: 0,
        preferredLanguage: 'en',
        theme: getInitialTheme(),
      });
      return;
    }

    const path = `users/${u.uid}`;
    const ref = doc(db, 'users', u.uid);
    try {
      const snap = await getDoc(ref);
      const today = getTodayIso();

      if (!snap.exists()) {
        const displayName = (u.displayName || u.email?.split('@')[0] || 'Student').slice(0, 120);
        const newProfile: UserProfile = {
          uid: u.uid,
          displayName,
          email: (u.email || 'student@studyai.app').slice(0, 200),
          photoURL: (u.photoURL || '').slice(0, 1000),
          studyGoal: 'Master core concepts and ace upcoming exams',
          dailyStudyHours: 2,
          preferredLanguage: 'en',
          theme: getInitialTheme(),
          streakDays: 1,
          lastActiveDate: today,
          totalStudyMinutes: 0,
          onboardingCompleted: false,
        };
        await setDoc(ref, {
          ...newProfile,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        setProfile(newProfile);
      } else {
        const data = snap.data() as UserProfile;
        setProfile(data);
        if (data.theme === 'dark' || data.theme === 'light') {
          setTheme(data.theme);
        }
        // Update streak once per day
        if (data.lastActiveDate !== today) {
          const prevDate = data.lastActiveDate ? new Date(`${data.lastActiveDate}T12:00:00`) : null;
          const nowDate = new Date(`${today}T12:00:00`);
          const diffDays = prevDate
            ? Math.round((nowDate.getTime() - prevDate.getTime()) / (1000 * 60 * 60 * 24))
            : 0;
          const nextStreak = diffDays === 1 ? (data.streakDays ?? 0) + 1 : 1;
          try {
            await updateDoc(ref, {
              streakDays: nextStreak,
              lastActiveDate: today,
              updatedAt: serverTimestamp(),
            });
            setProfile((p) => (p ? { ...p, streakDays: nextStreak, lastActiveDate: today } : p));
          } catch {
            // Non-blocking streak sync
          }
        }
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, path);
    }
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (u) => {
      setUser(u);
      if (u) {
        try {
          await ensureProfileDocument(u);
        } catch (err) {
          console.error('Profile sync error:', err);
        }
      } else {
        setProfile(null);
      }
      setAuthReady(true);
    });
    return unsub;
  }, [ensureProfileDocument]);

  const setThemeMode = useCallback(
    (mode: 'light' | 'dark') => {
      setTheme(mode);
      if (user?.emailVerified) {
        void updateDoc(doc(db, 'users', user.uid), {
          theme: mode,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
    },
    [user]
  );

  const toggleTheme = useCallback(() => {
    setThemeMode(theme === 'light' ? 'dark' : 'light');
  }, [theme, setThemeMode]);

  const signInWithGoogle = useCallback(async () => {
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      throw new Error(parseAuthError(err));
    }
  }, []);

  const signInWithEmail = useCallback(async (email: string, password: string) => {
    try {
      await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (err) {
      throw new Error(parseAuthError(err));
    }
  }, []);

  const registerWithEmail = useCallback(async (name: string, email: string, password: string) => {
    try {
      const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
      if (name.trim()) {
        await firebaseUpdateProfile(cred.user, { displayName: name.trim().slice(0, 120) });
      }
      await sendEmailVerification(cred.user).catch(() => {});
      setUser(cred.user);
    } catch (err) {
      throw new Error(parseAuthError(err));
    }
  }, []);

  const resetPassword = useCallback(async (email: string) => {
    try {
      await sendPasswordResetEmail(auth, email.trim());
    } catch (err) {
      throw new Error(parseAuthError(err));
    }
  }, []);

  const resendVerification = useCallback(async () => {
    if (!auth.currentUser) return;
    try {
      await sendEmailVerification(auth.currentUser);
    } catch (err) {
      throw new Error(parseAuthError(err));
    }
  }, []);

  const refreshUser = useCallback(async (): Promise<boolean> => {
    if (!auth.currentUser) return false;
    await reload(auth.currentUser);
    const refreshed = auth.currentUser;
    if (refreshed.emailVerified) {
      await refreshed.getIdToken(true);
      // Keep the real Firebase User instance so prototype methods remain intact
      setUser(refreshed);
      setUserRevision((v) => v + 1);
      await ensureProfileDocument(refreshed);
      return true;
    }
    return false;
  }, [ensureProfileDocument]);

  const updateUserProfile = useCallback(
    async (patch: Partial<UserProfile>) => {
      if (!user) return;
      const safePatch: Record<string, unknown> = { updatedAt: serverTimestamp() };
      if (patch.displayName !== undefined) safePatch.displayName = patch.displayName.slice(0, 120);
      if (patch.studyGoal !== undefined) safePatch.studyGoal = patch.studyGoal.slice(0, 300);
      if (patch.examDate !== undefined) safePatch.examDate = patch.examDate.slice(0, 40);
      if (patch.dailyStudyHours !== undefined)
        safePatch.dailyStudyHours = Math.max(0, Math.min(24, Number(patch.dailyStudyHours) || 0));
      if (patch.preferredLanguage !== undefined) safePatch.preferredLanguage = patch.preferredLanguage;
      if (patch.theme !== undefined) {
        safePatch.theme = patch.theme;
        setTheme(patch.theme);
      }
      if (patch.onboardingCompleted !== undefined)
        safePatch.onboardingCompleted = patch.onboardingCompleted;

      if (!user.emailVerified) {
        setProfile((p) => (p ? { ...p, ...patch } : p));
        return;
      }

      const path = `users/${user.uid}`;
      try {
        await updateDoc(doc(db, 'users', user.uid), safePatch);
        setProfile((p) => (p ? { ...p, ...patch } : p));
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    },
    [user]
  );

  const addStudyMinutes = useCallback(
    async (minutes: number) => {
      if (!user?.emailVerified || minutes <= 0) return;
      const next = Math.min(1000000, Math.round((profile?.totalStudyMinutes ?? 0) + minutes));
      try {
        await updateDoc(doc(db, 'users', user.uid), {
          totalStudyMinutes: next,
          updatedAt: serverTimestamp(),
        });
        setProfile((p) => (p ? { ...p, totalStudyMinutes: next } : p));
      } catch {
        // Non-blocking study time update
      }
    },
    [user, profile?.totalStudyMinutes]
  );

  const signOut = useCallback(async () => {
    await firebaseSignOut(auth);
    setProfile(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        authReady,
        theme,
        toggleTheme,
        setThemeMode,
        signInWithGoogle,
        signInWithEmail,
        registerWithEmail,
        resetPassword,
        resendVerification,
        refreshUser,
        updateUserProfile,
        addStudyMinutes,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
