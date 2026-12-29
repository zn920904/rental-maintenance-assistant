import { afterEach, describe, expect, test, vi } from "vitest";
import { runWorker } from "@/dispatch/worker";
import { offerMs, retryDelayMs, statusOf, summaryAttempts } from "@/domain/dispatch";

afterEach(() => {
  vi.restoreAllMocks();
});

test("the more urgent the job, the less time a company has to answer", () => {
  expect([offerMs("emergency"), offerMs("urgent"), offerMs("routine")].map((ms) => ms / 60_000)).toEqual([10, 120, 480]);
  expect(offerMs("emergency", 0.01)).toBe(6_000);
  expect(summaryAttempts("emergency")).toBe(1);
  expect(summaryAttempts("routine")).toBeGreaterThan(1);
});

test("the limit of a delay doubles up to a minute, and chance decides below it", () => {
  const longest = [1, 2, 3, 4, 5, 6, 20].map((attempt) => retryDelayMs(attempt, () => 0.999999));
  expect(longest.map((ms) => Math.round(ms / 1000))).toEqual([2, 4, 8, 16, 32, 60, 60]);
  expect(retryDelayMs(3, () => 0)).toBe(0);
  expect(new Set(Array.from({ length: 20 }, () => retryDelayMs(5))).size).toBeGreaterThan(10);
});

test("the status that people see", () => {
  expect([statusOf("summarize", null), statusOf("offer", null), statusOf("wait", null), statusOf("wait", "accepted")]).toEqual([
    "working", "working", "waiting", "accepted",
  ]);
});

describe("the worker", () => {
  const pause = { idle: 5, trouble: 5 };

  test("goes on at once while there is work, and after trouble", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const stop = new AbortController();
    const answers = [true, true, new TypeError("call 555-0100"), false, true];
    const work = vi.fn(async () => {
      const answer = answers.shift();
      if (answers.length === 0) stop.abort();
      if (answer instanceof Error) throw answer;
      return Boolean(answer);
    });
    await runWorker(stop.signal, work, pause);
    expect(work).toHaveBeenCalledTimes(5);
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain("555-0100");
  });

  test("does not rest while there is work", async () => {
    const stop = new AbortController();
    let left = 3;
    await runWorker(stop.signal, async () => {
      if (--left === 0) stop.abort();
      return true;
    }, { idle: 60_000, trouble: 60_000 });
    expect(left).toBe(0);
  });

  test("stops in the middle of a pause, but not in the middle of a step", async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 20);
    await runWorker(stop.signal, async () => false, { idle: 60_000, trouble: 60_000 });

    const again = new AbortController();
    let finished = false;
    const step = async () => {
      again.abort();
      await new Promise((resolve) => setTimeout(resolve, 20));
      finished = true;
      return true;
    };
    await runWorker(again.signal, step, pause);
    expect(finished).toBe(true);
  });
});
