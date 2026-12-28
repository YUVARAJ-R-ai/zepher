import fs from 'fs';
import path from 'path';

/** True for a plain file or folder name, false for anything that could lead to another folder. */
export const isSafeName = (name: string): boolean => !/[/\\\0]/.test(name) && !/^[.\s]*$/.test(name);

/**
 * Creates `<name><ext>` and returns the name. A taken name gets _2, _3 and so on, so nothing is ever replaced;
 * a file that already holds exactly this content is used as it is. Names found in `alsoTaken` folders count as taken.
 */
export function writeNewFile(dir: string, name: string, ext: string, content: (name: string) => string, alsoTaken: string[] = []): string {
  fs.mkdirSync(dir, { recursive: true });
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${name}_${n}`; // "_" sorts after ".", so the newest stays last.
    if (alsoTaken.some(d => fs.existsSync(path.join(d, candidate + ext)))) continue;
    const file = path.join(dir, candidate + ext);
    try {
      fs.writeFileSync(file, content(candidate), { flag: 'wx' });
      return candidate;
    } catch (err: any) {
      if (err.code !== 'EEXIST') throw err;
      if (fs.readFileSync(file, 'utf-8') === content(candidate)) return candidate;
    }
  }
}
