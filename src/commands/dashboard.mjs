// prpilot dashboard <github-user>: static, self-contained PR dashboard for any GitHub user.

import fs from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { parseUser, repoFromUrl, dateInTz, dateTimeInTz, addDays, color } from "../util.mjs";
import { ui } from "../ui.mjs";
import { fetchOpenPrs, buildQueue, isExternalRepo, QUEUE_GROUPS } from "./queue.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const TEMPLATE_PATH = path.join(HERE, "..", "dashboard", "template.html");

async function safe(p, fallback) {
  try {
    return await p;
  } catch (err) {
    if (err && err.rateLimited) throw err;
    return fallback;
  }
}

export async function fetchMergedPrs(client, user, sinceDate) {
  const res = await client.search("issues", `is:pr is:merged author:${user} merged:>=${sinceDate}`, {
    perPage: 100,
    maxPages: 5,
    sort: "updated",
    order: "desc",
  });
  return (res.items || []).map((it) => ({
    repo: repoFromUrl(it.repository_url),
    number: it.number,
    title: it.title,
    url: it.html_url,
    createdAt: it.created_at,
    mergedAt: (it.pull_request && it.pull_request.merged_at) || it.closed_at,
  }));
}

/** Pure aggregation of merged + open PRs into the dashboard data model. */
export function buildDashboardData({ user, merged = [], openPrs = [], exclude = [], includeOwn = false, tz = "UTC", now = Date.now(), profile = null, days = 30 }) {
  const today = dateInTz(now, tz);
  const ext = (repo) => isExternalRepo(repo, user, exclude, includeOwn);

  const mergedNorm = merged
    .filter((m) => m.mergedAt)
    .map((m) => ({ ...m, date: dateInTz(m.mergedAt, tz), external: ext(m.repo) }));

  const dates = [];
  for (let i = days - 1; i >= 0; i--) dates.push(addDays(today, -i));
  const dailyMap = new Map(dates.map((d) => [d, { date: d, external: 0, own: 0, total: 0 }]));
  for (const m of mergedNorm) {
    const row = dailyMap.get(m.date);
    if (!row) continue;
    row.total++;
    if (m.external) row.external++;
    else row.own++;
  }
  const daily = [...dailyMap.values()];

  const last7 = new Set(dates.slice(-7));
  const mergedToday = mergedNorm.filter((m) => m.date === today);
  const merged7 = mergedNorm.filter((m) => last7.has(m.date));
  const inWindow = mergedNorm.filter((m) => dailyMap.has(m.date));

  const openNorm = openPrs.map((p) => ({ ...p, external: ext(p.repo) }));
  const openExternal = openNorm.filter((p) => p.external);
  const queue = buildQueue(openPrs, { user, exclude, includeOwn, now });

  const repoMap = new Map();
  const touch = (repo, external) => {
    if (!repoMap.has(repo)) repoMap.set(repo, { repo, external, merged: 0, open: 0 });
    return repoMap.get(repo);
  };
  for (const m of inWindow) touch(m.repo, m.external).merged++;
  for (const p of openNorm) touch(p.repo, p.external).open++;
  const repos = [...repoMap.values()].sort((a, b) => b.merged - a.merged || b.open - a.open || a.repo.localeCompare(b.repo));

  const activeDays = daily.filter((d) => d.total > 0).length;
  let streak = 0;
  for (let i = daily.length - 1; i >= 0; i--) {
    if (daily[i].total > 0) streak++;
    else if (i === daily.length - 1) continue; // today may still be in progress
    else break;
  }
  const best = daily.reduce((b, d) => (d.total > (b ? b.total : 0) ? d : b), null);

  const byMergedDesc = (a, b) => new Date(b.mergedAt) - new Date(a.mergedAt);
  const recentMerged = [...mergedNorm].sort(byMergedDesc).slice(0, 40).map((m) => ({
    repo: m.repo,
    number: m.number,
    title: m.title,
    url: m.url,
    mergedAt: m.mergedAt,
    mergedLocal: dateTimeInTz(m.mergedAt, tz),
    external: m.external,
  }));

  const openList = [];
  for (const g of QUEUE_GROUPS) {
    for (const p of queue.groups[g]) openList.push({ ...p, status: g, external: true });
  }
  for (const p of openNorm.filter((p) => !p.external)) {
    openList.push({
      repo: p.repo,
      number: p.number,
      title: p.title,
      url: p.url,
      draft: !!p.draft,
      ci: p.ci,
      review: p.review,
      mergeableState: p.mergeableState,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      status: "OWN_REPO",
      external: false,
    });
  }

  return {
    schema: "prpilot-dashboard/1",
    user,
    profile: profile
      ? { name: profile.name || null, avatarUrl: profile.avatar_url || null, url: profile.html_url || `https://github.com/${user}` }
      : { name: null, avatarUrl: null, url: `https://github.com/${user}` },
    timezone: tz,
    generatedAt: new Date(now).toISOString(),
    generatedLocal: dateTimeInTz(now, tz),
    windowDays: days,
    exclude,
    kpis: {
      mergedToday: mergedToday.length,
      mergedTodayExternal: mergedToday.filter((m) => m.external).length,
      merged7d: merged7.length,
      merged7dExternal: merged7.filter((m) => m.external).length,
      mergedWindow: inWindow.length,
      mergedWindowExternal: inWindow.filter((m) => m.external).length,
      openExternal: openExternal.length,
      openTotal: openNorm.length,
      externalReposMerged: new Set(inWindow.filter((m) => m.external).map((m) => m.repo)).size,
      needsAction: queue.needsAction,
      queue: queue.counts,
    },
    daily,
    heatmap: daily.map((d) => ({ date: d.date, count: d.total, external: d.external })),
    heatmapStats: { activeDays, streak, bestDay: best && best.total ? best.date : null, bestCount: best ? best.total : 0 },
    repos,
    recentMerged,
    openPrs: openList,
  };
}

export function renderHtml(template, data) {
  const json = JSON.stringify(data).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  return template.replace("/*__PRPILOT_DATA__*/null", () => json);
}

export async function generateDashboard(client, userInput, opts = {}) {
  const user = parseUser(userInput);
  const tz = opts.tz || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const now = opts.now ?? Date.now();
  const days = opts.days || 30;
  const exclude = opts.exclude || [];
  const outDir = path.resolve(opts.out || "./dist-dashboard");

  // Look back a little extra so time-zone offsets never drop a boundary day.
  const since = addDays(dateInTz(now, tz), -(days + 1));
  const [profile, merged, open] = await Promise.all([
    safe(client.api(`users/${user}`), null),
    fetchMergedPrs(client, user, since),
    fetchOpenPrs(client, user, { maxPages: 3 }),
  ]);
  if (!profile) throw new Error(`GitHub user "${user}" was not found or could not be read.`);

  const data = buildDashboardData({
    user,
    merged,
    openPrs: open.prs,
    exclude,
    includeOwn: !!opts.includeOwn,
    tz,
    now,
    profile,
    days,
  });
  const template = await fs.readFile(TEMPLATE_PATH, "utf8");
  const html = renderHtml(template, data);
  await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(path.join(outDir, "data.json"), JSON.stringify(data, null, 2) + "\n");
  await fs.writeFile(path.join(outDir, "index.html"), html);
  return { outDir, data, files: [path.join(outDir, "index.html"), path.join(outDir, "data.json")] };
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

export function serveDirectory(dir, port = 4173, host = "127.0.0.1") {
  const root = path.resolve(dir);
  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
      let filePath = path.normalize(path.join(root, urlPath));
      if (!filePath.startsWith(root)) {
        res.writeHead(403).end("Forbidden");
        return;
      }
      let stat = await fs.stat(filePath).catch(() => null);
      if (stat && stat.isDirectory()) {
        filePath = path.join(filePath, "index.html");
        stat = await fs.stat(filePath).catch(() => null);
      }
      if (!stat) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found");
        return;
      }
      const body = await fs.readFile(filePath);
      res.writeHead(200, { "Content-Type": MIME[path.extname(filePath)] || "application/octet-stream", "Cache-Control": "no-cache" });
      res.end(body);
    } catch (err) {
      res.writeHead(500).end("Server error");
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(server));
  });
}

export function formatDashboard(r, theme = ui) {
  const { c, pill, header } = theme;
  const k = r.data.kpis;
  return [
    header(`Dashboard for @${r.data.user}`, `${pill("OK", "BUILT")}  ${c.dim(`${r.data.generatedLocal} ${r.data.timezone}`)}`),
    "",
    `  ${c.dim("Merged:")}  today ${c.bold(String(k.mergedToday))} · 7d ${c.bold(String(k.merged7d))} · ${r.data.windowDays}d ${c.bold(String(k.mergedWindow))} (${k.mergedWindowExternal} external)`,
    `  ${c.dim("In-flight:")} ${c.bold(String(k.openExternal))} open external PRs (${k.needsAction} need action)`,
    ...r.files.map((f) => `  ${c.dim("Wrote:")}   ${c.cyan(f)}`),
  ].join("\n");
}
