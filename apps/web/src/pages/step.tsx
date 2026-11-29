import { Alert, Button, EmptyState, Skeleton } from "hosanna-ui";
import { type CourseView, useResource } from "../api.ts";
import { Link } from "../router.tsx";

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
