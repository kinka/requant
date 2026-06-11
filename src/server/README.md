# ReQuant 真实数据端到端服务

把原型页面（`prototype-agy-mvp/index.html`）接上真实数据的后端：
用户自然语言生成策略（LLM）→ 真实行情回测（`packages/engine`）→ 资讯标注与判断力复盘（`packages/news`）。

## 启动

```bash
bun run e2e          # 即 bun run src/server/index.ts，默认端口 3007
open http://localhost:3007/
```

页面由服务直接托管（同源，无 CORS 问题）。直接双击打开 `index.html` 也可以，
脚本会回退请求 `http://localhost:3007`；服务完全不可用时页面回退为原离线 mock 演示。

## 数据

- 行情/新闻快照在 `data/factors/akshare/e2e/`（000776 广发证券、588000 科创50ETF，
  2023-10 至今前复权日线 + 真实个股新闻）。
- 重新采集（东财被限流时自动降级为腾讯 K 线 / 新浪新闻）：

```bash
uv run --with akshare --with pandas --with playwright \
  packages/data-akshare/scripts/export_akshare.py \
  --symbols 000776,588000 --start 20230101 --end 20260611 \
  --out-dir data/factors/akshare/e2e --datasets daily,news
```

注：`push2his.eastmoney.com` 对非浏览器 TLS 指纹做封锁，导出脚本在 akshare 失败后
会自动启动 Playwright Chromium，通过 JSONP script-tag 注入绕过检测（需本机有代理）。

## LLM

策略生成读 `~/.codex/config.toml`（base_url/model）和 `~/.codex/auth.json`（key），
OpenAI 兼容 chat/completions。不可用时自动降级为关键词规则解析（响应里 `source: "rules"`）。

## 接口

| 路由 | 说明 |
|---|---|
| `GET /api/health` | 数据范围、标的池、标注数 |
| `POST /api/strategy/generate` | `{intent}` → 结构化策略规格（LLM/规则） |
| `POST /api/backtest` | `{spec, startDate?, endDate?, initialCash?}` → 真实回测绩效+净值曲线+等权基准 |
| `GET /api/news?symbol=&limit=` | 真实资讯流（带是否已标注） |
| `GET/POST /api/judgments` | 用户涨跌倾向标注（append-only JSONL：`data/judgments/web-user.jsonl`） |
| `POST /api/review` | 方向命中率复盘（按方向/信心/资讯类型切片）+ eventStudy |

## 已知边界

- 标注 `judgedAt` 演示模式下按资讯发布时刻回填（生产应只用服务器时间，防事后偏差）。
- 止损参数只做纪律提示，回测引擎未模拟盘中止损。
- 腾讯 K 线兜底单次最多 640 根；`amount` 字段为 0。
