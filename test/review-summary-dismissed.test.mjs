import test from "node:test";
import assert from "node:assert/strict";
import { reviewSummary } from "../src/commands/queue.mjs";

const review = (login, state, day) => ({ user: { login }, state, submitted_at: "2026-12-0" + day + "T00:00:00Z" });

test("dismissed approval no longer marks a PR as approved", () => {
  const reviews = [review("a", "APPROVED", 1), review("a", "DISMISSED", 2)];
  assert.equal(reviewSummary(reviews), "commented");
  assert.equal(reviewSummary([...reviews].reverse()), "commented");
});

test("another reviewer can retain an approval and comments do not revoke it", () => {
  assert.equal(reviewSummary([
    review("a", "APPROVED", 1),
    review("b", "APPROVED", 2),
    review("a", "DISMISSED", 3),
    review("b", "COMMENTED", 4),
  ]), "approved");
  assert.equal(reviewSummary([], "APPROVED"), "approved");
});
