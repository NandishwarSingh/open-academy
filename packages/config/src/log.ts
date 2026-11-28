import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type Logger = (event: string, fields?: Record<string, unknown>) => void;

/**
 * JSON-lines logger. Every line goes through `redact` before it's written,
 * so a key that ends up in an error message never reaches the log.
 */
export function createLogger(opts: { file?: string; stdout?: boolean; redact: (text: string) => string }): Logger {
  if (opts.file) mkdirSync(dirname(opts.file), { recursive: true });
  return (event, fields = {}) => {
    const line = opts.redact(JSON.stringify({ at: new Date().toISOString(), event, ...fields }));
    if (opts.file) appendFileSync(opts.file, `${line}\n`);
    if (opts.stdout ?? !opts.file) console.log(line);
  };
}
