import { UI_MESSAGE_STREAM_HEADERS } from 'ai';
import { HttpError } from '../http.js';

interface Run {
  controller: AbortController;
  /** SSE text sent so far, replayed to clients that reconnect. */
  events: string[];
  listeners: Set<() => void>;
  done: boolean;
  /** Resolves once the run has ended and its reply is saved. */
  finished: Promise<void>;
  markFinished: () => void;
}

/**
 * Generations currently running, by chat. A run outlives the request that
 * started it so a reloaded page can resume the stream and Stop can abort it.
 */
export class RunRegistry {
  private runs = new Map<string, Run>();

  isRunning(chatId: string) {
    return this.runs.has(chatId);
  }

  /** Registers a new run; only one run per chat at a time. */
  start(chatId: string): AbortController {
    if (this.runs.has(chatId))
      throw new HttpError(409, 'A response is already being generated.');
    const { promise, resolve } = Promise.withResolvers<void>();
    const run: Run = {
      controller: new AbortController(),
      events: [],
      listeners: new Set(),
      done: false,
      finished: promise,
      markFinished: resolve,
    };
    this.runs.set(chatId, run);
    return run.controller;
  }

  /** Consumes a copy of the run's SSE stream until it ends. */
  async record(chatId: string, stream: ReadableStream<string>) {
    const run = this.runs.get(chatId);
    if (!run) return;
    try {
      for await (const event of stream) {
        run.events.push(event);
        run.listeners.forEach((notify) => notify());
      }
    } finally {
      this.finish(chatId);
    }
  }

  /** Ends a run that never produced a stream (for example a setup error). */
  finish(chatId: string) {
    const run = this.runs.get(chatId);
    if (!run) return;
    run.done = true;
    run.listeners.forEach((notify) => notify());
    this.runs.delete(chatId);
    run.markFinished();
  }

  /** Aborts the run and waits until it has ended, so a new one can start. */
  async stop(chatId: string) {
    const run = this.runs.get(chatId);
    if (!run) return;
    run.controller.abort();
    await run.finished;
  }

  stopAll() {
    for (const run of this.runs.values()) run.controller.abort();
  }

  /** An SSE response replaying the run from the start, or null if idle. */
  resume(chatId: string): Response | null {
    const run = this.runs.get(chatId);
    if (!run) return null;
    let sent = 0;
    let notify: () => void = () => {};
    const body = new ReadableStream<string>({
      start(controller) {
        notify = () => {
          while (sent < run.events.length)
            controller.enqueue(run.events[sent++]!);
          if (run.done) {
            run.listeners.delete(notify);
            controller.close();
          }
        };
        run.listeners.add(notify);
        notify();
      },
      cancel() {
        run.listeners.delete(notify);
      },
    });
    return new Response(body.pipeThrough(new TextEncoderStream()), {
      headers: UI_MESSAGE_STREAM_HEADERS,
    });
  }
}
