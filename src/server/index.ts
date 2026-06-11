import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  parseJudgmentsJsonl,
  serializeJudgmentsJsonl,
  validateJudgment,
  judgmentsToEvents,
  type UserJudgment,
} from "../../packages/news/src/judgments";
import { reviewJudgments } from "../../packages/news/src/judgmentReview";
import { eventStudy } from "../../packages/news/src/eventBacktest";

import { DATA_DIR, SYMBOL_NAMES, loadDataSet, loadNews } from "./data";
import { generateStrategySpec } from "./llm";
import { runSpecBacktest, strategySpecSchema } from "./strategy";

const PORT = Number(process.env.PORT || 3007);
const JUDGMENTS_PATH = join(import.meta.dir, "../../data/judgments/web-user.jsonl");
const PROTOTYPE_PATH = join(import.meta.dir, "../../prototype-agy-mvp/index.html");

const dataset = loadDataSet();
const news = loadNews();
const universe = [...dataset.instruments.keys()].sort();

console.log(
  `loaded ${universe.length} instruments (${universe.join(",")}), ` +
    `${dataset.tradingDays.length} trading days [${dataset.tradingDays[0]} .. ${dataset.tradingDays.at(-1)}], ` +
    `${news.length} news items`,
);

const headers = {
  "content-type": "application/json; charset=utf-8",
  "Access-Control-Allow-Origin": "*",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers });
}

function readJudgments(): UserJudgment[] {
  if (!existsSync(JUDGMENTS_PATH)) return [];
  const { judgments, errors } = parseJudgmentsJsonl(readFileSync(JUDGMENTS_PATH, "utf-8"));
  if (errors.length > 0) console.error("judgment store has invalid lines:", errors);
  return judgments;
}

function appendJudgment(judgment: UserJudgment): void {
  mkdirSync(join(JUDGMENTS_PATH, ".."), { recursive: true });
  appendFileSync(JUDGMENTS_PATH, serializeJudgmentsJsonl([judgment]));
}

async function parseBody(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

Bun.serve({
  port: PORT,
  idleTimeout: 120,
  async fetch(req) {
    const url = new URL(req.url);
    const path = url.pathname;

    if (req.method === "OPTIONS") {
      return new Response("", {
        status: 200,
        headers: {
          ...headers,
          "access-control-allow-methods": "GET,POST,OPTIONS",
          "access-control-allow-headers": "content-type",
        },
      });
    }

    try {
      if (path === "/" || path === "/index.html") {
        return new Response(Bun.file(PROTOTYPE_PATH), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }

      if (path === "/api/health" && req.method === "GET") {
        return json({
          ok: true,
          service: "requant-e2e",
          dataDir: DATA_DIR,
          universe: universe.map((code) => ({ code, name: SYMBOL_NAMES[code] ?? code })),
          tradingDays: { from: dataset.tradingDays[0], to: dataset.tradingDays.at(-1), count: dataset.tradingDays.length },
          newsCount: news.length,
          judgmentCount: readJudgments().length,
        });
      }

      if (path === "/api/strategy/generate" && req.method === "POST") {
        const body = await parseBody(req);
        const intent = String(body.intent ?? "").trim();
        if (!intent) return json({ error: "intent is required" }, 400);
        const result = await generateStrategySpec(intent, universe);
        return json(result);
      }

      if (path === "/api/backtest" && req.method === "POST") {
        const body = await parseBody(req);
        const spec = strategySpecSchema.parse(body.spec);
        const result = runSpecBacktest(dataset, spec, {
          startDate: body.startDate ? String(body.startDate) : undefined,
          endDate: body.endDate ? String(body.endDate) : undefined,
          initialCash: typeof body.initialCash === "number" ? body.initialCash : undefined,
        });
        // 成交明细只回传前 100 条，曲线全量（640 点以内，前端可画）
        return json({ ...result, trades: result.trades.slice(0, 100), tradeCount: result.trades.length });
      }

      if (path === "/api/news" && req.method === "GET") {
        const symbol = url.searchParams.get("symbol");
        const limit = Number(url.searchParams.get("limit") ?? 50);
        const judged = new Set(readJudgments().map((item) => item.newsId));
        const items = news
          .filter((item) => !symbol || item.code === symbol)
          .slice(0, Math.max(1, Math.min(200, limit)))
          .map((item) => ({ ...item, judged: judged.has(item.id) }));
        return json({ total: items.length, items });
      }

      if (path === "/api/judgments" && req.method === "GET") {
        const judgments = readJudgments();
        return json({ total: judgments.length, judgments });
      }

      if (path === "/api/judgments" && req.method === "POST") {
        const body = await parseBody(req);
        const newsItem = news.find((item) => item.id === body.newsId);
        const judgment: UserJudgment = {
          id: `j-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          newsId: String(body.newsId ?? ""),
          symbol: String(body.symbol ?? newsItem?.code ?? ""),
          // 演示模式：允许把标注时间回填为资讯发布时间；生产应只用服务器时间
          judgedAt: typeof body.judgedAt === "string" ? body.judgedAt : new Date().toISOString(),
          direction: body.direction as UserJudgment["direction"],
          ...(body.conviction !== undefined ? { conviction: body.conviction as 1 | 2 | 3 } : {}),
          ...(typeof body.newsType === "string" ? { newsType: body.newsType as UserJudgment["newsType"] } : {}),
          ...(typeof body.note === "string" && body.note ? { note: body.note } : {}),
        };
        const problem = validateJudgment(judgment);
        if (problem) return json({ error: problem }, 400);
        appendJudgment(judgment);
        return json({ ok: true, judgment }, 201);
      }

      if (path === "/api/review" && req.method === "POST") {
        const body = await parseBody(req);
        const judgments = readJudgments();
        const windows = Array.isArray(body.windows) ? (body.windows as number[]) : [1, 5, 20];
        const report = reviewJudgments(judgments, dataset, {
          windows,
          minSamples: typeof body.minSamples === "number" ? body.minSamples : 1,
        });
        const events = judgmentsToEvents(judgments, dataset);
        const study = eventStudy(events, dataset, windows, 1);
        return json({ judgmentCount: judgments.length, report, eventStudy: study });
      }

      return json({ error: `no route ${req.method} ${path}` }, 404);
    } catch (error) {
      console.error(`${req.method} ${path} failed:`, error);
      return json({ error: error instanceof Error ? error.message : String(error) }, 500);
    }
  },
});

console.log(`🚀 ReQuant e2e API + prototype at http://localhost:${PORT}`);
