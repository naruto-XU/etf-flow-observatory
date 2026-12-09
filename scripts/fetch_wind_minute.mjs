import { execFileSync } from "node:child_process";
import { writeFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";

const WIND_SKILL_DIR = "/Users/xyw/.gemini/config/skills/wind-mcp-skill";
const OUT_DIR = "/Users/xyw/.gemini/antigravity/scratch/etf-flow-observatory/data";
const OUT_FILE = path.join(OUT_DIR, "wind_minute_raw.json");

const FOCUS_ETFS = [
  "159915.SZ", "588000.SH", "159352.SZ", "563360.SH", "159338.SZ",
  "512100.SH", "159361.SZ", "588080.SH", "510300.SH", "510500.SH",
  "159949.SZ", "159845.SZ", "510050.SH", "159952.SZ", "512050.SH",
  "560010.SH", "159919.SZ", "510310.SH", "159633.SZ", "510210.SH",
];

function todayBeijing() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
}
function daysAgoBeijing(days) {
  const d = new Date(Date.now() - days * 86400000);
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(d);
}
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const rawArgs = process.argv.slice(2);
const FORCE_REFRESH = rawArgs.includes("--force");
const positionalArgs = rawArgs.filter((a) => !a.startsWith("--"));
const LATEST_DATE = positionalArgs[0] || todayBeijing();
const HIST_START = positionalArgs[1] || daysAgoBeijing(95);

function hasRows(d) {
  return Boolean(d && Array.isArray(d.rows) && d.rows.length > 0);
}

function getLastRowInfo(d) {
  if (!hasRows(d)) return { date: "", time: "", count: 0 };
  const lastTs = String(d.rows[d.rows.length - 1][0] || "");
  return {
    date: lastTs.slice(0, 10),
    time: lastTs.slice(11, 16),
    count: d.rows.length,
  };
}

function isComplete1Min(d, targetDate) {
  if (!hasRows(d)) return false;
  const info = getLastRowInfo(d);
  // Only treat cached 1-min data as final when market has closed (15:00) and enough bars exist
  return info.date === targetDate && info.time >= "15:00" && info.count >= 200;
}

function isComplete15Min(d, targetDate) {
  if (!hasRows(d)) return false;
  const info = getLastRowInfo(d);
  return info.date === targetDate && info.time >= "15:00" && info.count >= 400;
}

function callWindOnce(serverType, toolName, params) {
  const stdout = execFileSync(
    "node",
    ["scripts/cli.mjs", "call", serverType, toolName, JSON.stringify(params)],
    {
      cwd: WIND_SKILL_DIR,
      encoding: "utf8",
      maxBuffer: 50 * 1024 * 1024,
      timeout: 35000,
    }
  );
  const envelope = JSON.parse(stdout);
  if (envelope.ok === false || envelope.isError) {
    throw new Error(`Wind error [${envelope.code || "err"}]: ${envelope.message || stdout.slice(0, 300)}`);
  }
  const rawText = envelope.content?.[0]?.text;
  if (!rawText || !rawText.trim().startsWith("{")) {
    return null;
  }
  const inner = JSON.parse(rawText);
  if (inner.error) {
    throw new Error(`Wind inner error: ${JSON.stringify(inner.error)}`);
  }
  return inner.data || null;
}

function callWindWithRetry(serverType, toolName, params, label, maxAttempts = 3) {
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const d = callWindOnce(serverType, toolName, params);
      if (hasRows(d)) {
        return d;
      }
      lastErr = new Error("empty rows");
    } catch (e) {
      lastErr = e;
    }
    if (attempt < maxAttempts) {
      const delayMs = 1200 * attempt;
      console.log(`  retry ${attempt}/${maxAttempts - 1} for ${label} after ${delayMs}ms (${lastErr.message})`);
      sleepSync(delayMs);
    }
  }
  throw lastErr || new Error("empty rows");
}

let state = {
  collected_at: new Date().toISOString(),
  latest_date: LATEST_DATE,
  hist_start: HIST_START,
  index_1min: null,
  index_15min: null,
  etf_1min: {},
  etf_15min: {},
  errors: [],
};

if (!FORCE_REFRESH && existsSync(OUT_FILE)) {
  try {
    const prev = JSON.parse(readFileSync(OUT_FILE, "utf8"));
    if (prev.latest_date === LATEST_DATE) {
      // Carry over only valid non-empty cached tables; intraday (<15:00) will be refreshed below
      state.index_1min = hasRows(prev.index_1min) ? prev.index_1min : null;
      state.index_15min = hasRows(prev.index_15min) ? prev.index_15min : null;
      for (const code of FOCUS_ETFS) {
        if (hasRows(prev.etf_1min?.[code])) state.etf_1min[code] = prev.etf_1min[code];
        if (hasRows(prev.etf_15min?.[code])) state.etf_15min[code] = prev.etf_15min[code];
      }
    }
  } catch {}
}

// Reset errors for current run so status reflects current truth
state.errors = [];

function save() {
  const hasAnyData =
    hasRows(state.index_1min) ||
    FOCUS_ETFS.some((c) => hasRows(state.etf_1min[c]));
  if (!hasAnyData) {
    // Guard: never overwrite a valid previous-day snapshot with an empty file (e.g. pre-market run)
    return;
  }
  state.collected_at = new Date().toISOString();
  writeFileSync(OUT_FILE, JSON.stringify(state));
}

// 1. Index 1min & 15min
if (FORCE_REFRESH || !isComplete1Min(state.index_1min, LATEST_DATE)) {
  console.log(`Fetching 000001.SH 1min (${LATEST_DATE})...`);
  try {
    state.index_1min = callWindWithRetry(
      "index_data",
      "get_index_kline",
      { windcode: "000001.SH", begin_date: LATEST_DATE, end_date: LATEST_DATE, period: "1min" },
      "000001.SH 1min"
    );
    save();
  } catch (e) {
    console.error("Error 000001.SH 1min:", e.message);
    state.errors.push({ code: "000001.SH", type: "1min", error: e.message });
  }
  sleepSync(300);
}

if (FORCE_REFRESH || !isComplete15Min(state.index_15min, LATEST_DATE)) {
  console.log(`Fetching 000001.SH 15min (${HIST_START}..${LATEST_DATE})...`);
  try {
    state.index_15min = callWindWithRetry(
      "index_data",
      "get_index_kline",
      { windcode: "000001.SH", begin_date: HIST_START, end_date: LATEST_DATE, period: "15min" },
      "000001.SH 15min"
    );
    save();
  } catch (e) {
    console.error("Error 000001.SH 15min:", e.message);
    state.errors.push({ code: "000001.SH", type: "15min", error: e.message });
  }
  sleepSync(300);
}

// 2. ETF 1min on LATEST_DATE (always refresh if not closed at 15:00)
function fetchOne1Min(code) {
  console.log(`Fetching ${code} 1min (${LATEST_DATE})...`);
  try {
    const d = callWindWithRetry(
      "fund_data",
      "get_fund_kline",
      { windcode: code, begin_date: LATEST_DATE, end_date: LATEST_DATE, period: "1min" },
      `${code} 1min`,
      2
    );
    state.etf_1min[code] = d;
    save();
    return true;
  } catch {
    console.log(`  fallback get_fund_quote for ${code}...`);
    try {
      const d = callWindWithRetry(
        "fund_data",
        "get_fund_quote",
        { windcode: code, begin: LATEST_DATE, end: LATEST_DATE },
        `${code} quote`,
        2
      );
      state.etf_1min[code] = d;
      save();
      return true;
    } catch (e2) {
      console.error(`Error ${code} 1min:`, e2.message);
      return e2.message;
    }
  }
}

const failed1Min = [];
for (const code of FOCUS_ETFS) {
  if (!FORCE_REFRESH && isComplete1Min(state.etf_1min[code], LATEST_DATE)) continue;
  const res = fetchOne1Min(code);
  if (res !== true) failed1Min.push({ code, err: res });
  sleepSync(300);
}

// Second pass for any failed 1min symbols
if (failed1Min.length > 0) {
  console.log(`Retrying ${failed1Min.length} failed 1min ETFs after cooldown...`);
  sleepSync(3000);
  for (const item of failed1Min) {
    const res = fetchOne1Min(item.code);
    if (res !== true) {
      state.errors.push({ code: item.code, type: "1min", error: res });
    }
    sleepSync(400);
  }
  save();
}

// 3. ETF 15min from HIST_START to LATEST_DATE (never break on single error; always validate rows)
function fetchOne15Min(code) {
  console.log(`Fetching ${code} 15min (${HIST_START}..${LATEST_DATE})...`);
  try {
    const d = callWindWithRetry(
      "fund_data",
      "get_fund_kline",
      { windcode: code, begin_date: HIST_START, end_date: LATEST_DATE, period: "15min" },
      `${code} 15min`,
      3
    );
    state.etf_15min[code] = d;
    save();
    return true;
  } catch (e) {
    console.error(`Error ${code} 15min:`, e.message);
    return e.message;
  }
}

const failed15Min = [];
for (const code of FOCUS_ETFS) {
  if (!FORCE_REFRESH && isComplete15Min(state.etf_15min[code], LATEST_DATE)) continue;
  const res = fetchOne15Min(code);
  if (res !== true) failed15Min.push({ code, err: res });
  sleepSync(350);
}

// Second pass for any failed 15min symbols
if (failed15Min.length > 0) {
  console.log(`Retrying ${failed15Min.length} failed 15min ETFs after cooldown...`);
  sleepSync(3500);
  for (const item of failed15Min) {
    const res = fetchOne15Min(item.code);
    if (res !== true) {
      state.errors.push({ code: item.code, type: "15min", error: res });
    }
    sleepSync(500);
  }
  save();
}

// Strictly count non-empty valid coverage
const valid1m = FOCUS_ETFS.filter((c) => hasRows(state.etf_1min[c]));
const valid15m = FOCUS_ETFS.filter((c) => hasRows(state.etf_15min[c]) && getLastRowInfo(state.etf_15min[c]).date === LATEST_DATE);
const missing1m = FOCUS_ETFS.filter((c) => !valid1m.includes(c));
const missing15m = FOCUS_ETFS.filter((c) => !valid15m.includes(c));

console.log(
  `Done! latest_date=${LATEST_DATE}, index_1min=${state.index_1min?.rows?.length || 0} (last=${getLastRowInfo(state.index_1min).time || "--"}), ` +
  `index_15min=${state.index_15min?.rows?.length || 0}, ` +
  `etf_1min=${valid1m.length}/20, etf_15min=${valid15m.length}/20, errors=${state.errors.length}`
);
if (missing1m.length) console.warn("Missing 1min ETFs:", missing1m.join(", "));
if (missing15m.length) console.warn("Missing 15min ETFs:", missing15m.join(", "));
