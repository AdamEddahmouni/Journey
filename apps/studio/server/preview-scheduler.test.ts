import { describe, expect, it } from 'vitest';
import { PreviewScheduler, type PreviewRequest } from './preview-scheduler.js';

function request(id: string, key = 'run-a'): { request: PreviewRequest; started: number[] } {
  const controller = new AbortController();
  const started: number[] = [];
  return {
    started,
    request: {
      id,
      key,
      signal: controller.signal,
      abort: () => controller.abort(),
      started,
    } as PreviewRequest & { started: number[] },
  };
}

function deferred(): {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
} {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('PreviewScheduler', () => {
  it('runs one preview at a time and keeps different runs FIFO', async () => {
    const scheduler = new PreviewScheduler();
    const order: string[] = [];
    const first = deferred();
    const second = deferred();
    const one = scheduler.schedule(request('one', 'run-a').request, async () => {
      order.push('one-start');
      await first.promise;
      order.push('one-end');
    });
    const two = scheduler.schedule(request('two', 'run-b').request, async () => {
      order.push('two-start');
      await second.promise;
      order.push('two-end');
    });
    expect(scheduler.activeId).toBe('one');
    expect(scheduler.pendingCount).toBe(1);
    expect(order).toEqual(['one-start']);
    first.resolve();
    await one;
    expect(scheduler.activeId).toBe('two');
    expect(order).toEqual(['one-start', 'one-end', 'two-start']);
    second.resolve();
    await two;
    expect(scheduler.activeId).toBeNull();
    expect(scheduler.pendingCount).toBe(0);
  });

  it('supersedes older previews for the same run, active and queued', async () => {
    const scheduler = new PreviewScheduler();
    const firstStarted: string[] = [];
    const firstGate = deferred();
    const one = request('one');
    const two = request('two');
    const three = request('three');
    const p1 = scheduler.schedule(one.request, async () => {
      firstStarted.push('one');
      await firstGate.promise;
    });
    // Two arrives while one is active: one is aborted and two waits for the
    // active slot. Three then supersedes two before it ever starts.
    const p2 = scheduler.schedule(two.request, async () => {
      firstStarted.push('two');
    });
    const p3 = scheduler.schedule(three.request, async () => {
      firstStarted.push('three');
    });
    await expect(p2).rejects.toMatchObject({ name: 'AbortError' });
    expect(one.request.signal.aborted).toBe(true);
    expect(two.request.signal.aborted).toBe(true);
    expect(three.request.signal.aborted).toBe(false);
    expect(scheduler.activeId).toBe('one');
    expect(scheduler.pendingCount).toBe(1);
    firstGate.resolve();
    await p1;
    await p3;
    expect(firstStarted).toEqual(['one', 'three']);
    expect(scheduler.activeId).toBeNull();
  });

  it('rejects a pre-aborted request without starting it', async () => {
    const scheduler = new PreviewScheduler();
    const controller = new AbortController();
    controller.abort();
    const started: string[] = [];
    const request: PreviewRequest = {
      id: 'aborted',
      key: 'run-a',
      signal: controller.signal,
      abort: () => {},
    };
    await expect(
      scheduler.schedule(request, async () => {
        started.push('aborted');
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(started).toEqual([]);
    expect(scheduler.activeId).toBeNull();
  });

  it('cancels a queued preview through its AbortSignal', async () => {
    const scheduler = new PreviewScheduler();
    const gate = deferred();
    const active = scheduler.schedule(request('active').request, () => gate.promise);
    const controller = new AbortController();
    const queuedRequest: PreviewRequest = {
      id: 'queued',
      key: 'run-b',
      signal: controller.signal,
      abort: () => {},
    };
    const queued = scheduler.schedule(queuedRequest, async () => {});
    expect(scheduler.pendingCount).toBe(1);
    controller.abort();
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
    expect(scheduler.pendingCount).toBe(0);
    gate.resolve();
    await active;
    expect(scheduler.activeId).toBeNull();
  });

  it('bounds the pending queue across runs and drops the oldest waiter', async () => {
    const scheduler = new PreviewScheduler(2);
    const gate = deferred();
    const active = scheduler.schedule(request('active', 'run-active').request, () => gate.promise);
    const cancelled: string[] = [];
    const pendingPromises: Array<Promise<void>> = [];
    for (const [id, key] of [
      ['one', 'run-1'],
      ['two', 'run-2'],
      ['three', 'run-3'],
      ['four', 'run-4'],
    ] as const) {
      const req = request(id, key);
      const originalAbort = req.request.abort;
      req.request.abort = () => {
        cancelled.push(id);
        originalAbort();
      };
      pendingPromises.push(scheduler.schedule(req.request, async () => {}));
    }
    expect(scheduler.pendingCount).toBe(2);
    await expect(pendingPromises[0]).rejects.toMatchObject({ name: 'AbortError' });
    await expect(pendingPromises[1]).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancelled).toEqual(['one', 'two']);
    gate.resolve();
    await active;
    await Promise.all(pendingPromises.slice(2));
  });

  it('continues to the next queued preview when a task throws', async () => {
    const scheduler = new PreviewScheduler();
    const one = scheduler.schedule(request('one').request, async () => {
      throw new Error('encoder failed');
    });
    const second = scheduler.schedule(request('two', 'run-b').request, async () => {});
    await expect(one).rejects.toThrow('encoder failed');
    await second;
    expect(scheduler.activeId).toBeNull();
  });
});
