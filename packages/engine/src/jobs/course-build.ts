import type { Course, Source } from "@open-academy/schema";
import type { CourseStore } from "@open-academy/store";
import { architect } from "../agents/architect.ts";
import type { Ask } from "../agents/ask.ts";
import { type CriticRound, reviewLoop } from "../agents/critic.ts";
import { research } from "../agents/research.ts";
import { leftOutSummary, scopeToGoal } from "../intake/scope.ts";
import { parseSyllabus } from "../intake/syllabus.ts";
import { type TopicList, topicList } from "../intake/topics.ts";
import type { JobKind } from "../jobs.ts";

export interface CourseBuildInput {
  /** A saved upload of the syllabus PDF, if there is one. */
  pdfPath?: string;
  /** The PDF's own file name, for messages. */
  pdfName?: string;
  goal?: string;
  setup?: string;
}

export interface CourseBuildOutput {
  courseId: string;
  title: string;
  version: number;
  steps: number;
  rounds: Pick<CriticRound, "round" | "scores" | "pass">[];
}

/** What each stage is called on screen. */
export const COURSE_BUILD_STAGES: Record<string, string> = {
  intake: "Reading what you gave it",
  research: "Researching what to cover",
  scope: "Checking what your goal leaves out",
  architect: "Drawing the roadmap",
  review: "Reviewing and revising the roadmap",
  save: "Saving the course",
};

/**
 * The job behind "New course": read the syllabus (or take the goal), research
 * a goal that has no syllabus, draw the roadmap, review it until it passes
 * (3 rounds at most), and save it as the course's next version. Each stage
 * passes everything the next needs, so the journal can resume it anywhere.
 */
export function courseBuildJob(deps: { ask: Ask; store: CourseStore; pdfText: (file: string) => string }): JobKind {
  return {
    kind: "course.build",
    stages: [
      {
        name: "intake",
        run: async (input, ctx) => {
          const i = input as CourseBuildInput;
          const goal = i.goal?.trim() || undefined;
          if (!i.pdfPath && !goal) throw new Error("give a syllabus PDF, a goal, or both");
          ctx.progress({ message: i.pdfPath ? `Reading ${i.pdfName ?? "the syllabus"}` : "Taking your goal as it is" });
          const syllabus = i.pdfPath ? parseSyllabus(deps.pdfText(i.pdfPath)) : undefined;
          if (syllabus && !syllabus.modules.length && !goal) {
            throw new Error("couldn't find any modules in that PDF; is it a syllabus? You can add a goal instead");
          }
          const list = await topicList(
            { ...(syllabus?.modules.length ? { syllabus } : {}), ...(goal ? { goal } : {}) },
            deps.ask,
            { signal: ctx.signal },
          );
          if (i.setup?.trim()) list.setup = i.setup.trim();
          ctx.progress({
            message: list.topics.length ? `Found ${list.topics.length} topics` : "No syllabus: working from the goal",
          });
          return list;
        },
      },
      {
        name: "research",
        run: async (prev, ctx) => {
          const list = prev as TopicList;
          // A syllabus says what to cover; research is for goals without one.
          if (list.topics.length || !list.goal) return { list, notes: null, sources: [] as Source[] };
          ctx.progress({ message: "Searching the web for courses, syllabi, books and docs on it" });
          const found = await research(list.goal, deps.ask, { signal: ctx.signal });
          ctx.progress({ message: `Found ${found.sources.length} sources` });
          return { list, notes: found.notes, sources: found.sources };
        },
      },
      {
        // After research, so a build journaled before this stage existed still resumes through it.
        name: "scope",
        run: async (prev, ctx) => {
          const p = prev as { list: TopicList; notes: string | null; sources: Source[] };
          if (!p.list.goal || !p.list.topics.length) return p;
          ctx.progress({ message: "Checking whether your goal leaves out any of the syllabus" });
          const list = await scopeToGoal(p.list, deps.ask, { signal: ctx.signal });
          const summary = leftOutSummary(list);
          ctx.progress({
            message: summary
              ? `Leaving out ${summary}, as your goal asks: ${list.topics.length} topics to teach`
              : "Your goal keeps the whole syllabus",
          });
          return { ...p, list };
        },
      },
      {
        name: "architect",
        run: async (prev, ctx) => {
          const { list, notes, sources } = prev as { list: TopicList; notes: string | null; sources: Source[] };
          const r = await architect(list, deps.ask, {
            ...(notes ? { notes, sources } : {}),
            signal: ctx.signal,
          });
          ctx.progress({ message: `${r.course.steps.length} steps drawn` });
          return { list, course: r.course };
        },
      },
      {
        name: "review",
        run: async (prev, ctx) => {
          const { list, course } = prev as { list: TopicList; course: Course };
          const r = await reviewLoop(course, list, deps.ask, {
            signal: ctx.signal,
            onRevision: (_c, round) => ctx.progress({ message: `Revised after review ${round}` }),
          });
          return {
            course: r.course,
            rounds: r.rounds.map(({ round, scores, pass }) => ({ round, scores, pass })),
          };
        },
      },
      {
        name: "save",
        run: async (prev) => {
          const { course, rounds } = prev as { course: Course; rounds: CourseBuildOutput["rounds"] };
          const last = rounds.at(-1);
          // A new course is always a new course: when its id is taken it gets a number, so it never
          // lands on another course as its next version, under that course's progress and notes.
          let id = course.id;
          for (let n = 2; deps.store.taken(id); n++) id = `${course.id}-${n}`;
          const v = deps.store.write(
            { ...course, id },
            {
              author: "agent:architect",
              message: last?.pass
                ? `built and passed review in round ${last.round}`
                : "built; review didn't pass in 3 rounds",
            },
          );
          const out: CourseBuildOutput = {
            courseId: id,
            title: course.title,
            version: v.n,
            steps: v.steps,
            rounds,
          };
          return out;
        },
      },
    ],
  };
}
