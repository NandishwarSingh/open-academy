import { Alert, Button, Field, Textarea } from "hosanna-ui";
import { useState } from "react";
import { api } from "../api.ts";
import { useRouter } from "../router.tsx";

export function NewCoursePage() {
  const { go } = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [goal, setGoal] = useState("");
  const [setup, setSetup] = useState("");
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = !!file || goal.trim().length > 3;

  const start = async () => {
    setBusy(true);
    setError(null);
    const form = new FormData();
    if (file) form.append("file", file);
    if (goal.trim()) form.append("goal", goal.trim());
    if (setup.trim()) form.append("setup", setup.trim());
    try {
      const { jobId } = await api<{ jobId: string }>("/api/courses", { method: "POST", body: form });
      go(`/builds/${jobId}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const pick = (f: File | null | undefined) => {
    if (!f) return;
    if (f.type !== "application/pdf" && !f.name.toLowerCase().endsWith(".pdf")) {
      setError("That file isn't a PDF");
      return;
    }
    setError(null);
    setFile(f);
  };

  return (
    <section className="oa-page oa-reading">
      <h1 className="msui-title1">New course</h1>
      <p className="oa-muted">Drop in a syllabus, say what you want to learn, or both.</p>

      <label
        className={`oa-drop${over ? " oa-drop-over" : ""}${file ? " oa-drop-full" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          pick(e.dataTransfer.files[0]);
        }}
      >
        <input
          type="file"
          accept="application/pdf,.pdf"
          className="oa-visually-hidden"
          onChange={(e) => pick(e.target.files?.[0])}
        />
        {file ? (
          <span>
            <span className="msui-dot msui-mint" aria-hidden /> {file.name}
          </span>
        ) : (
          <span className="oa-muted">Drop a syllabus PDF here, or click to choose one</span>
        )}
      </label>

      <Field label="What do you want to learn?" optional>
        <Textarea
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          rows={3}
          placeholder="Verilog on my FPGA board, from the first module to a UART project"
        />
      </Field>
      <Field
        label="Your setup"
        description="Facts about your own machine, board or tools. They win over anything a source says."
        optional
      >
        <Textarea value={setup} onChange={(e) => setSetup(e.target.value)} rows={3} />
      </Field>

      {error && <Alert tone="danger">{error}</Alert>}
      <div>
        <Button disabled={!ready || busy} loading={busy} loadingLabel="Starting" onClick={start}>
          Start the course
        </Button>
      </div>
    </section>
  );
}
