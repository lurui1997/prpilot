# prpilot

**Stop opening PRs that sit unreviewed for months.**

`prpilot` is a **zero-dependency** Node.js 18+ CLI that helps open-source contributors find active, fast-merging repositories, scout zero-competition issues, unblock open pull requests first, and publish a self-updating contribution dashboard to GitHub Pages for free.

- **Zero npm dependencies** — pure Node.js ESM, tiny footprint, instant startup.
- **5-point pre-flight gate** — measures real external merge velocity, detects CLA & discussion-first traps, checks open-PR backlog, and scores CI friction before you write a line of code.
- **P0-first workflow** — audits failing CI, requested changes, and merge conflicts across your in-flight PRs before scouting new issues.
- **Zero-server dashboard** — generates a single-file dark/light responsive SVG dashboard with live search, status filter chips, interactive tooltips, and a one-command GitHub Pages workflow.

---

## Dashboard Preview

<p align="center">
  <img src="docs/preview-desktop.png" alt="prpilot Desktop Dashboard Preview" width="76%" />
  <img src="docs/preview-mobile.png" alt="prpilot Mobile Dashboard Preview" width="21%" />
</p>

- **Dark slate & porcelain light themes** with instant toggle and tabular numerals.
- **Interactive SVG trend chart & 30-day merge heatmap** with hover/tap tooltips.
- **Open PR Queue** with live search and status filter chips (`All`, `Failing CI`, `Needs Changes`, `Conflicts`, `Waiting`).
- **Zero horizontal overflow on mobile** (verified at `390×844` and `1440×900`).

---

## 30-Second Quickstart

Requires **Node.js 18+**. Uses `gh` CLI when authenticated, otherwise `GITHUB_TOKEN` / `GH_TOKEN`, otherwise public GitHub REST reads.

```bash
# Run directly with npx (or clone and run `node bin/prpilot.mjs`)
npx oss-pr-pilot doctor
npx oss-pr-pilot radar --lang go,python,rust,typescript --limit 6
npx oss-pr-pilot check <owner/repo>
npx oss-pr-pilot scout <owner/repo>
npx oss-pr-pilot queue <github-user>
npx oss-pr-pilot dashboard <github-user> --serve
npx oss-pr-pilot init-pages <github-user>
```

---

## Commands

### 1. `prpilot doctor` — Contributor Readiness Check (< 2s)

Verifies your Node.js runtime, `gh` CLI authentication & token scopes (explicitly noting if `workflow` scope is absent so you avoid touching `.github/workflows/`), git commit identity (recommending GitHub's `noreply` email for Contributors attribution), and live REST/GraphQL rate limits.

```text
PR Pilot Doctor  ▲ READY WITH NOTES

  ● PASS  Node.js runtime        v20.11.0
  ● PASS  GitHub authentication  gh CLI (scopes: gist, read:org, repo)
  ● PASS  Git commit identity    Octocat <1+octocat@users.noreply.github.com>
  ● PASS  GitHub API rate limit  REST 4989/5000 · GraphQL 4940/5000 · Search 22/30

  i workflow scope absent — avoid editing .github/workflows/ in PRs
```

### 2. `prpilot radar` — Fast-Merge Repository Radar

Searches active GitHub repositories by language, topic, and star band, runs the 5-point `check` engine with controlled concurrency, and ranks the best candidates for contribution.

```bash
prpilot radar --lang python,go,rust,typescript --topic ai --limit 6
```

```text
PR Pilot Radar  2 ranked of 4 evaluated
  lang:go,python · stars:50..50000

── Top Candidates (2)
   1.  acme/fast-tool     ● FAST_MERGE  █████████░  92/100  ★840   18 ext/14d  clean
   2.  acme/router-core   ● FAST_MERGE  █████████░  90/100  ★7069  65 ext/14d  clean

  Next: prpilot scout acme/fast-tool
```

### 3. `prpilot check <owner/repo>` — 5-Point Pre-Flight Check

Evaluates any repository in seconds before you invest engineering time:

```text
vllm-project/semantic-router  ● FAST_MERGE  █████████░  90/100  ★7069 · branch:main

── 5-Point Pre-Flight Checks
  1.  External merge velocity  ██████ 35/35  65 external / 14d (502 total)
  2.  CLA & discussion gates   █████░ 22/25  none detected
  3.  Competition & backlog    █████░ 18/20  385 open PRs · backlog ratio 0.77
  4.  Workflow & CI friction   █████░ 15/20  51 active workflows · 0 action_required
```

### 4. `prpilot scout <owner/repo>` — Zero-Competition Issue Finder

Cross-checks open PRs, issue timelines, and comment claims to surface unassigned, uncontested bug and `good first issue` candidates.

### 5. `prpilot queue <github-user>` — P0 Unblock Queue

Groups all open external PRs by urgency: `FAILING_CI` → `CHANGES_REQUESTED` → `CONFLICTS` → `READY_WAITING`. Always clear P0 blockers before opening new PRs.

### 6. `prpilot dashboard <github-user>` — Static Contribution Dashboard

Generates a standalone `index.html` + `data.json` (works via `file://`, GitHub Pages, Vercel, or `--serve`).

```bash
prpilot dashboard octocat --out ./dist-dashboard --tz UTC --days 30 --serve
```

### 7. `prpilot init-pages <github-user>` — Free GitHub Pages Auto-Deploy

Writes `.github/workflows/prpilot-dashboard.yml` to refresh and deploy your dashboard to GitHub Pages every 6 hours + on manual trigger, with zero server and zero extra secrets (uses the built-in `GITHUB_TOKEN`).

```bash
prpilot init-pages octocat --tz UTC
# 1. Commit and push .github/workflows/prpilot-dashboard.yml
# 2. Repo Settings → Pages → Source → select "GitHub Actions"
# 3. Actions → PR Pilot Dashboard → Run workflow
```

All commands support `--json` for scripting and respect `NO_COLOR` / non-TTY pipes.

---

## The 5-Point Gate Philosophy

Most wasted open-source effort happens *before* writing code. `prpilot` encodes five empirical filters:

1. **External merge velocity (35 pts)** — Only counts PRs merged by *external* non-bot contributors in the last 14 days.
2. **CLA & discussion-first gates (25 pts)** — Scans `CONTRIBUTING.md`, PR templates, and recent closed-PR comments for CLA bots or "discuss before opening a PR" policies.
3. **Competition & backlog (20 pts)** — Compares open PR count against 14-day merge throughput so you avoid review graveyards.
4. **Workflow & CI friction (20 pts)** — Flags heavy CI matrices and `action_required` approval bottlenecks.
5. **Verdict thresholds** — `● FAST_MERGE` (75+), `▲ CAUTIOUS` (50–74 or gate detected), `✕ AVOID` (< 50 or archived).

---

## 中文快速上手

`prpilot` 是一个**零依赖**的开源贡献效率工具（Node.js 18+ 原生 ESM），帮你把时间花在真正会合入的仓库和 Issue 上：

1. **环境体检**：`prpilot doctor` — 2 秒检查 Node 版本、`gh` 授权与 `workflow` 权限、Git 署名和 API 额度。
2. **快合仓雷达**：`prpilot radar --lang go,python --limit 6` — 自动扫描近期活跃仓库并用 5 点体检引擎排序。
3. **仓库前置体检**：`prpilot check <owner/repo>` — 评估外部 PR 合入速度、CLA/先讨论门禁、在途积压与 CI 摩擦。
4. **零竞争 Issue 挖掘**：`prpilot scout <owner/repo>` — 过滤已有在途 PR 或已被认领的 Issue。
5. **P0 解阻队列**：`prpilot queue <github-user>` — 按 CI 失败、需修改、冲突、待审分组，优先修绿存量 PR。
6. **一键生成贡献看板并免费托管**：`prpilot dashboard <github-user> --serve` 或 `prpilot init-pages <github-user>` 生成每 6 小时自动更新的 GitHub Pages 工作流。

---

## License

MIT
