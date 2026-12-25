// Server-Sent Events: one long HTTP response made of small frames.

const HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  // Compression and proxies would collect the frames and send them all at the end.
  "Cache-Control": "no-cache, no-transform",
  "X-Accel-Buffering": "no",
};

type Send = (event: string, data: unknown) => void;

// `gone` fires when the client disconnects or cancels the response body.
export function eventStream(
  request: Request,
  run: (send: Send, gone: AbortSignal) => Promise<void>,
): Response {
  const cancelled = new AbortController();
  const gone = AbortSignal.any([request.signal, cancelled.signal]);
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      await run((event, data) => {
        // JSON never contains a raw line break, so the data always fits on one line.
        if (!gone.aborted) controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      }, gone);
      if (!cancelled.signal.aborted) controller.close();
    },
    cancel() {
      cancelled.abort();
    },
  });
  return new Response(body, { headers: HEADERS });
}
