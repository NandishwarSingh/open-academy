import { Alert, Button, EmptyState, Field, Input, Skeleton, Textarea } from "hosanna-ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, type CourseView, type Question, type Step, type StepMarks, useResource } from "../api.ts";
import { Link, useRouter } from "../router.tsx";

/** A small string hash (FNV-1a), for a stable option order per question. */
const hash = (s: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
};

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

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

/** A text box that saves itself a moment after I stop typing. */
function SavedText(props: {
  courseId: string;
  stepId: string;
  field: "notes" | "hint";
  label: string;
  description?: string;
  initial: string;
  rows: number;
}) {
  const [value, setValue] = useState(props.initial);
  const [state, setState] = useState<"idle" | "saved" | "saving" | "unsaved" | "error">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const save = (text: string) =>
    api(`/api/courses/${props.courseId}/steps/${props.stepId}/marks`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ [props.field]: text }),
    })
      .then(() => setState("saved"))
      .catch(() => setState("error"));
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <Field
      label={props.label}
      description={
        state === "error"
          ? "Couldn't save; keep typing to try again"
          : state === "saving"
            ? "Saving"
            : state === "unsaved"
              ? "Not saved yet"
              : state === "saved"
                ? "Saved"
                : (props.description ?? "Saves as you type")
      }
    >
      <Textarea
        value={value}
        rows={props.rows}
        onChange={(e) => {
          const text = e.target.value;
          setValue(text);
          setState("unsaved");
          clearTimeout(timer.current);
          timer.current = setTimeout(() => {
            setState("saving");
            save(text);
          }, 700);
        }}
      />
    </Field>
  );
}

function QuestionCard({
  q,
  courseId,
  stepId,
  last,
  onWatch,
}: {
  q: Question;
  courseId: string;
  stepId: string;
  last?: { answer: unknown; score: number | null };
  onWatch?: (at: number) => void;
}) {
  const [answer, setAnswer] = useState<unknown>(last?.answer ?? null);
  const [result, setResult] = useState<boolean | null>(last && last.score !== null ? last.score === 1 : null);
  const [shown, setShown] = useState(!!last && q.kind === "short");
  // Courses written before options were shuffled have the right one first; show every
  // question's options in a fixed mixed order, and answer with the option's own index.
  const order = useMemo(
    () =>
      q.kind === "mcq"
        ? q.options
            .map((_, i) => i)
            .sort((a, b) => hash(`${q.id}${q.options[a]?.text}`) - hash(`${q.id}${q.options[b]?.text}`))
        : [],
    [q],
  );
  const [error, setError] = useState<string | null>(null);
  const submit = async (value: unknown) => {
    setError(null);
    try {
      const r = await api<{ correct: boolean | null }>(`/api/courses/${courseId}/steps/${stepId}/attempts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ questionId: q.id, answer: value }),
      });
      setResult(r.correct);
      if (q.kind === "short") setShown(true);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const answered = result !== null || shown;
  return (
    <li className={`oa-q${result === true ? " msui-mint" : result === false ? " msui-rose" : ""}`} data-question={q.id}>
      <p className="oa-q-prompt">{q.prompt}</p>
      {q.kind === "mcq" && (
        <fieldset className="oa-q-options" disabled={result !== null}>
          <legend className="oa-visually-hidden">Choose one</legend>
          {order.map((i) => {
            const o = q.options[i] as (typeof q.options)[number];
            const chosen = answer === i;
            const reveal = result !== null && (chosen || o.correct);
            return (
              <label key={o.text} className={`oa-option${chosen ? " oa-option-chosen" : ""}`}>
                <input type="radio" name={q.id} checked={chosen} onChange={() => setAnswer(i)} />
                <span>
                  {o.text}
                  {reveal && (
                    <span className="oa-option-why msui-small">
                      <span className={`msui-dot ${o.correct ? "msui-mint" : "msui-rose"}`} aria-hidden />{" "}
                      {o.correct ? "Right. " : "Not this. "}
                      {o.why}
                    </span>
                  )}
                </span>
              </label>
            );
          })}
          {result === null && (
            <div>
              <Button size="sm" disabled={answer === null} onClick={() => submit(answer)}>
                Check
              </Button>
            </div>
          )}
        </fieldset>
      )}
      {q.kind === "numerical" && (
        <div className="oa-q-num">
          <Input
            type="number"
            inputMode="decimal"
            aria-label="Your answer"
            value={answer === null ? "" : String(answer)}
            disabled={result !== null}
            onChange={(e) => setAnswer(e.target.value === "" ? null : Number(e.target.value))}
          />
          {q.unit && <span className="oa-muted">{q.unit}</span>}
          {result === null && (
            <Button size="sm" disabled={answer === null} onClick={() => submit(answer)}>
              Check
            </Button>
          )}
        </div>
      )}
      {q.kind === "numerical" && result !== null && (
        <p className="oa-q-feedback msui-small">
          <span className={`msui-dot ${result ? "msui-mint" : "msui-rose"}`} aria-hidden />{" "}
          {result ? "Right." : `The answer is ${q.answer}${q.unit ? ` ${q.unit}` : ""}.`} {q.working}
        </p>
      )}
      {q.kind === "short" && (
        <>
          <Textarea
            aria-label="Your answer"
            rows={3}
            value={typeof answer === "string" ? answer : ""}
            onChange={(e) => setAnswer(e.target.value)}
          />
          {!shown && (
            <div>
              <Button
                size="sm"
                disabled={!(typeof answer === "string" && answer.trim())}
                onClick={() => submit(answer)}
              >
                Save and compare
              </Button>
            </div>
          )}
          {shown && (
            <div className="oa-q-feedback msui-small">
              <p>A full answer makes these points:</p>
              <ul>
                {q.rubric.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
              <p className="oa-muted">Model answer: {q.model}</p>
            </div>
          )}
        </>
      )}
      {error && <p className="oa-muted msui-small">{error}</p>}
      {answered && q.at !== undefined && onWatch && (
        <button type="button" className="oa-link-button msui-small" onClick={() => onWatch(q.at as number)}>
          Watch where it's taught, at {fmt(q.at)}
        </button>
      )}
    </li>
  );
}

function Video({ step, start }: { step: Step; start: number | null }) {
  const v = step.video;
  if (!v) {
    return step.noVideo ? (
      <div className="oa-novideo">
        <span className="msui-dot msui-rose" aria-hidden />
        <span>
          No good video for this step. <span className="oa-muted">{step.noVideo}</span>
        </span>
      </div>
    ) : (
      <EmptyState
        size="sm"
        title="No video picked yet"
        description="Approve the roadmap on the course page, and a video is picked for every step."
      />
    );
  }
  const src = `https://www.youtube-nocookie.com/embed/${v.videoId}?rel=0${start !== null ? `&start=${Math.floor(start)}&autoplay=1` : ""}`;
  return (
    <figure className="oa-video">
      <div className="oa-video-frame msui-sky">
        <iframe
          key={src}
          src={src}
          title={v.title}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
        />
      </div>
      <figcaption className="msui-small">
        <span>{v.title}</span>
        <span className="oa-muted">
          {v.channel} · {Math.round(v.durationSec / 60)} min · {v.language} · depth {v.depth} of 5
        </span>
        {v.note && <span className="oa-muted">{v.note}</span>}
      </figcaption>
    </figure>
  );
}

export function StepPage({ courseId, stepId }: { courseId: string; stepId: string }) {
  const { go } = useRouter();
  const { data, error, loading, reload } = useResource<CourseView>(`/api/courses/${courseId}`);
  const [start, setStart] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  // A new step starts its video from the beginning.
  // biome-ignore lint/correctness/useExhaustiveDependencies: stepId is the trigger, not a value read inside
  useEffect(() => setStart(null), [stepId]);
  if (loading && !data)
    return (
      <section className="oa-page" aria-busy="true" aria-label="Loading the step">
        <Skeleton variant="text" width="60%" height={28} />
        <Skeleton variant="rect" height={320} />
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
  const marks = data.marks[step.id];
  const status = data.progress[step.id] ?? "todo";
  const setStatus = async (next: "done" | "todo") => {
    setBusy(true);
    try {
      await api(`/api/courses/${course.id}/steps/${step.id}/progress`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: next }),
      });
      if (next === "done") {
        const after = await api<CourseView>(`/api/courses/${course.id}`);
        const nextStep = after.nextUp[0]?.stepId;
        go(nextStep ? `/courses/${course.id}/steps/${nextStep}` : `/courses/${course.id}`);
      } else reload();
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className="oa-page oa-reading">
      <Link to={`/courses/${course.id}`} className="oa-back msui-small">
        {course.title}
      </Link>
      <header className="oa-head">
        <p className="msui-num oa-muted msui-small">
          {step.id} · {step.minutes} min{status === "done" ? " · done" : ""}
        </p>
        <h1 className="msui-title2">{step.title}</h1>
        <p className="oa-outcome">{step.outcome}</p>
        <div>
          <StressedToggle key={step.id} courseId={course.id} stepId={step.id} initial={!!marks?.stressed} />
        </div>
      </header>

      <Video step={step} start={start} />

      <section className="oa-section oa-notes" aria-label="My notes">
        <SavedText
          key={`${step.id}-notes`}
          courseId={course.id}
          stepId={step.id}
          field="notes"
          label="My notes"
          initial={marks?.notes ?? ""}
          rows={5}
        />
        <SavedText
          key={`${step.id}-hint`}
          courseId={course.id}
          stepId={step.id}
          field="hint"
          label="My professor's hint"
          description="What they said about this topic in class"
          initial={marks?.hint ?? ""}
          rows={2}
        />
      </section>

      {step.questions.length > 0 && (
        <section className="oa-section" aria-labelledby="practice">
          <h2 id="practice" className="msui-title3">
            Practice
          </h2>
          <ol className="oa-questions msui-peach">
            {step.questions.map((q) => (
              <QuestionCard
                key={q.id}
                q={q}
                courseId={course.id}
                stepId={step.id}
                {...(data.answers[q.id] ? { last: data.answers[q.id] } : {})}
                {...(step.video
                  ? {
                      onWatch: (at: number) => {
                        setStart(at);
                        window.scrollTo({ top: 0, behavior: "smooth" });
                      },
                    }
                  : {})}
              />
            ))}
          </ol>
        </section>
      )}

      <div className="oa-done">
        {status === "done" ? (
          <Button variant="secondary" loading={busy} onClick={() => setStatus("todo")}>
            Mark as not done
          </Button>
        ) : (
          <Button
            loading={busy}
            loadingLabel="Saving"
            onClick={() => setStatus("done")}
            startIcon={<span className="msui-dot msui-mint" aria-hidden />}
          >
            Mark done
          </Button>
        )}
      </div>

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
