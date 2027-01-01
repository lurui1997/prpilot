import test from "node:test";
import assert from "node:assert/strict";
import { createTheme } from "../src/ui.mjs";

test("terminal padding measures display columns instead of UTF-16 units", () => {
  const t = createTheme(() => true);
  assert.equal(t.padRight("中文", 6), "中文  ");
  assert.equal(t.padLeft("ＡＢ", 6), "  ＡＢ");
  assert.equal(t.padRight("e\u0301", 3), "e\u0301  ");
  assert.equal(t.padRight(t.c.red("🚀"), 4), t.c.red("🚀") + "  ");
  assert.equal(t.padRight(null, 2), "  ");
  assert.equal(t.padLeft("longer", 2), "longer");
  assert.deepEqual(t.columns([["中文", "1"], ["abcd", "2"], [t.c.green("ab"), "3"]]), [
    "  中文  1",
    "  abcd  2",
    "  " + t.c.green("ab") + "    3",
  ]);
});
