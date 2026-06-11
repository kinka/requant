# ReQuant 免费因子库建设方案（AkShare 优先）

> 目标：先把免费、可离线缓存、可测试的 A 股因子数据底座搭起来，为阶段0回测引擎、DSL 多因子策略、阶段2预期差引擎提供统一 `FactorDataSource`。  
> 原则：AkShare/免费源只做数据采集入口；回测与测试只读本地快照，不依赖实时网络。

## 1. 推荐数据源优先级

### P0：AkShare（首接）

优点：免费、覆盖 A 股行情/财务/指数成分/停牌/ST/部分退市报表，适合 MVP。  
限制：接口背后多来自东财/同花顺/新浪等公开网页，字段名和可用性可能变动；不要让 CI 直接调用。

建议接口清单：

| 领域 | AkShare 函数 | 用途 | 对应因子/模块 |
|---|---|---|---|
| A股列表 | `stock_info_a_code_name` | 代码、名称基础 universe | universe seed |
| 日线行情 | `stock_zh_a_hist` | OHLCV、复权行情 | momentum、volatility、priceImplied |
| 实时/截面行情 | `stock_zh_a_spot_em` | 最新价、总市值、流通市值、PE/PB 等截面 | mktcap、pe_ttm、pb |
| ST 列表 | `stock_zh_a_st_em` | ST/*ST 过滤 | excludeST |
| 停牌 | `stock_zh_a_stop_em` | 停牌过滤 | excludePaused |
| 指数成分 | `index_stock_cons` / `index_stock_cons_csindex` | 指数 universe | 沪深300/中证500等 |
| 财务摘要 | `stock_financial_abstract` / `stock_financial_abstract_ths` | ROE、营收、利润等 | roe、profit_growth |
| 财务分析 | `stock_financial_analysis_indicator(_em)` | 财务指标 | roe、毛利率、负债率等 |
| 利润表 | `stock_profit_sheet_by_report_em` | 利润/营收 | earnings、历史财报 |
| 资产负债表 | `stock_balance_sheet_by_report_em` | 资产/负债/权益 | pb/roe 校验 |
| 现金流量表 | `stock_cash_flow_sheet_by_report_em` | CFO、经营现金流 | cashflow factors |
| 退市报表 | `*_delisted_em` | 退市公司历史财务 | 幸存者偏差补强 |
| 股东户数 | `stock_zh_a_gdhs` | 股东户数趋势 | crowding/筹码分散 |
| 盈利预测 | `stock_profit_forecast_em` / `_ths` | 分析师预测 | analystRevision/consensus |

### P1：补充免费源

| 数据源 | 价值 | 备注 |
|---|---|---|
| TuShare Pro 免费积分 | 财务/基础资料更规整 | 需要 token，不作为默认 CI 依赖 |
| baostock | 日线、复权、基础财务 | 免费但需登录；可作备用采集器 |
| 官方交易所/巨潮 | 公告与公司行为 | 更适合公告/事件，不适合快速因子截面 |
| 中证指数官网 | 指数成分/权重 | 可用于 universe/benchmark 校验 |

## 2. ReQuant 因子库分层

```text
packages/data-akshare/        # Python 采集脚本，允许联网；不进核心回测运行时
  scripts/export_akshare.py
  README.md

data/factors/akshare/         # 本地快照，供 TS 测试/回测读取
  daily_bars/*.csv
  snapshots/spot_YYYYMMDD.csv
  financials/*.csv
  universe/*.csv

packages/engine/src/factors/  # 纯 TS 因子接口与计算，不联网
  types.ts
  registry.ts
  local-source.ts
  builtins.ts
```

核心约束：
- **采集层 Python/AkShare**：只负责下载、标准化、落 CSV/JSON。
- **引擎层 TypeScript**：只读本地文件/内存 `FactorDataSource`，纯函数计算因子。
- **测试层**：使用小型 fixture，不访问 AkShare 网络。

## 3. 标准化字段建议

### 3.1 日线行情 `daily_bars`

```ts
interface FactorDailyBar {
  date: string;
  code: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  amount: number;
  adjClose?: number;
  source: 'akshare';
}
```

### 3.2 截面估值 `valuation_snapshot`

```ts
interface ValuationSnapshot {
  date: string;
  code: string;
  name: string;
  close?: number;
  totalMarketCap?: number;
  floatMarketCap?: number;
  peTtm?: number;
  pb?: number;
  turnoverRate?: number;
  source: 'akshare';
}
```

### 3.3 财务指标 `financial_factor`

```ts
interface FinancialFactorRecord {
  code: string;
  reportPeriod: string;
  publishDate?: string;      // 没有披露日则必须标风险 warning
  metric: 'roe' | 'grossMargin' | 'debtToAsset' | 'revenueGrowth' | 'profitGrowth' | 'cfoToProfit';
  value: number;
  source: 'akshare';
}
```

## 4. MVP 因子优先级

P0 先做 6 个，直接对应阶段0规格：

1. `mktcap`：来自 AkShare spot 截面 `总市值` / `流通市值`。
2. `pe_ttm`：来自 AkShare spot 或财务指标；缺失/负 PE 返回 `null`。
3. `pb`：来自 AkShare spot。
4. `roe`：来自财务摘要/分析指标，必须按披露日或明确 warning。
5. `momentum_n`：从前复权/复权收盘计算 N 日收益。
6. `volatility_n`：从复权收益序列计算 N 日波动。

P1 再做：换手率、股东户数变化、盈利预测修正、现金流质量、行业/指数相对强弱。

## 5. 防坑规则

- AkShare 输出字段多为中文，采集脚本必须做字段映射和版本记录。
- 财务因子若没有 `publishDate`，不得静默用于严格历史回测；要返回 warning：`financial factor publish date unavailable; possible lookahead bias`。
- 截面 spot 是“当前快照”，用于历史回测时必须 warning：`snapshot valuation data may introduce survivorship/lookahead bias`。
- CI/单测不得联网；AkShare 采集只作为手动/定时任务。
- CSV/JSON 快照要记录：`source`、`akshareVersion`、`fetchedAt`、`endpoint`。

## 6. 下一步落地任务

1. 新建 `packages/data-akshare/`，用 `uv` 管理 Python 依赖。
2. 实现 `export_akshare.py`：支持导出 `stock_zh_a_spot_em`、`stock_zh_a_hist`、`stock_info_a_code_name`、`stock_zh_a_st_em`。
3. 新建 `packages/engine/src/factors/`：定义 `FactorDataSource`、`Factor`、`FactorRegistry`。
4. 用 fixture 写 TDD：mktcap/pe/pb/roe/momentum/volatility 六因子，缺失返回 null，财务无披露日产生 warning。
5. 将 DSL `factorScore` 从仅技术指标逐步扩展到 engine factor registry。
