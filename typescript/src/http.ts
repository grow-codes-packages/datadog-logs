// Service-owned: Datadog-specific HTTP plumbing on top of the generated transport
// (DECISIONS 3: 403 → AuthenticationError; DECISIONS 5: X-RateLimit-Reset as retry hint).

import type { Dispatcher } from "undici";
import {
  AuthenticationError,
  CancelledError,
  DatadogLogsError,
  ErrorCode,
  responseHeaderInterceptor,
  type RequestOptions,
  type ResponseHeaders,
  type TransportResponse,
  type HttpTransport,
} from "./core/index.js";

/** Rate-limit headers sent by the Datadog API. */
export const RATE_LIMIT_RESET_HEADER = "x-ratelimit-reset";

/**
 * The `Retry-After` value to add for a 429/503 response that has no `Retry-After` but carries
 * `X-RateLimit-Reset` (seconds until the window resets); `undefined` when nothing changes.
 * TypeScript transport detail, not part of the cross-language API. @internal
 */
export function retryAfterFromRateLimitReset(
  statusCode: number,
  headers: Readonly<ResponseHeaders>,
): string | undefined {
  if (statusCode !== 429 && statusCode !== 503) return undefined;
  if (headers["retry-after"] !== undefined) return undefined;
  const reset = headers[RATE_LIMIT_RESET_HEADER];
  const value = Array.isArray(reset) ? reset[0] : reset;
  if (value === undefined || !/^\d+(\.\d+)?$/.test(value.trim())) return undefined;
  return value.trim();
}

/**
 * undici interceptor: when a 429/503 response has no `Retry-After` but carries
 * `X-RateLimit-Reset` (seconds until the window resets), exposes it as `Retry-After` so the shared
 * transport honours it as the retry hint. Built on the generated {@link responseHeaderInterceptor},
 * which also updates undici 8's raw headers that `fetch` reads.
 */
export const rateLimitInterceptor: Dispatcher.DispatcherComposeInterceptor =
  responseHeaderInterceptor((statusCode, headers) => {
    const retryAfter = retryAfterFromRateLimitReset(statusCode, headers);
    return retryAfter === undefined ? undefined : { "retry-after": retryAfter };
  });

/**
 * Maps Datadog's 403 (invalid or missing key, or a key without the needed permission) onto
 * {@link AuthenticationError}, keeping `httpStatus` 403, the request id and the message.
 */
export function mapDatadogError(err: unknown): unknown {
  if (!(err instanceof DatadogLogsError)) return err;
  if (err.code !== ErrorCode.PermissionDenied || err.httpStatus !== 403) return err;
  return new AuthenticationError(err.message, {
    httpStatus: 403,
    ...(err.requestId === undefined ? {} : { requestId: err.requestId }),
    ...(err.cause === undefined ? {} : { cause: err.cause }),
  });
}

/**
 * Sends a request through the transport and applies {@link mapDatadogError}. A call on a closed
 * client throws `CancelledError` (code `CANCELLED`), like the other four languages.
 */
export async function datadogRequest<T>(
  transport: HttpTransport,
  options: RequestOptions,
): Promise<TransportResponse<T>> {
  if (transport.closed) {
    throw new CancelledError(`${options.operation ?? options.path}: client is closed`);
  }
  try {
    return await transport.request<T>(options);
  } catch (err) {
    throw mapDatadogError(err);
  }
}

/** Joins a base URL and an absolute path. */
export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}${path}`;
}
