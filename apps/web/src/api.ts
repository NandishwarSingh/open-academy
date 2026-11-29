import { useCallback, useEffect, useState } from "react";

export interface CourseSummary {
  id: string;
  title: string;
  source: "goal" | "syllabus" | "both";
  steps: number;
  done: number;
  version: number;
  next: { id: string; title: string } | null;
}

export interface Step {
  id: string;
  title: string;
  outcome: string;
  module?: number;
  minutes: number;
  difficulty?: number;
  prereqs: string[];
  syllabusTopics: string[];
  sources: string[];
  searchQuery?: string;
  video?: {
    videoId: string;
    title: string;
    channel: string;
    durationSec: number;
    language: string;
    depth: number;
    covers: string[];
    note: string;
  };
  noVideo?: string;
  questions: Question[];
}

export type Question =
  | { id: string; kind: "mcq"; prompt: string; at?: number; options: { text: string; correct: boolean; why: string }[] }
  | {
      id: string;
      kind: "numerical";
      prompt: string;
      at?: number;
      answer: number;
      tolerance: number;
      unit?: string;
      working: string;
    }
  | { id: string; kind: "short"; prompt: string; at?: number; rubric: string[]; model: string };

export interface Course {
  id: string;
  title: string;
  goal?: string;
  setup?: string;
  source: "goal" | "syllabus" | "both";
  steps: Step[];
  sources: { id: string; url: string; title: string; kind: string }[];
}

export type StepStatus = "todo" | "doing" | "done" | "skipped";
export interface StepMarks {
  stressed: boolean;
  hint: string | null;
  notes: string | null;
}

export interface CourseView {
  course: Course;
  version: number;
  progress: Record<string, StepStatus>;
  marks: Record<string, StepMarks>;
  /** My latest answer to each question; score is 1 or 0, or null for a short answer. */
  answers: Record<string, { answer: unknown; score: number | null }>;
  /** Steps I can start now, highest priority first, with the reasons. */
  nextUp: { stepId: string; score: number; reasons: string[] }[];
}

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  const body = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  if (!res.ok) throw new ApiError(res.status, (body as { error?: string } | null)?.error ?? `HTTP ${res.status}`);
  return body as T;
}

/** Loads a resource for a page: data, the error if it failed, and a way to load it again. */
export function useResource<T>(path: string | null) {
  const [state, setState] = useState<{ data: T | null; error: Error | null; loading: boolean }>({
    data: null,
    error: null,
    loading: true,
  });
  const [tick, setTick] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick is the reload signal
  useEffect(() => {
    if (!path) return;
    let live = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    api<T>(path)
      .then((data) => live && setState({ data, error: null, loading: false }))
      .catch((error: Error) => live && setState({ data: null, error, loading: false }));
    return () => {
      live = false;
    };
  }, [path, tick]);
  // Stable, so components can depend on it in effects without looping.
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, reload };
}
