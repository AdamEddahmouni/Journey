import type { AgentAction } from '@journey/protocol';
import type { DesktopSurface, DesktopWindow, PerformResult } from './surface.js';

/** A 1x1 transparent PNG, enough for tests that only need a frame. */
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

/** An in-memory desktop with deterministic windows and a full action log. */
export class FakeDesktop implements DesktopSurface {
  windows: DesktopWindow[];
  frontIndex = 0;
  performed: AgentAction[] = [];

  constructor(windows: DesktopWindow[] = [{ app: 'notepad.exe', title: 'Untitled - Notepad' }]) {
    this.windows = [...windows];
  }

  async frontWindow(): Promise<DesktopWindow | undefined> {
    return this.windows[this.frontIndex];
  }

  async listWindows(): Promise<DesktopWindow[]> {
    return [...this.windows];
  }

  async perform(action: AgentAction): Promise<PerformResult> {
    this.performed.push(action);
    if (action.kind === 'window') {
      if (action.operation === 'launch') {
        this.windows.push({ app: action.app, title: action.app });
      }
      const index = this.windows.findIndex((window) => window.app === action.app);
      if (action.operation === 'focus') {
        if (index === -1) return { ok: false, detail: 'no such window' };
        this.frontIndex = index;
      }
      if (action.operation === 'close') {
        if (index === -1) return { ok: false, detail: 'no such window' };
        this.windows.splice(index, 1);
        this.frontIndex = 0;
      }
    }
    return { ok: true };
  }

  async capture(): Promise<Buffer> {
    return TINY_PNG;
  }
}
