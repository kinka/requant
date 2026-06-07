import { validate } from "./validate";
import { SYSTEM_PROMPT } from "./prompts";
import type { StrategyDSL } from "./schema";

export interface NLCompilerOptions {
  client?: {
    complete?: (systemPrompt: string, userPrompt: string) => Promise<string>;
    chat?: {
      completions?: {
        create?: (params: any) => Promise<any>;
      };
    };
    messages?: {
      create?: (params: any) => Promise<any>;
    };
  };
}

export interface NLCompilerResult {
  dsl?: StrategyDSL;
  clarifications?: string[];
  raw: string;
}

function cleanJson(raw: string): string {
  let cleaned = raw.trim();
  // Remove markdown code block fences if present
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```[a-zA-Z]*\r?\n/, "");
  }
  if (cleaned.endsWith("```")) {
    cleaned = cleaned.slice(0, -3);
  }
  return cleaned.trim();
}

/**
 * Compiles a natural language strategy description into a StrategyDSL JSON object.
 * Supports dependency injection of an LLM client.
 */
export async function nlToDSL(text: string, opts: NLCompilerOptions = {}): Promise<NLCompilerResult> {
  if (!opts.client) {
    throw new Error("nlToDSL requires a client parameter for dependency injection.");
  }

  let raw = "";

  try {
    if (typeof opts.client.complete === "function") {
      raw = await opts.client.complete(SYSTEM_PROMPT, text);
    } else if (opts.client.chat?.completions?.create) {
      const response = await opts.client.chat.completions.create({
        model: "gemini-1.5-flash",
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: text },
        ],
        temperature: 0,
      });
      raw = response.choices[0]?.message?.content ?? "";
    } else if (opts.client.messages?.create) {
      const response = await opts.client.messages.create({
        model: "claude-3-opus-20240229",
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: text }],
        temperature: 0,
        max_tokens: 4000,
      });
      raw = response.content[0]?.text ?? "";
    } else {
      throw new Error("Unsupported LLM client structure. Provide a complete, chat.completions, or messages.create method.");
    }
  } catch (err: any) {
    return {
      clarifications: [`LLM 调用失败: ${err.message}`],
      raw: "",
    };
  }

  try {
    const cleaned = cleanJson(raw);
    const parsed = JSON.parse(cleaned);

    if (parsed.clarifications && Array.isArray(parsed.clarifications)) {
      return {
        clarifications: parsed.clarifications,
        raw,
      };
    }

    const validation = validate(parsed);
    if (validation.ok) {
      return {
        dsl: validation.dsl,
        raw,
      };
    } else {
      return {
        clarifications: validation.errors,
        raw,
      };
    }
  } catch (err: any) {
    return {
      clarifications: [`JSON 解析错误: ${err.message}`],
      raw,
    };
  }
}
