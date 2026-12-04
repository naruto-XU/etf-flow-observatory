# 20只重点ETF资金观测看板 (ETF Flow Observatory)

盘中量能 · 托底信号 · 日度资金全景

- **主数据源**：Tushare（`fund_daily`、`etf_share_size`、`index_daily`、`etf_basic`）
- **补充数据源**：Wind（盘中 1 分钟 / 15 分钟 K 线，以及 Tushare 尚未披露时的最新交易日净流入补充）
- **本地运行**：`node server.mjs`（默认监听 `http://127.0.0.1:4173`）
- **静态发布**：推送 `public/`（含 `public/data/tushare_snapshot.json`）至 `main` 分支后，由 GitHub Actions 自动部署至 GitHub Pages。
