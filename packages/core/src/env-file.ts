// No imports: the key commands load this file on its own to start fast.

export interface EnvEntry {
  key: string;
  /** Text after "=", trimmed, quotes included. */
  raw: string;
  /** First and last line (inclusive) in the file; quoted values can span several. */
  start: number;
  end: number;
}

const splitLines = (content: string): string[] => content.split(/\r?\n/);

function closesQuote(text: string, quote: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\' && quote === '"') i++;
    else if (text[i] === quote) return true;
  }
  return false;
}

export function parseEnvEntries(content: string): EnvEntry[] {
  const lines = splitLines(content);
  const entries: EnvEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const eq = line.indexOf('=');
    if (eq === -1 || line.trim().startsWith('#')) continue;
    const key = line.slice(0, eq).trim().replace(/^export\s+/, '');
    if (!key) continue;
    let raw = line.slice(eq + 1).trim();
    let end = i;
    const quote = raw[0];
    if ((quote === '"' || quote === "'" || quote === '`') && !closesQuote(raw.slice(1), quote)) {
      let text = raw;
      for (let j = i + 1; j < lines.length; j++) {
        text += '\n' + lines[j];
        if (closesQuote(lines[j], quote)) {
          raw = text.trim();
          end = j;
          break;
        }
      }
    }
    entries.push({ key, raw, start: i, end });
    i = end;
  }
  return entries;
}

export function parseEnvKvs(content: string): Map<string, string> {
  return new Map(parseEnvEntries(content).map(e => [e.key, e.raw]));
}

export type Side = 'local' | 'incoming';

/**
 * Adds incoming keys to the local file, keeping its comments and order.
 * Keys that differ are listed in `conflicts`; `choose` picks a side (local when absent).
 */
export function reconcileEnvFiles(
  localContent: string,
  incomingContent: string,
  choose: (key: string) => Side | undefined = () => 'local'
): { merged: string; conflicts: string[] } {
  const eol = localContent.includes('\r\n') ? '\r\n' : '\n';
  const lines = splitLines(localContent);
  const incomingLines = splitLines(incomingContent);
  const local = new Map(parseEnvEntries(localContent).map(e => [e.key, e]));
  const conflicts: string[] = [];
  const replace = new Map<number, { end: number; text: string[] }>();
  const added: string[] = [];

  for (const inc of new Map(parseEnvEntries(incomingContent).map(e => [e.key, e])).values()) {
    const text = incomingLines.slice(inc.start, inc.end + 1);
    const mine = local.get(inc.key);
    if (!mine) {
      let from = inc.start;
      while (from > 0 && incomingLines[from - 1].trim().startsWith('#')) from--;
      added.push(...incomingLines.slice(from, inc.start), ...text);
    } else if (mine.raw !== inc.raw) {
      conflicts.push(inc.key);
      if (choose(inc.key) === 'incoming') replace.set(mine.start, { end: mine.end, text });
    }
  }

  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const change = replace.get(i);
    if (change) {
      out.push(...change.text);
      i = change.end;
    } else {
      out.push(lines[i]);
    }
  }
  if (added.length > 0) {
    if (out[out.length - 1] === '') out.pop();
    out.push(...added, '');
  }
  return { merged: out.join(eol), conflicts };
}
