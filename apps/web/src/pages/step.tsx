import { Alert, Button, EmptyState, Skeleton } from "hosanna-ui";
import { useState } from "react";
import { api, type CourseView, type StepMarks, useResource } from "../api.ts";
import { Link } from "../router.tsx";

/** "My professor stressed this": a step mark that moves it up in Next up. */
function StressedToggle({ courseId, stepId, initial }: { courseId: string; stepId: string; initial: boolean }) {
  const [on, setOn] = useState(initial);
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    setBusy(true);
    try {
      const m = await api<StepMarks>(`/api/courses/${courseId}/steps/${stepId}/marks`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ stressed: !on }),
      });
      setOn(m.stressed);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button
      variant="secondary"
      size="sm"
      aria-pressed={on}
      loading={busy}
      onClick={flip}
      startIcon={<span className={`msui-dot ${on ? "msui-butter" : "oa-dot-off"}`} aria-hidden />}
    >
      {on ? "Your professor stressed this" : "Mark as stressed by my professor"}
    </Button>
  );
}

export function StepPage({ courseId, stepId }: { courseId: string; stepId: string }) {
  const { data, error, loading, reload } = useResource<CourseView>(`/api/courses/${courseId}`);
  if (loading && !data)
    return (
      <section className="oa-page" aria-busy="true" aria-label="Loading the step">
        <Skeleton variant="text" width="60%" height={28} />
        <Skeleton variant="rect" height={240} />
      </section>
    );
  const step = data?.course.steps.find((s) => s.id === stepId);
  if (error || !data || !step)
    return (
      <section className="oa-page">
        <Alert
          tone="danger"
          title="Couldn't load this step"
          actions={
            <Button size="sm" variant="secondary" onClick={reload}>
              Try again
            </Button>
          }
        >
          {error?.message ?? `There's no step ${stepId} in this course`}.
        </Alert>
      </section>
    );
  const { course } = data;
  const byId = new Map(course.steps.map((s) => [s.id, s]));
  const sources = course.sources.filter((r) => step.sources.includes(r.id));
  return (
    <article className="oa-page oa-reading">
      <Link to={`/courses/${course.id}`} className="oa-back msui-small">
        {course.title}
      </Link>
      <header className="oa-head">
        <p className="msui-num oa-muted msui-small">
          {step.id} · {step.minutes} min
        </p>
        <h1 className="msui-title2">{step.title}</h1>
        <p className="oa-outcome">{step.outcome}</p>
        <div>
          <StressedToggle courseId={course.id} stepId={step.id} initial={!!data.marks[step.id]?.stressed} />
        </div>
      </header>

      <EmptyState size="sm" title="No video picked yet" description="Videos are picked once the roadmap is approved." />

      {step.prereqs.length > 0 && (
        <section className="oa-section">
          <h2 className="msui-title3">Builds on</h2>
          <ul className="oa-plain">
            {step.prereqs.map((p) => (
              <li key={p}>
                <Link to={`/courses/${course.id}/steps/${p}`}>
                  <span className="msui-num oa-muted">{p}</span> {byId.get(p)?.title ?? p}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {sources.length > 0 && (
        <section className="oa-section">
          <h2 className="msui-title3">Why it's in the course</h2>
          <ul className="oa-plain">
            {sources.map((r) => (
              <li key={r.id}>
                <a href={r.url} target="_blank" rel="noreferrer noopener">
                  {r.title}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}
