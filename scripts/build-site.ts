import { spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { dirname, join, posix, relative, resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');
const dist = join(root, 'dist');
const docsRoot = join(root, 'docs');

function run(command: string, args: readonly string[]): void {
  const result = spawnSync(command, [...args], { cwd: root, stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function walk(directory: string, prefix = ''): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory).sort()) {
    const target = join(directory, entry);
    if (statSync(target).isDirectory()) files.push(...walk(target, `${prefix}${entry}/`));
    else files.push(`${prefix}${entry}`);
  }
  return files;
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replaceAll('"', '&quot;');
}

function slug(text: string): string {
  return text.toLowerCase()
    .replace(/`([^`]*)`/g, '$1')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
}

function outputFor(sourceRel: string): string {
  if (sourceRel === 'tests/fixtures/raw/README.md') return 'docs/raw/README/index.html';
  return sourceRel.endsWith('.md') ? `${sourceRel.slice(0, -3)}/index.html` : sourceRel;
}

function relativeUrl(fromOutput: string, toOutput: string): string {
  let url = posix.relative(posix.dirname(fromOutput), toOutput);
  if (!url.startsWith('.')) url = `./${url}`;
  return url.endsWith('/index.html') ? url.slice(0, -'index.html'.length) : url;
}

function renderMarkdown(sourceRel: string, markdown: string): { title: string; html: string } {
  const currentOutput = outputFor(sourceRel);
  const rewrite = (raw: string): string => {
    if (!raw || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(raw)) return raw;
    const hashIndex = raw.indexOf('#');
    const pathPart = hashIndex < 0 ? raw : raw.slice(0, hashIndex);
    const hash = hashIndex < 0 ? '' : raw.slice(hashIndex);
    if (!pathPart) return raw;
    const targetRel = posix.normalize(posix.join(posix.dirname(sourceRel), pathPart));
    if ((!targetRel.startsWith('docs/') && targetRel !== 'tests/fixtures/raw/README.md') ||
        !existsSync(join(root, targetRel))) return raw;
    return `${relativeUrl(currentOutput, outputFor(targetRel))}${hash}`;
  };
  const inline = (text: string): string => text.split(/(`[^`]+`)/g).map((part) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
    }
    let out = escapeHtml(part);
    out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_match, label: string, url: string) =>
      `<a href="${escapeAttr(rewrite(url))}">${label}</a>`);
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    return out;
  }).join('');

  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let title = sourceRel;
  let index = 0;
  const list = (ordered: boolean): void => {
    const items: string[] = [];
    const pattern = ordered ? /^\s*\d+[.)]\s+(.*)$/ : /^\s*[-*+]\s+(.*)$/;
    while (index < lines.length) {
      const match = pattern.exec(lines[index]!);
      if (!match) break;
      items.push(`<li>${inline(match[1]!.trim())}</li>`);
      index++;
    }
    out.push(`<${ordered ? 'ol' : 'ul'}>${items.join('')}</${ordered ? 'ol' : 'ul'}>`);
  };

  while (index < lines.length) {
    const line = lines[index]!;
    if (line.startsWith('```')) {
      const language = line.slice(3).trim();
      const code: string[] = [];
      index++;
      while (index < lines.length && !lines[index]!.startsWith('```')) {
        code.push(lines[index]!);
        index++;
      }
      index++;
      out.push(`<pre><code${language ? ` class="language-${escapeAttr(language)}"` : ''}>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      const text = heading[2]!.trim();
      if (level === 1) title = text;
      out.push(`<h${level} id="${slug(text)}">${inline(text)}</h${level}>`);
      index++;
      continue;
    }
    if (/^(?:---|\*\*\*|___)\s*$/.test(line)) {
      out.push('<hr />');
      index++;
      continue;
    }
    if (line.startsWith('|') && index + 1 < lines.length &&
        /^\s*\|?\s*:?-{2,}/.test(lines[index + 1]!)) {
      const cells = (row: string): string[] => row.trim().replace(/^\|/, '').replace(/\|$/, '')
        .split('|').map((cell) => cell.trim());
      const head = cells(line);
      index += 2;
      const rows: string[] = [];
      while (index < lines.length && lines[index]!.trim().startsWith('|')) {
        rows.push(`<tr>${cells(lines[index]!).map((cell) => `<td>${inline(cell)}</td>`).join('')}</tr>`);
        index++;
      }
      out.push(`<table><thead><tr>${head.map((cell) => `<th>${inline(cell)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>`);
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      // Callout/warning list items separated by blank lines stay individual lists.
      list(false);
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      list(true);
      continue;
    }
    if (line.startsWith('>')) {
      const quote: string[] = [];
      while (index < lines.length && lines[index]!.startsWith('>')) {
        quote.push(lines[index]!.replace(/^>\s?/, ''));
        index++;
      }
      out.push(`<blockquote><p>${inline(quote.join(' '))}</p></blockquote>`);
      continue;
    }
    if (!line.trim()) {
      index++;
      continue;
    }
    const paragraph: string[] = [];
    while (index < lines.length) {
      const current = lines[index]!;
      if (!current.trim() || current.startsWith('```') || /^#{1,6}\s+/.test(current) ||
          current.startsWith('>') || /^(?:---|\*\*\*|___)\s*$/.test(current) ||
          /^\s*(?:[-*+]|\d+[.)])\s+/.test(current) || current.startsWith('|')) break;
      paragraph.push(current.trim());
      index++;
    }
    out.push(`<p>${inline(paragraph.join(' '))}</p>`);
  }
  return { title, html: out.join('\n') };
}

// Build the two browser examples into nested static directories.
if (existsSync(dist)) rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
run('bunx', ['vite', 'build', '--config', 'example/dapp/vite.config.ts', '--outDir', '../../dist/dapp', '--emptyOutDir']);
run('bunx', ['vite', 'build', '--config', 'example/wallet/vite.config.ts', '--outDir', '../../dist/wallet', '--emptyOutDir']);

// Static home page and shared assets.
cpSync(join(root, 'site', 'index.html'), join(dist, 'index.html'));
cpSync(join(root, 'site', 'site.css'), join(dist, 'site.css'));
cpSync(join(root, 'site', 'icon.svg'), join(dist, 'icon.svg'));
cpSync(join(root, 'example', 'dapp', 'public', 'fonts'), join(dist, 'fonts'), { recursive: true });
writeFileSync(join(dist, '.nojekyll'), '');
writeFileSync(join(dist, '_redirects'), [
  '/dapp/* /dapp/index.html 200',
  '/wallet/* /wallet/index.html 200',
  '/* /404.html 404',
  '',
].join('\n'));
writeFileSync(join(dist, '404.html'), `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Redirecting — Dapp Connect</title>
    <style>html,body{margin:0;background:#E8E0CC;color:#1A1A1A;font:14px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh}</style>
    <script>
      (function () {
        var path = location.pathname;
        var match = path.match(/^(.*\\/(dapp|wallet))\\/([^/?#]+)\\/?$/);
        if (match) {
          location.replace(match[1] + '/?p=' + encodeURIComponent(match[3]));
          return;
        }
      })();
    </script>
  </head>
  <body>
    <main style="text-align:center;padding:24px">
      <h1 style="margin:0 0 8px">Page not found</h1>
      <p style="margin:0 0 14px">Return to <a href="./">Dapp Connect home</a>, <a href="./dapp/">Dapp</a>, or <a href="./wallet/">Wallet</a>.</p>
    </main>
  </body>
</html>
`);

function renderPage(sourceRel: string): void {
  const rendered = renderMarkdown(sourceRel, readFileSync(join(root, sourceRel), 'utf8'));
  const targetRel = outputFor(sourceRel);
  const target = join(dist, targetRel);
  mkdirSync(dirname(target), { recursive: true });
  const assetRoot = relative(dirname(target), dist).split('\\').join('/') || '.';
  const sourceUrl = `https://github.com/0xc0de4c0ffee/dapp-connect/blob/main/${sourceRel}`;
  const page = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(rendered.title)} — Dapp Connect</title>
    <link rel="icon" type="image/svg+xml" href="${assetRoot}/icon.svg" />
    <link rel="preload" as="font" type="font/woff2" href="${assetRoot}/fonts/schibsted-grotesk-latin.woff2" crossorigin />
    <link rel="preload" as="font" type="font/woff2" href="${assetRoot}/fonts/instrument-serif-400-latin.woff2" crossorigin />
    <link rel="preload" as="font" type="font/woff2" href="${assetRoot}/fonts/instrument-serif-400i-latin.woff2" crossorigin />
    <link rel="preload" as="font" type="font/woff2" href="${assetRoot}/fonts/ibm-plex-mono-400-latin.woff2" crossorigin />
    <style>html{background:#E8E0CC;color:#1A1A1A}body{margin:0;background:#E8E0CC;color:#1A1A1A}</style>
    <link rel="stylesheet" href="${assetRoot}/site.css" />
  </head>
  <body>
    <header class="site-header">
      <a class="brand" href="${assetRoot}/"><img src="${assetRoot}/icon.svg" alt="" width="30" height="30" /><span>Dapp Connect</span></a>
      <nav aria-label="Primary">
        <a href="${assetRoot}/dapp/" target="_blank" rel="noopener noreferrer">Dapp</a>
        <a href="${assetRoot}/wallet/" target="_blank" rel="noopener noreferrer">Wallet</a>
        <a href="${assetRoot}/docs/DAPP-CONNECT/">Spec</a>
        <a href="https://github.com/0xc0de4c0ffee/dapp-connect">GitHub</a>
      </nav>
    </header>
    <main class="doc-body">
      <a class="doc-back" href="${assetRoot}/">← Home &amp; docs</a>
      ${rendered.html}
      <p><a href="${sourceUrl}">Source on GitHub</a></p>
    </main>
  </body>
</html>
`;
  writeFileSync(target, page);
}

// Render every markdown document into static HTML.
for (const file of walk(docsRoot)) {
  if (file.endsWith('.md')) renderPage(`docs/${file}`);
}
renderPage('tests/fixtures/raw/README.md');

console.log(`site built: ${relative(root, dist)}/ (home, docs, /dapp, /wallet)`);
