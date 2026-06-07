import { buildDraftFromChat, applyMovingAverageRule } from "../domain/strategy";
import { runBacktest } from "../engine/backtest";
import { buildDecisionCard } from "../services/pipeline";
import { getBrokerAdapter } from "../adapters/index";
import type { PortfolioState, StrategyCard, StrategySignal, TimeWindow } from "../domain/models";

const adapter = getBrokerAdapter();
const memory: StrategyCard[] = [];

const headers = {
  "content-type": "application/json; charset=utf-8",
  "Access-Control-Allow-Origin": "*",
};

type JSONValue = Record<string, unknown>;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers,
  });
}

async function parseBody(req: Request): Promise<JSONValue> {
  if (req.method === "GET") return {};
  const text = await req.text();
  if (!text) return {};
  return JSON.parse(text) as JSONValue;
}

function toTimeWindow(payload: JSONValue): TimeWindow {
  return {
    startDate: String(payload.from || "2026-01-01"),
    endDate: String(payload.to || "2026-01-10"),
  };
}

const app = Bun.serve({
  port: Number(process.env.PORT || 3006),
  async fetch(req) {
    const url = new URL(req.url);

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

    if (url.pathname === "/health" && req.method === "GET") {
      return json({ ok: true, service: "requant", now: new Date().toISOString() });
    }

    if (url.pathname === "/signals" && req.method === "POST") {
      const body = await parseBody(req);
      const strategy = buildDraftFromChat({
        symbol: String(body.symbol || "600519.SH"),
        intent: body.intent ? String(body.intent) : undefined,
        direction: body.direction === "SELL" ? "SELL" : "BUY",
      });
      memory.push(strategy);

      const bars = await adapter.historical(strategy.symbolUniverse[0], "2026-01-01", "2026-01-10");
      const signal = applyMovingAverageRule(bars) as StrategySignal;

      return json({ strategy, signal }, 200);
    }

    if (url.pathname === "/backtest" && req.method === "POST") {
      const body = await parseBody(req);
      const strategy = memory.find((s) => s.id === body.strategyId);
      if (!strategy) {
        return json({ error: "strategy not found" }, 404);
      }

      const tw = toTimeWindow(body);
      const bars = await adapter.historical(strategy.symbolUniverse[0], tw.startDate, tw.endDate);
      const result = runBacktest(strategy, bars, {
        from: tw.startDate,
        to: tw.endDate,
        initialCapital: typeof body.initialCapital === "number" ? body.initialCapital : strategy.position.baseCash,
      });

      return json({ result }, 200);
    }

    if (url.pathname === "/risk/check" && req.method === "POST") {
      const body = await parseBody(req);
      const strategy = memory.find((s) => s.id === body.strategyId);
      if (!strategy) {
        return json({ error: "strategy not found" }, 404);
      }

      const portfolio: PortfolioState = {
        cash: typeof body.cash === "number" ? body.cash : 30000,
        totalEquity: typeof body.totalEquity === "number" ? body.totalEquity : 50000,
        positionValue: 0,
      };

      const signal: StrategySignal = {
        symbol: String(body.symbol || strategy.symbolUniverse[0]),
        action: (body.action === "SELL" ? "SELL" : "BUY") as StrategySignal["action"],
        reason: "用户发起交易意图校验",
        confidence: 0.8,
        score: 0.8,
        timestamp: new Date().toISOString(),
      };

      const decision = buildDecisionCard({ strategy, signal, portfolio });
      return json(decision, 200);
    }

    if (url.pathname === "/strategies" && req.method === "GET") {
      return json({ total: memory.length, strategies: memory }, 200);
    }

    return json({ error: `no route ${req.method} ${url.pathname}` }, 404);
  },
});

console.log(`🚀 ReQuant API running at http://localhost:${app.port}`);
