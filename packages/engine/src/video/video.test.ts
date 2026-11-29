import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Embed, SegmentIndex } from "./segment-index.ts";
import { type RunActor, type Transcript, TranscriptStore, windows } from "./transcripts.ts";
import { VideoSearch } from "./youtube.ts";

function tmp(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "oa-video-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const lines = (texts: string[], step = 20) =>
  texts.map((text, i) => ({ text, startMs: String(i * step * 1000), endMs: String((i + 1) * step * 1000) }));

test("transcripts are fetched once, cached, and the next account takes over when one is out of credit", async (t) => {
  const calls: string[] = [];
  const run: RunActor = async (token, _actor, input) => {
    calls.push(token);
    if (token === "first") return { status: 402, items: [] };
    const urls = (input as { videoUrls: string[] }).videoUrls;
    return {
      status: 201,
      items: urls.map((u) => {
        const id = u.slice(-11);
        return id === "HindiVideo1"
          ? { id, language: "Hindi", transcript: lines(["namaste"]) }
          : { id, language: "English", transcript: lines(["Blocking assignments update at once &amp; in order."]) };
      }),
    };
  };
  const store = new TranscriptStore({ dir: tmp(t), tokens: ["first", "second"], runActor: run });
  const got = await store.get(["XI0K-HAxbO0", "HindiVideo1"]);
  assert.deepEqual(calls, ["first", "second"]);
  assert.equal(got.get("XI0K-HAxbO0")?.segments[0]?.text, "Blocking assignments update at once & in order.");
  assert.equal(got.get("HindiVideo1")?.english, false);
  calls.length = 0;
  await store.get(["XI0K-HAxbO0"]);
  assert.deepEqual(calls, [], "the second time it comes from the cache");
});

test("runs take the accounts in turn, and a video without a transcript isn't paid for twice", async (t) => {
  const calls: string[] = [];
  const run: RunActor = async (token, _actor, input) => {
    calls.push(token);
    const urls = (input as { videoUrls: string[] }).videoUrls;
    return {
      status: 201,
      items: urls
        .map((u) => u.slice(-11))
        .filter((id) => id !== "NoCaptions1")
        .map((id) => ({ id, language: "English", transcript: lines(["hello"]) })),
    };
  };
  const store = new TranscriptStore({ dir: tmp(t), tokens: ["a", "b", "c"], runActor: run });
  await store.get(["FirstVideo1", "NoCaptions1"]);
  await store.get(["SecondVide1"]);
  await store.get(["ThirdVideo1"]);
  await store.get(["FourthVide1"]);
  assert.deepEqual(calls, ["a", "b", "c", "a"]);
  calls.length = 0;
  const again = await store.get(["NoCaptions1", "FirstVideo1"]);
  assert.deepEqual(calls, [], "neither is fetched again");
  assert.deepEqual([...again.keys()], ["FirstVideo1"]);
});

test("when every account refuses, it says so", async (t) => {
  const store = new TranscriptStore({
    dir: tmp(t),
    tokens: ["a", "b"],
    runActor: async () => ({ status: 402, items: [] }),
  });
  await assert.rejects(store.get(["XI0K-HAxbO0"]), /every Apify account refused the run \(last HTTP 402\)/);
});

test("a run that fails on one account goes to the next, instead of failing the whole stage", async (t) => {
  // On 2026-11-29 one run's scraper got a 500 from its own service; Apify answered the run-sync call with 400.
  const calls: string[] = [];
  const run: RunActor = async (token, _actor, input) => {
    calls.push(token);
    if (token === "a") return { status: 400, items: [], error: "run-failed: Actor run did not succeed" };
    const urls = (input as { videoUrls: string[] }).videoUrls;
    return {
      status: 201,
      items: urls.map((u) => ({ id: u.slice(-11), language: "English", transcript: lines(["hi"]) })),
    };
  };
  const store = new TranscriptStore({ dir: tmp(t), tokens: ["a", "b", "c"], runActor: run });
  const got = await store.get(["XI0K-HAxbO0"]);
  assert.deepEqual([...got.keys()], ["XI0K-HAxbO0"]);
  assert.deepEqual(calls, ["a", "b"]);
  calls.length = 0;
  await store.get(["FirstVideo1"]);
  assert.deepEqual(calls, ["c"], "the next run starts after the account that took it");
});

test("when the actor fails on every account, it says so and why", async (t) => {
  const store = new TranscriptStore({
    dir: tmp(t),
    tokens: ["a", "b"],
    runActor: async () => ({ status: 400, items: [], error: "run-failed: Actor run did not succeed" }),
  });
  await assert.rejects(
    store.get(["XI0K-HAxbO0"]),
    /the transcript actor failed on all 2 Apify accounts \(last HTTP 400, run-failed: Actor run did not succeed\)/,
  );
});

test("windows group caption lines into about 45 seconds", () => {
  const tr: Transcript = {
    videoId: "XI0K-HAxbO0",
    language: "English",
    english: true,
    source: "apify",
    fetchedAt: "",
    segments: Array.from({ length: 10 }, (_, i) => ({ start: i * 10, end: i * 10 + 10, text: `line ${i}` })),
  };
  assert.deepEqual(
    windows(tr).map((w) => [w.start, w.end]),
    [
      [0, 50],
      [50, 100],
    ],
  );
});

// A fake embedding: one dimension per word of a small vocabulary.
const vocab = ["blocking", "nonblocking", "flip", "flop", "clock", "uart", "baud", "serial", "fsm", "state"];
const fakeEmbed: Embed = async (texts) =>
  texts.map((t) => {
    const v = vocab.map((w) => (t.toLowerCase().includes(w) ? 1 : 0));
    return v.some(Boolean) ? v : [...v.slice(0, 9), 0.01];
  });

test("search finds the window that means the query, and can keep to some videos", async (t) => {
  const index = new SegmentIndex({ file: join(tmp(t), "index.db"), embed: fakeEmbed, dims: vocab.length });
  const tr = (videoId: string, texts: string[]): Transcript => ({
    videoId,
    language: "English",
    english: true,
    source: "apify",
    fetchedAt: "",
    segments: texts.map((text, i) => ({ start: i * 50, end: i * 50 + 50, text })),
  });
  assert.equal(
    await index.add(tr("VerilogVid1", ["blocking and nonblocking in a clock edge", "an fsm has a state register"])),
    2,
  );
  assert.equal(await index.add(tr("UartVideo01", ["uart frames at a baud rate over serial"])), 1);
  assert.equal(await index.add(tr("UartVideo01", ["again"])), 0, "a video already indexed is skipped");
  const [top] = await index.search("what baud rate does the uart use", 3);
  assert.equal(top?.videoId, "UartVideo01");
  const only = await index.search("serial baud uart", 3, ["VerilogVid1"]);
  assert.ok(only.every((h) => h.videoId === "VerilogVid1"));
});

test("video search caches by query and drops shorts", async (t) => {
  let runs = 0;
  const search = new VideoSearch({
    dir: tmp(t),
    minGapMs: 0,
    run: async () => {
      runs++;
      return [
        JSON.stringify({ id: "XI0K-HAxbO0", title: "Blocking vs non-blocking", channel: "C", duration: 224 }),
        JSON.stringify({ id: "Short000001", title: "#shorts", channel: "C", duration: 40 }),
      ].join("\n");
    },
  });
  const hits = await search.search("verilog blocking", 5);
  assert.deepEqual(
    hits.map((h) => h.id),
    ["XI0K-HAxbO0"],
  );
  await search.search("verilog blocking", 5);
  assert.equal(runs, 1);
});
