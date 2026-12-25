import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import type { ChatModel } from "@/ai/model";

type Sent = {
  system: { text: string }[];
  messages: { role: string; content: { text: string }[] }[];
  toolConfig: {
    tools: { toolSpec: { name: string; inputSchema: { json: Record<string, unknown> } } }[];
    toolChoice: unknown;
  };
};

// The real Bedrock provider with fake keys and a fake network, so requests are built,
// retried and parsed as in production.
export function fakeBedrock(answer: () => Response | Promise<Response>) {
  const sent: Sent[] = [];
  const bedrock = createAmazonBedrock({
    region: "us-west-2",
    accessKeyId: "test",
    secretAccessKey: "test",
    apiKey: "", // ignore a real key on this computer
    fetch: async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return abortable(answer(), init?.signal);
    },
  });
  const chat: ChatModel = {
    model: bedrock("us.anthropic.claude-haiku-4-5-20251001-v1:0"),
    modelId: "test-model",
    ensureCredentials: async () => {},
  };
  return { chat, sent };
}

function abortable<T>(value: T | Promise<T>, signal?: AbortSignal | null) {
  return new Promise<T>((resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason));
    Promise.resolve(value).then(resolve, reject);
  });
}

const converse = (content: unknown[], stopReason: string) =>
  Response.json({
    output: { message: { role: "assistant", content } },
    stopReason,
    usage: { inputTokens: 700, outputTokens: 60, totalTokens: 760 },
    metrics: { latencyMs: 5 },
  });

const jsonAnswer = (input: unknown) =>
  converse([{ toolUse: { toolUseId: "t1", name: "json", input } }], "tool_use");
export const turnAnswer = (turn: unknown) => jsonAnswer({ turn });
export const briefAnswer = jsonAnswer;

export const textAnswer = (text: string) => converse([{ text }], "end_turn");

export const awsError = (status: number, name: string) =>
  Response.json(
    { message: `${name} from the fake server` },
    { status, headers: { "x-amzn-errortype": `${name}:http://internal.amazon.com/`, "retry-after-ms": "5" } },
  );
