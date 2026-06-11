# ReQuant AkShare Exporter

This package is the manual collection entry point for free A-share factor data.
It is intentionally outside the TypeScript engine runtime: AkShare may access
public websites and its upstream fields can change, so CI and backtests should
consume local snapshots or fixtures instead of live network calls.

## Dry Run

`--dry-run` prints the export plan and does not import `akshare` or `pandas`.

```bash
python3 packages/data-akshare/scripts/export_akshare.py \
  --dry-run \
  --symbols 000001 \
  --start 20240101 \
  --end 20240131 \
  --out-dir /tmp/requant-akshare-demo
```

## Manual Collection

Run network collection manually with `uv`:

```bash
uv run --with akshare --with pandas packages/data-akshare/scripts/export_akshare.py \
  --symbols 000001,600519 \
  --start 20240101 \
  --end 20240131 \
  --out-dir data/factors/akshare \
  --datasets spot,daily,universe,st
```

Supported datasets:

- `spot`: `stock_zh_a_spot_em`, exported to `snapshots/spot_YYYYMMDD.csv`.
- `daily`: `stock_zh_a_hist`, exported per symbol to `daily_bars/{symbol}.csv`.
- `universe`: `stock_info_a_code_name`, exported to `universe/a_share.csv`.
- `st`: `stock_zh_a_st_em`, exported to `universe/st_YYYYMMDD.csv`.

Large exported data files should not be committed. Keep only small fixtures when
tests need them.
