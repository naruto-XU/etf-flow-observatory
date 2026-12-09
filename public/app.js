(() => {
  "use strict";

  const COLORS = {
    RED: "#d93630",
    GREEN: "#0aa06e",
    BLUE: "#4c7bf3",
    ORANGE: "#e8862e",
    YELLOW: "#f0b429",
    AMBER_LINE: "#b07a1a",
    MUTED: "#7a8494",
    GRID: "#edf0f5",
  };

  const BROAD_PALETTE = [
    "#4c7bf3", "#d93630", "#0aa06e", "#e8862e", "#8b5cf6", "#ec4899",
    "#14b8a6", "#64748b", "#f59e0b", "#06b6d4", "#84cc16", "#a855f7",
  ];

  const state = {
    sourceMode: "tushare", // "tushare" | "wind" | "imported"
    snapshots: { tushare: null, wind: null, imported: null },
    active: null,
    dateStart: "",
    dateEnd: "",
    etfQuery: "",
    charts: {},
  };

  const $ = (id) => document.getElementById(id);

  function fmtNum(v, digits = 2, signed = false) {
    if (v === null || v === undefined || Number.isNaN(Number(v))) return "--";
    const n = Number(v);
    const s = n.toFixed(digits);
    return signed && n > 0 ? `+${s}` : s;
  }

  function escapeHtml(s) {
    return String(s ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function getChart(domId) {
    const el = $(domId);
    if (!el) return null;
    if (!state.charts[domId]) {
      state.charts[domId] = echarts.init(el);
    }
    return state.charts[domId];
  }

  window.addEventListener("resize", () => {
    Object.values(state.charts).forEach((c) => c && c.resize());
  });

  // ---- Data Loading ----
  async function loadSnapshots() {
    $("sourceTimestamp").textContent = "正在读取 Tushare 与 Wind 采集快照...";
    const fetchJson = (url) => fetch(url, { cache: "no-store" }).then((r) => (r.ok ? r.json() : Promise.reject(r.status)));
    let [tsRes, windRes] = await Promise.allSettled([
      fetchJson("/api/tushare"),
      fetchJson("/api/wind"),
    ]);

    // Static hosting fallback (e.g. Cloudflare Pages / Netlify / GitHub Pages)
    if (tsRes.status !== "fulfilled") {
      try {
        const staticData = await fetchJson(`./data/tushare_snapshot.json?v=${Date.now()}`);
        tsRes = { status: "fulfilled", value: staticData };
        const windClone = structuredClone(staticData);
        windClone.source = "wind";
        windClone.source_label = "Wind 盘中视角（含分钟补充）";
        windClone.badge = "Wind 分钟补充 · 日度由Tushare对齐";
        if (windClone.intraday?.date && windClone.etf_daily_by_date?.[windClone.intraday.date]) {
          windClone.prefer_table_date = windClone.intraday.date;
        }
        windRes = { status: "fulfilled", value: windClone };
      } catch {}
    }

    if (tsRes.status === "fulfilled") state.snapshots.tushare = tsRes.value;
    if (windRes.status === "fulfilled") state.snapshots.wind = windRes.value;

    const chosen = state.snapshots.tushare ? "tushare" : state.snapshots.wind ? "wind" : null;
    if (!chosen) {
      $("sourceBadge").textContent = "快照载入失败";
      $("sourceBadge").className = "tag err";
      $("sourceTimestamp").textContent = "无法连接到本地 /api/tushare 或 /api/wind 接口。";
      return;
    }

    selectSource(chosen, true);
  }

  function selectSource(mode, resetDates = false) {
    const snap = state.snapshots[mode];
    if (!snap) return;
    state.sourceMode = mode;
    state.active = snap;

    // Button states
    [
      ["btnTushare", mode === "tushare"],
      ["btnWindData", mode === "wind"],
    ].forEach(([id, active]) => {
      const btn = $(id);
      if (!btn) return;
      btn.classList.toggle("selected", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });

    if (resetDates || !state.dateStart || !state.dateEnd) {
      state.dateStart = snap.date_start || "";
      state.dateEnd = snap.date_end || snap.latest_flow_date || "";
      if (mode === "wind" && snap.prefer_table_date) {
        state.dateEnd = snap.prefer_table_date;
      }
      $("dateStart").value = state.dateStart;
      $("dateEnd").value = state.dateEnd;
    }

    renderAll();
  }

  function getFilteredBasket() {
    const rows = state.active?.daily_basket || [];
    const s = state.dateStart;
    const e = state.dateEnd;
    return rows.filter((r) => (!s || r.date >= s) && (!e || r.date <= e));
  }

  function getFilteredBroad() {
    const rows = state.active?.broad?.rows || [];
    const s = state.dateStart;
    const e = state.dateEnd;
    return rows.filter((r) => (!s || r.date >= s) && (!e || r.date <= e));
  }

  function renderAll() {
    if (!state.active) return;
    renderHeaderMeta();
    renderPart1Intraday();
    renderEtfTable();
    renderPart2Support();
    renderPart3Daily();
    renderBroadChart();
    renderBroadTable();
  }

  // ---- Header & Provenance ----
  function renderHeaderMeta() {
    const snap = state.active;
    const basket = getFilteredBasket();
    const latestWithFlow = [...basket].reverse().find((r) => r.net_flow !== null);
    const latestAny = basket[basket.length - 1];

    $("sourceBadge").textContent = snap.badge || snap.source_label;
    $("sourceBadge").className = "tag ok";

    const fullCovDays = basket.filter((r) => r.covered >= r.listed).length;
    const latestDailyCov = latestAny ? `${latestAny.covered}/${latestAny.listed} 只覆盖` : "--";
    const latestFlowCov = latestWithFlow ? `${latestWithFlow.flow_covered}/${latestWithFlow.listed} 只已披露` : "--";
    const partialHint = latestWithFlow && latestWithFlow.flow_covered < latestWithFlow.listed ? "（上交所由 Wind 补充已披露，深交所待披露）" : "";
    const lagHint = latestAny && latestWithFlow && latestAny.date > latestWithFlow.date ? "；当日份额待披露（次交易日08:35全量入库）" : "";
    $("sourceNotice").textContent =
      `覆盖概览：当前区间 ${basket.length} 个交易日，最新日度行情 ${latestAny?.date || "--"}（${latestDailyCov}），最新申赎日期 ${latestWithFlow?.date || "--"}（${latestFlowCov}${partialHint}${lagHint}；日度行情完整覆盖 ${fullCovDays}/${basket.length} 日）。`;

    const intra = snap.intraday;
    const intraText = intra
      ? `｜盘中分钟补充：Wind（${intra.date} 截至 ${intra.cutoff_time}，${intra.covered}/${intra.total} 只）`
      : "";
    $("sourceTimestamp").textContent =
      `当前主数据源：${snap.source_label}（日度区间 ${snap.date_start}～${snap.date_end}，申赎截至 ${snap.latest_flow_date || "--"}）${intraText}｜快照构建时间（北京时间）：${snap.collected_at || "--"}`;
  }

  // ---- Part 1: Intraday Minute, Cum15, Typical Case ----
  function renderPart1Intraday() {
    const intra = state.active?.intraday;
    if (!intra || !intra.minute?.length) {
      $("tagDate").textContent = "暂无分钟快照";
      $("tagUpdate").textContent = "未载入分钟数据";
      $("tagUpdate").className = "tag warn";
      $("minuteProvenance").textContent = "当前快照不含分钟级数据。";
      return;
    }

    $("tagDate").textContent = `${intra.date} 分钟快照 · Wind补充`;
    $("tagUpdate").textContent = `已载入分钟快照（截至 ${intra.cutoff_time}）· 非实时`;
    $("tagUpdate").className = "tag ok";
    $("minuteProvenance").textContent =
      `Wind 分钟线补充：日期 ${intra.date}（截至 ${intra.cutoff_time}），覆盖 ${intra.covered}/${intra.total} 只重点ETF；昨收上证综指 ${fmtNum(intra.prev_close, 2)} 点来源于 Tushare（${intra.prev_date || "--"}）。`;

    // Chart 1: 1-min turnover + SSE Composite
    $("titleChart1").textContent = `Wind 分区补充 · 20只ETF分钟成交额与上证综指分时（${intra.date}）`;
    const c1 = getChart("chart");
    const times1 = intra.minute.map((m) => m.time);
    const turns1 = intra.minute.map((m) => m.turnover);
    const idx1 = intra.minute.map((m) => m.index);
    const cov1 = intra.minute.map((m) => m.covered);

    const validIdx = idx1.filter((v) => v !== null);
    if (intra.prev_close) validIdx.push(intra.prev_close);
    const idxMin = validIdx.length ? Math.floor((Math.min(...validIdx) - 5) / 5) * 5 : 3000;
    const idxMax = validIdx.length ? Math.ceil((Math.max(...validIdx) + 5) / 5) * 5 : 4000;

    c1.setOption({
      animation: false,
      grid: { left: 56, right: 64, top: 38, bottom: 64 },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "cross" },
        formatter(params) {
          const i = params[0]?.dataIndex ?? 0;
          return [
            `<b>${intra.date} ${times1[i]}</b>`,
            `20只ETF分钟成交额：<b>${fmtNum(turns1[i], 2)} 亿</b>`,
            `上证综指：<b>${fmtNum(idx1[i], 2)}</b>（昨收 ${fmtNum(intra.prev_close, 2)}）`,
            `覆盖度：${cov1[i]}/${intra.total} 只 · 来源：Wind 分区补充（非实时）`,
          ].join("<br/>");
        },
      },
      legend: { top: 4, data: ["20只ETF分钟成交额合计", "上证综指"], textStyle: { fontSize: 12 } },
      xAxis: {
        type: "category",
        data: times1,
        axisLabel: { color: COLORS.MUTED, fontSize: 11 },
        axisLine: { lineStyle: { color: "#d7dce4" } },
      },
      yAxis: [
        {
          type: "value",
          name: "亿元",
          nameTextStyle: { color: COLORS.MUTED, fontSize: 11 },
          splitLine: { lineStyle: { color: COLORS.GRID } },
          axisLabel: { color: COLORS.MUTED, fontSize: 11 },
        },
        {
          type: "value",
          name: "上证综指 (点)",
          min: idxMin,
          max: idxMax,
          nameTextStyle: { color: COLORS.MUTED, fontSize: 11 },
          splitLine: { show: false },
          axisLabel: { color: COLORS.MUTED, fontSize: 11 },
        },
      ],
      dataZoom: [
        { type: "slider", xAxisIndex: 0, height: 22, bottom: 10 },
      ],
      series: [
        {
          name: "20只ETF分钟成交额合计",
          type: "bar",
          yAxisIndex: 0,
          data: turns1,
          itemStyle: { color: COLORS.BLUE },
          barMaxWidth: 6,
        },
        {
          name: "上证综指",
          type: "line",
          yAxisIndex: 1,
          data: idx1,
          showSymbol: false,
          lineStyle: { color: COLORS.ORANGE, width: 1.8 },
          itemStyle: { color: COLORS.ORANGE },
          markLine: intra.prev_close
            ? {
                silent: true,
                symbol: "none",
                lineStyle: { type: "dashed", color: "#9aa4b2", width: 1 },
                label: { formatter: `昨收 ${fmtNum(intra.prev_close, 2)}`, position: "insideEndTop", color: "#5a6472", fontSize: 11 },
                data: [{ yAxis: intra.prev_close }],
              }
            : undefined,
        },
      ],
    }, true);

    // Chart 2: 15-min cumulative turnover
    const cum = intra.cum15;
    $("titleChart2").textContent = `Wind 分区补充 · 20只ETF累计成交额（${cum.today_date}，15min节点，亿元）`;
    const c2 = getChart("chartCum");
    const todayName = `${cum.today_date} 累计`;
    const prevName = `${cum.prev_date || "前日"} 累计`;
    const avgName = `近20日均值 (${cum.avg20_range})`;

    c2.setOption({
      animation: false,
      grid: { left: 56, right: 28, top: 38, bottom: 64 },
      tooltip: {
        trigger: "axis",
        valueFormatter: (v) => (v == null ? "--" : `${fmtNum(v, 2)} 亿`),
      },
      legend: { top: 4, data: [todayName, prevName, avgName], textStyle: { fontSize: 12 } },
      xAxis: {
        type: "category",
        data: cum.times,
        axisLabel: { color: COLORS.MUTED, fontSize: 11 },
        axisLine: { lineStyle: { color: "#d7dce4" } },
      },
      yAxis: {
        type: "value",
        name: "亿元",
        nameTextStyle: { color: COLORS.MUTED, fontSize: 11 },
        splitLine: { lineStyle: { color: COLORS.GRID } },
        axisLabel: { color: COLORS.MUTED, fontSize: 11 },
      },
      dataZoom: [
        { type: "slider", xAxisIndex: 0, height: 22, bottom: 10 },
      ],
      series: [
        {
          name: todayName,
          type: "line",
          data: cum.today,
          symbolSize: 5,
          lineStyle: { color: COLORS.RED, width: 2.4 },
          itemStyle: { color: COLORS.RED },
        },
        {
          name: prevName,
          type: "line",
          data: cum.prev,
          symbolSize: 4,
          lineStyle: { color: COLORS.ORANGE, width: 1.8 },
          itemStyle: { color: COLORS.ORANGE },
        },
        {
          name: avgName,
          type: "line",
          data: cum.avg20,
          showSymbol: false,
          lineStyle: { color: COLORS.BLUE, width: 1.8, type: "dashed" },
          itemStyle: { color: COLORS.BLUE },
        },
      ],
    }, true);

    // Chart 3 & 4: Typical volume-spike vs normal days
    const typ = intra.typical;
    $("typProvenance").textContent =
      `样本区间：${typ.range}｜判定标准：${typ.threshold_desc}（放量案例 ${typ.case_days} 日 / 常态 ${typ.norm_days} 日）｜左轴为15分钟成交额均值，右轴为上证综指相对开盘涨跌幅均值。`;

    renderTypicalChart("chartTypCase", typ.times, typ.case_turnover, typ.case_index_pct, COLORS.RED, "放量案例日15分钟均量");
    renderTypicalChart("chartTypNorm", typ.times, typ.norm_turnover, typ.norm_index_pct, COLORS.BLUE, "常态日15分钟均量");
  }

  function renderTypicalChart(domId, times, bars, linePct, barColor, barName) {
    const ch = getChart(domId);
    ch.setOption({
      animation: false,
      grid: { left: 56, right: 64, top: 36, bottom: 36 },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        formatter(params) {
          const i = params[0]?.dataIndex ?? 0;
          return [
            `<b>${times[i]} 节点</b>`,
            `${barName}：<b>${fmtNum(bars[i], 2)} 亿</b>`,
            `上证综指相对开盘：<b>${fmtNum(linePct[i], 3, true)}%</b>`,
          ].join("<br/>");
        },
      },
      legend: { top: 4, data: [barName, "上证综指相对开盘(%)"], textStyle: { fontSize: 12 } },
      xAxis: {
        type: "category",
        data: times,
        axisLabel: { color: COLORS.MUTED, fontSize: 11 },
        axisLine: { lineStyle: { color: "#d7dce4" } },
      },
      yAxis: [
        {
          type: "value",
          name: "亿元/15分钟",
          nameTextStyle: { color: COLORS.MUTED, fontSize: 11 },
          splitLine: { lineStyle: { color: COLORS.GRID } },
          axisLabel: { color: COLORS.MUTED, fontSize: 11 },
        },
        {
          type: "value",
          name: "相对开盘涨跌幅 (%)",
          nameTextStyle: { color: COLORS.MUTED, fontSize: 11 },
          splitLine: { show: false },
          axisLabel: { color: COLORS.MUTED, fontSize: 11, formatter: "{value}%" },
        },
      ],
      series: [
        {
          name: barName,
          type: "bar",
          yAxisIndex: 0,
          data: bars,
          itemStyle: { color: barColor, borderRadius: [2, 2, 0, 0] },
          barMaxWidth: 26,
        },
        {
          name: "上证综指相对开盘(%)",
          type: "line",
          yAxisIndex: 1,
          data: linePct,
          symbolSize: 5,
          lineStyle: { color: COLORS.ORANGE, width: 2 },
          itemStyle: { color: COLORS.ORANGE },
          markLine: {
            silent: true,
            symbol: "none",
            lineStyle: { color: "#9aa4b2", width: 1 },
            label: { show: false },
            data: [{ yAxis: 0 }],
          },
        },
      ],
    }, true);
  }

  // ---- Table 1: 20 Focus ETFs ----
  function renderEtfTable() {
    const snap = state.active;
    const basket = getFilteredBasket();
    if (!basket.length) return;

    // Always display the latest date in selected range (showing latest daily quotes/turnover immediately)
    let tableDate = basket[basket.length - 1].date;
    const latestFlowRow = [...basket].reverse().find((r) => r.net_flow !== null);
    if (state.sourceMode === "wind" && snap.prefer_table_date && snap.prefer_table_date <= state.dateEnd && snap.prefer_table_date >= state.dateStart) {
      tableDate = snap.prefer_table_date;
    }

    const rows = (snap.etf_daily_by_date?.[tableDate] || []).slice();
    const totalTurnover = rows.reduce((acc, r) => acc + (r.turnover || 0), 0);
    const maxTurnover = rows.reduce((m, r) => Math.max(m, r.turnover || 0), 0);
    const maxAbsPct = rows.reduce((m, r) => Math.max(m, Math.abs(r.pct_chg || 0)), 1);

    const hasFlowOnTableDate = rows.some((r) => r.net_flow !== null);
    const flowHint = !hasFlowOnTableDate && latestFlowRow ? ` · 净流入待披露（最新申赎 ${latestFlowRow.date}）` : "";
    $("etfTableTitle").textContent = `单只ETF所选区间末日表现（表格日期 ${tableDate}${flowHint}，按成交额降序）`;
    $("thNetFlow").textContent = state.sourceMode === "wind" ? "净流入(亿)" : "申赎估算(亿)";

    const q = state.etfQuery.trim().toLowerCase();
    const filtered = q
      ? rows.filter((r) => r.code.toLowerCase().includes(q) || r.name.toLowerCase().includes(q))
      : rows;

    const tbody = $("etfTable").querySelector("tbody");
    tbody.innerHTML = filtered
      .map((r) => {
        const sharePct = totalTurnover > 0 && r.turnover != null ? ((r.turnover / totalTurnover) * 100).toFixed(1) + "%" : "--";
        const barW = maxTurnover > 0 && r.turnover != null ? Math.max(2, (r.turnover / maxTurnover) * 100) : 0;

        let pctStyle = "";
        let pctClass = "num pct-cell";
        if (r.pct_chg != null) {
          const alpha = Math.min(0.28, (Math.abs(r.pct_chg) / maxAbsPct) * 0.24 + 0.04).toFixed(3);
          if (r.pct_chg > 0) {
            pctStyle = `background: rgba(217, 54, 48, ${alpha});`;
            pctClass += " up";
          } else if (r.pct_chg < 0) {
            pctStyle = `background: rgba(10, 160, 110, ${alpha});`;
            pctClass += " down";
          }
        }

        const nfClass = r.net_flow == null ? "num muted" : r.net_flow > 0 ? "num up" : r.net_flow < 0 ? "num down" : "num";
        const nfTitle = r.flow_date
          ? `净流入日期：${r.flow_date}${r.flow_source === "wind" ? "（Wind补充）" : "（Tushare）"}`
          : "当日份额待交易所披露";

        return `
          <tr>
            <td class="left"><code>${escapeHtml(r.code)}</code></td>
            <td class="left">${escapeHtml(r.name)}</td>
            <td class="num amt-cell">
              <div class="amt-bg" style="width:${barW.toFixed(1)}%"></div>
              <span class="amt-val">${fmtNum(r.turnover, 2)}</span>
            </td>
            <td class="num">${sharePct}</td>
            <td class="${pctClass}" style="${pctStyle}">${r.pct_chg == null ? "--" : `${fmtNum(r.pct_chg, 2, true)}%`}</td>
            <td class="${nfClass}" title="${escapeHtml(nfTitle)}">${fmtNum(r.net_flow, 2, true)}</td>
          </tr>
        `;
      })
      .join("");

    $("etfTableCount").textContent =
      `显示 ${filtered.length} / ${rows.length} 只ETF · 合计成交额 ${fmtNum(totalTurnover, 2)} 亿元 · 净流入与成交额可能因公布时间不同而对应不同日期，悬停净流入可查看日期`;
  }

  // ---- Part 2: Support Signal Charts ----
  function renderPart2Support() {
    const basket = getFilteredBasket().filter((r) => r.net_flow !== null);
    if (!basket.length) return;

    const latest = basket[basket.length - 1];
    const recent3 = basket.slice(-3);
    const recentSet = new Set(recent3.map((r) => r.date));
    const supportRows = basket.filter((r) => r.support);

    // Combine support days + recent 3 days in chronological order
    const combinedMap = new Map();
    supportRows.forEach((r) => combinedMap.set(r.date, { ...r, isRecent: recentSet.has(r.date) }));
    recent3.forEach((r) => combinedMap.set(r.date, { ...r, isRecent: true }));
    const combined = Array.from(combinedMap.values()).sort((a, b) => a.date.localeCompare(b.date));

    $("tagAmt").textContent = `最新成交额（${latest.date}）：${fmtNum(latest.turnover, 1)}亿`;
    $("tagNf").textContent = `最新净流入估算（${latest.date}）：${fmtNum(latest.net_flow, 1)}亿`;
    $("supportProvenance").textContent =
      `${state.active.source_label} · 当前区间 ${basket.length} 个交易日，符合托底条件 ${supportRows.length} 日（剔除 2024-09-24～2024-10-18、2026-01-14～2026-01-30 及 2026-02-02/13/26 极端窗口）。`;

    $("titleChartAmt").textContent = `Tushare · 日度成交额：${supportRows.length}个托底日（蓝） + 最近3个交易日（黄）· 时间序`;
    $("badgeChartAmt").textContent = `最新值 ${fmtNum(latest.turnover, 1)}亿`;
    $("titleChartNf").textContent = `Tushare · 日度净流入估算：${supportRows.length}个托底日（红） + 最近3个交易日（黄）· 时间序`;
    $("badgeChartNf").textContent = `最新值 ${fmtNum(latest.net_flow, 1)}亿`;

    const dates = combined.map((r) => r.date);

    // Chart 5: Support day turnover
    getChart("chartAmt").setOption({
      animation: false,
      grid: { left: 60, right: 28, top: 28, bottom: 72 },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        formatter(params) {
          const r = combined[params[0].dataIndex];
          const label = r.isRecent ? (r.support ? "托底日 · 近期" : "近期交易日") : "托底日";
          return `<b>${r.date}</b> (${label})<br/>成交额：<b>${fmtNum(r.turnover, 1)} 亿</b><br/>净流入估算：${fmtNum(r.net_flow, 1, true)} 亿`;
        },
      },
      xAxis: {
        type: "category",
        data: dates,
        axisLabel: { color: COLORS.MUTED, fontSize: 11, rotate: 35 },
        axisLine: { lineStyle: { color: "#d7dce4" } },
      },
      yAxis: {
        type: "value",
        name: "亿元",
        nameTextStyle: { color: COLORS.MUTED, fontSize: 11 },
        splitLine: { lineStyle: { color: COLORS.GRID } },
        axisLabel: { color: COLORS.MUTED, fontSize: 11 },
      },
      dataZoom: [
        { type: "slider", xAxisIndex: 0, height: 22, bottom: 8 },
      ],
      series: [
        {
          name: "日度成交额",
          type: "bar",
          data: combined.map((r) => ({
            value: r.turnover,
            itemStyle: { color: r.isRecent ? COLORS.YELLOW : COLORS.BLUE, borderRadius: [2, 2, 0, 0] },
          })),
          barMaxWidth: 24,
          markLine: {
            silent: true,
            symbol: "none",
            lineStyle: { type: "dashed", color: COLORS.AMBER_LINE, width: 1.5 },
            label: { show: false },
            data: [{ yAxis: latest.turnover }],
          },
        },
      ],
    }, true);

    // Chart 6: Support day net inflow
    getChart("chartNf").setOption({
      animation: false,
      grid: { left: 60, right: 28, top: 28, bottom: 72 },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        formatter(params) {
          const r = combined[params[0].dataIndex];
          const label = r.isRecent ? (r.support ? "托底日 · 近期" : "近期交易日") : "托底日";
          return `<b>${r.date}</b> (${label})<br/>净流入估算：<b>${fmtNum(r.net_flow, 1, true)} 亿</b><br/>成交额：${fmtNum(r.turnover, 1)} 亿`;
        },
      },
      xAxis: {
        type: "category",
        data: dates,
        axisLabel: { color: COLORS.MUTED, fontSize: 11, rotate: 35 },
        axisLine: { lineStyle: { color: "#d7dce4" } },
      },
      yAxis: {
        type: "value",
        name: "亿元",
        nameTextStyle: { color: COLORS.MUTED, fontSize: 11 },
        splitLine: { lineStyle: { color: COLORS.GRID } },
        axisLabel: { color: COLORS.MUTED, fontSize: 11 },
      },
      dataZoom: [
        { type: "slider", xAxisIndex: 0, height: 22, bottom: 8 },
      ],
      series: [
        {
          name: "日度净流入估算",
          type: "bar",
          data: combined.map((r) => ({
            value: r.net_flow,
            itemStyle: { color: r.isRecent ? COLORS.YELLOW : COLORS.RED, borderRadius: [2, 2, 0, 0] },
          })),
          barMaxWidth: 24,
          markLine: {
            silent: true,
            symbol: "none",
            lineStyle: { type: "dashed", color: COLORS.AMBER_LINE, width: 1.5 },
            label: { show: false },
            data: [{ yAxis: latest.net_flow }],
          },
        },
      ],
    }, true);
  }

  // ---- Part 3: Daily Panorama Charts + Drag-to-Sum Brush ----
  function attachDragSumBrush(wrapId, chartId, bandId, tipId, getRows, field, labelPrefix) {
    const wrap = $(wrapId);
    const box = $(chartId);
    const band = $(bandId);
    const tip = $(tipId);
    if (!wrap || !box || wrap.dataset.brushBound === "1") return;
    wrap.dataset.brushBound = "1";

    let dragging = false;
    let startX = 0;

    function clearBrush() {
      band.style.display = "none";
      tip.style.display = "none";
    }

    box.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      const rect = box.getBoundingClientRect();
      // Ignore clicks in the dataZoom slider area at bottom
      if (e.clientY - rect.top > rect.height - 56) return;
      dragging = true;
      startX = e.clientX - rect.left;
      clearBrush();
    });

    window.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      const ch = state.charts[chartId];
      if (!ch) return;
      const rect = box.getBoundingClientRect();
      const curX = Math.max(56, Math.min(rect.width - 64, e.clientX - rect.left));
      const x1 = Math.min(startX, curX);
      const x2 = Math.max(startX, curX);
      if (x2 - x1 < 8) return;

      const wrapRect = wrap.getBoundingClientRect();
      const offsetLeft = rect.left - wrapRect.left;
      band.style.display = "block";
      band.style.left = `${offsetLeft + x1}px`;
      band.style.width = `${x2 - x1}px`;

      const p1 = ch.convertFromPixel({ seriesIndex: 0 }, [x1, 100]);
      const p2 = ch.convertFromPixel({ seriesIndex: 0 }, [x2, 100]);
      const rows = getRows();
      if (!p1 || !p2 || !rows.length) return;
      const i1 = Math.max(0, Math.min(rows.length - 1, Math.round(p1[0])));
      const i2 = Math.max(0, Math.min(rows.length - 1, Math.round(p2[0])));
      const lo = Math.min(i1, i2);
      const hi = Math.max(i1, i2);
      let sum = 0;
      let count = 0;
      for (let i = lo; i <= hi; i++) {
        if (rows[i][field] != null) {
          sum += rows[i][field];
          count++;
        }
      }
      tip.style.display = "block";
      tip.textContent = `${labelPrefix}合计 ${fmtNum(sum, 1)} 亿元｜${rows[lo].date}～${rows[hi].date}（${count}交易日）`;
    });

    window.addEventListener("mouseup", () => {
      dragging = false;
    });

    box.addEventListener("dblclick", clearBrush);
  }

  function renderPart3Daily() {
    const basket = getFilteredBasket();
    if (!basket.length) return;

    $("part3Provenance").textContent =
      `区间：${basket[0].date}～${basket[basket.length - 1].date}（${basket.length} 个交易日）｜在下方日度柱状图上按住鼠标左键横向拖选可实时统计区间合计，双击图表清除选区。`;

    const dates = basket.map((r) => r.date);
    const turns = basket.map((r) => r.turnover);
    const idxVals = basket.map((r) => r.index_close);
    const validIdx = idxVals.filter((v) => v != null);
    const idxMin = validIdx.length ? Math.floor((Math.min(...validIdx) - 100) / 100) * 100 : 2500;
    const idxMax = validIdx.length ? Math.ceil((Math.max(...validIdx) + 100) / 100) * 100 : 4500;

    // Chart 7: Daily Turnover + SSE Composite
    getChart("chartDAmt").setOption({
      animation: false,
      grid: { left: 64, right: 64, top: 38, bottom: 64 },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "cross" },
        formatter(params) {
          const r = basket[params[0].dataIndex];
          return [
            `<b>${r.date}</b>`,
            `20只ETF日度成交额：<b>${fmtNum(r.turnover, 2)} 亿</b>`,
            `上证综指：<b>${fmtNum(r.index_close, 2)}</b>（${fmtNum(r.index_pct, 2, true)}%）`,
            `覆盖：${r.covered}/${r.listed} 只已上市`,
          ].join("<br/>");
        },
      },
      legend: { top: 4, data: ["20只ETF日度成交额", "上证综指"], textStyle: { fontSize: 12 } },
      xAxis: {
        type: "category",
        data: dates,
        axisLabel: { color: COLORS.MUTED, fontSize: 11 },
        axisLine: { lineStyle: { color: "#d7dce4" } },
      },
      yAxis: [
        {
          type: "value",
          name: "亿元",
          nameTextStyle: { color: COLORS.MUTED, fontSize: 11 },
          splitLine: { lineStyle: { color: COLORS.GRID } },
          axisLabel: { color: COLORS.MUTED, fontSize: 11 },
        },
        {
          type: "value",
          name: "上证综指 (点)",
          min: idxMin,
          max: idxMax,
          nameTextStyle: { color: COLORS.MUTED, fontSize: 11 },
          splitLine: { show: false },
          axisLabel: { color: COLORS.MUTED, fontSize: 11 },
        },
      ],
      dataZoom: [
        { type: "slider", xAxisIndex: 0, height: 22, bottom: 10 },
      ],
      series: [
        {
          name: "20只ETF日度成交额",
          type: "bar",
          yAxisIndex: 0,
          data: turns,
          itemStyle: { color: COLORS.BLUE },
        },
        {
          name: "上证综指",
          type: "line",
          yAxisIndex: 1,
          data: idxVals,
          showSymbol: false,
          lineStyle: { color: COLORS.ORANGE, width: 1.8 },
          itemStyle: { color: COLORS.ORANGE },
        },
      ],
    }, true);

    attachDragSumBrush("wrapDAmt", "chartDAmt", "brushBandAmt", "brushTipAmt", getFilteredBasket, "turnover", "已选成交额");

    // Chart 8: Daily Net Inflow + SSE Composite
    const flowBasket = basket.filter((r) => r.net_flow !== null);
    const fDates = flowBasket.map((r) => r.date);
    const fIdxVals = flowBasket.map((r) => r.index_close);

    getChart("chartDNf").setOption({
      animation: false,
      grid: { left: 64, right: 64, top: 38, bottom: 64 },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "cross" },
        formatter(params) {
          const r = flowBasket[params[0].dataIndex];
          return [
            `<b>${r.date}</b>`,
            `20只ETF日度净流入估算：<b>${fmtNum(r.net_flow, 2, true)} 亿</b>`,
            `上证综指：<b>${fmtNum(r.index_close, 2)}</b>（${fmtNum(r.index_pct, 2, true)}%）`,
            `份额覆盖：${r.flow_covered}/${r.listed} 只已上市`,
          ].join("<br/>");
        },
      },
      legend: { top: 4, data: ["日度净流入估算", "上证综指"], textStyle: { fontSize: 12 } },
      xAxis: {
        type: "category",
        data: fDates,
        axisLabel: { color: COLORS.MUTED, fontSize: 11 },
        axisLine: { lineStyle: { color: "#d7dce4" } },
      },
      yAxis: [
        {
          type: "value",
          name: "亿元",
          nameTextStyle: { color: COLORS.MUTED, fontSize: 11 },
          splitLine: { lineStyle: { color: COLORS.GRID } },
          axisLabel: { color: COLORS.MUTED, fontSize: 11 },
        },
        {
          type: "value",
          name: "上证综指 (点)",
          min: idxMin,
          max: idxMax,
          nameTextStyle: { color: COLORS.MUTED, fontSize: 11 },
          splitLine: { show: false },
          axisLabel: { color: COLORS.MUTED, fontSize: 11 },
        },
      ],
      dataZoom: [
        { type: "slider", xAxisIndex: 0, height: 22, bottom: 10 },
      ],
      series: [
        {
          name: "日度净流入估算",
          type: "bar",
          yAxisIndex: 0,
          itemStyle: { color: COLORS.RED },
          data: flowBasket.map((r) => ({
            value: r.net_flow,
            itemStyle: { color: r.net_flow >= 0 ? COLORS.RED : COLORS.GREEN },
          })),
        },
        {
          name: "上证综指",
          type: "line",
          yAxisIndex: 1,
          data: fIdxVals,
          showSymbol: false,
          lineStyle: { color: COLORS.ORANGE, width: 1.8 },
          itemStyle: { color: COLORS.ORANGE },
        },
      ],
    }, true);

    attachDragSumBrush(
      "wrapDNf",
      "chartDNf",
      "brushBandNf",
      "brushTipNf",
      () => getFilteredBasket().filter((r) => r.net_flow !== null),
      "net_flow",
      "已选净流入"
    );
  }

  // ---- Chart 9: 12 Broad-Based ETF Categories Stacked Bar + Cumulative Line ----
  function renderBroadChart() {
    const broad = state.active?.broad;
    const rows = getFilteredBroad();
    if (!broad || !rows.length) {
      $("broadProvenance").textContent = "当前所选历史区间暂无宽基分类净流入数据。";
      return;
    }

    const cats = broad.categories;
    $("broadProvenance").textContent =
      `区间：${rows[0].date}～${rows[rows.length - 1].date}（${rows.length} 个交易日，覆盖 ${cats.length} 大纯境内宽基分类，全部12类完整覆盖）。`;

    const dates = rows.map((r) => r.date);
    let cumAcc = 0;
    const cumSeries = rows.map((r) => {
      if (r.total != null) cumAcc = Number((cumAcc + r.total).toFixed(2));
      return cumAcc;
    });

    const series = cats.map((cat, idx) => ({
      name: cat,
      type: "bar",
      stack: "broad",
      yAxisIndex: 0,
      data: rows.map((r) => r.values[cat] ?? 0),
      itemStyle: { color: BROAD_PALETTE[idx % BROAD_PALETTE.length] },
      barMaxWidth: 28,
    }));

    series.push({
      name: "累计净流入估算",
      type: "line",
      yAxisIndex: 1,
      data: cumSeries,
      symbolSize: 5,
      lineStyle: { color: "#1c2330", width: 2 },
      itemStyle: { color: "#1c2330" },
    });

    getChart("chartBroad").setOption({
      animation: false,
      grid: { left: 64, right: 64, top: 66, bottom: 64 },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        formatter(params) {
          const i = params[0]?.dataIndex ?? 0;
          const r = rows[i];
          const lines = [
            `<b>${r.date}</b> · 当日合计：<b>${fmtNum(r.total, 2, true)} 亿</b>`,
            `区间累计净流入：<b>${fmtNum(cumSeries[i], 2, true)} 亿</b>`,
            `<hr style="border:none;border-top:1px solid #eef0f4;margin:4px 0;"/>`,
          ];
          cats.forEach((cat, idx) => {
            const val = r.values[cat];
            const dot = `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${BROAD_PALETTE[idx % BROAD_PALETTE.length]};margin-right:5px;"></span>`;
            lines.push(`${dot}${cat}：${fmtNum(val, 2, true)} 亿`);
          });
          return lines.join("<br/>");
        },
      },
      legend: {
        type: "scroll",
        top: 4,
        data: [...cats, "累计净流入估算"],
        textStyle: { fontSize: 11.5 },
      },
      xAxis: {
        type: "category",
        data: dates,
        axisLabel: { color: COLORS.MUTED, fontSize: 11 },
        axisLine: { lineStyle: { color: "#d7dce4" } },
      },
      yAxis: [
        {
          type: "value",
          name: "当日净流入估算（亿元）",
          nameTextStyle: { color: COLORS.MUTED, fontSize: 11 },
          splitLine: { lineStyle: { color: COLORS.GRID } },
          axisLabel: { color: COLORS.MUTED, fontSize: 11 },
        },
        {
          type: "value",
          name: "累计（亿元）",
          nameTextStyle: { color: COLORS.MUTED, fontSize: 11 },
          splitLine: { show: false },
          axisLabel: { color: COLORS.MUTED, fontSize: 11 },
        },
      ],
      dataZoom: [
        { type: "slider", xAxisIndex: 0, height: 22, bottom: 10 },
      ],
      series,
    }, true);
  }

  // ---- Table 2: 12-Category Recent Heatmap ----
  function renderBroadTable() {
    const broad = state.active?.broad;
    const rows = getFilteredBroad().slice(-22).reverse();
    const tbl = $("broadTable");
    if (!broad || !rows.length) {
      tbl.querySelector("thead").innerHTML = "";
      tbl.querySelector("tbody").innerHTML = `<tr><td class="muted">暂无宽基分类数据</td></tr>`;
      $("broadTableCount").textContent = "";
      return;
    }

    const cats = broad.categories;
    const maxByCol = { total: 1 };
    cats.forEach((c) => (maxByCol[c] = 1));
    rows.forEach((r) => {
      if (r.total != null) maxByCol.total = Math.max(maxByCol.total, Math.abs(r.total));
      cats.forEach((c) => {
        if (r.values[c] != null) maxByCol[c] = Math.max(maxByCol[c], Math.abs(r.values[c]));
      });
    });

    tbl.querySelector("thead").innerHTML = `
      <tr>
        <th class="left">日期</th>
        <th>合计</th>
        ${cats.map((c) => `<th>${escapeHtml(c)}</th>`).join("")}
      </tr>
    `;

    function heatCell(val, colMax, digits = 2) {
      if (val === null || val === undefined) return `<td class="muted">--</td>`;
      const ratio = colMax > 0 ? Math.min(1, Math.abs(val) / colMax) : 0;
      const alpha = (ratio * 0.34 + (val !== 0 ? 0.03 : 0)).toFixed(3);
      const bg = val > 0 ? `rgba(217, 54, 48, ${alpha})` : val < 0 ? `rgba(10, 160, 110, ${alpha})` : "transparent";
      const cls = val > 0 ? "up" : val < 0 ? "down" : "muted";
      return `<td class="${cls}" style="background:${bg};">${fmtNum(val, digits, true)}</td>`;
    }

    tbl.querySelector("tbody").innerHTML = rows
      .map((r) => {
        const cells = cats.map((c) => heatCell(r.values[c], maxByCol[c], 2)).join("");
        return `<tr><td class="left"><b>${r.date}</b></td>${heatCell(r.total, maxByCol.total, 1)}${cells}</tr>`;
      })
      .join("");

    $("broadTableCount").textContent = `展示最近 ${rows.length} 个交易日（${rows[rows.length - 1].date}～${rows[0].date}），单位：亿元。`;
  }

  // ---- CSV Export ----
  function exportCsv() {
    const snap = state.active;
    if (!snap) return;
    const basket = getFilteredBasket();
    const header = [
      "source", "verification", "record_type", "date", "ts_code", "name",
      "close", "pct_chg", "turnover", "net_flow", "shares", "unit_nav", "covered", "total",
    ];
    const lines = [header.map((h) => `"${h}"`).join(",")];

    const csvVal = (v) => (v === null || v === undefined ? '""' : `"${String(v).replaceAll('"', '""')}"`);

    basket.forEach((b) => {
      lines.push([
        snap.source, "verified", "basket_daily", b.date, "BASKET20", "20只重点ETF篮子",
        b.index_close, b.index_pct, b.turnover, b.net_flow, "", "", b.covered, b.listed,
      ].map(csvVal).join(","));

      const etfs = snap.etf_daily_by_date?.[b.date] || [];
      etfs.forEach((e) => {
        lines.push([
          snap.source, "verified", "etf_daily", b.date, e.ts_code, e.name,
          e.close, e.pct_chg, e.turnover, e.net_flow, e.shares, e.unit_nav, "", "",
        ].map(csvVal).join(","));
      });
    });

    const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `etf-${snap.source}-${state.dateStart || "all"}-${state.dateEnd || "all"}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  // ---- CSV / JSON Local Import ----
  function handleFileImport(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = String(reader.result || "").trim();
        let importedSnap;
        if (file.name.toLowerCase().endsWith(".json")) {
          importedSnap = JSON.parse(text);
        } else {
          // Parse CSV: date,ts_code,name,close,pct_chg,turnover,net_flow,shares,unit_nav,index_close
          const rows = text.split(/\r?\n/).filter(Boolean);
          const cols = rows[0].split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
          const byDate = {};
          const idxByDate = {};
          for (let i = 1; i < rows.length; i++) {
            const vals = rows[i].split(",").map((v) => v.trim().replace(/^"|"$/g, ""));
            const rec = {};
            cols.forEach((c, idx) => (rec[c] = vals[idx]));
            const dt = rec.date;
            if (!dt) continue;
            if (!byDate[dt]) byDate[dt] = [];
            byDate[dt].push({
              code: (rec.ts_code || "").split(".")[0],
              ts_code: rec.ts_code || "",
              name: rec.name || rec.ts_code || "",
              close: rec.close ? Number(rec.close) : null,
              pct_chg: rec.pct_chg ? Number(rec.pct_chg) : null,
              turnover: rec.turnover ? Number(rec.turnover) : null,
              net_flow: rec.net_flow ? Number(rec.net_flow) : null,
              flow_date: dt,
              shares: rec.shares ? Number(rec.shares) : null,
              unit_nav: rec.unit_nav ? Number(rec.unit_nav) : null,
            });
            if (rec.index_close) idxByDate[dt] = Number(rec.index_close);
          }
          const dates = Object.keys(byDate).sort();
          const daily_basket = dates.map((dt) => {
            const list = byDate[dt];
            const turnover = Number(list.reduce((a, x) => a + (x.turnover || 0), 0).toFixed(2));
            const net_flow = Number(list.reduce((a, x) => a + (x.net_flow || 0), 0).toFixed(2));
            return {
              date: dt,
              turnover,
              net_flow,
              index_close: idxByDate[dt] ?? null,
              index_pct: null,
              covered: list.length,
              flow_covered: list.length,
              listed: list.length,
              support: net_flow > 100,
            };
          });
          importedSnap = {
            ...(state.snapshots.tushare || {}),
            source: "imported",
            source_label: `本地导入文件（${file.name}）`,
            badge: "本地导入数据",
            collected_at: new Date().toLocaleString("zh-CN"),
            date_start: dates[0] || "",
            date_end: dates[dates.length - 1] || "",
            latest_flow_date: dates[dates.length - 1] || "",
            daily_basket,
            etf_daily_by_date: byDate,
          };
        }
        state.snapshots.imported = importedSnap;
        selectSource("imported", true);
      } catch (err) {
        alert(`导入失败：${err.message}`);
      }
    };
    reader.readAsText(file, "utf-8");
  }

  // ---- Event Bindings ----
  function bindEvents() {
    $("btnTushare").addEventListener("click", () => selectSource("tushare", false));
    $("btnWindData").addEventListener("click", () => selectSource("wind", false));
    $("btnWind").addEventListener("click", () => $("fileImport").click());
    $("fileImport").addEventListener("change", (e) => handleFileImport(e.target.files?.[0]));
    $("btnExport").addEventListener("click", exportCsv);
    $("btnRefresh").addEventListener("click", loadSnapshots);

    $("btnApply").addEventListener("click", () => {
      state.dateStart = $("dateStart").value;
      state.dateEnd = $("dateEnd").value;
      renderAll();
    });

    $("etfSearch").addEventListener("input", (e) => {
      state.etfQuery = e.target.value;
      renderEtfTable();
    });
  }

  bindEvents();
  loadSnapshots();
})();
