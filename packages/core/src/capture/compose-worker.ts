/**
 * Composition worker thread.
 *
 * Receives the prepared composition as worker data and renders one requested
 * output frame per message with the same `createFrameRenderer` the calling
 * thread uses. The main thread owns ordering, reuse and encoder backpressure;
 * this thread only draws pixels, so the parallel path cannot change output.
 */

import { parentPort, workerData } from 'node:worker_threads';
import {
  createFrameRenderer,
  type ComposeWorkerRequest,
  type ComposeWorkerResponse,
  type PreparedCompose,
} from './compositor.js';

const port = parentPort;
if (!port) throw new Error('The composition worker must run in a worker thread.');
const workerPort = port;

const renderer = createFrameRenderer(workerData as PreparedCompose);

/**
 * Send a rendered frame back without copying it when possible. Each rendered
 * frame has its own fresh buffer that the worker never touches again, so its
 * ArrayBuffer can be transferred; large canvas buffers are dedicated and not
 * part of a shared pool. If transfer is not possible, fall back to a clone.
 */
function postResponse(response: ComposeWorkerResponse): void {
  const buffer = response.buffer;
  if (buffer) {
    const backing = buffer.buffer;
    if (
      backing instanceof ArrayBuffer &&
      buffer.byteOffset === 0 &&
      buffer.byteLength === backing.byteLength
    ) {
      try {
        workerPort.postMessage(response, [backing]);
        return;
      } catch {
        // Fall through to a structured clone; the buffer was not detached.
      }
    }
  }
  workerPort.postMessage(response);
}

workerPort.on('message', (request: ComposeWorkerRequest) => {
  renderer
    .render(request.tMs)
    .then((frame) => {
      const response: ComposeWorkerResponse = {
        id: request.id,
        buffer: frame.buffer,
        decodeMs: frame.decodeMs,
        drawMs: frame.drawMs,
      };
      postResponse(response);
    })
    .catch((error: unknown) => {
      const response: ComposeWorkerResponse = {
        id: request.id,
        error: error instanceof Error ? error.message : String(error),
      };
      workerPort.postMessage(response);
    });
});
