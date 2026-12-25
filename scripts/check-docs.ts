/**
 * Documentation checks: ERC structure, Markdown tables/fences, headings,
 * local links and anchors, and Mermaid syntax when `mermaid` is installed.
 *
 * Run: bun run check:docs
 * Mermaid parsing: bun add -d mermaid (skipped when unavailable).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '..');
const DOCS = join(ROOT, 'docs');

const ERC_FRONTMATTER = [
  'title', 'description', 'author', 'discussions-to', 'status', 'type',
  'category', 'created', 'requires',
];
const ERC_SECTIONS = [
  'Abstract', 'Motivation', 'Specification', 'Rationale',
  'Backwards Compatibility', 'Security Considerations', 'Copyright',
];
const AWKWARD_WORDING = /\b(?:legacy|fallback|demo|LOL|actually|obviously|garbage|sensible|deliberately|hand-rolled)\b/i;

type Problem = { file: string; line: number; message: string };
const problems: Problem[] = [];
const fail = (file: string, line: number, message: string) => problems.push({ file, line, message });

function markdownFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return markdownFiles(path);
    return path.endsWith('.md') ? [path] : [];
  });
}

const files = [
  ...markdownFiles(DOCS),
  ...['README.md', 'AGENTS.md'].map((name) => join(ROOT, name)),
];

/** Count table cells, ignoring escaped pipes and pipes inside code spans. */
function cellCount(line: string): number {
  let cells = 1;
  let codeFence = 0; // backtick run length that opened the current code span
  let escapes = 0;
  for (let index = 0; index < line.length; index++) {
    const char = line[index]!;
    if (char === '\\') { escapes++; continue; }
    if (char === '`' && escapes % 2 === 0) {
      let run = 1;
      while (line[index + run] === '`') run++;
      if (codeFence === 0) codeFence = run;
      else if (run === codeFence) codeFence = 0;
      index += run - 1;
    } else if (char === '|' && escapes % 2 === 0 && codeFence === 0) cells++;
    escapes = 0;
  }
  return cells;
}

function slugHeadings(text: string): string[] {
  const seen = new Map<string, number>();
  return [...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map((match) => {
    let heading = match[1]!
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]+>/g, '')
      .toLowerCase()
      .replace(/[^\w\- ]/g, '')
      .trim()
      .replace(/\s+/g, '-');
    const count = seen.get(heading) ?? 0;
    seen.set(heading, count + 1);
    if (count) heading += `-${count}`;
    return heading;
  });
}

function checkFrontmatter(file: string, text: string): void {
  const name = relative(ROOT, file);
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  // Front matter is optional. Any document that declares it is validated, and
  // documents that declare `category: ERC` must follow EIP-1 structure, so a
  // new draft is checked without editing a file list here.
  if (!match) return;
  const keys = new Map<string, string>();
  for (const line of match[1]!.split('\n')) {
    const pair = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (pair) keys.set(pair[1]!, pair[2]!.trim());
  }
  // An unquoted scalar containing ": " is parsed as a nested mapping by YAML
  // readers, so the front matter fails to load even though the file looks fine.
  for (const [key, value] of keys) {
    if (!/^["'].*["']$/.test(value) && /:(\s|$)/.test(value)) {
      fail(name, 1, `front matter "${key}" must be quoted: unquoted value contains ": "`);
    }
  }
  const yaml = (globalThis as { Bun?: { YAML?: { parse(value: string): unknown } } }).Bun?.YAML;
  if (yaml) {
    try {
      const parsed = yaml.parse(match[1]!) as Record<string, unknown> | null;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        fail(name, 1, 'front matter must be a YAML mapping');
        return;
      }
      for (const [key, value] of Object.entries(parsed)) {
        if (value !== null && typeof value === 'object') {
          fail(name, 1, `front matter "${key}" must be a scalar, not a nested mapping`);
        }
        keys.set(key, String(value ?? ''));
      }
    } catch (error) {
      fail(name, 1, `invalid YAML front matter: ${String((error as Error).message).split('\n')[0]}`);
      return;
    }
  }
  if (keys.get('category') !== 'ERC') return;
  for (const key of ERC_FRONTMATTER) {
    if (!keys.get(key)) fail(name, 1, `ERC front matter is missing "${key}"`);
  }
  if (keys.get('type') !== 'Standards Track') fail(name, 1, 'ERC type must be Standards Track');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(keys.get('created') ?? '')) fail(name, 1, 'created must be YYYY-MM-DD');
  const sections = new Set([...text.matchAll(/^##\s+(.+)$/gm)].map((m) => m[1]!.trim()));
  for (const section of ERC_SECTIONS) {
    if (!sections.has(section)) fail(name, 1, `missing required section "## ${section}"`);
  }
  if ([...sections].some((section) => /table of contents/i.test(section))) {
    fail(name, 1, 'ERC bodies do not carry a table of contents (the EIP site generates one)');
  }
}

function checkStructure(file: string, text: string): void {
  const name = relative(ROOT, file);
  const lines = text.split('\n');
  let fence: { char: string; length: number; line: number; language: string; body: string[] } | undefined;
  let table: { line: number; cells: number; header: boolean } | undefined;
  let previousHeading = 0;

  lines.forEach((line, index) => {
    const lineNo = index + 1;
    const fenceMatch = /^(\s*)(`{3,}|~{3,})\s*([^`\s]*)/.exec(line);

    if (fence) {
      const closing = new RegExp(`^\\s*${fence.char}{${fence.length},}\\s*$`);
      if (closing.test(line)) {
        if (!fence.language) fail(name, fence.line, 'fenced code block has no language tag');
        fence = undefined;
      } else {
        fence.body.push(line);
      }
      return;
    }
    if (fenceMatch) {
      fence = {
        char: fenceMatch[2]![0]!, length: fenceMatch[2]!.length,
        line: lineNo, language: fenceMatch[3] ?? '', body: [],
      };
      return;
    }

    const heading = /^(#{1,6})\s+/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      if (previousHeading && level > previousHeading + 1) {
        fail(name, lineNo, `heading level jumps from H${previousHeading} to H${level}`);
      }
      previousHeading = level;
      table = undefined;
      return;
    }

    if (/^\s*\|/.test(line)) {
      const cells = cellCount(line);
      if (!table) {
        table = { line: lineNo, cells, header: true };
      } else if (table.header) {
        if (!/^\s*\|[\s:|-]+\|?\s*$/.test(line)) fail(name, lineNo, 'table header has no delimiter row');
        if (cells !== table.cells) fail(name, lineNo, `table delimiter has ${cells - 1} cells, header has ${table.cells - 1}`);
        table.header = false;
      } else if (cells !== table.cells) {
        fail(name, lineNo, `table row has ${cells - 1} cells, header has ${table.cells - 1}`);
      }
      return;
    }
    table = undefined;
  });

  if (fence) fail(name, fence.line, 'unclosed fenced code block');
}

function checkWording(file: string, text: string): void {
  const name = relative(ROOT, file);
  text.split('\n').forEach((line, index) => {
    const match = AWKWARD_WORDING.exec(line);
    if (match) fail(name, index + 1, `awkward wording "${match[0]}" in documentation`);
  });
}

function checkLinks(file: string, text: string): void {
  const name = relative(ROOT, file);
  for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    const target = match[1]!;
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) continue;
    const [path, anchor] = target.split('#');
    const resolved = resolve(dirname(file), path || '.');
    if (path === undefined || path === '') continue;
    let exists = true;
    try {
      statSync(resolved);
    } catch {
      exists = false;
    }
    if (!exists) { fail(name, 0, `broken link: ${target}`); continue; }
    if (anchor && resolved.endsWith('.md')) {
      const slugs = slugHeadings(readFileSync(resolved, 'utf8'));
      if (!slugs.includes(anchor)) fail(name, 0, `broken anchor: ${target}`);
    }
  }
}

for (const file of files) {
  const text = readFileSync(file, 'utf8');
  checkFrontmatter(file, text);
  checkStructure(file, text);
  checkWording(file, text);
  checkLinks(file, text);
}

// Mermaid is optional; without it the structural checks still run.
let mermaid: { parse(text: string): Promise<unknown> } | undefined;
try {
  const shim = () => new Proxy(() => shim(), {
    get: (_target, key) => (key === 'style' ? {} : key === 'classList'
      ? { add() {}, remove() {}, contains: () => false }
      : shim()),
    set: () => true,
  });
  const globals = globalThis as Record<string, unknown>;
  globals.window = globalThis;
  globals.navigator = { userAgent: 'node' };
  globals.document = {
    createElement: shim, createElementNS: shim, querySelector: () => null,
    querySelectorAll: () => [], getElementById: () => null, body: shim(),
    addEventListener() {}, removeEventListener() {}, documentElement: shim(),
  };
  globals.DOMParser = class { parseFromString() { return shim(); } };
  globals.XMLSerializer = class { serializeToString() { return ''; } };
  globals.Element = class {};
  globals.HTMLElement = class {};
  globals.SVGElement = class {};
  globals.MutationObserver = class { observe() {} disconnect() {} };
  ({ default: mermaid } = await import('mermaid'));
} catch {
  mermaid = undefined;
}

const mermaidBlocks: Array<{ file: string; text: string; line: number }> = [];
for (const file of files) {
  const name = relative(ROOT, file);
  const text = readFileSync(file, 'utf8');
  for (const match of text.matchAll(/```mermaid\n([\s\S]*?)```/g)) {
    mermaidBlocks.push({ file: name, text: match[1]!.trim(), line: 0 });
  }
}
if (mermaid) {
  for (const block of mermaidBlocks) {
    try {
      await mermaid.parse(block.text);
    } catch (error) {
      const message = String((error as Error)?.message ?? error).split('\n')[0];
      fail(block.file, block.line, `mermaid parse error: ${message}`);
    }
  }
}

if (problems.length) {
  for (const problem of problems) {
    console.error(`${problem.file}:${problem.line}  ${problem.message}`);
  }
  console.error(`\n${problems.length} documentation problem(s) in ${files.length} files.`);
  process.exit(1);
}
console.log(
  `docs ok: ${files.length} files, ${mermaidBlocks.length} mermaid block(s)` +
  `${mermaid ? '' : ' (mermaid not installed, syntax skipped)'}`,
);
