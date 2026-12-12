// Run: node --test scripts/stock-dashboard
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildCandles, streaks, sumWindow, writeIfChanged } from "./build.mjs";

const mk = (counts) => counts.map((n, i) => ({ date: `2026-01-${String(i + 1).padStart(2, "0")}`, n, level: 0 }));

test("streaks: current skips an empty today, longest is the max run", () => {
  assert.deepEqual(streaks(mk([1, 1, 0, 1, 1, 1, 0])), { current: 3, longest: 3 });
  assert.deepEqual(streaks(mk([1, 0, 0, 2, 2])), { current: 2, longest: 2 });
  assert.deepEqual(streaks(mk([0, 0])), { current: 0, longest: 0 });
});

test("candles: close is the rolling 30-day total, volume sums the week", () => {
  const days = mk(Array(60).fill(1));
  const c = buildCandles(days, 2);
  assert.equal(c.length, 2);
  assert.equal(c[1].c, sumWindow(days, 59)); // 30
  assert.equal(c[1].vol, 7);
  assert.ok(c.every((x) => x.l <= Math.min(x.o, x.c) && x.h >= Math.max(x.o, x.c)));
});

test("writeIfChanged ignores timestamp-only differences", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sd-"));
  const f = (t) => ({ "a.svg": `<svg>x<!--stamp-->${t}<!--/stamp--></svg>` });
  assert.deepEqual(writeIfChanged(f("t1"), dir), ["a.svg"]);
  assert.deepEqual(writeIfChanged(f("t2"), dir), []);
  assert.deepEqual(writeIfChanged({ "a.svg": "<svg>y</svg>" }, dir), ["a.svg"]);
  fs.rmSync(dir, { recursive: true });
});
