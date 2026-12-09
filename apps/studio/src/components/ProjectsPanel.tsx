import { useCallback, useEffect, useState } from 'react';
import type { StoredProjectSummary } from '@shared/types';
import { api } from '@/lib/api';

export function ProjectsPanel({
  refreshKey,
  onOpen,
}: {
  refreshKey: number;
  onOpen: (projectId: string) => void;
}) {
  const [projects, setProjects] = useState<StoredProjectSummary[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const payload = await api<{ projects: StoredProjectSummary[] }>('/api/projects');
      setProjects(payload.projects);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const remove = async (id: string) => {
    try {
      await api(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  if (error) return <p className="text-sm text-red-400">{error}</p>;
  if (projects.length === 0)
    return <p className="text-sm text-neutral-500">No saved projects yet.</p>;

  return (
    <ul className="grid gap-2">
      {projects.map((project) => (
        <li
          key={project.id}
          className="flex items-center gap-3 rounded-md border border-neutral-800 px-3 py-2 text-sm"
        >
          <span className="min-w-0 flex-1 truncate">{project.name}</span>
          <span className="shrink-0 text-xs text-neutral-500">
            {new Date(project.savedAt).toLocaleString()}
          </span>
          <button
            type="button"
            className="rounded border border-neutral-700 px-2 py-0.5 text-xs hover:border-neutral-500"
            onClick={() => onOpen(project.id)}
          >
            Open
          </button>
          <button
            type="button"
            className="rounded border border-neutral-800 px-2 py-0.5 text-xs text-neutral-400 hover:border-red-800 hover:text-red-300"
            onClick={() => void remove(project.id)}
          >
            Delete
          </button>
        </li>
      ))}
    </ul>
  );
}
