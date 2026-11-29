import { type Course, Question, type Step } from "@open-academy/schema";
import type { CourseStore } from "@open-academy/store";
import { z } from "zod";
import type { Ask } from "../agents/ask.ts";
import type { JobKind } from "../jobs.ts";
import type { Transcript, TranscriptStore } from "../video/transcripts.ts";

export const COURSE_PRACTICE_STAGES: Record<string, string> = {
  write: "Writing practice questions",
  check: "Checking every question",
  locate: "Linking questions to the videos",
  save: "Saving the practice",
};

// What the writer returns. Ids are given by code afterwards, so the writer can't get
// them wrong, and each question is then checked against the course schema.
const WrittenQuestion = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("mcq"),
    prompt: z.string(),
    at: z.number().optional(),
    options: z.array(z.object({ text: z.string(), correct: z.boolean(), why: z.string() })),
  }),
  z.object({
    kind: z.literal("numerical"),
    prompt: z.string(),
    at: z.number().optional(),
    answer: z.number(),
    tolerance: z.number(),
    unit: z.string().optional(),
    working: z.string(),
  }),
  z.object({
    kind: z.literal("short"),
    prompt: z.string(),
    at: z.number().optional(),
    rubric: z.array(z.string()),
    model: z.string(),
  }),
]);
const Written = z.object({
  steps: z.array(z.object({ stepId: z.string(), questions: z.array(WrittenQuestion).min(1).max(8) })),
});
const Checked = z.object({
  verdicts: z.array(z.object({ id: z.string(), keep: z.boolean(), reason: z.string().max(300) })),
});
const Located = z.object({
  /** Each question's id and the second where the video teaches its answer, or null when it doesn't. */
  places: z.array(z.object({ id: z.string(), at: z.number().min(0).nullable() })),
});

/** The step's video transcript with a timestamp every 30 seconds or so, cut to `max` characters. */
export function timestamped(t: Transcript | undefined, max = 5000): string {
  if (!t) return "";
  let out = "";
  let stamp = -30;
  for (const s of t.segments) {
    if (s.start - stamp >= 30) {
      out += `\n[${Math.floor(s.start)}s] `;
      stamp = s.start;
    }
    out += `${s.text} `;
    if (out.length > max) break;
  }
  return out.trim();
}

const RULES = `Write practice for each course step below: 5 or 6 questions per step, at the level a university exam on this subject asks, mixing:
- mcq: 3 to 5 options, exactly one correct, and for every option a one-line "why" (why it's right, or the mistake that makes it wrong);
- numerical, where the topic has numbers: the answer, a tolerance, the unit if any, and the working;
- short: a 2 to 5 point rubric and a model answer.
Where the step has a video transcript, set "at" to the second (from the [Ns] marks) where the answer is taught, and keep to what the video and the outcome cover. Plain words, no trick questions.`;

/**
 * The practice job (G1): write questions for every step that has none, check
 * each with a second model, rewrite once for steps left with fewer than 5,
 * and save them with the course. Each question points to the second in the
 * step's video that teaches its answer, when there's a video.
 */
export function coursePracticeJob(deps: {
  ask: Ask;
  store: CourseStore;
  transcripts: Pick<TranscriptStore, "get">;
  batch?: number;
}): JobKind {
  const batch = deps.batch ?? 4;

  async function write(course: Course, steps: Step[], signal: AbortSignal, feedback = "") {
    const ids = steps.flatMap((s) => (s.video ? [s.video.videoId] : []));
    const got = ids.length ? await deps.transcripts.get(ids) : new Map<string, Transcript>();
    const blocks = steps
      .map((s) => {
        const t = s.video ? got.get(s.video.videoId) : undefined;
        return `STEP ${s.id}: ${s.title}\nOUTCOME: ${s.outcome}\n${t ? `VIDEO "${s.video?.title}" TRANSCRIPT:\n${timestamped(t, 8000)}` : "No video: write from the outcome."}`;
      })
      .join("\n\n---\n\n");
    const r = await deps.ask({
      purpose: "practice.write",
      model: "sonnet",
      schema: Written,
      signal,
      prompt: `${RULES}${feedback ? `\n\n${feedback}` : ""}\n\nCOURSE: ${course.title}\n\n${blocks}`,
    });
    const out: Record<string, Question[]> = {};
    for (const s of r.value.steps) {
      if (!steps.some((x) => x.id === s.stepId)) continue;
      out[s.stepId] = s.questions.flatMap((q, i) => {
        const parsed = Question.safeParse({ ...q, id: `${s.stepId}q${i + 1}` });
        return parsed.success ? [parsed.data] : [];
      });
    }
    return out;
  }

  return {
    kind: "course.practice",
    stages: [
      {
        name: "write",
        run: async (input, ctx) => {
          const { courseId } = input as { courseId: string };
          const course = deps.store.read(courseId);
          const todo = course.steps.filter((s) => !s.questions.length);
          const written: Record<string, Question[]> = {};
          for (let i = 0; i < todo.length; i += batch) {
            Object.assign(written, await write(course, todo.slice(i, i + batch), ctx.signal));
            ctx.progress({
              message: `Wrote for ${Math.min(i + batch, todo.length)} of ${todo.length} steps`,
              done: Math.min(i + batch, todo.length),
              total: todo.length,
            });
          }
          return { courseId, written };
        },
      },
      {
        name: "check",
        run: async (prev, ctx) => {
          const { courseId, written } = prev as { courseId: string; written: Record<string, Question[]> };
          const course = deps.store.read(courseId);
          const kept: Record<string, Question[]> = {};
          const stepIds = Object.keys(written);
          for (let i = 0; i < stepIds.length; i += batch) {
            const part = stepIds.slice(i, i + batch);
            const qs = part.flatMap((id) => written[id] ?? []);
            const r = await deps.ask({
              purpose: "practice.check",
              model: "haiku",
              schema: Checked,
              signal: ctx.signal,
              prompt: `Check each practice question below. Keep it only if its answer key is right, it's unambiguous, and a student who learned the step could answer it. For mcq, every "why" must be true. Give a short reason for anything you drop.\n\n${part
                .map((id) => {
                  const s = course.steps.find((x) => x.id === id);
                  return `STEP ${id}: ${s?.title}\nOUTCOME: ${s?.outcome}`;
                })
                .join("\n")}\n\nQUESTIONS:\n${JSON.stringify(qs)}`,
            });
            const drop = new Set(r.value.verdicts.filter((v) => !v.keep).map((v) => v.id));
            for (const id of part) kept[id] = (written[id] ?? []).filter((q) => !drop.has(q.id));
            ctx.progress({
              message: `Checked ${Math.min(i + batch, stepIds.length)} of ${stepIds.length} steps`,
              done: Math.min(i + batch, stepIds.length),
              total: stepIds.length,
            });
          }
          // One rewrite for steps left with fewer than 5 good questions.
          const short = course.steps.filter((s) => (kept[s.id]?.length ?? 0) < 5 && s.id in written);
          for (let i = 0; i < short.length; i += batch) {
            const again = await write(
              course,
              short.slice(i, i + batch),
              ctx.signal,
              "Some questions were dropped for wrong keys or ambiguity last time; be careful with the answers.",
            );
            for (const s of short.slice(i, i + batch)) {
              const extra = (again[s.id] ?? []).slice(0, 6 - (kept[s.id]?.length ?? 0));
              kept[s.id] = [...(kept[s.id] ?? []), ...extra].map((q, k) => ({ ...q, id: `${s.id}q${k + 1}` }));
            }
          }
          return { courseId, kept };
        },
      },
      {
        // Any question on a step with a video that doesn't point into it yet: written before the
        // step had its video, or about a part of the video the writer didn't see. They keep
        // their ids, so earlier answers still match them.
        name: "locate",
        run: async (prev, ctx) => {
          const { courseId, kept } = prev as { courseId: string; kept: Record<string, Question[]> };
          const course = deps.store.read(courseId);
          const unlinked = (s: Step) =>
            (kept[s.id]?.length ? (kept[s.id] as Question[]) : s.questions).filter((q) => q.at === undefined);
          const todo = course.steps.filter((s) => s.video && unlinked(s).length);
          const located: Record<string, Record<string, number>> = {};
          for (const [i, s] of todo.entries()) {
            const t = s.video ? (await deps.transcripts.get([s.video.videoId])).get(s.video.videoId) : undefined;
            if (!t) continue;
            const questions = unlinked(s);
            const r = await deps.ask({
              purpose: "practice.locate",
              model: "haiku",
              schema: Located,
              signal: ctx.signal,
              prompt: `For each practice question below, find the second in this video's transcript (from the [Ns] marks) where its answer is taught. Use null when the video doesn't teach it.\n\nVIDEO "${s.video?.title}" TRANSCRIPT:\n${timestamped(t, 30000)}\n\nQUESTIONS:\n${JSON.stringify(questions.map((q) => ({ id: q.id, prompt: q.prompt })))}`,
            });
            const end = t.segments.at(-1)?.end ?? Number.POSITIVE_INFINITY;
            located[s.id] = Object.fromEntries(
              r.value.places.flatMap((p) =>
                p.at !== null && p.at <= end && questions.some((q) => q.id === p.id) ? [[p.id, Math.floor(p.at)]] : [],
              ),
            );
            ctx.progress({ message: `Linked ${i + 1} of ${todo.length} steps`, done: i + 1, total: todo.length });
          }
          return { courseId, kept, located };
        },
      },
      {
        name: "save",
        run: async (prev) => {
          const {
            courseId,
            kept,
            located = {},
          } = prev as {
            courseId: string;
            kept: Record<string, Question[]>;
            located?: Record<string, Record<string, number>>;
          };
          const course = deps.store.read(courseId);
          if (
            !Object.values(kept).some((q) => q.length) &&
            !Object.values(located).some((at) => Object.keys(at).length)
          ) {
            // Nothing new: no version that only repeats the last one.
            const questions = course.steps.reduce((n, s) => n + s.questions.length, 0);
            return {
              courseId,
              version: deps.store.head(courseId),
              questions,
              stepsWithFive: course.steps.filter((s) => s.questions.length >= 5).length,
            };
          }
          const next = {
            ...course,
            steps: course.steps.map((s) => {
              const questions = kept[s.id]?.length ? (kept[s.id] as Question[]) : s.questions;
              const at = located[s.id] ?? {};
              return { ...s, questions: questions.map((q) => (at[q.id] !== undefined ? { ...q, at: at[q.id] } : q)) };
            }),
          };
          const total = next.steps.reduce((n, s) => n + s.questions.length, 0);
          const v = deps.store.write(next, { author: "agent:assessor", message: `practice: ${total} questions` });
          return {
            courseId,
            version: v.n,
            questions: total,
            stepsWithFive: next.steps.filter((s) => s.questions.length >= 5).length,
          };
        },
      },
    ],
  };
}
