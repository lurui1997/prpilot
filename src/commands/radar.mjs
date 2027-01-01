// `prpilot radar`: discover active, fast-merging open-source repos across languages & topics.

import { runCheck } from "./check.mjs";
import { daysAgoIso, truncate } from "../util.mjs";
import { ui } from "../ui.mjs";

export const DEFAULT_LANGS = ["python", "go", "rust", "typescript"];

export function parseLangs(input) {
  if (!input) return [...DEFAULT_LANGS];
  return [...new Set(
    String(input)
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  )];
}

export function buildRadarQueries({
  langs = DEFAULT_LANGS,
  topic = "",
  minStars = 50,
  maxStars = 50000,
  pushedDays = 14,
  now = Date.now(),
} = {}) {
  const since = daysAgoIso(pushedDays, now);
  const base = [
    "archived:false",
    "fork:false",
    `stars:${minStars}..${maxStars}`,
    `pushed:>=${since}`,
  ];
  if (topic) base.push(`topic:${String(topic).trim().toLowerCase()}`);
  const list = langs && langs.length ? langs : [""];
  return list.map((lang) => {
    const parts = [...base];
    if (lang) parts.push("language:" + (/\s/.test(lang) ? JSON.stringify(lang) : lang));
    return { lang: lang || "any", q: parts.join(" ") };
  });
}

const VERDICT_RANK = { FAST_MERGE: 0, CAUTIOUS: 1, AVOID: 2 };

export function rankRadarResults(results, { limit = 6 } = {}) {
  return [...results]
    .sort((a, b) => {
      const vr = (VERDICT_RANK[a.verdict] ?? 9) - (VERDICT_RANK[b.verdict] ?? 9);
      if (vr !== 0) return vr;
      if (b.score !== a.score) return b.score - a.score;
      const ea = a.checks?.velocity?.externalMerged || 0;
      const eb = b.checks?.velocity?.externalMerged || 0;
      if (eb !== ea) return eb - ea;
      return (b.stars || 0) - (a.stars || 0);
    })
    .slice(0, limit);
}

async function mapPool(items, concurrency, fn) {
  const out = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const cur = idx++;
      out[cur] = await fn(items[cur], cur);
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return out;
}

export async function runRadar(
  client,
  {
    langs = DEFAULT_LANGS,
    topic = "",
    limit = 6,
    minStars = 50,
    maxStars = 50000,
    concurrency = 3,
    now = Date.now(),
  } = {},
) {
  const queries = buildRadarQueries({ langs, topic, minStars, maxStars, now });
  const perQuery = Math.max(3, Math.min(10, Math.ceil((limit * 2.5) / queries.length)));

  const searchErrors = [];
  const searchBuckets = await Promise.all(
    queries.map(async ({ lang, q }) => {
      try {
        const res = await client.api("search/repositories", {
          query: { q, sort: "updated", order: "desc", per_page: perQuery },
        });
        return ((res && res.items) || []).map((r) => ({
          fullName: r.full_name,
          language: r.language || lang,
          stars: r.stargazers_count || 0,
          description: r.description || "",
          openIssues: r.open_issues_count || 0,
          url: r.html_url || `https://github.com/${r.full_name}`,
        }));
      } catch (err) {
        searchErrors.push(err);
        return [];
      }
    }),
  );
  if (searchErrors.length > 0 && searchErrors.length === queries.length) {
    throw searchErrors.find((err) => err && err.rateLimited) ?? searchErrors[0];
  }

  // Interleave across language buckets for balanced diversity, then deduplicate.
  const seen = new Set();
  const candidates = [];
  const maxInspect = Math.min(Math.max(limit * 2, 4), 16);
  const maxLen = Math.max(0, ...searchBuckets.map((b) => b.length));
  for (let i = 0; i < maxLen && candidates.length < maxInspect; i++) {
    for (const bucket of searchBuckets) {
      if (i < bucket.length && candidates.length < maxInspect) {
        const item = bucket[i];
        const key = item.fullName.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          candidates.push(item);
        }
      }
    }
  }

  const checked = await mapPool(candidates, concurrency, async (cand) => {
    try {
      const res = await runCheck(client, cand.fullName, { now });
      return {
        ...res,
        language: cand.language,
        description: cand.description,
        url: cand.url,
      };
    } catch {
      return null;
    }
  });

  const valid = checked.filter(Boolean);
  const ranked = rankRadarResults(valid, { limit });

  return {
    langs,
    topic: topic || null,
    minStars,
    maxStars,
    scanned: candidates.length,
    evaluated: valid.length,
    results: ranked,
    checkedAt: new Date(now).toISOString(),
  };
}

export function formatRadar(r, theme = ui) {
  const { c, pill, scoreBar, header, section, columns } = theme;
  const lines = [];
  const filters = [
    r.langs && r.langs.length ? `lang:${r.langs.join(",")}` : null,
    r.topic ? `topic:${r.topic}` : null,
    `stars:${r.minStars}..${r.maxStars}`,
  ].filter(Boolean).join(" · ");

  lines.push(header("PR Pilot Radar", `${r.results.length} ranked of ${r.evaluated} evaluated`));
  lines.push(c.dim(`  ${filters}`));
  lines.push("");

  if (!r.results.length) {
    lines.push("  No matching active repositories found. Try broadening --lang or --topic.");
    return lines.join("\n");
  }

  lines.push(section("Top Candidates", r.results.length));
  const rows = r.results.map((item, idx) => {
    const ext = item.checks?.velocity?.externalMerged ?? 0;
    const gates = item.checks?.gates?.detected?.length
      ? c.yellow(item.checks.gates.detected.map((g) => g.label).join(", "))
      : c.dim("clean");
    return [
      c.dim(`${String(idx + 1).padStart(2)}.`),
      c.bold(item.repository),
      pill(item.verdict),
      scoreBar(item.score, 100, 8),
      c.dim(`★${item.stars || 0}`),
      c.dim(`${ext} ext/14d`),
      gates,
    ];
  });
  lines.push(...columns(rows, { indent: "  ", gap: 2 }));

  const top = r.results[0];
  lines.push("");
  if (top.description) {
    lines.push(c.dim(`  Top pick: ${truncate(top.description, 88)}`));
  }
  lines.push(`  ${c.dim("Next:")} ${c.cyan(`prpilot scout ${top.repository}`)}`);
  return lines.join("\n");
}
