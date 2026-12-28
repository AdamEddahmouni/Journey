import { useCallback, useEffect, useState } from 'react';
import type { StoredProjectSummary } from '@shared/types';
import { PanelApiError } from '@/components/PanelApiError';
import { api } from '@/lib/api';

export function ProjectsPanel({
  refreshKey,
  onOpen,
  onDeleted,
}: {
  refreshKey: number;
  onOpen: (projectId: string) => void;
  onDeleted?: (projectId: string) => void;
}) {
  const [projects, setProjects] = useState<StoredProjectSummary[]>([]);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const payload = await api<{ projects: StoredProjectSummary[] }>('/api/projects');
      setProjects(payload.projects);
      setLoadError(null);
    } catch (cause) {
      setLoadError(cause);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const remove = async (id: string) => {
    try {
      await api(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setConfirmingId(null);
      onDeleted?.(id);
      await load();
    } catch (cause) {
      setLoadError(cause);
    }
  };

  return (
    <div className="grid gap-2">
      <div className="flex justify-end">
        <button
          type="button"
          className="inline-flex min-h-6 items-center text-xs text-neutral-400 hover:text-neutral-300 disabled:opacity-40"
          onClick={() => void load()}
          disabled={loading}
        >
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>
      {loadError !== null && <PanelApiError error={loadError} onRetry={() => void load()} />}
      {loadError === null && loading && (
        <p className="text-sm text-neutral-400">Loading saved projects…</p>
      )}
      {loadError === null && !loading && projects.length === 0 && (
        <p className="text-sm text-neutral-400">
          No saved projects yet. Save a demonstration and it appears here.
        </p>
      )}
      {loadError === null && projects.length > 0 && (
        <ul className="grid gap-2">
          {projects.map((project) => (
            <li
              key={project.id}
              className="flex flex-wrap items-center gap-2 rounded-md border border-neutral-800 px-3 py-2 text-sm"
            >
              <span className="min-w-0 flex-1 truncate">{project.name}</span>
              <span className="shrink-0 text-xs text-neutral-400">
                {new Date(project.savedAt).toLocaleString()}
              </span>
              {confirmingId === project.id ? (
                <>
                  <span className="shrink-0 text-xs text-red-300">Delete permanently?</span>
                  <button
                    type="button"
                    className="inline-flex min-h-6 items-center rounded border border-red-700 px-2 text-xs text-red-300 hover:bg-red-950"
                    onClick={() => void remove(project.id)}
                  >
                    Yes, delete
                  </button>
                  <button
                    type="button"
                    className="inline-flex min-h-6 items-center rounded border border-neutral-700 px-2 text-xs text-neutral-300 hover:border-neutral-500"
                    onClick={() => setConfirmingId(null)}
                  >
                    Keep
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="inline-flex min-h-6 items-center rounded border border-neutral-700 px-2 text-xs hover:border-neutral-500"
                    onClick={() => onOpen(project.id)}
                  >
                    Open
                  </button>
                  <button
                    type="button"
                    className="inline-flex min-h-6 items-center rounded border border-neutral-800 px-2 text-xs text-neutral-400 hover:border-red-800 hover:text-red-300"
                    onClick={() => setConfirmingId(project.id)}
                  >
                    Delete
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
