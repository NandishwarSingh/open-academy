import { Button } from "hosanna-ui";
import { BuildPage } from "./build.tsx";
import { CoursePage } from "./pages/course.tsx";
import { CoursesPage } from "./pages/courses.tsx";
import { NewCoursePage } from "./pages/new-course.tsx";
import { StepPage } from "./pages/step.tsx";
import { Link, match, useRouter } from "./router.tsx";

function Page() {
  const { path } = useRouter();
  if (path === "/") return <CoursesPage />;
  if (path === "/new") return <NewCoursePage />;
  const build = match("/builds/:job", path);
  if (build) return <BuildPage jobId={build.job as string} />;
  const step = match("/courses/:course/steps/:step", path);
  if (step) return <StepPage courseId={step.course as string} stepId={step.step as string} />;
  const course = match("/courses/:course", path);
  if (course) return <CoursePage courseId={course.course as string} />;
  return (
    <div className="oa-missing">
      <h1 className="msui-title2">Nothing here</h1>
      <p className="oa-muted">That address isn't a page in open-academy.</p>
      <Link to="/">Back to your courses</Link>
    </div>
  );
}

export function App() {
  const { go, path } = useRouter();
  return (
    <div className="oa-shell">
      <header className="oa-bar">
        <Link to="/" className="oa-mark">
          open-academy
        </Link>
        {path !== "/new" && (
          <Button size="sm" onClick={() => go("/new")}>
            New course
          </Button>
        )}
      </header>
      <main className="oa-main">
        <Page />
      </main>
    </div>
  );
}
