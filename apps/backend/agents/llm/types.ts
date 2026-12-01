import type {
  ChatCompletionContentPart,
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources";

export type Message = ChatCompletionMessageParam;

/** Content of a user message: plain text or multimodal parts (e.g. image_url). */
export type UserContent = string | ChatCompletionContentPart[];

export interface ChatOptions {
  temperature?: number;
  maxTokens?: number;
  /** Overrides the LLM_MODEL env default for this call (e.g. routing to a vision-capable model). */
  model?: string;
  /** Short tag for the per-call usage log line (e.g. "coach"). */
  label?: string;
}

export interface StructuredOptions extends ChatOptions {}

/**
 * A tool the agent can call. parametersJsonSchema must be a valid JSON Schema object.
 * Use zodToJsonSchema (or write manually) to produce from a Zod schema.
 */
export interface AgentTool<
  TParams = Record<string, unknown>,
  TResult = unknown,
> {
  name: string;
  description: string;
  /** Valid JSON Schema describing the parameters object */
  parametersJsonSchema: Record<string, unknown>;
  execute: (params: TParams) => Promise<TResult>;
}

export type OpenAITool = ChatCompletionTool;
