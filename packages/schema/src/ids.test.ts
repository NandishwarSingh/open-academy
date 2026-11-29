import assert from "node:assert/strict";
import { test } from "node:test";
import { CourseId, courseIdFrom, StepId, VideoId } from "./ids.ts";

test("step ids", () => {
  assert.ok(StepId.safeParse("s01").success);
  assert.ok(StepId.safeParse("s120").success);
  assert.ok(!StepId.safeParse("s1").success);
  assert.ok(!StepId.safeParse("step-1").success);
});

test("course ids from titles", () => {
  assert.equal(courseIdFrom("Cloud Computing (PAMCA601)"), "cloud-computing-pamca601");
  assert.equal(courseIdFrom("  Verilog & FPGA: Mimas A7  "), "verilog-fpga-mimas-a7");
  assert.ok(!CourseId.safeParse("Has Spaces").success);
  assert.throws(() => courseIdFrom("!!"));
  assert.equal(
    courseIdFrom("Verilog on the Mimas A7 Mini: from first module to UART and a board project"),
    "verilog-on-the-mimas-a7-mini-from-first-module",
  );
});

test("video ids", () => {
  assert.ok(VideoId.safeParse("XI0K-HAxbO0").success);
  assert.ok(!VideoId.safeParse("https://youtu.be/XI0K-HAxbO0").success);
});
