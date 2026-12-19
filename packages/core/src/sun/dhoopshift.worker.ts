import type { DhoopInput, DhoopResult } from '@winterwise/contracts';
import { dhoopShiftPlan } from './dhoopshift';

export interface DhoopWorkerRequest {
  id: string;
  input: DhoopInput;
}

export interface DhoopWorkerResponse {
  id: string;
  result?: DhoopResult;
  error?: string;
}

/**
 * Pure request handler used by the browser web worker for large terraces (diagonal > 336 m).
 */
export function handleDhoopWorkerMessage(message: DhoopWorkerRequest): DhoopWorkerResponse {
  try {
    return { id: message.id, result: dhoopShiftPlan(message.input) };
  } catch (err) {
    return { id: message.id, error: err instanceof Error ? err.message : String(err) };
  }
}

// Register worker listener only when executed inside a Web Worker context.
interface WorkerScopeLike {
  onmessage: ((event: { data: DhoopWorkerRequest }) => void) | null;
  postMessage: (message: DhoopWorkerResponse) => void;
}

const maybeWorker = globalThis as unknown as Partial<WorkerScopeLike>;
if (typeof maybeWorker.postMessage === 'function' && 'importScripts' in globalThis) {
  maybeWorker.onmessage = (event: { data: DhoopWorkerRequest }) => {
    maybeWorker.postMessage!(handleDhoopWorkerMessage(event.data));
  };
}
