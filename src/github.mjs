// GitHub API access with graceful auth fallback:
//   1. `gh api` when the GitHub CLI is installed and authenticated
//   2. native fetch with GITHUB_TOKEN / GH_TOKEN
//   3. unauthenticated native fetch (public REST reads only, 60 req/h)
// Tokens are never printed or logged.

import { execFile } from "node:child_process";

export class GitHubError extends Error {
  constructor(message, { status = 0, path = "", rateLimited = false, resetAt = null } = {}) {
    super(message);
    this.name = "GitHubError";
    this.status = status;
    this.path = path;
    this.rateLimited = rateLimited;
    this.resetAt = resetAt;
  }
}

function run(cmd, args, input) {
  return new Promise((resolve) => {
    const child = execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, timeout: 90000 }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === "number" ? err.code : 1) : 0,
        missing: !!err && err.code === "ENOENT",
        stdout: stdout || "",
        stderr: stderr || "",
      });
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

let ghState = null;
export async function detectGh() {
  if (ghState !== null) return ghState;
  if (process.env.PRPILOT_NO_GH === "1") return (ghState = false);
  const v = await run("gh", ["--version"]);
  if (v.code !== 0) return (ghState = false);
  const s = await run("gh", ["auth", "status"]);
  return (ghState = s.code === 0);
}

export function envToken() {
  return process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
}

export async function describeAuth() {
  if (await detectGh()) return { mode: "gh", label: "gh CLI (authenticated)" };
  if (envToken()) return { mode: "token", label: "GITHUB_TOKEN/GH_TOKEN via fetch" };
  return { mode: "anonymous", label: "unauthenticated fetch (60 requests/hour)" };
}

function buildPath(path, query) {
  if (!query) return path;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
  }
  const s = qs.toString();
  if (!s) return path;
  return path + (path.includes("?") ? "&" : "?") + s;
}

function rateLimitMessage(resetEpochSec, authenticated) {
  const reset = resetEpochSec ? new Date(resetEpochSec * 1000) : null;
  const when = reset ? reset.toISOString().replace(".000Z", "Z") : "the time shown by `gh api rate_limit`";
  const hint = authenticated
    ? " Wait for the reset or use a token with a fresh quota."
    : " Set GITHUB_TOKEN (or run `gh auth login`) to raise the limit to 5,000 requests/hour.";
  return `GitHub API rate limit exceeded; resets at ${when}.${hint}`;
}

function parseJson(text) {
  try {
    return text && text.trim() ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

async function ghRequest(path, { method = "GET" } = {}) {
  const res = await run("gh", ["api", "--method", method, "-H", "Accept: application/vnd.github+json", path]);
  if (res.code === 0) return res.stdout.trim() ? (parseJson(res.stdout) ?? res.stdout) : null;
  const parsed = parseJson(res.stdout);
  const m = (res.stderr || "").match(/HTTP (\d{3})/);
  const status = m ? Number(m[1]) : parsed && parsed.status ? Number(parsed.status) : 0;
  const msg = (parsed && parsed.message) || (res.stderr || "").replace(/^gh: /, "").trim() || "gh api failed";
  if (status === 429 || (status === 403 && /rate limit/i.test(msg + res.stderr))) {
    throw new GitHubError(rateLimitMessage(null, true), { status, path, rateLimited: true });
  }
  throw new GitHubError(`GitHub API ${status || "error"} for ${path}: ${msg}`, { status, path });
}

async function fetchRequest(path, { method = "GET", body } = {}) {
  const token = envToken();
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "oss-pr-pilot",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const url = path.startsWith("http") ? path : "https://api.github.com/" + path.replace(/^\//, "");
  let res;
  try {
    res = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch (err) {
    throw new GitHubError(`Network error calling GitHub API (${path}): ${err.message}`, { path });
  }
  let text;
  try {
    text = await res.text();
  } catch (err) {
    throw new GitHubError("Network error calling GitHub API (" + path + "): " + err.message, { path });
  }
  const data = parseJson(text) ?? (text || null);
  if (res.ok) {
    if (body !== undefined && data && data.errors) {
      throw new GitHubError(`GitHub GraphQL error: ${data.errors.map((e) => e.message).join("; ")}`, { status: res.status, path });
    }
    return data;
  }
  const remaining = res.headers.get("x-ratelimit-remaining");
  const reset = Number(res.headers.get("x-ratelimit-reset")) || null;
  const msg = (data && data.message) || res.statusText || "request failed";
  if (
    res.status === 429 ||
    (res.status === 403 && (remaining === "0" || res.headers.get("retry-after") !== null || /rate limit/i.test(msg)))
  ) {
    throw new GitHubError(rateLimitMessage(reset, !!token), {
      status: res.status,
      path,
      rateLimited: true,
      resetAt: reset ? new Date(reset * 1000).toISOString() : null,
    });
  }
  if (res.status === 401) {
    throw new GitHubError(`GitHub API 401 for ${path}: bad credentials. Check GITHUB_TOKEN/GH_TOKEN.`, { status: 401, path });
  }
  throw new GitHubError(`GitHub API ${res.status} for ${path}: ${msg}`, { status: res.status, path });
}

/** Low-level REST request. Returns parsed JSON. */
export async function api(path, opts = {}) {
  const full = buildPath(path, opts.query);
  if (await detectGh()) return ghRequest(full, opts);
  return fetchRequest(full, opts);
}

/** GraphQL query. GraphQL requires authentication. */
export async function graphql(query, variables = {}) {
  const payload = JSON.stringify({ query, variables });
  if (await detectGh()) {
    const res = await run("gh", ["api", "graphql", "--input", "-"], payload);
    const data = parseJson(res.stdout);
    if (res.code !== 0 && !data) {
      const msg = (res.stderr || "").trim() || "gh api graphql failed";
      throw new GitHubError(`GitHub GraphQL error: ${msg}`, { path: "graphql", rateLimited: /rate limit/i.test(msg) });
    }
    if (data && data.errors && !data.data) {
      throw new GitHubError(`GitHub GraphQL error: ${data.errors.map((e) => e.message).join("; ")}`, { path: "graphql" });
    }
    return data ? data.data : null;
  }
  if (!envToken()) {
    throw new GitHubError("GitHub GraphQL requires authentication. Run `gh auth login` or set GITHUB_TOKEN.", { path: "graphql", status: 401 });
  }
  const data = await fetchRequest("https://api.github.com/graphql", { method: "POST", body: { query, variables } });
  return data ? data.data : null;
}

export async function hasGraphqlAuth() {
  return (await detectGh()) || !!envToken();
}

/** GET a list endpoint across pages (bounded). */
export async function paginate(path, { query = {}, maxPages = 5, perPage = 100 } = {}) {
  const out = [];
  for (let page = 1; page <= maxPages; page++) {
    const data = await api(path, { query: { ...query, per_page: perPage, page } });
    const items = Array.isArray(data) ? data : (data && (data.items || data.workflow_runs || data.check_runs)) || [];
    out.push(...items);
    if (items.length < perPage) break;
  }
  return out;
}

/** Search with the total_count preserved. Search API caps results at 1,000. */
export async function search(kind, q, { perPage = 100, maxPages = 3, sort, order } = {}) {
  const items = [];
  let total = 0;
  for (let page = 1; page <= maxPages; page++) {
    const data = await api(`search/${kind}`, { query: { q, per_page: perPage, page, sort, order } });
    total = data.total_count || 0;
    const batch = data.items || [];
    items.push(...batch);
    if (batch.length < perPage || items.length >= total) break;
  }
  return { total, items };
}

/** Fetch a text file from a repo; returns null when missing. */
export async function getFileText(owner, repo, filePath) {
  try {
    const data = await api(`repos/${owner}/${repo}/contents/${filePath}`);
    if (!data || Array.isArray(data)) return null;
    if (data.encoding === "base64" && data.content) {
      return Buffer.from(data.content, "base64").toString("utf8");
    }
    if (data.download_url) {
      const res = await fetch(data.download_url);
      if (res.ok) return await res.text();
      throw new GitHubError(
        "Failed to download repository file (" + res.status + "): " + owner + "/" + repo + "/" + filePath,
        { status: res.status, path: "repos/" + owner + "/" + repo + "/contents/" + filePath },
      );
    }
    return typeof data.content === "string" ? data.content : null;
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

/** List a directory; returns null when missing. */
export async function listDir(owner, repo, dirPath) {
  try {
    const data = await api(`repos/${owner}/${repo}/contents/${dirPath}`);
    return Array.isArray(data) ? data : [];
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

/** Default client object passed to commands (tests inject a mock instead). */
export const defaultClient = { api, graphql, paginate, search, getFileText, listDir, describeAuth, hasGraphqlAuth };
