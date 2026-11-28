import { type JobKind, wait } from "../jobs.ts";

/** A three-stage job for tests: each stage waits `stageMs` and adds to the output. */
export function demoJob(stageMs: number): JobKind {
  return {
    kind: "demo",
    stages: [
      {
        name: "outline",
        run: async (input, ctx) => {
          const { n } = input as { n: number };
          for (let i = 1; i <= n; i++) {
            await wait(stageMs / n, ctx.signal);
            ctx.progress({ message: `step ${i}`, done: i, total: n });
          }
          return { n, steps: Array.from({ length: n }, (_, i) => `step-${i + 1}`) };
        },
      },
      {
        name: "videos",
        run: async (prev, ctx) => {
          await wait(stageMs, ctx.signal);
          const p = prev as { n: number; steps: string[] };
          return { ...p, clips: p.steps.map((s) => `${s}:clip`) };
        },
      },
      {
        name: "practice",
        run: async (prev, ctx) => {
          await wait(stageMs, ctx.signal);
          const p = prev as { clips: string[] };
          return { ...p, questions: p.clips.length * 5 };
        },
      },
    ],
  };
}
