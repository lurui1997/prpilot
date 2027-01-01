// High-craft, restrained terminal UI helpers (zero dependencies, NO_COLOR & non-TTY safe).

const ANSI_RE = /\x1b\[[0-9;]*m/g;

export function isColorEnabled(env = process.env, stream = process.stdout) {
  if (env && env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  if (env && env.FORCE_COLOR === "0") return false;
  if (env && env.FORCE_COLOR && env.FORCE_COLOR !== "0") return true;
  return !!(stream && stream.isTTY);
}

export function stripAnsi(str) {
  return String(str == null ? "" : str).replace(ANSI_RE, "");
}

function displayWidth(str) {
  let width = 0;
  for (const ch of stripAnsi(str)) {
    if (/[\p{Mark}\p{Cf}\p{Cc}]/u.test(ch)) continue;
    const cp = ch.codePointAt(0);
    const wide =
      (cp >= 0x1100 && cp <= 0x115f) ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe6b) ||
      (cp >= 0xff01 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1faff) ||
      (cp >= 0x20000 && cp <= 0x3fffd);
    width += wide ? 2 : 1;
  }
  return width;
}

function makePaint(code, enabled) {
  return (s) => (enabled() ? `\x1b[${code}m${s}\x1b[0m` : String(s));
}

export function createTheme(enabled = () => isColorEnabled()) {
  const c = {
    bold: makePaint(1, enabled),
    dim: makePaint(2, enabled),
    red: makePaint(31, enabled),
    green: makePaint(32, enabled),
    yellow: makePaint(33, enabled),
    blue: makePaint(34, enabled),
    magenta: makePaint(35, enabled),
    cyan: makePaint(36, enabled),
    gray: makePaint(90, enabled),
  };

  function pill(kind, label) {
    const text = label || kind;
    switch (kind) {
      case "FAST_MERGE":
      case "OK":
      case "PASS":
        return c.green(c.bold(`● ${text}`));
      case "CAUTIOUS":
      case "WARN":
        return c.yellow(c.bold(`▲ ${text}`));
      case "AVOID":
      case "FAIL":
        return c.red(c.bold(`✕ ${text}`));
      case "CONFLICTS":
        return c.magenta(c.bold(`◆ ${text}`));
      default:
        return c.cyan(`○ ${text}`);
    }
  }

  function scoreBar(score, max = 100, width = 10) {
    const clamped = Math.max(0, Math.min(max, Number(score) || 0));
    const ratio = max > 0 ? clamped / max : 0;
    const filled = Math.round(ratio * width);
    const empty = Math.max(0, width - filled);
    const bar = "█".repeat(filled) + "░".repeat(empty);
    const paint = ratio >= 0.75 ? c.green : ratio >= 0.5 ? c.yellow : c.red;
    const num = `${String(Math.round(clamped)).padStart(String(max).length)}/${max}`;
    return `${paint(bar)} ${c.bold(num)}`;
  }

  function header(title, subtitle = "") {
    const sub = subtitle ? `  ${c.dim(subtitle)}` : "";
    return `${c.bold(title)}${sub}`;
  }

  function section(title, count) {
    const suffix = count !== undefined ? ` ${c.dim(`(${count})`)}` : "";
    return `${c.dim("──")} ${c.bold(title)}${suffix}`;
  }

  function rule(width = 56) {
    return c.dim("─".repeat(width));
  }

  function padRight(str, width) {
    const s = String(str == null ? "" : str);
    const vis = displayWidth(s);
    return vis >= width ? s : s + " ".repeat(width - vis);
  }

  function padLeft(str, width) {
    const s = String(str == null ? "" : str);
    const vis = displayWidth(s);
    return vis >= width ? s : " ".repeat(width - vis) + s;
  }

  function columns(rows, { indent = "  ", gap = 2, align = [] } = {}) {
    if (!rows.length) return [];
    const colCount = Math.max(...rows.map((r) => r.length));
    const widths = new Array(colCount).fill(0);
    for (const row of rows) {
      for (let i = 0; i < row.length; i++) {
        widths[i] = Math.max(widths[i], displayWidth(row[i]));
      }
    }
    const sep = " ".repeat(gap);
    return rows.map((row) =>
      indent +
      row
        .map((cell, i) => {
          if (i === row.length - 1 && align[i] !== "right") return String(cell);
          return align[i] === "right" ? padLeft(cell, widths[i]) : padRight(cell, widths[i]);
        })
        .join(sep)
    );
  }

  return { c, pill, scoreBar, header, section, rule, padRight, padLeft, columns };
}

export const ui = createTheme();
