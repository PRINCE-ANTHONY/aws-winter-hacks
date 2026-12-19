import type { ZodType, ZodTypeDef } from 'zod';
import type { ErrorEnvelope } from '@winterwise/contracts';

export const DEFAULT_MAX_BODY_BYTES = 64 * 1024;
export const TRIP_MAX_BODY_BYTES = 256 * 1024;

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface ApiResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

export function jsonResponse(statusCode: number, body: unknown, extraHeaders: Record<string, string> = {}): ApiResponse {
  return {
    statusCode,
    headers: {
      'content-type': 'application/json',
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  };
}

export function errorResponse(err: unknown, extraHeaders: Record<string, string> = {}): ApiResponse {
  if (err instanceof HttpError) {
    const envelope: ErrorEnvelope = {
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
    };
    return jsonResponse(err.status, envelope, extraHeaders);
  }
  const envelope: ErrorEnvelope = {
    error: {
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
    },
  };
  return jsonResponse(500, envelope, extraHeaders);
}

export function parseJsonBody<T>(raw: string | undefined, schema: ZodType<T, ZodTypeDef, unknown>, maxBytes = DEFAULT_MAX_BODY_BYTES): T {
  const bytes = Buffer.byteLength(raw ?? '', 'utf8');
  if (bytes > maxBytes) {
    throw new HttpError(400, 'BAD_REQUEST', `Request body exceeds ${maxBytes} bytes`);
  }
  let parsed: unknown;
  try {
    parsed = raw ? JSON.parse(raw) : {};
  } catch {
    throw new HttpError(400, 'BAD_REQUEST', 'Invalid JSON body');
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw new HttpError(400, 'BAD_REQUEST', 'Request validation failed', result.error.flatten());
  }
  return result.data;
}

export function getCorsHeaders(origin: string | undefined, allowedOrigins: readonly string[]): Record<string, string> {
  if (!origin) return {};
  if (!allowedOrigins.includes(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-headers': 'authorization,content-type',
    'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
    vary: 'Origin',
  };
}

