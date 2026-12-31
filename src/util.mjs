// Shared pure helpers (no I/O).

export const DAY_MS = 86400000;

export function parseRepo(input) {
  if (!input || typeof input !== "string") throw new Error("Expected a repository as <owner/repo>");
  let s = input.trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\/+$/, "").replace(/\.git$/, "");
  const m = s.match(/^([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9._-]+)$/);
  if (!m || m[2] === "." || m[2] === "..") throw new Error(`Invalid repository "${input}". Use the form <owner/repo>.`);
  return { owner: m[1], repo: m[2], full: `${m[1]}/${m[2]}` };
}

export function parseUser(input) {
  const s = String(input || "").trim().replace(/^@/, "");
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(s)) {
    throw new Error(`Invalid GitHub username "${input}"`);
  }
  return s;
}

export function parseExclude(value) {
  if (!value) return [];
  return String(value)
    .split(",")
    .map((s) => s.trim().replace(/^@/, "").toLowerCase())
    .filter(Boolean);
}

export function isBot(user) {
  if (!user) return true;
  const login = String(user.login || user || "");
  if (user.type === "Bot") return true;
  return /\[bot\]$/i.test(login) || /^(dependabot|renovate|github-actions|codecov|mergify|snyk-bot|greenkeeper)$/i.test(login);
}

export function daysAgoIso(days, now = Date.now()) {
  return new Date(now - days * DAY_MS).toISOString().slice(0, 10);
}

export function ageDays(iso, now = Date.now()) {
  if (!iso) return Infinity;
  return (now - new Date(iso).getTime()) / DAY_MS;
}

export function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

export function round(n, digits = 0) {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

/** Format an instant as YYYY-MM-DD in the given IANA time zone. */
export function dateInTz(input, tz = "UTC") {
  const d = input instanceof Date ? input : new Date(input);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function dateTimeInTz(input, tz = "UTC") {
  const d = input instanceof Date ? input : new Date(input);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

export function addDays(dateStr, n) {
  const d = new Date(dateStr + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function repoFromUrl(url) {
  const m = String(url || "").match(/repos\/([^/]+\/[^/]+)/);
  return m ? m[1] : "";
}

export function truncate(s, n = 80) {
  s = String(s === 0 || s === false ? s : s || "").replace(/\s+/g, " ").trim();
  if (n <= 0) return "";
  const chars = Array.from(s);
  if (chars.length <= n) return s;
  if (n === 1) return "…";
  return chars.slice(0, n - 1).join("") + "…";
}

const useColor = () => process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (useColor() ? `\x1b[${code}m${s}\x1b[0m` : String(s));
export const color = {
  bold: paint(1),
  dim: paint(2),
  red: paint(31),
  green: paint(32),
  yellow: paint(33),
  blue: paint(34),
  magenta: paint(35),
  cyan: paint(36),
};
