import { promises as fs } from 'node:fs';

export type EnvMap = Readonly<Record<string, string | undefined>>;

export function parseEnv(text: string): EnvMap {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    out[key] = value;
  }
  return out;
}

export async function loadEnvFile(path: string): Promise<EnvMap> {
  try {
    return { ...parseEnv(await fs.readFile(path, 'utf8')), ...process.env };
  } catch (err: unknown) {
    if (err instanceof Error && Reflect.get(err, 'code') === 'ENOENT') return { ...process.env };
    throw err;
  }
}
