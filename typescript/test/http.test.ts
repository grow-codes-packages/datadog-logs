import type { Dispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { joinUrl, rateLimitInterceptor, retryAfterFromRateLimitReset } from "../src/index.js";

type AnyHandler = Record<string, unknown>;

/** Runs the interceptor against a fake dispatch and returns the handler it passed on. */
function intercept(handler: AnyHandler): AnyHandler {
  let passed: AnyHandler | undefined;
  const dispatch = ((_opts: unknown, h: AnyHandler) => {
    passed = h;
    return true;
  }) as unknown as Dispatcher["dispatch"];
  rateLimitInterceptor(dispatch)(
    { path: "/", method: "GET" },
    handler as unknown as Dispatcher.DispatchHandler,
  );
  return passed!;
}

describe("rateLimitInterceptor", () => {
  it("adds retry-after from x-ratelimit-reset on 429/503 only", () => {
    expect(retryAfterFromRateLimitReset(429, { "x-ratelimit-reset": " 12 " })).toBe("12");
    expect(retryAfterFromRateLimitReset(503, { "x-ratelimit-reset": ["5", "6"] })).toBe("5");
    expect(retryAfterFromRateLimitReset(200, { "x-ratelimit-reset": "12" })).toBeUndefined();
    expect(
      retryAfterFromRateLimitReset(429, { "retry-after": "1", "x-ratelimit-reset": "5" }),
    ).toBeUndefined();
    expect(retryAfterFromRateLimitReset(429, { "x-ratelimit-reset": "soon" })).toBeUndefined();
    expect(retryAfterFromRateLimitReset(429, {})).toBeUndefined();
  });

  it("onResponseStart: adds retry-after to the header object and the raw headers", () => {
    const seen: Record<string, unknown>[] = [];
    const h = intercept({
      onResponseStart: (_c: unknown, _s: number, headers: Record<string, unknown>) => {
        seen.push(headers);
      },
    });
    const start = (
      h.onResponseStart as (c: unknown, s: number, h: Record<string, unknown>) => void
    ).bind(h);
    const controller = { rawHeaders: [Buffer.from("x-ratelimit-reset"), Buffer.from("5")] };
    start(controller, 429, { "x-ratelimit-reset": ["5", "6"] });
    start({}, 503, { "x-ratelimit-reset": "x" });
    start({}, 429, { "retry-after": "1", "x-ratelimit-reset": "5" });
    start({}, 204, { "x-ratelimit-reset": "5" });
    expect(seen).toEqual([
      { "x-ratelimit-reset": ["5", "6"], "retry-after": "5" },
      { "x-ratelimit-reset": "x" },
      { "retry-after": "1", "x-ratelimit-reset": "5" },
      { "x-ratelimit-reset": "5" },
    ]);
    expect(controller.rawHeaders.map(String)).toEqual([
      "x-ratelimit-reset",
      "5",
      "retry-after",
      "5",
    ]);
  });

  it("joinUrl trims trailing slashes", () => {
    expect(joinUrl("http://a:1//", "/api/v2/logs")).toBe("http://a:1/api/v2/logs");
  });
});
