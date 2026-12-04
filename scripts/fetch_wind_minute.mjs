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

const LATEST_DATE = process.argv[2] || todayBeijing();
const HIST_START = process.argv[3] || daysAgoBeijing(95);

function callWind(serverType, toolName, params) {
  const stdout = execFileSync(
    "node",
    ["scripts/cli.mjs", "call", serverType, toolName, JSON.stringify(params)],
    {
      cwd: WIND_SKILL_DIR,
      encoding: "utf8",
      maxBuffer: 50 * 1024 * 1024,
      timeout: 30000,
    }
  );
  const envelope = JSON.parse(stdout);
  if (envelope.ok === false || envelope.isError) {
    throw new Error(`Wind error [${envelope.code || "err"}]: ${envelope.message || stdout.slice(0, 300)}`);
  }
  const rawText = envelope.content[0].text;
  if (!rawText || !rawText.trim().startsWith("{")) {
    return null;
  }
  const inner = JSON.parse(rawText);
  if (inner.error) {
    throw new Error(`Wind inner error: ${JSON.stringify(inner.error)}`);
  }
  return inner.data;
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

if (existsSync(OUT_FILE)) {
  try {
    const prev = JSON.parse(readFileSync(OUT_FILE, "utf8"));
    if (prev.latest_date === LATEST_DATE) {
      state = prev;
    }
  } catch {}
}

function save() {
  state.collected_at = new Date().toISOString();
  writeFileSync(OUT_FILE, JSON.stringify(state));
}

// 1. Index 1min & 15min
if (!state.index_1min) {
  console.log("Fetching 000001.SH 1min...");
  state.index_1min = callWind("index_data", "get_index_kline", {
    windcode: "000001.SH",
    begin_date: LATEST_DATE,
    end_date: LATEST_DATE,
    period: "1min",
  });
  save();
}

if (!state.index_15min) {
  console.log("Fetching 000001.SH 15min...");
  state.index_15min = callWind("index_data", "get_index_kline", {
    windcode: "000001.SH",
    begin_date: HIST_START,
    end_date: LATEST_DATE,
    period: "15min",
  });
  save();
}

// 2. ETF 1min on LATEST_DATE (serial)
for (const code of FOCUS_ETFS) {
  if (state.etf_1min[code]?.rows?.length) continue;
  try {
    console.log(`Fetching ${code} 1min...`);
    let d = callWind("fund_data", "get_fund_kline", {
      windcode: code,
      begin_date: LATEST_DATE,
      end_date: LATEST_DATE,
      period: "1min",
    });
    if (!d || !d.rows || !d.rows.length) {
      console.log(`  fallback get_fund_quote for ${code}...`);
      d = callWind("fund_data", "get_fund_quote", {
        windcode: code,
        begin: LATEST_DATE,
        end: LATEST_DATE,
      });
    }
    if (d && d.rows && d.rows.length) {
      state.etf_1min[code] = d;
    } else {
      state.errors.push({ code, type: "1min", error: "empty" });
    }
    save();
  } catch (e) {
    console.error(`Error ${code} 1min:`, e.message);
    state.errors.push({ code, type: "1min", error: e.message });
    save();
  }
}

// 3. ETF 15min from HIST_START to LATEST_DATE (serial)
for (const code of FOCUS_ETFS) {
  if (state.etf_15min[code]) continue;
  try {
    console.log(`Fetching ${code} 15min (${HIST_START}..${LATEST_DATE})...`);
    state.etf_15min[code] = callWind("fund_data", "get_fund_kline", {
      windcode: code,
      begin_date: HIST_START,
      end_date: LATEST_DATE,
      period: "15min",
    });
    save();
  } catch (e) {
    console.error(`Error ${code} 15min:`, e.message);
    state.errors.push({ code, type: "15min", error: e.message });
    save();
    break;
  }
}

console.log(
  `Done! index_1min=${state.index_1min?.rows?.length || 0}, index_15min=${state.index_15min?.rows?.length || 0}, ` +
  `etf_1min=${Object.keys(state.etf_1min).length}/20, etf_15min=${Object.keys(state.etf_15min).length}/20, errors=${state.errors.length}`
);
