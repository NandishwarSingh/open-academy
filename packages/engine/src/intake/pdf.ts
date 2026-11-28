import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { repairLostLigatures } from "./syllabus.ts";

let dictionary: Set<string> | null | undefined;
function words(): Set<string> | null {
  if (dictionary === undefined) {
    const file = "/usr/share/dict/words";
    dictionary = existsSync(file)
      ? new Set(
          readFileSync(file, "utf8")
            .split("\n")
            .map((w) => w.toLowerCase()),
        )
      : null;
  }
  return dictionary;
}

/** A PDF's text in reading order, via poppler's pdftotext, with lost ligatures repaired. */
export function pdfText(file: string): string {
  let raw: string;
  try {
    raw = execFileSync("pdftotext", ["-raw", "-enc", "UTF-8", file, "-"], { encoding: "utf8", maxBuffer: 64 << 20 });
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    if (err.code === "ENOENT")
      throw new Error("pdftotext isn't installed (it comes with poppler: brew install poppler)");
    throw new Error(`couldn't read ${file}: ${err.message}`);
  }
  const dict = words();
  return dict ? repairLostLigatures(raw, dict) : raw.normalize("NFKC");
}
