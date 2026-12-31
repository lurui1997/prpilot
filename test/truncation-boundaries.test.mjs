import test from "node:test";
import assert from "node:assert/strict";
import { truncate } from "../src/util.mjs";

test("truncation respects small limits and supplementary Unicode characters", () => {
  assert.equal(truncate("abcdef", 0), "");
  assert.equal(truncate("abcdef", -1), "");
  assert.equal(truncate("abcdef", 1), "…");
  assert.equal(truncate("abcdef", 4), "abc…");
  assert.equal(truncate("a😀bc", 3), "a😀…");
  assert.equal(truncate("😀😀", 2), "😀😀");
  assert.equal(truncate("  hello\n world  "), "hello world");
  assert.equal(truncate(0), "0");
  assert.equal(truncate(null), "");
  assert.equal(truncate(undefined), "");
});
