import type { Course, PickedVideo } from "@open-academy/schema";
import type { CourseStore } from "@open-academy/store";
import { z } from "zod";
import type { Ask } from "../agents/ask.ts";
import type { JobKind } from "../jobs.ts";
import type { Transcript, TranscriptStore } from "../video/transcripts.ts";
import type { VideoHit, VideoSearch } from "../video/youtube.ts";

export interface CourseVideosInput {
  courseId: string;
}

/** What each stage is called on screen. */
export const COURSE_VIDEOS_STAGES: Record<string, string> = {
  shortlist: "Searching YouTube for each step",
  transcripts: "Reading the candidates' transcripts",
  pick: "Picking the right video for each step",
  save: "Saving the picks",
};

/** I follow Hindi and English. Anything else is dropped. */
const OTHER_SCRIPTS = /[؀-ۿঀ-৿਀-੿઀-૿଀-୿஀-௿ఀ-౿ಀ-೿ഀ-ൿ一-鿿぀-ヿ가-힯]/;
const OTHER_LANGUAGE_NAMED =
  /\b(in |\|\s*)(tamil|telugu|malayalam|kannada|bengali|bangla|marathi|gujarati|punjabi|urdu|odia|arabic|spanish|french|german|portuguese|indonesian)\b/i;
export const sayHindiOrEnglish = (language: string) => /^(english|hindi|en\b|hi\b)/i.test(language.trim());

/** Step 1 of picking: plausible candidates from metadata alone (F1). */
export function shortlist(hits: VideoHit[], max = 15): VideoHit[] {
  const seen = new Set<string>();
  return hits
    .filter((v) => (v.duration === 0 || (v.duration >= 120 && v.duration <= 3600)) && !seen.has(v.id) && seen.add(v.id))
    .filter((v) => !OTHER_SCRIPTS.test(v.title) && !OTHER_LANGUAGE_NAMED.test(v.title))
    .slice(0, max);
}

/** A transcript cut to what a judge needs: its start, its middle and its end, with timestamps. */
export function sample(t: Transcript, each = 700): string {
  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  const n = t.segments.length;
  const from = (i: number) => {
    let text = "";
    const start = t.segments[i];
    for (let k = i; k < n && text.length < each; k++) text += `${t.segments[k]?.text} `;
    return start ? `[${fmt(start.start)}] ${text.trim()}` : "";
  };
  return [from(0), from(Math.floor(n / 2)), from(Math.max(0, n - 12))].filter(Boolean).join("\n...\n");
}

const Verdict = z.object({
  /** 1-based number of the candidate picked, or 0 when none teaches the step well. */
  pick: z.number().int().min(0),
  depth: z.number().int().min(1).max(5),
  covers: z.array(z.string()).max(8),
  note: z.string().min(3).max(500),
});

type Candidate = VideoHit & { language: string };

/**
 * The videos job (F1, F2, F5): for every step without a video, search YouTube
 * (paced from this machine), read the top candidates' transcripts through
 * Apify, have a Haiku scout pick the one whole video that teaches the step,
 * or say why none does, and save the picks as the course's next version.
 */
export function courseVideosJob(deps: {
  ask: Ask;
  store: CourseStore;
  search: Pick<VideoSearch, "search">;
  transcripts: Pick<TranscriptStore, "get">;
  /** Candidates whose transcripts are read for each step. */
  perStep?: number;
  /** Scouts run at once. */
  concurrency?: number;
}): JobKind {
  const perStep = deps.perStep ?? 5;
  return {
    kind: "course.videos",
    stages: [
      {
        name: "shortlist",
        run: async (input, ctx) => {
          const { courseId } = input as CourseVideosInput;
          const course = deps.store.read(courseId);
          const todo = course.steps.filter((s) => !s.video);
          const candidates: Record<string, VideoHit[]> = {};
          for (const [i, s] of todo.entries()) {
            if (ctx.signal.aborted) break;
            candidates[s.id] = shortlist(await deps.search.search(s.searchQuery ?? `${s.title} ${course.title}`, 15));
            ctx.progress({ message: `Searched ${i + 1} of ${todo.length} steps`, done: i + 1, total: todo.length });
          }
          return { courseId, candidates };
        },
      },
      {
        name: "transcripts",
        run: async (prev, ctx) => {
          const { courseId, candidates } = prev as { courseId: string; candidates: Record<string, VideoHit[]> };
          const ids = [...new Set(Object.values(candidates).flatMap((c) => c.slice(0, perStep).map((v) => v.id)))];
          ctx.progress({ message: `Fetching ${ids.length} transcripts` });
          const got = new Map<string, Transcript>();
          for (let i = 0; i < ids.length; i += 50) {
            for (const [id, t] of await deps.transcripts.get(ids.slice(i, i + 50))) got.set(id, t);
            ctx.progress({
              message: `Read ${Math.min(i + 50, ids.length)} of ${ids.length} transcripts`,
              done: Math.min(i + 50, ids.length),
              total: ids.length,
            });
          }
          const usable: Record<string, Candidate[]> = {};
          for (const [stepId, list] of Object.entries(candidates)) {
            usable[stepId] = list.slice(0, perStep).flatMap((v) => {
              const t = got.get(v.id);
              return t?.segments.length && sayHindiOrEnglish(t.language) ? [{ ...v, language: t.language }] : [];
            });
          }
          return { courseId, usable };
        },
      },
      {
        name: "pick",
        run: async (prev, ctx) => {
          const { courseId, usable } = prev as { courseId: string; usable: Record<string, Candidate[]> };
          const course = deps.store.read(courseId);
          const steps = course.steps.filter((s) => usable[s.id]);
          const picks: Record<string, { video?: PickedVideo; noVideo?: string }> = {};
          let next = 0;
          let done = 0;
          const one = async (stepId: string) => {
            const step = course.steps.find((s) => s.id === stepId);
            const cands = usable[stepId] ?? [];
            if (!step) return;
            if (!cands.length) {
              picks[stepId] = { noVideo: "No candidate in Hindi or English had a transcript to check" };
              return;
            }
            const got = await deps.transcripts.get(cands.map((c) => c.id));
            const list = cands
              .map((c, i) => {
                const t = got.get(c.id);
                return `CANDIDATE ${i + 1}: "${c.title}" by ${c.channel || "unknown"}, ${Math.round(c.duration / 60)} min, ${c.language}\n${t ? sample(t) : "(no transcript)"}`;
              })
              .join("\n\n");
            const r = await deps.ask({
              purpose: "videos.pick",
              model: "haiku",
              schema: Verdict,
              signal: ctx.signal,
              prompt: `Pick the one YouTube video that best teaches this course step to a student, from the candidates below. Judge from the transcripts, not the titles: it has to really teach the outcome, at the right depth, mostly about this step. Hindi and English are both fine. If none teaches it well, pick 0 and say why.

COURSE: ${course.title}
STEP: ${step.title}
OUTCOME: ${step.outcome}

${list}

Return: pick (1-based, or 0), depth of the picked one (1 mentions it, 3 explains it with an example, 5 examples, pitfalls and worked problems), what it covers (short phrases), and a one-sentence note on why.`,
            });
            const v = r.value;
            const c = v.pick > 0 ? cands[v.pick - 1] : undefined;
            picks[stepId] = c
              ? {
                  video: {
                    videoId: c.id,
                    title: c.title,
                    channel: c.channel,
                    durationSec: c.duration,
                    language: c.language,
                    depth: v.depth,
                    covers: v.covers,
                    note: v.note,
                  },
                }
              : { noVideo: v.note };
          };
          await Promise.all(
            Array.from({ length: deps.concurrency ?? 4 }, async () => {
              while (next < steps.length && !ctx.signal.aborted) {
                const s = steps[next++];
                if (s) await one(s.id);
                done++;
                ctx.progress({ message: `Picked for ${done} of ${steps.length} steps`, done, total: steps.length });
              }
            }),
          );
          return { courseId, picks };
        },
      },
      {
        name: "save",
        run: async (prev) => {
          const { courseId, picks } = prev as {
            courseId: string;
            picks: Record<string, { video?: PickedVideo; noVideo?: string }>;
          };
          const course = deps.store.read(courseId);
          const next: Course = {
            ...course,
            steps: course.steps.map((s) => {
              const p = picks[s.id];
              if (!p) return s;
              const { video: _v, noVideo: _n, ...rest } = s;
              return p.video ? { ...rest, video: p.video } : { ...rest, noVideo: p.noVideo ?? "No good video" };
            }),
          };
          const withVideo = next.steps.filter((s) => s.video).length;
          const v = deps.store.write(next, {
            author: "agent:scout",
            message: `videos picked for ${withVideo} of ${next.steps.length} steps`,
          });
          return { courseId, version: v.n, withVideo, steps: next.steps.length };
        },
      },
    ],
  };
}
