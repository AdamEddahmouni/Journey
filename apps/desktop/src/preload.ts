import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { PendingConfirmation } from './confirm.js';

export interface JourneyApi {
  /** Subscribe to overlay caption updates. Returns an unsubscribe function. */
  onStatus(callback: (caption: string) => void): () => void;
  /** Subscribe to the list of confirmations waiting for an answer. */
  onConfirm(callback: (pending: PendingConfirmation[]) => void): () => void;
  /** Answer one confirmation by id. */
  respond(id: string, allowed: boolean): void;
  /** Ask the main process to stop the run. */
  stop(): void;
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

const journey: JourneyApi = {
  onStatus: (callback) => subscribe<string>('agent:status', callback),
  onConfirm: (callback) => subscribe<PendingConfirmation[]>('agent:confirm', callback),
  respond: (id, allowed) => {
    ipcRenderer.send('agent:confirm:respond', id, allowed);
  },
  stop: () => {
    ipcRenderer.send('agent:stop');
  },
};

contextBridge.exposeInMainWorld('journey', journey);
