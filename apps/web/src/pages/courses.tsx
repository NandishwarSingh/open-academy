import { Alert, Button, EmptyState, Skeleton } from "hosanna-ui";
import { type CourseSummary, useResource } from "../api.ts";
import { Link, useRouter } from "../router.tsx";

const from = { syllabus: "From a syllabus", goal: "From a goal", both: "From a syllabus and a goal" };

export function CoursesPage() {
  const { go } = useRouter();
  const { data, error, loading, reload } = useResource<CourseSummary[]>("/api/courses");
  return (
    <section className="oa-page">
      <h1 className="msui-title1">Your courses</h1>
      {loading && !data && (
        <ul className="oa-rows" aria-busy="true" aria-label="Loading your courses">
          {[0, 1, 2].map((i) => (
            <li key={i} className="oa-row">
              <Skeleton variant="text" width="40%" />
              <Skeleton variant="text" width="25%" />
            </li>
          ))}
        </ul>
      )}
      {error && (
        <Alert
          tone="danger"
          title="Couldn't load your courses"
          actions={
            <Button size="sm" variant="secondary" onClick={reload}>
              Try again
            </Button>
          }
        >
          {error.message}. Is the open-academy server running?
        </Alert>
      )}
      {data && data.length === 0 && (
        <EmptyState
          title="No courses yet"
          description="Drop in a syllabus PDF or type what you want to learn, and the roadmap, videos and practice get built for you."
          action={{ label: "New course", onClick: () => go("/new") }}
        />
      )}
      {data && data.length > 0 && (
        <ul className="oa-rows">
          {data.map((c) => (
            <li key={c.id}>
              <Link to={`/courses/${c.id}`} className="oa-row oa-row-link">
                <div className="oa-row-main">
                  <span className="oa-row-title">{c.title}</span>
                  <span className="oa-muted msui-small">
                    {from[c.source]} · {c.next ? `Next: ${c.next.title}` : "Every step done"}
                  </span>
                </div>
                <div className="oa-row-side">
                  {/* biome-ignore lint/a11y/useSemanticElements: MorphScreenUI's meter is a div holding a bar; the role and aria values make it a real meter to assistive tech */}
                  <div
                    className="msui-meter msui-mint oa-meter"
                    role="meter"
                    aria-label={`${c.title} progress`}
                    aria-valuemin={0}
                    aria-valuemax={c.steps}
                    aria-valuenow={c.done}
                  >
                    <span style={{ width: `${c.steps ? (100 * c.done) / c.steps : 0}%` }} />
                  </div>
                  <span className="msui-num oa-muted msui-small">
                    {c.done} of {c.steps}
                  </span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
