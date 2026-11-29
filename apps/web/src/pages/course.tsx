import { Alert, Button, Skeleton } from "hosanna-ui";
import { type CourseView, type Step, type StepStatus, useResource } from "../api.ts";
import { Content } from "../content.tsx";
import { DeleteCourse } from "../delete.tsx";
import { Link } from "../router.tsx";

const dot: Record<StepStatus, string> = { done: "msui-mint", doing: "msui-lilac", todo: "", skipped: "" };
const label: Record<StepStatus, string> = {
  done: "Done",
  doing: "In progress",
  todo: "Not started",
  skipped: "Skipped",
};

function StepRow({
  step,
  status,
  courseId,
  stressed,
  reasons,
}: {
  step: Step;
  status: StepStatus;
  courseId: string;
  stressed?: boolean;
  reasons?: string[];
}) {
  return (
    <li>
      <Link to={`/courses/${courseId}/steps/${step.id}`} className={`oa-step${reasons ? " oa-step-ranked" : ""}`}>
        <span className={`msui-dot ${dot[status]} oa-step-dot`} title={label[status]} aria-hidden />
        <span className="oa-visually-hidden">{label[status]}</span>
        <span className="msui-num oa-muted oa-step-id">{step.id}</span>
        <span className="oa-step-title">
          {step.title}
          {stressed && (
            <>
              <span className="msui-dot msui-butter oa-step-flag" title="Your professor stressed it" aria-hidden />
              <span className="oa-visually-hidden">Your professor stressed it</span>
            </>
          )}
          {reasons && reasons.length > 0 && <span className="oa-step-why msui-small">{reasons.join(" · ")}</span>}
        </span>
        <span className="oa-step-has">
          {step.video && <span className="msui-dot msui-sky" title={`Video: ${step.video.title}`} aria-hidden />}
          {step.noVideo && <span className="msui-dot msui-rose" title={`No good video: ${step.noVideo}`} aria-hidden />}
          {step.questions.length > 0 && (
            <span className="msui-dot msui-peach" title={`${step.questions.length} questions`} aria-hidden />
          )}
          <span className="oa-visually-hidden">
            {step.video ? "Has a video. " : step.noVideo ? "No good video. " : ""}
            {step.questions.length ? `${step.questions.length} questions.` : ""}
          </span>
        </span>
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
  const { course, progress, marks, nextUp } = data;
  const status = (s: Step): StepStatus => progress[s.id] ?? "todo";
  const done = course.steps.filter((s) => status(s) === "done").length;
  const hours = Math.round(course.steps.reduce((n, s) => n + s.minutes, 0) / 6) / 10;
  const byId = new Map(course.steps.map((s) => [s.id, s]));
  const next = nextUp.slice(0, 5).flatMap((p) => {
    const s = byId.get(p.stepId);
    return s ? [{ step: s, reasons: p.reasons }] : [];
  });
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

      <Content courseId={course.id} hasContent={course.steps.some((s) => s.video || s.noVideo)} onChange={reload} />

      {next.length > 0 && (
        <section className="oa-section" aria-labelledby="next-up">
          <h2 id="next-up" className="msui-title3">
            Next up
          </h2>
          <p className="oa-muted msui-small">
            Steps you can start now, the ones that matter most first. Nothing is skipped; the whole roadmap is below.
          </p>
          <ul className="oa-steps">
            {next.map(({ step, reasons }) => (
              <StepRow
                key={step.id}
                step={step}
                status={status(step)}
                courseId={course.id}
                stressed={!!marks[step.id]?.stressed}
                reasons={reasons}
              />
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
                  <StepRow
                    key={s.id}
                    step={s}
                    status={status(s)}
                    courseId={course.id}
                    stressed={!!marks[s.id]?.stressed}
                  />
                ))}
            </ul>
          </div>
        ))}
      </section>

      <DeleteCourse courseId={course.id} />
    </section>
  );
}
