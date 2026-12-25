import { expect, test } from "vitest";
import { eventStream } from "@/http/sse";

const request = (signal?: AbortSignal) => new Request("http://test.local", { signal });

test("one frame per event, on one data line, with headers against buffering", async () => {
  const res = eventStream(request(), async (send) => {
    send("partial", { message: "two\nlines 水" });
    send("final", { ok: true });
  });
  expect(res.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
  expect(res.headers.get("cache-control")).toContain("no-transform");
  expect(res.headers.get("x-accel-buffering")).toBe("no");
  expect(await res.text()).toBe(
    'event: partial\ndata: {"message":"two\\nlines 水"}\n\nevent: final\ndata: {"ok":true}\n\n',
  );
});

test("frames leave at once, not at the end", async () => {
  let finish = () => {};
  const res = eventStream(request(), async (send) => {
    send("partial", 1);
    await new Promise<void>((resolve) => (finish = resolve));
  });
  const reader = res.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toContain("partial");
  finish();
  expect((await reader.read()).done).toBe(true);
});

test.each(["cancels the body", "drops the connection"])("tells the work when the client %s", async (how) => {
  const client = new AbortController();
  let work: Promise<void> | undefined;
  const res = eventStream(request(client.signal), (send, gone) => {
    work = (async () => {
      send("partial", 1);
      await new Promise((resolve) => gone.addEventListener("abort", resolve));
      send("final", 2); // must not throw on a closed stream
    })();
    return work;
  });
  const reader = res.body!.getReader();
  await reader.read();
  if (how === "cancels the body") await reader.cancel();
  else client.abort();
  await work;
  expect((await reader.read()).done).toBe(true);
});
