#!/usr/bin/env python3
"""
Incremental Tushare data merger & coverage auditor for ETF Flow Observatory.

Usage:
  # Check latest dates & gaps
  python3 scripts/merge_tushare_daily.py --status

  # Merge downloaded Tushare MCP JSON outputs (each flag accepts 1+ file paths)
  python3 scripts/merge_tushare_daily.py \
    --index-daily /path/to/index.json \
    --fund-daily /path/to/fd1.json /path/to/fd2.json \
    --etf-share-size /path/to/ss1.json
"""
import argparse
import json
import os
from collections import defaultdict

BASE_DIR = "/Users/xyw/.gemini/antigravity/scratch/etf-flow-observatory"
DATA_DIR = os.path.join(BASE_DIR, "data")
FOCUS_RAW = os.path.join(DATA_DIR, "tushare_focus_raw.json")
BROAD_RAW = os.path.join(DATA_DIR, "tushare_broad_2026.json")

FOCUS_ETFS = [
    "159915.SZ", "588000.SH", "159352.SZ", "563360.SH", "159338.SZ",
    "512100.SH", "159361.SZ", "588080.SH", "510300.SH", "510500.SH",
    "159949.SZ", "159845.SZ", "510050.SH", "159952.SZ", "512050.SH",
    "560010.SH", "159919.SZ", "510310.SH", "159633.SZ", "510210.SH",
]
FOCUS_SET = set(FOCUS_ETFS)


def load_rows(path_or_json):
    if os.path.exists(path_or_json):
        with open(path_or_json, "r", encoding="utf-8") as f:
            raw = f.read().strip()
    else:
        raw = path_or_json.strip()
    if not raw:
        return []
    data = json.loads(raw)
    return data if isinstance(data, list) else [data]


def print_status():
    with open(FOCUS_RAW, "r", encoding="utf-8") as f:
        focus = json.load(f)
    with open(BROAD_RAW, "r", encoding="utf-8") as f:
        broad = json.load(f)

    idx_dates = sorted({r["trade_date"] for r in focus.get("index_daily", [])})
    fd_counts = defaultdict(int)
    for c in FOCUS_ETFS:
        for r in focus.get("fund_daily", {}).get(c, []):
            fd_counts[r["trade_date"]] += 1
    ss_counts = defaultdict(int)
    for c in FOCUS_ETFS:
        for r in focus.get("etf_share_size", {}).get(c, []):
            ss_counts[r["trade_date"]] += 1

    b_by_date = broad.get("by_date", {})
    total_broad = len(broad.get("code_to_cat", {}))

    recent = sorted(set(idx_dates[-5:]) | set(sorted(fd_counts.keys())[-5:]) | set(sorted(ss_counts.keys())[-5:]))
    print(f"index_daily max: {idx_dates[-1] if idx_dates else None} (total={len(idx_dates)})")
    print(f"fund_daily  max: {max(fd_counts.keys()) if fd_counts else None}")
    print(f"share_size  max: {max(ss_counts.keys()) if ss_counts else None}")
    print(f"broad       max: {max(b_by_date.keys()) if b_by_date else None} (total_days={len(b_by_date)}, universe={total_broad})")
    print("Recent dates coverage:")
    for d in recent:
        has_idx = "Y" if d in idx_dates else "N"
        print(f"  {d}: index={has_idx}, focus_daily={fd_counts.get(d, 0)}/20, focus_share={ss_counts.get(d, 0)}/20, broad_share={len(b_by_date.get(d, []))}/{total_broad}")


def merge_files(index_files, fund_files, share_files):
    with open(FOCUS_RAW, "r", encoding="utf-8") as f:
        focus = json.load(f)
    with open(BROAD_RAW, "r", encoding="utf-8") as f:
        broad = json.load(f)

    changed_focus = False
    changed_broad = False

    if index_files:
        idx_map = {r["trade_date"]: r for r in focus.get("index_daily", [])}
        added = []
        for p in index_files:
            for r in load_rows(p):
                if r.get("ts_code") == "000001.SH" and r.get("trade_date"):
                    idx_map[str(r["trade_date"])] = r
                    added.append(str(r["trade_date"]))
        if added:
            focus["index_daily"] = [idx_map[d] for d in sorted(idx_map.keys(), reverse=True)]
            changed_focus = True
            print(f"Merged index_daily dates: {sorted(set(added))}")

    if fund_files:
        by_code = defaultdict(dict)
        for p in fund_files:
            for r in load_rows(p):
                c = r.get("ts_code")
                d = str(r.get("trade_date", ""))
                if c in FOCUS_SET and d:
                    by_code[c][d] = r
        if by_code:
            dates_seen = set()
            for code in FOCUS_ETFS:
                if code not in by_code:
                    continue
                cur = {str(r["trade_date"]): r for r in focus.get("fund_daily", {}).get(code, [])}
                cur.update(by_code[code])
                dates_seen.update(by_code[code].keys())
                focus["fund_daily"][code] = [cur[d] for d in sorted(cur.keys(), reverse=True)]
            changed_focus = True
            print(f"Merged fund_daily for {len(by_code)}/20 focus ETFs across dates {sorted(dates_seen)}")

    if share_files:
        focus_by_code = defaultdict(dict)
        broad_by_date = defaultdict(dict)
        code_to_cat = broad.get("code_to_cat", {})
        for p in share_files:
            for r in load_rows(p):
                c = r.get("ts_code")
                d = str(r.get("trade_date", ""))
                if not c or not d:
                    continue
                if c in FOCUS_SET:
                    focus_by_code[c][d] = r
                cat = code_to_cat.get(c)
                if cat:
                    broad_by_date[d][c] = {
                        "ts_code": c,
                        "cat": cat,
                        "total_share": r.get("total_share"),
                        "total_size": r.get("total_size"),
                        "nav": r.get("nav"),
                        "close": r.get("close"),
                    }

        if focus_by_code:
            dates_seen = set()
            for code in FOCUS_ETFS:
                if code not in focus_by_code:
                    continue
                cur = {str(r["trade_date"]): r for r in focus.get("etf_share_size", {}).get(code, [])}
                cur.update(focus_by_code[code])
                dates_seen.update(focus_by_code[code].keys())
                focus["etf_share_size"][code] = [cur[d] for d in sorted(cur.keys(), reverse=True)]
            changed_focus = True
            print(f"Merged etf_share_size for {len(focus_by_code)}/20 focus ETFs across dates {sorted(dates_seen)}")

        if broad_by_date:
            for d, cmap in broad_by_date.items():
                existing = {r["ts_code"]: r for r in broad.get("by_date", {}).get(d, [])}
                existing.update(cmap)
                broad["by_date"][d] = [existing[c] for c in sorted(existing.keys())]
            broad["by_date"] = {k: broad["by_date"][k] for k in sorted(broad["by_date"].keys())}
            changed_broad = True
            summary = {d: len(broad["by_date"][d]) for d in sorted(broad_by_date.keys())}
            print(f"Merged broad etf_share_size: {summary} (universe={len(code_to_cat)})")

    if changed_focus:
        with open(FOCUS_RAW, "w", encoding="utf-8") as f:
            json.dump(focus, f)
        print(f"Saved {FOCUS_RAW}")
    if changed_broad:
        with open(BROAD_RAW, "w", encoding="utf-8") as f:
            json.dump(broad, f)
        print(f"Saved {BROAD_RAW}")


def main():
    parser = argparse.ArgumentParser(description="Merge Tushare MCP daily JSON outputs cleanly.")
    parser.add_argument("--status", action="store_true", help="Print current coverage status")
    parser.add_argument("--index-daily", nargs="*", default=[], help="JSON file(s) or strings for index_daily")
    parser.add_argument("--fund-daily", nargs="*", default=[], help="JSON file(s) or strings for fund_daily")
    parser.add_argument("--etf-share-size", nargs="*", default=[], help="JSON file(s) or strings for etf_share_size")
    args = parser.parse_args()

    if args.index_daily or args.fund_daily or args.etf_share_size:
        merge_files(args.index_daily, args.fund_daily, args.etf_share_size)
    if args.status or not (args.index_daily or args.fund_daily or args.etf_share_size):
        print_status()


if __name__ == "__main__":
    main()
