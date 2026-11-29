import type { SegmentIndex, TranscriptStore, VideoSearch } from "@open-academy/engine";
import { Course, CourseId } from "@open-academy/schema";
import type { CourseStore } from "@open-academy/store";
import { z } from "zod";

export interface ToolDeps {
  store: CourseStore;
  transcripts: TranscriptStore;
  index: SegmentIndex;
  search: VideoSearch;
  /** Scrubs key values from anything a tool returns. */
  redact: (text: string) => string;
}

// A type, not an interface: the SDK's result type has an index signature, which only type aliases satisfy.
export type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};

export interface Tool {
  name: string;
  description: string;
  inputSchema: z.ZodRawShape;
  handler: (args: Record<string, unknown>) => Promise<ToolResult>;
}

const COURSE_FORMAT = `A course is JSON: {"schemaVersion": 1, "id": "lowercase-words-with-hyphens", "title": "...", "goal": "what the learner wants (optional)", "source": "goal" | "syllabus" | "both", "steps": [...], "sources": []}.
Each step: {"id": "s01", "title": "...", "outcome": "one measurable sentence starting with a verb", "prereqs": ["s01"], "minutes": 15-240, "searchQuery": "...", "video": {"videoId": "11-char id", "title": "...", "channel": "...", "durationSec": seconds, "language": "English", "depth": 1-5, "covers": ["..."], "note": "why this one"}}.
Prerequisites must point at steps in the course and can't form a cycle.`;

/** The tools the open-academy MCP server offers, as plain handlers so they can be tested without a transport. */
export function createTools(deps: ToolDeps): Tool[] {
  const ok = (value: unknown): ToolResult => ({
    content: [{ type: "text", text: deps.redact(JSON.stringify(value, null, 1)) }],
  });
  const fail = (message: string): ToolResult => ({
    content: [{ type: "text", text: deps.redact(message) }],
    isError: true,
  });
  const guard =
    (fn: (args: Record<string, unknown>) => Promise<ToolResult>) =>
    async (args: Record<string, unknown>): Promise<ToolResult> => {
      try {
        return await fn(args);
      } catch (e) {
        return fail(String((e as Error)?.message ?? e));
      }
    };

  return [
    {
      name: "list_courses",
      description: "List the courses in the course store: id, title, current version and number of steps.",
      inputSchema: {},
      handler: guard(async () =>
        ok(
          deps.store.list().map((id) => {
            const c = deps.store.read(id);
            return { id, title: c.title, version: deps.store.head(id), steps: c.steps.length };
          }),
        ),
      ),
    },
    {
      name: "read_course",
      description: "Read a course: its current version, or an older one by number.",
      inputSchema: { courseId: z.string(), version: z.number().int().positive().optional() },
      handler: guard(async ({ courseId, version }) => {
        const id = CourseId.parse(courseId);
        return ok(version ? deps.store.version(id, version as number) : deps.store.read(id));
      }),
    },
    {
      name: "write_course",
      description: `Save a course as a new version (or create it). It's checked first; if anything is wrong, nothing is saved and the problems come back to fix. ${COURSE_FORMAT}`,
      inputSchema: {
        course: z.record(z.string(), z.unknown()).describe("the whole course, in the format above"),
        message: z.string().min(3).max(200).describe("what changed, in a few words"),
      },
      handler: guard(async ({ course, message }) => {
        const parsed = Course.safeParse(course);
        if (!parsed.success) {
          return fail(
            `Not saved. Fix these and write again:\n${parsed.error.issues.map((i) => `- ${i.path.join(".") || "course"}: ${i.message}`).join("\n")}`,
          );
        }
        const v = deps.store.write(parsed.data, { author: "agent:mcp", message: message as string });
        return ok({ saved: parsed.data.id, version: v.n, steps: v.steps });
      }),
    },
    {
      name: "course_history",
      description: "Every version of a course: number, who made it, when, and the message.",
      inputSchema: { courseId: z.string() },
      handler: guard(async ({ courseId }) => ok(deps.store.history(CourseId.parse(courseId)))),
    },
    {
      name: "undo_course",
      description:
        "Go back to the version this one was made from. Redo isn't offered here; restore_course can bring any version back.",
      inputSchema: { courseId: z.string() },
      handler: guard(async ({ courseId }) => {
        const id = CourseId.parse(courseId);
        const c = deps.store.undo(id);
        return c ? ok({ courseId: id, version: deps.store.head(id) }) : fail("nothing to undo");
      }),
    },
    {
      name: "restore_course",
      description: "Make an older version current again, as a new version on top (nothing is lost).",
      inputSchema: { courseId: z.string(), version: z.number().int().positive() },
      handler: guard(async ({ courseId, version }) => {
        const v = deps.store.restore(CourseId.parse(courseId), version as number, "agent:mcp");
        return ok({ courseId, version: v.n });
      }),
    },
    {
      name: "search_videos",
      description:
        "Search YouTube. Returns video id, title, channel and duration in seconds; shorts are left out. Requests are paced, so expect a few seconds per new query.",
      inputSchema: { query: z.string().min(2).max(200), limit: z.number().int().min(1).max(20).default(10) },
      handler: guard(async ({ query, limit }) =>
        ok(await deps.search.search(query as string, (limit as number) ?? 10)),
      ),
    },
    {
      name: "get_transcripts",
      description:
        "Transcripts for up to 10 videos, with a timestamp every 45 seconds or so, about 6000 characters a video at a time. A transcript that's cut says continuesAt: call again with from set to that many seconds to read on. Also adds the videos to the index search_transcripts uses. A video whose transcript isn't in English says so; prefer English ones.",
      inputSchema: {
        videoIds: z
          .array(z.string().regex(/^[\w-]{11}$/))
          .min(1)
          .max(10),
        from: z.number().min(0).optional().describe("start reading at this many seconds into each video"),
      },
      handler: guard(async ({ videoIds, from }) => {
        const ids = videoIds as string[];
        const startAt = (from as number | undefined) ?? 0;
        const got = await deps.transcripts.get(ids);
        const fmt = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
        const out = [];
        for (const id of ids) {
          const t = got.get(id);
          if (!t) {
            out.push({ videoId: id, transcript: null, note: "no transcript" });
            continue;
          }
          if (t.english) await deps.index.add(t);
          let text = "";
          let stamp = -45;
          let continuesAt: number | null = null;
          for (const seg of t.segments) {
            if (seg.end <= startAt) continue;
            if (text.length > 6000) {
              continuesAt = Math.floor(seg.start);
              break;
            }
            if (seg.start - stamp >= 45) {
              text += `\n[${fmt(seg.start)}] `;
              stamp = seg.start;
            }
            text += `${seg.text} `;
          }
          out.push({
            videoId: id,
            language: t.language,
            english: t.english,
            minutes: Math.round((t.segments.at(-1)?.end ?? 0) / 60),
            transcript: text.trim(),
            continuesAt,
          });
        }
        return ok(out);
      }),
    },
    {
      name: "search_transcripts",
      description:
        "Find the stretches of already-fetched transcripts that best match a question or topic: video id, start and end in seconds, the text, and a similarity score (above about 0.5 is a good match). Fetch transcripts with get_transcripts first; pass videoIds to search only those.",
      inputSchema: {
        query: z.string().min(3).max(300),
        k: z.number().int().min(1).max(20).default(5),
        videoIds: z
          .array(z.string().regex(/^[\w-]{11}$/))
          .max(50)
          .optional(),
      },
      handler: guard(async ({ query, k, videoIds }) =>
        ok(await deps.index.search(query as string, (k as number) ?? 5, videoIds as string[] | undefined)),
      ),
    },
  ];
}
