# ReQuant 睿宽 · 资讯与预期差引擎实施规格（Codex 执行版）

> 本文档面向自主编码代理（Codex / coding agent）长时间执行。  
> 目标：实现 ReQuant 的**护城河模块——个股资讯结构化与预期差分析引擎**（`packages/news`）。  
> 技术栈：**Bun + TypeScript**。  
> **前置依赖**：复用 `packages/engine`（行情、series、calendar、回测）与 `packages/risk`（RiskContext 已预留 `expectationGap?` 字段）。本模块产出的信号将注入回测 StrategyContext 与风控 RiskContext。

---

## 0. 给执行代理的元指令（务必先读）

1. **严格按第 10 节任务清单顺序执行**。每个 task = 实现 + 测试 + `bun test` 绿灯 + 自检验收 → 再下一个。不要一次写完再测。
2. **数据源全部走抽象接口 + 依赖注入**。引擎主体**绝不**直接调用任何真实接口。真实接入只存在于 adapter 层。CI 必须能在**无网络、无真实数据**下全绿（用 MockSource）。
3. **广发资讯适配器（`GFNewsAdapter`）写成占位**：实现接口签名、写清 `// TODO: 对接广发实际字段`、给出基于通用券商字段的合理默认映射，但**不发起真实网络请求**。它有自己的契约测试（用本地 fixture），不进 CI 的网络依赖。
4. **核心架构铁律**：**结构化数值字段驱动信号（可复现、可回测）；LLM 只做正文摘要与解释，绝不批量生成历史信号**。对应 PRD 10.9 设计原则与 16.2。违反此条的实现即为错误。
5. **类型优先、纯函数优先、确定性**。预期差计算、分组、事件回测必须是纯函数；相同输入产出相同输出；排序显式 tiebreaker。
6. **防前视偏差**：任何"截至某日"的预期/价格计算不得使用该日之后的数据。事件回测对齐窗口必须严格。
7. **遇歧义**：优先"可测试 + 可复现 + 保守"，用 `// DECISION:` 注释选择。不停下等人。
8. 每个 milestone 输出进度总结。

**整体完成定义（DoD）：**
- `bun test` 全绿，本模块覆盖率 ≥ 85%。
- `bun run typecheck` 无错。
- 能用 MockSource 跑通：资讯 → 结构化 → 预期差 → 信号 → 注入回测/风控 → 事件回测报告，全程离线、可复现。
- `GFNewsAdapter` 有占位实现 + fixture 契约测试 + 清晰 TODO 标注待补字段。

---

## 1. 模块范围与非目标

### 1.1 覆盖（对应 PRD 6.6、10.9、13.3）

- 资讯接入抽象层（NewsSource / ExpectationSource / FinancialsSource）+ 广发占位适配器 + Mock 源。
- 资讯结构化（事件类型、关联标的、方向、重要性、情绪、时效）。
- 预期差分析器（实际值 vs 一致预期；事件前涨幅"预期热度"；预期兑现风险分级），含三档数据降级 L1/L2/L3。
- 预期差信号产出，注入回测 StrategyContext 与风控 RiskContext（`expectationGap`）。
- 事件回测（按预期差分组统计披露后 N 日表现，控制"披露前涨幅"变量）。
- LLM 解释层（摘要正文、解读预期差背景），严格隔离、不产信号。

### 1.2 非目标（不要实现）

- 不爬取/逆向任何真实接口（广发适配器仅占位）。
- 不做全量新闻语义回测、不用 LLM 批量处理历史资讯生成标签（PRD 10.9.5 明令禁止）。
- 不做舆情因子自动交易。
- 不做 UI。
- 不做实时推送/流式接入（MVP 拉取式；流式留接口不实现）。

---

## 2. 三档数据降级模型（核心务实设计）

"预期"来源按可得性分三档，引擎对每个标的**自动选最高可得档**并标注 `tier`：

| 档 | 预期来源 | 数据依赖 | MVP 必做 |
|---|---|---|---|
| **L3** | 分析师一致预期（中位数/均值） | 一致预期数据源（贵司内部数仓，经 ExpectationSource 提供） | 接口实现，数据由 adapter 提供 |
| **L2** | 公司业绩预告区间 / 去年同期 / 环比趋势 | 结构化财报 + 业绩预告（FinancialsSource） | 是 |
| **L1** | 价格隐含预期（事件前 N 日涨幅、相对行业涨幅） | **仅自有行情**（engine 包） | 是（零依赖兜底） |

- **L1 永远可算**（只要有行情），是兜底；L2/L3 数据缺失时降级到更低档。
- `tier` 与 `confidence` 必须出现在每个预期差结果里，供决策卡与解释层使用。
- **验收要求**：在只有行情、无财报无一致预期的条件下，引擎仍能对所有标的产出 L1 预期差结果（不报错、不返回空）。

---

## 3. 仓库结构（新增 packages/news）

```
packages/news/
├── src/
│   ├── types.ts            # RawNewsItem / StructuredNews / ExpectationGap 等（task N1）
│   ├── sources/
│   │   ├── interfaces.ts    # NewsSource / ExpectationSource / FinancialsSource（task N2）
│   │   ├── mock.ts          # MockSource：内存 fixture，CI 用（task N2）
│   │   └── gf-adapter.ts    # 广发占位适配器 + TODO（task N9）
│   ├── structure.ts        # RawNewsItem → StructuredNews（规则驱动）（task N3）
│   ├── expectation/
│   │   ├── priceImplied.ts  # L1 价格隐含预期（task N4）
│   │   ├── historical.ts    # L2 历史同期/业绩预告（task N5）
│   │   ├── consensus.ts     # L3 一致预期（task N6）
│   │   └── analyzer.ts      # 预期差分析器：选档 + 计算 + 风险分级（task N7）
│   ├── signals.ts          # 预期差 → 回测/风控可用信号（task N8）
│   ├── eventBacktest.ts    # 事件回测：分组统计（task N10）
│   ├── explain.ts          # LLM 解释层（依赖注入 client，隔离）（task N11）
│   └── index.ts
└── test/
    └── fixtures/           # 资讯/财报/一致预期 本地样例（含 gf-adapter 契约测试用）
```

---

## 4. 核心类型（task N1，最先实现）

```typescript
// ---- 原始资讯（adapter 产出，对照券商资讯页通用字段）----
export interface RawNewsItem {
  id: string;
  title: string;
  publishTime: string;          // ISO 'YYYY-MM-DDTHH:mm:ssZ'
  type: NewsType;
  symbols: string[];            // 关联股票/标的代码
  source: string;               // 来源（券商/机构/交易所）
  body?: string;                // 正文（LLM 摘要用，不产信号）
  // 可选结构化字段（adapter 能给就给）
  ratingChange?: 'up' | 'down' | 'maintain';
  targetPrice?: number;
  // 财报/预告类附带的数值（若 adapter 提供）
  reported?: ReportedFinancials;
  raw?: unknown;                // adapter 原始负载，便于排查
}

export type NewsType =
  | 'announcement'   // 公告（回购/减持/增持/并购/停复牌/问询）
  | 'earnings'       // 财报
  | 'guidance'       // 业绩预告
  | 'report'         // 研报/机构观点
  | 'rating'         // 评级变化
  | 'policy'         // 政策/行业
  | 'abnormal'       // 异动/龙虎榜/资金流
  | 'sentiment';     // 舆情/新闻

export interface ReportedFinancials {
  period: string;               // 报告期 'YYYYQn' 或 'YYYY'
  revenue?: number;
  netProfit?: number;
  eps?: number;
  // 同比/环比（若直接提供）
  yoyNetProfit?: number;
}

// ---- 结构化资讯（structure.ts 产出，规则驱动）----
export interface StructuredNews {
  raw: RawNewsItem;
  eventType: NewsType;
  symbols: string[];
  direction: 'positive' | 'negative' | 'neutral' | 'uncertain';
  importance: number;           // 0–1，规则打分
  sentiment: number;            // -1–1，规则/词典，非 LLM
  freshness: number;            // 0–1，越新越高
  triggersRiskRule?: string[];  // 命中的风控规则 id（如减持→过滤）
  eligibleForEventBacktest: boolean;
}

// ---- 预期差结果（analyzer 产出）----
export interface ExpectationGap {
  symbol: string;
  asOf: string;                 // 计算基准日（披露日）
  metric: 'revenue' | 'netProfit' | 'eps' | 'priceImplied';
  actual?: number;              // 实际值（L2/L3）
  expected?: number;            // 预期值
  gapAbs?: number;              // 实际 - 预期
  gapRel?: number;              // (实际 - 预期)/|预期|
  direction: 'bigBeat' | 'beat' | 'inline' | 'miss' | 'bigMiss';
  preRunup: number;             // 事件前 N 日涨幅（预期热度代理）
  preRunupRelative?: number;    // 相对行业/基准的超额涨幅
  realizationRisk: 'high' | 'medium' | 'low'; // 预期兑现风险
  tier: 'L1' | 'L2' | 'L3';
  confidence: number;           // 0–1
  explanation?: string;         // LLM 填，可空
}
```


---

## 5. 数据接入层（task N2 / N9）

### 5.1 抽象接口 `sources/interfaces.ts`（task N2）

```typescript
export interface NewsSource {
  // 拉取某时间窗内、可选限定标的的资讯。拉取式，分页由实现内部处理。
  fetchNews(opts: { from: string; to: string; symbols?: string[] }): Promise<RawNewsItem[]>;
}
export interface FinancialsSource {
  // 某标的某报告期的实际财报 + 业绩预告区间（L2 用）
  getReported(symbol: string, period: string): Promise<ReportedFinancials | null>;
  getGuidance(symbol: string, period: string):
    Promise<{ low?: number; high?: number; metric: 'netProfit'|'revenue' } | null>;
  getYearAgo(symbol: string, period: string): Promise<ReportedFinancials | null>;
}
export interface ExpectationSource {
  // 分析师一致预期（L3）。无则返回 null → 引擎降级。
  getConsensus(symbol: string, metric: 'revenue'|'netProfit'|'eps', asOf: string):
    Promise<{ value: number; analystCount: number } | null>;
}
```

**所有引擎逻辑只依赖这三个接口，不依赖任何具体实现。**

### 5.2 MockSource `sources/mock.ts`（task N2，CI 核心）

内存实现，从 `test/fixtures/*.json` 加载确定性样例：覆盖大幅超预期、低于预期且事件前大涨、无一致预期（仅 L1）、减持公告（触发风控）等场景。供所有引擎测试与 E2E 使用，**保证离线可复现**。

### 5.3 广发占位适配器 `sources/gf-adapter.ts`（task N9）

```typescript
// TODO: 对接广发资讯实际接口。当前为占位：
//   - 字段映射基于券商资讯页通用结构，待拿到真实返回 JSON 后核对/修正。
//   - 不在 CI 发起真实网络请求；契约测试用 test/fixtures/gf-sample.json。
export class GFNewsAdapter implements NewsSource {
  constructor(private deps: { httpGet?: (url: string) => Promise<unknown> }) {}
  async fetchNews(opts): Promise<RawNewsItem[]> {
    // TODO: 实际请求广发内部资讯 API（经 deps.httpGet 注入，便于测试替换）
    // 当前：若未注入 httpGet，抛出明确错误提示"广发适配器尚未配置数据通道"
    // 字段映射函数 mapGFItem(raw): RawNewsItem 必须实现并对 fixture 测试通过
  }
}
export function mapGFItem(raw: unknown): RawNewsItem { /* 字段映射，含 TODO 标注 */ }
```

要求：
- `mapGFItem` 是纯函数，把"假定的广发字段"映射到 `RawNewsItem`，对 `test/fixtures/gf-sample.json` 通过契约测试（fixture 由你按通用券商字段构造，并在文件头注释 `// 待用真实样例替换`）。
- `httpGet` 依赖注入，**默认不实现真实请求**；未注入时 fetchNews 抛清晰错误，不静默失败。
- **验收**：mapGFItem 对 fixture 产出合法 RawNewsItem；CI 不触发任何网络。

---

## 6. 结构化与预期差计算

### 6.1 task N3 — 资讯结构化 `structure.ts`（规则驱动，无 LLM）

`structure(raw: RawNewsItem): StructuredNews`，纯规则：
- `direction`：按 eventType + 关键字典 + ratingChange 判定（如减持→negative、回购→positive、问询→negative、业绩预告上修→positive）。**财报/预告类的最终 direction 不在此定，留给预期差分析器**（因为"利润增长但低于预期"实际是 negative，需 gap 才能判）。此处先给初判，标 `uncertain` 待 analyzer 修正。
- `importance`：事件类型权重 + 是否涉及核心财务 + 影响范围。
- `sentiment`：基于中文金融情绪词典（内置小词典即可，非 LLM）。
- `freshness`：按 publishTime 距今衰减。
- `triggersRiskRule`：减持/问询/业绩下修等映射到风控规则 id（供风控 news 层用）。
- `eligibleForEventBacktest`：earnings/guidance 且有数值 → true。
- **验收**：减持公告→negative+触发风控；业绩预告上修→positive；财报类→uncertain（待 analyzer）。

### 6.2 task N4 — L1 价格隐含 `expectation/priceImplied.ts`

仅用 engine 的行情。`priceImpliedGap(symbol, asOf, ctx): ExpectationGap`：
- `preRunup` = 事件前 N（默认 20）交易日涨幅。
- `preRunupRelative` = 减去行业/基准同期涨幅（基准缺失则用 universe 等权合成；DECISION 注明）。
- direction 用价格分位推断：事件前涨幅处于历史高分位 → 隐含高预期 → realizationRisk=high。
- tier='L1'，metric='priceImplied'，confidence 较低（如 0.4）。
- **防前视偏差**：只用 ≤ asOf 的行情。
- **验收**：构造事件前 +18% 的标的 → preRunup≈0.18、realizationRisk=high。

### 6.3 task N5 — L2 历史/预告 `expectation/historical.ts`

用 FinancialsSource。`historicalGap(symbol, period, asOf, fin): ExpectationGap | null`：
- 预期来源优先级：业绩预告区间中值 > 去年同期 > 环比趋势。
- 实际值来自 getReported。
- gapRel = (actual - expected)/|expected|；direction 按阈值分级（见 6.5）。
- tier='L2'，confidence 中（如 0.65）。数据缺失返回 null（降级到 L1）。
- **验收**：实际净利 +28%、去年同期对应预期 +35% → miss；gapRel<0。

### 6.4 task N6 — L3 一致预期 `expectation/consensus.ts`

用 ExpectationSource。`consensusGap(symbol, metric, asOf, actual): ExpectationGap | null`：
- expected = getConsensus 的 value；缺失返回 null（降级 L2）。
- confidence 高（如 0.85，随 analystCount 上调）。
- **验收**：mock 返回一致预期 → 正确算 gap、tier='L3'。

### 6.5 task N7 — 预期差分析器 `expectation/analyzer.ts`（核心编排）

`analyze(symbol, event, ctx): Promise<ExpectationGap>`：
1. 依次尝试 L3 → L2 → L1，取**最高可得档**。
2. **始终附加 L1 的 preRunup**（无论用哪档，事件前涨幅都要算，因为"是否已提前定价"是 PRD 核心）。
3. direction 分级阈值（gapRel）：`bigBeat ≥ +10%`、`beat ≥ +3%`、`inline (-3%,+3%)`、`miss ≤ -3%`、`bigMiss ≤ -10%`（DECISION：阈值可配）。
4. **realizationRisk 综合 gap 与 preRunup**（PRD 6.6 核心逻辑）：
   - 超预期但事件前已大涨（preRunup 高）→ high（利好可能已定价）。
   - 低于预期且事件前已大涨 → high（典型"利好低于预期"杀跌）。
   - 符合/超预期且事件前未大涨 → low。
5. 回填 StructuredNews 中财报类的最终 direction（用 gap 方向覆盖之前的 uncertain）。
- **验收（PRD 6.6 那个例子）**：净利 +28%、一致预期 +35%、事件前 +18% → direction=miss、realizationRisk=high、tier=L3、preRunup≈0.18。

---

## 7. 信号、风控接入与事件回测

### 7.1 task N8 — 信号产出 `signals.ts`

把 ExpectationGap 转成回测/风控可消费的信号：
- **注入回测 StrategyContext**：扩展 engine 的 context，提供 `ctx.expectationGap?(symbol): ExpectationGap | undefined`（截至 today 最近一次事件的 gap）。MVP 以"叠加信号"形式提供，DSL 可在 custom/factorScore 里引用（如排除 realizationRisk=high）。**注意**：engine 的 StrategyContext 在《MVP 规格》已留命名空间扩展，按那里的约定接入，不破坏既有签名。
- **注入风控 RiskContext**：实现 risk 包预留的 `ctx.expectationGap?(symbol)`，使风控 news 层规则可用（如"低于预期且已提前上涨→caution/block"）。
- 信号只来自结构化数值（gap、preRunup、tier），**不来自 LLM**。
- **验收**：回测中某标的 gap=bigMiss 时，引用该信号的过滤策略正确排除它；风控规则对 realizationRisk=high 产出 caution。

### 7.2 task N10 — 事件回测 `eventBacktest.ts`（PRD 10.9.4）

`eventStudy(events: {symbol; date; group}[], ctx, windows=[1,5,20]): EventStudyReport`：
- 按预期差分组（bigBeat/beat/inline/miss/bigMiss），统计披露后 1/5/20 交易日：平均收益、相对基准超额、胜率、最大回撤、样本数。
- **必须同时按"事件前涨幅"分层**（控制 preRunup 变量，PRD 明确要求），输出交叉表（gap 分组 × preRunup 高/低）。
- **防前视/幸存者偏差**：窗口收益用事件后真实行情；样本不足（<N，默认5）的分组标 `insufficient` 不出结论。
- 纯函数、确定性。
- **验收**：构造已知分组数据，统计结果与手算一致；样本不足分组被正确标记。

### 7.3 task N11 — LLM 解释层 `explain.ts`（严格隔离）

`explainGap(gap, news, client): Promise<string>`：
- 依赖注入 client（Anthropic SDK），用自然语言解释预期差背景（为何这条资讯在当前预期下风险偏高/偏低），**不输出买卖建议、不产信号**。
- system prompt 强调：只解释已算好的结构化结果，不得编造数字，须注明数据档位（L1/L2/L3）。
- **必须可被 mock 替换**，CI 用 mock，离线可测。
- **验收**：mock client 下返回解释字符串并回填到 gap.explanation；真实联调走可选脚本，不进 CI。

---

## 8. 测试策略

| 层级 | 要求 |
|---|---|
| 结构化 | 各 eventType 的 direction/importance/风控触发 |
| L1/L2/L3 | 各档计算正确 + 数据缺失降级 |
| analyzer | PRD 6.6 例子端到端；realizationRisk 综合逻辑；阈值边界 |
| 信号/风控接入 | gap 过滤策略生效；风控 news 规则触发 |
| 事件回测 | 分组统计对拍；preRunup 分层；样本不足标记；防前视 |
| LLM | 全 mock，离线；不产信号断言 |
| gf-adapter | mapGFItem 对 fixture 通过；CI 无网络 |
| 确定性 | 同输入 analyze/eventStudy 结果深相等 |

`bun test`，覆盖率 ≥ 85%。

---

## 9. 关键陷阱清单

1. **LLM 越界**：若发现用 LLM 给历史资讯打标签并喂进信号/回测，立即停止——违反 PRD 16.2 铁律。LLM 只摘要、只解释。
2. **财报 direction 不能只看正负**：利润正增长但低于预期是 negative。direction 必须由预期差决定，不能在 structure.ts 提前拍板。
3. **preRunup 始终要算**：即使用了 L3 一致预期，"是否已提前定价"仍是核心，不可省。
4. **降级不报错**：L3/L2 缺数据必须静默降级到 L1，绝不抛错或返回空。
5. **前视偏差**：preRunup、事件回测窗口、一致预期 asOf 都不得用事件日之后的数据。
6. **样本不足不下结论**：事件回测分组样本 < 阈值标 insufficient。
7. **adapter 不发真实请求**：GFNewsAdapter 在 CI 必须零网络；httpGet 未注入时显式报错。
8. **排序稳定**：事件回测/分组遇相等值用 symbol+date 做 tiebreaker。
9. **tier 与 confidence 必带**：每个 ExpectationGap 都要标档位和置信度，供决策卡解释。

---

## 10. 任务清单与里程碑（按序执行）

### Milestone 1：类型 + 数据层 + 结构化
- [ ] **N0** 新增 `packages/news`，配 tsconfig，空测试绿灯，从 engine/risk 包 import 共享类型。
- [ ] **N1** types.ts 全部类型。
- [ ] **N2** sources/interfaces.ts 三接口 + mock.ts + fixtures（覆盖 4 类场景）。
- [ ] **N3** structure.ts 规则结构化 + 测试。
- **里程碑验收**：从 MockSource 拉资讯 → 结构化产出方向/重要性/风控触发。进度总结。

### Milestone 2：三档预期差 + 分析器
- [ ] **N4** priceImplied.ts (L1) + 测试（含防前视）。
- [ ] **N5** historical.ts (L2) + 测试（含降级返回 null）。
- [ ] **N6** consensus.ts (L3) + 测试。
- [ ] **N7** analyzer.ts 选档编排 + realizationRisk + PRD 6.6 例子验收。
- **里程碑验收**：无一致预期时全标的产出 L1；有则用 L3；PRD 6.6 例子结果正确。进度总结。

### Milestone 3：信号/风控接入/事件回测/解释/适配器
- [ ] **N8** signals.ts：注入回测 StrategyContext + 风控 RiskContext。
- [ ] **N9** gf-adapter.ts 占位 + mapGFItem + fixture 契约测试（零网络）。
- [ ] **N10** eventBacktest.ts 分组统计 + preRunup 分层 + 防前视测试。
- [ ] **N11** explain.ts LLM 解释（mock 隔离）+ 不产信号断言。
- [ ] **E2E** `examples/news-demo.ts`：MockSource → 结构化 → 预期差 → 信号注入一次回测 + 事件回测报告，离线可复现。
- [ ] README：模块用法、三档降级说明、如何对接广发实际接口（指向 gf-adapter 的 TODO）。
- **里程碑验收**：`bun run examples/news-demo.ts` 绿灯且可复现；覆盖率 ≥85%；typecheck 无错。最终总结。

---

## 11. 期望产物示例（供 N7 对照，PRD 6.6 核心案例）

输入：某股财报净利同比 +28%，分析师一致预期 +35%，财报前 20 日涨幅 +18%。

期望 ExpectationGap：
```json
{
  "symbol": "600XXX",
  "asOf": "2025-08-20",
  "metric": "netProfit",
  "actual": 0.28,
  "expected": 0.35,
  "gapAbs": -0.07,
  "gapRel": -0.20,
  "direction": "miss",
  "preRunup": 0.18,
  "preRunupRelative": 0.11,
  "realizationRisk": "high",
  "tier": "L3",
  "confidence": 0.85,
  "explanation": "净利绝对增速较高，但低于一致预期，且披露前已明显上涨，存在利好低于预期的杀跌风险（基于 L3 一致预期数据）。"
}
```
对应风控：news 层规则"低于预期且已提前上涨 ≥15%"触发 caution，进交易前决策卡。

---

## 12. 与其他模块的衔接（已就位，无需额外开发）

- **回测引擎**：StrategyContext 命名空间扩展点已在《MVP 规格》预留，N8 按约定注入 `expectationGap`。
- **风控引擎**：RiskContext 的 `expectationGap?` 字段已在《风控引擎规格》第 11 节预留；N8 实现它，风控的 news 层规则即可启用。
- **广发资讯**：真实字段到位后，仅需补全 `gf-adapter.ts` 的 `mapGFItem` 与 `httpGet`，引擎主体与全部测试不变。

---

_文档结束。执行代理请从 Milestone 1 的 N0 开始，逐 task 推进，保持每步绿灯。核心铁律：结构化数值产信号、LLM 只解释；三档降级保证无付费数据也能跑。_
