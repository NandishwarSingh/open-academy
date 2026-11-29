import { Button } from "hosanna-ui";
import { useEffect, useState } from "react";
import { api, useResource } from "./api.ts";
import { useJob } from "./build.tsx";

interface CourseJob {
  id: string;
  kind: string;
  status: string;
  after: string | null;
  error: string | null;
}

const NAMES: Record<string, string> = { "course.videos": "Videos", "course.practice": "Practice" };
const STAGES: Record<string, string> = {
  shortlist: "Searching YouTube for each step",
  transcripts: "Reading the candidates' transcripts",
  pick: "Picking the right video for each step",
  write: "Writing practice questions",
  check: "Checking every question",
  locate: "Linking questions to the videos",
  save: "Saving",
};

function JobLine({ job, onDone }: { job: CourseJob; onDone: () => void }) {
  const live = useJob(job.id);
  const status = live.status === "connecting" ? job.status : live.status;
  // When a job finishes, the course has new content: load it again.
  useEffect(() => {
    if (status === "done") onDone();
  }, [status, onDone]);
  const waiting = status === "queued" && job.after;
  const text =
    status === "done"
      ? "Done"
      : status === "failed"
        ? `Stopped: ${live.error ?? job.error ?? "an error"}`
        : status === "paused"
          ? "Paused until your usage window resets"
          : waiting
            ? "Waits for the videos"
            : live.stage
              ? (STAGES[live.stage] ?? live.stage)
              : "Waiting to start";
  const dot = status === "done" ? "msui-mint" : status === "failed" ? "msui-rose" : waiting ? "" : "msui-aqua oa-pulse";
  return (
    <li className="oa-job">
      <span className={`msui-dot ${dot || "oa-dot-off"}`} aria-hidden />
      <span className="oa-job-name">{NAMES[job.kind] ?? job.kind}</span>
      <span className="oa-job-text">
        {text}
        {live.message && status === "running" && <span className="oa-muted msui-small"> · {live.message}</span>}
      </span>
    </li>
  );
}

/**
 * The roadmap's content: approving it starts the videos and practice jobs (E5),
 * and their progress shows here until they're done.
 */
export function Content({
  courseId,
  hasContent,
  onChange,
}: {
  courseId: string;
  hasContent: boolean;
  onChange: () => void;
}) {
  const jobs = useResource<CourseJob[]>(`/api/jobs?courseId=${courseId}&limit=4`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = (jobs.data ?? [])
    .filter((j) => j.kind === "course.videos" || j.kind === "course.practice")
    .slice(0, 2)
    .reverse();
  const active = current.some((j) => ["queued", "running", "paused", "failed"].includes(j.status));
  const approve = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/courses/${courseId}/approve`, { method: "POST" });
      jobs.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!active && hasContent) return null;
  return (
    <section className="oa-panel" aria-labelledby="content-head">
      <h2 id="content-head" className="msui-title3">
        {active ? "Making the course" : "Approve the roadmap"}
      </h2>
      {!active && (
        <>
          <p className="oa-muted">
            Happy with the steps? Approving finds the right video for each one and writes its practice. It takes a while
            and runs in the background.
          </p>
          <div>
            <Button onClick={approve} loading={busy} loadingLabel="Starting">
              Approve the roadmap
            </Button>
          </div>
          {error && <p className="oa-muted">{error}</p>}
        </>
      )}
      {current.length > 0 && (
        <ul className="oa-jobs">
          {current.map((j) => (
            <JobLine key={j.id} job={j} onDone={onChange} />
          ))}
        </ul>
      )}
    </section>
  );
}
