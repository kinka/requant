#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence
import urllib.parse
import urllib.request


PROXY_ENV_KEYS = (
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
)


def disable_proxy_env() -> None:
    """Force AkShare/requests to access public China data endpoints directly.

    Some EastMoney endpoints used by AkShare close the connection when routed
    through the local proxy, while direct access succeeds. Clearing the proxy
    variables inside the process is more reliable than relying on shell-level
    environment overrides because uv/Hermes may re-inject process environment.
    """
    for key in PROXY_ENV_KEYS:
        os.environ.pop(key, None)
    os.environ["NO_PROXY"] = "*"
    os.environ["no_proxy"] = "*"


SUPPORTED_DATASETS = {"spot", "daily", "universe", "st", "news"}

# 沪市：6 开头股票、5 开头基金/ETF、688 科创板；其余按深市处理
def is_shanghai(symbol: str) -> bool:
    return symbol.startswith(("5", "6", "9"))


def is_etf(symbol: str) -> bool:
    return symbol.startswith(("5", "1"))

SPOT_COLUMNS: Mapping[str, Sequence[str]] = {
    "code": ("代码", "证券代码", "symbol", "code"),
    "name": ("名称", "证券简称", "name"),
    "close": ("最新价", "收盘", "close"),
    "totalMarketCap": ("总市值", "总市值(元)", "总市值-元", "totalMarketCap"),
    "floatMarketCap": ("流通市值", "流通市值(元)", "流通市值-元", "floatMarketCap"),
    "peTtm": ("市盈率TTM", "市盈率(TTM)", "市盈率-动态", "pe_ttm", "peTtm"),
    "pb": ("市净率", "pb"),
    "turnoverRate": ("换手率", "turnoverRate"),
}

DAILY_COLUMNS: Mapping[str, Sequence[str]] = {
    "date": ("日期", "date"),
    "code": ("股票代码", "代码", "证券代码", "symbol", "code"),
    "open": ("开盘", "open"),
    "high": ("最高", "high"),
    "low": ("最低", "low"),
    "close": ("收盘", "close"),
    "volume": ("成交量", "volume"),
    "amount": ("成交额", "amount"),
    "turnoverRate": ("换手率", "turnoverRate"),
}

UNIVERSE_COLUMNS: Mapping[str, Sequence[str]] = {
    "code": ("code", "代码", "证券代码"),
    "name": ("name", "名称", "证券简称"),
}


def parse_symbols(raw: str | None) -> list[str]:
    if not raw:
        return []
    return [symbol.strip() for symbol in raw.split(",") if symbol.strip()]


def parse_datasets(raw: str) -> list[str]:
    datasets = [item.strip() for item in raw.split(",") if item.strip()]
    unknown = sorted(set(datasets) - SUPPORTED_DATASETS)
    if unknown:
        raise SystemExit(f"Unsupported datasets: {','.join(unknown)}")
    return datasets


def yyyymmdd(value: str | None) -> str:
    if value:
        return value.replace("-", "")
    return datetime.now(timezone.utc).strftime("%Y%m%d")


def normalize_columns(frame: Any, mapping: Mapping[str, Sequence[str]], preferred: Sequence[str]) -> Any:
    result = frame.copy()
    rename: dict[str, str] = {}
    for target, candidates in mapping.items():
        if target in result.columns:
            continue
        for source in candidates:
            if source in result.columns:
                rename[source] = target
                break

    if rename:
        result = result.rename(columns=rename)

    columns = [column for column in preferred if column in result.columns]
    return result.loc[:, columns]


def add_metadata(frame: Any, *, endpoint: str, akshare_version: str, fetched_at: str) -> Any:
    result = frame.copy()
    result["source"] = "akshare"
    result["endpoint"] = endpoint
    result["akshareVersion"] = akshare_version
    result["fetchedAt"] = fetched_at
    return result


def normalize_spot(frame: Any, *, snapshot_date: str) -> Any:
    result = normalize_columns(
        frame,
        SPOT_COLUMNS,
        (
            "code",
            "name",
            "close",
            "totalMarketCap",
            "floatMarketCap",
            "peTtm",
            "pb",
            "turnoverRate",
        ),
    )
    result.insert(0, "date", snapshot_date)
    return result


def normalize_daily(frame: Any, *, symbol: str) -> Any:
    result = normalize_columns(
        frame,
        DAILY_COLUMNS,
        ("date", "code", "open", "high", "low", "close", "volume", "amount", "turnoverRate"),
    )
    if "code" not in result.columns:
        result.insert(1, "code", symbol)
    if "adjClose" not in result.columns and "close" in result.columns:
        result["adjClose"] = result["close"]
    return result


def normalize_universe(frame: Any) -> Any:
    return normalize_columns(frame, UNIVERSE_COLUMNS, ("code", "name"))


def write_csv(frame: Any, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    frame.to_csv(path, index=False)
    print(f"wrote {path}")


def dry_run_plan(args: argparse.Namespace, datasets: Sequence[str], symbols: Sequence[str]) -> dict[str, Any]:
    actions: list[dict[str, str]] = []
    snapshot_date = yyyymmdd(args.end)
    for dataset in datasets:
        if dataset == "spot":
            actions.append({"dataset": dataset, "endpoint": "stock_zh_a_spot_em", "path": f"snapshots/spot_{snapshot_date}.csv"})
        elif dataset == "daily":
            for symbol in symbols:
                actions.append({"dataset": dataset, "endpoint": "stock_zh_a_hist", "symbol": symbol, "path": f"daily_bars/{symbol}.csv"})
        elif dataset == "universe":
            actions.append({"dataset": dataset, "endpoint": "stock_info_a_code_name", "path": "universe/a_share.csv"})
        elif dataset == "st":
            actions.append({"dataset": dataset, "endpoint": "stock_zh_a_st_em", "path": f"universe/st_{snapshot_date}.csv"})
        elif dataset == "news":
            for symbol in symbols:
                actions.append({"dataset": dataset, "endpoint": "stock_news_em", "symbol": symbol, "path": f"news/{symbol}.csv"})

    return {
        "dryRun": True,
        "outDir": str(args.out_dir),
        "datasets": list(datasets),
        "symbols": list(symbols),
        "start": args.start,
        "end": args.end,
        "actions": actions,
    }


def import_runtime_deps() -> tuple[Any, Any, str]:
    try:
        import akshare as ak  # type: ignore
        import pandas  # type: ignore
    except ImportError as exc:
        raise SystemExit(
            "Missing runtime dependencies. Use: uv run --with akshare --with pandas "
            "packages/data-akshare/scripts/export_akshare.py ..."
        ) from exc

    return ak, pandas, getattr(ak, "__version__", "unknown")


def export_spot(ak: Any, out_dir: Path, *, snapshot_date: str, akshare_version: str, fetched_at: str) -> None:
    endpoint = "stock_zh_a_spot_em"
    try:
        frame = ak.stock_zh_a_spot_em()
    except Exception as exc:
        endpoint = "stock_zh_a_spot"
        print(f"akshare stock_zh_a_spot_em failed, fallback to Sina stock_zh_a_spot: {exc}")
        frame = ak.stock_zh_a_spot()
    normalized = normalize_spot(frame, snapshot_date=snapshot_date)
    normalized = add_metadata(
        normalized,
        endpoint=endpoint,
        akshare_version=akshare_version,
        fetched_at=fetched_at,
    )
    write_csv(normalized, out_dir / "snapshots" / f"spot_{snapshot_date}.csv")


_JSONP_FETCH_JS = """
(secid) => new Promise((resolve, reject) => {
    const cb = 'kl_' + secid.replace('.','_') + '_' + Date.now();
    window[cb] = function(data) {
        const klines = (data.data || {}).klines || [];
        resolve(klines);
        delete window[cb];
    };
    const url = 'https://push2his.eastmoney.com/api/qt/stock/kline/get?cb=' + cb
        + '&secid=' + secid
        + '&ut=fa5fd1943c7b386f172d6893dbfba10b'
        + '&fields1=f1,f2,f3,f4,f5,f6'
        + '&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61'
        + '&klt=101&fqt=1&beg=0&end=20500101&lmt=1000000';
    const s = document.createElement('script');
    s.src = url;
    s.onerror = () => reject('script_error');
    document.head.appendChild(s);
    setTimeout(() => reject('timeout'), 25000);
})
"""

def fetch_daily_playwright(pandas: Any, symbol: str) -> Any:
    """Fetch full qfq daily kline via Playwright JSONP injection.

    push2his.eastmoney.com enforces TLS fingerprint checks that block all
    non-browser HTTP clients (curl, requests, playwright APIRequestContext).
    The workaround: navigate to an EastMoney quote page with a real Chromium
    browser, then inject a JSONP <script> tag from within the page so the
    request goes through the browser's own TLS stack.

    Requires playwright (uvx --with playwright ...) and proxy env var
    https_proxy/HTTPS_PROXY pointing to a local proxy (e.g. 127.0.0.1:1086).
    """
    try:
        from playwright.sync_api import sync_playwright  # type: ignore[import]
    except ImportError as exc:
        raise RuntimeError("playwright not installed; run: uvx --with playwright ...") from exc

    market_code = 1 if is_shanghai(symbol) else 0
    secid = f"{market_code}.{symbol}"
    page_code = ("sh" if is_shanghai(symbol) else "sz") + symbol
    proxy_url = (
        os.environ.get("https_proxy")
        or os.environ.get("HTTPS_PROXY")
        or os.environ.get("http_proxy")
        or os.environ.get("HTTP_PROXY")
    )

    with sync_playwright() as pw:
        launch_kwargs: dict[str, Any] = {
            "headless": True,
            "args": ["--disable-blink-features=AutomationControlled"],
        }
        if proxy_url:
            launch_kwargs["proxy"] = {"server": proxy_url}

        browser = pw.chromium.launch(**launch_kwargs)
        ctx = browser.new_context(
            user_agent=(
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"
            ),
            extra_http_headers={
                "sec-ch-ua": '"Google Chrome";v="125", "Chromium";v="125", "Not/A)Brand";v="24"',
                "sec-ch-ua-mobile": "?0",
                "sec-ch-ua-platform": '"macOS"',
            },
        )
        page = ctx.new_page()
        try:
            page.goto(
                f"https://quote.eastmoney.com/{page_code}.html",
                wait_until="domcontentloaded",
                timeout=25000,
            )
            page.wait_for_timeout(1500)
            klines: list[str] = page.evaluate(_JSONP_FETCH_JS, secid)
        finally:
            browser.close()

    if not klines:
        return pandas.DataFrame()
    frame = pandas.DataFrame([item.split(",") for item in klines])
    frame["股票代码"] = symbol
    frame.columns = ["日期", "开盘", "收盘", "最高", "最低", "成交量", "成交额", "振幅", "涨跌幅", "涨跌额", "换手率", "股票代码"]
    for col in ["开盘", "收盘", "最高", "最低", "成交量", "成交额", "振幅", "涨跌幅", "涨跌额", "换手率"]:
        frame[col] = pandas.to_numeric(frame[col], errors="coerce")
    return frame[["日期", "股票代码", "开盘", "收盘", "最高", "最低", "成交量", "成交额", "换手率"]]


def fetch_daily_direct(pandas: Any, symbol: str, *, start: str, end: str) -> Any:
    """Direct HTTP kline — kept as reference but blocked by push2his TLS fingerprinting.

    In practice this always raises ConnectionResetError / RemoteDisconnected on
    non-datacenter IPs. Use fetch_daily_playwright instead.
    """
    market_code = 1 if is_shanghai(symbol) else 0
    params = {
        "fields1": "f1,f2,f3,f4,f5,f6",
        "fields2": "f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f116",
        "ut": "fa5fd1943c7b386f172d6893dbfba10b",
        "klt": "101",
        "fqt": "1",
        "secid": f"{market_code}.{symbol}",
        "beg": start,
        "end": end,
    }
    url = "https://push2his.eastmoney.com/api/qt/stock/kline/get?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0", "Referer": "https://quote.eastmoney.com/"})
    with urllib.request.urlopen(req, timeout=20) as response:
        data_json = json.loads(response.read().decode("utf-8"))
    klines = ((data_json.get("data") or {}).get("klines") or [])
    if not klines:
        return pandas.DataFrame()
    frame = pandas.DataFrame([item.split(",") for item in klines])
    frame["股票代码"] = symbol
    frame.columns = ["日期", "开盘", "收盘", "最高", "最低", "成交量", "成交额", "振幅", "涨跌幅", "涨跌额", "换手率", "股票代码"]
    for column in ["开盘", "收盘", "最高", "最低", "成交量", "成交额", "振幅", "涨跌幅", "涨跌额", "换手率"]:
        frame[column] = pandas.to_numeric(frame[column], errors="coerce")
    return frame[["日期", "股票代码", "开盘", "收盘", "最高", "最低", "成交量", "成交额", "换手率"]]


def fetch_daily_tencent(pandas: Any, symbol: str, *, start: str, end: str) -> Any:
    """Tencent ifzq kline, used when EastMoney endpoints are unreachable.

    Returns qfq daily bars, capped at 640 rows per request by the upstream API.
    Row format: [date, open, close, high, low, volume, ...].
    """
    prefix = "sh" if is_shanghai(symbol) else "sz"
    start_dash = f"{start[:4]}-{start[4:6]}-{start[6:]}"
    end_dash = f"{end[:4]}-{end[4:6]}-{end[6:]}"
    param = f"{prefix}{symbol},day,{start_dash},{end_dash},640,qfq"
    url = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=" + urllib.parse.quote(param)
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=20) as response:
        data_json = json.loads(response.read().decode("utf-8"))
    payload = (data_json.get("data") or {}).get(f"{prefix}{symbol}") or {}
    rows = payload.get("qfqday") or payload.get("day") or []
    if not rows:
        return pandas.DataFrame()
    frame = pandas.DataFrame([row[:6] for row in rows], columns=["日期", "开盘", "收盘", "最高", "最低", "成交量"])
    for column in ["开盘", "收盘", "最高", "最低", "成交量"]:
        frame[column] = pandas.to_numeric(frame[column], errors="coerce")
    frame["成交额"] = 0.0
    frame["股票代码"] = symbol
    return frame[["日期", "股票代码", "开盘", "收盘", "最高", "最低", "成交量", "成交额"]]


def export_daily(
    ak: Any,
    out_dir: Path,
    *,
    symbols: Iterable[str],
    start: str,
    end: str,
    pandas: Any,
    akshare_version: str,
    fetched_at: str,
) -> None:
    for symbol in symbols:
        endpoint = "fund_etf_hist_em" if is_etf(symbol) else "stock_zh_a_hist"
        try:
            if is_etf(symbol):
                frame = ak.fund_etf_hist_em(
                    symbol=symbol,
                    period="daily",
                    start_date=start,
                    end_date=end,
                    adjust="qfq",
                )
            else:
                frame = ak.stock_zh_a_hist(
                    symbol=symbol,
                    period="daily",
                    start_date=start,
                    end_date=end,
                    adjust="qfq",
                )
        except Exception as exc:
            print(f"akshare daily history failed for {symbol}, fallback to Playwright JSONP: {exc}")
            try:
                frame = fetch_daily_playwright(pandas, symbol)
                endpoint = "eastmoney_playwright_jsonp"
            except Exception as pw_exc:
                print(f"Playwright JSONP failed for {symbol}, fallback to Tencent: {pw_exc}")
                frame = fetch_daily_tencent(pandas, symbol, start=start, end=end)
                endpoint = "tencent_ifzq_kline"
        normalized = normalize_daily(frame, symbol=symbol)
        normalized = add_metadata(
            normalized,
            endpoint=endpoint,
            akshare_version=akshare_version,
            fetched_at=fetched_at,
        )
        write_csv(normalized, out_dir / "daily_bars" / f"{symbol}.csv")


def export_universe(ak: Any, out_dir: Path, *, akshare_version: str, fetched_at: str) -> None:
    frame = ak.stock_info_a_code_name()
    normalized = normalize_universe(frame)
    normalized = add_metadata(
        normalized,
        endpoint="stock_info_a_code_name",
        akshare_version=akshare_version,
        fetched_at=fetched_at,
    )
    write_csv(normalized, out_dir / "universe" / "a_share.csv")


NEWS_COLUMNS: Mapping[str, Sequence[str]] = {
    "code": ("关键词", "代码", "code"),
    "title": ("新闻标题", "title"),
    "content": ("新闻内容", "content"),
    "publishTime": ("发布时间", "publishTime"),
    "newsSource": ("文章来源", "newsSource"),
    "url": ("新闻链接", "url"),
}


def fetch_news_sina(pandas: Any, symbol: str, *, pages: int = 3) -> Any:
    """Sina per-stock news list, used when EastMoney stock_news_em is unreachable."""
    import re

    prefix = "sh" if is_shanghai(symbol) else "sz"
    pattern = re.compile(
        r"(\d{4}-\d{2}-\d{2})&nbsp;(\d{2}:\d{2})&nbsp;&nbsp;<a target='_blank' href='([^']+)'>([^<]+)</a>"
    )
    rows: list[dict[str, str]] = []
    for page in range(1, pages + 1):
        url = (
            f"https://vip.stock.finance.sina.com.cn/corp/go.php/vCB_AllNewsStock/"
            f"symbol/{prefix}{symbol}.phtml?Page={page}"
        )
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=20) as response:
            html = response.read().decode("gb18030", errors="ignore")
        for date, time, link, title in pattern.findall(html):
            rows.append(
                {
                    "code": symbol,
                    "title": title.strip(),
                    "content": "",
                    "publishTime": f"{date} {time}:00",
                    "newsSource": "sina",
                    "url": link,
                }
            )
    return pandas.DataFrame(rows, columns=["code", "title", "content", "publishTime", "newsSource", "url"])


def export_news(
    ak: Any,
    out_dir: Path,
    *,
    symbols: Iterable[str],
    pandas: Any,
    akshare_version: str,
    fetched_at: str,
) -> None:
    for symbol in symbols:
        frames = []
        endpoints = []
        try:
            em = ak.stock_news_em(symbol=symbol)
            em = normalize_columns(
                em,
                NEWS_COLUMNS,
                ("code", "title", "content", "publishTime", "newsSource", "url"),
            )
            frames.append(em)
            endpoints.append("stock_news_em")
        except Exception as exc:
            print(f"akshare stock_news_em failed for {symbol}: {exc}")
        try:
            sina = fetch_news_sina(pandas, symbol, pages=5)
            if len(sina) > 0:
                frames.append(sina)
                endpoints.append("sina_stock_news")
        except Exception as sina_exc:
            print(f"Sina news failed for {symbol}: {sina_exc}")
        if not frames:
            print(f"no news source available for {symbol}")
            continue
        frame = pandas.concat(frames, ignore_index=True)
        frame = frame.drop_duplicates(subset=["title"]).sort_values("publishTime", ascending=False)
        frame["code"] = symbol
        frame = add_metadata(
            frame,
            endpoint="+".join(endpoints),
            akshare_version=akshare_version,
            fetched_at=fetched_at,
        )
        write_csv(frame, out_dir / "news" / f"{symbol}.csv")


def export_st(ak: Any, out_dir: Path, *, snapshot_date: str, akshare_version: str, fetched_at: str) -> None:
    endpoint = "stock_zh_a_st_em"
    try:
        frame = ak.stock_zh_a_st_em()
        normalized = normalize_spot(frame, snapshot_date=snapshot_date)
    except Exception as exc:
        endpoint = "stock_zh_a_spot"
        print(f"akshare stock_zh_a_st_em failed, fallback to filtering Sina stock_zh_a_spot: {exc}")
        frame = ak.stock_zh_a_spot()
        if "名称" in frame.columns:
            frame = frame[frame["名称"].astype(str).str.contains("ST", case=False, na=False)]
        normalized = normalize_spot(frame, snapshot_date=snapshot_date)
    normalized = add_metadata(
        normalized,
        endpoint=endpoint,
        akshare_version=akshare_version,
        fetched_at=fetched_at,
    )
    write_csv(normalized, out_dir / "universe" / f"st_{snapshot_date}.csv")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Export AkShare A-share data into ReQuant local snapshots.")
    parser.add_argument("--symbols", help="Comma-separated symbols, required for daily exports.")
    parser.add_argument("--start", required=True, help="Start date in YYYYMMDD or YYYY-MM-DD.")
    parser.add_argument("--end", required=True, help="End date in YYYYMMDD or YYYY-MM-DD.")
    parser.add_argument("--out-dir", required=True, type=Path, help="Output directory for normalized CSV files.")
    parser.add_argument(
        "--datasets",
        default="spot,daily,universe,st",
        help="Comma-separated datasets: spot,daily,universe,st,news.",
    )
    parser.add_argument("--dry-run", action="store_true", help="Print the export plan without importing AkShare.")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    symbols = parse_symbols(args.symbols)
    datasets = parse_datasets(args.datasets)

    if args.dry_run:
        print(json.dumps(dry_run_plan(args, datasets, symbols), ensure_ascii=False, indent=2))
        return 0

    if ("daily" in datasets or "news" in datasets) and not symbols:
        raise SystemExit("--symbols is required when exporting daily or news data")

    disable_proxy_env()
    ak, pandas, akshare_version = import_runtime_deps()
    snapshot_date = yyyymmdd(args.end)
    fetched_at = datetime.now(timezone.utc).isoformat()
    start = yyyymmdd(args.start)
    end = yyyymmdd(args.end)

    for dataset in datasets:
        if dataset == "spot":
            export_spot(ak, args.out_dir, snapshot_date=snapshot_date, akshare_version=akshare_version, fetched_at=fetched_at)
        elif dataset == "daily":
            export_daily(
                ak,
                args.out_dir,
                symbols=symbols,
                start=start,
                end=end,
                pandas=pandas,
                akshare_version=akshare_version,
                fetched_at=fetched_at,
            )
        elif dataset == "universe":
            export_universe(ak, args.out_dir, akshare_version=akshare_version, fetched_at=fetched_at)
        elif dataset == "st":
            export_st(ak, args.out_dir, snapshot_date=snapshot_date, akshare_version=akshare_version, fetched_at=fetched_at)
        elif dataset == "news":
            export_news(ak, args.out_dir, symbols=symbols, pandas=pandas, akshare_version=akshare_version, fetched_at=fetched_at)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
