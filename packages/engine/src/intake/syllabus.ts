/**
 * Reads the structure of a university syllabus from `pdftotext -raw` output:
 * course code and title, objectives, outcomes, modules (number, title, hours,
 * text) and the lab list. Written for VIT's layout, which every syllabus of
 * mine uses; anything it can't place is left out rather than guessed.
 */

export interface SyllabusModule {
  n: number;
  title: string;
  hours: number;
  /** The module's topic text, lines joined. */
  body: string;
  /** False for "Contemporary Issues" (guest lectures), which can't be studied from videos. */
  studyable: boolean;
}

export interface Lab {
  n: number;
  task: string;
  hours: number;
}

export interface Syllabus {
  code: string | null;
  title: string | null;
  credits: { L: number; T: number; P: number; C: number } | null;
  objectives: string[];
  outcomes: string[];
  modules: SyllabusModule[];
  totalHours: number | null;
  labs: Lab[];
}

/** Joins wrapped lines; a word broken with a hyphen at a line end is joined back without a space. */
export function joinLines(lines: string[]): string {
  let out = "";
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (!out) out = line;
    else if (/[A-Za-z]-$/.test(out)) out += line;
    else out += ` ${line}`;
  }
  return out.replace(/\s+/g, " ").trim();
}

const SECTION_END =
  /^(Module:\s*\d+|Total Lecture Hours|Text Book|Reference Book|Indicative Experiments|Mode of Evaluation|Recommended by|List of)/i;
const HOURS = /^(.*?)\s*(\d+)\s*hours?(.*)$/i;

const MARKER = /^\s*(?:\d+[.)]|[●•▪◦*])\s+/;

/**
 * List items between two markers: numbered ("1. "), bulleted ("● "), or one
 * per line when there are no markers, where a line starting in lower case
 * continues the item above. An intro line ending in ":" is dropped.
 */
function listItems(lines: string[]): string[] {
  const kept = lines.filter((l) => l.trim() && !/:\s*$/.test(l));
  const marked = kept.some((l) => MARKER.test(l));
  const items: string[][] = [];
  for (const line of kept) {
    const startsItem = marked
      ? MARKER.test(line)
      : /^\s*[A-Z]/.test(line) && !/[,-]\s*$/.test(items.at(-1)?.at(-1) ?? "");
    if (startsItem || !items.length) items.push([line.replace(MARKER, "")]);
    else items.at(-1)?.push(line);
  }
  return items.map(joinLines).filter(Boolean);
}

/**
 * Some PDFs lose the "ti" ligature in extraction ("op mize", "tes ng").
 * Rejoins "X Y" where X + "ti" + Y is a word, but only in text that shows the
 * problem at least 3 times, so ordinary text is never touched. `words` is a
 * lower-case word list (the system dictionary when there is one).
 */
export function repairLostLigatures(text: string, words: Set<string>): string {
  const normalized = text.normalize("NFKC");
  // A lookahead, so overlapping pairs ("good prac ces") are all tried.
  const pair = /\b([A-Za-z]{1,12}) (?=([a-z]{1,12})\b)/g;
  // Big dictionaries list fragments like "u" and "op" as words, so only the joined word is checked;
  // the threshold below is what keeps ordinary text safe.
  // Many lists hold only base forms, so "complexities" counts if "complexity" is there.
  const known = (w: string) =>
    words.has(w) ||
    words.has(w.replace(/ies$/, "y")) ||
    words.has(w.replace(/e?s$/, "")) ||
    words.has(w.replace(/s$/, ""));
  const fixable = (a: string, b: string) => `${a}ti${b}`.length >= 5 && known(`${a}ti${b}`.toLowerCase());
  let hits = 0;
  for (const m of normalized.matchAll(pair)) if (fixable(m[1] ?? "", m[2] ?? "")) hits++;
  if (hits < 3) return normalized;
  return normalized.replace(pair, (all, a: string, b: string) => (fixable(a, b) ? `${a}ti` : all));
}

export function parseSyllabus(raw: string): Syllabus {
  const lines = raw.replace(/\r/g, "").replace(/\f/g, "\n").split("\n");
  const at = (re: RegExp, from = 0) => lines.findIndex((l, i) => i >= from && re.test(l));

  let code: string | null = null;
  let title: string | null = null;
  let credits: Syllabus["credits"] = null;
  const head = at(/Course Code\s+Course Title/i);
  const headLine = head >= 0 ? lines[head + 1] : undefined;
  // "PAMCA601 Cloud Computing 3 1 0 4"; the credit columns are sometimes missing.
  const hm = headLine?.match(/^\s*([A-Z]{2,}\d{3}[A-Z]?)\s+(.+?)(?:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+))?\s*$/);
  if (hm) {
    code = hm[1] ?? null;
    title = hm[2]?.trim() ?? null;
    if (hm[3] !== undefined) credits = { L: Number(hm[3]), T: Number(hm[4]), P: Number(hm[5]), C: Number(hm[6]) };
  }

  const obj = at(/^\s*Course Objectives/i);
  const out = at(/^\s*Course Outcomes/i);
  const firstModule = at(/^\s*Module:\s*\d+/i);
  const objectives = obj >= 0 && out > obj ? listItems(lines.slice(obj + 1, out)) : [];
  const outcomes = out >= 0 && firstModule > out ? listItems(lines.slice(out + 1, firstModule)) : [];

  const modules: SyllabusModule[] = [];
  for (let i = firstModule; i >= 0 && i < lines.length; ) {
    const m = lines[i]?.match(/^\s*Module:\s*(\d+)\s*(.*)$/i);
    if (!m) break;
    const n = Number(m[1]);
    // The title and hours are on the Module line, or the title wraps onto the lines after it.
    const titleParts: string[] = [];
    let hours = 0;
    const bodyStart: string[] = [];
    let rest = m[2] ?? "";
    let j = i + 1;
    for (;;) {
      const h = rest.match(HOURS);
      if (h) {
        titleParts.push(h[1] ?? "");
        hours = Number(h[2]);
        if (h[3]?.trim()) bodyStart.push(h[3]);
        break;
      }
      titleParts.push(rest);
      if (j >= lines.length || SECTION_END.test(lines[j] ?? "")) break;
      rest = lines[j] ?? "";
      j++;
    }
    let k = j;
    while (k < lines.length && !SECTION_END.test(lines[k] ?? "")) k++;
    const moduleTitle = joinLines(titleParts);
    modules.push({
      n,
      title: moduleTitle,
      hours,
      body: joinLines([...bodyStart, ...lines.slice(j, k)]),
      studyable: !/contemporary issues/i.test(moduleTitle),
    });
    i = k < lines.length && /^\s*Module:\s*\d+/i.test(lines[k] ?? "") ? k : -1;
  }

  const total = raw.match(/Total Lecture Hours:\s*(\d+)/i);
  const labs: Lab[] = [];
  const exp = at(/^\s*Indicative Experiments/i);
  if (exp >= 0) {
    let end = at(/Total Laboratory Hours|^\s*Mode of Evaluation/i, exp + 1);
    if (end < 0) end = lines.length;
    // The last item often has "Total Laboratory Hours" glued on; cut it off.
    const block = lines.slice(exp + 1, end + 1).map((l) => l.replace(/Total Laboratory Hours.*$/i, ""));
    for (const item of listItems(block)) {
      const h = item.match(/^(.*?)\s*(\d+)\s*hours?\s*$/i);
      labs.push({ n: labs.length + 1, task: (h?.[1] ?? item).trim(), hours: h ? Number(h[2]) : 0 });
    }
  }

  return { code, title, credits, objectives, outcomes, modules, totalHours: total ? Number(total[1]) : null, labs };
}
