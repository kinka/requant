import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { SYMBOL_NAMES } from "./data";
import { strategySpecSchema, type StrategySpec } from "./strategy";

interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

// 读 ~/.codex 下的 OpenAI 兼容服务配置（auth.json 的 key + config.toml 的 base_url/model）
export function loadLlmConfig(): LlmConfig | null {
  try {
    const auth = JSON.parse(readFileSync(join(homedir(), ".codex/auth.json"), "utf-8")) as {
      OPENAI_API_KEY?: string;
    };
    if (!auth.OPENAI_API_KEY) return null;
    const toml = readFileSync(join(homedir(), ".codex/config.toml"), "utf-8");
    const baseUrl = /base_url\s*=\s*"([^"]+)"/.exec(toml)?.[1] ?? "https://api.openai.com/v1";
    const model = /^model\s*=\s*"([^"]+)"/m.exec(toml)?.[1] ?? "gpt-4o-mini";
    return { baseUrl, apiKey: auth.OPENAI_API_KEY, model };
  } catch {
    return null;
  }
}

function universeText(symbols: string[]): string {
  return symbols.map((code) => `${code}（${SYMBOL_NAMES[code] ?? code}）`).join("、");
}

const SYSTEM_PROMPT = `你是量化策略结构化助手。把用户的自然语言投资意图转成 JSON 策略规格，只输出 JSON，不要任何其他文字。

JSON schema:
{
  "name": "策略名（中文，<=20字）",
  "type": "maTrend | momentumRotation | buyHold",
  "symbols": ["6位代码"],
  "params": {
    "maPeriod": 20,            // maTrend 需要，均线周期（交易日）
    "momentumPeriod": 20,      // momentumRotation 需要，动量回看期
    "maxPositionWeight": 0.5,  // 单标的最大仓位 0.05-1
    "maxTotalExposure": 0.8,   // 总仓位上限 0.1-1
    "stopLoss": 0.08           // 可选，止损比例
  },
  "rationale": "一句话解释为什么这样映射用户的意图"
}

规则：
- 用户提到均线/趋势/突破 → maTrend；轮动/动量/强者恒强 → momentumRotation；长期持有/定投/躺平 → buyHold
- 用户报了具体数字（如60日线、止损8%）必须使用用户数字
- symbols 只能从可选标的池中选；用户没指定就全选
- 用户没说的参数给稳健默认值（maxPositionWeight 0.5、maxTotalExposure 0.8）`;

export interface GenerateResult {
  spec: StrategySpec;
  source: "llm" | "rules";
  raw?: string;
}

function extractJson(text: string): unknown {
  const cleaned = text.replace(/```json\s*|```\s*/g, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON object in LLM output");
  return JSON.parse(cleaned.slice(start, end + 1));
}

async function callLlm(config: LlmConfig, intent: string, universe: string[]): Promise<StrategySpec> {
  const response = await fetch(`${config.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: config.model,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: `可选标的池：${universeText(universe)}\n用户意图：${intent}`,
        },
      ],
      max_tokens: 2000,
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    throw new Error(`LLM HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);
  }
  const payload = (await response.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const content = payload.choices?.[0]?.message?.content;
  if (!content) throw new Error("empty LLM response");
  const spec = strategySpecSchema.parse(extractJson(content));
  // 防 LLM 幻觉标的：越界代码回退为全池
  const valid = spec.symbols.filter((symbol) => universe.includes(symbol));
  return { ...spec, symbols: valid.length > 0 ? valid : universe };
}

function extractNumber(intent: string, patterns: RegExp[]): number | undefined {
  for (const pattern of patterns) {
    const match = pattern.exec(intent);
    if (match?.[1]) return Number(match[1]);
  }
  return undefined;
}

// LLM 不可用时的关键词解析兜底
export function ruleBasedSpec(intent: string, universe: string[]): StrategySpec {
  const mentioned = universe.filter(
    (code) => intent.includes(code) || (SYMBOL_NAMES[code] && intent.includes(SYMBOL_NAMES[code])),
  );
  const symbols = mentioned.length > 0 ? mentioned : universe;
  const stopLossPct = extractNumber(intent, [/止损\D{0,4}(\d+(?:\.\d+)?)\s*%/, /(\d+(?:\.\d+)?)\s*%\s*止损/]);
  const base = {
    symbols,
    params: {
      maxPositionWeight: 0.5,
      maxTotalExposure: 0.8,
      ...(stopLossPct !== undefined ? { stopLoss: stopLossPct / 100 } : {}),
    },
  };

  if (/均线|趋势|突破|MA|日线/i.test(intent)) {
    const period = extractNumber(intent, [/(\d{1,3})\s*日(?:均线|线)/, /MA\s*(\d{1,3})/i]) ?? 20;
    return strategySpecSchema.parse({
      ...base,
      name: `${period}日均线趋势策略`,
      type: "maTrend",
      params: { ...base.params, maPeriod: period },
      rationale: "关键词匹配：均线/趋势 → maTrend（规则兜底，LLM 不可用）",
    });
  }
  if (/轮动|动量|强者|momentum/i.test(intent)) {
    const period = extractNumber(intent, [/(\d{1,3})\s*日动量/, /回看\s*(\d{1,3})/]) ?? 20;
    return strategySpecSchema.parse({
      ...base,
      name: `${period}日动量轮动策略`,
      type: "momentumRotation",
      params: { ...base.params, momentumPeriod: period },
      rationale: "关键词匹配：轮动/动量 → momentumRotation（规则兜底，LLM 不可用）",
    });
  }
  return strategySpecSchema.parse({
    ...base,
    name: "等权买入持有",
    type: "buyHold",
    rationale: "未识别到趋势/轮动关键词 → buyHold（规则兜底，LLM 不可用）",
  });
}

export async function generateStrategySpec(intent: string, universe: string[]): Promise<GenerateResult> {
  const config = loadLlmConfig();
  if (config) {
    try {
      const spec = await callLlm(config, intent, universe);
      return { spec, source: "llm" };
    } catch (error) {
      console.error("LLM strategy generation failed, falling back to rules:", error);
    }
  }
  return { spec: ruleBasedSpec(intent, universe), source: "rules" };
}
