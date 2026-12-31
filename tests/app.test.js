import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createDomEnvironment, fireEvent, fireWindowEvent } from './dom-shim.js';
import { CONFIG_STORAGE_KEY, KbStorage } from '../js/storage.js';

const INDEX_HTML = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const TEST_TOKEN = 'test-pat-token-not-a-secret';
let importCounter = 0;

function testConfig() {
  return {
    owner: 'SvinayaRulka',
    repo: 'corp-kb',
    branch: 'main',
    token: TEST_TOKEN,
  };
}

function sampleGraph() {
  return {
    schema_version: 1,
    generated_at: '2026-12-30T09:00:00Z',
    nodes: [
      {
        id: 'alpha',
        title: 'Alpha Tariffs',
        path: 'notes/alpha.md',
        topic: 'ai-it',
        kind: 'idea',
        status: 'processed',
        tags: ['work', 'ai'],
        entities: ['github'],
        summary: 'тарифы связь',
        created: '2026-12-30T09:00:00Z',
      },
      {
        id: 'beta',
        title: 'Beta Home',
        path: 'notes/beta.md',
        topic: 'home',
        kind: 'howto',
        status: 'pending_ai',
        tags: ['home'],
        entities: ['bank'],
        summary: 'дом и финансы',
        created: '2026-12-29T09:00:00Z',
      },
      {
        id: 'gamma',
        title: 'Gamma Ref',
        path: 'notes/gamma.md',
        topic: 'finance',
        kind: 'ref',
        status: 'processed',
        tags: ['money'],
        entities: ['bank'],
        summary: 'финансы',
        created: '2026-12-28T09:00:00Z',
      },
    ],
    edges: [
      { from: 'alpha', to: 'beta', type: 'related', why: 'см. beta' },
      { from: 'alpha', to: 'gamma', type: 'manual', why: 'ручная связь' },
    ],
    backlinks: { alpha: ['beta'] },
  };
}

function sampleNotes() {
  return {
    'notes/alpha.md': {
      sha: 'note-sha-1',
      content: '# Alpha Tariffs\n\nOriginal text with [[beta|Beta link]] and [[gamma]].\n',
    },
    'notes/beta.md': {
      sha: 'beta-sha-1',
      content: '# Beta Home\n\nBack to [[alpha]] and note.\n',
    },
    'notes/gamma.md': {
      sha: 'gamma-sha-1',
      content: '# Gamma Ref\n\nGamma content.\n',
    },
  };
}

function jsonResponse(status, body, headers = {}) {
  const text = body === undefined ? '' : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get(name) { return headers[String(name).toLowerCase()] ?? null; } },
    async text() {
      return text;
    },
  };
}

function hangUntilAborted(init, state) {
  const signal = init?.signal || null;
  if (state) state.hungSignal = signal;
  return new Promise((resolve, reject) => {
    if (!signal) {
      reject(new Error('hangUntilAborted requires AbortSignal'));
      return;
    }
    const rejectWith = () => reject(signal.reason || new DOMException('The operation was aborted', 'AbortError'));
    if (signal.aborted) {
      rejectWith();
      return;
    }
    signal.addEventListener('abort', rejectWith, { once: true });
  });
}

function createMockGithub(options = {}) {
  const state = {
    graph: structuredClone(options.graph || sampleGraph()),
    graphSha: options.graphSha || 'graph-sha-1',
    graphEtag: options.graphEtag || null,
    notes: new Map(
      Object.entries(options.notes || sampleNotes()).map(([path, note]) => [
        path,
        { sha: note.sha, content: note.content },
      ]),
    ),
    inbox: new Map(),
    runs: Array.isArray(options.runs) ? options.runs : [],
    requests: [],
    onDispatch: options.onDispatch || null,
    onRuns: options.onRuns || null,
    fail: null,
    dispatched: false,
    hungSignal: null,
    nextInboxSha: 1,
    nextNoteSha: 10,
  };

  const fetchImpl = async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    const parsedUrl = new URL(String(url));
    const pathname = parsedUrl.pathname;
    const request = {
      url: String(url),
      pathname,
      search: parsedUrl.search,
      path: pathname + parsedUrl.search,
      method,
      headers: init.headers || {},
      body: init.body,
      signal: init.signal || null,
    };
    state.requests.push(request);
    if (state.fail) {
      const failure = await state.fail({ ...request, init, state });
      if (failure) return failure;
    }

    if (method === 'GET' && pathname.endsWith('/contents/graph.json')) {
      if (state.graphEtag && init.headers?.['If-None-Match'] === state.graphEtag) {
        return jsonResponse(304, undefined, { etag: state.graphEtag });
      }
      const content = JSON.stringify(state.graph);
      return jsonResponse(200, {
        sha: state.graphSha,
        path: 'graph.json',
        size: Buffer.byteLength(content, 'utf8'),
        encoding: 'base64',
        content: Buffer.from(content, 'utf8').toString('base64'),
      }, state.graphEtag ? { etag: state.graphEtag } : {});
    }

    const contentsMatch = /^\/repos\/[^/]+\/[^/]+\/contents\/(.+)$/.exec(pathname);
    if (contentsMatch) {
      const filePath = decodeURIComponent(contentsMatch[1]);
      if (filePath.startsWith('inbox/')) {
        const filename = filePath.slice('inbox/'.length);
        if (method === 'PUT') {
          const payload = JSON.parse(init.body);
          const content = Buffer.from(payload.content || '', 'base64').toString('utf8');
          const sha = `inbox-sha-${state.nextInboxSha += 1}`;
          state.inbox.set(filename, { content, sha });
          return jsonResponse(201, {
            content: { sha, path: `inbox/${filename}` },
            commit: { sha: `commit-${sha}` },
          });
        }
        if (method === 'GET') {
          const existing = state.inbox.get(filename);
          if (!existing) return jsonResponse(404, { message: 'Not Found' });
          return jsonResponse(200, {
            sha: existing.sha,
            path: filePath,
            size: Buffer.byteLength(existing.content, 'utf8'),
            encoding: 'base64',
            content: Buffer.from(existing.content, 'utf8').toString('base64'),
          });
        }
      }
      if (method === 'GET') {
        const note = state.notes.get(filePath);
        if (!note) return jsonResponse(404, { message: 'Not Found' });
        return jsonResponse(200, {
          sha: note.sha,
          path: filePath,
          size: Buffer.byteLength(note.content, 'utf8'),
          encoding: 'base64',
          content: Buffer.from(note.content, 'utf8').toString('base64'),
        });
      }
      if (method === 'PUT') {
        const payload = JSON.parse(init.body);
        const existing = state.notes.get(filePath);
        if (!existing) return jsonResponse(404, { message: 'Not Found' });
        if (payload.sha !== existing.sha) {
          return jsonResponse(409, { message: `${filePath} does not match sha ${existing.sha}` });
        }
        const content = Buffer.from(payload.content || '', 'base64').toString('utf8');
        const sha = `note-sha-${state.nextNoteSha += 1}`;
        state.notes.set(filePath, { sha, content });
        return jsonResponse(200, {
          content: { sha, path: filePath },
          commit: { sha: `commit-${sha}` },
        });
      }
      if (method === 'DELETE') {
        const payload = init.body ? JSON.parse(init.body) : {};
        const existing = state.notes.get(filePath);
        if (!existing) return jsonResponse(404, { message: 'Not Found' });
        if (payload.sha !== existing.sha) {
          return jsonResponse(409, { message: `${filePath} is at ${existing.sha} but expected ${payload.sha}` });
        }
        state.notes.delete(filePath);
        return jsonResponse(200, {
          content: null,
          commit: { sha: `commit-delete-${state.nextNoteSha += 1}` },
        });
      }
    }

    if (method === 'POST' && pathname.endsWith('/actions/workflows/ingest.yml/dispatches')) {
      state.dispatched = true;
      if (state.onDispatch) await state.onDispatch(state, request);
      return jsonResponse(204);
    }

    if (method === 'GET' && pathname.endsWith('/actions/workflows/ingest.yml/runs')) {
      let runs = state.runs;
      if (state.onRuns) runs = await state.onRuns(state, request);
      return jsonResponse(200, { workflow_runs: runs || [] });
    }

    return jsonResponse(404, { message: `Unhandled ${method} ${pathname}` });
  };

  return {
    state,
    fetch: fetchImpl,
    get requests() {
      return state.requests;
    },
  };
}

function allElements(root) {
  const result = [];
  const visit = (node) => {
    if (!node) return;
    if (node.nodeType === 1) result.push(node);
    if (node.childNodes) {
      for (const child of node.childNodes) visit(child);
    }
  };
  visit(root);
  return result;
}

function byClass(root, className) {
  return allElements(root).filter((element) => element.classList.contains(className));
}

function noteCardTitles(document) {
  return byClass(document, 'note-card-button').map((button) => {
    const title = byClass(button, 'note-card-title')[0];
    return title ? title.textContent : button.textContent;
  });
}

function selectValues(select) {
  return select.options.map((option) => option.value);
}

async function waitFor(predicate, message = 'condition') {
  const startedAt = Date.now();
  let lastError = null;
  while (Date.now() - startedAt < 2500) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  if (lastError) throw lastError;
  throw new Error(`waitFor timed out: ${message}`);
}

function setGlobal(name, value) {
  Object.defineProperty(globalThis, name, {
    value,
    configurable: true,
    writable: true,
    enumerable: true,
  });
}

async function setupApp(options = {}) {
  const dom = createDomEnvironment(INDEX_HTML);
  const localStorage = dom.localStorage;
  if (options.config) localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(options.config));
  if (options.theme) localStorage.setItem('corp_kb_theme_v1', options.theme);
  const mock = options.mock || createMockGithub(options.mockOptions || {});

  const globalNames = ['document', 'window', 'navigator', 'localStorage', 'indexedDB', 'fetch'];
  const originalDescriptors = {};
  for (const name of globalNames) originalDescriptors[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const activeTimers = new Set();

  globalThis.setTimeout = (fn, delay, ...args) => {
    let id = null;
    id = originalSetTimeout(() => {
      activeTimers.delete(id);
      fn(...args);
    }, delay);
    activeTimers.add(id);
    return id;
  };
  globalThis.clearTimeout = (id) => {
    activeTimers.delete(id);
    return originalClearTimeout(id);
  };

  setGlobal('document', dom.document);
  setGlobal('window', dom.window);
  setGlobal('navigator', dom.navigator);
  setGlobal('localStorage', localStorage);
  setGlobal('indexedDB', undefined);
  setGlobal('fetch', mock.fetch);

  try {
    const app = await import(`../js/app.js?test=${importCounter += 1}`);
    await app.init();
    return {
      app,
      dom,
      document: dom.document,
      window: dom.window,
      navigator: dom.navigator,
      localStorage,
      mock,
      cleanup() {
        for (const id of activeTimers) originalClearTimeout(id);
        activeTimers.clear();
        globalThis.setTimeout = originalSetTimeout;
        globalThis.clearTimeout = originalClearTimeout;
        for (const name of globalNames) {
          const descriptor = originalDescriptors[name];
          if (descriptor) Object.defineProperty(globalThis, name, descriptor);
          else delete globalThis[name];
        }
      },
    };
  } catch (error) {
    for (const id of activeTimers) originalClearTimeout(id);
    activeTimers.clear();
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
    for (const name of globalNames) {
      const descriptor = originalDescriptors[name];
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
    throw error;
  }
}

async function withApp(options, run) {
  const env = await setupApp(options);
  try {
    await run(env);
  } finally {
    env.cleanup();
  }
}

test('app: empty login screen without PAT makes zero fetch calls', async () => {
  await withApp({}, async ({ document, localStorage, mock }) => {
    assert.equal(mock.requests.length, 0);
    assert.equal(document.getElementById('app-screen').hidden, true);
    assert.equal(document.getElementById('login-screen').hidden, false);
    assert.equal(document.getElementById('login-token').value, '');
    assert.equal(document.getElementById('login-owner').value, 'SvinayaRulka');
    assert.equal(document.getElementById('login-repo').value, 'corp-kb');
    assert.equal(document.getElementById('login-branch').value, 'main');
    assert.equal(localStorage.getItem(CONFIG_STORAGE_KEY), null);
    assert.equal(document.documentElement.getAttribute('data-theme'), null);
    for (const button of document.querySelectorAll('.theme-toggle-button')) {
      assert.equal(button.textContent, 'Тема: авто');
    }
    assert.equal(document.getElementById('notes-list').childNodes.length, 0);
    assert.equal(document.getElementById('note-title').textContent, '');
    assert.equal(document.getElementById('editor-textarea').value, '');
    assert.equal(document.getElementById('global-error').hidden, true);
  });
});

test('app: login with PAT loads graph.json, search and all filters work', async () => {
  await withApp({}, async ({ document, localStorage, mock }) => {
    const loginForm = document.getElementById('login-form');
    document.getElementById('login-token').value = TEST_TOKEN;
    fireEvent(loginForm, 'submit');
    await waitFor(
      () => document.getElementById('app-screen').hidden === false && byClass(document, 'note-card-button').length === 3,
      'login and graph load',
    );

    assert.equal(document.getElementById('login-screen').hidden, true);
    const graphRequests = mock.requests.filter((request) => request.method === 'GET'
      && request.pathname.endsWith('/contents/graph.json'));
    assert.equal(graphRequests.length, 1);
    assert.equal(graphRequests[0].headers.Authorization, `Bearer ${TEST_TOKEN}`);
    assert.equal(document.getElementById('login-token').value, '');
    assert.equal(JSON.parse(localStorage.getItem(CONFIG_STORAGE_KEY)).token, TEST_TOKEN);
    assert.match(document.getElementById('graph-meta').textContent, /заметок: 3/);
    assert.equal(document.getElementById('results-count').textContent, 'Найдено: 3');
    assert.deepEqual(selectValues(document.getElementById('filter-tag')), ['', 'ai', 'home', 'money', 'work']);
    assert.deepEqual(selectValues(document.getElementById('filter-entity')), ['', 'bank', 'github']);
    assert.ok(document.getElementById('filter-topic').options.length > 1);

    const search = document.getElementById('search-input');
    search.value = 'тарифы';
    fireEvent(search, 'input');
    assert.deepEqual(noteCardTitles(document), ['Alpha Tariffs']);
    assert.equal(document.getElementById('results-count').textContent, 'Найдено: 1');
    search.value = '';
    fireEvent(search, 'input');
    assert.equal(noteCardTitles(document).length, 3);

    const clearButton = document.getElementById('clear-filters-button');
    const checkFilter = (id, value, expectedTitles) => {
      const select = document.getElementById(id);
      assert.ok(select.options.some((option) => option.value === value), `${id} missing option ${value}`);
      select.value = value;
      fireEvent(select, 'change');
      assert.deepEqual(noteCardTitles(document), expectedTitles);
      assert.equal(document.getElementById('results-count').textContent, `Найдено: ${expectedTitles.length}`);
      fireEvent(clearButton, 'click');
      assert.equal(noteCardTitles(document).length, 3);
      assert.equal(select.value, '');
    };
    checkFilter('filter-topic', 'home', ['Beta Home']);
    checkFilter('filter-tag', 'ai', ['Alpha Tariffs']);
    checkFilter('filter-entity', 'github', ['Alpha Tariffs']);
    checkFilter('filter-kind', 'howto', ['Beta Home']);
    checkFilter('filter-status', 'pending_ai', ['Beta Home']);
    assert.equal(document.getElementById('sort-select').value, 'relevance');
  });
});

test('app: opens note, follows wikilink and SVG node, rejects unsafe node.path', async () => {
  const graph = sampleGraph();
  graph.nodes.push({
    id: 'evil',
    title: 'Evil Path',
    path: '../secret.md',
    topic: 'ideas',
    kind: 'idea',
    status: 'processed',
    tags: [],
    entities: [],
    summary: 'bad path summary',
    created: '2026-12-27T09:00:00Z',
  });
  graph.nodes.push({
    id: 'evil2',
    title: 'Evil Workflow',
    path: '.github/workflows/ingest.yml',
    topic: 'ideas',
    kind: 'idea',
    status: 'processed',
    tags: [],
    entities: [],
    summary: 'bad workflow summary',
    created: '2026-12-26T09:00:00Z',
  });
  const mock = createMockGithub({ graph, notes: sampleNotes() });
  await withApp({ config: testConfig(), mock }, async ({ document }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 5, 'graph loaded');

    const alphaButton = byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'alpha');
    fireEvent(alphaButton, 'click');
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Alpha Tariffs'
        && byClass(document, 'wikilink').length >= 2,
      'alpha opened',
    );
    assert.equal(document.getElementById('detail-view').hidden, false);
    assert.equal(document.getElementById('note-edit-button').hidden, false);
    const betaLink = byClass(document, 'wikilink').find((button) => button.dataset.noteId === 'beta');
    assert.ok(betaLink);
    assert.equal(betaLink.textContent, 'Beta link');

    fireEvent(betaLink, 'click');
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Beta Home'
        && document.getElementById('note-body').textContent.includes('Back to'),
      'beta opened by wikilink',
    );
    assert.ok(mock.requests.some((request) => request.method === 'GET'
      && request.pathname.endsWith('/contents/notes/beta.md')));

    const svgNode = allElements(document.getElementById('note-graph')).find((element) => element.localName === 'g'
      && element.getAttribute('data-note-id') === 'alpha');
    assert.ok(svgNode, 'minigraph must contain alpha neighbor for beta');
    fireEvent(svgNode, 'click');
    await waitFor(() => document.getElementById('note-title').textContent === 'Alpha Tariffs', 'alpha opened by SVG');

    fireEvent(document.getElementById('note-back-button'), 'click');
    await waitFor(() => document.getElementById('list-view').hidden === false, 'list visible');
    const evilButton = byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'evil');
    const beforeEvil = mock.requests.length;
    fireEvent(evilButton, 'click');
    await waitFor(
      () => document.getElementById('note-body').textContent.includes('Недопустимый путь заметки'),
      'unsafe path rejected',
    );
    assert.equal(document.getElementById('editor-view').hidden, true);
    assert.equal(document.getElementById('detail-view').hidden, false);
    assert.equal(document.getElementById('note-edit-button').hidden, true);
    assert.equal(document.getElementById('global-error').hidden, false);
    assert.match(document.getElementById('global-error').textContent, /Недопустимый путь заметки/);
    assert.ok(!mock.requests.slice(beforeEvil).some((request) => request.url.includes('secret')));

    fireEvent(document.getElementById('note-back-button'), 'click');
    const evil2Button = byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'evil2');
    const beforeEvil2 = mock.requests.length;
    fireEvent(evil2Button, 'click');
    await waitFor(
      () => document.getElementById('note-body').textContent.includes('Недопустимый путь заметки'),
      'unsafe workflow path rejected',
    );
    assert.ok(!mock.requests.slice(beforeEvil2).some((request) => request.pathname.includes('ingest.yml')));

    fireEvent(document.getElementById('note-back-button'), 'click');
    const gammaButton = byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'gamma');
    fireEvent(gammaButton, 'click');
    await waitFor(() => document.getElementById('note-title').textContent === 'Gamma Ref', 'gamma opened');
    assert.equal(document.getElementById('global-error').hidden, true);
  });
});

test('app: edits note and resolves 409 conflict with fresh remote version', async () => {
  await withApp({ config: testConfig() }, async ({ document, mock }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    const alphaButton = byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'alpha');
    fireEvent(alphaButton, 'click');
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Alpha Tariffs'
        && document.getElementById('note-edit-button').hidden === false,
      'alpha opened',
    );

    fireEvent(document.getElementById('note-edit-button'), 'click');
    assert.equal(document.getElementById('editor-view').hidden, false);
    assert.equal(document.getElementById('editor-path').textContent, 'notes/alpha.md');
    assert.match(document.getElementById('editor-textarea').value, /Original text/);
    document.getElementById('editor-textarea').value = '# Alpha Tariffs\n\nFirst local edit.\n';
    fireEvent(document.getElementById('editor-save-button'), 'click');
    await waitFor(
      () => document.getElementById('detail-view').hidden === false
        && document.getElementById('note-body').textContent.includes('First local edit.'),
      'first save completed',
    );
    assert.equal(document.getElementById('editor-status').textContent, 'Сохранено.');
    let puts = mock.requests.filter((request) => request.method === 'PUT'
      && request.pathname.endsWith('/contents/notes/alpha.md'));
    assert.equal(puts.length, 1);
    let putBody = JSON.parse(puts[0].body);
    assert.equal(putBody.sha, 'note-sha-1');
    assert.equal(Buffer.from(putBody.content, 'base64').toString('utf8'), '# Alpha Tariffs\n\nFirst local edit.\n');
    assert.equal(mock.state.notes.get('notes/alpha.md').content, '# Alpha Tariffs\n\nFirst local edit.\n');
    const firstSavedSha = mock.state.notes.get('notes/alpha.md').sha;
    assert.notEqual(firstSavedSha, 'note-sha-1');

    fireEvent(document.getElementById('note-edit-button'), 'click');
    assert.equal(document.getElementById('editor-textarea').value, '# Alpha Tariffs\n\nFirst local edit.\n');
    document.getElementById('editor-textarea').value = '# Alpha Tariffs\n\nConflicting local edit.\n';
    mock.state.notes.set('notes/alpha.md', {
      sha: 'note-sha-remote',
      content: '# Alpha Tariffs\n\nFresh remote version.\n',
    });
    const fetchesBefore = mock.requests.filter((request) => request.method === 'GET'
      && request.pathname.endsWith('/contents/notes/alpha.md')).length;
    fireEvent(document.getElementById('editor-save-button'), 'click');
    await waitFor(() => document.getElementById('conflict-panel').hidden === false, 'conflict panel shown');
    assert.equal(document.getElementById('conflict-local').textContent, '# Alpha Tariffs\n\nConflicting local edit.\n');
    assert.equal(document.getElementById('conflict-remote').textContent, '# Alpha Tariffs\n\nFresh remote version.\n');
    assert.match(document.getElementById('editor-status').textContent, /Файл изменён в GitHub/);
    assert.equal(document.getElementById('editor-view').hidden, false);
    const fetchesAfter = mock.requests.filter((request) => request.method === 'GET'
      && request.pathname.endsWith('/contents/notes/alpha.md')).length;
    assert.equal(fetchesAfter, fetchesBefore + 1);

    fireEvent(document.getElementById('conflict-overwrite-button'), 'click');
    await waitFor(
      () => document.getElementById('detail-view').hidden === false
        && document.getElementById('conflict-panel').hidden === true
        && document.getElementById('note-body').textContent.includes('Conflicting local edit.'),
      'conflict overwrite completed',
    );
    puts = mock.requests.filter((request) => request.method === 'PUT'
      && request.pathname.endsWith('/contents/notes/alpha.md'));
    assert.equal(puts.length, 3);
    const conflictBody = JSON.parse(puts[1].body);
    assert.equal(conflictBody.sha, firstSavedSha);
    assert.equal(
      Buffer.from(conflictBody.content, 'base64').toString('utf8'),
      '# Alpha Tariffs\n\nConflicting local edit.\n',
    );
    putBody = JSON.parse(puts[2].body);
    assert.equal(putBody.sha, 'note-sha-remote');
    assert.equal(Buffer.from(putBody.content, 'base64').toString('utf8'), '# Alpha Tariffs\n\nConflicting local edit.\n');
    assert.equal(mock.state.notes.get('notes/alpha.md').content, '# Alpha Tariffs\n\nConflicting local edit.\n');
    assert.notEqual(mock.state.notes.get('notes/alpha.md').sha, 'note-sha-remote');
    assert.equal(document.getElementById('editor-status').textContent, 'Сохранено.');
  });
});

test('app: quick capture saves inbox online and flushes offline outbox on online event', async () => {
  await withApp({ config: testConfig() }, async ({ document, window, navigator, mock }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    const dialog = document.getElementById('capture-dialog');

    fireEvent(document.getElementById('new-note-button'), 'click');
    assert.equal(dialog.open, true);
    document.getElementById('capture-text').value = 'Онлайн мысль';
    document.getElementById('capture-url').value = 'https://example.com/page';
    document.getElementById('capture-note').value = 'комментарий';
    document.getElementById('capture-source').value = 'web';
    document.getElementById('capture-device').value = 'phone';
    fireEvent(document.getElementById('capture-form'), 'submit');
    await waitFor(() => mock.state.inbox.size === 1 && dialog.open === false, 'online capture saved');

    const [filename, saved] = [...mock.state.inbox.entries()][0];
    assert.match(filename, /^\d{4}-\d{2}-\d{2}-\d{6}-.+\.md$/);
    assert.match(saved.content, /Онлайн мысль/);
    assert.match(saved.content, /url: https:\/\/example\.com\/page/);
    assert.match(saved.content, /note: "комментарий"/);
    assert.match(saved.content, /source: web/);
    assert.match(saved.content, /device: phone/);
    assert.ok(mock.requests.some((request) => request.method === 'PUT'
      && request.pathname.endsWith(`/contents/inbox/${filename}`)));
    assert.equal(document.getElementById('capture-text').value, '');
    assert.equal(document.getElementById('capture-url').value, '');
    assert.equal(document.getElementById('capture-note').value, '');
    assert.equal(document.getElementById('capture-source').value, 'manual');
    assert.equal(document.getElementById('capture-device').value, 'ui');
    assert.equal(document.getElementById('outbox-count').textContent, '0');

    navigator.onLine = false;
    fireWindowEvent(window, 'offline');
    assert.equal(document.getElementById('network-status').textContent, 'Оффлайн');
    fireEvent(document.getElementById('new-note-button'), 'click');
    document.getElementById('capture-text').value = 'Офлайн мысль';
    fireEvent(document.getElementById('capture-form'), 'submit');
    await waitFor(
      () => document.getElementById('outbox-count').textContent === '1' && dialog.open === false,
      'offline capture queued',
    );
    assert.equal(mock.state.inbox.size, 1);
    assert.equal(document.getElementById('capture-text').value, '');
    assert.equal(document.getElementById('outbox-sync-button').classList.contains('has-items'), true);

    navigator.onLine = true;
    fireWindowEvent(window, 'online');
    assert.equal(document.getElementById('network-status').textContent, 'Онлайн');
    await waitFor(
      () => mock.state.inbox.size === 2 && document.getElementById('outbox-count').textContent === '0',
      'offline outbox flushed',
    );
    const inboxContents = [...mock.state.inbox.values()].map((item) => item.content);
    assert.ok(inboxContents.some((content) => content.includes('Офлайн мысль')));
    assert.equal(document.getElementById('outbox-sync-button').classList.contains('has-items'), false);
    const graphRequests = mock.requests.filter((request) => request.method === 'GET'
      && request.pathname.endsWith('/contents/graph.json'));
    assert.equal(graphRequests.length, 1, 'automatic checks respect the 25 second cooldown');
  });
});

test('app: visibility and focus checks honor cooldown and preserve an open editor', async () => {
  const mock = createMockGithub();
  await withApp({ config: testConfig(), mock }, async ({ document, window }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    const originalNow = Date.now;
    const initialTime = originalNow();
    try {
      Date.now = () => initialTime + 1000;
      fireWindowEvent(window, 'focus');
      document.visibilityState = 'visible';
      fireEvent(document, 'visibilitychange');
      assert.equal(mock.state.requests.filter((request) => request.pathname.endsWith('/contents/graph.json')).length, 1);

      fireEvent(byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'alpha'), 'click');
      await waitFor(() => document.getElementById('note-edit-button').hidden === false, 'note opened');
      fireEvent(document.getElementById('note-edit-button'), 'click');
      const editorText = document.getElementById('editor-textarea').value;
      mock.state.graph = { ...sampleGraph(), generated_at: '2026-12-31T12:00:00Z' };
      mock.state.graphSha = 'graph-sha-updated';
      Date.now = () => initialTime + 26000;
      fireWindowEvent(window, 'focus');
      await waitFor(() => mock.state.requests.filter((request) => request.pathname.endsWith('/contents/graph.json')).length === 2, 'focus sync requested graph');
      await waitFor(() => document.getElementById('editor-view').hidden === false, 'editor stays open');
      assert.equal(document.getElementById('editor-textarea').value, editorText);
    } finally {
      Date.now = originalNow;
    }
  });
});

test('app: 304 graph response keeps the rendered note DOM unchanged', async () => {
  const mock = createMockGithub({ graphEtag: '"graph-v1"' });
  await withApp({ config: testConfig(), mock }, async ({ document, window }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    const firstCard = byClass(document, 'note-card-button')[0];
    const originalNow = Date.now;
    const initialTime = originalNow();
    try {
      Date.now = () => initialTime + 26000;
      fireWindowEvent(window, 'focus');
      await waitFor(() => mock.state.requests.filter((request) => request.pathname.endsWith('/contents/graph.json')).length === 2, 'conditional check completed');
      assert.equal(mock.state.requests[1].headers['If-None-Match'], '"graph-v1"');
      assert.equal(byClass(document, 'note-card-button')[0], firstCard);
    } finally {
      Date.now = originalNow;
    }
  });
});

test('app: identical sha and generated_at do not save or rerender graph', async () => {
  const mock = createMockGithub();
  const originalSaveGraph = KbStorage.prototype.saveGraph;
  let saves = 0;
  KbStorage.prototype.saveGraph = async function countedSaveGraph(...args) {
    saves += 1;
    return originalSaveGraph.apply(this, args);
  };
  try {
    await withApp({ config: testConfig(), mock }, async ({ document, window }) => {
      await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
      const card = byClass(document, 'note-card-button')[0];
      assert.equal(saves, 1);
      const originalNow = Date.now;
      const initialTime = originalNow();
      try {
        Date.now = () => initialTime + 26000;
        fireWindowEvent(window, 'focus');
        await waitFor(() => mock.state.requests.filter((request) => request.pathname.endsWith('/contents/graph.json')).length === 2, 'unchanged graph checked');
        assert.equal(saves, 1);
        assert.equal(byClass(document, 'note-card-button')[0], card);
      } finally {
        Date.now = originalNow;
      }
    });
  } finally {
    KbStorage.prototype.saveGraph = originalSaveGraph;
  }
});

test('app: forced refresh waits for an automatic request then fetches fresh graph', async () => {
  const mock = createMockGithub();
  let holdNext = false;
  let releaseHeld;
  let heldStarted;
  const started = new Promise((resolve) => { heldStarted = resolve; });
  mock.state.fail = async ({ pathname, method }) => {
    if (!holdNext || method !== 'GET' || !pathname.endsWith('/contents/graph.json')) return null;
    holdNext = false;
    heldStarted();
    await new Promise((resolve) => { releaseHeld = resolve; });
    return null;
  };
  await withApp({ config: testConfig(), mock }, async ({ document, window }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    const originalNow = Date.now;
    const initialTime = originalNow();
    try {
      Date.now = () => initialTime + 26000;
      holdNext = true;
      fireWindowEvent(window, 'focus');
      await started;
      const updated = { ...sampleGraph(), generated_at: '2026-12-31T13:00:00Z' };
      updated.nodes.push({ id: 'delta', title: 'Delta New', path: 'notes/delta.md', tags: [], entities: [] });
      mock.state.graph = updated;
      mock.state.graphSha = 'graph-sha-2';
      fireEvent(document.getElementById('refresh-button'), 'click');
      assert.equal(document.getElementById('refresh-button').disabled, true);
      releaseHeld();
      await waitFor(() => byClass(document, 'note-card-button').length === 4, 'forced request applied latest graph');
      assert.equal(mock.state.requests.filter((request) => request.pathname.endsWith('/contents/graph.json')).length, 3);
      assert.equal(document.getElementById('refresh-button').disabled, false);
    } finally {
      Date.now = originalNow;
    }
  });
});

test('app: forced refresh clears busy state if network goes offline while it waits', async () => {
  const mock = createMockGithub();
  let holdNext = false;
  let releaseHeld;
  let heldStarted;
  const started = new Promise((resolve) => { heldStarted = resolve; });
  mock.state.fail = async ({ pathname, method }) => {
    if (!holdNext || method !== 'GET' || !pathname.endsWith('/contents/graph.json')) return null;
    holdNext = false;
    heldStarted();
    await new Promise((resolve) => { releaseHeld = resolve; });
    return null;
  };
  await withApp({ config: testConfig(), mock }, async ({ document, window, navigator }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    const originalNow = Date.now;
    const initialTime = originalNow();
    try {
      Date.now = () => initialTime + 26000;
      holdNext = true;
      fireWindowEvent(window, 'focus');
      await started;
      fireEvent(document.getElementById('refresh-button'), 'click');
      assert.equal(document.getElementById('refresh-button').dataset.busy, '1');
      navigator.onLine = false;
      fireWindowEvent(window, 'offline');
      releaseHeld();
      await waitFor(() => document.getElementById('refresh-button').dataset.busy === undefined, 'forced request busy state cleared');
      assert.equal(document.getElementById('refresh-button').disabled, true);
      navigator.onLine = true;
      fireWindowEvent(window, 'online');
      assert.equal(document.getElementById('refresh-button').disabled, false);
    } finally {
      Date.now = originalNow;
    }
  });
});

test('app: automatic graph update waits until capture dialog closes', async () => {
  const mock = createMockGithub();
  await withApp({ config: testConfig(), mock }, async ({ document, window }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    fireEvent(document.getElementById('new-note-button'), 'click');
    assert.equal(document.getElementById('capture-dialog').open, true);
    const updated = { ...sampleGraph(), generated_at: '2026-12-31T14:00:00Z' };
    updated.nodes.push({ id: 'delta', title: 'Delta New', path: 'notes/delta.md', tags: [], entities: [] });
    mock.state.graph = updated;
    mock.state.graphSha = 'graph-sha-2';
    const originalNow = Date.now;
    const initialTime = originalNow();
    try {
      Date.now = () => initialTime + 26000;
      fireWindowEvent(window, 'focus');
      await waitFor(() => mock.state.requests.filter((request) => request.pathname.endsWith('/contents/graph.json')).length === 2, 'graph checked during dialog');
      assert.equal(byClass(document, 'note-card-button').length, 3);
      fireEvent(document.getElementById('capture-cancel-button'), 'click');
      Date.now = () => initialTime + 52000;
      fireWindowEvent(window, 'focus');
      await waitFor(() => byClass(document, 'note-card-button').length === 4, 'deferred graph applied after dialog closed');
    } finally {
      Date.now = originalNow;
    }
  });
});

test('app: automatic graph update leaves delete dialog and active graph intact', async () => {
  const mock = createMockGithub();
  await withApp({ config: testConfig(), mock }, async ({ document, window }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    fireEvent(byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'alpha'), 'click');
    await waitFor(() => document.getElementById('note-delete-button').hidden === false, 'note opened');
    fireEvent(document.getElementById('note-delete-button'), 'click');
    assert.equal(document.getElementById('delete-dialog').open, true);
    const updated = { ...sampleGraph(), generated_at: '2026-12-31T15:00:00Z' };
    updated.nodes.push({ id: 'delta', title: 'Delta New', path: 'notes/delta.md', tags: [], entities: [] });
    mock.state.graph = updated;
    mock.state.graphSha = 'graph-sha-2';
    const originalNow = Date.now;
    const initialTime = originalNow();
    try {
      Date.now = () => initialTime + 26000;
      fireWindowEvent(window, 'focus');
      await waitFor(() => mock.state.requests.filter((request) => request.pathname.endsWith('/contents/graph.json')).length === 2, 'graph checked during delete dialog');
      assert.equal(document.getElementById('delete-dialog').open, true);
      assert.match(document.getElementById('graph-meta').textContent, /заметок: 3/);
      fireEvent(document.getElementById('delete-cancel-button'), 'click');
      Date.now = () => initialTime + 52000;
      fireWindowEvent(window, 'focus');
      await waitFor(() => document.getElementById('graph-meta').textContent.includes('заметок: 4'), 'graph applied after dialog closed');
    } finally {
      Date.now = originalNow;
    }
  });
});

test('app: logout clears the visible online graph sync interval', async () => {
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const created = [];
  const cleared = new Set();
  globalThis.setInterval = (callback, delay) => {
    const handle = { callback, delay };
    created.push(handle);
    return handle;
  };
  globalThis.clearInterval = (handle) => cleared.add(handle);
  try {
    await withApp({ config: testConfig() }, async ({ document, window, navigator }) => {
      await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
      assert.ok(created.some((handle) => handle.delay === 60000));
      document.visibilityState = 'hidden';
      fireEvent(document, 'visibilitychange');
      assert.equal(cleared.size, 1);
      document.visibilityState = 'visible';
      fireEvent(document, 'visibilitychange');
      assert.equal(created.length, 2);
      navigator.onLine = false;
      fireWindowEvent(window, 'offline');
      assert.equal(cleared.size, 2);
      navigator.onLine = true;
      fireWindowEvent(window, 'online');
      assert.equal(created.length, 3);
      fireEvent(document.getElementById('logout-button'), 'click');
      await waitFor(() => document.getElementById('login-screen').hidden === false, 'logout completed');
      assert.equal(cleared.size, 3);
    });
  } finally {
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
  }
});

test('app: runIngest polls workflow to completed and updates graph.json', async () => {
  const mock = createMockGithub({
    onDispatch: (state) => {
      const updated = sampleGraph();
      updated.generated_at = '2026-12-30T10:00:00Z';
      updated.nodes.push({
        id: 'delta',
        title: 'Delta New',
        path: 'notes/delta.md',
        topic: 'home',
        kind: 'idea',
        status: 'processed',
        tags: ['home'],
        entities: [],
        summary: 'новая заметка после разбора',
        created: '2026-12-30T10:00:00Z',
      });
      state.graph = updated;
      state.graphSha = 'graph-sha-2';
      state.runs = [{
        id: 77,
        status: 'completed',
        conclusion: 'success',
        created_at: new Date().toISOString(),
        html_url: 'https://github.com/example/actions/runs/77',
      }];
    },
  });
  await withApp({ config: testConfig(), mock }, async ({ document }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    fireEvent(document.getElementById('ingest-button'), 'click');
    await waitFor(
      () => document.getElementById('ingest-status').textContent === 'Разбор завершён успешно.'
        && document.getElementById('ingest-button').disabled === false,
      'ingest completed',
    );
    assert.equal(document.getElementById('ingest-status').hidden, false);
    assert.equal(document.getElementById('toast').textContent, 'Разбор завершён, graph.json обновлён.');
    assert.equal(byClass(document, 'note-card-button').length, 4);
    assert.match(document.getElementById('graph-meta').textContent, /заметок: 4/);

    const dispatchIndex = mock.requests.findIndex((request) => request.method === 'POST'
      && request.pathname.endsWith('/actions/workflows/ingest.yml/dispatches'));
    assert.ok(dispatchIndex > 0);
    const dispatchRequest = mock.requests[dispatchIndex];
    assert.deepEqual(JSON.parse(dispatchRequest.body), { ref: 'main' });
    const runsBefore = mock.requests.slice(0, dispatchIndex).filter((request) => request.method === 'GET'
      && request.pathname.endsWith('/actions/workflows/ingest.yml/runs'));
    const runsAfter = mock.requests.slice(dispatchIndex + 1).filter((request) => request.method === 'GET'
      && request.pathname.endsWith('/actions/workflows/ingest.yml/runs'));
    assert.ok(runsBefore.length >= 1);
    assert.ok(runsAfter.length >= 1);
    const graphAfterDispatch = mock.requests.slice(dispatchIndex + 1).some((request) => request.method === 'GET'
      && request.pathname.endsWith('/contents/graph.json'));
    assert.equal(graphAfterDispatch, true);
  });
});

test('app: runIngest unblocks and re-enables button on combined timeout', async () => {
  const mock = createMockGithub();
  mock.state.fail = ({ pathname, method, init, state }) => {
    if (method === 'GET' && pathname.endsWith('/actions/workflows/ingest.yml/runs') && state.dispatched) {
      return hangUntilAborted(init, state);
    }
    return null;
  };
  await withApp({ config: testConfig(), mock }, async ({ document }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    const originalTimeout = AbortSignal.timeout;
    AbortSignal.timeout = function shortenedTimeout(ms) {
      return originalTimeout.call(AbortSignal, Math.min(ms, 60));
    };
    try {
      fireEvent(document.getElementById('ingest-button'), 'click');
      await waitFor(
        () => mock.state.hungSignal
          && mock.state.hungSignal.aborted === true
          && document.getElementById('ingest-button').disabled === false,
        'ingest timeout unblocked',
      );
      const statusText = document.getElementById('ingest-status').textContent;
      assert.ok(
        statusText === 'Опрос отменён.' || statusText === 'Ошибка запуска разбора.',
        `unexpected ingest status: ${statusText}`,
      );
      assert.equal(document.getElementById('ingest-button').disabled, false);
      assert.equal(mock.state.dispatched, true);
    } finally {
      AbortSignal.timeout = originalTimeout;
    }
  });
});

test('app: logout aborts running ingest and returns to clean login screen', async () => {
  const mock = createMockGithub();
  mock.state.fail = ({ pathname, method, init, state }) => {
    if (method === 'GET' && pathname.endsWith('/actions/workflows/ingest.yml/runs') && state.dispatched) {
      return hangUntilAborted(init, state);
    }
    return null;
  };
  await withApp({ config: testConfig(), mock }, async ({ document }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    fireEvent(document.getElementById('ingest-button'), 'click');
    await waitFor(
      () => mock.state.hungSignal && document.getElementById('ingest-button').disabled === true,
      'ingest poll hung',
    );
    fireEvent(document.getElementById('logout-button'), 'click');
    await waitFor(
      () => document.getElementById('login-screen').hidden === false
        && document.getElementById('app-screen').hidden === true
        && mock.state.hungSignal.aborted === true
        && document.getElementById('ingest-button').disabled === false,
      'logout aborted ingest',
    );
    assert.equal(document.getElementById('ingest-status').hidden, true);
    assert.equal(document.getElementById('ingest-status').textContent, '');
    assert.equal(document.getElementById('global-error').hidden, true);
  });
});

test('app: logout clears editor, conflict, capture, filters, theme and storage DOM', async () => {
  await withApp({ config: testConfig() }, async ({ document, window, navigator, localStorage, mock }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');

    const themeButtons = document.querySelectorAll('.theme-toggle-button');
    fireEvent(themeButtons[0], 'click');
    fireEvent(themeButtons[0], 'click');
    assert.equal(document.documentElement.dataset.theme, 'dark');
    assert.equal(localStorage.getItem('corp_kb_theme_v1'), 'dark');

    const search = document.getElementById('search-input');
    search.value = 'тарифы';
    fireEvent(search, 'input');
    assert.deepEqual(noteCardTitles(document), ['Alpha Tariffs']);

    fireEvent(byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'alpha'), 'click');
    await waitFor(() => document.getElementById('note-edit-button').hidden === false, 'alpha opened');
    fireEvent(document.getElementById('note-edit-button'), 'click');
    document.getElementById('editor-textarea').value = '# Alpha Tariffs\n\nСекретная локальная правка.\n';
    mock.state.notes.set('notes/alpha.md', {
      sha: 'note-sha-remote',
      content: '# Alpha Tariffs\n\nУдалённая версия.\n',
    });
    fireEvent(document.getElementById('editor-save-button'), 'click');
    await waitFor(() => document.getElementById('conflict-panel').hidden === false, 'conflict shown');
    assert.match(document.getElementById('conflict-local').textContent, /Секретная локальная правка/);
    assert.match(document.getElementById('conflict-remote').textContent, /Удалённая версия/);
    assert.equal(document.getElementById('editor-path').textContent, 'notes/alpha.md');
    assert.match(document.getElementById('editor-status').textContent, /Файл изменён/);

    navigator.onLine = false;
    fireWindowEvent(window, 'offline');
    fireEvent(document.getElementById('new-note-button'), 'click');
    document.getElementById('capture-text').value = 'Офлайн запись в очередь';
    fireEvent(document.getElementById('capture-form'), 'submit');
    await waitFor(() => document.getElementById('outbox-count').textContent === '1', 'outbox queued');
    assert.equal(document.getElementById('capture-dialog').open, false);

    fireEvent(document.getElementById('new-note-button'), 'click');
    document.getElementById('capture-text').value = 'Секретный черновик';
    document.getElementById('capture-url').value = 'https://secret.example/page';
    document.getElementById('capture-note').value = 'черновик';
    document.getElementById('capture-source').value = 'web';
    document.getElementById('capture-device').value = 'phone';
    assert.equal(document.getElementById('capture-dialog').open, true);
    assert.ok(document.getElementById('filter-tag').options.some((option) => option.value === 'ai'));
    assert.ok(document.getElementById('filter-entity').options.some((option) => option.value === 'github'));
    assert.ok(document.getElementById('filter-topic').options.length > 1);

    fireEvent(document.getElementById('logout-button'), 'click');
    await waitFor(
      () => document.getElementById('login-screen').hidden === false
        && document.getElementById('app-screen').hidden === true,
      'logout completed',
    );

    assert.equal(document.getElementById('app-screen').hidden, true);
    assert.equal(document.getElementById('login-screen').hidden, false);
    assert.equal(document.getElementById('login-token').value, '');
    assert.equal(document.getElementById('login-error').hidden, true);
    assert.equal(document.getElementById('login-error').textContent, '');

    assert.equal(document.getElementById('list-view').hidden, false);
    assert.equal(document.getElementById('detail-view').hidden, true);
    assert.equal(document.getElementById('editor-view').hidden, true);
    assert.equal(document.getElementById('notes-list').childNodes.length, 0);
    assert.equal(document.getElementById('note-title').textContent, '');
    assert.equal(document.getElementById('note-meta').childNodes.length, 0);
    assert.equal(document.getElementById('note-body').childNodes.length, 0);
    assert.equal(document.getElementById('note-outgoing-list').childNodes.length, 0);
    assert.equal(document.getElementById('note-incoming-list').childNodes.length, 0);
    assert.equal(document.getElementById('note-graph').childNodes.length, 0);
    assert.equal(document.getElementById('results-count').textContent, 'Нет данных');
    assert.equal(document.getElementById('graph-meta').textContent, 'graph.json не загружен');

    const searchAfter = document.getElementById('search-input');
    assert.equal(searchAfter.value, '');
    for (const id of ['filter-topic', 'filter-tag', 'filter-entity', 'filter-kind', 'filter-status']) {
      const select = document.getElementById(id);
      assert.equal(select.options.length, 1, `${id} must keep only empty option`);
      assert.equal(select.options[0].value, '');
      assert.equal(select.options[0].textContent, '');
      assert.equal(select.value, '');
    }
    assert.equal(document.getElementById('sort-select').value, 'relevance');

    assert.equal(document.getElementById('editor-textarea').value, '');
    assert.equal(document.getElementById('editor-path').textContent, '');
    assert.equal(document.getElementById('editor-status').textContent, '');
    assert.equal(document.getElementById('editor-status').hidden, true);
    assert.equal(document.getElementById('editor-status').classList.contains('is-error'), false);
    assert.equal(document.getElementById('conflict-panel').hidden, true);
    assert.equal(document.getElementById('conflict-local').textContent, '');
    assert.equal(document.getElementById('conflict-remote').textContent, '');

    assert.equal(document.getElementById('outbox-count').textContent, '0');
    assert.equal(document.getElementById('outbox-sync-button').classList.contains('has-items'), false);
    assert.equal(document.getElementById('ingest-status').textContent, '');
    assert.equal(document.getElementById('ingest-status').hidden, true);
    assert.equal(document.getElementById('global-error').hidden, true);

    assert.equal(document.getElementById('capture-dialog').open, false);
    assert.equal(document.getElementById('capture-text').value, '');
    assert.equal(document.getElementById('capture-url').value, '');
    assert.equal(document.getElementById('capture-note').value, '');
    assert.equal(document.getElementById('capture-source').value, 'manual');
    assert.equal(document.getElementById('capture-device').value, 'ui');
    assert.equal(document.getElementById('capture-error').hidden, true);

    assert.equal(document.documentElement.getAttribute('data-theme'), null);
    assert.equal(document.documentElement.dataset.theme, undefined);
    assert.equal(localStorage.getItem('corp_kb_theme_v1'), null);
    assert.equal(localStorage.getItem(CONFIG_STORAGE_KEY), null);
    for (const button of document.querySelectorAll('.theme-toggle-button')) {
      assert.equal(button.textContent, 'Тема: авто');
    }
  });
});

test('app: cancelled logout confirmation keeps app and data intact', async () => {
  await withApp({ config: testConfig() }, async ({ document, window }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    window.confirm = () => false;
    fireEvent(document.getElementById('logout-button'), 'click');
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(document.getElementById('app-screen').hidden, false);
    assert.equal(document.getElementById('login-screen').hidden, true);
    assert.equal(byClass(document, 'note-card-button').length, 3);
  });
});

test('app: logout during in-flight refresh and capture keeps DOM and storage empty', async () => {
  // Scenario A: refresh in flight when logout happens
  await withApp({ config: testConfig() }, async ({ document, localStorage, mock }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'initial graph loaded');

    let releaseRefresh;
    const refreshStarted = new Promise((resolve) => {
      mock.state.fail = ({ method, pathname }) => {
        if (method === 'GET' && pathname.endsWith('/contents/graph.json')) {
          resolve();
          return new Promise((done) => {
            releaseRefresh = () => {
              mock.state.fail = null;
              done(null);
            };
          });
        }
        return null;
      };
    });

    fireEvent(document.getElementById('refresh-button'), 'click');
    await refreshStarted;

    fireEvent(document.getElementById('logout-button'), 'click');
    await waitFor(
      () => document.getElementById('login-screen').hidden === false
        && document.getElementById('app-screen').hidden === true,
      'logout completed',
    );

    releaseRefresh();
    await new Promise((resolve) => setTimeout(resolve, 25));

    assert.equal(document.getElementById('login-screen').hidden, false);
    assert.equal(document.getElementById('app-screen').hidden, true);
    assert.equal(document.getElementById('notes-list').childNodes.length, 0);
    assert.equal(document.getElementById('filter-tag').options.length, 1);
    assert.equal(document.getElementById('filter-entity').options.length, 1);
    assert.equal(document.getElementById('graph-meta').textContent, 'graph.json не загружен');
    assert.equal(localStorage.getItem(CONFIG_STORAGE_KEY), null);
  });

  // Scenario B: capture in flight fails with network error after logout
  await withApp({ config: testConfig() }, async ({ document, mock }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'initial graph loaded');

    let rejectCapture;
    const captureStarted = new Promise((resolve) => {
      mock.state.fail = ({ method, pathname }) => {
        if (method === 'PUT' && pathname.includes('/contents/inbox/')) {
          resolve();
          return new Promise((_, reject) => {
            rejectCapture = () => {
              mock.state.fail = null;
              reject(new TypeError('Failed to fetch'));
            };
          });
        }
        return null;
      };
    });

    fireEvent(document.getElementById('new-note-button'), 'click');
    document.getElementById('capture-text').value = 'Секретный фрагмент в полёте';
    fireEvent(document.getElementById('capture-form'), 'submit');
    await captureStarted;

    fireEvent(document.getElementById('logout-button'), 'click');
    await waitFor(
      () => document.getElementById('login-screen').hidden === false
        && document.getElementById('app-screen').hidden === true,
      'logout completed during capture',
    );

    rejectCapture();
    await new Promise((resolve) => setTimeout(resolve, 25));

    assert.equal(document.getElementById('outbox-count').textContent, '0');
    assert.equal(document.getElementById('outbox-sync-button').classList.contains('has-items'), false);
    assert.equal(document.getElementById('login-screen').hidden, false);
    assert.equal(document.getElementById('app-screen').hidden, true);
  });
});

test('app: delete button is visible with sha and disabled offline', async () => {
  await withApp({ config: testConfig() }, async ({ document, window, navigator }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    const alphaButton = byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'alpha');
    fireEvent(alphaButton, 'click');
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Alpha Tariffs'
        && document.getElementById('note-edit-button').hidden === false,
      'alpha opened',
    );

    const deleteButton = document.getElementById('note-delete-button');
    assert.equal(deleteButton.hidden, false);
    assert.equal(deleteButton.disabled, false);

    navigator.onLine = false;
    fireWindowEvent(window, 'offline');
    assert.equal(document.getElementById('network-status').textContent, 'Оффлайн');
    assert.equal(deleteButton.hidden, false);
    assert.equal(deleteButton.disabled, true);

    fireEvent(deleteButton, 'click');
    assert.equal(document.getElementById('delete-dialog').open, false);
    assert.equal(document.getElementById('global-error').hidden, false);
    assert.match(document.getElementById('global-error').textContent, /Нет сети/);

    navigator.onLine = true;
    fireWindowEvent(window, 'online');
    await waitFor(() => deleteButton.disabled === false, 'delete button re-enabled online');
    assert.equal(deleteButton.hidden, false);
    assert.equal(document.getElementById('network-status').textContent, 'Онлайн');
  });
});

test('app: delete dialog splits related/manual incoming links and cancel keeps note', async () => {
  const graph = sampleGraph();
  graph.edges.push({ from: 'gamma', to: 'beta', type: 'manual', why: 'ручная связь на beta' });
  const mock = createMockGithub({ graph });
  await withApp({ config: testConfig(), mock }, async ({ document }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    fireEvent(
      byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'beta'),
      'click',
    );
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Beta Home'
        && document.getElementById('note-delete-button').hidden === false,
      'beta opened',
    );

    fireEvent(document.getElementById('note-delete-button'), 'click');
    assert.equal(document.getElementById('delete-dialog').open, true);
    assert.equal(
      document.getElementById('delete-note-info').textContent,
      'Заметка: Beta Home · id: beta · файл: notes/beta.md',
    );
    assert.equal(
      document.getElementById('delete-backlinks-summary').textContent,
      'Связи related (1) очистятся автоматически при пересборке. Ручные [[wikilinks]] (1) останутся в тексте с предупреждением.',
    );
    const items = document.getElementById('delete-backlinks-list').childNodes;
    assert.equal(items.length, 2);
    assert.equal(items[0].dataset.deleteBacklinkId, 'alpha');
    assert.equal(items[0].dataset.deleteBacklinkKind, 'related');
    assert.equal(items[0].classList.contains('delete-backlink-related'), true);
    assert.match(items[0].textContent, /Alpha Tariffs/);
    assert.equal(items[1].dataset.deleteBacklinkId, 'gamma');
    assert.equal(items[1].dataset.deleteBacklinkKind, 'manual');
    assert.equal(items[1].classList.contains('delete-backlink-manual'), true);
    assert.match(items[1].textContent, /Gamma Ref/);

    fireEvent(document.getElementById('delete-cancel-button'), 'click');
    assert.equal(document.getElementById('delete-dialog').open, false);
    assert.equal(document.getElementById('delete-note-info').textContent, '');
    assert.equal(document.getElementById('delete-backlinks-summary').textContent, '');
    assert.equal(document.getElementById('delete-backlinks-list').childNodes.length, 0);
    assert.equal(document.getElementById('delete-error').hidden, true);
    assert.equal(document.getElementById('delete-error').textContent, '');
    assert.equal(mock.requests.filter((request) => request.method === 'DELETE').length, 0);
    assert.equal(document.getElementById('detail-view').hidden, false);
    assert.equal(document.getElementById('note-title').textContent, 'Beta Home');
  });

  const noLinksGraph = sampleGraph();
  noLinksGraph.edges = [];
  noLinksGraph.backlinks = {};
  const noLinksMock = createMockGithub({ graph: noLinksGraph });
  await withApp({ config: testConfig(), mock: noLinksMock }, async ({ document }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    fireEvent(
      byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'alpha'),
      'click',
    );
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Alpha Tariffs'
        && document.getElementById('note-delete-button').hidden === false,
      'alpha opened',
    );
    fireEvent(document.getElementById('note-delete-button'), 'click');
    assert.equal(document.getElementById('delete-backlinks-summary').textContent, 'Входящих ссылок нет.');
    assert.equal(document.getElementById('delete-backlinks-list').childNodes.length, 0);
    fireEvent(document.getElementById('delete-cancel-button'), 'click');
    assert.equal(document.getElementById('delete-dialog').open, false);
  });
});

test('app: successful delete cleans cache/graph, returns to list and triggers ingest rebuild', async () => {
  const mock = createMockGithub({
    onDispatch: (state) => {
      const updated = sampleGraph();
      updated.generated_at = '2026-12-30T11:00:00Z';
      updated.nodes = updated.nodes.filter((node) => node.id !== 'beta');
      updated.edges = updated.edges.filter((edge) => edge.from !== 'beta' && edge.to !== 'beta');
      updated.backlinks = {};
      state.graph = updated;
      state.graphSha = 'graph-sha-after-delete';
      state.runs = [{
        id: 88,
        status: 'completed',
        conclusion: 'success',
        created_at: new Date().toISOString(),
        html_url: 'https://github.com/example/actions/runs/88',
      }];
    },
  });

  const originalDeleteCachedNote = KbStorage.prototype.deleteCachedNote;
  const originalSaveGraph = KbStorage.prototype.saveGraph;
  const deleteCalls = [];
  const savedGraphs = [];
  KbStorage.prototype.deleteCachedNote = async function deleteCachedNoteSpy(path) {
    deleteCalls.push(path);
    return originalDeleteCachedNote.call(this, path);
  };
  KbStorage.prototype.saveGraph = async function saveGraphSpy(graph, sha) {
    savedGraphs.push(structuredClone(graph));
    return originalSaveGraph.call(this, graph, sha);
  };

  try {
    await withApp({ config: testConfig(), mock }, async ({ document }) => {
      await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
      savedGraphs.length = 0;
      deleteCalls.length = 0;

      fireEvent(
        byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'beta'),
        'click',
      );
      await waitFor(
        () => document.getElementById('note-title').textContent === 'Beta Home'
          && document.getElementById('note-delete-button').hidden === false
          && document.getElementById('note-delete-button').disabled === false,
        'beta opened',
      );
      fireEvent(document.getElementById('note-delete-button'), 'click');
      assert.equal(document.getElementById('delete-dialog').open, true);
      fireEvent(document.getElementById('delete-confirm-button'), 'click');

      await waitFor(
        () => document.getElementById('list-view').hidden === false
          && byClass(document, 'note-card-button').length === 2
          && document.getElementById('toast').textContent === 'Заметка удалена, graph.json обновлён.'
          && document.getElementById('ingest-button').disabled === false,
        'delete completed with rebuild',
      );

      const deletes = mock.requests.filter((request) => request.method === 'DELETE');
      assert.equal(deletes.length, 1);
      assert.equal(deletes[0].pathname, '/repos/SvinayaRulka/corp-kb/contents/notes/beta.md');
      assert.deepEqual(JSON.parse(deletes[0].body), {
        message: 'kb: delete note from ui',
        sha: 'beta-sha-1',
        branch: 'main',
      });
      assert.equal(mock.state.notes.has('notes/beta.md'), false);
      assert.equal(mock.state.notes.has('notes/alpha.md'), true);
      assert.equal(mock.state.notes.has('notes/gamma.md'), true);

      assert.deepEqual(deleteCalls, ['notes/beta.md']);
      assert.ok(savedGraphs.length >= 1, 'optimistic graph must be saved');
      const optimistic = savedGraphs[0];
      assert.deepEqual(optimistic.nodes.map((node) => node.id), ['alpha', 'gamma']);
      assert.deepEqual(optimistic.edges, [
        { from: 'alpha', to: 'gamma', type: 'manual', why: 'ручная связь' },
      ]);
      assert.equal(Object.prototype.hasOwnProperty.call(optimistic.backlinks || {}, 'beta'), false);
      assert.ok(!(optimistic.backlinks?.alpha || []).includes('beta'));

      assert.equal(document.getElementById('delete-dialog').open, false);
      assert.equal(document.getElementById('detail-view').hidden, true);
      assert.equal(document.getElementById('list-view').hidden, false);
      assert.equal(document.getElementById('note-delete-button').hidden, true);
      assert.deepEqual(noteCardTitles(document), ['Alpha Tariffs', 'Gamma Ref']);
      assert.match(document.getElementById('graph-meta').textContent, /заметок: 2/);
      assert.equal(document.getElementById('global-error').hidden, true);

      const dispatchIndex = mock.requests.findIndex((request) => request.method === 'POST'
        && request.pathname.endsWith('/actions/workflows/ingest.yml/dispatches'));
      const deleteIndex = mock.requests.findIndex((request) => request.method === 'DELETE');
      assert.ok(dispatchIndex > deleteIndex && deleteIndex > 0);
      assert.deepEqual(JSON.parse(mock.requests[dispatchIndex].body), { ref: 'main' });
      const runsAfter = mock.requests.slice(dispatchIndex + 1).filter((request) => request.method === 'GET'
        && request.pathname.endsWith('/actions/workflows/ingest.yml/runs'));
      assert.ok(runsAfter.length >= 1);
      const graphAfter = mock.requests.slice(dispatchIndex + 1).some((request) => request.method === 'GET'
        && request.pathname.endsWith('/contents/graph.json'));
      assert.equal(graphAfter, true);
      assert.ok(savedGraphs.length >= 2, 'refreshed graph after ingest must be saved');
    });
  } finally {
    KbStorage.prototype.deleteCachedNote = originalDeleteCachedNote;
    KbStorage.prototype.saveGraph = originalSaveGraph;
  }
});

test('app: delete 409 conflict stops safely without retry or cache cleanup', async () => {
  const mock = createMockGithub();
  const originalDeleteCachedNote = KbStorage.prototype.deleteCachedNote;
  const deleteCalls = [];
  KbStorage.prototype.deleteCachedNote = async function deleteCachedNoteSpy(path) {
    deleteCalls.push(path);
    return originalDeleteCachedNote.call(this, path);
  };
  try {
    await withApp({ config: testConfig(), mock }, async ({ document }) => {
      await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
      fireEvent(
        byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'beta'),
        'click',
      );
      await waitFor(
        () => document.getElementById('note-title').textContent === 'Beta Home'
          && document.getElementById('note-delete-button').disabled === false,
        'beta opened',
      );

      mock.state.notes.set('notes/beta.md', {
        sha: 'beta-sha-remote',
        content: '# Beta Home\n\nFresh remote version.\n',
      });
      fireEvent(document.getElementById('note-delete-button'), 'click');
      assert.equal(document.getElementById('delete-dialog').open, true);
      fireEvent(document.getElementById('delete-confirm-button'), 'click');

      const expected = 'Конфликт версий (409): заметка изменена в GitHub main. Обновите заметку и повторите удаление.';
      await waitFor(
        () => document.getElementById('delete-error').hidden === false
          && document.getElementById('delete-error').textContent === expected
          && document.getElementById('delete-confirm-button').disabled === false,
        '409 conflict reported',
      );
      assert.equal(document.getElementById('global-error').hidden, false);
      assert.equal(document.getElementById('global-error').textContent, expected);
      assert.equal(document.getElementById('detail-view').hidden, false);
      assert.equal(document.getElementById('note-title').textContent, 'Beta Home');
      assert.equal(document.getElementById('delete-dialog').open, true);
      assert.equal(mock.state.notes.get('notes/beta.md').sha, 'beta-sha-remote');
      assert.deepEqual(deleteCalls, []);

      const deletes = mock.requests.filter((request) => request.method === 'DELETE');
      assert.equal(deletes.length, 1);
      assert.equal(deletes[0].pathname, '/repos/SvinayaRulka/corp-kb/contents/notes/beta.md');
      assert.deepEqual(JSON.parse(deletes[0].body), {
        message: 'kb: delete note from ui',
        sha: 'beta-sha-1',
        branch: 'main',
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(mock.requests.filter((request) => request.method === 'DELETE').length, 1);
      assert.equal(mock.requests.some((request) => request.method === 'POST'
        && request.pathname.endsWith('/actions/workflows/ingest.yml/dispatches')), false);
    });
  } finally {
    KbStorage.prototype.deleteCachedNote = originalDeleteCachedNote;
  }
});

test('app: delete keeps deletion when rebuild dispatch is forbidden (403 soft fallback)', async () => {
  const mock = createMockGithub();
  mock.state.fail = ({ method, pathname }) => {
    if (method === 'POST' && pathname.endsWith('/actions/workflows/ingest.yml/dispatches')) {
      return jsonResponse(403, { message: 'Resource not accessible by personal access token' });
    }
    return null;
  };
  await withApp({ config: testConfig(), mock }, async ({ document }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    fireEvent(
      byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'beta'),
      'click',
    );
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Beta Home'
        && document.getElementById('note-delete-button').disabled === false,
      'beta opened',
    );
    fireEvent(document.getElementById('note-delete-button'), 'click');
    fireEvent(document.getElementById('delete-confirm-button'), 'click');

    await waitFor(
      () => document.getElementById('global-error').hidden === false
        && document.getElementById('global-error').textContent.includes('kb ingest')
        && document.getElementById('list-view').hidden === false,
      'soft fallback shown',
    );
    const errorText = document.getElementById('global-error').textContent;
    assert.match(errorText, /удалена из main/);
    assert.match(errorText, /graph\.json/);
    assert.match(errorText, /ссылки соседей/);
    assert.match(errorText, /kb ingest/);
    assert.match(errorText, /cron/);
    assert.equal(document.getElementById('detail-view').hidden, true);
    assert.equal(document.getElementById('delete-dialog').open, false);
    assert.equal(mock.state.notes.has('notes/beta.md'), false);
    assert.deepEqual(noteCardTitles(document), ['Alpha Tariffs', 'Gamma Ref']);
    assert.equal(mock.requests.filter((request) => request.method === 'DELETE').length, 1);
    assert.equal(mock.requests.filter((request) => request.method === 'POST'
      && request.pathname.endsWith('/actions/workflows/ingest.yml/dispatches')).length, 1);
  });
});

test('app: delete keeps deletion when rebuild run concludes failure (soft fallback)', async () => {
  const mock = createMockGithub({
    onDispatch: (state) => {
      state.runs = [{
        id: 91,
        status: 'completed',
        conclusion: 'failure',
        created_at: new Date().toISOString(),
        html_url: 'https://github.com/example/actions/runs/91',
      }];
    },
  });
  await withApp({ config: testConfig(), mock }, async ({ document }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    fireEvent(
      byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'beta'),
      'click',
    );
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Beta Home'
        && document.getElementById('note-delete-button').disabled === false,
      'beta opened',
    );
    fireEvent(document.getElementById('note-delete-button'), 'click');
    fireEvent(document.getElementById('delete-confirm-button'), 'click');

    await waitFor(
      () => document.getElementById('global-error').hidden === false
        && document.getElementById('global-error').textContent.includes('failure')
        && document.getElementById('list-view').hidden === false,
      'failure fallback shown',
    );
    const errorText = document.getElementById('global-error').textContent;
    assert.match(errorText, /удалена из main/);
    assert.match(errorText, /kb ingest/);
    assert.match(errorText, /cron/);
    assert.equal(mock.state.notes.has('notes/beta.md'), false);
    assert.deepEqual(noteCardTitles(document), ['Alpha Tariffs', 'Gamma Ref']);
    assert.equal(document.getElementById('delete-dialog').open, false);
    assert.equal(document.getElementById('detail-view').hidden, true);
    assert.equal(mock.requests.filter((request) => request.method === 'DELETE').length, 1);
    assert.equal(mock.requests.filter((request) => request.method === 'POST'
      && request.pathname.endsWith('/actions/workflows/ingest.yml/dispatches')).length, 1);
  });
});

test('app: logout closes delete dialog and clears its private fields', async () => {
  const mock = createMockGithub();
  await withApp({ config: testConfig(), mock }, async ({ document }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    fireEvent(
      byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'beta'),
      'click',
    );
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Beta Home'
        && document.getElementById('note-delete-button').disabled === false,
      'beta opened',
    );
    mock.state.notes.set('notes/beta.md', {
      sha: 'beta-sha-remote',
      content: '# Beta Home\n\nRemote change.\n',
    });
    fireEvent(document.getElementById('note-delete-button'), 'click');
    assert.equal(document.getElementById('delete-dialog').open, true);
    assert.notEqual(document.getElementById('delete-note-info').textContent, '');
    assert.notEqual(document.getElementById('delete-backlinks-summary').textContent, '');
    assert.ok(document.getElementById('delete-backlinks-list').childNodes.length > 0);

    fireEvent(document.getElementById('delete-confirm-button'), 'click');
    await waitFor(
      () => document.getElementById('delete-error').hidden === false,
      'delete error shown',
    );
    assert.equal(document.getElementById('delete-dialog').open, true);

    fireEvent(document.getElementById('logout-button'), 'click');
    await waitFor(
      () => document.getElementById('login-screen').hidden === false
        && document.getElementById('app-screen').hidden === true,
      'logout completed',
    );
    assert.equal(document.getElementById('delete-dialog').open, false);
    assert.equal(document.getElementById('delete-note-info').textContent, '');
    assert.equal(document.getElementById('delete-backlinks-summary').textContent, '');
    assert.equal(document.getElementById('delete-backlinks-list').childNodes.length, 0);
    assert.equal(document.getElementById('delete-error').textContent, '');
    assert.equal(document.getElementById('delete-error').hidden, true);
    assert.equal(document.getElementById('global-error').hidden, true);
    assert.equal(document.getElementById('note-delete-button').hidden, true);
    assert.equal(document.getElementById('note-delete-button').disabled, true);
  });
});

test('app: broken wikilink renders inert span and click does not fetch while live link works', async () => {
  const graph = sampleGraph();
  graph.nodes = graph.nodes.filter((node) => node.id !== 'beta');
  graph.edges = graph.edges.filter((edge) => edge.from !== 'beta' && edge.to !== 'beta');
  graph.backlinks = {};
  const mock = createMockGithub({ graph, notes: sampleNotes() });
  await withApp({ config: testConfig(), mock }, async ({ document }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 2, 'graph loaded');
    fireEvent(
      byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'alpha'),
      'click',
    );
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Alpha Tariffs'
        && byClass(document, 'wikilink').length >= 2,
      'alpha opened',
    );

    const wikilinks = byClass(document, 'wikilink');
    const broken = wikilinks.find((element) => element.classList.contains('is-broken'));
    assert.ok(broken, 'missing wikilink must render broken');
    assert.equal(broken.localName, 'span');
    assert.equal(broken.getAttribute('class'), 'wikilink is-broken');
    assert.equal(broken.getAttribute('data-broken-note-id'), 'beta');
    assert.equal(broken.getAttribute('data-note-id'), null);
    assert.equal(broken.getAttribute('title'), 'Заметка удалена или не найдена');
    assert.equal(broken.textContent, 'Beta link');
    assert.equal(wikilinks.filter((element) => element.classList.contains('is-broken')).length, 1);

    const gammaLink = wikilinks.find((element) => element.getAttribute('data-note-id') === 'gamma');
    assert.ok(gammaLink);
    assert.equal(gammaLink.localName, 'button');
    assert.equal(gammaLink.classList.contains('is-broken'), false);
    assert.equal(gammaLink.textContent, 'gamma');

    const requestsBefore = mock.requests.length;
    fireEvent(broken, 'click');
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(mock.requests.length, requestsBefore);
    assert.equal(document.getElementById('note-title').textContent, 'Alpha Tariffs');
    assert.equal(document.getElementById('detail-view').hidden, false);
    assert.equal(document.getElementById('editor-view').hidden, true);

    fireEvent(gammaLink, 'click');
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Gamma Ref'
        && document.getElementById('note-body').textContent.includes('Gamma content.'),
      'gamma opened',
    );
    assert.ok(mock.requests.some((request) => request.method === 'GET'
      && request.pathname.endsWith('/contents/notes/gamma.md')));
  });
});

test('app: delete dialog cancel/close clears fields and blocks Escape while DELETE is in flight', async () => {
  const mock = createMockGithub();
  let releaseDelete;
  const deleteStarted = new Promise((resolve) => {
    mock.state.fail = ({ method, pathname }) => {
      if (method === 'DELETE' && pathname.endsWith('/contents/notes/beta.md')) {
        resolve();
        return new Promise((done) => {
          releaseDelete = () => {
            mock.state.fail = null;
            done(null);
          };
        });
      }
      return null;
    };
  });

  await withApp({ config: testConfig(), mock }, async ({ document }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    fireEvent(
      byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'beta'),
      'click',
    );
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Beta Home'
        && document.getElementById('note-delete-button').disabled === false,
      'beta opened',
    );

    const dialog = document.getElementById('delete-dialog');
    fireEvent(document.getElementById('note-delete-button'), 'click');
    assert.equal(dialog.open, true);
    assert.notEqual(document.getElementById('delete-note-info').textContent, '');
    assert.notEqual(document.getElementById('delete-backlinks-summary').textContent, '');
    assert.ok(document.getElementById('delete-backlinks-list').childNodes.length > 0);

    // Not in flight: cancel is not prevented, native close clears private fields
    const idleCancel = {
      type: 'cancel',
      cancelable: true,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    dialog.dispatchEvent(idleCancel);
    assert.equal(idleCancel.defaultPrevented, false);

    dialog.open = false;
    fireEvent(dialog, 'close');
    assert.equal(document.getElementById('delete-note-info').textContent, '');
    assert.equal(document.getElementById('delete-backlinks-summary').textContent, '');
    assert.equal(document.getElementById('delete-backlinks-list').childNodes.length, 0);
    assert.equal(document.getElementById('delete-error').textContent, '');
    assert.equal(document.getElementById('delete-error').hidden, true);

    // Re-open and start DELETE
    fireEvent(document.getElementById('note-delete-button'), 'click');
    assert.equal(dialog.open, true);
    fireEvent(document.getElementById('delete-confirm-button'), 'click');
    await deleteStarted;

    assert.equal(document.getElementById('note-delete-button').disabled, true);
    assert.equal(document.getElementById('delete-confirm-button').disabled, true);
    assert.equal(document.getElementById('delete-cancel-button').disabled, true);

    const inFlightCancel = {
      type: 'cancel',
      cancelable: true,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    dialog.dispatchEvent(inFlightCancel);
    assert.equal(inFlightCancel.defaultPrevented, true);

    releaseDelete();
    await waitFor(
      () => document.getElementById('list-view').hidden === false
        && dialog.open === false
        && byClass(document, 'note-card-button').length === 2,
      'delete finished',
    );
  });
});

test('app: double confirmDelete while DELETE is in flight sends only one DELETE', async () => {
  const mock = createMockGithub();
  let releaseDelete;
  const deleteStarted = new Promise((resolve) => {
    mock.state.fail = ({ method, pathname }) => {
      if (method === 'DELETE' && pathname.endsWith('/contents/notes/beta.md')) {
        resolve();
        return new Promise((done) => {
          releaseDelete = () => {
            mock.state.fail = null;
            done(null);
          };
        });
      }
      return null;
    };
  });

  await withApp({ config: testConfig(), mock }, async ({ document }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    fireEvent(
      byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'beta'),
      'click',
    );
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Beta Home'
        && document.getElementById('note-delete-button').disabled === false,
      'beta opened',
    );

    fireEvent(document.getElementById('note-delete-button'), 'click');
    const confirmButton = document.getElementById('delete-confirm-button');
    fireEvent(confirmButton, 'click');
    await deleteStarted;

    // Repeated confirmDelete and openDeleteDialog calls during flight must be ignored
    fireEvent(confirmButton, 'click');
    fireEvent(confirmButton, 'click');
    fireEvent(document.getElementById('note-delete-button'), 'click');
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(mock.requests.filter((request) => request.method === 'DELETE').length, 1);

    releaseDelete();
    await waitFor(
      () => document.getElementById('list-view').hidden === false
        && byClass(document, 'note-card-button').length === 2,
      'single delete finished',
    );
    assert.equal(mock.requests.filter((request) => request.method === 'DELETE').length, 1);
  });
});

test('app: logout during in-flight DELETE leaves DOM and storage empty without triggering ingest', async () => {
  const mock = createMockGithub();
  let releaseDelete;
  const deleteStarted = new Promise((resolve) => {
    mock.state.fail = ({ method, pathname }) => {
      if (method === 'DELETE' && pathname.endsWith('/contents/notes/beta.md')) {
        resolve();
        return new Promise((done) => {
          releaseDelete = () => {
            mock.state.fail = null;
            done(null);
          };
        });
      }
      return null;
    };
  });

  await withApp({ config: testConfig(), mock }, async ({ document, localStorage }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    fireEvent(
      byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'beta'),
      'click',
    );
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Beta Home'
        && document.getElementById('note-delete-button').disabled === false,
      'beta opened',
    );

    fireEvent(document.getElementById('note-delete-button'), 'click');
    fireEvent(document.getElementById('delete-confirm-button'), 'click');
    await deleteStarted;

    fireEvent(document.getElementById('logout-button'), 'click');
    await waitFor(
      () => document.getElementById('login-screen').hidden === false
        && document.getElementById('app-screen').hidden === true,
      'logout completed during delete',
    );

    releaseDelete();
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.equal(document.getElementById('login-screen').hidden, false);
    assert.equal(document.getElementById('app-screen').hidden, true);
    assert.equal(document.getElementById('delete-dialog').open, false);
    assert.equal(document.getElementById('notes-list').childNodes.length, 0);
    assert.equal(document.getElementById('note-title').textContent, '');
    assert.equal(document.getElementById('note-body').childNodes.length, 0);
    assert.equal(document.getElementById('editor-textarea').value, '');
    assert.equal(document.getElementById('global-error').hidden, true);
    assert.equal(localStorage.getItem(CONFIG_STORAGE_KEY), null);
    assert.equal(
      mock.requests.some((request) => request.method === 'POST'
        && request.pathname.endsWith('/actions/workflows/ingest.yml/dispatches')),
      false,
    );
  });
});

test('app: successful delete clears hidden note and editor draft DOM fields', async () => {
  const mock = createMockGithub({
    onDispatch: (state) => {
      const updated = sampleGraph();
      updated.nodes = updated.nodes.filter((node) => node.id !== 'beta');
      updated.edges = updated.edges.filter((edge) => edge.from !== 'beta' && edge.to !== 'beta');
      updated.backlinks = {};
      state.graph = updated;
      state.graphSha = 'graph-sha-after-delete';
      state.runs = [{
        id: 101,
        status: 'completed',
        conclusion: 'success',
        created_at: new Date().toISOString(),
      }];
    },
  });

  await withApp({ config: testConfig(), mock }, async ({ document }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    fireEvent(
      byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'beta'),
      'click',
    );
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Beta Home'
        && document.getElementById('note-delete-button').disabled === false,
      'beta opened',
    );

    // Leave an unsaved draft and conflict artifacts in hidden editor DOM
    fireEvent(document.getElementById('note-edit-button'), 'click');
    document.getElementById('editor-textarea').value = '# Beta Home\n\nНесохранённый приватный черновик.\n';
    document.getElementById('conflict-local').textContent = 'local draft';
    document.getElementById('conflict-remote').textContent = 'remote draft';
    fireEvent(document.getElementById('editor-cancel-button'), 'click');
    await waitFor(() => document.getElementById('detail-view').hidden === false, 'back to detail');
    assert.match(document.getElementById('editor-textarea').value, /Несохранённый приватный черновик/);

    fireEvent(document.getElementById('note-delete-button'), 'click');
    fireEvent(document.getElementById('delete-confirm-button'), 'click');
    await waitFor(
      () => document.getElementById('list-view').hidden === false
        && byClass(document, 'note-card-button').length === 2,
      'delete completed',
    );

    assert.equal(document.getElementById('note-title').textContent, '');
    assert.equal(document.getElementById('note-meta').childNodes.length, 0);
    assert.equal(document.getElementById('note-body').childNodes.length, 0);
    assert.equal(document.getElementById('note-outgoing-list').childNodes.length, 0);
    assert.equal(document.getElementById('note-incoming-list').childNodes.length, 0);
    assert.equal(document.getElementById('note-graph').childNodes.length, 0);
    assert.equal(document.getElementById('editor-textarea').value, '');
    assert.equal(document.getElementById('editor-path').textContent, '');
    assert.equal(document.getElementById('editor-status').textContent, '');
    assert.equal(document.getElementById('editor-status').hidden, true);
    assert.equal(document.getElementById('conflict-panel').hidden, true);
    assert.equal(document.getElementById('conflict-local').textContent, '');
    assert.equal(document.getElementById('conflict-remote').textContent, '');
    assert.equal(document.getElementById('note-delete-button').hidden, true);
    assert.equal(document.getElementById('note-delete-button').disabled, true);
  });
});

test('app: post-delete skips dispatch offline and shows soft fallback', async () => {
  const mock = createMockGithub();
  let releaseDelete;
  const deleteStarted = new Promise((resolve) => {
    mock.state.fail = ({ method, pathname }) => {
      if (method === 'DELETE' && pathname.endsWith('/contents/notes/beta.md')) {
        resolve();
        return new Promise((done) => {
          releaseDelete = () => {
            mock.state.fail = null;
            done(null);
          };
        });
      }
      return null;
    };
  });

  await withApp({ config: testConfig(), mock }, async ({ document, window, navigator }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    fireEvent(
      byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'beta'),
      'click',
    );
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Beta Home'
        && document.getElementById('note-delete-button').disabled === false,
      'beta opened',
    );

    fireEvent(document.getElementById('note-delete-button'), 'click');
    fireEvent(document.getElementById('delete-confirm-button'), 'click');
    await deleteStarted;

    navigator.onLine = false;
    fireWindowEvent(window, 'offline');
    releaseDelete();

    await waitFor(
      () => document.getElementById('list-view').hidden === false
        && document.getElementById('global-error').hidden === false
        && document.getElementById('global-error').textContent.includes('удалена из main'),
      'offline post-delete fallback shown',
    );
    const errorText = document.getElementById('global-error').textContent;
    assert.match(errorText, /kb ingest/);
    assert.match(errorText, /cron/);
    assert.equal(mock.state.notes.has('notes/beta.md'), false);
    assert.deepEqual(noteCardTitles(document), ['Alpha Tariffs', 'Gamma Ref']);
    assert.equal(
      mock.requests.some((request) => request.method === 'POST'
        && request.pathname.endsWith('/actions/workflows/ingest.yml/dispatches')),
      false,
    );
  });
});

test('app: post-delete skips parallel dispatch while manual runIngest is active', async () => {
  const mock = createMockGithub();
  mock.state.fail = ({ method, pathname, init, state }) => {
    if (method === 'GET' && pathname.endsWith('/actions/workflows/ingest.yml/runs') && state.dispatched) {
      return hangUntilAborted(init, state);
    }
    return null;
  };

  await withApp({ config: testConfig(), mock }, async ({ document }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    fireEvent(document.getElementById('ingest-button'), 'click');
    await waitFor(
      () => mock.state.hungSignal && document.getElementById('ingest-button').disabled === true,
      'manual ingest polling hung',
    );

    fireEvent(
      byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'beta'),
      'click',
    );
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Beta Home'
        && document.getElementById('note-delete-button').disabled === false,
      'beta opened',
    );

    fireEvent(document.getElementById('note-delete-button'), 'click');
    fireEvent(document.getElementById('delete-confirm-button'), 'click');
    await waitFor(
      () => document.getElementById('list-view').hidden === false
        && document.getElementById('delete-dialog').open === false
        && document.getElementById('global-error').hidden === false
        && document.getElementById('global-error').textContent.includes('уже идёт'),
      'parallel ingest prevented',
    );

    const errorText = document.getElementById('global-error').textContent;
    assert.match(errorText, /удалена из main/);
    assert.match(errorText, /graph\.json/);
    assert.match(errorText, /kb ingest/);
    assert.equal(mock.state.notes.has('notes/beta.md'), false);
    assert.equal(document.getElementById('ingest-button').disabled, true);
    assert.equal(
      mock.requests.filter((request) => request.method === 'POST'
        && request.pathname.endsWith('/actions/workflows/ingest.yml/dispatches')).length,
      1,
    );

    fireEvent(document.getElementById('logout-button'), 'click');
    await waitFor(
      () => document.getElementById('login-screen').hidden === false
        && mock.state.hungSignal.aborted === true
        && document.getElementById('ingest-button').disabled === false,
      'logout aborted manual ingest',
    );
  });
});

test('app: logout during runPostDeleteIngest polling aborts its AbortSignal', async () => {
  const mock = createMockGithub();
  mock.state.fail = ({ method, pathname, init, state }) => {
    if (method === 'GET' && pathname.endsWith('/actions/workflows/ingest.yml/runs') && state.dispatched) {
      return hangUntilAborted(init, state);
    }
    return null;
  };

  await withApp({ config: testConfig(), mock }, async ({ document, localStorage }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    fireEvent(
      byClass(document, 'note-card-button').find((button) => button.dataset.noteId === 'beta'),
      'click',
    );
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Beta Home'
        && document.getElementById('note-delete-button').disabled === false,
      'beta opened',
    );

    fireEvent(document.getElementById('note-delete-button'), 'click');
    fireEvent(document.getElementById('delete-confirm-button'), 'click');

    await waitFor(
      () => mock.state.hungSignal
        && document.getElementById('delete-dialog').open === false
        && document.getElementById('list-view').hidden === false
        && document.getElementById('ingest-button').disabled === true,
      'post-delete ingest polling hung with button disabled',
    );

    fireEvent(document.getElementById('logout-button'), 'click');
    await waitFor(
      () => document.getElementById('login-screen').hidden === false
        && document.getElementById('app-screen').hidden === true
        && mock.state.hungSignal.aborted === true
        && document.getElementById('ingest-button').disabled === false,
      'logout aborted post-delete ingest poll',
    );
    assert.equal(localStorage.getItem(CONFIG_STORAGE_KEY), null);
    assert.equal(document.getElementById('global-error').hidden, true);
  });
});

test('app: view switcher toggles list, cards and global graph with node preview and detail-to-graph jump', async () => {
  await withApp({ config: testConfig() }, async ({ document }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');

    const list = document.getElementById('notes-list');
    assert.equal(list.classList.contains('is-index'), true);
    assert.equal(document.getElementById('notes-index-header').hidden, false);
    assert.equal(document.getElementById('global-graph-view').hidden, true);

    // Switch to Cards
    fireEvent(document.getElementById('view-mode-cards'), 'click');
    assert.equal(list.classList.contains('is-cards'), true);
    assert.equal(document.getElementById('notes-index-header').hidden, true);
    assert.equal(byClass(document, 'scard').length, 3);
    assert.equal(byClass(document, 'scard').filter((el) => el.classList.contains('is-pending')).length, 1);

    // Switch to Global Graph
    fireEvent(document.getElementById('view-mode-graph'), 'click');
    assert.equal(document.getElementById('global-graph-view').hidden, false);
    assert.equal(list.hidden, true);
    assert.equal(document.getElementById('quick-capture-strip').hidden, true);
    assert.equal(document.getElementById('global-graph-hud').textContent, '3 узлов · 2 связей');
    assert.equal(document.getElementById('global-graph-card').hidden, false);

    // Click a different node to select it, then open via card button
    const gammaNode = allElements(document.getElementById('global-graph-stage')).find(
      (el) => el.localName === 'g' && el.getAttribute('data-graph-node-id') === 'gamma',
    );
    assert.ok(gammaNode, 'gamma node must exist in global graph');
    fireEvent(gammaNode, 'click');
    assert.equal(document.getElementById('global-graph-card-title').textContent, 'Gamma Ref');
    assert.match(document.getElementById('global-graph-card-meta').textContent, /→ 0 исх. · ← 1 бэклинков/);

    fireEvent(document.getElementById('global-graph-open-button'), 'click');
    await waitFor(
      () => document.getElementById('detail-view').hidden === false
        && document.getElementById('note-title').textContent === 'Gamma Ref',
      'gamma opened from global graph card',
    );

    // Jump back to global graph focused on active note
    fireEvent(document.getElementById('note-show-in-graph-button'), 'click');
    assert.equal(document.getElementById('list-view').hidden, false);
    assert.equal(document.getElementById('global-graph-view').hidden, false);
    assert.equal(document.getElementById('global-graph-card-title').textContent, 'Gamma Ref');

    // Switch back to Index List
    fireEvent(document.getElementById('view-mode-list'), 'click');
    assert.equal(document.getElementById('global-graph-view').hidden, true);
    assert.equal(list.hidden, false);
    assert.equal(list.classList.contains('is-index'), true);
  });
});

test('app: sidebar navigation filters pending_ai, topics and tags and toggles trees', async () => {
  await withApp({ config: testConfig() }, async ({ document }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');

    assert.equal(document.getElementById('nav-count-all').textContent, '3');
    assert.equal(document.getElementById('nav-count-pending').textContent, '1');
    assert.equal(document.getElementById('nav-pending-dot').hidden, false);

    // Filter to Входящие · AI
    fireEvent(document.getElementById('nav-pending'), 'click');
    assert.deepEqual(noteCardTitles(document), ['Beta Home']);
    assert.equal(document.getElementById('workspace-kicker').textContent, 'Входящие · AI');
    assert.equal(document.getElementById('clear-filters-button').hidden, false);

    // Select topic from sidebar tree
    const financeTopic = allElements(document.getElementById('sidebar-topics-list')).find(
      (el) => el.getAttribute('data-sidebar-topic') === 'finance',
    );
    assert.ok(financeTopic);
    fireEvent(financeTopic, 'click');
    assert.deepEqual(noteCardTitles(document), ['Gamma Ref']);
    assert.equal(document.getElementById('workspace-kicker').textContent, 'Финансы');

    // Expand tags tree and select #ai
    assert.equal(document.getElementById('sidebar-tags-list').hidden, true);
    fireEvent(document.getElementById('tree-tags-toggle'), 'click');
    assert.equal(document.getElementById('sidebar-tags-list').hidden, false);
    const aiTag = allElements(document.getElementById('sidebar-tags-list')).find(
      (el) => el.getAttribute('data-sidebar-tag') === 'ai',
    );
    assert.ok(aiTag);
    fireEvent(aiTag, 'click');
    assert.deepEqual(noteCardTitles(document), ['Alpha Tariffs']);
    assert.equal(document.getElementById('workspace-kicker').textContent, '#ai');

    // Return to Все заметки
    fireEvent(document.getElementById('nav-all'), 'click');
    assert.equal(noteCardTitles(document).length, 3);
    assert.equal(document.getElementById('workspace-kicker').textContent, 'Все заметки');

    // Mobile drawer open and Escape close
    fireEvent(document.getElementById('mobile-menu-button'), 'click');
    assert.equal(document.getElementById('sidebar').classList.contains('is-open'), true);
    assert.equal(document.getElementById('sidebar-scrim').hidden, false);
    fireEvent(document, 'keydown', { key: 'Escape' });
    assert.equal(document.getElementById('sidebar').classList.contains('is-open'), false);
    assert.equal(document.getElementById('sidebar-scrim').hidden, true);
  });
});

test('app: inline quick capture saves to inbox online and queues offline', async () => {
  await withApp({ config: testConfig() }, async ({ document, window, navigator, mock }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');

    const input = document.getElementById('quick-capture-input');
    input.value = 'Быстрая мысль одной строкой';
    fireEvent(document.getElementById('quick-capture-form'), 'submit');
    await waitFor(() => mock.state.inbox.size === 1 && input.value === '', 'inline capture saved');

    const [, saved] = [...mock.state.inbox.entries()][0];
    assert.match(saved.content, /Быстрая мысль одной строкой/);
    assert.match(saved.content, /source: manual/);
    assert.match(saved.content, /device: ui/);

    navigator.onLine = false;
    fireWindowEvent(window, 'offline');
    input.value = 'Офлайн быстрая мысль';
    fireEvent(document.getElementById('quick-capture-form'), 'submit');
    await waitFor(
      () => document.getElementById('outbox-count').textContent === '1' && input.value === '',
      'inline offline capture queued',
    );
  });
});

test('app: detail view mobile tabs, wikilink history back and theme toggle cycle', async () => {
  await withApp({ config: testConfig() }, async ({ document, localStorage, mock }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');

    // Theme toggle cycle: auto -> light -> dark -> auto
    const themeBtn = document.querySelector('.theme-toggle-button');
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    assert.equal(document.documentElement.dataset.theme, undefined);
    fireEvent(themeBtn, 'click');
    assert.equal(document.documentElement.dataset.theme, 'light');
    assert.equal(metaTheme.getAttribute('content'), '#FFFFFF');
    assert.equal(localStorage.getItem('corp_kb_theme_v1'), 'light');
    fireEvent(themeBtn, 'click');
    assert.equal(document.documentElement.dataset.theme, 'dark');
    assert.equal(metaTheme.getAttribute('content'), '#0A0A0A');
    assert.equal(localStorage.getItem('corp_kb_theme_v1'), 'dark');
    fireEvent(themeBtn, 'click');
    assert.equal(document.documentElement.dataset.theme, undefined);
    assert.equal(localStorage.getItem('corp_kb_theme_v1'), 'auto');

    // Open alpha, follow wikilink to beta, test mobile tabs & history back
    const alphaBtn = byClass(document, 'note-card-button').find((b) => b.dataset.noteId === 'alpha');
    fireEvent(alphaBtn, 'click');
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Alpha Tariffs'
        && byClass(document, 'wikilink').length >= 2,
      'alpha opened',
    );
    assert.equal(document.getElementById('note-history-back-button').hidden, true);
    assert.equal(document.getElementById('detail-tab-relations').textContent, 'Связи (2)');

    fireEvent(document.getElementById('detail-tab-relations'), 'click');
    assert.equal(document.getElementById('detail-view').classList.contains('is-relations-tab'), true);
    fireEvent(document.getElementById('detail-tab-doc'), 'click');
    assert.equal(document.getElementById('detail-view').classList.contains('is-relations-tab'), false);

    const betaLink = byClass(document, 'wikilink').find((b) => b.dataset.noteId === 'beta');
    fireEvent(betaLink, 'click');
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Beta Home'
        && document.getElementById('note-body').textContent.includes('Back to')
        && document.getElementById('note-edit-button').hidden === false,
      'beta opened',
    );
    assert.equal(document.getElementById('note-history-back-button').hidden, false);

    const alphaGetsBefore = mock.requests.filter(
      (r) => r.method === 'GET' && r.pathname.endsWith('/contents/notes/alpha.md'),
    ).length;
    fireEvent(document.getElementById('note-history-back-button'), 'click');
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Alpha Tariffs'
        && document.getElementById('note-history-back-button').hidden === true
        && mock.requests.filter((r) => r.method === 'GET' && r.pathname.endsWith('/contents/notes/alpha.md')).length > alphaGetsBefore,
      'returned to alpha',
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(document.getElementById('note-history-back-button').hidden, true);
  });
});

test('app: note without frontmatter title uses Markdown H1 heading as detail title', async () => {
  const notes = sampleNotes();
  notes['notes/gamma.md'] = {
    sha: 'gamma-sha-h1',
    content: ['---', 'topic: finance', '---', '', '# Custom Markdown Heading', '', 'Body text.', ''].join('\n'),
  };
  const mock = createMockGithub({ notes });
  await withApp({ config: testConfig(), mock }, async ({ document }) => {
    await waitFor(() => byClass(document, 'note-card-button').length === 3, 'graph loaded');
    const gammaBtn = byClass(document, 'note-card-button').find((b) => b.dataset.noteId === 'gamma');
    fireEvent(gammaBtn, 'click');
    await waitFor(
      () => document.getElementById('note-title').textContent === 'Custom Markdown Heading',
      'detail title extracted from markdown H1',
    );
  });
});
