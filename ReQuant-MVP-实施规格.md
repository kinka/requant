# ReQuant 睿宽 · MVP 核心引擎实施规格（Codex 执行版）

> 本文档面向自主编码代理（Codex / coding agent）长时间执行。  
> 目标：从零实现 ReQuant MVP 的两个核心模块——**日频回测引擎**与**自然语言→结构化策略 DSL**。  
> 技术栈：**Bun + TypeScript**。所有任务带验收标准与测试要求，按顺序执行。

---

## 0. 给执行代理的元指令（务必先读）

**工作方式约定：**

1. **严格按 `任务清单`（第 9 节）顺序执行**，每个任务（task）是一个原子提交单元。完成一个 task 必须：写实现 → 写测试 → 跑测试通过 → 自检验收标准 → 再进入下一个。
2. **不要一次性写完所有代码再测试。** 每个 task 结束都要有可运行的 `bun test` 绿灯。
3. **禁止引入未在第 2 节列出的依赖**，除非某个 task 明确要求。新增依赖前先在该 task 的 commit message 说明理由。
4. **类型优先**：所有公共接口先定义 `types.ts`，再写实现。`tsconfig` 开启 `strict`。
5. **纯函数优先**：回测核心、指标计算、风控规则必须是无副作用的纯函数，便于测试。I/O（数据加载、LLM 调用）隔离在边界层。
6. **确定性**：回测对相同输入必须产出完全相同输出（无 `Date.now()`、无随机数、无浮点不稳定排序）。排序必须显式指定 tiebreaker。
7. **遇到歧义**：优先满足"可测试 + 可复现"，并在代码注释 `// DECISION:` 标注你的选择和理由。不要停下来等人确认。
8. 每完成一个 milestone（第 9 节标注），输出一段简短进度总结：完成了什么、测试覆盖了什么、下一步。

**完成定义（Definition of Done）针对整个文档：**
- `bun test` 全绿，覆盖率核心模块 ≥ 80%。
- `bun run typecheck` 无错误。
- 能用 `examples/` 下的示例数据跑通一次端到端：自然语言 → DSL → 回测 → 绩效指标 JSON。
- `README.md` 说明如何运行。

---

## 1. 模块范围与非目标

### 1.1 本规格覆盖

- **模块 A：日频回测引擎**（`packages/engine`）——事件驱动、多标的、支持横截面排序与再平衡、内嵌风控钩子、标准绩效指标。
- **模块 B：策略 DSL + 自然语言编译**（`packages/dsl`）——受约束的策略 JSON schema、校验器、从 DSL 到引擎可执行策略的编译器、LLM 编排（自然语言 → DSL）。

### 1.2 明确非目标（不要实现）

- 不做分钟级 / tick 级回测（仅日频）。
- 不做真实下单、券商对接。
- 不做高频、不做撮合微结构、不做盘口模拟。
- 不做机器学习因子挖掘。
- 不做前端 UI（本规格只产出引擎 + DSL 库 + CLI 演示）。
- 不做风控引擎、预期差引擎、虚拟账户的完整实现——但**回测引擎必须预留风控钩子接口**（见 4.6），供后续模块接入。

---

## 2. 技术栈与依赖

| 用途 | 选型 | 备注 |
|---|---|---|
| 运行时 | Bun ≥ 1.1 | 自带 test runner、打包 |
| 语言 | TypeScript 5.x，`strict: true` | |
| 数据帧/计算 | 自研轻量工具（见 task A2），**不引入 danfojs**（过重，MVP 不需要） | |
| 技术指标 | `technicalindicators` (npm) | SMA/EMA/RSI/ATR 等 |
| 校验 | `zod` | DSL schema 校验 + 类型推导 |
| LLM 调用 | `@anthropic-ai/sdk` | 模块 B 的 NL→DSL；通过环境变量配置 key |
| CLI | 原生 `bun`，无需框架 | |
| 时间处理 | 原生 `Date` + 自研 `tradingCalendar` 工具 | 不引入 dayjs/moment |

依赖安装：
```bash
bun add technicalindicators zod @anthropic-ai/sdk
bun add -d @types/node
```

---

## 3. 仓库结构

```
requant/
├── package.json
├── tsconfig.json
├── README.md
├── packages/
│   ├── engine/                 # 模块 A：回测引擎
│   │   ├── src/
│   │   │   ├── types.ts         # 所有引擎类型定义（先写）
│   │   │   ├── series.ts        # 轻量时间序列工具（task A2）
│   │   │   ├── calendar.ts      # 交易日历工具（task A3）
│   │   │   ├── indicators.ts    # 指标封装（task A4）
│   │   │   ├── portfolio.ts     # 持仓/账户状态机（task A5）
│   │   │   ├── broker.ts        # 成交模拟：成本/滑点/次日开盘执行（task A6）
│   │   │   ├── engine.ts        # 回测主循环（task A7）
│   │   │   ├── metrics.ts       # 绩效指标（task A8）
│   │   │   ├── risk-hooks.ts    # 风控钩子接口与默认实现（task A9）
│   │   │   └── index.ts
│   │   └── test/
│   ├── dsl/                    # 模块 B：策略 DSL
│   │   ├── src/
│   │   │   ├── schema.ts        # zod schema + 类型（task B1）
│   │   │   ├── validate.ts      # 校验 + 友好错误（task B2）
│   │   │   ├── compile.ts       # DSL → 引擎策略函数（task B3）
│   │   │   ├── nl-compiler.ts   # 自然语言 → DSL（LLM 编排，task B5）
│   │   │   ├── prompts.ts       # LLM system prompt + few-shot（task B5）
│   │   │   └── index.ts
│   │   └── test/
├── examples/
│   ├── data/                   # 示例 CSV 行情（task A1 生成）
│   ├── strategies/             # 示例 DSL JSON
│   └── e2e.ts                  # 端到端演示脚本（task C1）
└── scripts/
    └── gen-sample-data.ts      # 生成可复现的合成行情（task A1）
```


---

## 4. 模块 A：日频回测引擎 — 详细设计

### 4.1 设计哲学

事件驱动、按交易日推进。每个交易日的处理顺序**严格固定**（决定可复现性）：

```
对每个交易日 t（从第一个有足够历史的日子开始）：
  1. 用截至 t 收盘的数据计算指标与信号（信号在 t 日收盘后产生）
  2. 调用策略函数 strategy(context) → 得到目标持仓（target weights / orders）
  3. 通过风控钩子 risk.check(intendedOrders, state) → 可改写/拒绝订单（生成决策卡数据）
  4. 订单在 t+1 日开盘执行（broker.fill），计入成本与滑点
  5. 用 t+1 日数据更新组合估值，记录净值点
```

**关键纪律：信号用 t 日收盘价，成交用 t+1 日开盘价。** 这是避免前视偏差（look-ahead bias）的铁律，必须在代码和测试中强制。

### 4.2 核心类型（`engine/src/types.ts`，最先实现）

```typescript
// 单根日K
export interface Bar {
  date: string;      // ISO 'YYYY-MM-DD'
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  adjClose?: number; // 复权收盘价；若提供则回测优先用它
}

// 单标的完整序列（已按日期升序、已对齐交易日历）
export interface Instrument {
  symbol: string;
  bars: Bar[];
}

// 回测输入数据集（多标的）
export interface DataSet {
  instruments: Map<string, Instrument>;
  tradingDays: string[]; // 全集并集，升序，去重
}

// 策略在每个交易日看到的上下文（只读，禁止访问未来）
export interface StrategyContext {
  today: string;               // 当前交易日 t
  index: number;               // t 在 tradingDays 中的下标
  // 取某标的截至并含 today 的历史 bars（不含未来）。越界返回 []。
  history(symbol: string, lookback?: number): Bar[];
  // 截至 today 的指标值（已预计算并对齐），无则 undefined
  indicator(symbol: string, name: string): number | undefined;
  // 当前组合快照（只读）
  portfolio: PortfolioSnapshot;
  // 策略参数（来自 DSL）
  params: Record<string, unknown>;
}

// 策略产出：目标权重（横截面/再平衡类）或显式订单（择时类），二选一
export type StrategyOutput =
  | { kind: 'targetWeights'; weights: Record<string, number> } // symbol -> 目标权重[0,1]，和≤1
  | { kind: 'orders'; orders: OrderIntent[] };

export interface OrderIntent {
  symbol: string;
  side: 'buy' | 'sell';
  // 数量表达：三选一
  qty?: number;            // 绝对股数
  weightDelta?: number;    // 相对当前净值的权重变化
  targetWeight?: number;   // 目标权重
  reason?: string;         // 信号原因（进决策卡）
}

export type StrategyFn = (ctx: StrategyContext) => StrategyOutput;

export interface PortfolioSnapshot {
  date: string;
  cash: number;
  equity: number;                 // 总净值 = cash + Σ持仓市值
  positions: Record<string, Position>;
}
export interface Position {
  symbol: string;
  qty: number;
  avgCost: number;
  marketValue: number;
  weight: number;                 // marketValue / equity
}

// 成本模型
export interface CostModel {
  commissionRate: number;   // 佣金率，如 0.0003
  minCommission: number;    // 最低佣金，如 5
  slippageBps: number;      // 滑点（基点），如 5 = 0.05%
  stampDutyRate?: number;   // 印花税（卖出），A股如 0.0005
}

export interface BacktestConfig {
  initialCash: number;
  cost: CostModel;
  // 风控钩子（默认放行；后续模块替换为真实风控引擎）
  risk?: RiskHook;
  // 再平衡执行价：'nextOpen'（默认，推荐）| 'close'（同日收盘，仅测试用）
  executionPrice?: 'nextOpen' | 'close';
  startDate?: string;
  endDate?: string;
}

export interface BacktestResult {
  equityCurve: { date: string; equity: number; drawdown: number }[];
  trades: TradeRecord[];
  metrics: Metrics;
  decisionCards: DecisionCard[]; // 每次风控介入的记录
}
```

### 4.3 task A1 — 合成示例数据生成器

`scripts/gen-sample-data.ts`：用**固定随机种子**（自实现 mulberry32 PRNG，不用 Math.random）生成 5 个标的、约 750 个交易日（3 年）的几何布朗运动行情，写入 `examples/data/*.csv`。

- 列：`date,open,high,low,close,volume`
- 5 个标的：`ETF_A`（缓涨）、`ETF_B`（震荡）、`ETF_C`（趋势强）、`ETF_D`（高波动）、`ETF_E`（缓跌）。不同 drift/vol 参数，便于策略区分。
- **验收**：重复运行两次，输出文件字节级一致（种子固定）。提供 `loadCsv(path): Instrument`。

### 4.4 task A2 — 轻量序列工具 `series.ts`

不引入 danfojs。实现纯函数：
- `rollingReturn(bars, lookback): number` —— 区间收益率 `close[t]/close[t-lookback]-1`
- `pctChange(values): number[]`
- `align(instruments, tradingDays): void` —— 缺失交易日用前值填充（forward fill），并标记 `_filled`
- `mean / std / max / min`（数值数组）
- **验收**：每个函数有单测，含边界（空数组、lookback 越界返回 NaN 而非抛错）。

### 4.5 task A3 — 交易日历 `calendar.ts`

- `buildCalendar(instruments): string[]` —— 所有标的日期并集，升序去重。
- `nextDay(cal, date) / prevDay`
- `slice(cal, start?, end?)`
- **验收**：单测覆盖跨标的日期不齐的合并。

### 4.6 task A9 — 风控钩子（关键：为后续模块预留接口）

```typescript
export interface RiskHook {
  // 在订单执行前调用，可修改或拒绝订单，并产出决策卡
  check(
    intended: OrderIntent[],
    state: PortfolioSnapshot,
    ctx: { date: string; config: BacktestConfig }
  ): RiskDecision;
}
export interface RiskDecision {
  approved: OrderIntent[];           // 放行（可能被改写，如降仓）
  rejected: { order: OrderIntent; rule: string; reason: string }[];
  level: 'pass' | 'caution' | 'block';
  card: DecisionCard;
}
export interface DecisionCard {
  date: string;
  symbol: string;
  action: string;
  reason: string;
  intendedWeight?: number;
  resultingWeight?: number;
  worstCaseLoss?: number;
  violatedRules: string[];
  verdict: 'allow' | 'caution' | 'block';
}
```

提供 `defaultRiskHook`（全放行，level=pass）和一个**示例** `basicRiskHook`，实现 PRD 默认规则的子集（便于测试钩子真的能改写订单）：
- 单标的目标权重上限 20% → 超出则削到 20%，level=caution
- 总仓位上限 80%
- **验收**：单测证明 basicRiskHook 能把 30% 的目标权重削到 20% 并生成决策卡。回测主循环必须在执行前调用 risk.check。

### 4.7 task A5/A6/A7 — 组合、成交、主循环

- `portfolio.ts`：纯状态机。`applyFill(state, fill): PortfolioSnapshot`，重算市值/权重。浮点用 `Math.round` 到合理精度避免漂移。
- `broker.ts`：`fill(order, execBar, cost): TradeRecord`。买入价 = `execBar.open * (1 + slippageBps/1e4)`；卖出价 = `open * (1 - slippageBps/1e4)`；佣金 = `max(minCommission, notional*commissionRate)`；卖出加印花税。整手取整（A股 100 股/手）—— DECISION 注明是否启用。
- `engine.ts`：实现 4.1 的固定顺序循环。`targetWeights` 输出需转换为订单（diff 当前权重）。**强制 t 信号 / t+1 执行**。
- **验收（关键防前视偏差测试）**：构造一个"未卜先知"策略（总在大涨前一天满仓），若引擎正确，它**不应**拿到 t+1 的信息；用一个断言验证 `ctx.history` 永不返回 date > today 的 bar。

### 4.8 task A8 — 绩效指标 `metrics.ts`

纯函数 `computeMetrics(equityCurve, trades, tradingDaysPerYear=252): Metrics`：
```typescript
export interface Metrics {
  totalReturn: number;
  annualReturn: number;       // (1+total)^(252/N)-1
  maxDrawdown: number;        // 负值
  volatility: number;         // 年化日收益标准差
  sharpe: number;             // (annualReturn - rf)/vol, rf 默认 0
  winRate: number;            // 盈利交易占比
  profitFactor: number;       // 总盈利/总亏损
  numTrades: number;
  maxConsecutiveLosses: number;
}
```
- **验收**：用已知序列手算对拍（例如直线上涨序列 maxDrawdown=0，sharpe>0）。回撤定义为 `equity/peak - 1` 的最小值。


---

## 5. 模块 B：策略 DSL — 详细设计

### 5.1 设计哲学（核心架构决策）

**LLM 绝不直接生成可执行代码或回测逻辑。** LLM 只负责把自然语言翻译成一个**受 zod schema 严格约束的 DSL JSON**；这个 JSON 由确定性编译器（`compile.ts`）转成 `StrategyFn`。好处：

- **可复现、可审计**：策略是数据，不是黑盒代码。
- **安全**：不执行 LLM 生成的任意代码。
- **可编辑**：前端可把 DSL 渲染成"规则卡片"，用户手动改参数。
- 对应 PRD 23.2 第 6 条："结构化数据做信号、大模型做解释"。

### 5.2 task B1 — DSL Schema（`dsl/src/schema.ts`）

用 zod 定义。覆盖 PRD 首批策略能力：均线交叉、动量、回撤买入/反弹卖出、ETF 轮动、简单多因子打分、自定义条件组合。

```typescript
import { z } from 'zod';

// ---- 信号原子 ----
const IndicatorRef = z.object({
  type: z.enum(['sma', 'ema', 'rsi', 'atr', 'rollingReturn', 'price']),
  period: z.number().int().positive().optional(),
});

const Comparator = z.enum(['gt', 'lt', 'gte', 'lte', 'crossAbove', 'crossBelow']);

const Condition = z.object({
  left: IndicatorRef,
  op: Comparator,
  right: z.union([IndicatorRef, z.number()]),
});

const ConditionGroup: z.ZodType = z.lazy(() =>
  z.object({
    all: z.array(z.union([Condition, ConditionGroup])).optional(), // AND
    any: z.array(z.union([Condition, ConditionGroup])).optional(), // OR
  }).refine(g => !!(g.all || g.any), '必须有 all 或 any')
);

// ---- 选股/排序（横截面）----
const Ranking = z.object({
  metric: IndicatorRef,            // 排序依据，如 rollingReturn(period:63)
  order: z.enum(['desc', 'asc']),
  topN: z.number().int().positive(),
});

// ---- 仓位规则 ----
const Sizing = z.object({
  scheme: z.enum(['equalWeight', 'fixedWeight', 'volInverse']),
  maxPerSymbol: z.number().min(0).max(1).default(0.2),
  totalExposure: z.number().min(0).max(1).default(0.8),
});

// ---- 风控规则（进 RiskHook，回测内强制）----
const RiskRules = z.object({
  maxDrawdownStop: z.number().min(0).max(1).optional(),     // 触发即清仓
  maxPerSymbol: z.number().min(0).max(1).default(0.2),
  maxSectorExposure: z.number().min(0).max(1).optional(),
  consecutiveLossCooldown: z.number().int().optional(),      // 连亏N次进冷静期
  stopLossPct: z.number().min(0).max(1).optional(),
});

// ---- 顶层策略 ----
export const StrategySchema = z.object({
  schemaVersion: z.literal('1'),
  name: z.string(),
  description: z.string().optional(),
  universe: z.array(z.string()).min(1),          // 标的池
  rebalance: z.enum(['daily', 'weekly', 'monthly']),
  // 策略类型（决定 compile 走哪条分支）
  logic: z.discriminatedUnion('type', [
    z.object({ type: z.literal('crossover'),
      fast: IndicatorRef, slow: IndicatorRef }),
    z.object({ type: z.literal('momentumRotation'),
      ranking: Ranking, marketFilter: Condition.optional() }),
    z.object({ type: z.literal('meanReversion'),
      entry: Condition, exit: Condition }),
    z.object({ type: z.literal('factorScore'),
      factors: z.array(z.object({ metric: IndicatorRef, weight: z.number() })),
      topN: z.number().int().positive() }),
    z.object({ type: z.literal('custom'),
      entry: ConditionGroup, exit: ConditionGroup }),
  ]),
  sizing: Sizing,
  risk: RiskRules,
  cost: z.object({
    commissionRate: z.number().default(0.0003),
    minCommission: z.number().default(5),
    slippageBps: z.number().default(5),
    stampDutyRate: z.number().default(0.0005),
  }).default({}),
});

export type StrategyDSL = z.infer<typeof StrategySchema>;
```

- **验收**：为每种 `logic.type` 写至少一个合法 fixture 通过校验，一个非法 fixture（如 topN 为负、universe 为空）被拒。

### 5.3 task B2 — 校验器 `validate.ts`

`validate(json: unknown): { ok: true; dsl: StrategyDSL } | { ok: false; errors: string[] }`
- 把 zod 错误转成中文友好提示（路径 + 原因）。
- 额外语义校验（schema 之外）：crossover 的 fast.period < slow.period；factorScore 权重和建议归一化（不强制但 warn）。
- **验收**：错误信息包含字段路径，单测覆盖。

### 5.4 task B3 — 编译器 `compile.ts`（DSL → StrategyFn）

`compile(dsl: StrategyDSL): { strategy: StrategyFn; risk: RiskHook }`

把每种 logic 编译成纯 `StrategyFn`：
- `crossover`：单标的或多标的，fast 上穿 slow → 目标权重；下穿 → 0。
- `momentumRotation`：每个 rebalance 日，对 universe 按 ranking.metric 排序取 topN，等权；若 marketFilter 不满足 → 全空仓（对应 PRD 的"跌破200日均线空仓"例子）。
- `meanReversion`：entry 条件成立买入，exit 成立卖出。
- `factorScore`：每标的算各 factor 的 z-score，加权求和，取 topN。
- `custom`：递归求值 ConditionGroup。
- **rebalance 频率**：在 ctx.index 上按周期判断是否调仓日（weekly=每5个交易日或每周一，monthly=每月首个交易日；DECISION 注明）。非调仓日返回"维持现状"。
- 同时把 `dsl.risk` 编译成一个 `RiskHook`（复用 A9 的接口）。
- **验收**：
  1. 编译出的 momentumRotation 策略，在 task A1 的合成数据上回测能跑通且 metrics 合理（趋势强的 ETF_C 应被频繁选中）。
  2. marketFilter 生效测试：人为构造下行行情，验证策略转为空仓。
  3. 编译必须确定性：同一 DSL 编译两次，对同一数据回测结果字节级一致。

### 5.5 task B5 — 自然语言编译器 `nl-compiler.ts` + `prompts.ts`

`nlToDSL(text: string, opts): Promise<{ dsl?: StrategyDSL; clarifications?: string[]; raw: string }>`

流程（对应 PRD 12.1 "先澄清、再生成、后验证"）：
1. 调 Anthropic SDK，system prompt（在 `prompts.ts`）要求模型**只输出 JSON**（无 markdown、无前后缀），匹配 StrategySchema。
2. 提供 few-shot：把 PRD 6.4 的例子（"ETF 轮动，每月选过去3个月涨幅最好的两个，市场跌破200日均线空仓"）作为示范输入输出对。
3. 拿到模型输出 → 去除可能的 ```json 围栏 → `JSON.parse` → `validate()`。
4. 若校验失败或缺关键字段（universe 为空等）→ 返回 `clarifications`（追问列表），不抛错。
5. **绝不执行模型返回的任何代码**；只接受数据。

prompts.ts 要点：
- 列出允许的 `logic.type` 和每种所需字段。
- 强调：universe 必须是明确标的代码；若用户没给，放进 clarifications 追问，**不要瞎编标的**。
- 强调输出纯 JSON。
- 温度设为 0（确定性）。

- **验收**：
  1. 用一个 mock 的 Anthropic client（注入假响应）测试解析与校验链路，**不依赖真实网络**（CI 必须能离线跑）。Mock 返回合法 JSON → 得到 dsl；返回缺 universe 的 JSON → 得到 clarifications；返回带 ```json 围栏的 → 能正确剥离。
  2. 提供一个可选的 `bun run examples/nl-demo.ts`（需 ANTHROPIC_API_KEY）做真实联调，但不进 CI。

### 5.6 LLM 调用隔离要求

`nl-compiler.ts` 接受一个 `client` 参数（依赖注入），默认用真实 Anthropic client，测试注入 mock。**禁止在模块内部直接 new client 且无法替换**——否则无法离线测试。


---

## 6. 端到端集成

### 6.1 task C1 — E2E 演示 `examples/e2e.ts`

串起全链路（用 mock LLM，保证可离线复现）：
```
自然语言（硬编码示例句）
  → nlToDSL (mock client 返回对应 DSL)
  → validate
  → compile → { strategy, risk }
  → loadCsv(examples/data) → DataSet
  → runBacktest(dataset, strategy, { ...config, risk })
  → computeMetrics
  → console 打印 metrics + 决策卡数量 + 净值曲线首尾
```
- **验收**：`bun run examples/e2e.ts` 输出一份 metrics JSON，且多次运行结果完全一致。

### 6.2 公共导出

`packages/engine/src/index.ts` 导出：`runBacktest`、`computeMetrics`、所有 types、`defaultRiskHook`、`basicRiskHook`。
`packages/dsl/src/index.ts` 导出：`StrategySchema`、`validate`、`compile`、`nlToDSL`、`StrategyDSL` 类型。

---

## 7. 测试策略

| 层级 | 要求 |
|---|---|
| 单元测试 | 每个纯函数（series/calendar/indicators/metrics/portfolio/broker）独立测试，含边界与 NaN 情况 |
| 防前视偏差 | 专门测试：断言 ctx.history 永不泄露未来；信号 t / 成交 t+1 |
| 确定性 | 同输入回测两次结果深相等（`expect(r1).toEqual(r2)`） |
| 编译器 | 每种 logic.type 至少一个回测通过 + 一个边界（空仓/全持仓） |
| NL 编译 | 全部用 mock client，离线可跑；覆盖：合法/缺字段/带围栏/非法 JSON |
| 集成 | E2E 一条龙绿灯 |

运行：`bun test`。覆盖率：`bun test --coverage`，核心模块 ≥ 80%。

---

## 8. 关键陷阱清单（执行时反复对照）

1. **前视偏差**：任何用到 `tradingDays[index+1]` 去算"今天信号"的代码都是 bug。信号只能用 ≤ today 数据。
2. **浮点漂移**：组合估值反复加减会累积误差。每步对 cash/qty 做合理 round；测试用 `toBeCloseTo`。
3. **排序不稳定**：横截面排序遇到相等 metric，必须用 symbol 字母序做 tiebreaker，否则不可复现。
4. **复权**：若 bar 有 adjClose，回测收益用 adjClose；但成交价用 open（需同口径，DECISION 注明如何处理未复权 open——建议示例数据全用未复权或提供 adjFactor）。
5. **rebalance 边界**：第一个调仓日前账户应全现金，不可凭空持仓。
6. **LLM 输出污染**：模型可能加解释文字/markdown 围栏/尾随逗号。解析前清洗，解析失败走 clarifications 而非崩溃。
7. **整手取整**：A股 100 股/手会导致目标权重无法精确达成，需处理余数（DECISION）。
8. **空 universe / 单标的**：momentumRotation 在 universe 比 topN 还少时的行为要定义（取全部）。

---

## 9. 任务清单与里程碑（按序执行）

> 每个 task 完成 = 代码 + 测试 + 绿灯 + 自检验收。

### Milestone 1：引擎地基（可回测一个手写策略）
- [ ] **A0** 初始化仓库：package.json、tsconfig（strict）、bun test 跑通空测试、README 骨架。
- [ ] **A1** 合成数据生成器 + loadCsv（验收：字节级可复现）。
- [ ] **A2** series.ts 工具 + 测试。
- [ ] **A3** calendar.ts + 测试。
- [ ] **A4** indicators.ts（封装 technicalindicators，对齐到 bar 序列）+ 测试。
- [ ] **types.ts** 全部引擎类型（在 A1 前或并行，作为契约）。
- [ ] **A5** portfolio.ts 状态机 + 测试。
- [ ] **A6** broker.ts 成交模拟 + 测试（成本/滑点公式对拍）。
- [ ] **A7** engine.ts 主循环 + **防前视偏差测试** + 确定性测试。
- [ ] **A8** metrics.ts + 手算对拍测试。
- [ ] **A9** risk-hooks.ts（default + basic）+ 削仓测试。
- **里程碑验收**：手写一个均线策略，能在合成数据上 runBacktest 得到完整 BacktestResult，两次运行一致。输出进度总结。

### Milestone 2：DSL 与编译（DSL 驱动回测）
- [ ] **B1** schema.ts（zod）+ 各 logic.type fixture。
- [ ] **B2** validate.ts + 中文错误 + 测试。
- [ ] **B3** compile.ts 全部 logic.type + 编译器测试（含 marketFilter 空仓、确定性）。
- **里程碑验收**：从 `examples/strategies/momentum.json` 加载 DSL → compile → 回测通过，趋势标的被优先选中。输出进度总结。

### Milestone 3：自然语言 + 端到端
- [ ] **B5** prompts.ts + nl-compiler.ts（依赖注入 client）+ mock 测试（离线）。
- [ ] **C1** e2e.ts 全链路（mock LLM）+ 验收。
- [ ] 补 README：安装、运行、跑 E2E、跑真实 NL demo 的说明。
- **里程碑验收**：`bun run examples/e2e.ts` 绿灯且可复现；`bun test --coverage` 核心 ≥80%；`bun run typecheck` 无错。输出最终总结。

---

## 10. 示例：期望的 DSL 产物（供 B3/B5 对照）

PRD 6.4 那句话（"ETF 轮动，每月选过去3个月涨幅最好的两个，市场跌破200日均线空仓"）应编译为：

```json
{
  "schemaVersion": "1",
  "name": "ETF 三月动量轮动",
  "universe": ["ETF_A", "ETF_B", "ETF_C", "ETF_D", "ETF_E"],
  "rebalance": "monthly",
  "logic": {
    "type": "momentumRotation",
    "ranking": {
      "metric": { "type": "rollingReturn", "period": 63 },
      "order": "desc",
      "topN": 2
    },
    "marketFilter": {
      "left": { "type": "price" },
      "op": "gt",
      "right": { "type": "sma", "period": 200 }
    }
  },
  "sizing": { "scheme": "equalWeight", "maxPerSymbol": 0.5, "totalExposure": 1.0 },
  "risk": { "maxPerSymbol": 0.5, "maxDrawdownStop": 0.2 },
  "cost": { "commissionRate": 0.0003, "minCommission": 5, "slippageBps": 5, "stampDutyRate": 0.0005 }
}
```
（63 ≈ 3 个月交易日；marketFilter 的 price/sma 作用于市场基准——MVP 可约定 universe 等权合成基准或指定一个 symbol，DECISION 注明。）

---

## 11. 后续接口预留（不在本规格实现，但不要堵死）

- **预期差引擎**：会作为额外信号源注入 StrategyContext（如 `ctx.signal(symbol, 'earningsSurprise')`）。设计 context 时给 indicator/signal 留可扩展命名空间。
- **真实风控引擎**：替换 RiskHook 实现即可，接口已在 A9 固定。
- **虚拟账户**：回测引擎的 portfolio 状态机应可被复用为"每日推进一步"的在线模式（engine 主循环抽出可单步执行的 `step(state, day)` 函数，便于将来做实时跟踪）。**A7 实现时请把单日处理抽成独立可导出函数。**

---

_文档结束。执行代理请从 Milestone 1 的 A0 开始，逐 task 推进，保持每步绿灯。_
