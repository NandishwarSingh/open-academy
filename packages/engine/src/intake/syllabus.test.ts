import assert from "node:assert/strict";
import { test } from "node:test";
import { joinLines, parseSyllabus, repairLostLigatures } from "./syllabus.ts";

// Written in the shape `pdftotext -raw` gives for a VIT syllabus, with its quirks:
// a title split over two lines, hours glued to the text, a word broken across
// lines, a title cut at a hyphen, and the lab total glued to the last lab.
const raw = `Course Code Course Title L T P C
XYZ101 Digital Systems with Verilog 3 0 2 4
Pre-requisite NIL Syllabus Version
1
Course Objectives
1. Describe combinational and sequential
circuits in Verilog.
2. Build and test designs on an FPGA.
Course Outcomes
1. Write synthesizable Verilog for counters and FSMs.
2. Verify designs with testbenches.
Module:1
Verilog Fundamentals and Data
Types
6 hours
Modules and ports - wire vs reg - Continuous assignment- Operators – arithmetic, logical
and bitwise.
Module:2 Sequential Logic 8 hoursAlways blocks - Blocking and non-blocking assignments -
Flip-flops and registers - Counters; Shift registers.
Module:3
Finite State Machines and Non-
synthesizable Constructs
7 hours
Moore and Mealy machines - State encoding - Testbench-only constructs: initial, delays, $display.
Module:4 Contemporary Issues 2 hours
Guest Lecture from Industry and R & D organizations
Total Lecture Hours: 23 hours
Text Book(s)
1. A Verilog Book, Some Publisher, 2020
Indicative Experiments
1. Blink an LED with a clock divider 2 hours
2. UART transmitter at 9600 baud and a loopback
test on the board 3 hours
3. Traffic light FSM 2 hoursTotal Laboratory Hours: 7 hours
Mode of Evaluation : CAT, FAT`;

test("header, objectives and outcomes", () => {
  const s = parseSyllabus(raw);
  assert.equal(s.code, "XYZ101");
  assert.equal(s.title, "Digital Systems with Verilog");
  assert.deepEqual(s.credits, { L: 3, T: 0, P: 2, C: 4 });
  assert.deepEqual(s.objectives, [
    "Describe combinational and sequential circuits in Verilog.",
    "Build and test designs on an FPGA.",
  ]);
  assert.deepEqual(s.outcomes, [
    "Write synthesizable Verilog for counters and FSMs.",
    "Verify designs with testbenches.",
  ]);
  assert.equal(s.totalHours, 23);
});

test("modules: split titles, glued hours, wrapped text", () => {
  const s = parseSyllabus(raw);
  assert.deepEqual(
    s.modules.map((m) => [m.n, m.title, m.hours, m.studyable]),
    [
      [1, "Verilog Fundamentals and Data Types", 6, true],
      [2, "Sequential Logic", 8, true],
      [3, "Finite State Machines and Non-synthesizable Constructs", 7, true],
      [4, "Contemporary Issues", 2, false],
    ],
  );
  assert.equal(
    s.modules[0]?.body,
    "Modules and ports - wire vs reg - Continuous assignment- Operators – arithmetic, logical and bitwise.",
  );
  assert.equal(
    s.modules[1]?.body,
    "Always blocks - Blocking and non-blocking assignments - Flip-flops and registers - Counters; Shift registers.",
  );
  assert.match(s.modules[2]?.body ?? "", /^Moore and Mealy machines/);
  assert.equal(s.modules[3]?.body, "Guest Lecture from Industry and R & D organizations");
});

test("labs, with a wrapped one and the glued total cut off", () => {
  assert.deepEqual(parseSyllabus(raw).labs, [
    { n: 1, task: "Blink an LED with a clock divider", hours: 2 },
    { n: 2, task: "UART transmitter at 9600 baud and a loopback test on the board", hours: 3 },
    { n: 3, task: "Traffic light FSM", hours: 2 },
  ]);
});

test("text without the layout gives empty parts, not guesses", () => {
  const s = parseSyllabus("Some lecture notes about Verilog.\nNothing else.");
  assert.equal(s.code, null);
  assert.deepEqual(s.modules, []);
  assert.deepEqual(s.labs, []);
});

test("joinLines keeps separators and rejoins broken words", () => {
  assert.equal(joinLines(["Searching -", "Linear Search"]), "Searching - Linear Search");
  assert.equal(joinLines(["Non-", "parametric Tests"]), "Non-parametric Tests");
});

test("objectives as bullets or plain lines, and a header without credits", () => {
  const s = parseSyllabus(`Course Code Course Title L T P C
ABC601 Competitive Coding I
Course Objectives
Apply probability to real
world problems.
Analyze data distributions.
Course Outcomes
By the end of this course, participants will be able to:
● Implement linked lists and
stacks
● Debug with tests
Module:1 Lists 6 hours
Singly linked lists.`);
  assert.equal(s.code, "ABC601");
  assert.equal(s.title, "Competitive Coding I");
  assert.equal(s.credits, null);
  assert.deepEqual(s.objectives, ["Apply probability to real world problems.", "Analyze data distributions."]);
  assert.deepEqual(s.outcomes, ["Implement linked lists and stacks", "Debug with tests"]);
});

test("lost ti ligatures are repaired only where the text shows the problem", () => {
  const words = new Set(["optimize", "testing", "utilize", "practices", "the", "with", "linked", "lists"]);
  assert.equal(
    repairLostLigatures("op mize code, tes ng it, u lize lists, good prac ces", words),
    "optimize code, testing it, utilize lists, good practices",
  );
  // Fewer than 3 cases: left alone, so a rare coincidence can't change normal text.
  assert.equal(repairLostLigatures("tes ng only once", words), "tes ng only once");
  assert.equal(repairLostLigatures("Conﬁdently", words), "Confidently");
});
