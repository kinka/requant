# ReQuant 睿宽 · 风控决策引擎实施规格（Codex 执行版）

> 本文档面向自主编码代理（Codex / coding agent）长时间执行。  
> 目标：实现 ReQuant 的**核心差异化模块——风控决策引擎**（`packages/risk`）。  
> 技术栈：**Bun + TypeScript**。  
> **前置依赖**：本模块实现《ReQuant-MVP-实施规格》中已固定的 `RiskHook` 接口（见该文档 4.6 / A9），可直接插入回测引擎主循环，也可独立用于交易前决策。

---

## 0. 给执行代理的元指令（务必先读）

**工作方式约定：**

1. **严格按第 9 节任务清单顺序执行**。每个 task = 实现 + 测试 + `bun test` 绿灯 + 自检验收 → 再进入下一个。不要一次写完再测。
2. **禁止引入新运行时依赖**，本模块为纯逻辑，只用 TypeScript + 已有的 `zod`（来自 dsl 包）。指标计算复用 `packages/engine` 的 `series.ts` / `indicators.ts`。
3. **类型优先、纯函数优先、确定性**：所有规则求值必须是无副作用纯函数；相同输入产出相同输出；任何排序显式指定 tiebreaker。
4. **本模块是产品护城河**，规则的**完整性与准确性**比性能重要。每条规则都要有独立单测覆盖"触发 / 不触发 / 边界"三种情况。
5. **遇歧义**：优先"可测试 + 可复现 + 保守"（风控宁可误报不可漏报），用 `// DECISION:` 注释你的选择。不要停下来等人确认。
6. 每完成一个 milestone 输出进度总结。

**整体完成定义（DoD）：**
- `bun test` 全绿，本模块覆盖率 ≥ 85%（护城河模块要求高于普通模块）。
- `bun run typecheck` 无错误。
- 实现的 `RiskEngine` 能作为 `RiskHook` 直接传入《MVP 规格》的 `runBacktest` 并改变回测结果（削仓/阻止生效）。
- 能独立生成一张完整"交易前决策卡"（DecisionCard）JSON。

---

## 1. 模块范围与非目标

### 1.1 本规格覆盖（对应 PRD 第 10.5、10.6、13 章）

- **五层风控规则引擎**：账户级 / 标的级 / 组合级 / 策略级 / 行为级（PRD 10.5 A–E）。
- **三级风控裁决**：提示(caution) / 谨慎(caution+理由) / 阻止(block)（PRD 13.2）。
- **订单改写**：超限时削仓而非简单拒绝（如目标 30% → 削到 20%）。
- **决策卡生成**：每次交易前产出结构化 DecisionCard（PRD 10.6）。
- **行为风控状态**：连续亏损计数、冷静期、亏损后加仓检测（PRD 10.5 E）。
- **风险评分**：把当前组合状态汇总为一个 0–100 风险分（PRD 10.1 首页用）。

### 1.2 明确非目标（不要实现）

- 不做资讯预期差分析（独立模块，本规格只预留接口，见第 8 节）。
- 不做真实下单、券商对接。
- 不做行业/主题分类的数据获取（行业集中度规则接受外部传入的 `sector` 映射；自身不抓数据）。
- 不做 UI；本规格只产出库 + CLI 演示。
- 不做相关性矩阵的复杂估计（组合级"相关性风险"MVP 用简化代理指标，见 4.4）。

---

## 2. 与回测引擎的契约（必须严格遵守）

本模块实现《MVP 规格》4.6 定义的接口。**不得修改这些接口签名**，否则无法插入回测：

```typescript
// 来自 packages/engine/src/types.ts —— 本模块 import，不重新定义
export interface RiskHook {
  check(
    intended: OrderIntent[],
    state: PortfolioSnapshot,
    ctx: { date: string; config: BacktestConfig }
  ): RiskDecision;
}
export interface RiskDecision {
  approved: OrderIntent[];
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

**扩展点**：本模块需要比回测钩子更多的上下文（历史净值、行为状态、行情用于止损/波动）。因此引入一个更丰富的内部接口 `RiskContext`，并提供一个**适配器**把 `RiskHook.check` 的窄参数补齐成 `RiskContext`（缺失项降级处理）。这样同一套规则既能在回测里跑，也能在交易前独立调用。

---

## 3. 仓库结构（新增 packages/risk）

```
packages/risk/
├── src/
│   ├── types.ts          # RiskContext / RuleResult / RiskConfig / 行为状态（task R1）
│   ├── context.ts        # 从 RiskHook 窄参数构建 RiskContext 的适配器（task R2）
│   ├── rules/
│   │   ├── account.ts     # 账户级规则（task R3）
│   │   ├── instrument.ts  # 标的级规则（task R4）
│   │   ├── portfolio.ts   # 组合级规则（task R5）
│   │   ├── strategy.ts    # 策略级规则（task R6）
│   │   ├── behavior.ts    # 行为级规则 + 行为状态机（task R7）
│   │   └── registry.ts    # 规则注册表 + 元数据（task R8）
│   ├── resolve.ts        # 裁决聚合：多规则结果 → level + 订单改写（task R9）
│   ├── card.ts           # 决策卡生成（task R10）
│   ├── score.ts          # 风险评分（task R11）
│   ├── engine.ts         # RiskEngine：实现 RiskHook + 独立 evaluate API（task R12）
│   └── index.ts
└── test/
```

---

## 4. 五层规则详细设计

### 4.0 规则统一抽象（所有规则遵守）

```typescript
export interface Rule {
  id: string;                    // 唯一，如 'account.maxDrawdown'
  layer: RuleLayer;              // 'account'|'instrument'|'portfolio'|'strategy'|'behavior'
  // 纯函数：给定意图订单 + 上下文 → 结果（可建议改写订单）
  evaluate(input: RuleInput): RuleResult;
}
export type RuleLayer = 'account' | 'instrument' | 'portfolio' | 'strategy' | 'behavior';

export interface RuleInput {
  intended: OrderIntent[];       // 本次拟执行订单
  projected: PortfolioSnapshot;  // 假设订单成交后的组合（context.ts 预先模拟得出）
  current: PortfolioSnapshot;    // 当前组合
  ctx: RiskContext;
}

export interface RuleResult {
  ruleId: string;
  triggered: boolean;
  severity: 'none' | 'caution' | 'block';
  message: string;               // 中文，进决策卡
  // 可选：对特定订单的改写建议（削仓等）。resolve.ts 负责应用。
  amendments?: OrderAmendment[];
  metrics?: Record<string, number>; // 供评分/展示，如 {currentWeight:0.3, limit:0.2}
}
export interface OrderAmendment {
  symbol: string;
  newTargetWeight?: number;      // 改写目标权重
  drop?: boolean;                // 直接撤销该订单
  reason: string;
}
```

**关键原则**：规则**只产出结果与改写建议**，不直接改订单。改写由 `resolve.ts` 统一应用，避免多规则互相覆盖导致不可复现。

### 4.1 task R3 — 账户级规则（PRD 10.5 A / 13.4）

| 规则 id | 逻辑 | 默认阈值 | 触发级别 |
|---|---|---|---|
| `account.totalExposure` | 成交后总仓位 > 上限 | 80% | 超出削减买单使总仓位=上限；caution |
| `account.cashFloor` | 成交后现金比例 < 下限 | 20% | caution |
| `account.maxDrawdownWarn` | 当前回撤 ≥ 预警线 | 10% | caution |
| `account.maxDrawdownStop` | 当前回撤 ≥ 阻止线 | 15–20%（用 config） | **block 所有买单**，建议清仓信号 caution |
| `account.monthlyLossLimit` | 当月累计亏损 > 上限 | 可选 | block 新开仓 |

- 回撤 = `current.equity / peakEquity - 1`，peak 从 `ctx.equityHistory` 求。
- **验收**：构造回撤 12% 的历史 → maxDrawdownWarn 触发、Stop 不触发；回撤 18% → Stop 触发且买单被 block。

### 4.2 task R4 — 标的级规则（PRD 10.5 B / 13.4）

| 规则 id | 逻辑 | 默认 | 级别 |
|---|---|---|---|
| `instrument.maxWeight` | 成交后单标的权重 > 上限 | 20% | 削到上限；caution |
| `instrument.stopLoss` | 持仓浮亏 ≥ 止损线 | 由 DSL 传入 | 生成卖出建议；caution |
| `instrument.volatility` | 标的近 N 日年化波动 > 阈值 | 可选 | 仅提示 caution |
| `instrument.liquidity` | 近 N 日均额 < 阈值（流动性不足） | 可选 | 提示 caution |

- maxWeight 是最常触发的规则，必须支持**削仓改写**（输出 `newTargetWeight = limit`）。
- **验收**：意图买入使某标的达 30%、上限 20% → 输出 amendment newTargetWeight=0.2，severity=caution；决策卡 intendedWeight=0.3 resultingWeight=0.2。

### 4.3 task R5 — 组合级规则（PRD 10.5 C）

| 规则 id | 逻辑 | 默认 | 级别 |
|---|---|---|---|
| `portfolio.sectorExposure` | 成交后某行业权重 > 上限（需外部 sector 映射） | 40% | 削减该行业买单；caution |
| `portfolio.concentration` | 前 3 大持仓权重和 > 阈值 | 可选 | 提示 caution |
| `portfolio.highVolShare` | 高波动资产占比 > 阈值（简化代理） | 可选 | 提示 caution |

- sector 映射通过 `ctx.sectorOf(symbol): string | undefined` 提供；缺失时该规则跳过（不报错）。
- **相关性风险**MVP 用"同行业集中度"作代理，不算真实相关矩阵（DECISION 注明）。
- **验收**：两个同行业标的合计买到 50%、上限 40% → 触发并削减。

### 4.4 task R6 — 策略级规则（PRD 10.5 D）

| 规则 id | 逻辑 | 级别 |
|---|---|---|
| `strategy.maxDrawdown` | 策略净值回撤 > 策略历史阈值 | caution，建议暂停新开仓 |
| `strategy.consecutiveLoss` | 连续亏损次数 ≥ 阈值 | caution（达提示线）/ block（达冷静期线） |
| `strategy.signalDecay` | 近期信号胜率显著低于回测基线 | 仅提示（MVP 简化：近 N 笔胜率 < 阈值） |

- 这些规则依赖 `ctx.strategyState`（见行为状态，task R7 共享）。
- **验收**：连亏 3 次 → caution；连亏 5 次 → block 新买单（对应 PRD 13.4）。

### 4.5 task R7 — 行为级规则 + 行为状态机（PRD 10.5 E，ReQuant 独有差异点）

这是市场上**没有竞品做**的部分，重点实现。

**行为状态机** `BehaviorState`（需在调用间持久化；回测中由引擎按日更新，交易前模式由调用方持有）：
```typescript
export interface BehaviorState {
  consecutiveLosses: number;       // 连续亏损交易计数
  cooldownUntil?: string;          // 冷静期截止日（含）
  recentTrades: { date: string; pnl: number; symbol: string }[]; // 滚动窗口
  lastLossDate?: string;
  plannedTradeCount: number;       // 计划内交易数
  unplannedTradeCount: number;     // 计划外交易数（用户偏离策略）
}
```

| 规则 id | 逻辑 | 级别 |
|---|---|---|
| `behavior.cooldownActive` | 当前在冷静期内仍试图加仓 | **block 买单**（PRD 13.2 Level3） |
| `behavior.addAfterLoss` | 亏损后立即对同标的加仓 | caution，要求填理由 |
| `behavior.overtrading` | 短时间内交易次数 > 阈值 | caution |
| `behavior.planDeviation` | 计划外交易占比 > 阈值 | 仅提示 |

- 提供纯函数 `updateBehaviorState(state, closedTrade): BehaviorState`：盈利重置连亏计数；亏损 +1；达冷静期线则设 `cooldownUntil`。
- **冷静期 + 试图加仓 = block**，这是 PRD 明确的 Level3 阻止场景，必须实现并测试。
- **验收**：
  1. 连亏 5 次后 state.cooldownUntil 被设置；冷静期内买单被 block。
  2. 对昨日亏损的标的今日加仓 → addAfterLoss 触发 caution。


---

## 5. 裁决聚合与决策卡

### 5.1 task R9 — 裁决聚合 `resolve.ts`

把所有规则结果合并成最终裁决并应用订单改写。**这是可复现性的关键节点，逻辑必须确定。**

```typescript
export function resolve(
  results: RuleResult[],
  intended: OrderIntent[]
): { approved: OrderIntent[]; rejected: {order; rule; reason}[]; level: 'pass'|'caution'|'block'; appliedAmendments: OrderAmendment[] }
```

聚合规则（严格按此顺序，保证确定性）：
1. **level 取最高**：任一 block → 整体 block；否则任一 caution → caution；否则 pass。
2. **block 语义**：被 block 规则针对的订单进 `rejected`；若是账户级全局 block（如 drawdownStop），所有买单(side='buy')被 rejected，卖单仍放行（允许减仓自救）。
3. **改写应用**：收集所有 amendment，对同一 symbol 多条改写时**取最严格**（最小 newTargetWeight；任一 drop 则 drop）。按 symbol 字母序应用，保证顺序无关。
4. 改写后重算订单数量（基于 projected 权重 → 订单）。
5. 输出 approved（含被削仓的）、rejected、level、appliedAmendments。

- **验收**：
  - 两条规则都要削同一标的（一条到 0.2，一条到 0.15）→ 最终 0.15。
  - drawdownStop 触发 → 所有买单 rejected，一个卖单仍在 approved。
  - 结果对规则输入顺序不敏感（打乱 results 顺序结果相同）。

### 5.2 task R10 — 决策卡 `card.ts`

`buildCard(symbol, intended, results, resolved, ctx): DecisionCard`

填充 PRD 10.6 的字段：
- `action`：buy/sell/hold（从订单推断）
- `reason`：订单的 reason（信号原因）+ 触发规则摘要
- `intendedWeight` / `resultingWeight`：改写前后
- `worstCaseLoss`：基于止损线或历史波动估算的最坏亏损（MVP：`持仓市值 × stopLossPct`，无止损则用 `× 2σ`）
- `violatedRules`：所有 triggered 规则的 message 列表
- `verdict`：allow / caution / block（映射 resolved.level）

每个**涉及标的**生成一张卡（多标的订单 → 多张卡）。账户级全局触发也生成一张 symbol='__ACCOUNT__' 的汇总卡。
- **验收**：削仓场景的卡 intendedWeight≠resultingWeight 且 violatedRules 含 maxWeight 的中文 message。

### 5.3 task R11 — 风险评分 `score.ts`

`riskScore(state, ctx): { score: number; breakdown: Record<string, number> }`，0（最安全）–100（最危险），供 PRD 10.1 首页"风险评分"用。

加权合成（权重可配，默认）：
- 总仓位接近上限程度 25%
- 当前回撤接近阻止线程度 30%
- 最大单标的集中度 20%
- 行为风险（连亏/冷静期/过度交易）15%
- 高波动占比 10%

每项归一化到 0–100 后加权。`breakdown` 返回各分项，便于解释。
- **验收**：空仓全现金 → score 接近 0；满仓 + 大回撤 + 冷静期 → score > 70。单调性测试：回撤增大 score 不减。

---

## 6. RiskEngine 主体

### 6.1 task R12 — `engine.ts`

```typescript
export interface RiskConfig {
  account: {...}; instrument: {...}; portfolio: {...};
  strategy: {...}; behavior: {...};
  scoreWeights?: {...};
  enabledRules?: string[];   // 不传则全启用
  allowOverride?: boolean;   // 对应 PRD：是否允许用户覆盖 block（默认 false）
}

export class RiskEngine implements RiskHook {
  constructor(config: RiskConfig, deps?: { sectorOf?; behaviorState? });

  // 实现 RiskHook：供回测主循环调用（窄参数，经 context.ts 适配）
  check(intended, state, ctx): RiskDecision;

  // 独立 API：交易前决策（富上下文，前端/虚拟账户用）
  evaluate(input: { intended; current; ctx: RiskContext }): {
    decision: RiskDecision; cards: DecisionCard[]; score; behaviorState;
  };

  // 行为状态推进（回测每日 / 实时成交后调用）
  onTradeClosed(trade): void;
}
```

- `check` 内部：context.ts 补齐上下文 → 模拟成交得 projected → 跑所有启用规则 → resolve → buildCard → 组装 RiskDecision。
- DSL 的 `risk` 字段（《MVP 规格》5.2）应能映射成 `RiskConfig`：提供 `riskConfigFromDSL(dsl): RiskConfig`。
- **验收（端到端关键）**：
  1. 把 `new RiskEngine(cfg)` 作为 `risk` 传入《MVP 规格》的 `runBacktest`，对比 `defaultRiskHook`，回测的 trades 数量/权重确实因削仓和 block 而不同，且 `result.decisionCards` 非空。
  2. 同配置同数据回测两次结果字节级一致。

---

## 7. 测试策略

| 层级 | 要求 |
|---|---|
| 单规则 | 每条规则"触发/不触发/边界"三态独立单测 |
| 行为状态机 | 连亏计数、冷静期设置/解除、亏损后加仓检测 |
| resolve | 多规则冲突取最严、block 语义、顺序无关 |
| 决策卡 | 字段完整、削仓前后权重正确、中文 message |
| 评分 | 边界（全现金/满仓大回撤）、单调性 |
| 集成 | RiskEngine 作为 RiskHook 改变回测结果 + 确定性 |

运行 `bun test`，覆盖率 ≥ 85%。

---

## 8. 关键陷阱清单

1. **改写竞争**：多规则改同一标的，必须 resolve 统一取最严，规则本身不得直接改订单（否则不可复现）。
2. **block 不应误杀卖单**：风险高时要允许减仓自救，只 block 买单。
3. **行为状态持久化**：回测中 BehaviorState 必须随日推进且不泄露未来；交易前模式由调用方持有。状态更新只能用已平仓交易（≤today）。
4. **缺失外部数据降级**：sector 映射、波动数据缺失时规则跳过而非崩溃。
5. **保守优先**：阈值边界用 `>=` 还是 `>` 要明确（建议触发用 `>=`，宁可早提示），并在测试固定。
6. **allowOverride**：默认 false（PRD：Level3 默认阻止）；为 true 时 block 降级为 caution 但仍记录违规——不要悄悄放行。
7. **权重 vs 数量**：改写以目标权重表达，最终换算订单数量时注意整手取整余数（与回测口径一致）。
8. **决策卡数量**：多标的订单生成多张卡，别只产一张导致信息丢失。

---

## 9. 任务清单与里程碑（按序执行）

### Milestone 1：规则地基
- [ ] **R0** 在已有 monorepo 新增 `packages/risk`，配 tsconfig、空测试绿灯。从 engine 包 import 共享类型，不重复定义。
- [ ] **R1** types.ts：RiskContext / Rule / RuleInput / RuleResult / RiskConfig / BehaviorState。
- [ ] **R2** context.ts：RiskHook 窄参数 → RiskContext 适配器 + 成交模拟得 projected + 测试。
- [ ] **R3** account.ts 五条规则 + 测试。
- [ ] **R4** instrument.ts（含削仓改写）+ 测试。
- **里程碑验收**：账户级 + 标的级规则可对一组意图订单产出 RuleResult，削仓改写正确。进度总结。

### Milestone 2：组合/策略/行为 + 裁决
- [ ] **R5** portfolio.ts（sector 注入）+ 测试。
- [ ] **R6** strategy.ts（依赖 strategyState）+ 测试。
- [ ] **R7** behavior.ts + 行为状态机 + updateBehaviorState + 测试（冷静期 block 重点）。
- [ ] **R8** registry.ts 规则注册表 + 元数据（id/layer/默认阈值/中文名）。
- [ ] **R9** resolve.ts 裁决聚合 + 顺序无关/取最严测试。
- **里程碑验收**：全五层规则跑通，resolve 产出确定 level 与改写。进度总结。

### Milestone 3：决策卡/评分/引擎集成
- [ ] **R10** card.ts + 测试。
- [ ] **R11** score.ts + 单调性测试。
- [ ] **R12** engine.ts：RiskEngine（RiskHook + evaluate + onTradeClosed）+ riskConfigFromDSL。
- [ ] **集成测试**：RiskEngine 插入《MVP 规格》runBacktest，改变结果且可复现。
- [ ] **CLI demo** `examples/risk-demo.ts`：对一笔拟交易产出决策卡 + 风险分 JSON。
- [ ] 更新 README：风控模块用法、如何接入回测、如何独立做交易前决策。
- **里程碑验收**：`bun run examples/risk-demo.ts` 输出完整决策卡；回测集成绿灯；覆盖率 ≥85%；typecheck 无错。最终总结。

---

## 10. 期望产物示例：一张决策卡（供 R10 对照）

拟买入使某标的达 30%，单标的上限 20%，且策略连亏 3 次：

```json
{
  "date": "2025-06-15",
  "symbol": "ETF_C",
  "action": "buy",
  "reason": "3月动量排名第1；触发风控：单标的超限、策略连续亏损",
  "intendedWeight": 0.30,
  "resultingWeight": 0.20,
  "worstCaseLoss": -1200,
  "violatedRules": [
    "单标的目标权重 30% 超过上限 20%，已削减至 20%",
    "策略已连续亏损 3 次，建议谨慎并填写继续理由"
  ],
  "verdict": "caution"
}
```

---

## 11. 后续接口预留（不在本规格实现）

- **资讯预期差**：将作为新的规则层 `news` 接入。`RiskContext` 预留 `ctx.expectationGap?(symbol): { surprise; preRunup; risk } | undefined`；规则如"低于预期且已提前上涨 → caution/block"。设计 RiskContext 时给该字段留位（可选，缺失则相关规则跳过）。
- **虚拟账户偏离**：RiskEngine 的 evaluate 已是富上下文调用，可被虚拟账户每日复用；BehaviorState 的持久化接口对接虚拟账户存储。
- **用户覆盖审计**：allowOverride 触发的放行应可被上层记录进复盘日志（本模块只在 RiskDecision 标记，存储交上层）。

---

_文档结束。执行代理请从 Milestone 1 的 R0 开始，逐 task 推进，保持每步绿灯。本模块是产品核心差异化，规则完整性与可复现性优先于一切。_
