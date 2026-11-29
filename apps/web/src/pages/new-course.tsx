import { Alert, Button, Field, Textarea } from "hosanna-ui";
import { useState } from "react";

/** Laid out in K1; making the course is wired up in K2. */
export function NewCoursePage() {
  const [file, setFile] = useState<File | null>(null);
  const [goal, setGoal] = useState("");
  const [setup, setSetup] = useState("");
  const [over, setOver] = useState(false);
  const ready = !!file || goal.trim().length > 3;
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
          const f = e.dataTransfer.files[0];
          if (f?.type === "application/pdf") setFile(f);
        }}
      >
        <input
          type="file"
          accept="application/pdf"
          className="oa-visually-hidden"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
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

      <Alert tone="info">Building the course from here comes in the next step (K2).</Alert>
      <div>
        <Button disabled={!ready}>Start the course</Button>
      </div>
    </section>
  );
}
