import json
import os
import asyncio

OUT_DIR = "/Users/xyw/.gemini/antigravity/scratch/etf-flow-observatory/data"
FOCUS_OUT = os.path.join(OUT_DIR, "tushare_focus_raw.json")
BROAD_OUT = os.path.join(OUT_DIR, "tushare_broad_2026.json")
ETF_BASIC_PATH = os.path.join(OUT_DIR, "etf_basic.json")

FOCUS_ETFS = [
    "159915.SZ", "588000.SH", "159352.SZ", "563360.SH", "159338.SZ",
    "512100.SH", "159361.SZ", "588080.SH", "510300.SH", "510500.SH",
    "159949.SZ", "159845.SZ", "510050.SH", "159952.SZ", "512050.SH",
    "560010.SH", "159919.SZ", "510310.SH", "159633.SZ", "510210.SH",
]

BROAD_INDEX_MAP = {
    "000300.SH": "沪深300",
    "000852.SH": "中证1000",
    "000905.SH": "中证500",
    "000688.SH": "科创50",
    "000510.SH": "中证A500",
    "399006.SZ": "创业板指",
    "000016.SH": "上证50",
    "399673.SZ": "创业板50",
    "931643.CSI": "双创50",
    "932000.CSI": "中证2000",
    "399303.SZ": "国证2000",
    # 其他宽基
    "930050.CSI": "其他宽基",
    "000903.SH": "其他宽基",
    "000680.SH": "其他宽基",
    "000698.SH": "其他宽基",
    "000699.SH": "其他宽基",
    "399330.SZ": "其他宽基",
    "399102.SZ": "其他宽基",
    "000010.SH": "其他宽基",
    "000001.SH": "其他宽基",
    "399001.SZ": "其他宽基",
    "000906.SH": "其他宽基",
    "399005.SZ": "其他宽基",
    "000009.SH": "其他宽基",
    "399311.SZ": "其他宽基",
    "000852.CSI": "中证1000",
}

def parse_mcp_json(raw_str):
    if not raw_str:
        return []
    s = raw_str.strip()
    if s.startswith("The output was large and was saved to:"):
        fpath = s.split("file://", 1)[1].strip()
        with open(fpath, "r", encoding="utf-8") as f:
            return json.load(f)
    return json.loads(s)

async def mcp_call(tool_name, arguments, retries=3):
    for attempt in range(retries):
        try:
            res = await call_tool(
                "call_mcp_tool",
                ServerName="tushareMcp",
                ToolName=tool_name,
                Arguments=arguments,
            )
            return parse_mcp_json(res)
        except Exception as e:
            if attempt == retries - 1:
                log(f"FAILED {tool_name} {arguments}: {e}")
                return []
            await asyncio.sleep(0.8 * (attempt + 1))

phase("Fetch SSE Composite & 20 Focus ETFs (2023-10-01 to 2026-12-05)")
idx_rows = await mcp_call("index_daily", {
    "ts_code": "000001.SH",
    "start_date": "20231001",
    "end_date": "20261205",
})
log(f"000001.SH index_daily rows: {len(idx_rows)}")

sem = asyncio.Semaphore(5)

async def fetch_focus_one(code):
    async with sem:
        daily = await mcp_call("fund_daily", {
            "ts_code": code,
            "start_date": "20231001",
            "end_date": "20261205",
        })
        share = await mcp_call("etf_share_size", {
            "ts_code": code,
            "start_date": "20231001",
            "end_date": "20261205",
            "fields": ["trade_date", "ts_code", "etf_name", "total_share", "total_size", "nav", "close"],
        })
        return code, daily, share

focus_results = await parallel(FOCUS_ETFS, fetch_focus_one)
focus_daily = {}
focus_share = {}
for code, d, s in focus_results:
    focus_daily[code] = d
    focus_share[code] = s
log(f"Fetched 20 focus ETFs: daily_counts={[len(focus_daily[c]) for c in FOCUS_ETFS[:5]]}, share_counts={[len(focus_share[c]) for c in FOCUS_ETFS[:5]]}")

with open(FOCUS_OUT, "w", encoding="utf-8") as f:
    json.dump({
        "index_daily": idx_rows,
        "fund_daily": focus_daily,
        "etf_share_size": focus_share,
    }, f)
log(f"Saved {FOCUS_OUT}")

phase("Fetch 2026 Broad-Based ETF Share/Size by Trade Date")
with open(ETF_BASIC_PATH, "r", encoding="utf-8") as f:
    etf_basic = json.load(f)

code_to_cat = {}
for item in etf_basic:
    if item.get("etf_type") != "纯境内":
        continue
    ic = item.get("index_code")
    if ic in BROAD_INDEX_MAP:
        code_to_cat[item["ts_code"]] = BROAD_INDEX_MAP[ic]
log(f"Mapped {len(code_to_cat)} domestic broad-based ETFs across 12 categories")

# Get trading dates from index_daily (include last date of 2025 as anchor for 2026-01-05 diff)
all_dates = sorted(set(r["trade_date"] for r in idx_rows))
dates_2025 = [d for d in all_dates if d < "20260101"]
dates_2026 = [d for d in all_dates if d >= "20260101"]
target_dates = ([dates_2025[-1]] if dates_2025 else []) + dates_2026
log(f"Fetching etf_share_size for {len(target_dates)} dates ({target_dates[0]}..{target_dates[-1]})")

sem_broad = asyncio.Semaphore(6)

async def fetch_broad_date(dt):
    async with sem_broad:
        rows = await mcp_call("etf_share_size", {
            "trade_date": dt,
            "fields": ["trade_date", "ts_code", "total_share", "total_size", "nav", "close"],
        })
        filtered = []
        for r in rows:
            cat = code_to_cat.get(r.get("ts_code"))
            if cat:
                filtered.append({
                    "ts_code": r["ts_code"],
                    "cat": cat,
                    "total_share": r.get("total_share"),
                    "total_size": r.get("total_size"),
                    "nav": r.get("nav"),
                    "close": r.get("close"),
                })
        return dt, filtered

broad_results = await parallel(target_dates, fetch_broad_date)
broad_by_date = {dt: rows for dt, rows in broad_results}
non_empty = sum(1 for v in broad_by_date.values() if len(v) > 0)
log(f"Fetched broad dates: {non_empty}/{len(target_dates)} non-empty")

with open(BROAD_OUT, "w", encoding="utf-8") as f:
    json.dump({
        "code_to_cat": code_to_cat,
        "by_date": broad_by_date,
    }, f)
log(f"Saved {BROAD_OUT}")
print("TUSHARE_FETCH_DONE")
