import type { ThemePreference } from '@/lib/theme';

const OPTIONS: Array<{ value: ThemePreference; label: string }> = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

/**
 * Appearance switcher: System follows the operating system; Light and Dark
 * override it. The choice is stored locally by the appearance hook.
 */
export function ThemeToggle({
  preference,
  onChoose,
}: {
  preference: ThemePreference;
  onChoose: (next: ThemePreference) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Appearance"
      className="inline-flex items-center gap-1 rounded-full border border-line-strong p-1"
    >
      {OPTIONS.map((option) => {
        const active = preference === option.value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            className={`min-h-7 rounded-full px-3 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-line-focus ${
              active ? 'bg-accent text-accent-ink' : 'text-muted hover:text-ink'
            }`}
            onClick={() => onChoose(option.value)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
