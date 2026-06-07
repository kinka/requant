# ReQuant 睿宽 · A 阶段（纯前端零后端）起步实施规格（Codex 执行版）

> 本文档面向自主编码代理（Codex / coding agent）长时间执行。  
> 目标：用**纯前端、零服务器**的方式跑通 ReQuant 核心闭环——自然语言 → 策略 → 回测 → 风控决策卡 → 规则卡片迭代。  
> 技术栈：**Web（React + TypeScript + Vite）+ Web Worker + IndexedDB**，静态托管。  
> **定位**：A 阶段是验证工具（自己 / 小范围用），不是多用户产品。刻意推迟一切需要后端的能力到 B 阶段。  
> **前置依赖**：复用 `packages/engine`（回测 + DSL）、`packages/risk`（决策卡）、`packages/orchestrator`（对话状态机）。本规格不重写它们，只做"浏览器壳 + 本地存储 + 数据导入 + Web 版聊天构建"。

---

## 0. 给执行代理的元指令（务必先读）

1. **严格按第 10 节任务清单顺序执行**。每 task = 实现 + 测试 + 绿灯 + 自检 → 下一个。不要一次写完再测。
2. **复用引擎包，禁止重写**：回测、DSL、风控、对话状态机均已存在。本模块只做 Web 壳、存储、导入、UI。
3. **存储走抽象接口**：定义 `StorageAdapter`，IndexedDB 是其第一个实现。所有业务代码只依赖接口，**不直接调 IndexedDB API**。这是为 B 阶段（换后端/SQLite）预留的迁移点，不可省。
4. **计算在前端**：回测在 Web Worker 跑（日频数据量小，毫秒级，无需后端）。主线程不阻塞。
5. **A 阶段的临时妥协要显式标注**：LLM key 在 A 阶段可放本地配置（仅自己用），但**所有这类妥协必须用 `// PHASE-A-ONLY:` 注释标注**，B 阶段需移除。
6. **确定性**：回测、对话状态机对相同输入产出相同输出。
7. **遇歧义**：优先"可测试 + 可复现 + 最快验证闭环"，用 `// DECISION:` 注释。不停下等人。
8. 每个 milestone 输出进度总结。

**整体完成定义（DoD）：**
- `bun test`（或 vitest）全绿，存储与 Worker 桥接关键路径有测试。
- `bun run typecheck` 无错。
- `bun run dev` 本地能打开网页，完成：导入/选用示例数据 → 输入一句话 → 多轮澄清 → 规则卡片 → 编辑参数 → 一键回测 → 看到曲线和指标 + 决策卡，全程离线（mock LLM 时）。
- `bun run build` 产出静态文件，可部署到 Vercel/Netlify/任意静态托管。

---

## 1. 范围与非目标

### 1.1 A 阶段覆盖

- Web 单页应用壳（React + Vite），可静态部署。
- 数据导入：CSV/Excel 导入 + 字段映射 + 内置示例数据（PRD 7.1B / 10.2）。
- 本地存储（IndexedDB，经 StorageAdapter）：策略草稿、对话历史、回测结果、导入的行情。
- 聊天式策略构建（Web 版）：复用 orchestrator 对话状态机 + 规则卡片 + 引擎桥。
- 回测（Web Worker）+ 结果可视化 + 风控决策卡展示。
- AI 解释（A 阶段 LLM key 本地配置，标注 PHASE-A-ONLY）。

### 1.2 A 阶段刻意不做（推迟到 B）

| 不做 | 原因 | B 阶段归宿 |
|---|---|---|
| 多用户 / 登录 / 账户体系 | A 是单人验证 | 后端 |
| 真实资讯 / 预期差数据 | 需数据源对接 | 后端 + 数据采购 |
| 一致预期数据 | 付费/内部数仓 | 后端 |
| 虚拟账户每日自动推进 | 需常驻定时任务 | 后端 cron |
| LLM key 安全代理 | 前端放 key 不安全 | 后端代理 |
| 跨设备同步 | 本地存储仅单机 | 后端 DB |

> A 阶段**可以手动单次**推进虚拟账户（用户点一下推进一天）做演示，但不做自动化——自动化是 B 的事。

---

## 2. 架构总览

```
浏览器（单页应用）
┌────────────────────────────────────────────────┐
│  主线程 (React + TS)                             │
│  · 聊天构建 UI / 规则卡片 / 图表 / 数据导入      │
│  · orchestrator 对话状态机（纯逻辑）             │
│  · StorageService（依赖 StorageAdapter）         │
└──────────┬───────────────────────┬──────────────┘
           │ postMessage           │ 接口调用
           ▼                       ▼
┌──────────────────┐    ┌──────────────────────────┐
│ Backtest Worker  │    │ StorageAdapter            │
│ import engine    │    │  └ IndexedDBAdapter (A)   │
│ 跑回测/风控       │    │  (B: ApiAdapter/SQLite)   │
└──────────────────┘    └──────────────────────────┘

无服务器。静态托管即可。
```

**两个关键边界：**
- **计算边界**：重活（回测）在 Worker，主线程只收发消息。
- **存储边界**：所有持久化经 StorageAdapter 接口，IndexedDB 实现可被替换。

---

## 3. 仓库结构（新增 apps/web）

```
apps/web/
├── index.html              # 含 COOP/COEP 说明（A 用 IndexedDB 可不强制，见 §7）
├── vite.config.ts
├── src/
│   ├── main.tsx
│   ├── App.tsx              # 布局 slot（为 B 的多模块布局预留）
│   ├── storage/
│   │   ├── adapter.ts        # StorageAdapter 接口（task A1）
│   │   ├── indexeddb.ts      # IndexedDB 实现（task A2）
│   │   └── service.ts        # StorageService：业务用的高层封装（task A2）
│   ├── data/
│   │   ├── import.ts         # CSV/Excel 解析 + 字段映射（task A3）
│   │   ├── sampleData.ts     # 内置示例行情（task A3）
│   │   └── mapToDataSet.ts   # → engine 的 DataSet
│   ├── worker/
│   │   ├── backtest.worker.ts   # 回测 Worker（task A4）
│   │   └── workerBridge.ts      # 主线程侧封装（task A4）
│   ├── features/strategy-chat/  # 复用 orchestrator + 规则卡片（task A5–A7）
│   │   ├── useConversation.ts
│   │   ├── ChatPanel.tsx
│   │   ├── RuleCards.tsx
│   │   ├── RuleCardEditor.tsx
│   │   ├── BacktestResult.tsx
│   │   └── ExplainSidebar.tsx
│   ├── llm/
│   │   ├── client.ts         # LLMClient（复用 orchestrator 接口）
│   │   └── localConfig.ts    # PHASE-A-ONLY: 本地 key 配置（task A8）
│   └── lib/engineBridge.ts   # 调 dsl/engine/risk
└── test/
```

---

## 4. 存储抽象（task A1 / A2，B 迁移的关键）

### 4.1 task A1 — `StorageAdapter` 接口

```typescript
// 业务代码只依赖此接口。A 用 IndexedDB，B 换 ApiAdapter / SQLite，业务不改。
export interface StorageAdapter {
  // 通用 KV（策略草稿、对话、配置等对象型数据）
  put<T>(collection: string, id: string, value: T): Promise<void>;
  get<T>(collection: string, id: string): Promise<T | null>;
  list<T>(collection: string): Promise<T[]>;
  delete(collection: string, id: string): Promise<void>;
  // 行情等表格型数据（A 阶段也用 KV 存，但接口区分，便于 B 换 SQL）
  putBars(symbol: string, bars: Bar[]): Promise<void>;
  getBars(symbol: string): Promise<Bar[] | null>;
  listSymbols(): Promise<string[]>;
}
```
- collections（A 阶段约定）：`strategies`、`conversations`、`backtests`、`marketData`。
- **设计要点**：put/get 用对象，putBars/getBars 单列出来——因为 B 阶段行情会进 SQL 表，对象数据进文档/KV，提前分开避免 B 重构。
- **验收**：接口有完整类型；至少一个 InMemoryAdapter（测试用）实现并通过往返测试。

### 4.2 task A2 — IndexedDB 实现 + StorageService

- `indexeddb.ts`：用原生 IndexedDB（或薄封装 `idb` 库——DECISION：允许引入 `idb` 简化样板，它体积小）。实现 StorageAdapter 全部方法。object store 对应 collections。
- `service.ts`：高层封装，给业务用的语义化方法（`saveStrategy(dsl)`、`loadConversations()`、`cacheBacktest(id, result)`、`importedSymbols()`）。**业务只调 service，不直接碰 adapter**。
- **验收**：
  - IndexedDBAdapter 往返测试（put→get→list→delete）。
  - 存策略草稿后刷新页面（测试中模拟重开 DB）能读回。
  - 大量 bars（如 5 标的 × 1250 天）存取正常。

---

## 5. 数据导入（task A3）

- `import.ts`：解析 CSV/Excel（用 `papaparse` 解析 CSV；xlsx 用 `xlsx` 库）。
  - 字段映射 UI：让用户把列映射到 `date/open/high/low/close/volume`（PRD 10.2）。
  - 清洗校验：日期格式、缺失值、非数值、重复日期 → 给提示而非静默吞掉（PRD 10.2"让用户知道数据是否可靠"）。
- `sampleData.ts`：内置一份可复现的合成行情（可直接复用 engine 包 scripts/gen-sample-data 的输出，打包进前端），让用户无需导入即可试玩。
- `mapToDataSet.ts`：把导入/示例数据转成 engine 的 `DataSet`，存入 marketData。
- **验收**：导入一个示例 CSV → 字段映射 → 校验通过 → 生成 DataSet；故意给一行缺失值 → 提示该行问题。

---

## 6. 回测 Worker（task A4）

- `backtest.worker.ts`：Worker 内 `import { runBacktest } from engine`，`import { RiskEngine } from risk`，`import { compile } from dsl`。收到 `{ dsl, dataset, config }` → 编译 → 回测 → postMessage 回 `BacktestResult`（含决策卡）。
- `workerBridge.ts`：主线程侧 Promise 封装：`runBacktestInWorker(dsl, dataset, config): Promise<BacktestResult>`，处理消息往返、错误、loading 状态。
- **DECISION**：A 阶段单 Worker 即可；回测毫秒级，无需 Worker 池。
- **验收**：
  - Worker 回测结果与主线程直接调 engine 一致（同输入深相等）。
  - 回测期间主线程不阻塞（UI 可响应）。
  - Worker 内异常能正确传回主线程并展示。


---

## 7. 部署与浏览器约束（A 阶段）

- **A 用 IndexedDB，不需要 COOP/COEP 跨域隔离头**（那是 WASM SQLite + OPFS + SharedArrayBuffer 才需要的）。这降低了 A 阶段的部署门槛——任意静态托管（Vercel/Netlify/Cloudflare Pages/GitHub Pages）都行。
- Web Worker 用标准 module worker（`new Worker(url, { type: 'module' })`），Vite 原生支持。
- 构建产物为纯静态文件，`vite build` → 部署 `dist/`。
- **为 B 预留**：若 B 阶段或未来 A 升级到 WASM SQLite，需切到支持自定义响应头的托管并加 COOP/COEP。本规格在 README 标注这一未来路径，A 不实现。

---

## 8. LLM 配置（task A8，PHASE-A-ONLY）

- `localConfig.ts`：A 阶段允许用户在设置里填自己的 Anthropic API key，存 IndexedDB（或 sessionStorage）。**用 `// PHASE-A-ONLY:` 标注，并在 UI 明确提示"此 key 仅存于本地浏览器，正式版将由服务端代理"。**
- 未配置 key 时，聊天构建自动降级到 **MockLLMClient**（复用 orchestrator 的 mock），用预置 fixture 跑通流程——保证**没有 key 也能完整演示离线闭环**。
- **B 阶段移除**：key 改由后端代理，前端不再持有。本文件顶部注释列明这是迁移点。
- **验收**：无 key → 用 mock 跑通对话；填 key → 走真实 LLM（手测，不进 CI）。

---

## 9. 测试策略

| 层级 | 要求 |
|---|---|
| StorageAdapter | InMemory + IndexedDB 往返；刷新后可读回 |
| 数据导入 | 字段映射、缺失值提示、转 DataSet |
| Worker 桥接 | 结果与直调一致；不阻塞；异常传回 |
| 对话（复用） | mock LLM 跑通 输入→澄清→草稿→回测 |
| 规则卡片 | 编辑参数本地重编译、不调 LLM |
| 端到端 | 示例数据→一句话→草稿→回测→指标+决策卡（mock LLM 离线） |

vitest + testing-library。CI 全程离线（mock LLM、内存或 fake-indexeddb）。

---

## 10. 任务清单与里程碑（按序执行）

### Milestone 1：壳 + 存储 + 数据
- [ ] **A0** Vite + React + TS 脚手架；`bun run dev` 起空页；引入 engine/dsl/risk/orchestrator 包（workspace 引用）。
- [ ] **A1** storage/adapter.ts 接口 + InMemoryAdapter + 往返测试。
- [ ] **A2** indexeddb.ts + service.ts + 往返/重开测试（用 fake-indexeddb 在 CI 跑）。
- [ ] **A3** 数据导入（CSV/Excel + 字段映射 + 校验）+ 内置示例数据 + 转 DataSet。
- **里程碑验收**：能导入或选用示例数据并存进 IndexedDB，刷新后还在。进度总结。

### Milestone 2：回测 Worker + 聊天构建
- [ ] **A4** backtest.worker + workerBridge + 一致性/不阻塞测试。
- [ ] **A5** useConversation（绑 orchestrator）+ engineBridge。
- [ ] **A6** ChatPanel（消息流 + 选项追问）。
- [ ] **A7** RuleCards + RuleCardEditor（编辑→本地重编译）。
- **里程碑验收**：输入一句话→澄清→规则卡片→编辑参数生效（mock LLM）。进度总结。

### Milestone 3：回测呈现 + 解释 + 收尾
- [ ] **A8** llm/client + localConfig（PHASE-A-ONLY 标注）+ 无 key 降级 mock。
- [ ] BacktestResult（曲线/回撤/指标/交易明细 + 一键回测 + 结果回流对话 + 决策卡展示）。
- [ ] ExplainSidebar（AI 解释 + 合规声明"不构成投资建议/历史不代表未来"）。
- [ ] README：本地运行、静态部署、A→B 迁移点清单（StorageAdapter、LLM 代理、自动推进）。
- **里程碑验收**：`bun run build` 出静态包；端到端闭环离线可跑可复现。最终总结。

---

## 11. A → B 迁移点清单（务必在 README 固化）

A 阶段每个"临时妥协"都对应一个 B 阶段动作，提前列清，避免 B 时遗漏：

| A 阶段做法 | B 阶段替换 | 代码标记 |
|---|---|---|
| IndexedDBAdapter | ApiAdapter（调后端）或 SQLite/Postgres | StorageAdapter 接口不变，换实现 |
| 行情用 putBars 存 KV | 后端 SQL 表 | putBars/getBars 接口已分离 |
| LLM key 本地配置 | 后端代理 key | `// PHASE-A-ONLY:` 标注处 |
| 手动单次推进虚拟账户 | 后端 cron 自动推进 | vaccount.advanceTo 不变，触发方式变 |
| 单机 IndexedDB | 后端 DB + 多用户 | service 层加 userId 维度 |
| 静态托管 | 静态前端 + 后端 API | 前端构建不变，增后端 |

**核心保证**：因为业务逻辑全在引擎包 + StorageAdapter 接口隔离，A→B 主要是"加后端 + 换存储实现 + 挪 LLM key"，**业务代码与引擎包零改动**。

---

## 12. 与整体的衔接

- **复用**：engine（回测/DSL）、risk（决策卡）、orchestrator（对话状态机）——A 不重写，直接 workspace 引用。
- **聊天式构建规格**：A 的 features/strategy-chat 是那份规格的 Web 实现（把 Tauri 持久化换成 StorageService，其余逻辑一致）。
- **下游 B**：A 验证通过的核心闭环 + StorageAdapter 抽象，直接作为 B 的前端基础；B 增后端、数据源、虚拟账户自动化、多用户。
- **总装文档**：技术栈从 Tauri 桌面端调整为 Web（A 纯前端 / B 前后端）——总装文档需同步这一调整。

---

_文档结束。执行代理请从 Milestone 1 的 A0 开始。核心纪律：复用引擎包不重写；存储走 StorageAdapter 接口（B 迁移点）；计算在 Worker；A 阶段妥协一律 `// PHASE-A-ONLY:` 标注。目标是用零服务器跑通"自然语言→策略→回测→风控"核心闭环。_
