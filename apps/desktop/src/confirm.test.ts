import { describe, expect, it } from 'vitest';
import { ConfirmationQueue } from './confirm.js';

function firstPendingId(queue: ConfirmationQueue): string {
  const [pending] = queue.pending();
  if (pending === undefined) {
    throw new Error('expected a pending confirmation');
  }
  return pending.id;
}

describe('ConfirmationQueue', () => {
  it('resolves an allowed confirmation with true', async () => {
    const queue = new ConfirmationQueue();

    const answer = queue.ask({ type: 'click' }, ['outside the approved origin']);
    expect(queue.pending()).toHaveLength(1);

    expect(queue.resolve(firstPendingId(queue), true)).toBe(true);
    await expect(answer).resolves.toBe(true);
    expect(queue.pending()).toEqual([]);
  });

  it('resolves a denied confirmation with false', async () => {
    const queue = new ConfirmationQueue();

    const answer = queue.ask({ type: 'purchase' }, ['purchase actions are blocked']);

    expect(queue.resolve(firstPendingId(queue), false)).toBe(true);
    await expect(answer).resolves.toBe(false);
    expect(queue.pending()).toEqual([]);
  });

  it('denies every pending confirmation on denyAll', async () => {
    const queue = new ConfirmationQueue();

    const first = queue.ask('first action', ['reason one']);
    const second = queue.ask('second action', ['reason two']);
    expect(queue.pending()).toHaveLength(2);

    queue.denyAll();

    await expect(Promise.all([first, second])).resolves.toEqual([false, false]);
    expect(queue.pending()).toEqual([]);
  });

  it('returns false when resolving an unknown id', () => {
    const queue = new ConfirmationQueue();

    expect(queue.resolve('missing', true)).toBe(false);
  });
});
