import { Alert, Button, Skeleton } from "hosanna-ui";
import { useEffect, useRef, useState } from "react";
import { api } from "./api.ts";
import { Link, useRouter } from "./router.tsx";

/** What each stage of a course build is called on screen. */
export const STAGES: Record<string, string> = {
  intake: "Reading what you gave it",
  research: "Researching what to cover",
  scope: "Checking what your goal leaves out",
  architect: "Drawing the roadmap",
  review: "Reviewing and revising the roadmap",
  save: "Saving the course",
};

type JobEvent =
  | {
      type: "snapshot";
      job: { status: string; output: { courseId?: string } | null; error: string | null };
      attempts: { stage: string; finishedAt: string | null }[];
    }
  | { type: "stage"; stage: string; event: string; error?: string }
  | { type: "progress"; stage: string; message: string }
  | { type: "status"; status: string; error?: string };

interface JobState {
  status: string;
  stage: string | null;
  message: string | null;
  error: string | null;
  courseId: string | null;
}

/** Follows one job over Server-Sent Events. */
export function useJob(jobId: string) {
  const [state, setState] = useState<JobState>({
    status: "connecting",
    stage: null,
    message: null,
    error: null,
    courseId: null,
  });
  const [tick, setTick] = useState(0);
  const settled = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick reconnects after a resume
  useEffect(() => {
    const es = new EventSource(`/api/jobs/${jobId}/events`);
    const on = (raw: MessageEvent<string>) => {
      const e = JSON.parse(raw.data) as JobEvent;
      const status = e.type === "snapshot" ? e.job.status : e.type === "status" ? e.status : null;
      if (status) settled.current = ["done", "failed", "stopped"].includes(status);
      setState((s) => {
        if (e.type === "snapshot") {
          const open = e.attempts.filter((a) => !a.finishedAt).at(-1);
          return {
            ...s,
            status: e.job.status,
            stage: open?.stage ?? s.stage,
            error: e.job.error,
            courseId: e.job.output?.courseId ?? null,
          };
        }
        if (e.type === "stage" && e.event === "start") return { ...s, stage: e.stage, message: null };
        if (e.type === "progress") return { ...s, stage: e.stage, message: e.message };
        if (e.type === "status") return { ...s, status: e.status, error: e.error ?? null };
        return s;
      });
    };
    for (const name of ["snapshot", "stage", "progress", "status"]) es.addEventListener(name, on as EventListener);
    // The stream ends when the job settles, and drops if the server restarts. Either way,
    // look again in a few seconds; a settled job just sends its snapshot and ends again.
    let retry: ReturnType<typeof setTimeout> | undefined;
    es.onerror = () => {
      es.close();
      if (!settled.current) retry = setTimeout(() => setTick((t) => t + 1), 3000);
    };
    return () => {
      es.close();
      clearTimeout(retry);
    };
  }, [jobId, tick]);
  // The finished job's output names the course.
  useEffect(() => {
    if (state.status !== "done" || state.courseId) return;
    api<{ output: { courseId?: string } | null }>(`/api/jobs/${jobId}`).then((j) =>
      setState((s) => ({ ...s, courseId: j.output?.courseId ?? null })),
    );
  }, [jobId, state.status, state.courseId]);
  return {
    ...state,
    reconnect: () => {
      settled.current = false;
      setTick((t) => t + 1);
    },
  };
}

function Elapsed() {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.floor((now - start) / 1000);
  return <span className="msui-num oa-muted">{`${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`}</span>;
}

export function BuildPage({ jobId }: { jobId: string }) {
  const { go } = useRouter();
  const job = useJob(jobId);
  useEffect(() => {
    if (job.status === "done" && job.courseId) go(`/courses/${job.courseId}`);
  }, [job.status, job.courseId, go]);
  const running = ["connecting", "queued", "running", "paused"].includes(job.status);
  return (
    <section className="oa-page oa-reading">
      <h1 className="msui-title1">Building your course</h1>
      <p className="oa-muted">
        This takes a few minutes. You can leave this page; the build carries on and shows up in your courses.
      </p>
      {running && (
        <div className="oa-status" role="status" aria-live="polite">
          <span className="msui-dot msui-aqua oa-pulse" aria-hidden />
          <span className="oa-status-text">
            <span>
              {job.status === "paused"
                ? "Paused until your usage window resets"
                : job.stage
                  ? (STAGES[job.stage] ?? job.stage)
                  : "Starting"}
            </span>
            {job.message && <span className="oa-muted msui-small">{job.message}</span>}
          </span>
          <Elapsed />
        </div>
      )}
      {running && <Skeleton variant="text" lines={4} />}
      {job.status === "failed" && (
        <Alert
          tone="danger"
          title="The build stopped"
          actions={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => api(`/api/jobs/${jobId}/resume`, { method: "POST" }).then(job.reconnect)}
            >
              Try again
            </Button>
          }
        >
          {job.error ?? "Something went wrong"}. Trying again picks up where it stopped.
        </Alert>
      )}
      {job.status === "stopped" && (
        <Alert tone="info" title="The build was stopped">
          Start it again from your courses.
        </Alert>
      )}
      {job.status === "done" && job.courseId && <Link to={`/courses/${job.courseId}`}>Open the course</Link>}
    </section>
  );
}
