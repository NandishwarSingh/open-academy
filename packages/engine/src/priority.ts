import type { Step } from "@open-academy/schema";

export interface StepMarks {
  stressed?: boolean;
}

export interface Priority {
  stepId: string;
  score: number;
  /** Why, in words, most important first. */
  reasons: string[];
}

const HARDNESS = ["", "easy", "fairly easy", "medium", "hard", "very hard"];

/**
 * Which steps to work on next, and why. Only steps I can start now (every
 * prerequisite done or skipped) are ranked; nothing is ever hidden or
 * skipped, it only changes the order.
 *
 * A step's score is its difficulty (1 to 5, harder ones need more time), plus
 * 3 when my professor stressed it, plus how often it comes in past papers when
 * that's known (0 to 1, scaled to 3). A step that unlocks a stressed step
 * gets 1 more, so the way to it moves up too. Ties keep the roadmap's order.
 */
export function rankNext(
  steps: Step[],
  status: Record<string, string | undefined>,
  marks: Record<string, StepMarks | undefined>,
  pyq: Record<string, number | undefined> = {},
): Priority[] {
  const finished = (id: string) => status[id] === "done" || status[id] === "skipped";
  const byId = new Map(steps.map((s) => [s.id, s]));
  const unlocksStressed = new Map<string, string[]>();
  for (const s of steps) {
    if (!marks[s.id]?.stressed || finished(s.id)) continue;
    for (const p of s.prereqs) unlocksStressed.set(p, [...(unlocksStressed.get(p) ?? []), s.id]);
  }
  const ranked = steps
    .map((s, order) => ({ s, order }))
    .filter(({ s }) => !finished(s.id) && s.prereqs.every((p) => !byId.has(p) || finished(p)))
    .map(({ s, order }) => {
      const reasons: string[] = [];
      let score = s.difficulty ?? 3;
      if (marks[s.id]?.stressed) {
        score += 3;
        reasons.push("Your professor stressed it");
      }
      const freq = pyq[s.id];
      if (freq !== undefined && freq > 0) {
        score += 3 * Math.min(1, freq);
        reasons.push(`Comes up in ${Math.round(freq * 100)}% of past papers`);
      }
      const unlocks = unlocksStressed.get(s.id);
      if (unlocks?.length) {
        score += 1;
        reasons.push(`Unlocks ${unlocks.join(", ")}, which your professor stressed`);
      }
      if (s.difficulty)
        reasons.push(
          `${HARDNESS[s.difficulty] ?? "medium"} (${s.difficulty} of 5)`.replace(/^./, (c) => c.toUpperCase()),
        );
      if (!reasons.length) reasons.push("Next in the roadmap's order");
      return { stepId: s.id, score, reasons, order };
    });
  ranked.sort((a, b) => b.score - a.score || a.order - b.order);
  return ranked.map(({ stepId, score, reasons }) => ({ stepId, score, reasons }));
}
