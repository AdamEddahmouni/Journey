import { describe, expect, it } from 'vitest';
import { JobManager } from './jobs.js';

/**
 * Graceful shutdown: every running job is aborted and its own cleanup is
 * awaited, but a job that ignores the signal cannot hang the process.
 */
describe('job shutdown', () => {
  it('aborts every running job and waits for its cleanup', async () => {
    const jobs = new JobManager();
    const first = jobs.create('plan');
    const second = jobs.create('record');
    const cleaned: string[] = [];
    jobs.track(
      first,
      new Promise<void>((resolve) => {
        first.controller.signal.addEventListener('abort', () => {
          cleaned.push('plan');
          resolve();
        });
      }),
    );
    jobs.track(
      second,
      new Promise<void>((resolve) => {
        second.controller.signal.addEventListener('abort', () => {
          cleaned.push('record');
          resolve();
        });
      }),
    );

    await jobs.shutdown();

    expect(first.controller.signal.aborted).toBe(true);
    expect(second.controller.signal.aborted).toBe(true);
    expect(cleaned.sort()).toEqual(['plan', 'record']);
  });

  it('reports the aborted job as cancelled, not failed', () => {
    const jobs = new JobManager();
    const job = jobs.create('plan');
    jobs.cancel(job.id);
    jobs.fail(job, new Error('Planning cancelled.'));
    expect(job.status).toBe('cancelled');
  });

  it('redacts secrets from stored job errors and their done event', () => {
    const jobs = new JobManager();
    const job = jobs.create('record');
    const seen: unknown[] = [];
    job.emitter.on('event', (event) => seen.push(event));
    jobs.fail(
      job,
      new Error(
        'page.goto failed at https://alice:CANARY_JOB_PASSWORD@example.test/path?access_token=CANARY_JOB_TOKEN with Bearer CANARY_JOB_BEARER',
      ),
    );
    expect(job.error).toContain('https://example.test/path?access_token=redacted');
    expect(job.error).not.toContain('CANARY_JOB');
    expect(seen[0]).toMatchObject({ type: 'done', error: job.error });
  });

  it('aborts a job that is tracked after shutdown started', async () => {
    const jobs = new JobManager();
    const first = jobs.create('record');
    jobs.track(
      first,
      new Promise<void>((resolve) => {
        first.controller.signal.addEventListener('abort', () => resolve());
      }),
    );
    const shutdown = jobs.shutdown(100);
    const late = jobs.create('plan');
    jobs.track(
      late,
      new Promise<void>((resolve) => {
        late.controller.signal.addEventListener('abort', () => resolve());
      }),
    );
    await shutdown;
    // Nothing may escape the drain by being created while it runs.
    expect(late.controller.signal.aborted).toBe(true);
  });

  it('does not wait forever for a job that ignores the signal', async () => {
    const jobs = new JobManager();
    const stuck = jobs.create('record');
    jobs.track(stuck, new Promise<void>(() => {}));
    const started = Date.now();
    const drained = await jobs.shutdown(50);
    expect(drained).toBe(false);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('leaves finished jobs untouched', async () => {
    const jobs = new JobManager();
    const done = jobs.create('export');
    jobs.complete(done, {});
    await jobs.shutdown(50);
    expect(done.status).toBe('completed');
  });
});
