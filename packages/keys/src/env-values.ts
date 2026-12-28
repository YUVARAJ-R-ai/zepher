import { parseEnvEntries } from '@zepher/core/dist/env-file.js';

export interface EnvValues {
  values: Map<string, string>;
  empty: string[];
  /** Tools read these differently (a # inside, or ${OTHER}), so a person should check them. */
  unclear: string[];
}

/** Reads values the way dotenv does: quotes removed, \n turned into line breaks inside double quotes. */
export function readEnvValues(content: string): EnvValues {
  const out: EnvValues = { values: new Map(), empty: [], unclear: [] };
  for (const { key, raw } of new Map(parseEnvEntries(content).map(e => [e.key, e])).values()) {
    const quoted = /^(["'`])((?:\\[\s\S]|(?!\1)[^\\])*)\1/.exec(raw);
    let value: string;
    if (quoted) {
      value = quoted[1] === '"' ? quoted[2].replace(/\\([nr"\\])/g, (_m, c: string) => ({ n: '\n', r: '\r' })[c] ?? c) : quoted[2];
    } else {
      value = raw.replace(/(^|\s)#.*$/, '').trim();
      if (value.includes('#')) out.unclear.push(key);
    }
    if (quoted?.[1] !== "'" && /\$\{?[A-Za-z_]/.test(value) && !out.unclear.includes(key)) out.unclear.push(key);
    if (value) out.values.set(key, value);
    else out.empty.push(key);
  }
  return out;
}
