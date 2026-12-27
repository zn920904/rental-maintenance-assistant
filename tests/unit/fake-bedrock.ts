import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { EventStreamCodec } from "@smithy/eventstream-codec";
import { fromUtf8, toUtf8 } from "@smithy/util-utf8";
import type { ChatModel } from "@/ai/model";

type Sent = {
  system: { text: string; cachePoint?: { type: string; ttl?: string } }[];
  messages: { role: string; content: { text: string; toolResult?: { content: { text: string }[] } }[] }[];
  toolConfig: {
    tools: { toolSpec: { name: string; inputSchema: { json: Record<string, unknown> } } }[];
    toolChoice: unknown;
  };
};

// The real Bedrock provider with fake keys and a fake network, so requests are built,
// retried and parsed as in production.
// `answer` gets the number of the call, starting at 1.
export function fakeBedrock(answer: (call: number) => Response | Promise<Response>) {
  const sent: Sent[] = [];
  const signals: (AbortSignal | null | undefined)[] = [];
  const bedrock = createAmazonBedrock({
    region: "us-west-2",
    accessKeyId: "test",
    secretAccessKey: "test",
    apiKey: "", // ignore a real key on this computer
    fetch: async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)));
      signals.push(init?.signal);
      return abortable(answer(sent.length), init?.signal);
    },
  });
  const chat: ChatModel = {
    model: bedrock("us.anthropic.claude-haiku-4-5-20251001-v1:0"),
    modelId: "test-model",
    ensureCredentials: async () => {},
  };
  return { chat, sent, signals };
}

function abortable<T>(value: T | Promise<T>, signal?: AbortSignal | null) {
  return new Promise<T>((resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason));
    Promise.resolve(value).then(resolve, reject);
  });
}

type BedrockUsage = { inputTokens: number; cacheReadInputTokens?: number; cacheWriteInputTokens?: number };

const converse = (content: unknown[], stopReason: string, usage: Partial<BedrockUsage> = {}) =>
  Response.json({
    output: { message: { role: "assistant", content } },
    stopReason,
    usage: { inputTokens: 700, outputTokens: 60, totalTokens: 760, ...usage },
    metrics: { latencyMs: 5 },
  });

export const jsonAnswer = (input: unknown, usage?: Partial<BedrockUsage>) =>
  converse([{ toolUse: { toolUseId: "t1", name: "json", input } }], "tool_use", usage);
export const turnAnswer = (turn: unknown, usage?: Partial<BedrockUsage>) => jsonAnswer({ turn }, usage);
export const briefAnswer = (brief: unknown) => jsonAnswer(brief);

export const toolAnswer = (name: string, input: unknown, usage?: Partial<BedrockUsage>) =>
  converse([{ toolUse: { toolUseId: "t1", name, input } }], "tool_use", usage);

export const textAnswer = (text: string) => converse([{ text }], "end_turn");

export const awsError = (status: number, name: string) =>
  Response.json(
    { message: `${name} from the fake server` },
    { status, headers: { "x-amzn-errortype": `${name}:http://internal.amazon.com/`, "retry-after-ms": "5" } },
  );

// Real AWS event-stream frames, made with the codec that the provider uses to read them.
const codec = new EventStreamCodec(toUtf8, fromUtf8);
const frame = (headers: Record<string, string>, body: unknown) =>
  codec.encode({
    headers: Object.fromEntries(
      Object.entries(headers).map(([name, value]) => [name, { type: "string" as const, value }]),
    ),
    body: fromUtf8(JSON.stringify(body)),
  });
const event = (type: string, body: unknown) =>
  frame({ ":message-type": "event", ":event-type": type, ":content-type": "application/json" }, body);
export const exception = (type: string) =>
  frame({ ":message-type": "exception", ":exception-type": type, ":content-type": "application/json" }, { message: "from the fake server" });

type Mode = "jsonTool" | "outputFormat";

// The frames of one streamed answer, five characters of JSON at a time.
export function turnFrames(turn: unknown, mode: Mode) {
  const pieces = (JSON.stringify({ turn }).match(/[^]{1,5}/gu) ?? []) as string[];
  const tool = mode === "jsonTool";
  return [
    event("messageStart", { role: "assistant" }),
    ...(tool
      ? [event("contentBlockStart", { contentBlockIndex: 0, start: { toolUse: { toolUseId: "t1", name: "json" } } })]
      : []),
    ...pieces.map((text) =>
      event("contentBlockDelta", { contentBlockIndex: 0, delta: tool ? { toolUse: { input: text } } : { text } }),
    ),
    event("contentBlockStop", { contentBlockIndex: 0 }),
    event("messageStop", { stopReason: tool ? "tool_use" : "end_turn" }),
    event("metadata", { usage: { inputTokens: 700, outputTokens: 60, totalTokens: 760 }, metrics: { latencyMs: 5 } }),
  ];
}

// A step that writes the start of a turn and then calls a tool instead of finishing.
export function textThenToolFrames(turn: unknown, name: string, input: unknown) {
  const text = JSON.stringify({ turn }).slice(0, 70);
  return [
    event("messageStart", { role: "assistant" }),
    event("contentBlockDelta", { contentBlockIndex: 0, delta: { text } }),
    event("contentBlockStop", { contentBlockIndex: 0 }),
    event("contentBlockStart", { contentBlockIndex: 1, start: { toolUse: { toolUseId: "t1", name } } }),
    event("contentBlockDelta", { contentBlockIndex: 1, delta: { toolUse: { input: JSON.stringify(input) } } }),
    event("contentBlockStop", { contentBlockIndex: 1 }),
    event("messageStop", { stopReason: "tool_use" }),
    event("metadata", { usage: { inputTokens: 700, outputTokens: 60, totalTokens: 760 }, metrics: { latencyMs: 5 } }),
  ];
}

// Sends one chunk at a time. With `open`, the connection stays open and nothing more arrives.
export function streamAnswer(chunks: Uint8Array[], { open = false } = {}) {
  const rest = [...chunks];
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      await new Promise((resolve) => setTimeout(resolve, 1));
      const next = rest.shift();
      if (next) controller.enqueue(next);
      else if (!open) controller.close();
      else await new Promise(() => {});
    },
  });
  return new Response(body, { headers: { "content-type": "application/vnd.amazon.eventstream" } });
}
