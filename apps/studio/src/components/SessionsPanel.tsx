import { useCallback, useEffect, useState } from 'react';
import type { OpenSessionResponse, SessionSummary } from '@shared/types';
import { PanelApiError } from '@/components/PanelApiError';
import { api, postJson } from '@/lib/api';
import { errorMessage } from '@/lib/utils';

/**
 * Agent sessions found in the runs directory: projected desktop runs open
 * directly, and raw recordings are projected on first open (frames are copied,
 * never re-recorded).
 */
export function SessionsPanel({
  refreshKey,
  busy,
  onOpen,
  onError,
}: {
  refreshKey: number;
  busy: boolean;
  onOpen: (result: OpenSessionResponse) => void;
  onError: (message: string) => void;
}) {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const payload = await api<{ sessions: SessionSummary[] }>('/api/sessions');
      setSessions(payload.sessions);
      setError(null);
    } catch (cause) {
      setError(cause);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const open = async (session: SessionSummary) => {
    setOpening(session.id);
    setError(null);
    try {
      const result = await postJson<OpenSessionResponse>(
        `/api/sessions/${encodeURIComponent(session.id)}/open`,
        {},
      );
      onOpen(result);
      await load();
    } catch (cause) {
      const message = errorMessage(cause);
      setError(cause);
      onError(message);
    } finally {
      setOpening(null);
    }
  };

  return (
    <section
      aria-labelledby="sessions-heading"
      className="grid min-w-0 grid-cols-1 gap-4 rounded-xl border border-neutral-800 bg-neutral-900/50 p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id="sessions-heading"
          className="text-sm font-semibold uppercase tracking-wide text-neutral-400"
        >
          Agent sessions
        </h2>
        <button
          type="button"
          className="inline-flex min-h-6 items-center text-xs text-neutral-400 hover:text-neutral-300"
          onClick={() => void load()}
          disabled={loading}
        >
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>
      {error !== null && (
        <PanelApiError error={error} onRetry={() => void load()} retryLabel="Retry load" />
      )}
      {loading && error === null && (
        <p className="text-sm text-neutral-400">Loading agent sessions…</p>
      )}
      {!loading && error === null && sessions.length === 0 ? (
        <p className="text-sm text-neutral-400">
          No recorded desktop sessions yet. Record one with <code>journey agent --record</code> and
          it appears here.
        </p>
      ) : sessions.length > 0 ? (
        <ul className="grid min-w-0 gap-2">
          {sessions.map((session) => (
            <li
              key={session.id}
              className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-neutral-800 px-3 py-2 text-sm"
            >
              <span className="min-w-0 flex-1 truncate" title={session.instruction}>
                {session.instruction}
              </span>
              <span className="shrink-0 text-xs text-neutral-400">
                {session.platform} · {session.outcome ?? 'running'} · {session.frames} frame(s)
                {session.projected ? ` · ${session.steps} step(s)` : ' · raw recording'}
                {session.redactedEntries > 0 ? ` · ${session.redactedEntries} redacted` : ''}
              </span>
              <button
                type="button"
                aria-label={`Open session ${session.id} in Studio`}
                className="inline-flex min-h-7 items-center rounded border border-neutral-700 px-2 py-0.5 text-xs hover:border-neutral-500 disabled:opacity-40"
                disabled={busy || opening !== null}
                onClick={() => void open(session)}
              >
                {opening === session.id ? 'Opening…' : 'Open in Studio'}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
