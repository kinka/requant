# ReQuant 睿宽（MVP 核心闭环原型）

这是 ReQuant 睿宽的 MVP（Minimum Viable Product）核心闭环代码仓库，集成了策略 DSL 编译器、日频回测、风控决策、预期差分析、虚拟账户推进及多维偏离度监控，形成了一个完整且高度确定的量化沙盒闭差。

本项目遵循 **严格的 TDD 开发模式**，在不进行任何真实下单、不连接券商、不构成投资建议的前提下，利用离线 mock 数据和纯函数完成了系统闭环设计。

---

## 🚀 快速运行与测试

### 1. 编译与类型检查
确保所有 TypeScript 代码符合严格的类型约束（无隐式 `any`，无未捕获类型错误）：
```bash
bun run typecheck
```

### 2. 运行完整测试套件
跑通包括回测引擎、DSL、风控、预期差、虚拟账户以及偏离监控在内的 87 个自动化测试：
```bash
bun test
```

### 3. 生成回测示例数据
生成 5 个 ETF 标的的 750 天确定性 CSV 数据，作为回测与推进的基础：
```bash
bun run scripts/gen-sample-data.ts
```

### 4. 运行 E2E 离线回测流水线
验证 **自然语言策略描述 ➜ 自动编译为策略 DSL ➜ 日频回测 ➜ 计算指标/风控拦截** 的底层逻辑：
```bash
bun run examples/e2e.ts
```

### 5. 运行总装演示脚本（最完整闭环）
一键运行总装集成脚本，离线串联整个量化交易生命周期，并输出标准 JSON 报告：
```bash
bun run examples/full-mvp.ts
```
> [!NOTE]
> 该脚本会自动生成集成报告至 `examples/full-mvp-summary.json`，供前端或外部程序消费，具备 100% 可复现性。

---

## 🎨 静态前端演示

在 `prototype-agy-mvp/` 目录下提供了一个极具科技感、高颜值的**纯静态 HTML/CSS/JS 面板**。该面板完全基于原生前端技术构建，无需编译即可在本地运行。

### 访问方式
1. **直接双击打开**：在文件浏览器中导航至项目根目录中的 [prototype-agy-mvp/index.html](file:///Users/kinka/space/ai-invest/requant/prototype-agy-mvp/index.html)，直接使用任意主流浏览器（Chrome, Safari, Edge, Firefox 等）打开该文件。
2. **轻量本地服务（推荐）**：使用 `npx serve` 或 Python 的简易服务器在本地运行，获得更平滑的静态路由及加载体验。
   ```bash
   npx serve prototype-agy-mvp
   ```

### 演示内容展示
* **自然语言编译区**：演示 NL ➜ DSL 的确定性编译及编译追问机制（防崩设计）。
* **多标的回测面板**：展示累计收益率、最大回撤、夏普比率等核心指标，并附带动态图表。
* **风控决策拦截**：直观渲染各类风控规则触发时的降仓、阻止，并卡片化显示「风控决策卡」。
* **预期差追踪**：可视化三档预期差（Beat / Miss / Inline）对策略决策的调节及 L1 级逻辑解释。
* **虚拟账户跟踪**：演示策略虚拟账户的一键订单草稿（符合 A 股 100 股整手交易）、手动确认、日常推进及**真实成交 vs 策略建议**的多维偏离（Holding Overlap, Weight Drift）监控。

---

## 🏗️ 模块边界与架构说明

项目采用 Mono-repo 风格划分为数个核心子包（位于 `packages/` 目录下），包与包之间接口清晰，实现 I/O 与业务逻辑的彻底隔离。

```mermaid
graph TD
    NL[自然语言输入] -->|dsl/nl-compiler| DSL[策略 DSL JSON]
    DSL -->|dsl/compile| Exec[可执行策略 / 基础风控钩子]
    Exec -->|engine/backtest| Backtest[回测主循环]
    
    News[packages/news <br> 预期差引擎] -->|期望信号 & L1 解释| Risk[packages/risk <br> 风控决策引擎]
    Risk -->|RiskHook 决策拦截| Backtest
    Risk -->|生成决策卡| Backtest
    
    Backtest -->|调仓建议 Suggestion| VAcc[packages/vaccount <br> 虚拟账户/偏离监控]
    VAcc -->|A股整手对齐| Draft[订单草稿 OrderDraft]
    VAcc -->|手动录入| Fills[真实成交 RealFill]
    Fills -->|多维监控| Deviation[偏离诊断 & 建议]
```

### 1. 回测引擎 (`packages/engine`)
* **日频回测 (`engine.ts`)**：事件驱动的回测引擎。保障 **$t$ 日产生信号，$t+1$ 日开盘成交**，严格规避任何前视偏差（Look-ahead bias）。
* **成交模拟 (`broker.ts`)**：支持 A 股整手取整、印花税、佣金、滑点与正负滑点计算。
* **绩效分析 (`metrics.ts`)**：计算累计/年化收益、最大回撤、夏普比率、交易胜率、盈亏比等指标。

### 2. 策略 DSL 编译器 (`packages/dsl`)
* **模式校验 (`schema.ts`)**：基于 `Zod` 进行严格的字段和跨指标校验（如 crossover 慢速均线必须大于快速均线）。
* **策略编译 (`compile.ts`)**：将 JSON 形式的 DSL 转换为纯 JavaScript/TypeScript 决策函数。
* **自然语言编译器 (`nl-compiler.ts`)**：内置防崩溃处理，若 LLM 返回非法 JSON 或不完整字段，自动转为友好追问（Clarifications）而不是报错中止。

### 3. 风控决策引擎 (`packages/risk`)
* **多层纪律规则地基**：
  * **账户级**：限制总仓位、下限现金（如不得超过 95% 仓位）。
  * **组合级**：个股最大持仓上限（如单票不超过 20%）。
  * **标的级**：个股止损线（低于成本价 15% 强平）。
  * **策略级**：策略级最大回撤硬停损。
  * **行为级**：暴跌/大亏冷却期，在冷却期内自动屏蔽所有买入信号。
* **多档决策与裁决 (Resolve)**：对传入订单进行裁决，产生 `pass`（通过）、`amend`（降仓/修改）、`block`（阻止）三种状态，并输出标准化「决策卡 (Decision Card)」。
* **指标评分**：根据触发的风控状态计算当前综合风险评分（0-100）。

### 4. 预期差引擎 (`packages/news`)
* **结构化事件类型**：支持财报披露、业绩快报、监管处罚、资产重组等标准化事件。
* **三档预期差**：在离线状态下根据分析器评估真实值与预期值的偏差，归类为 `beat`（超预期）、`inline`（符合预期）、`miss`（不及预期）。
* **信号及 L1 解释输出**：输出微调权重建议（如 `beat` ➜ 权重上浮 1.1x），并随附 L1 级可读解释（Explanation），可无缝被风控引擎作为外部前置指标或关联展示。

### 5. 虚拟账户与偏离监控 (`packages/vaccount`)
* **策略生命周期管理**：虚拟账户具备 `active`（激活）、`paused`（暂停）、`stopped`（终止）状态转换。
* **每日推进与补推 (`advance`)**：虚拟账户记录已处理的交易日，严格限制必须按日连续递增向前推进，不允许跳跃、倒退（无前视、不漏单）。
* **订单草稿 (`getDraft`)**：针对当日生成的交易建议，自动按 A 股 100 股整手向下取整对齐，并估算开盘参考成交价与印花税/佣金费用。
* **偏离度诊断 (`deviation`)**：多维度量化分析**真实填报持仓 vs 虚拟影子持仓**之间的偏离度，包括持仓重合度、个股权重偏离（L1 距离）、累计收益率偏离等。当偏离过大时给出明确诊断（如 `rebalance` 建议调仓，或 `stop` 建议重置）。

---

## 🛡️ 合规约束与免责声明

> [!CAUTION]
> **重要合规警告（PRD 红线）：**
> 1. **非投资建议：** 本项目的所有逻辑（包含前端、代码及示例）仅作为技术可行性概念论证（PoC）与回测演示。**不包含、亦不构成任何实质性投资建议或收益承诺。**
> 2. **完全隔离外部投顾推荐：** 虚拟账户在创建时，强制对策略来源（`strategySource`）进行严格校验（仅允许绑定用户在平台中「自主创建、自主修改」的 `self_built` 自建策略）。**拒绝任何第三方投顾或外部收费策略跟单。**
> 3. **无券商通道直连：** 订单草稿功能仅生成文本及 JSON 数据，供用户导出或在模拟界面中手动录入，**不包含任何直连券商、自动报单或自动化程序化执行接口。**

---

## 📄 演示脚本快照摘要 (`examples/full-mvp-summary.json`)

每次运行 `bun run examples/full-mvp.ts`，都将生成类似下方的最新回测与执行闭环快照：
```json
{
  "timestamp": "2026-06-07T12:00:00.000Z",
  "strategyName": "ETF 三月动量轮动",
  "backtest": {
    "initialCash": 100000,
    "finalEquity": 102743.26,
    "totalReturn": 0.0274,
    "maxDrawdown": -0.054,
    "sharpe": 0.85
  },
  "virtualAccount": {
    "id": "va_assembly",
    "name": "总装演示虚拟账户",
    "status": "active",
    "lastAdvancedDate": "2023-01-18",
    "deviation": {
      "holdingOverlap": 0.0,
      "weightDeviation": 3.0847,
      "recommendation": "STOP",
      "rationale": "当前真实账户收益已严重偏离策略收益 (权重偏离 308%)。主要偏离原因：ETF_A(策略已清仓，真实账户未卖出)。建议停止跟踪并重建虚拟账户。"
    }
  }
}
```
