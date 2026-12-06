import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";

// The earliest supported Node 22 releases don't load .ts modules by default.
const source = await readFile(new URL("../src/lib/pageWheel.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { createPageWheelGesture, wheelPixels } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);

const wheel = (deltaY, deltaX = 0, deltaMode = 0) => ({ deltaX, deltaY, deltaMode });

test("desktop pagination accumulates small touchpad deltas on the dominant axis", () => {
  const turn = createPageWheelGesture();
  for (let index = 0; index < 7; index += 1) assert.equal(turn(wheel(1, -4), index * 10), null);
  assert.equal(turn(wheel(1, -4), 70), "prev");
  for (const [index, delta] of [12, 8, 4, 2, 1].entries()) {
    assert.equal(turn(wheel(0, -delta), 80 + index * 10), null);
  }
  assert.equal(turn(wheel(3, 35), 140), "next");
});

test("desktop pagination keeps mouse detents distinct and suppresses touchpad inertia", () => {
  const turn = createPageWheelGesture();
  for (const time of [0, 40, 75, 120]) assert.equal(turn(wheel(100), time), "next");
  assert.equal(turn(wheel(-100), 160), "prev");
  assert.equal(turn(wheel(-100), 208), "prev");
  const pulses = [8, 16, 38, 38, 38, 52, 30, 16, 4, 1];
  assert.deepEqual(pulses.map((delta, i) => turn(wheel(delta), 500 + i * 30)).filter(Boolean), ["next"]);
  assert.equal(turn(wheel(40), 980), "next");
});

test("small opposite motion is absorbed until the user deliberately reverses", () => {
  const turn = createPageWheelGesture();
  assert.equal(turn(wheel(40), 0), "next");
  assert.equal(turn(wheel(-1), 30), null);
  assert.equal(turn(wheel(34), 60), null);
  assert.equal(turn(wheel(-17), 90), null);
  assert.equal(turn(wheel(-16), 120), "prev");
});

test("line and page wheel units retain their direction and use the actual scrolling page height", () => {
  const turn = createPageWheelGesture();
  assert.equal(turn(wheel(1, 0, 1), 0), "next");
  assert.equal(turn(wheel(1, 0, 1), 10), "next");
  assert.equal(turn(wheel(0, -1, 2), 20), "prev");
  assert.deepEqual([wheelPixels(.25, 0, 800), wheelPixels(-2, 1, 800), wheelPixels(1, 2, 800)], [.25, -32, 800]);
});
