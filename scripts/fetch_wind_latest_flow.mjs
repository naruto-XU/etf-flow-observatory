import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const WIND_SKILL_DIR = "/Users/xyw/.gemini/config/skills/wind-mcp-skill";
const DATA_DIR = "/Users/xyw/.gemini/antigravity/scratch/etf-flow-observatory/data";
function todayBeijing() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
}
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
const TARGET_DATE = process.argv[2] || todayBeijing();

const FOCUS_ETFS = [
  "159915.SZ", "588000.SH", "159352.SZ", "563360.SH", "159338.SZ",
  "512100.SH", "159361.SZ", "588080.SH", "510300.SH", "510500.SH",
  "159949.SZ", "159845.SZ", "510050.SH", "159952.SZ", "512050.SH",
  "560010.SH", "159919.SZ", "510310.SH", "159633.SZ", "510210.SH",
];

function callWind(serverType, toolName, params, maxAttempts = 3) {
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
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
        throw new Error("Wind empty response");
      }
      const inner = JSON.parse(rawText);
      if (inner.error) {
        throw new Error(`Wind inner error: ${JSON.stringify(inner.error)}`);
      }
      return inner.data?.data?.[0] || null;
    } catch (e) {
      lastErr = e;
      if (attempt < maxAttempts) {
        sleepSync(1200 * attempt);
      }
    }
  }
  throw lastErr;
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

const broadRaw = JSON.parse(readFileSync(path.join(DATA_DIR, "tushare_broad_2026.json"), "utf8"));
const broadCodes = Object.keys(broadRaw.code_to_cat || {});
const allCodes = Array.from(new Set([...FOCUS_ETFS, ...broadCodes]));
console.log(`Fetching ${TARGET_DATE} net_flow & unit_nav for ${allCodes.length} ETFs (20 focus + ${broadCodes.length} broad)...`);

const flowByCode = {};
const batches = chunk(allCodes, 25);

for (let i = 0; i < batches.length; i++) {
  const batch = batches[i];
  try {
    const tbl = callWind("fund_data", "get_fund_performance", {
      question: `${batch.join(",")} ${TARGET_DATE}的净流入额和单位净值`,
    });
    if (tbl && tbl.rows) {
      const colNames = tbl.columns.map((c) => c.name);
      const codeIdx = colNames.findIndex((n) => n.includes("Wind代码") || n.includes("代码"));
      const nfIdx = colNames.findIndex((n) => n.includes("净流入"));
      const nfUnit = nfIdx >= 0 ? (tbl.columns[nfIdx].unit || "").trim() : "";
      const nfDiv =
        nfUnit === "亿元" ? 1 :
        nfUnit === "千万元" ? 10 :
        nfUnit === "百万元" ? 100 :
        nfUnit === "万元" ? 10000 :
        nfUnit === "元" ? 1e8 : 1;
      const navIdx = colNames.findIndex((n) => n.includes("单位净值") && !n.includes("币种"));
      console.log(`  Batch ${i + 1}/${batches.length} nfUnit=${nfUnit || "none"} (div=${nfDiv})`);
      for (const r of tbl.rows) {
        const code = r[codeIdx];
        if (!code) continue;
        flowByCode[code] = {
          net_flow: nfIdx >= 0 && r[nfIdx] !== null && r[nfIdx] !== "" ? Number(r[nfIdx]) / nfDiv : null,
          unit_nav: navIdx >= 0 && r[navIdx] !== null && r[navIdx] !== "" ? Number(r[navIdx]) : null,
        };
      }
    }
    console.log(`  Batch ${i + 1}/${batches.length} done (total mapped: ${Object.keys(flowByCode).length})`);
  } catch (e) {
    console.error(`  Batch ${i + 1} error:`, e.message);
  }
  sleepSync(200);
}

// Also fetch shares for the 20 focus ETFs, strictly checking 份额日期 === TARGET_DATE
const sharesByCode = {};
let sharesDateMismatch = 0;
try {
  const tbl = callWind("fund_data", "get_fund_holders", {
    question: `${FOCUS_ETFS.join(",")} ${TARGET_DATE}的最新基金份额和份额日期`,
  });
  if (tbl && tbl.rows) {
    const colNames = tbl.columns.map((c) => c.name);
    const codeIdx = colNames.findIndex((n) => n.includes("Wind代码") || n.includes("代码"));
    const shIdx = colNames.findIndex((n) => n.includes("份额") && !n.includes("日期"));
    const dtIdx = colNames.findIndex((n) => n.includes("日期"));
    for (const r of tbl.rows) {
      const code = r[codeIdx];
      const shDate = dtIdx >= 0 && r[dtIdx] != null ? String(r[dtIdx]).slice(0, 10) : "";
      if (code && shIdx >= 0 && r[shIdx] != null) {
        if (shDate === TARGET_DATE) {
          sharesByCode[code] = Number(r[shIdx]);
        } else {
          sharesDateMismatch++;
        }
      }
    }
  }
} catch (e) {
  console.error("Focus shares error:", e.message);
}

for (const [code, sh] of Object.entries(sharesByCode)) {
  if (!flowByCode[code]) flowByCode[code] = { net_flow: null, unit_nav: null };
  flowByCode[code].shares = sh;
}

const focusNonNull = FOCUS_ETFS.filter((c) => flowByCode[c]?.net_flow != null);
const broadNonNull = broadCodes.filter((c) => flowByCode[c]?.net_flow != null);
console.log(`Focus 20 with net_flow on ${TARGET_DATE}: ${focusNonNull.length}/20 (shares matching ${TARGET_DATE}: ${Object.keys(sharesByCode).length}/20, skipped stale date: ${sharesDateMismatch})`);
console.log(`Broad ${broadCodes.length} with net_flow on ${TARGET_DATE}: ${broadNonNull.length}/${broadCodes.length}`);

writeFileSync(
  path.join(DATA_DIR, "wind_latest_flow.json"),
  JSON.stringify({
    date: TARGET_DATE,
    collected_at: new Date().toISOString(),
    by_code: flowByCode,
  })
);
console.log("Saved data/wind_latest_flow.json");
