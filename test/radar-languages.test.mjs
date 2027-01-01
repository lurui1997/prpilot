import test from "node:test";
import assert from "node:assert/strict";
import { parseLangs, buildRadarQueries } from "../src/commands/radar.mjs";

test("radar removes duplicate languages without changing their order", () => {
  assert.deepEqual(parseLangs("Go, Python, go, ,PYTHON, Rust"), ["go", "python", "rust"]);
});

test("radar quotes multi-word language qualifiers", () => {
  const queries = buildRadarQueries({ langs: parseLangs("Jupyter Notebook,go,c++,c#") });
  assert.ok(queries[0].q.endsWith('language:"jupyter notebook"'), queries[0].q);
  assert.ok(queries[1].q.endsWith("language:go"));
  assert.ok(queries[2].q.endsWith("language:c++"));
  assert.ok(queries[3].q.endsWith("language:c#"));
});
