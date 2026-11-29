import { Alert, Button, Skeleton } from "hosanna-ui";
import { type CourseView, type Step, type StepStatus, useResource } from "../api.ts";
import { Link } from "../router.tsx";

const dot: Record<StepStatus, string> = { done: "msui-mint", doing: "msui-lilac", todo: "", skipped: "" };
const label: Record<StepStatus, string> = {
  done: "Done",
  doing: "In progress",
  todo: "Not started",
  skipped: "Skipped",
};

function StepRow({ step, status, courseId }: { step: Step; status: StepStatus; courseId: string }) {
  return (
    <li>
      <Link to={`/courses/${courseId}/steps/${step.id}`} className="oa-step">
        <span className={`msui-dot ${dot[status]} oa-step-dot`} title={label[status]} aria-hidden />
        <span className="oa-visually-hidden">{label[status]}</span>
        <span className="msui-num oa-muted oa-step-id">{step.id}</span>
        <span className="oa-step-title">{step.title}</span>
        <span className="msui-num oa-muted oa-step-min">{step.minutes} min</span>
      </Link>
    </li>
  );
}

export function CoursePage({ courseId }: { courseId: string }) {
  const { data, error, loading, reload } = useResource<CourseView>(`/api/courses/${courseId}`);
  if (loading && !data)
    return (
      <section className="oa-page" aria-busy="true" aria-label="Loading the course">
        <Skeleton variant="text" width="50%" height={32} />
        <Skeleton variant="text" lines={6} />
      </section>
    );
  if (error || !data)
    return (
      <section className="oa-page">
        <Alert
          tone="danger"
          title="Couldn't load this course"
          actions={
            <Button size="sm" variant="secondary" onClick={reload}>
              Try again
            </Button>
          }
        >
          {error?.message ?? "It came back empty"}.
        </Alert>
      </section>
    );
  const { course, progress } = data;
  const status = (s: Step): StepStatus => progress[s.id] ?? "todo";
  const done = course.steps.filter((s) => status(s) === "done").length;
  const hours = Math.round(course.steps.reduce((n, s) => n + s.minutes, 0) / 6) / 10;
  const next = course.steps.filter((s) => status(s) !== "done" && status(s) !== "skipped").slice(0, 3);
  const modules = [...new Set(course.steps.map((s) => s.module ?? 0))];
  return (
    <section className="oa-page">
      <header className="oa-head">
        <h1 className="msui-title1">{course.title}</h1>
        <p className="oa-muted">
          {course.steps.length} steps, about {hours} hours of study. {done} done.
        </p>
        {/* biome-ignore lint/a11y/useSemanticElements: MorphScreenUI's meter is a div holding a bar; the role and aria values make it a real meter to assistive tech */}
        <div
          className="msui-meter msui-mint oa-meter-wide"
          role="meter"
          aria-label="Course progress"
          aria-valuemin={0}
          aria-valuemax={course.steps.length}
          aria-valuenow={done}
        >
          <span style={{ width: `${(100 * done) / course.steps.length}%` }} />
        </div>
      </header>

      {next.length > 0 && (
        <section className="oa-section" aria-labelledby="next-up">
          <h2 id="next-up" className="msui-title3">
            Next up
          </h2>
          <ul className="oa-steps">
            {next.map((s) => (
              <StepRow key={s.id} step={s} status={status(s)} courseId={course.id} />
            ))}
          </ul>
        </section>
      )}

      <section className="oa-section" aria-labelledby="roadmap">
        <h2 id="roadmap" className="msui-title3">
          The roadmap
        </h2>
        {modules.map((m) => (
          <div key={m} className="oa-module">
            {m > 0 && <h3 className="oa-module-head msui-small">Module {m}</h3>}
            <ul className="oa-steps">
              {course.steps
                .filter((s) => (s.module ?? 0) === m)
                .map((s) => (
                  <StepRow key={s.id} step={s} status={status(s)} courseId={course.id} />
                ))}
            </ul>
          </div>
        ))}
      </section>
    </section>
  );
}
