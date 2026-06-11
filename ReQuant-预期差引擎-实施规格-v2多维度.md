# ReQuant 睿宽 · 资讯与预期差引擎实施规格 v2（多维度版 · Codex 执行版）

> 本文档面向自主编码代理（Codex / coding agent）长时间执行。  
> 目标：实现 ReQuant 的**护城河模块——多维度预期差分析引擎**（`packages/news`）。  
> 技术栈：**Bun + TypeScript**。  
> **本版相对 v1 的核心变化**：把预期差从"仅财报事件触发"升级为"**任何可量化的预期 vs 现实落差**"的通用框架——让引擎**天天有信号**，而非一年只在财报季活跃四次。  
> **前置依赖**：复用 `packages/engine`（行情、series、calendar、回测）与 `packages/risk`（RiskContext 已预留 `expectationGap?`）。

---

## 0. 给执行代理的元指令（务必先读）

1. **严格按第 11 节任务清单顺序执行**。每 task = 实现 + 测试 + 绿灯 + 自检 → 下一个。不要一次写完再测。
2. **数据源全部走抽象接口 + 依赖注入**。引擎主体绝不直接调真实接口；真实接入只在 adapter 层。CI 必须无网络、无真实数据下全绿（MockSource）。
3. **核心架构铁律**：**结构化数值字段驱动信号（可复现、可回测）；LLM 只做摘要与解释，绝不批量生成历史信号**（PRD 10.9 / 16.2）。
4. **多维度是本版灵魂**：预期差不绑定单一事件，而是"预期源 × 现实源"的通用计算。每个维度是一个可插拔的 `DimensionSource`。新增维度 = 加一个 source，不改 analyzer 主体。
5. **区分两类信号价值**：高频"陪伴型"信号（每天有，弱）与低频"事件型"信号（不定期，强）。引擎输出必须标注 `cadence` 以便上层分流（日常提示 vs 重点预警）。
6. **类型优先、纯函数优先、确定性、防前视偏差**：同 v1 要求。任何"截至某日"的计算不得用该日之后数据。
7. **遇歧义**：优先"可测试 + 可复现 + 保守"，用 `// DECISION:` 注释。不停下等人。
8. 每个 milestone 输出进度总结。

**整体完成定义（DoD）：**
- `bun test` 全绿，覆盖率 ≥ 85%。
- `bun run typecheck` 无错。
- 用 MockSource 跑通：多维度预期差计算（至少 priceImplied + fundFlow + analystRevision + earnings 四维）→ 综合评分 → 信号注入回测/风控 → 事件回测报告，全程离线可复现。
- 在**只有行情**的条件下，引擎仍能每日产出价格隐含维度的预期差（证明"天天有信号"）。
- `GFNewsAdapter` 占位 + fixture 契约测试 + 清晰 TODO。

---

## 1. 范围与非目标

### 1.1 覆盖

- 多维度预期差框架：高频/中频/事件型共 ~11 个维度（见第 2 节），MVP 必做 4 个，其余留可插拔实现位。
- 资讯接入抽象层 + 广发占位适配器 + Mock 源。
- 资讯结构化（事件类型、关联标的、方向、重要性、情绪、时效）。
- 各维度预期差计算 + 多维聚合分析器（含综合评分、兑现风险、cadence 标注）。
- 预期差信号注入回测 StrategyContext 与风控 RiskContext。
- 事件回测（按预期差分组统计后续表现，控制"预期热度"变量）。
- LLM 解释层（隔离、不产信号）。

### 1.2 非目标

- 不爬取/逆向真实接口（广发仅占位）。
- 不用 LLM 批量给历史资讯打标签喂信号（PRD 10.9.5 禁止）。
- 不做舆情因子自动交易。
- 不做 UI、不做实时流式（拉取式；流式留接口不实现）。
- MVP 不强制实现全部 11 维；必做 4 维，其余给接口 + `// TODO: dimension not in MVP`。

---

## 2. 多维度预期差框架（本版核心）

### 2.1 统一抽象：预期差 = 预期源 vs 现实源

任何预期差都可表达为：**某个"预期值/预期状态"** 与 **"对应的现实值/现实表现"** 的落差。维度按发生频率分三档：

| 档 | 维度 ID | 预期源 | 现实源 | MVP |
|---|---|---|---|---|
| **高频**（~每日） | `priceImplied` | 价格隐含预期（事件前涨幅/分位） | 实际后续走势 | ✅ 必做 |
| | `fundFlow` | 资金流向（北向/大单/龙虎榜） | 价格反应 | ✅ 必做 |
| | `analystRevision` | 分析师评级/目标价**修正**（滚动） | 价格反应 | ✅ 必做 |
| | `sectorRelative` | 板块/行业联动预期 | 个股相对表现 | 接口预留 |
| **中频**（周/月） | `earnings` | 一致预期/去年同期/预告中值 | 实际财报值 | ✅ 必做 |
| | `guidanceVsActual` | 业绩预告区间 | 正式财报兑现度 | 接口预留 |
| | `macro` | 宏观数据一致预期（CPI/PMI/社融） | 实际公布值 | 接口预留 |
| | `researchIntensity` | 机构调研密集度 | 价格是否发酵 | 接口预留 |
| **事件型**（不定期） | `policy` | 政策力度预期 | 实际政策 | 接口预留 |
| | `contract` | 订单/合同体量预期 | 实际公告金额 | 接口预留 |
| | `ma` | 并购重组进展预期 | 实际兑现 | 接口预留 |

- **MVP 必做 4 维**：priceImplied、fundFlow、analystRevision、earnings——覆盖"高频陪伴 + 低频重点"两类，证明框架成立。
- 其余 7 维：定义在枚举里，给 `DimensionSource` 接口占位实现（返回 null/未实现标记），analyzer 自动跳过。新增 = 补 source，零改主体。

### 2.2 cadence：信号的两类价值

每个维度标注 `cadence`：
- `companion`（陪伴型，高频弱信号）：priceImplied、fundFlow、sectorRelative…→ 上层用于**日常风控提示**，让用户"天天打开有东西看"（留存）。
- `event`（事件型，低频强信号）：earnings、policy、ma…→ 上层用于**重点预警推送**，关键时刻价值峰值。
- analystRevision、macro 介于两者（标 `companion`，但可升级）。

引擎只负责标注 cadence；分流（提示 vs 推送）由上层产品决定。

### 2.3 多维聚合

某标的在某日的"综合预期差"= 多个可得维度的加权合成。analyzer 负责：选出当日可算的维度 → 各维度产出标准化 `DimensionGap` → 加权聚合成 `CompositeExpectationGap`（含主导维度、综合方向、综合兑现风险、cadence 混合）。

---

## 3. 仓库结构（packages/news，v2）

```
packages/news/
├── src/
│   ├── types.ts             # RawNewsItem / StructuredNews / DimensionGap / CompositeExpectationGap（task N1）
│   ├── sources/
│   │   ├── interfaces.ts     # NewsSource / DimensionSource 家族（task N2）
│   │   ├── mock.ts           # MockSource：内存 fixture，CI 用（task N2）
│   │   └── gf-adapter.ts     # 广发占位 + TODO（task N10）
│   ├── structure.ts         # RawNewsItem → StructuredNews（规则）（task N3）
│   ├── dimensions/
│   │   ├── priceImplied.ts    # 高频，仅行情（task N4）
│   │   ├── fundFlow.ts        # 高频，资金流（task N5）
│   │   ├── analystRevision.ts # 高频，评级修正（task N6）
│   │   ├── earnings.ts        # 中频，财报 vs 预期（含 L1/L2/L3 子档）（task N7）
│   │   └── registry.ts        # 维度注册表 + cadence 元数据（task N8）
│   ├── analyzer.ts          # 多维聚合分析器（task N8）
│   ├── signals.ts           # 综合预期差 → 回测/风控信号（task N9）
│   ├── eventBacktest.ts     # 事件回测：分组统计（task N11）
│   ├── explain.ts           # LLM 解释（隔离）（task N12）
│   └── index.ts
└── test/fixtures/
```

---

## 4. 核心类型（task N1，最先实现）

```typescript
// ---- 原始资讯（adapter 产出，对照券商资讯页通用字段）----
export interface RawNewsItem {
  id: string;
  title: string;
  publishTime: string;          // ISO
  type: NewsType;
  symbols: string[];
  source: string;
  body?: string;                // 正文，LLM 摘要用，不产信号
  ratingChange?: 'up' | 'down' | 'maintain';
  targetPrice?: number;
  reported?: ReportedFinancials;
  raw?: unknown;
}
export type NewsType =
  | 'announcement' | 'earnings' | 'guidance' | 'report'
  | 'rating' | 'policy' | 'abnormal' | 'sentiment'
  | 'fundFlow' | 'research';    // v2 新增：资金流、调研

export interface ReportedFinancials {
  period: string; revenue?: number; netProfit?: number;
  eps?: number; yoyNetProfit?: number;
}

// ---- 维度枚举与 cadence ----
export type DimensionId =
  | 'priceImplied' | 'fundFlow' | 'analystRevision' | 'sectorRelative'
  | 'earnings' | 'guidanceVsActual' | 'macro' | 'researchIntensity'
  | 'policy' | 'contract' | 'ma';
export type Cadence = 'companion' | 'event';

// ---- 单维度预期差（每个 DimensionSource 产出）----
export interface DimensionGap {
  dimension: DimensionId;
  symbol: string;
  asOf: string;
  cadence: Cadence;
  // 标准化输出（不同维度量纲不同，统一到 [-1,1] 方向分 + 强度）
  direction: 'positive' | 'negative' | 'neutral';
  magnitude: number;            // 0–1，预期差强度（绝对值）
  realizationRisk: 'high' | 'medium' | 'low';
  confidence: number;           // 0–1
  // 维度自有的可解释字段（透传，供决策卡/解释）
  detail: Record<string, number | string>;
}

// ---- 综合预期差（analyzer 聚合多维度）----
export interface CompositeExpectationGap {
  symbol: string;
  asOf: string;
  score: number;                // -100..100，正=预期差向好，负=兑现风险高
  direction: 'bigBeat' | 'beat' | 'inline' | 'miss' | 'bigMiss';
  realizationRisk: 'high' | 'medium' | 'low';
  dominantDimension: DimensionId;
  cadence: Cadence;             // 主导维度的 cadence（决定上层分流）
  contributing: DimensionGap[]; // 参与聚合的各维度
  preRunup: number;             // 始终附带：事件/信号前涨幅（核心变量）
  tier?: 'L1' | 'L2' | 'L3';   // 仅 earnings 维度有数据档位
  explanation?: string;         // LLM 填，可空
}

// ---- 结构化资讯（structure.ts）----
export interface StructuredNews {
  raw: RawNewsItem;
  eventType: NewsType;
  symbols: string[];
  direction: 'positive' | 'negative' | 'neutral' | 'uncertain';
  importance: number;           // 0–1
  sentiment: number;            // -1–1，词典非 LLM
  freshness: number;            // 0–1
  triggersRiskRule?: string[];
  mapsToDimension?: DimensionId; // 该资讯主要喂给哪个维度
  eligibleForEventBacktest: boolean;
}
```


---

## 5. 数据接入层（task N2 / N10）

### 5.1 接口家族 `sources/interfaces.ts`

```typescript
export interface NewsSource {
  fetchNews(opts: { from: string; to: string; symbols?: string[] }): Promise<RawNewsItem[]>;
}

// 每个维度的数据需求不同，用统一的 DimensionSource 抽象 + 各维度专用 getter
export interface DimensionSource {
  readonly dimension: DimensionId;
  readonly cadence: Cadence;
  // 计算某标的某日该维度的预期差；数据不足返回 null（analyzer 跳过）
  compute(symbol: string, asOf: string, ctx: NewsContext): Promise<DimensionGap | null>;
}

// 维度计算共享的上下文（行情来自 engine；其余数据按维度注入）
export interface NewsContext {
  bars(symbol: string, lookback?: number): Bar[];        // 来自 engine，≤asOf
  benchmark?(symbol: string, asOf: string): number | undefined; // 行业/基准收益
  // 各维度专用数据访问（缺失返回 null → 维度降级/跳过）
  fundFlow?(symbol: string, asOf: string): Promise<FundFlowData | null>;
  analystSnapshot?(symbol: string, asOf: string): Promise<AnalystData | null>;
  financials?: FinancialsSource;       // earnings 维度用（见下）
  consensus?: ExpectationSource;       // earnings L3 用
}

export interface FundFlowData { northbound?: number; bigOrderNet?: number; lhbNet?: number; turnover?: number; }
export interface AnalystData { ratingTrend?: 'up'|'down'|'flat'; targetPriceChange?: number; revisionCount30d?: number; }

export interface FinancialsSource {
  getReported(symbol: string, period: string): Promise<ReportedFinancials | null>;
  getGuidance(symbol: string, period: string): Promise<{ low?: number; high?: number; metric: 'netProfit'|'revenue' } | null>;
  getYearAgo(symbol: string, period: string): Promise<ReportedFinancials | null>;
}
export interface ExpectationSource {
  getConsensus(symbol: string, metric: 'revenue'|'netProfit'|'eps', asOf: string):
    Promise<{ value: number; analystCount: number } | null>;
}
```

**所有引擎逻辑只依赖这些接口。** 各维度的真实数据由 adapter 经 NewsContext 注入；缺失即降级/跳过，绝不报错。

### 5.2 MockSource `sources/mock.ts`（CI 核心）

内存实现，fixtures 覆盖：高频维度（价格隐含高分位、北向流入但价格不动、评级被下调）、earnings（超预期/低于预期/无一致预期）、减持公告（触发风控）。供全部测试与 E2E，离线可复现。

### 5.3 广发占位适配器 `gf-adapter.ts`（task N10）

同 v1：实现 NewsSource 签名，`mapGFItem` 纯函数映射通用券商字段，`// TODO: 对接广发实际字段`，httpGet 依赖注入、未注入时显式报错，CI 零网络，fixture 契约测试。

---

## 6. 维度实现（必做 4 维）

> 每个维度实现 `DimensionSource.compute()`，产出标准化 `DimensionGap`。**统一规范**：方向 + 强度[0,1] + 兑现风险 + 置信度 + detail 透传。数据不足返回 null。

### 6.1 task N4 — `priceImplied`（高频，仅行情，永远可算）

- preRunup = 前 N（默认20）交易日涨幅；preRunupRelative = 减基准。
- 价格分位：当前涨幅在历史分布的分位 → 隐含预期高低。
- direction：极端高分位 + 滞涨 → negative（已 price in）；放量突破持续 → positive。
- realizationRisk：分位越高越 high。cadence='companion'。
- **永远可算**（只要有行情）→ 这是"天天有信号"的基石。
- **验收**：构造前20日+18%且随后滞涨 → negative、realizationRisk=high、magnitude 高。

### 6.2 task N5 — `fundFlow`（高频，资金流）

- 输入 FundFlowData（北向/大单/龙虎榜净额/换手）。
- 核心逻辑：资金净流入但价格未涨（背离）→ 预期未兑现/即将发酵（按情形定 direction）；价格涨但资金流出 → 兑现风险高。
- 数据缺失返回 null。cadence='companion'。
- **验收**：北向大幅流入 + 价格平 → 标记背离；价格涨 + 资金流出 → realizationRisk=high。

### 6.3 task N6 — `analystRevision`（高频，评级修正）

- 输入 AnalystData（评级趋势、目标价变动、近30日修正次数）。
- 逻辑：目标价/评级被连续上调 → positive；被下调但股价仍高位 → negative + realizationRisk=high（典型预期差）。
- 不依赖财报披露,滚动可算。cadence='companion'。
- **验收**：评级连续下调 + 价格高位 → negative、realizationRisk=high。

### 6.4 task N7 — `earnings`（中频，财报 vs 预期，含 L1/L2/L3 子档）

保留 v1 的三档降级逻辑，作为 earnings 这**一个维度内部**的数据档位：
- L3：一致预期（ExpectationSource）；L2：预告中值/去年同期（FinancialsSource）；L1：回退到 priceImplied 思路。
- gapRel 分级：bigBeat≥+10%/beat≥+3%/inline/miss≤-3%/bigMiss≤-10%。
- realizationRisk 综合 gap 与 preRunup（PRD 6.6 核心）：超预期但事前已大涨→high；低于预期且事前大涨→high。
- cadence='event'（低频强信号）。tier 标 L1/L2/L3。
- **验收（PRD 6.6 例子）**：净利+28%、一致预期+35%、事前+18% → direction=miss、realizationRisk=high、tier=L3、cadence=event。

---

## 7. 聚合分析器与信号（task N8 / N9）

### 7.1 task N8 — registry + analyzer

`registry.ts`：注册所有维度的 source、cadence、默认权重；MVP 注册 4 个真实 + 7 个占位（占位 compute 返回 null）。

`analyze(symbol, asOf, ctx, opts): Promise<CompositeExpectationGap>`：
1. 遍历注册维度，调 compute，收集非 null 的 `DimensionGap[]`。
2. **始终附带 preRunup**（来自 priceImplied，无论哪些维度参与）。
3. 加权聚合成 score（-100..100）：权重默认按 cadence 与 confidence 调整（event 维度权重更高；低 confidence 降权）。**聚合必须确定性**（维度按 DimensionId 字母序遍历，权重固定）。
4. dominantDimension = 贡献绝对值最大的维度；cadence 取主导维度的。
5. direction/realizationRisk 由 score 与主导维度综合。
- **验收**：
  - 只有行情时，analyze 仅含 priceImplied 维度也能产出 Composite（证明天天有信号）。
  - 多维度齐全时，earnings=miss + analystRevision=down + priceImplied 高分位 → score 显著为负、realizationRisk=high、dominantDimension=earnings、cadence=event。
  - 同输入两次结果深相等。

### 7.2 task N9 — 信号 `signals.ts`

- 注入回测 StrategyContext：`ctx.expectationGap?(symbol): CompositeExpectationGap | undefined`（按 engine 预留命名空间）。
- 注入风控 RiskContext：实现 risk 包预留的 `ctx.expectationGap?(symbol)`，使风控 news 层规则可用（如"score<阈值且 preRunup 高 → caution/block"）。
- 信号只来自结构化数值。
- **cadence 透传**：信号带 cadence，供上层决定"日常提示"还是"重点预警"。
- **验收**：回测中 score=bigMiss 的标的被过滤策略排除；风控对 realizationRisk=high 产 caution；companion/event 正确透传。

---

## 8. 事件回测与解释（task N11 / N12）

### 8.1 task N11 — `eventBacktest.ts`

`eventStudy(events, ctx, windows=[1,5,20]): EventStudyReport`：
- 按综合预期差分组（bigBeat…bigMiss）统计后续 1/5/20 日：均值、超额、胜率、回撤、样本数。
- **必须按 preRunup 分层**（控制"是否已提前定价"变量，PRD 要求），输出 gap分组 × preRunup高低 交叉表。
- **可按维度切片**：支持只看某维度（如只看 fundFlow 信号的后续表现），便于验证各维度有效性。
- 防前视/幸存者偏差；样本不足标 insufficient。纯函数确定性。
- **验收**：已知分组对拍；preRunup 分层正确；按维度切片可用。

### 8.2 task N12 — `explain.ts`（LLM 隔离）

`explainGap(composite, news, client)`：解释综合预期差背景与主导维度，注明数据档位与 cadence，不产买卖建议、不编数字。依赖注入 client，CI 用 mock。
- **验收**：mock 下返回解释并回填；不含买卖建议断言。

---

## 9. 测试策略

| 层级 | 要求 |
|---|---|
| 结构化 | 各 NewsType 方向/重要性/风控触发/mapsToDimension |
| 各维度 | priceImplied 永远可算；fundFlow/analystRevision 背离逻辑；earnings 三档 + 降级 |
| analyzer | 仅行情可出 Composite；多维聚合确定性；dominantDimension/cadence 正确；PRD 6.6 |
| 信号/风控 | 过滤生效；风控触发；cadence 透传 |
| 事件回测 | 分组对拍；preRunup 分层；维度切片；防前视；样本不足 |
| LLM | 全 mock 离线；不产信号 |
| gf-adapter | mapGFItem fixture 通过；零网络 |
| 确定性 | analyze/eventStudy 同输入深相等 |

`bun test`，覆盖率 ≥ 85%。

---

## 10. 关键陷阱清单

1. **LLM 越界**：发现 LLM 给历史资讯打标签喂信号→立即停。LLM 只摘要/解释。
2. **维度量纲不统一**：各维度量纲天差地别（涨幅 vs 资金额 vs 评级），必须在 DimensionGap 标准化到 direction+magnitude[0,1]，否则聚合失真。
3. **preRunup 始终要算**：无论哪些维度参与，"是否已提前定价"都是核心变量。
4. **降级不报错**：任何维度数据缺失返回 null，analyzer 跳过，绝不抛错或返回空 Composite（至少有 priceImplied）。
5. **聚合不确定性**：维度遍历顺序、权重、相等值 tiebreaker 必须固定（DimensionId 字母序），否则 score 不可复现。
6. **cadence 丢失**：每个 gap 必带 cadence；Composite 取主导维度 cadence。上层靠它分流，丢了就退化成"只有财报"的老问题。
7. **财报方向不能只看正负**：利润正增长但低于预期是 negative，由 earnings 维度的 gap 决定。
8. **前视偏差**：所有维度 compute、事件回测窗口、consensus asOf 不得用 asOf 之后数据。
9. **占位维度**：未实现的 7 维 compute 返回 null 并标 `// TODO`，不得抛错。

---

## 11. 任务清单与里程碑（按序执行）

### Milestone 1：类型 + 数据层 + 结构化
- [ ] **N0** 新增/复用 packages/news，配置，空测试绿灯，import engine/risk 类型。
- [ ] **N1** types.ts 全部类型（含 DimensionId/Cadence/DimensionGap/CompositeExpectationGap）。
- [ ] **N2** interfaces.ts（NewsSource/DimensionSource/NewsContext 家族）+ mock.ts + fixtures。
- [ ] **N3** structure.ts 规则结构化 + mapsToDimension + 测试。
- **里程碑验收**：MockSource 拉资讯→结构化→映射到维度。进度总结。

### Milestone 2：四个维度 + 聚合
- [ ] **N4** priceImplied（高频，仅行情，防前视）+ 测试。
- [ ] **N5** fundFlow（背离逻辑）+ 测试。
- [ ] **N6** analystRevision（评级修正）+ 测试。
- [ ] **N7** earnings（L1/L2/L3 子档，PRD 6.6）+ 测试。
- [ ] **N8** registry（4 真实 + 7 占位）+ analyzer 多维聚合 + 确定性测试。
- **里程碑验收**：仅行情→出 priceImplied Composite；多维齐全→正确聚合；PRD 6.6 例子过。进度总结。

### Milestone 3：信号/风控/事件回测/解释/适配器
- [ ] **N9** signals.ts：注入回测 + 风控 + cadence 透传。
- [ ] **N10** gf-adapter 占位 + mapGFItem + fixture（零网络）。
- [ ] **N11** eventBacktest：分组 + preRunup 分层 + 维度切片 + 防前视。
- [ ] **N12** explain.ts（mock 隔离）+ 不产信号断言。
- [ ] **E2E** examples/news-demo.ts：MockSource→多维预期差→信号注入回测+事件回测报告，离线可复现。
- [ ] README：多维度框架说明、cadence 两类价值、三档（earnings 内部）、如何加新维度、如何对接广发。
- **里程碑验收**：`bun run examples/news-demo.ts` 绿灯可复现；覆盖率≥85%；typecheck 无错。最终总结。

---

## 12. 期望产物示例（供 N8 对照）

某股：财报净利+28%（一致预期+35%）、近30日评级被下调、北向资金流出、财报前+18%。多维聚合：

```json
{
  "symbol": "600XXX",
  "asOf": "2025-08-20",
  "score": -62,
  "direction": "miss",
  "realizationRisk": "high",
  "dominantDimension": "earnings",
  "cadence": "event",
  "preRunup": 0.18,
  "tier": "L3",
  "contributing": [
    { "dimension": "earnings", "direction": "negative", "magnitude": 0.7, "realizationRisk": "high", "confidence": 0.85, "cadence": "event", "detail": { "gapRel": -0.20 } },
    { "dimension": "analystRevision", "direction": "negative", "magnitude": 0.5, "realizationRisk": "high", "confidence": 0.6, "cadence": "companion", "detail": { "ratingTrend": "down" } },
    { "dimension": "fundFlow", "direction": "negative", "magnitude": 0.4, "realizationRisk": "medium", "confidence": 0.55, "cadence": "companion", "detail": { "northbound": -120000000 } },
    { "dimension": "priceImplied", "direction": "negative", "magnitude": 0.6, "realizationRisk": "high", "confidence": 0.4, "cadence": "companion", "detail": { "preRunup": 0.18 } }
  ],
  "explanation": "财报增速虽高但低于一致预期，叠加评级下调、资金流出，且披露前已明显上涨，多维度共同指向较高的兑现风险（主导维度：财报，基于 L3 一致预期）。"
}
```

对应风控：news 层"综合 score < -50 且 preRunup ≥ 15%"触发 caution，进决策卡；cadence=event → 上层做重点预警推送。

而在**平常没有财报的日子**，同一只股票仍会有 priceImplied / fundFlow / analystRevision 的 companion 信号每日产出——引擎不再"哑"。

---

## 13. 与其他模块衔接（已就位）

- **回测引擎**：StrategyContext 命名空间扩展点已预留，N9 注入 `expectationGap`（现为 CompositeExpectationGap）。
- **风控引擎**：RiskContext.expectationGap? 已预留，N9 实现，news 层规则启用；cadence 可用于区分提示强度。
- **广发资讯**：真实字段到位后仅补 gf-adapter，引擎主体与测试不变。
- **上层产品**：cadence 字段让产品把 companion 信号做成"每日风险提示"、event 信号做成"重点预警推送"——支撑"天天有料（留存）+ 关键时刻救命（价值峰值）"双层结构。

---

_文档结束。执行代理从 Milestone 1 的 N0 开始。核心：预期差 = 预期源 vs 现实源的多维框架；结构化数值产信号、LLM 只解释；维度可插拔、缺失即跳过；cadence 标注让引擎天天有料、关键时刻有锋。_
