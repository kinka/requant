import { z } from "zod";

// ---- 信号原子 ----
export const IndicatorRefSchema = z.object({
  type: z.enum(["sma", "ema", "rsi", "atr", "rollingReturn", "price"]),
  period: z.number().int().positive().optional(),
});

export type IndicatorRef = z.infer<typeof IndicatorRefSchema>;

export const ComparatorSchema = z.enum(["gt", "lt", "gte", "lte", "crossAbove", "crossBelow"]);

export type Comparator = z.infer<typeof ComparatorSchema>;

export const ConditionSchema = z.object({
  left: IndicatorRefSchema,
  op: ComparatorSchema,
  right: z.union([IndicatorRefSchema, z.number()]),
});

export type Condition = z.infer<typeof ConditionSchema>;

export interface ConditionGroup {
  all?: (Condition | ConditionGroup)[];
  any?: (Condition | ConditionGroup)[];
}

export const ConditionGroupSchema: z.ZodType<ConditionGroup> = z.lazy(() =>
  z.object({
    all: z.array(z.union([ConditionSchema, z.lazy(() => ConditionGroupSchema)])).optional(),
    any: z.array(z.union([ConditionSchema, z.lazy(() => ConditionGroupSchema)])).optional(),
  }).refine((g) => !!(g.all || g.any), {
    message: "必须有 all 或 any",
  })
);

// ---- 选股/排序（横截面）----
export const RankingSchema = z.object({
  metric: IndicatorRefSchema, // 排序依据，如 rollingReturn(period:63)
  order: z.enum(["desc", "asc"]),
  topN: z.number().int().positive(),
});

export type Ranking = z.infer<typeof RankingSchema>;

// ---- 仓位规则 ----
export const SizingSchema = z.object({
  scheme: z.enum(["equalWeight", "fixedWeight", "volInverse"]),
  maxPerSymbol: z.number().min(0).max(1).default(0.2),
  totalExposure: z.number().min(0).max(1).default(0.8),
});

export type Sizing = z.infer<typeof SizingSchema>;

// ---- 风控规则 ----
export const RiskRulesSchema = z.object({
  maxDrawdownStop: z.number().min(0).max(1).optional(), // 触发即清仓
  maxPerSymbol: z.number().min(0).max(1).default(0.2),
  maxSectorExposure: z.number().min(0).max(1).optional(),
  consecutiveLossCooldown: z.number().int().optional(), // 连亏N次进冷静期
  stopLossPct: z.number().min(0).max(1).optional(),
});

export type RiskRules = z.infer<typeof RiskRulesSchema>;

// ---- 顶层策略 ----
export const StrategySchema = z.object({
  schemaVersion: z.literal("1"),
  name: z.string(),
  description: z.string().optional(),
  universe: z.array(z.string()).min(1), // 标的池
  rebalance: z.enum(["daily", "weekly", "monthly"]),
  // 策略类型（决定 compile 走哪条分支）
  logic: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("crossover"),
      fast: IndicatorRefSchema,
      slow: IndicatorRefSchema,
    }),
    z.object({
      type: z.literal("momentumRotation"),
      ranking: RankingSchema,
      marketFilter: ConditionSchema.optional(),
    }),
    z.object({
      type: z.literal("meanReversion"),
      entry: ConditionSchema,
      exit: ConditionSchema,
    }),
    z.object({
      type: z.literal("factorScore"),
      factors: z.array(
        z.object({
          metric: IndicatorRefSchema,
          weight: z.number(),
        })
      ),
      topN: z.number().int().positive(),
    }),
    z.object({
      type: z.literal("custom"),
      entry: ConditionGroupSchema,
      exit: ConditionGroupSchema,
    }),
  ]),
  sizing: SizingSchema,
  risk: RiskRulesSchema,
  cost: z
    .object({
      commissionRate: z.number().default(0.0003),
      minCommission: z.number().default(5),
      slippageBps: z.number().default(5),
      stampDutyRate: z.number().default(0.0005),
    })
    .default({
      commissionRate: 0.0003,
      minCommission: 5,
      slippageBps: 5,
      stampDutyRate: 0.0005,
    }),
});

export type StrategyDSL = z.infer<typeof StrategySchema>;
