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

/** YouTube reads "-word" as "without word", and long, exact queries find almost nothing. */
const plain = (q: string) =>
  q
    .split(/\s+/)
    .filter((w) => w && !w.startsWith("-"))
    .join(" ");

/**
 * Shorter searches for a step whose first one came back thin: its title without a label
 * ("Optional:", "Capstone spec:"), asides in brackets or a "for the <board>" ending, then
 * the first 4 words of its query. "Verilog block RAM inference Vivado ROM readmemh" found
 * 1 video; "ROM and block RAM inference" found 14.
 */
export function widerQueries(title: string, query: string): string[] {
  const t = title
    .replace(/^[^:]{1,24}:\s*/, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/\s+(for|on|with|using) (the|my|a) .*$/i, "");
  const first = plain(query).split(" ").slice(0, 4).join(" ");
  const seen = new Set([plain(query).toLowerCase()]);
  return [plain(t), first].filter((q) => q && !seen.has(q.toLowerCase()) && seen.add(q.toLowerCase()));
}

/** Text cut to fit a field the course schema limits: at the last whole sentence, else at a word. */
export function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = s.slice(0, max - 3);
  const sentence = head.lastIndexOf(". ");
  return sentence > max / 2 ? s.slice(0, sentence + 1) : `${head.replace(/\s+\S*$/, "")}...`;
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
            const query = s.searchQuery ?? `${s.title} ${course.title}`;
            let list = shortlist(await deps.search.search(plain(query), 15));
            // A narrow query can come back thin: try shorter ones.
            for (const wider of widerQueries(s.title, query)) {
              if (list.length >= 8) break;
              list = shortlist([...list, ...(await deps.search.search(wider, 15))]);
            }
            candidates[s.id] = list;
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
          const reserve: Record<string, VideoHit[]> = {};
          for (const [stepId, list] of Object.entries(candidates)) {
            usable[stepId] = list.slice(0, perStep).flatMap((v) => {
              const t = got.get(v.id);
              return t?.segments.length && sayHindiOrEnglish(t.language) ? [{ ...v, language: t.language }] : [];
            });
            // The next few, read only if the scout turns the first ones down.
            reserve[stepId] = list.slice(perStep, perStep * 2);
          }
          return { courseId, usable, reserve };
        },
      },
      {
        name: "pick",
        run: async (prev, ctx) => {
          const {
            courseId,
            usable,
            reserve = {},
          } = prev as {
            courseId: string;
            usable: Record<string, Candidate[]>;
            reserve?: Record<string, VideoHit[]>;
          };
          const course = deps.store.read(courseId);
          const steps = course.steps.filter((s) => usable[s.id]);
          const picks: Record<string, { video?: PickedVideo; noVideo?: string }> = {};
          let next = 0;
          let done = 0;
          // The candidates in the reserve with a usable transcript, fetched only when needed.
          const fromReserve = async (stepId: string): Promise<Candidate[]> => {
            const list = reserve[stepId] ?? [];
            if (!list.length) return [];
            const got = await deps.transcripts.get(list.map((v) => v.id));
            return list.flatMap((v) => {
              const t = got.get(v.id);
              return t?.segments.length && sayHindiOrEnglish(t.language) ? [{ ...v, language: t.language }] : [];
            });
          };
          const judge = async (step: Course["steps"][number], cands: Candidate[], earlier = "") => {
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
              prompt: `Pick the one YouTube video that best teaches this course step to a student, from the candidates below. Judge from the transcripts, not the titles: it has to really teach the step's ideas, correctly, at the right depth, mostly about this step. The outcome's hands-on parts (a lab, a config to write, a calculation, a project) are practised after the video, so a video that teaches the ideas behind them well counts. Hindi and English are both fine. If none teaches it well, pick 0 and say why.${earlier ? `\n\nThese are more candidates; the first ones were turned down because: ${earlier}` : ""}

COURSE: ${course.title}
STEP: ${step.title}
OUTCOME: ${step.outcome}

${list}

Return: pick (1-based, or 0), depth of the picked one (1 mentions it, 3 explains it with an example, 5 examples, pitfalls and worked problems), what it covers (short phrases), and a one-sentence note on why, written for the student about the video ("Works two examples of..."), never in the first person, under 200 characters.`,
            });
            const v = r.value;
            return { v, c: v.pick > 0 ? cands[v.pick - 1] : undefined };
          };
          const one = async (stepId: string) => {
            const step = course.steps.find((s) => s.id === stepId);
            if (!step) return;
            let cands = usable[stepId] ?? [];
            let earlier = "";
            let round = cands.length ? await judge(step, cands) : null;
            // Turned down, or nothing usable: one more look at the next candidates.
            if (!round?.c) {
              earlier = round?.v.note ?? "None of the first ones had a Hindi or English transcript.";
              cands = await fromReserve(stepId);
              if (cands.length) round = await judge(step, cands, earlier);
            }
            if (!round) {
              picks[stepId] = { noVideo: "No candidate in Hindi or English had a transcript to check" };
              return;
            }
            const { v, c } = round;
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
              : {
                  noVideo:
                    earlier && earlier !== v.note ? `${earlier} The next candidates didn't either: ${v.note}` : v.note,
                };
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
              // Two looks' reasons together can run long; the schema keeps a step's reason to 400 characters.
              return p.video
                ? { ...rest, video: { ...p.video, note: clip(p.video.note, 600) } }
                : { ...rest, noVideo: clip(p.noVideo ?? "No good video", 400) };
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
