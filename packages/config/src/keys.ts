import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Every key open-academy may use. Each loads from the environment first, then the key file. */
export const KEY_NAMES = [
  "OPENROUTER_API_KEY",
  "APIFY_TOKEN",
  "APIFY_TOKEN_2",
  "APIFY_TOKEN_3",
  "APIFY_TOKEN_4",
  "ELEVENLABS_API_KEY",
  "ELEVENLABS_API_KEY_2",
] as const;
export type KeyName = (typeof KEY_NAMES)[number];

export const defaultKeyFile = join(homedir(), ".config", "open-academy", "env");

export interface Keys {
  get(name: KeyName): string | undefined;
  /** Names that have a value, never the values. */
  present(): KeyName[];
  /** Replaces every loaded key value in `text` with [redacted]. */
  redact(text: string): string;
  /** Problems worth saying out loud, like a key file other users can read. */
  warnings: string[];
}

function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m?.[1] && m[2] !== undefined) out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

/**
 * Loads keys at runtime: the environment wins, then the key file (outside the
 * repo, mode 600). Nothing here ever prints a value.
 */
export function loadKeys(opts: { env?: NodeJS.ProcessEnv; file?: string } = {}): Keys {
  const env = opts.env ?? process.env;
  const file = opts.file ?? defaultKeyFile;
  const warnings: string[] = [];
  let fromFile: Record<string, string> = {};
  if (existsSync(file)) {
    const mode = statSync(file).mode & 0o777;
    if (mode & 0o077)
      warnings.push(`${file} can be read by other users (mode ${mode.toString(8)}); run chmod 600 on it`);
    fromFile = parseEnvFile(readFileSync(file, "utf8"));
  }
  const values = new Map<KeyName, string>();
  for (const name of KEY_NAMES) {
    const v = env[name] || fromFile[name];
    if (v) values.set(name, v);
  }
  // Longest first, so a key that contains another is replaced whole.
  const secrets = [...new Set(values.values())].filter((v) => v.length >= 8).sort((a, b) => b.length - a.length);
  return {
    get: (name) => values.get(name),
    present: () => [...values.keys()],
    redact: (text) => secrets.reduce((t, s) => t.split(s).join("[redacted]"), text),
    warnings,
  };
}

/**
 * The environment for a Claude Code agent: this process's, minus every key
 * open-academy holds and the Anthropic ones, so an agent with a shell can't
 * read them and the run stays on my Claude login.
 */
export function agentEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const name of [...KEY_NAMES, "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]) delete out[name];
  return out;
}
