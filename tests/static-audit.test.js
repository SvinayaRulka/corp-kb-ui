import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readText = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
const exists = (relativePath) => fs.existsSync(path.join(ROOT, relativePath));

const EXPECTED_JS = [
  'app.js',
  'app-ui.js',
  'app-sync.js',
  'app-notes.js',
  'app-delete.js',
  'app-editor.js',
  'base64.js',
  'github.js',
  'graph.js',
  'inbox.js',
  'markdown.js',
  'search.js',
  'storage.js',
];

function walkFiles(dir, result = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(fullPath, result);
    else result.push(path.relative(ROOT, fullPath).split(path.sep).join('/'));
  }
  return result;
}

test('static: required files and no node_modules/notes/secrets files', () => {
  for (const file of [
    'index.html',
    'styles.css',
    'manifest.json',
    'sw.js',
    '.nojekyll',
    '.gitattributes',
    '.gitignore',
    'README.md',
    'icons/icon.svg',
    'icons/icon-192.png',
    'icons/icon-512.png',
  ]) {
    assert.ok(exists(file), `missing required file ${file}`);
  }
  for (const jsFile of EXPECTED_JS) {
    assert.ok(exists(`js/${jsFile}`), `missing js/${jsFile}`);
  }
  assert.equal(fs.statSync(path.join(ROOT, '.nojekyll')).size, 0);
  assert.ok(readText('.gitattributes').includes('* text=auto eol=lf'));
  const gitignore = readText('.gitignore');
  assert.ok(gitignore.includes('.DS_Store'));
  assert.ok(gitignore.includes('*.log'));
  assert.ok(gitignore.includes('node_modules/'));

  assert.equal(exists('node_modules'), false);
  assert.equal(exists('package-lock.json'), false);
  assert.equal(exists('package.json'), false);
  assert.equal(exists('.env'), false);
  assert.equal(exists('notes'), false);
  assert.equal(exists('inbox'), false);

  const markdownFiles = walkFiles(ROOT).filter((file) => file.endsWith('.md')).sort();
  assert.deepEqual(markdownFiles, ['AGENTS.md', 'CLAUDE.md', 'DESIGN.md', 'README.md']);
});

test('static: index.html CSP is exact and has no inline scripts/styles/handlers', () => {
  const html = readText('index.html');
  const expectedCsp = "default-src 'self'; connect-src https://api.github.com; img-src 'self' data:; style-src 'self'; script-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'";
  const metaMatch = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html);
  assert.ok(metaMatch, 'CSP meta tag missing');
  assert.equal(metaMatch[1], expectedCsp);
  assert.equal((html.match(/http-equiv="Content-Security-Policy"/g) || []).length, 1);
  assert.ok(!/unsafe-inline|unsafe-eval|frame-ancestors/i.test(metaMatch[1]));

  for (const directive of [
    "default-src 'self'",
    'connect-src https://api.github.com',
    "img-src 'self' data:",
    "style-src 'self'",
    "script-src 'self'",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ]) {
    assert.ok(expectedCsp.includes(directive), `missing CSP directive ${directive}`);
  }

  const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.equal(scriptTags.length, 1);
  const attrs = scriptTags[0][1];
  assert.ok(attrs.includes('type="module"'));
  assert.ok(attrs.includes('src="./js/app.js"'));
  assert.equal(scriptTags[0][2].trim(), '');
  assert.ok(!/<style\b/i.test(html));
  assert.ok(!/\sstyle\s*=/i.test(html));
  assert.ok(!/\son[a-z]+\s*=/i.test(html));
  assert.ok(!/javascript:/i.test(html));

  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length, 'duplicate element ids');
  for (const requiredId of [
    'login-screen',
    'login-form',
    'login-token',
    'login-owner',
    'login-repo',
    'login-branch',
    'login-error',
    'login-submit-button',
    'app-screen',
    'network-status',
    'graph-meta',
    'ingest-status',
    'refresh-button',
    'ingest-button',
    'outbox-sync-button',
    'outbox-count',
    'new-note-button',
    'logout-button',
    'list-view',
    'search-panel',
    'search-input',
    'filter-topic',
    'filter-tag',
    'filter-entity',
    'filter-kind',
    'filter-status',
    'sort-select',
    'results-count',
    'clear-filters-button',
    'notes-list',
    'detail-view',
    'note-back-button',
    'note-edit-button',
    'note-title',
    'note-meta',
    'note-body',
    'note-outgoing-list',
    'note-incoming-list',
    'note-graph',
    'editor-view',
    'editor-cancel-button',
    'editor-save-button',
    'editor-path',
    'editor-textarea',
    'editor-status',
    'conflict-panel',
    'conflict-local',
    'conflict-remote',
    'conflict-copy-button',
    'conflict-overwrite-button',
    'conflict-discard-button',
    'capture-dialog',
    'capture-form',
    'capture-text',
    'capture-url',
    'capture-note',
    'capture-source',
    'capture-device',
    'capture-error',
    'capture-cancel-button',
    'capture-submit-button',
    'note-delete-button',
    'delete-dialog',
    'delete-heading',
    'delete-note-info',
    'delete-backlinks-summary',
    'delete-backlinks-list',
    'delete-error',
    'delete-cancel-button',
    'delete-confirm-button',
    'global-error',
    'toast',
  ]) {
    assert.ok(ids.includes(requiredId), `missing element id ${requiredId}`);
  }
});

test('static: manifest is valid and PNG icons have correct dimensions', () => {
  const manifest = JSON.parse(readText('manifest.json'));
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.equal(manifest.display, 'standalone');
  assert.ok(Array.isArray(manifest.icons));
  const icons = new Map(manifest.icons.map((icon) => [icon.src.replace(/^\.\//, ''), icon]));
  for (const iconPath of ['icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png']) {
    assert.ok(icons.has(iconPath), `manifest missing ${iconPath}`);
    assert.ok(exists(iconPath));
  }
  assert.equal(icons.get('icons/icon.svg').sizes, 'any');
  assert.equal(icons.get('icons/icon.svg').type, 'image/svg+xml');
  assert.equal(icons.get('icons/icon-192.png').sizes, '192x192');
  assert.equal(icons.get('icons/icon-192.png').type, 'image/png');
  assert.equal(icons.get('icons/icon-512.png').sizes, '512x512');
  assert.equal(icons.get('icons/icon-512.png').type, 'image/png');

  for (const [iconPath, expectedSize] of [['icons/icon-192.png', 192], ['icons/icon-512.png', 512]]) {
    const buffer = fs.readFileSync(path.join(ROOT, iconPath));
    assert.deepEqual([...buffer.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.equal(buffer.toString('ascii', 12, 16), 'IHDR');
    assert.equal(buffer.readUInt32BE(16), expectedSize);
    assert.equal(buffer.readUInt32BE(20), expectedSize);
    assert.ok(buffer.includes(Buffer.from('IEND')));
  }
});

test('static: service worker caches shell only and never GitHub API', () => {
  const sw = readText('sw.js');
  assert.ok(!/https?:\/\//i.test(sw), 'sw.js must not contain external URLs');
  assert.ok(!/api\.github\.com/i.test(sw), 'sw.js must not reference api.github.com');
  assert.match(sw, /url\.origin\s*!==\s*self\.location\.origin/);
  for (const asset of [
    "'./'",
    "'./index.html'",
    "'./styles.css'",
    "'./manifest.json'",
    "'./icons/icon.svg'",
    "'./icons/icon-192.png'",
    "'./icons/icon-512.png'",
  ]) {
    assert.ok(sw.includes(asset), `sw.js missing shell asset ${asset}`);
  }
  for (const jsFile of EXPECTED_JS) {
    assert.ok(sw.includes(`'./js/${jsFile}'`), `sw.js missing js/${jsFile}`);
  }
  assert.ok(sw.includes("request.method !== 'GET'"));
  assert.ok(sw.includes('SHELL_PATHS'));
  assert.ok(sw.includes("startsWith('corp-kb-ui-')"));
});

test('static: styles support dark/light themes, safe-area and touch targets', () => {
  const css = readText('styles.css');
  assert.ok(!/@import/i.test(css), 'CSS must not import external styles');
  assert.ok(!/https?:\/\//i.test(css), 'CSS must not contain external URLs');
  assert.ok(!/url\s*\(/i.test(css), 'CSS must not load external url() resources');
  assert.ok(css.includes('prefers-color-scheme: dark'));
  assert.ok(css.includes(':root[data-theme="dark"]'));
  assert.ok(css.includes(':root[data-theme="light"]'));
  assert.ok(css.includes('safe-area-inset-top'));
  assert.ok(css.includes('safe-area-inset-bottom'));
  assert.ok(css.includes('[hidden]'));
  assert.ok(css.includes('min-height: 44px'));
  assert.match(css, /\.icon-button\.sidebar-close-button\s*\{[^}]*display:\s*none/);
  const graphCardBlock = /\.global-graph-card\s*\{([^}]*)\}/.exec(css);
  assert.ok(graphCardBlock, 'missing .global-graph-card rule');
  assert.ok(!/position:\s*absolute/.test(graphCardBlock[1]), '.global-graph-card must stay in flex flow');
});

test('static: production JS has no unsafe HTML APIs and only allowed URL origins', () => {
  const allowedUrls = new Set([
    'https://api.github.com',
    'http://www.w3.org/2000/svg',
  ]);
  for (const jsFile of EXPECTED_JS) {
    const source = readText(`js/${jsFile}`);
    assert.ok(!/\b(innerHTML|outerHTML|insertAdjacentHTML)\b/.test(source), `${jsFile} uses unsafe HTML API`);
    assert.ok(!/\bdocument\.write\s*\(/.test(source), `${jsFile} uses document.write`);
    assert.ok(!/\beval\s*\(/.test(source), `${jsFile} uses eval`);
    assert.ok(!/new\s+Function\s*\(/.test(source), `${jsFile} uses Function constructor`);

    const imports = [
      ...source.matchAll(/from\s+['"]([^'"]+)['"]/g),
      ...source.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm),
    ].map((match) => match[1]);
    for (const specifier of imports) {
      assert.ok(specifier.startsWith('./') || specifier.startsWith('../'), `${jsFile} has non-relative import ${specifier}`);
      const resolved = path.resolve(path.dirname(path.join(ROOT, 'js', jsFile)), specifier);
      assert.ok(fs.existsSync(resolved), `${jsFile} imports missing module ${specifier}`);
    }

    const urls = source.match(/https?:\/\/[^\s"'`<>();]+/g) || [];
    for (const url of urls) {
      assert.ok(allowedUrls.has(url), `${jsFile} contains disallowed URL ${url}`);
    }
    if (jsFile !== 'github.js') {
      assert.ok(!source.includes('https://api.github.com'), `${jsFile} must not hardcode GitHub API URL`);
    }
    if (jsFile !== 'graph.js') {
      assert.ok(!source.includes('http://www.w3.org/2000/svg'), `${jsFile} must not hardcode SVG namespace`);
    }
  }

  for (const file of ['index.html', 'manifest.json', 'sw.js', 'styles.css', 'icons/icon.svg']) {
    const source = readText(file);
    const urls = source.match(/https?:\/\/[^\s"'`<>();]+/g) || [];
    for (const url of urls) {
      assert.ok(allowedUrls.has(url), `${file} contains disallowed URL ${url}`);
    }
  }
});

test('static: production files contain no secrets or personal notes', () => {
  const secretPatterns = [
    new RegExp('gh' + 'p_' + '[A-Za-z0-9]{20,}'),
    new RegExp('github_' + 'pat_' + '[A-Za-z0-9_]{20,}'),
    new RegExp('AKIA' + '[0-9A-Z]{16}'),
    new RegExp('BEGIN ' + '(?:RSA |EC |OPENSSH )?PRIVATE KEY'),
  ];
  const files = walkFiles(ROOT);
  for (const file of files) {
    if (file.endsWith('.png')) continue;
    const content = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const pattern of secretPatterns) {
      assert.ok(!pattern.test(content), `possible secret in ${file}`);
    }
  }
  const productionText = [
    'index.html',
    'styles.css',
    'manifest.json',
    'sw.js',
    ...EXPECTED_JS.map((file) => `js/${file}`),
  ].map(readText).join('\n');
  assert.ok(!/SvinayaRulka\/corp-kb\/(?:notes|inbox)\//.test(productionText));
  assert.ok(productionText.includes('corp_kb_config_v1') || readText('js/storage.js').includes('corp_kb_config_v1'));
});
