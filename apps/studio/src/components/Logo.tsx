import { cn } from '@/lib/utils';

/** The Journey mark: a dotted trail ending at a cursor. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" className={cn('h-7 w-7', className)}>
      <rect width="64" height="64" rx="14" fill="#0B0F14" />
      <path
        d="M13 48 C 25 50, 29 31, 44 31"
        fill="none"
        stroke="#65D6E8"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeDasharray="0.5 4.2"
      />
      <circle cx="13" cy="48" r="2" fill="#65D6E8" />
      <path d="M44 22 L44 34 L48 30.5 L50.6 36 L53.2 34.8 L50.7 29.4 L55 29.4 Z" fill="#F3F5F7" />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2.5', className)}>
      <Mark />
      <span className="text-sm font-semibold tracking-tight text-neutral-200">
        Journey <span className="font-normal text-neutral-400">Studio</span>
      </span>
    </span>
  );
}
