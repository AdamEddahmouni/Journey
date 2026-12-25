import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { PendingConfirmation } from './confirm.js';
import type { SessionStatus } from './session.js';

export type StartResult = { ok: true } | { ok: false; error: string };

export interface StartOptions {
  /** Opt in to saving session frames and a timeline sidecar. */
  record?: boolean;
}

export interface JourneyApi {
  /** Start an agent run. Resolves with what the main process did. */
  start(instruction: string, options?: StartOptions): Promise<StartResult>;
  /** Subscribe to overlay status updates. Returns an unsubscribe function. */
  onStatus(callback: (status: SessionStatus) => void): () => void;
  /** Subscribe to the list of confirmations waiting for an answer. */
  onConfirm(callback: (pending: PendingConfirmation[]) => void): () => void;
  /** Answer one confirmation by id. */
  respond(id: string, allowed: boolean): void;
  /** Ask the main process to stop the run. */
  stop(): void;
  /** Open the local Studio window served by the shell. */
  openStudio(): void;
}

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: T): void => {
    callback(payload);
  };

  ipcRenderer.on(channel, listener);

  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

/** The main process is trusted, but the shape is still checked before use. */
function toStartResult(value: unknown): StartResult {
  if (
    value !== null &&
    typeof value === 'object' &&
    'ok' in value &&
    typeof value.ok === 'boolean'
  ) {
    if (value.ok) {
      return { ok: true };
    }
    const error =
      'error' in value && typeof value.error === 'string' ? value.error : 'The agent failed.';
    return { ok: false, error };
  }
  return { ok: false, error: 'The agent returned an unexpected result.' };
}

const journey: JourneyApi = {
  start: async (instruction, options) =>
    toStartResult(await ipcRenderer.invoke('agent:start', instruction, options ?? {})),
  onStatus: (callback) => subscribe<SessionStatus>('agent:status', callback),
  onConfirm: (callback) => subscribe<PendingConfirmation[]>('agent:confirm', callback),
  respond: (id, allowed) => {
    ipcRenderer.send('agent:confirm:respond', id, allowed);
  },
  stop: () => {
    ipcRenderer.send('agent:stop');
  },
  openStudio: () => {
    ipcRenderer.send('studio:open');
  },
};

contextBridge.exposeInMainWorld('journey', journey);
