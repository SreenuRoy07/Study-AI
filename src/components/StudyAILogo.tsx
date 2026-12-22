import React from 'react';

interface LogoProps {
  darkText?: boolean;
  compact?: boolean;
}

export function StudyAILogo({ darkText = false, compact = false }: LogoProps) {
  return (
    <div className="flex items-center gap-3 select-none">
      <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[#3B82F6] via-[#5E4BFF] to-[#7C3AED] flex items-center justify-center shadow-lg shadow-indigo-500/30 shrink-0">
        <svg viewBox="0 0 24 24" className="w-6 h-6 text-white" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <path d="M22 10 12 5 2 10l10 5 10-5Z" fill="rgba(255,255,255,0.22)" />
          <path d="M6 12v5c0 1.66 2.69 3 6 3s6-1.34 6-3v-5" />
          <path d="M22 10v6" />
        </svg>
      </div>
      {!compact && (
        <div className="min-w-0 leading-tight">
          <div className={`text-[21px] font-bold tracking-tight ${darkText ? 'text-[#141A33] dark:text-white' : 'text-white'}`}>
            Study<span className="text-[#FBBF24]">AI</span>
          </div>
          <div className={`text-[10.5px] font-medium tracking-wide ${darkText ? 'text-slate-500 dark:text-slate-400' : 'text-indigo-200/85'}`}>
            Learn · Practice · Excel
          </div>
        </div>
      )}
    </div>
  );
}
