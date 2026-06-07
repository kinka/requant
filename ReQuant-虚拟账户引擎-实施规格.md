# ReQuant 睿宽 · 策略虚拟账户与偏离监控引擎实施规格（Codex 执行版）

> 本文档面向自主编码代理（Codex / coding agent）长时间执行。  
> 目标：实现 ReQuant 的**策略虚拟账户、调仓建议、一键确认下单（订单草稿）、真实账户偏离监控**（`packages/vaccount`）。  
> 技术栈：**Bun + TypeScript**。  
> **前置依赖**：复用 `packages/engine`（要求其已把单日处理抽为可导出的 `step()`）、`packages/risk`（RiskEngine.evaluate 富上下文调用）、`packages/news`（可选注入 expectationGap）。

---

## 0. 给执行代理的元指令（务必先读）

1. **严格按第 10 节任务清单顺序执行**。每 task = 实现 + 测试 + `bun test` 绿灯 + 自检验收 → 再下一个。不要一次写完再测。
2. **回测与虚拟账户共享同一套单日推进逻辑**。本模块不得复制粘贴回测主循环；必须复用 engine 的 `step()`。若 engine 尚未抽出 `step()`，**第一个 task（V0）就是去 engine 包补上这个重构**（见 2.1），并确保 engine 既有测试仍全绿。
3. **状态持久化通过抽象 Store 接口 + 依赖注入**。引擎逻辑不依赖任何具体数据库。CI 用内存 Store，离线全绿。
4. **绝不自动下单**。本模块最高只产出"订单草稿"，且草稿必须通过风控（RiskEngine）后才能生成；最终执行由用户在外部确认。对应 PRD 6.7、10.10.2 边界。
5. **类型优先、纯函数优先、确定性**。账户推进、偏离计算、订单草稿生成必须纯函数化；相同输入产出相同输出；排序显式 tiebreaker。
6. **防前视偏差**：账户按交易日推进，每日只用 ≤ 当日数据。
7. **遇歧义**：优先"可测试 + 可复现 + 保守（不替用户决策）"，用 `// DECISION:` 注释。不停下等人。
8. 每个 milestone 输出进度总结。

**整体完成定义（DoD）：**
- `bun test` 全绿，本模块覆盖率 ≥ 85%。
- `bun run typecheck` 无错。
- engine 的 `step()` 重构完成且 engine 既有测试全绿（回测结果与重构前字节级一致）。
- 能用内存 Store 跑通：基于一个 DSL 策略创建虚拟账户 → 按日推进 N 天 → 产生调仓建议 → 经风控生成订单草稿 → 录入真实成交 → 计算偏离 → 给出补齐/接受/停止建议，全程离线、可复现。

---

## 1. 模块范围与非目标

### 1.1 覆盖（对应 PRD 6.7、7.1.9、10.10、场景 6、19.5 V1）

- 策略虚拟账户：基于用户自建 DSL 策略创建独立账户，持续记录模拟持仓/现金/收益/回撤。
- 每日推进：复用回测 step，按真实交易日更新虚拟账户净值与调仓建议。
- 调仓建议 + 信号原因 + 相关资讯依据（来自 news 包，可选）。
- 一键确认下单：调仓建议 → 风控决策卡 → 订单草稿（不自动下单）。
- 真实账户录入：用户标记是否已执行 / 录入真实成交。
- 偏离监控：真实账户 vs 虚拟账户多维偏离 + 补齐/接受/停止建议（场景 6）。
- 多账户并列（V1 单账户为主，接口为 V2 多账户预留）。

### 1.2 非目标（不要实现）

- 不自动下单、不对接真实券商执行 API（V3+ 才探索）。
- 不做投顾策略内容、不接入外部投顾系统（PRD 第 24 章红线）。
- 不做收益承诺、不替用户做最终决策。
- 不做 UI；只产出库 + CLI 演示。
- 不做 V2 多账户的跨账户对比分析（接口预留，逻辑不实现）。

---

## 2. 与 engine 的共享推进逻辑（关键架构）

### 2.1 task V0 — 在 engine 包抽出 `step()`（前置重构）

虚拟账户 = "回测，但只推进到今天，且每天可被外部观察和干预"。因此**回测和虚拟账户必须共用单日逻辑**。

要求 engine 暴露：
```typescript
// packages/engine/src/engine.ts 新增导出（从现有主循环抽取，不改变行为）
export interface DayStepInput {
  date: string;
  index: number;
  dataset: DataSet;
  state: PortfolioSnapshot;       // 当日开始时的组合
  strategy: StrategyFn;
  risk: RiskHook;
  config: BacktestConfig;
}
export interface DayStepOutput {
  intendedOrders: OrderIntent[];
  riskDecision: RiskDecision;
  fills: TradeRecord[];
  nextState: PortfolioSnapshot;   // 推进后组合（执行价按 config，回测 t+1 open）
  decisionCards: DecisionCard[];
  equityPoint: { date: string; equity: number; drawdown: number };
}
export function step(input: DayStepInput): DayStepOutput;
```
- 现有 `runBacktest` 改为循环调用 `step()`，**对相同输入产出与重构前完全一致的结果**（用既有回测测试做回归断言）。
- **验收**：engine 全部既有测试绿灯；新增一个测试断言"重构前后某策略回测 BacktestResult 深相等"（可在重构前先 snapshot 一份结果 JSON）。

### 2.2 虚拟账户对 step 的复用方式

虚拟账户每个交易日调用一次 `step()`，但与回测两点不同：
1. **执行时机**：虚拟账户"建议"在当日产生，**实际成交由用户确认后录入**，不像回测自动按 t+1 open 成交。因此虚拟账户用 `step()` 计算 `intendedOrders` 与 `riskDecision`（即调仓建议 + 决策卡），但 `nextState` 的应用走"建议态 → 用户确认 → 成交录入"流程（见第 5 节），而非自动 fills。
2. **可中断/可恢复**：每日状态持久化到 Store，可随时停止与续推。

---

## 3. 仓库结构（新增 packages/vaccount）

```
packages/vaccount/
├── src/
│   ├── types.ts          # VirtualAccount / Suggestion / OrderDraft / Deviation 等（task V1）
│   ├── store/
│   │   ├── interface.ts   # AccountStore 抽象（task V2）
│   │   └── memory.ts      # 内存实现，CI 用（task V2）
│   ├── account.ts        # 创建/查询/推进虚拟账户（task V3）
│   ├── advance.ts        # 每日推进：调用 engine.step → 产建议（task V4）
│   ├── draft.ts          # 调仓建议 → 风控 → 订单草稿（task V5）
│   ├── execution.ts      # 真实成交录入 + 标记已执行（task V6）
│   ├── deviation.ts      # 真实 vs 虚拟 偏离计算 + 建议（task V7）
│   ├── engine.ts         # VAccountEngine 门面（task V8）
│   └── index.ts
└── test/
```

---

## 4. 核心类型（task V1，最先实现）

```typescript
export interface VirtualAccount {
  id: string;
  name: string;
  strategyId: string;            // 用户自建策略 ID（DSL 来源）
  strategySource: 'self_built';  // PRD：唯一策略源，模板改造后也归 self_built
  createdAt: string;             // 创建日（交易日）
  initialCash: number;
  // 当前虚拟态
  state: PortfolioSnapshot;      // 复用 engine 类型
  equityCurve: { date: string; equity: number; drawdown: number }[];
  lastAdvancedDate: string;      // 已推进到的交易日
  status: 'active' | 'paused' | 'stopped';
  // 执行通道（MVP 固定）
  executionChannel: 'broker_confirm' | 'export';
}

// 某交易日的调仓建议（来自 advance）
export interface Suggestion {
  accountId: string;
  date: string;
  intendedOrders: OrderIntent[];      // 策略原始意图
  riskDecision: RiskDecision;          // 经风控（含改写/阻止）
  decisionCards: DecisionCard[];
  newsBasis?: NewsBasisRef[];          // 相关资讯/预期差依据（可选）
  status: 'pending' | 'confirmed' | 'skipped';
}
export interface NewsBasisRef {
  symbol: string;
  summary: string;                     // 来自 news 包的简述（已结构化，非新生成）
  expectationGap?: { direction: string; realizationRisk: string; tier: string };
}

// 订单草稿（一键确认下单的产物，绝不自动执行）
export interface OrderDraft {
  accountId: string;
  date: string;
  orders: {
    symbol: string;
    side: 'buy' | 'sell';
    qty: number;                       // 已按整手取整
    estPrice: number;                  // 价格估算（当日参考价）
    estCost: number;                   // 费用估算（佣金+滑点+印花税）
    weightBefore: number;
    weightAfter: number;
    reason: string;
  }[];
  passedRiskCheck: boolean;            // 必须 true 才允许导出/进券商确认
  blockedReasons?: string[];           // 若有被风控阻止的订单
}

// 真实成交录入
export interface RealFill {
  accountId: string;
  date: string;
  symbol: string;
  side: 'buy' | 'sell';
  qty: number;
  price: number;                       // 实际成交价
}

// 真实账户 vs 虚拟账户偏离（场景 6）
export interface Deviation {
  accountId: string;
  date: string;
  holdingOverlap: number;              // 持仓重合度 0–1
  weightDeviation: number;             // 单票权重偏离汇总（L1 距离）
  exposureDeviation: number;           // 总仓位偏离
  returnDeviation: number;             // 累计收益偏离
  drawdownDeviation: number;
  topContributors: { symbol: string; reason: string; magnitude: number }[];
  recommendation: 'aligned' | 'rebalance' | 'accept' | 'stop';
  rationale: string;
}
```


---

## 5. 模块详细设计

### 5.1 task V2 — 持久化抽象 `store/`

```typescript
export interface AccountStore {
  createAccount(a: VirtualAccount): Promise<void>;
  getAccount(id: string): Promise<VirtualAccount | null>;
  updateAccount(a: VirtualAccount): Promise<void>;
  listAccounts(): Promise<VirtualAccount[]>;
  saveSuggestion(s: Suggestion): Promise<void>;
  getSuggestion(accountId: string, date: string): Promise<Suggestion | null>;
  saveRealFills(fills: RealFill[]): Promise<void>;
  getRealState(accountId: string): Promise<PortfolioSnapshot | null>; // 由真实成交累积得出
}
```
- `memory.ts`：内存 Map 实现，CI 用。所有引擎逻辑只依赖 `AccountStore` 接口。
- **验收**：内存 Store 增删查改 + 重复创建报错。

### 5.2 task V3 — 账户生命周期 `account.ts`

- `createVirtualAccount({ name, strategyId, dsl, initialCash, asOf }, store)`：
  - 校验 strategySource 为 self_built（拒绝外部投顾来源——PRD 红线）。
  - 初始全现金，state = 空仓快照，lastAdvancedDate = asOf 前一交易日。
- `pause / resume / stop(accountId, store)`：状态机，stopped 不可再推进。
- **验收**：创建后初始净值=initialCash、空持仓；stopped 账户调用 advance 报错。

### 5.3 task V4 — 每日推进 `advance.ts`（复用 engine.step）

`advanceOneDay(accountId, date, deps): Promise<Suggestion>`：
1. 取账户、校验 date 是 lastAdvancedDate 的下一个交易日（不可跳日、不可重推；DECISION：允许补推连续多日的 `advanceTo(date)` 包装）。
2. 用账户的 DSL 编译出 strategy + risk（复用 dsl 包 compile + risk 包 RiskEngine）。
3. 构造 DayStepInput，调用 `engine.step()` 得到 intendedOrders + riskDecision + decisionCards。
4. **可选 news 注入**：若注入了 news 包的 expectationGap provider，附 `newsBasis`（来自结构化资讯，不新生成内容）。
5. 产出 `Suggestion(status='pending')`，存 Store。**不自动更新账户持仓**——持仓更新只发生在用户确认/录入后（见 V6）。
6. 但**虚拟净值的估值**要按当日行情更新（持仓市值随价格变动），与"是否调仓"无关。
- **关键区分**：估值（每日按价格重算市值）必做；调仓（改变持仓）需用户确认。
- **验收**：推进一日产出 pending 建议；账户持仓未变但市值随行情更新；连推两日状态连续。

### 5.4 task V5 — 订单草稿 `draft.ts`（一键确认下单，PRD 10.10.2）

`buildOrderDraft(suggestion, account, deps): OrderDraft`：
1. 取 riskDecision.approved（已经过风控改写/过滤的订单）。
2. 每个订单换算：qty（整手取整）、estPrice（当日参考价，如收盘或最新）、estCost（佣金+滑点+印花税，复用 engine 成本模型）、weightBefore/After。
3. `passedRiskCheck = riskDecision.level !== 'block'`；被 block 的订单进 blockedReasons。
4. **强制**：passedRiskCheck=false 时不产出可执行草稿，只返回 blockedReasons（对应 PRD 7.1.11"强制通过交易前风险检查"）。
5. 产物供"导出"或"进券商交易确认页"——本模块到此为止，**不执行**。
- **验收**：正常建议产出含费用估算的草稿；含 block 的建议 passedRiskCheck=false 且列出原因。

### 5.5 task V6 — 真实成交录入 `execution.ts`

`recordRealFills(accountId, fills, store)`：
- 累积真实成交得出"真实账户状态"（用 engine portfolio 状态机重放）。
- 把对应 Suggestion 标记 confirmed（用户已执行）或允许 skip（用户选择不跟）。
- **同时**：用户确认后，按确认的订单更新**虚拟账户**持仓（虚拟账户跟策略走，确认即同步；若用户 skip，则虚拟账户仍按策略建议推进，从而与真实账户产生偏离——这正是偏离监控的来源）。
- **DECISION 注明**：虚拟账户始终代表"完全按策略执行"的影子；真实账户代表用户实际操作。两者独立累积，偏离 = 二者差异。
- **验收**：录入真实成交后真实态更新；skip 建议后虚拟态仍按策略走，二者出现偏离。

### 5.6 task V7 — 偏离监控 `deviation.ts`（场景 6 核心）

`computeDeviation(accountId, date, deps): Deviation`，纯函数（输入虚拟态 + 真实态 + 行情）：
- `holdingOverlap`：两边持仓标的交集权重的重合度。
- `weightDeviation`：Σ|w_virtual - w_real|（单票权重 L1 距离）。
- `exposureDeviation`：|总仓位_virtual - 总仓位_real|。
- `returnDeviation` / `drawdownDeviation`：累计收益/回撤差。
- `topContributors`：贡献偏离最大的标的 + 原因（未买入/超配/未卖出）。
- **recommendation 规则**（PRD 场景 6）：
  - 偏离小（weightDeviation < 阈值）→ `aligned`。
  - 中等且来自少数标的 → `rebalance`（可一键生成补齐调仓草稿）。
  - 用户已选择接受 → `accept`（记录原因）。
  - 偏离过大（如 returnDeviation 超阈值，真实已不能代表策略）→ `stop`（建议停止跟踪或重建）。
- `rebalance` 时可调 V5 生成"补齐调仓"订单草稿。
- **验收**：构造"两只未买入、一只超配、偏离 35%"场景 → recommendation 命中 rebalance/stop，topContributors 正确列出。

### 5.7 task V8 — 门面 `engine.ts`

`VAccountEngine`：组合上述能力，对外提供干净 API：
```typescript
class VAccountEngine {
  constructor(deps: { store: AccountStore; dataset: DataSet; newsProvider?; riskConfig? });
  create(opts): Promise<VirtualAccount>;
  advanceTo(accountId, date): Promise<Suggestion[]>;   // 连续推进到 date
  getDraft(accountId, date): Promise<OrderDraft>;
  confirm(accountId, date, fills: RealFill[]): Promise<void>;
  skip(accountId, date): Promise<void>;
  deviation(accountId, date): Promise<Deviation>;
  summary(accountId): Promise<{ account; metrics; latestDeviation }>;
}
```
- **验收（端到端）**：create → advanceTo(推进20日) → getDraft → confirm 部分 + skip 部分 → deviation 出现非零偏离 → summary 返回完整状态。两次同输入运行结果一致。

---

## 6. E2E 演示（task V9）

`examples/vaccount-demo.ts`（内存 Store + 合成行情，离线可复现）：
```
基于 examples/strategies/momentum.json 创建虚拟账户
  → advanceTo 推进 ~20 交易日
  → 打印某调仓日的 Suggestion（建议 + 决策卡 + 资讯依据）
  → getDraft 产出订单草稿（含费用估算）
  → confirm 一部分、skip 一部分真实成交
  → deviation 计算并打印偏离 + recommendation
  → summary 输出账户 metrics
```
- **验收**：`bun run examples/vaccount-demo.ts` 绿灯、可复现；偏离非零；含 block 时草稿被正确拦截。

---

## 7. 测试策略

| 层级 | 要求 |
|---|---|
| step 重构回归 | 重构前后回测结果深相等（最高优先级） |
| Store | 内存 Store 增删查改 + 异常 |
| 生命周期 | 创建/暂停/停止状态机；拒绝外部策略源 |
| 推进 | 复用 step；估值每日更新；调仓需确认；不可跳日/重推 |
| 草稿 | 费用估算正确；block 强制拦截 |
| 录入 | 真实态累积；skip 产生偏离 |
| 偏离 | 各指标对拍；recommendation 阈值；topContributors |
| 确定性 | 同输入端到端结果深相等 |

`bun test`，覆盖率 ≥ 85%。

---

## 8. 关键陷阱清单

1. **不要复制回测循环**：必须复用 engine.step；V0 重构是前提，且要有回归测试证明回测行为不变。
2. **估值 vs 调仓分离**：虚拟净值每日按行情更新（估值）；持仓改变只在用户确认后（调仓）。混淆二者会导致偏离计算错误。
3. **绝不自动下单**：本模块终点是 OrderDraft；passedRiskCheck=false 必须拦截。
4. **虚拟账户是"完全跟策略"的影子**：用户 skip 时虚拟态仍按策略推进，否则偏离监控失去意义。
5. **拒绝外部策略源**：strategySource 非 self_built 一律拒绝创建（PRD 第 24 章红线）。
6. **防前视/不可跳日**：推进严格按交易日序列，每日只用 ≤当日数据。
7. **整手取整 + 费用口径**：与回测 broker 口径一致，避免虚拟与回测结果不可比。
8. **排序稳定**：topContributors、持仓遍历用 symbol 字母序 tiebreaker。

---

## 9. 与其他模块衔接（已就位）

- **engine**：V0 抽出的 `step()` 同时服务回测与虚拟账户，单一事实来源。
- **risk**：advance 内用 RiskEngine 产决策卡；draft 强制风控；偏离 rebalance 复用草稿链路。
- **news**：advanceOneDay 可选注入 expectationGap provider → Suggestion.newsBasis。无 news 包也能运行（provider 可空）。

---

## 10. 任务清单与里程碑（按序执行）

### Milestone 1：基础设施 + 共享推进
- [ ] **V0** engine 重构出 `step()` + 回测回归测试（重构前后深相等）。**最高优先，先做。**
- [ ] **V1** types.ts 全部类型。
- [ ] **V2** store interface + memory + 测试。
- [ ] **V3** account.ts 生命周期 + 拒绝外部策略源测试。
- **里程碑验收**：engine 全绿（含回归）；可创建空仓虚拟账户。进度总结。

### Milestone 2：推进 + 草稿 + 录入
- [ ] **V4** advance.ts 复用 step + 估值/调仓分离测试。
- [ ] **V5** draft.ts 订单草稿 + block 拦截测试。
- [ ] **V6** execution.ts 真实成交录入 + skip 产生偏离测试。
- **里程碑验收**：推进→建议→草稿→录入链路通；skip 后虚拟/真实分叉。进度总结。

### Milestone 3：偏离 + 门面 + E2E
- [ ] **V7** deviation.ts 偏离计算 + recommendation + 场景6验收。
- [ ] **V8** engine.ts VAccountEngine 门面。
- [ ] **V9** examples/vaccount-demo.ts 端到端 + 可复现。
- [ ] README：虚拟账户用法、估值/调仓边界、不自动下单声明、与回测共享 step 说明。
- **里程碑验收**：`bun run examples/vaccount-demo.ts` 绿灯可复现；覆盖率 ≥85%；typecheck 无错。最终总结。

---

## 11. 期望产物示例（供 V7 对照，PRD 场景 6）

虚拟账户"低估值红利策略"运行 30 天，真实账户偏离 35%（两只未买入、一只超配）：
```json
{
  "accountId": "va_001",
  "date": "2025-07-15",
  "holdingOverlap": 0.62,
  "weightDeviation": 0.41,
  "exposureDeviation": 0.08,
  "returnDeviation": -0.035,
  "drawdownDeviation": 0.012,
  "topContributors": [
    { "symbol": "601398", "reason": "策略已建仓，真实账户未买入", "magnitude": 0.18 },
    { "symbol": "600036", "reason": "策略已建仓，真实账户未买入", "magnitude": 0.15 },
    { "symbol": "600900", "reason": "真实账户超配", "magnitude": 0.08 }
  ],
  "recommendation": "rebalance",
  "rationale": "当前真实账户收益已不能代表策略收益，偏离主要来自两只未买入、一只超配。可一键生成补齐调仓订单草稿，或选择接受偏离并记录原因；若偏离持续扩大，建议停止跟踪并重建虚拟账户。"
}
```

---

## 12. 后续扩展预留（不在本规格实现）

- **V2 多账户**：listAccounts 已在 Store；跨账户收益对比/统一偏离面板为 Beta 阶段。
- **V3 执行链路增强**：OrderDraft → 券商交易确认 API；真实持仓自动同步（需授权）。本模块 OrderDraft 结构已为对接预留。
- **V4 生态合作**：与外部执行通道（如易淘金）在订单确认链路的合作探索——仅执行确认，不引入投顾内容（PRD 第 24 章）。OrderDraft + executionChannel 字段已预留。

---

_文档结束。执行代理请从 Milestone 1 的 V0（engine 抽 step 重构）开始，逐 task 推进，保持每步绿灯。核心边界：虚拟账户是完全跟策略的影子；估值每日更新、调仓需用户确认；终点是订单草稿，绝不自动下单。_
