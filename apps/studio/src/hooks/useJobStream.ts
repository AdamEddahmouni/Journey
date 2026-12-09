import { useEffect, useRef } from 'react';
import type { JobEvent } from '@shared/types';

/**
 * Subscribe to a Studio job's Server-Sent Events stream.
 * The stream closes itself after the terminal `done` event.
 */
export function useJobStream(jobId: string | null, onEvent: (event: JobEvent) => void): void {
  const handler = useRef(onEvent);
  handler.current = onEvent;

  useEffect(() => {
    if (!jobId) return;
    const source = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/events`);
    source.onmessage = (message) => {
      const event = JSON.parse(message.data) as JobEvent;
      handler.current(event);
      if (event.type === 'done') source.close();
    };
    source.onerror = () => source.close();
    return () => source.close();
  }, [jobId]);
}
