# ReQuant 阶段0 · 回测引擎核心 — 实施规格（codex 动工文档）

> 本文档是 ReQuant 阶段0「引擎地基」的可动工规格，对应总装文档 §3.2 阶段0。
> 目标：交付一个纯 TypeScript、前后端通用的回测引擎，能把一个结构化策略对象（DSL）变成可信的回测结果。
> 读者：coding agent。请先通读全文建立全局认知，再按 §9 的实现顺序逐步交付。
> **可信度是第一目标，性能不是。** 日频数据量极小（几百标的 × 千余天 = 毫秒级），不要为性能牺牲正确性。

---

## 0. 范围与非目标

**本规格覆盖：**
- 数据层结构（行情、复权、股票池元信息）
- 回测主循环与 `step()`（总装文档 D0 要求抽出的核心）
- 交易成本模型
- 绩效指标计算
- 策略 DSL 的最小 schema 与执行
- 基础因子库（按需生长的第一批）

**明确非目标（后续阶段，本规格不实现）：**
- 风控引擎（阶段1）、预期差（阶段2）、对话编排（阶段3）、虚拟账户（阶段4）
- 自然语言 → DSL 的 LLM 翻译（本阶段 DSL 由调用方手工构造对象传入；NL 入口在阶段3）
- 任何 UI / 网页壳（阶段A）
- 择时类策略（第二批，见 §6.4），本阶段先做**截面选股类**

**但要预留接口**（不实现，只留扩展点）：
- `RiskHook`：在下单前的钩子（阶段1 实现），见 §3.4
- `StrategyContext` 命名空间扩展（阶段2 注入预期差），见 §3.3

---

## 1. 技术约束

- 语言：TypeScript，严格模式（`strict: true`）。
- 运行时：Bun。
- 包结构：`packages/engine`（monorepo 中的一个纯逻辑包，无任何浏览器/Node 专属 API，前后端通用）。
- 零外部重依赖：日期处理可用轻量库，数值计算手写即可（不引入 pandas 类库）。
- 所有公开 API 必须有类型定义和 JSDoc。
- 测试：每个核心模块配单元测试（Bun test），关键正确性断言见各节「验收」。

---

## 2. 数据层

### 2.1 核心数据结构

```typescript
/** 单条日频行情（已含复权信息，但价格存原始价，复权因子单列） */
interface DailyBar {
  date: string;        // 'YYYY-MM-DD'，交易日
  code: string;        // 标的代码，如 '000001.SZ'
  open: number;        // 原始开盘价（未复权）
  high: number;
  low: number;
  close: number;
  volume: number;      // 成交量（股）
  amount: number;      // 成交额（元）
  adjFactor: number;   // 前复权因子（见 2.2）
  isPaused: boolean;   // 当日是否停牌（停牌日无法成交）
  isLimitUp: boolean;  // 当日是否一字涨停（无法买入）
  isLimitDown: boolean;// 当日是否一字跌停（无法卖出）
}

/** 标的元信息（用于股票池过滤、防幸存者偏差） */
interface SecurityMeta {
  code: string;
  name: string;
  listDate: string;        // 上市日
  delistDate: string | null; // 退市日，未退市为 null
  isST: boolean;           // 当前是否 ST/*ST（注意：ST 状态随时间变化，见 2.3）
}
```

### 2.2 复权处理（命门之一，必须做对）

- 引擎内部**一律使用前复权价格**计算收益与信号。前复权价 = 原始价 × adjFactor。
- 提供工具函数 `getAdjustedClose(bar): number` 等，禁止业务代码直接用原始 `close` 算收益。
- 验收：构造一个含分红/送股的标的，复权后的日收益序列应连续、无因分红产生的虚假跳空。

### 2.3 幸存者偏差（命门之二，必须做对）

- 股票池在任意回测日 T，必须包含**那一天真实存在且可交易的标的**，包括后来退市的股票。
- 禁止用"当前仍上市的股票列表"回溯整个历史。
- `SecurityMeta.delistDate` 与 `isST` 等状态**理想情况应是时点状态**。MVP 阶段若数据源只给当前快照，必须在文档和输出中**显式标注该回测存在幸存者偏差风险**（不要静默忽略）。
- 验收：股票池构造函数在日期 T 返回的列表中，必须能出现一只在 T 之后退市的标的。

### 2.4 数据访问接口（抽象，便于换源）

```typescript
interface MarketDataSource {
  /** 返回指定日期范围、指定标的的日频行情 */
  getBars(codes: string[], start: string, end: string): Promise<DailyBar[]>;
  /** 返回某交易日的全市场可交易标的元信息 */
  getUniverse(date: string): Promise<SecurityMeta[]>;
  /** 交易日历 */
  getTradingDays(start: string, end: string): Promise<string[]>;
}
```

- A 阶段实现：从本地导入的数据（AkShare 导出的 CSV/JSON）读取。
- B 阶段实现：Tushare/内部源。引擎不关心具体实现，只依赖此接口。

---

## 3. 回测引擎核心

### 3.1 总体流程

```
对每个调仓日：
  1. 用截至 T 日收盘的数据计算策略信号 → 目标持仓（targetWeights）
对每个交易日 T：
  2. 用 T+1 开盘价执行上一日生成的订单（关键：信号 T 日生成，T+1 成交）
  3. 扣除交易成本
  4. 按 T 日收盘价对持仓估值，更新净值
  5. 记录当日快照（净值、持仓、现金、当日交易）
```

### 3.2 防前视偏差（命门之三，必须做对）

- **T 日收盘后才能知道的信息（含 T 日收盘价、T 日因子值），只能用于生成 T+1 及以后的成交。**
- 默认成交价 = T+1 开盘价（可由 DSL 配置为收盘价，但默认开盘价更保守）。
- 验收：写一个"用未来收益排序选股"的故意作弊策略，引擎应**无法**实现它（信号函数拿不到未来数据），以此证明数据流向单向。

### 3.3 step() —— 单步推进（总装文档 D0 要求抽出）

把"推进一个交易日"抽成独立纯函数，**因为虚拟账户（阶段4）要复用同一个 step**。

```typescript
interface PortfolioState {
  date: string;
  cash: number;
  positions: Map<string, number>; // code -> 持股数量
  nav: number;                    // 当日净值
}

interface StepInput {
  prevState: PortfolioState;
  today: string;
  bars: Map<string, DailyBar>;    // 当日全部相关标的行情
  pendingOrders: Order[];         // 上一日生成、今日待执行的订单
  costModel: CostModel;
  ctx: StrategyContext;           // 富上下文，预留扩展（见下）
}

interface StepOutput {
  state: PortfolioState;
  fills: Fill[];                  // 当日成交明细
  rejectedOrders: Order[];        // 因停牌/涨跌停无法成交的订单
}

/** 推进一个交易日。纯函数，无副作用。 */
function step(input: StepInput): StepOutput;
```

```typescript
/** 策略上下文：预留命名空间扩展点。本阶段只用 market。 */
interface StrategyContext {
  market: { /* 当前可见的行情视图 */ };
  // expectationGap?: ...  // 阶段2 由 news 包注入，本阶段不存在
}
```

### 3.4 RiskHook（只预留，不实现）

在 step() 生成订单后、执行前留一个钩子。本阶段传入一个"放行所有订单"的默认实现。

```typescript
interface RiskHook {
  /** 阶段1 实现真正的风控裁决；本阶段默认放行 */
  check(orders: Order[], state: PortfolioState, ctx: StrategyContext): Order[];
}
const passThroughRiskHook: RiskHook = { check: (orders) => orders };
```

### 3.5 成交规则（A 股特性）

- 停牌（`isPaused`）的标的当日无法买入也无法卖出 → 订单进 `rejectedOrders`。
- 一字涨停（`isLimitUp`）无法买入；一字跌停（`isLimitDown`）无法卖出 → 进 `rejectedOrders`。
- MVP 简化：被拒订单不自动顺延，记录后丢弃，但必须在结果里可见（影响调仓完整性，需如实反映）。

---

## 4. 交易成本模型（命门之四，不可省略）

```typescript
interface CostModel {
  commissionRate: number;   // 佣金率，双边，默认 0.0003（万三），有最低 5 元
  minCommission: number;    // 最低佣金，默认 5 元
  stampDutyRate: number;    // 印花税，仅卖出单边，默认 0.001（千一，按现行政策）
  slippageRate: number;     // 滑点，默认 0.001，对成交价不利方向偏移
}
```

- 买入成本 = 成交额 × commissionRate（不低于 minCommission）+ 滑点。
- 卖出成本 = 成交额 × (commissionRate + stampDutyRate) + 滑点，佣金不低于 minCommission。
- 滑点实现：买入用 成交价×(1+slippage)，卖出用 成交价×(1−slippage)。
- **不计入冲击成本**，但必须在输出/文档中点明这一简化（高换手/微盘策略受影响大）。
- 验收：一个高频调仓策略，计成本与不计成本的年化收益应有显著差距；成本为 0 时净值与手工计算一致。

---

## 5. 绩效指标（全部从同一份净值序列推导）

```typescript
interface BacktestResult {
  navSeries: { date: string; nav: number }[]; // 净值曲线，唯一真源
  metrics: {
    totalReturn: number;       // 总收益率
    annualReturn: number;      // 年化收益率
    maxDrawdown: number;       // 最大回撤（负数）
    annualVolatility: number;  // 年化波动率
    sharpe: number;            // 夏普（注明无风险利率假设，默认 0）
    calmar: number;            // 年化 / |最大回撤|
    winRate: number;           // 盈利交易日占比
  };
  benchmark?: { date: string; value: number }[]; // 基准曲线（如沪深300）
  excessAnnual?: number;       // 相对基准年化超额
  trades: Fill[];              // 全部成交，用于换手/交易次数统计
  warnings: string[];          // 关键警示：幸存者偏差、未计冲击成本等
}
```

- **铁律：所有指标必须由 `navSeries` 推导，不得各自独立计算**，保证内部一致。
- 无风险利率默认 0，但 sharpe 字段须在文档注明假设。
- `warnings` 数组要诚实填入本次回测的已知局限（对应总装文档"逻辑上要警惕的问题"）。
- 验收：手工构造一段已知净值，逐项指标与手算结果一致（写死断言）。

---

## 6. 策略 DSL（最小 schema）

### 6.1 设计原则

- **DSL = 一个结构化对象，不是新语法。** 本阶段调用方手工构造此对象；阶段3 的 LLM 负责把自然语言翻译成它。
- 本阶段只支持**截面选股类**策略（见 §0 非目标）。

### 6.2 Schema

```typescript
interface StrategyDSL {
  universe: UniverseSpec;       // 选股范围与池子过滤
  filters: FilterRule[];        // 硬性筛选（剔除 ST、停牌、涨跌停等）
  factors: FactorRule[];        // 排序因子（含方向与权重）
  selectCount: number;          // 选股数量
  weighting: 'equal' | 'mktcap';// 等权 / 市值加权
  rebalance: { type: 'tradingDays'; everyNDays: number }; // 调仓频率
  execPrice: 'open' | 'close';  // 成交价口径，默认 open
}

interface FilterRule {
  type: 'excludeST' | 'excludePaused' | 'excludeLimit' | 'minListDays';
  param?: number; // 如 minListDays 的 N
}

interface FactorRule {
  name: string;                 // 见 §7 因子库
  direction: 'asc' | 'desc';    // asc=值越小越优先（如市值选小），desc=越大越优先
  weight: number;               // 多因子加权权重，和不强制为 1，内部归一化
}
```

### 6.3 执行语义

调仓日 T：取 universe → 应用 filters → 对每个 factor 计算截面排名 → 按 weight 加权综合排名 → 取前 `selectCount` 只 → 按 weighting 分配 → 生成相对上期持仓的调仓订单（差额买卖）→ T+1 成交。

### 6.4 第二批（本阶段不做，留 schema 扩展位）

择时类（单标的进出场，如均线穿越）。预留 `signalRules` 字段位但不实现，避免后期破坏性改 schema。

### 6.5 验收用例（必须能跑通）

1. **微盘股**：universe=全A，filters=[excludeST, excludePaused, excludeLimit]，factors=[{name:'mktcap', direction:'asc'}]，selectCount=20，weighting=equal，rebalance=每月最后交易日（用 everyNDays 近似或单独支持月末，见 §8 缺口）。
2. **低 PE**：factors=[{name:'pe_ttm', direction:'asc'}]，加价格过滤。
3. 两个用例都应产出完整 `BacktestResult`，且 `warnings` 非空（至少含幸存者偏差提示，若数据是快照）。

---

## 7. 基础因子库（第一批，按需生长）

> 原则：策略需要才实现，不追求完备。第一批覆盖最常见策略。

| 因子名 | 含义 | 方向常用 | 数据来源 | 时点对齐要求 |
|---|---|---|---|---|
| `mktcap` | 总市值 | asc（选小）| 行情×股本 | 当日 |
| `pe_ttm` | 滚动市盈率 | asc | 财务 | **按财报披露日对齐，非报告期** |
| `pb` | 市净率 | asc | 财务 | 同上 |
| `roe` | 净资产收益率 | desc | 财务 | 同上 |
| `momentum` | 过去 N 日收益 | desc | 行情（前复权）| 截至 T 日 |
| `volatility` | 过去 N 日波动率 | asc | 行情（前复权）| 截至 T 日 |

**因子库铁律：**
- 因子值唯一真源，禁止编造库外公式。
- **财务因子必须按可获得时点对齐**（财报披露日），否则构成前视偏差（命门）。
- 每个因子是纯函数：`(code, date, dataView) => number | null`，数据不足返回 null，该标的当期排除。
- 因子接口统一，新增因子不改引擎。

```typescript
interface Factor {
  name: string;
  compute(code: string, date: string, view: DataView): number | null;
}
```

---

## 8. 已知缺口 / 需你确认的点

1. **月末调仓**：§6.5 用例1 要"每月最后交易日"，但 §6.2 schema 只有 `everyNDays`。建议本阶段为 rebalance 增加 `'monthEnd'` 类型支持，请确认是否本阶段做（推荐做，否则微盘股经典用例跑不准）。
2. **股票池时点状态**：ST/退市状态是否有历史时点数据？若只有当前快照，幸存者偏差不可完全消除，需在 warnings 显式声明（已在 §2.3 处理）。
3. **基准数据**：绩效对比需要基准（如沪深300）净值序列，数据源是否同口径提供？
4. **数据源**：A 阶段确认用 AkShare 导出静态数据起步？

---

## 9. 推荐实现顺序（交付里程碑）

```
M1 数据层：DailyBar/SecurityMeta 类型 + MarketDataSource 接口 + 复权工具 + 股票池构造（含退市股）
   验收：能加载一段真实数据，复权收益连续，股票池在历史日含已退市标的。

M2 成本模型 + 绩效指标：CostModel + 从 navSeries 推导全部 metrics
   验收：手工净值的指标断言全部通过；成本为0时与手算一致。

M3 step() 单步推进：纯函数，T+1 成交，A股成交规则，RiskHook 占位放行
   验收：单日推进结果可复现；停牌/涨跌停订单进 rejected。

M4 主循环：串联 step()，跑完整区间出 BacktestResult
   验收：作弊策略（用未来数据）无法实现，证明数据单向。

M5 DSL + 因子库：StrategyDSL 解析执行 + 第一批6因子 + §6.5 两个用例跑通
   验收：微盘股、低PE用例产出完整结果，warnings 诚实非空。
```

完成 M1–M5 = 阶段0 交付：**能把一个结构化策略对象变成可信回测报告的纯 TS 引擎包**，前后端通用，为阶段1（风控）/阶段3（NL→DSL）/阶段A（网页壳）就位。

---

## 10. 验收总纲（可信度优先）

整个阶段0 的最终验收，是这四个"命门"全部成立：
1. **复权**：收益用前复权价，无分红虚假跳空。
2. **幸存者偏差**：历史股票池含退市股，或在 warnings 显式声明局限。
3. **前视偏差**：T 日信息只能 T+1 成交，作弊策略无法实现。
4. **交易成本**：佣金+印花税+滑点计入，高换手策略受影响可见。

四条任意一条不成立，回测结果即不可信，本阶段不算完成。性能、因子丰富度、DSL 表达力都可后补，**可信度不可妥协**。

_文档结束。建议 codex 先读本文与总装文档 §3，再按 §9 顺序逐里程碑实现。_
