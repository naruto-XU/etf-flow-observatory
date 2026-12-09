#!/usr/bin/env python3
"""
Build unified dashboard snapshot JSON from Tushare (primary) and Wind (minute supplement).
"""
import json
import os
from collections import defaultdict
from datetime import datetime, timezone, timedelta

BASE_DIR = "/Users/xyw/.gemini/antigravity/scratch/etf-flow-observatory"
DATA_DIR = os.path.join(BASE_DIR, "data")
FOCUS_RAW = os.path.join(DATA_DIR, "tushare_focus_raw.json")
BROAD_RAW = os.path.join(DATA_DIR, "tushare_broad_2026.json")
WIND_RAW = os.path.join(DATA_DIR, "wind_minute_raw.json")
WIND_FLOW_RAW = os.path.join(DATA_DIR, "wind_latest_flow.json")
ETF_BASIC = os.path.join(DATA_DIR, "etf_basic.json")
OUT_TUSHARE = os.path.join(DATA_DIR, "tushare_snapshot.json")

FOCUS_META = [
    ("159915.SZ", "易方达创业板ETF"),
    ("588000.SH", "华夏上证科创板50成份ETF"),
    ("159352.SZ", "南方中证A500ETF"),
    ("563360.SH", "华泰柏瑞中证A500ETF"),
    ("159338.SZ", "国泰中证A500ETF"),
    ("512100.SH", "南方中证1000ETF"),
    ("159361.SZ", "易方达中证A500ETF"),
    ("588080.SH", "易方达上证科创板50成份ETF"),
    ("510300.SH", "华泰柏瑞沪深300ETF"),
    ("510500.SH", "南方中证500ETF"),
    ("159949.SZ", "华安创业板50ETF"),
    ("159845.SZ", "华夏中证1000ETF"),
    ("510050.SH", "华夏上证50ETF"),
    ("159952.SZ", "广发创业板ETF"),
    ("512050.SH", "华夏中证A500ETF"),
    ("560010.SH", "广发中证1000ETF"),
    ("159919.SZ", "嘉实沪深300ETF"),
    ("510310.SH", "易方达沪深300ETF"),
    ("159633.SZ", "易方达中证1000ETF"),
    ("510210.SH", "富国上证综指ETF"),
]

BROAD_CATEGORIES = [
    "沪深300", "中证1000", "中证500", "科创50", "中证A500", "创业板指",
    "上证50", "其他宽基", "创业板50", "双创50", "中证2000", "国证2000",
]

SLOTS_15M = [
    "09:45", "10:00", "10:15", "10:30", "10:45", "11:00", "11:15", "11:30",
    "13:15", "13:30", "13:45", "14:00", "14:15", "14:30", "14:45", "15:00",
]

def fmt_date(d):
    if not d:
        return ""
    s = str(d).replace("-", "")
    if len(s) == 8:
        return f"{s[:4]}-{s[4:6]}-{s[6:8]}"
    return str(d)

def is_excluded_support_date(dt_iso):
    if "2024-09-24" <= dt_iso <= "2024-10-18":
        return True
    if "2026-01-14" <= dt_iso <= "2026-01-30":
        return True
    if dt_iso in ("2026-02-02", "2026-02-13", "2026-02-26"):
        return True
    return False

def safe_float(v):
    if v is None or v == "":
        return None
    try:
        return float(v)
    except Exception:
        return None

def build_intraday(wind_raw, idx_by_date, basket_by_date):
    if not wind_raw:
        return None
    latest_date = wind_raw.get("latest_date", "2026-12-04")
    # Find prev_close of SSE Composite from Tushare index_daily
    sorted_idx_dates = sorted(idx_by_date.keys())
    prev_dates = [d for d in sorted_idx_dates if d < latest_date]
    prev_date = prev_dates[-1] if prev_dates else None
    prev_close = idx_by_date[prev_date]["close"] if prev_date else None

    # 1. Minute series (1min)
    idx_1m = {}
    if wind_raw.get("index_1min") and wind_raw["index_1min"].get("rows"):
        for r in wind_raw["index_1min"]["rows"]:
            # TIME like "2026-12-04T09:30:00.000+08:00"
            t = str(r[0])[11:16]
            idx_1m[t] = safe_float(r[2])  # MATCH

    etf_1m_by_time = defaultdict(lambda: [0.0, 0])
    etf_1m_map = wind_raw.get("etf_1min", {})
    etf_1m_valid_codes = set()
    for code, tbl in etf_1m_map.items():
        if not tbl or not tbl.get("rows"):
            continue
        has_latest = False
        for r in tbl["rows"]:
            dt = str(r[0])[:10]
            if dt != latest_date:
                continue
            t = str(r[0])[11:16]
            turn = safe_float(r[5])  # TURNOVER in 元
            if turn is not None:
                etf_1m_by_time[t][0] += turn / 1e8
                etf_1m_by_time[t][1] += 1
                has_latest = True
        if has_latest:
            etf_1m_valid_codes.add(code)

    all_times = sorted(set(idx_1m.keys()) | set(etf_1m_by_time.keys()))
    minute_rows = []
    for t in all_times:
        if t < "09:30" or t > "15:00":
            continue
        turn_val, cov = etf_1m_by_time.get(t, [0.0, 0])
        minute_rows.append({
            "time": t,
            "turnover": round(turn_val, 3),
            "index": round(idx_1m[t], 2) if t in idx_1m and idx_1m[t] is not None else None,
            "covered": cov,
        })

    cutoff_time = minute_rows[-1]["time"] if minute_rows else "15:00"

    # 2. 15-min cumulative & typical case comparison
    # Aggregate basket 15-min turnover by (date, slot)
    day_slot_turn = defaultdict(lambda: defaultdict(float))
    day_slot_cov = defaultdict(lambda: defaultdict(int))
    etf_15m_map = wind_raw.get("etf_15min", {})
    etf_15m_valid_latest = set()
    for code, tbl in etf_15m_map.items():
        if not tbl or not tbl.get("rows"):
            continue
        for r in tbl["rows"]:
            dt = str(r[0])[:10]
            slot = str(r[0])[11:16]
            if slot not in SLOTS_15M:
                continue
            turn = safe_float(r[5])
            if turn is not None:
                day_slot_turn[dt][slot] += turn / 1e8
                day_slot_cov[dt][slot] += 1
                if dt == latest_date:
                    etf_15m_valid_latest.add(code)

    # Fallback: if any ETF is missing 15min on latest_date but has 1min on latest_date, roll up 1min -> 15min slots
    def map_1m_to_15m_slot(t_str):
        for s in SLOTS_15M:
            if t_str <= s:
                return s
        return "15:00"

    rolled_up_15m = []
    for code in sorted(etf_1m_valid_codes - etf_15m_valid_latest):
        tbl = etf_1m_map.get(code)
        if not tbl or not tbl.get("rows"):
            continue
        slot_acc = defaultdict(float)
        for r in tbl["rows"]:
            if str(r[0])[:10] != latest_date:
                continue
            t = str(r[0])[11:16]
            if t < "09:30" or t > "15:00":
                continue
            turn = safe_float(r[5])
            if turn is not None:
                slot_acc[map_1m_to_15m_slot(t)] += turn / 1e8
        if slot_acc:
            for s, v in slot_acc.items():
                day_slot_turn[latest_date][s] += v
                day_slot_cov[latest_date][s] += 1
            rolled_up_15m.append(code)
    if rolled_up_15m:
        print(f"[WARN] Rolled up 1min->15min on {latest_date} for missing 15min ETFs: {rolled_up_15m}")

    # SSE Composite 15-min close & open by (date, slot)
    idx_15m_close = defaultdict(dict)
    idx_15m_open = {}
    if wind_raw.get("index_15min") and wind_raw["index_15min"].get("rows"):
        for r in wind_raw["index_15min"]["rows"]:
            dt = str(r[0])[:10]
            slot = str(r[0])[11:16]
            op = safe_float(r[1])
            cl = safe_float(r[2])
            if slot == "09:45" and op is not None and dt not in idx_15m_open:
                idx_15m_open[dt] = op
            if slot in SLOTS_15M and cl is not None:
                idx_15m_close[dt][slot] = cl

    hist_days = sorted(d for d in day_slot_turn.keys() if d < latest_date)
    prev_15_date = hist_days[-1] if hist_days else None
    last20_days = hist_days[-20:] if len(hist_days) >= 1 else []

    def cum_series(dt):
        if not dt or dt not in day_slot_turn:
            return [None] * len(SLOTS_15M)
        acc = 0.0
        out = []
        for s in SLOTS_15M:
            if s in day_slot_turn[dt]:
                acc += day_slot_turn[dt][s]
                out.append(round(acc, 2))
            else:
                out.append(None)
        return out

    today_cum = cum_series(latest_date)
    prev_cum = cum_series(prev_15_date)
    avg20_cum = []
    for i, s in enumerate(SLOTS_15M):
        vals = []
        for d in last20_days:
            cs = cum_series(d)
            if cs[i] is not None:
                vals.append(cs[i])
        avg20_cum.append(round(sum(vals) / len(vals), 2) if vals else None)

    # Typical case days (volume/inflow spike: abs(net_flow) > 100 or net_flow > 100) vs normal days
    # Check net_flow > 100 first; if < 5 days, use abs(net_flow) > 100 or top 40% turnover
    case_days = [d for d in hist_days if basket_by_date.get(d, {}).get("net_flow") is not None and basket_by_date[d]["net_flow"] > 100]
    norm_days = [d for d in hist_days if basket_by_date.get(d, {}).get("net_flow") is not None and basket_by_date[d]["net_flow"] <= 100]
    threshold_desc = "单日净流入 > 100亿元"
    if len(case_days) < 3:
        # Fallback to turnover >= 800亿 if few net_flow > 100 days in window
        case_days = [d for d in hist_days if basket_by_date.get(d, {}).get("turnover", 0) >= 800]
        norm_days = [d for d in hist_days if d not in case_days]
        threshold_desc = "单日成交额 ≥ 800亿元"

    def avg_profile(days_list):
        turn_avg = []
        idx_pct_avg = []
        for s in SLOTS_15M:
            t_vals = [day_slot_turn[d][s] for d in days_list if s in day_slot_turn[d]]
            turn_avg.append(round(sum(t_vals) / len(t_vals), 2) if t_vals else None)
            p_vals = []
            for d in days_list:
                op = idx_15m_open.get(d)
                cl = idx_15m_close.get(d, {}).get(s)
                if op and cl and op > 0:
                    p_vals.append((cl / op - 1.0) * 100.0)
            idx_pct_avg.append(round(sum(p_vals) / len(p_vals), 3) if p_vals else None)
        return turn_avg, idx_pct_avg

    case_turn, case_idx = avg_profile(case_days)
    norm_turn, norm_idx = avg_profile(norm_days)

    return {
        "source": "wind",
        "source_label": "Wind 分区补充",
        "date": latest_date,
        "cutoff_time": cutoff_time,
        "prev_date": prev_date,
        "prev_close": round(prev_close, 2) if prev_close is not None else None,
        "covered": len(etf_1m_valid_codes),
        "covered_15m": len(etf_15m_valid_latest),
        "total": len(FOCUS_META),
        "minute": minute_rows,
        "cum15": {
            "times": SLOTS_15M,
            "today_date": latest_date,
            "today": today_cum,
            "prev_date": prev_15_date,
            "prev": prev_cum,
            "avg20_range": f"{last20_days[0]}～{last20_days[-1]}" if last20_days else "",
            "avg20": avg20_cum,
        },
        "typical": {
            "range": f"{hist_days[0]}～{hist_days[-1]}" if hist_days else "",
            "threshold_desc": threshold_desc,
            "case_days": len(case_days),
            "norm_days": len(norm_days),
            "times": SLOTS_15M,
            "case_turnover": case_turn,
            "case_index_pct": case_idx,
            "norm_turnover": norm_turn,
            "norm_index_pct": norm_idx,
        },
    }

def main():
    with open(FOCUS_RAW, "r", encoding="utf-8") as f:
        focus_raw = json.load(f)
    with open(BROAD_RAW, "r", encoding="utf-8") as f:
        broad_raw = json.load(f)
    with open(ETF_BASIC, "r", encoding="utf-8") as f:
        etf_basic = json.load(f)
    wind_raw = None
    if os.path.exists(WIND_RAW):
        with open(WIND_RAW, "r", encoding="utf-8") as f:
            wind_raw = json.load(f)
    wind_flow_raw = None
    if os.path.exists(WIND_FLOW_RAW):
        with open(WIND_FLOW_RAW, "r", encoding="utf-8") as f:
            wind_flow_raw = json.load(f)
    wind_flow_date = wind_flow_raw.get("date") if wind_flow_raw else None
    wind_flow_map = wind_flow_raw.get("by_code", {}) if wind_flow_raw else {}

    basic_by_code = {item["ts_code"]: item for item in etf_basic}
    etf_meta = []
    for ts_code, name in FOCUS_META:
        b = basic_by_code.get(ts_code, {})
        etf_meta.append({
            "code": ts_code.split(".")[0],
            "ts_code": ts_code,
            "name": name,
            "list_date": fmt_date(b.get("list_date", "")),
        })

    # Index daily map
    idx_by_date = {}
    for r in focus_raw.get("index_daily", []):
        dt = fmt_date(r["trade_date"])
        idx_by_date[dt] = {
            "close": safe_float(r.get("close")),
            "pct_chg": safe_float(r.get("pct_chg")),
        }

    # Per-ETF daily + share/nav -> net_flow
    etf_daily_by_date = defaultdict(list)
    basket_agg = defaultdict(lambda: {
        "turnover": 0.0,
        "net_flow": 0.0,
        "covered": 0,
        "flow_covered": 0,
        "listed": 0,
    })

    for meta in etf_meta:
        ts_code = meta["ts_code"]
        code = meta["code"]
        name = meta["name"]
        list_date = meta["list_date"]

        d_rows = {fmt_date(r["trade_date"]): r for r in focus_raw.get("fund_daily", {}).get(ts_code, [])}
        s_rows = {fmt_date(r["trade_date"]): r for r in focus_raw.get("etf_share_size", {}).get(ts_code, [])}

        # Compute net_flow per date from share diff
        s_dates = sorted(s_rows.keys())
        flow_by_date = {}
        prev_share = None
        prev_nav = None
        for dt in s_dates:
            sr = s_rows[dt]
            sh = safe_float(sr.get("total_share"))
            sz = safe_float(sr.get("total_size"))
            nav = safe_float(sr.get("nav"))
            if nav is None and sh and sz and sh > 0:
                nav = sz / sh
            if nav is None:
                nav = safe_float(sr.get("close"))
            if prev_share is not None and sh is not None and nav is not None:
                # Guard against split/reverse-split distortion
                sh_ratio = sh / prev_share if prev_share > 0 else 1.0
                nav_ratio = (nav / prev_nav) if (prev_nav and prev_nav > 0) else 1.0
                if (sh_ratio > 1.5 or sh_ratio < 0.65) and (nav_ratio < 0.7 or nav_ratio > 1.4):
                    # Likely split: estimate net flow via total_size change adjusted for nav return
                    nf = 0.0
                else:
                    nf = (sh - prev_share) * nav / 10000.0
                flow_by_date[dt] = {
                    "net_flow": round(nf, 3),
                    "shares": sh,
                    "unit_nav": round(nav, 4),
                }
            elif sh is not None:
                flow_by_date[dt] = {
                    "net_flow": None,
                    "shares": sh,
                    "unit_nav": round(nav, 4) if nav is not None else None,
                }
            if sh is not None:
                prev_share = sh
            if nav is not None:
                prev_nav = nav

        # Latest flow fallback for dates where daily exists (e.g. 2026-12-04) but share not yet published
        latest_flow_dt = s_dates[-1] if s_dates else None

        all_etf_dates = sorted(set(d_rows.keys()) | set(s_rows.keys()))
        for dt in all_etf_dates:
            if dt < "2023-10-09":
                continue
            dr = d_rows.get(dt)
            fr = flow_by_date.get(dt)
            turnover = round(safe_float(dr["amount"]) / 100000.0, 3) if dr and safe_float(dr.get("amount")) is not None else None
            close = safe_float(dr.get("close")) if dr else None
            pct_chg = safe_float(dr.get("pct_chg")) if dr else None
            nf = fr["net_flow"] if fr else None
            nf_date = dt if (fr and nf is not None) else None
            nf_source = "tushare" if nf is not None else None
            shares_val = fr["shares"] if fr else None
            nav_val = fr["unit_nav"] if fr else None

            # Fallback to Wind latest flow when Tushare etf_share_size hasn't published dt yet
            if nf is None and wind_flow_date and dt == wind_flow_date and ts_code in wind_flow_map:
                wf = wind_flow_map[ts_code]
                if wf.get("net_flow") is not None:
                    nf = round(float(wf["net_flow"]), 2)
                    nf_date = dt
                    nf_source = "wind"
                if shares_val is None and wf.get("shares") is not None:
                    shares_val = wf["shares"]
                if nav_val is None and wf.get("unit_nav") is not None:
                    nav_val = round(float(wf["unit_nav"]), 4)

            if turnover is not None:
                basket_agg[dt]["turnover"] += turnover
                basket_agg[dt]["covered"] += 1
            if nf is not None:
                basket_agg[dt]["net_flow"] += nf
                basket_agg[dt]["flow_covered"] += 1

            etf_daily_by_date[dt].append({
                "code": code,
                "ts_code": ts_code,
                "name": name,
                "close": round(close, 4) if close is not None else None,
                "pct_chg": round(pct_chg, 2) if pct_chg is not None else None,
                "turnover": turnover,
                "net_flow": round(nf, 2) if nf is not None else None,
                "flow_date": nf_date,
                "flow_source": nf_source,
                "shares": shares_val,
                "unit_nav": nav_val,
            })

    # Compute listed count per date
    all_basket_dates = sorted(d for d in basket_agg.keys() if d >= "2023-10-09" and d in idx_by_date)
    daily_basket = []
    basket_by_date = {}
    for dt in all_basket_dates:
        agg = basket_agg[dt]
        listed = sum(1 for m in etf_meta if not m["list_date"] or m["list_date"] <= dt)
        has_flow = agg["flow_covered"] > 0
        nf_val = round(agg["net_flow"], 2) if has_flow else None
        turn_val = round(agg["turnover"], 2)
        support = bool(nf_val is not None and nf_val > 100.0 and not is_excluded_support_date(dt))
        row = {
            "date": dt,
            "turnover": turn_val,
            "net_flow": nf_val,
            "index_close": round(idx_by_date[dt]["close"], 2) if idx_by_date[dt]["close"] is not None else None,
            "index_pct": round(idx_by_date[dt]["pct_chg"], 2) if idx_by_date[dt]["pct_chg"] is not None else None,
            "covered": agg["covered"],
            "flow_covered": agg["flow_covered"],
            "listed": listed,
            "support": support,
        }
        daily_basket.append(row)
        basket_by_date[dt] = row

    # Sort each date's ETF list by turnover desc
    for dt in list(etf_daily_by_date.keys()):
        etf_daily_by_date[dt].sort(key=lambda x: x["turnover"] if x["turnover"] is not None else -1, reverse=True)

    # Broad-based 12 categories (2026)
    broad_by_date_raw = broad_raw.get("by_date", {})
    b_dates = sorted(broad_by_date_raw.keys())
    prev_etf_state = {}
    broad_rows = []
    cum_total = 0.0
    total_cat_cells = 0
    filled_cat_cells = 0
    full12_days = 0

    for idx_i, dt_raw in enumerate(b_dates):
        dt = fmt_date(dt_raw)
        rows = broad_by_date_raw[dt_raw]
        if not rows:
            continue
        cat_sums = defaultdict(float)
        cat_counts = defaultdict(int)
        for r in rows:
            code = r["ts_code"]
            cat = r["cat"]
            sh = safe_float(r.get("total_share"))
            sz = safe_float(r.get("total_size"))
            nav = safe_float(r.get("nav"))
            if nav is None and sh and sz and sh > 0:
                nav = sz / sh
            if nav is None:
                nav = safe_float(r.get("close"))
            if code in prev_etf_state and sh is not None and nav is not None:
                psh, pnav = prev_etf_state[code]
                sh_ratio = sh / psh if psh > 0 else 1.0
                nav_ratio = (nav / pnav) if (pnav and pnav > 0) else 1.0
                if not ((sh_ratio > 1.5 or sh_ratio < 0.65) and (nav_ratio < 0.7 or nav_ratio > 1.4)):
                    nf = (sh - psh) * nav / 10000.0
                    cat_sums[cat] += nf
                    cat_counts[cat] += 1
            if sh is not None:
                prev_etf_state[code] = (sh, nav)

        if dt < "2026-01-01" or idx_i == 0:
            continue

        values = {}
        day_total = 0.0
        cats_present = 0
        for cat in BROAD_CATEGORIES:
            total_cat_cells += 1
            if cat_counts[cat] > 0:
                v = round(cat_sums[cat], 2)
                values[cat] = v
                day_total += v
                cats_present += 1
                filled_cat_cells += 1
            else:
                values[cat] = None

        if cats_present == len(BROAD_CATEGORIES):
            full12_days += 1
        day_total_r = round(day_total, 2) if cats_present > 0 else None
        if day_total_r is not None:
            cum_total = round(cum_total + day_total_r, 2)
        broad_rows.append({
            "date": dt,
            "total": day_total_r,
            "cum_total": cum_total,
            "values": values,
        })

    # Append Wind latest flow date to broad_rows if newer than Tushare broad_rows
    if wind_flow_date and (not broad_rows or wind_flow_date > broad_rows[-1]["date"]):
        code_to_cat = broad_raw.get("code_to_cat", {})
        w_cat_sums = defaultdict(float)
        w_cat_counts = defaultdict(int)
        for code, wf in wind_flow_map.items():
            cat = code_to_cat.get(code)
            if cat and wf.get("net_flow") is not None:
                w_cat_sums[cat] += float(wf["net_flow"])
                w_cat_counts[cat] += 1
        if sum(w_cat_counts.values()) > 0:
            w_values = {}
            w_day_total = 0.0
            w_cats_present = 0
            for cat in BROAD_CATEGORIES:
                total_cat_cells += 1
                if w_cat_counts[cat] > 0:
                    v = round(w_cat_sums[cat], 2)
                    w_values[cat] = v
                    w_day_total += v
                    w_cats_present += 1
                    filled_cat_cells += 1
                else:
                    w_values[cat] = None
            if w_cats_present == len(BROAD_CATEGORIES):
                full12_days += 1
            w_day_total_r = round(w_day_total, 2)
            cum_total = round(cum_total + w_day_total_r, 2)
            broad_rows.append({
                "date": wind_flow_date,
                "total": w_day_total_r,
                "cum_total": cum_total,
                "values": w_values,
                "partial_source": "wind",
            })

    # Intraday Wind supplement
    intraday = build_intraday(wind_raw, idx_by_date, basket_by_date)

    # Determine latest dates
    flow_dates = [r["date"] for r in daily_basket if r["net_flow"] is not None]
    latest_flow_date = flow_dates[-1] if flow_dates else (daily_basket[-1]["date"] if daily_basket else "")
    latest_daily_date = daily_basket[-1]["date"] if daily_basket else ""

    bj_now = datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M:%S")
    snapshot = {
        "source": "tushare",
        "source_label": "Tushare 日度快照",
        "badge": "Tushare 采集快照 · 实测数据",
        "collected_at": bj_now,
        "date_start": daily_basket[0]["date"] if daily_basket else "",
        "date_end": latest_daily_date,
        "latest_daily_date": latest_daily_date,
        "latest_flow_date": latest_flow_date,
        "etf_meta": etf_meta,
        "daily_basket": daily_basket,
        "etf_daily_by_date": dict(etf_daily_by_date),
        "broad": {
            "categories": BROAD_CATEGORIES,
            "date_start": broad_rows[0]["date"] if broad_rows else "",
            "date_end": broad_rows[-1]["date"] if broad_rows else "",
            "total_cat_cells": total_cat_cells,
            "filled_cat_cells": filled_cat_cells,
            "full12_days": full12_days,
            "rows": broad_rows,
        },
        "intraday": intraday,
    }

    with open(OUT_TUSHARE, "w", encoding="utf-8") as f:
        json.dump(snapshot, f, ensure_ascii=False)

    # Also copy to public/data/tushare_snapshot.json for static hosting (Cloudflare/Netlify/GitHub Pages)
    pub_data_dir = os.path.join(BASE_DIR, "public", "data")
    os.makedirs(pub_data_dir, exist_ok=True)
    with open(os.path.join(pub_data_dir, "tushare_snapshot.json"), "w", encoding="utf-8") as f:
        json.dump(snapshot, f, ensure_ascii=False)

    cum15_last = None
    if intraday and intraday.get("cum15") and intraday["cum15"].get("today"):
        non_null = [v for v in intraday["cum15"]["today"] if v is not None]
        cum15_last = non_null[-1] if non_null else None
    intra_dt = intraday.get("date") if intraday else None
    basket_same_day = basket_by_date.get(intra_dt) if intra_dt else None

    print(
        f"Built {OUT_TUSHARE}: basket_days={len(daily_basket)} ({snapshot['date_start']}..{snapshot['date_end']}), "
        f"latest_flow={latest_flow_date}, support_days={sum(1 for r in daily_basket if r['support'])}, "
        f"broad_days={len(broad_rows)}, intraday={intra_dt} {intraday['cutoff_time'] if intraday else '--'} "
        f"(1min={intraday['covered'] if intraday else 0}/20, 15min={intraday['covered_15m'] if intraday else 0}/20, cum15_last={cum15_last})"
    )
    if intraday and intraday.get("cutoff_time") == "15:00" and basket_same_day and cum15_last is not None:
        daily_turn = basket_same_day["turnover"]
        diff_pct = abs(cum15_last - daily_turn) / daily_turn * 100.0 if daily_turn else 0.0
        if diff_pct > 2.0:
            print(f"[WARN] Intraday cum15 ({cum15_last}) vs daily_basket turnover ({daily_turn}) differs by {diff_pct:.2f}% on {intra_dt}!")

if __name__ == "__main__":
    main()
