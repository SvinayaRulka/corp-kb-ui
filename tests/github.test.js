import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeBase64, encodeBase64 } from '../js/base64.js';
import {
  API_BASE_URL,
  API_VERSION,
  DELETE_COMMIT_MESSAGE,
  GitHubApiError,
  INBOX_COMMIT_MESSAGE,
  INGEST_WORKFLOW_FILE,
  UPDATE_COMMIT_MESSAGE,
  assertNotePath,
  createAbortError,
  createInboxFile,
  deleteNoteFile,
  fetchFile,
  fetchGraph,
  isShaMismatchMessage,
  listIngestRuns,
  pollIngestRun,
  triggerIngestWorkflow,
  updateNoteFile,
  validateInboxFilename,
} from '../js/github.js';

const TOKEN = 'test-pat-token-not-a-secret';

function baseConfig(overrides = {}) {
  return {
    owner: 'SvinayaRulka',
    repo: 'corp-kb',
    branch: 'main',
    token: TOKEN,
    ...overrides,
  };
}

function makeResponse(status, body, headers = {}) {
  const headerMap = new Map(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), String(value)]),
  );
  const text = body === undefined ? '' : (typeof body === 'string' ? body : JSON.stringify(body));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        return headerMap.get(String(name).toLowerCase()) ?? null;
      },
    },
    async text() {
      return text;
    },
  };
}

function createFetchMock(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const call = {
      url,
      init,
      headers: init.headers,
      method: init.method,
      cache: init.cache,
      body: init.body ? JSON.parse(init.body) : null,
    };
    calls.push(call);
    return handler(call, calls.length);
  };
  return { fetchImpl, calls };
}

function assertRequestHeaders(call, { hasBody = false } = {}) {
  assert.equal(call.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(call.headers.Accept, 'application/vnd.github+json');
  assert.equal(call.headers['X-GitHub-Api-Version'], API_VERSION);
  assert.equal(call.cache, 'no-store');
  if (hasBody) assert.equal(call.headers['Content-Type'], 'application/json');
  else assert.equal(call.headers['Content-Type'], undefined);
}

test('github: constants', () => {
  assert.equal(API_BASE_URL, 'https://api.github.com');
  assert.equal(API_VERSION, '2022-11-28');
  assert.equal(INGEST_WORKFLOW_FILE, 'ingest.yml');
  assert.equal(INBOX_COMMIT_MESSAGE, 'kb: capture from ui');
  assert.equal(UPDATE_COMMIT_MESSAGE, 'kb: update note from ui');
  assert.equal(DELETE_COMMIT_MESSAGE, 'kb: delete note from ui');
});

test('github: assertNotePath enforces notes/*.md allowlist', () => {
  assert.equal(assertNotePath('notes/example.md'), 'notes/example.md');
  assert.equal(assertNotePath('notes/2026-12-30-a_b.c-1.md'), 'notes/2026-12-30-a_b.c-1.md');
  const invalidPaths = [
    '',
    null,
    undefined,
    'graph.json',
    '.github/workflows/ingest.yml',
    '../secret.md',
    'notes/../secret.md',
    'notes/sub/nested.md',
    'notes/.hidden.md',
    'notes/a..md',
    'notes/a.txt',
    'notes/a b.md',
    'notes/',
    '/notes/a.md',
    'inbox/a.md',
    'notes/файл.md',
  ];
  for (const invalidPath of invalidPaths) {
    assert.throws(
      () => assertNotePath(invalidPath),
      (error) => {
        assert.ok(error instanceof GitHubApiError);
        assert.equal(error.status, 0);
        assert.equal(error.code, 'invalid_path');
        assert.equal(error.message, 'Недопустимый путь заметки');
        return true;
      },
      `expected invalid path rejection for ${String(invalidPath)}`,
    );
  }
});

test('github: updateNoteFile rejects unsafe paths before fetch', async () => {
  for (const badPath of ['.github/workflows/ingest.yml', '../secret.md', 'graph.json', '']) {
    const mock = createFetchMock(() => makeResponse(200, {}));
    await assert.rejects(
      updateNoteFile(baseConfig(), badPath, 'x', 'sha-1', 'msg', { fetchImpl: mock.fetchImpl }),
      (error) => error instanceof GitHubApiError && error.code === 'invalid_path' && error.status === 0,
    );
    assert.equal(mock.calls.length, 0, `unsafe path ${badPath} must not trigger fetch`);
  }
});

test('github: fetchFile sends headers and decodes base64 with newlines', async () => {
  const text = 'Привет\nмир';
  const encoded = encodeBase64(text);
  const responseContent = `${encoded.slice(0, 6)}\n${encoded.slice(6)}\n`;
  const mock = createFetchMock(() => makeResponse(200, {
    sha: 'sha-1',
    path: 'notes/example.md',
    size: Buffer.byteLength(text, 'utf8'),
    content: responseContent,
    encoding: 'base64',
  }));

  const result = await fetchFile(baseConfig(), 'notes/example.md', { fetchImpl: mock.fetchImpl });
  assert.equal(mock.calls.length, 1);
  const call = mock.calls[0];
  assert.equal(call.method, 'GET');
  assert.equal(call.url, 'https://api.github.com/repos/SvinayaRulka/corp-kb/contents/notes/example.md?ref=main');
  assertRequestHeaders(call);
  assert.equal(result.content, text);
  assert.equal(result.sha, 'sha-1');
  assert.equal(result.path, 'notes/example.md');
  assert.equal(result.viaBlob, false);
});

test('github: fetchFile falls back to Git Blobs for large/truncated files', async () => {
  const bigText = 'Большой файл заметки\n'.repeat(500);
  const mock = createFetchMock((call) => {
    if (call.url.includes('/contents/notes/big.md')) {
      return makeResponse(200, {
        sha: 'blob-sha-123',
        path: 'notes/big.md',
        size: 1500000,
        content: '',
        encoding: 'none',
      });
    }
    if (call.url.endsWith('/git/blobs/blob-sha-123')) {
      return makeResponse(200, {
        sha: 'blob-sha-123',
        size: 1500000,
        encoding: 'base64',
        content: encodeBase64(bigText),
      });
    }
    return makeResponse(404, { message: 'Not Found' });
  });

  const result = await fetchFile(baseConfig(), 'notes/big.md', { fetchImpl: mock.fetchImpl });
  assert.equal(mock.calls.length, 2);
  assert.equal(
    mock.calls[1].url,
    'https://api.github.com/repos/SvinayaRulka/corp-kb/git/blobs/blob-sha-123',
  );
  assertRequestHeaders(mock.calls[1]);
  assert.equal(result.content, bigText);
  assert.equal(result.sha, 'blob-sha-123');
  assert.equal(result.viaBlob, true);
});

test('github: fetchFile handles legitimately empty file without blob call', async () => {
  const mock = createFetchMock(() => makeResponse(200, {
    sha: 'empty-sha',
    path: 'notes/empty.md',
    size: 0,
    content: '',
    encoding: 'base64',
  }));
  const result = await fetchFile(baseConfig(), 'notes/empty.md', { fetchImpl: mock.fetchImpl });
  assert.equal(mock.calls.length, 1);
  assert.equal(result.content, '');
  assert.equal(result.viaBlob, false);
});

test('github: fetchGraph parses JSON and validates nodes', async () => {
  const graph = {
    schema_version: 1,
    generated_at: '2026-12-30T10:00:00Z',
    nodes: [{ id: 'n1', title: 'Заметка' }],
    edges: [],
    backlinks: {},
  };
  const mock = createFetchMock(() => makeResponse(200, {
    sha: 'graph-sha',
    path: 'graph.json',
    content: encodeBase64(JSON.stringify(graph)),
    encoding: 'base64',
  }));
  const result = await fetchGraph(baseConfig(), { fetchImpl: mock.fetchImpl });
  assert.equal(result.sha, 'graph-sha');
  assert.deepEqual(result.graph, graph);
  assert.ok(mock.calls[0].url.startsWith(`${API_BASE_URL}/repos/SvinayaRulka/corp-kb/contents/graph.json?ref=main`));

  const badJson = createFetchMock(() => makeResponse(200, {
    sha: 'bad',
    path: 'graph.json',
    content: encodeBase64('{oops'),
    encoding: 'base64',
  }));
  await assert.rejects(
    fetchGraph(baseConfig(), { fetchImpl: badJson.fetchImpl }),
    (error) => error instanceof GitHubApiError && error.code === 'invalid_graph',
  );

  const badShape = createFetchMock(() => makeResponse(200, {
    sha: 'bad-shape',
    path: 'graph.json',
    content: encodeBase64(JSON.stringify({ nodes: 'nope' })),
    encoding: 'base64',
  }));
  await assert.rejects(
    fetchGraph(baseConfig(), { fetchImpl: badShape.fetchImpl }),
    (error) => error instanceof GitHubApiError && error.code === 'invalid_graph',
  );
});

test('github: conditional graph requests forward ETag and accept 304 without parsing', async () => {
  const graph = { nodes: [], generated_at: 'same' };
  const mock = createFetchMock((call) => call.headers['If-None-Match']
    ? makeResponse(304, undefined, { etag: '"graph-v1"' })
    : makeResponse(200, {
      sha: 'graph-sha', path: 'graph.json', content: encodeBase64(JSON.stringify(graph)), encoding: 'base64',
    }, { etag: '"graph-v1"' }));
  const first = await fetchGraph(baseConfig(), { fetchImpl: mock.fetchImpl });
  assert.deepEqual(first, { graph, sha: 'graph-sha', etag: '"graph-v1"' });
  const unchanged = await fetchGraph(baseConfig(), { fetchImpl: mock.fetchImpl, etag: first.etag });
  assert.deepEqual(unchanged, { notModified: true, etag: '"graph-v1"' });
  assert.equal(mock.calls[1].headers['If-None-Match'], '"graph-v1"');
});

test('github: file ETag is absent from Git Blob fallback request', async () => {
  const mock = createFetchMock((call) => call.url.includes('/contents/')
    ? makeResponse(200, { sha: 'blob-sha', path: 'notes/big.md', size: 1000, content: '', encoding: 'none' }, { etag: '"file-v1"' })
    : makeResponse(200, { content: encodeBase64('large'), encoding: 'base64' }));
  const result = await fetchFile(baseConfig(), 'notes/big.md', { fetchImpl: mock.fetchImpl, etag: '"old"' });
  assert.equal(result.etag, '"file-v1"');
  assert.equal(mock.calls[0].headers['If-None-Match'], '"old"');
  assert.equal(mock.calls[1].headers['If-None-Match'], undefined);
});

test('github: validateInboxFilename enforces safe basename', () => {
  assert.equal(validateInboxFilename('2026-12-30-120000-privet.md'), '2026-12-30-120000-privet.md');
  assert.equal(validateInboxFilename('inbox/2026-12-30-120000-privet.md'), '2026-12-30-120000-privet.md');
  assert.throws(() => validateInboxFilename(''), /Не указано/);
  assert.throws(() => validateInboxFilename('.hidden.md'), /начинаться с точки/);
  assert.throws(() => validateInboxFilename('../escape.md'), /начинаться с точки/);
  assert.throws(() => validateInboxFilename('sub/evil.md'), /без каталогов/);
  assert.throws(() => validateInboxFilename('inbox/sub/file.md'), /без каталогов/);
  assert.throws(() => validateInboxFilename('note.txt'), /\.md/);
  assert.throws(() => validateInboxFilename('.md'), /начинаться с точки/);
  assert.throws(() => validateInboxFilename('bad name.md'), /Недопустимые символы/);
  assert.throws(() => validateInboxFilename('файл.md'), /Недопустимые символы/);
});

test('github: createInboxFile PUTs base64 file to inbox/', async () => {
  const filename = '2026-12-30-120000-privet.md';
  const content = '---\nsource: manual\n---\n\nПривет\n';
  const mock = createFetchMock(() => makeResponse(201, {
    content: { sha: 'new-file-sha', path: `inbox/${filename}` },
    commit: { sha: 'commit-sha' },
  }));

  const result = await createInboxFile(baseConfig(), filename, content, { fetchImpl: mock.fetchImpl });
  assert.equal(mock.calls.length, 1);
  const call = mock.calls[0];
  assert.equal(call.method, 'PUT');
  assert.equal(call.url, `https://api.github.com/repos/SvinayaRulka/corp-kb/contents/inbox/${filename}`);
  assertRequestHeaders(call, { hasBody: true });
  assert.equal(call.body.message, INBOX_COMMIT_MESSAGE);
  assert.equal(call.body.branch, 'main');
  assert.equal(decodeBase64(call.body.content), content);
  assert.equal(result.sha, 'new-file-sha');
  assert.equal(result.path, `inbox/${filename}`);
  assert.equal(result.filename, filename);
  assert.deepEqual(result.commit, { sha: 'commit-sha' });

  const invalid = createFetchMock(() => makeResponse(500, {}));
  await assert.rejects(
    createInboxFile(baseConfig(), 'sub/evil.md', content, { fetchImpl: invalid.fetchImpl }),
    /без каталогов/,
  );
  assert.equal(invalid.calls.length, 0);
});

test('github: updateNoteFile PUTs strict sha and never retries on conflict', async () => {
  const mock = createFetchMock(() => makeResponse(200, {
    content: { sha: 'new-note-sha', path: 'notes/example.md' },
    commit: { sha: 'commit-2' },
  }));
  const result = await updateNoteFile(
    baseConfig(),
    'notes/example.md',
    'Обновлённый текст',
    'old-note-sha',
    'kb: custom message',
    { fetchImpl: mock.fetchImpl },
  );
  assert.equal(mock.calls.length, 1);
  const call = mock.calls[0];
  assert.equal(call.method, 'PUT');
  assert.equal(call.url, 'https://api.github.com/repos/SvinayaRulka/corp-kb/contents/notes/example.md');
  assertRequestHeaders(call, { hasBody: true });
  assert.equal(call.body.sha, 'old-note-sha');
  assert.equal(call.body.message, 'kb: custom message');
  assert.equal(call.body.branch, 'main');
  assert.equal(decodeBase64(call.body.content), 'Обновлённый текст');
  assert.equal(result.sha, 'new-note-sha');
  assert.equal(result.path, 'notes/example.md');

  const defaultMessage = createFetchMock(() => makeResponse(200, {
    content: { sha: 'sha-2', path: 'notes/example.md' },
  }));
  await updateNoteFile(baseConfig(), 'notes/example.md', 'x', 'sha-1', undefined, {
    fetchImpl: defaultMessage.fetchImpl,
  });
  assert.equal(defaultMessage.calls[0].body.message, UPDATE_COMMIT_MESSAGE);

  const missingSha = createFetchMock(() => makeResponse(200, {}));
  await assert.rejects(
    updateNoteFile(baseConfig(), 'notes/example.md', 'x', '   ', 'msg', { fetchImpl: missingSha.fetchImpl }),
    (error) => error instanceof GitHubApiError && error.code === 'missing_sha' && error.status === 0,
  );
  assert.equal(missingSha.calls.length, 0);

  const conflict = createFetchMock(() => makeResponse(409, {
    message: 'notes/example.md does not match old-note-sha',
  }));
  await assert.rejects(
    updateNoteFile(baseConfig(), 'notes/example.md', 'x', 'old-note-sha', 'msg', {
      fetchImpl: conflict.fetchImpl,
    }),
    (error) => {
      assert.ok(error instanceof GitHubApiError);
      assert.equal(error.status, 409);
      assert.equal(error.code, 'conflict');
      assert.equal(error.isConflict, true);
      return true;
    },
  );
  assert.equal(conflict.calls.length, 1, '409 must not trigger silent overwrite retry');
  assert.equal(conflict.calls[0].body.sha, 'old-note-sha');

  assert.equal(isShaMismatchMessage('notes/a.md does not match expected sha'), true);
  assert.equal(isShaMismatchMessage('Validation Failed'), false);

  const shaMismatch422 = createFetchMock(() => makeResponse(422, {
    message: 'notes/example.md does not match 123 (current sha is 456)',
  }));
  await assert.rejects(
    updateNoteFile(baseConfig(), 'notes/example.md', 'x', 'old-note-sha', 'msg', {
      fetchImpl: shaMismatch422.fetchImpl,
    }),
    (error) => error instanceof GitHubApiError
      && error.status === 409
      && error.isConflict === true
      && error.code === 'conflict',
  );
  assert.equal(shaMismatch422.calls.length, 1);

  const validation422 = createFetchMock(() => makeResponse(422, { message: 'Validation Failed' }));
  await assert.rejects(
    updateNoteFile(baseConfig(), 'notes/example.md', 'x', 'old-note-sha', 'msg', {
      fetchImpl: validation422.fetchImpl,
    }),
    (error) => error instanceof GitHubApiError
      && error.status === 422
      && error.isValidation === true
      && error.isConflict === false
      && error.code === 'validation',
  );
});

test('github: deleteNoteFile DELETEs strict sha and never retries conflict', async () => {
  const mock = createFetchMock(() => makeResponse(200, {
    content: null,
    commit: { sha: 'commit-delete-1' },
  }));
  const result = await deleteNoteFile(
    baseConfig(),
    'notes/example.md',
    'old-note-sha',
    'kb: delete note from ui',
    { fetchImpl: mock.fetchImpl },
  );
  assert.equal(mock.calls.length, 1);
  const call = mock.calls[0];
  assert.equal(call.method, 'DELETE');
  assert.equal(call.url, 'https://api.github.com/repos/SvinayaRulka/corp-kb/contents/notes/example.md');
  assertRequestHeaders(call, { hasBody: true });
  assert.deepEqual(call.body, {
    message: 'kb: delete note from ui',
    sha: 'old-note-sha',
    branch: 'main',
  });
  assert.deepEqual(result, { path: 'notes/example.md', commit: { sha: 'commit-delete-1' } });

  const defaultMessage = createFetchMock(() => makeResponse(200, {
    content: null,
    commit: { sha: 'commit-delete-2' },
  }));
  await deleteNoteFile(baseConfig(), 'notes/example.md', 'sha-1', undefined, {
    fetchImpl: defaultMessage.fetchImpl,
  });
  assert.equal(defaultMessage.calls[0].body.message, DELETE_COMMIT_MESSAGE);

  const noCommit = createFetchMock(() => makeResponse(200, { content: null }));
  const noCommitResult = await deleteNoteFile(baseConfig(), 'notes/example.md', 'sha-1', 'msg', {
    fetchImpl: noCommit.fetchImpl,
  });
  assert.deepEqual(noCommitResult, { path: 'notes/example.md', commit: null });

  for (const badPath of ['.github/workflows/ingest.yml', '../secret.md', 'notes/../secret.md', 'graph.json', 'inbox/a.md', '']) {
    const unsafe = createFetchMock(() => makeResponse(200, {}));
    await assert.rejects(
      deleteNoteFile(baseConfig(), badPath, 'sha-1', 'msg', { fetchImpl: unsafe.fetchImpl }),
      (error) => error instanceof GitHubApiError && error.code === 'invalid_path' && error.status === 0,
    );
    assert.equal(unsafe.calls.length, 0, `unsafe path ${badPath} must not trigger fetch`);
  }

  for (const badSha of ['', '   ', null, undefined]) {
    const missing = createFetchMock(() => makeResponse(200, {}));
    await assert.rejects(
      deleteNoteFile(baseConfig(), 'notes/example.md', badSha, 'msg', { fetchImpl: missing.fetchImpl }),
      (error) => error instanceof GitHubApiError && error.code === 'missing_sha' && error.status === 0,
    );
    assert.equal(missing.calls.length, 0, 'missing sha must not trigger fetch');
  }

  const conflict = createFetchMock(() => makeResponse(409, {
    message: 'notes/example.md is at 123 but expected 456',
  }));
  await assert.rejects(
    deleteNoteFile(baseConfig(), 'notes/example.md', 'old-note-sha', 'msg', {
      fetchImpl: conflict.fetchImpl,
    }),
    (error) => {
      assert.ok(error instanceof GitHubApiError);
      assert.equal(error.status, 409);
      assert.equal(error.code, 'conflict');
      assert.equal(error.isConflict, true);
      return true;
    },
  );
  assert.equal(conflict.calls.length, 1, '409 must not trigger silent retry');
  assert.equal(conflict.calls[0].body.sha, 'old-note-sha');

  const shaMismatch422 = createFetchMock(() => makeResponse(422, {
    message: 'notes/example.md does not match old-note-sha',
  }));
  await assert.rejects(
    deleteNoteFile(baseConfig(), 'notes/example.md', 'old-note-sha', 'msg', {
      fetchImpl: shaMismatch422.fetchImpl,
    }),
    (error) => error instanceof GitHubApiError
      && error.status === 409
      && error.isConflict === true
      && error.code === 'conflict',
  );
  assert.equal(shaMismatch422.calls.length, 1, '422 sha mismatch must not trigger silent retry');

  const validation422 = createFetchMock(() => makeResponse(422, {
    message: 'Validation Failed',
    errors: [{ resource: 'Content', field: 'sha', code: 'invalid' }],
  }));
  await assert.rejects(
    deleteNoteFile(baseConfig(), 'notes/example.md', 'old-note-sha', 'msg', {
      fetchImpl: validation422.fetchImpl,
    }),
    (error) => error instanceof GitHubApiError
      && error.status === 422
      && error.isValidation === true
      && error.isConflict === false,
  );
  assert.equal(validation422.calls.length, 1);

  const unauthorized = createFetchMock(() => makeResponse(401, { message: 'Bad credentials' }));
  await assert.rejects(
    deleteNoteFile(baseConfig(), 'notes/example.md', 'sha-1', 'msg', {
      fetchImpl: unauthorized.fetchImpl,
    }),
    (error) => error.status === 401 && error.isAuthError === true && error.code === 'unauthorized',
  );

  const forbidden = createFetchMock(() => makeResponse(
    403,
    { message: 'Resource not accessible by personal access token' },
    { 'x-ratelimit-remaining': '4999' },
  ));
  await assert.rejects(
    deleteNoteFile(baseConfig(), 'notes/example.md', 'sha-1', 'msg', {
      fetchImpl: forbidden.fetchImpl,
    }),
    (error) => error.status === 403 && error.isForbidden === true && error.code === 'forbidden',
  );

  const rateLimit = createFetchMock(() => makeResponse(
    403,
    { message: 'API rate limit exceeded' },
    { 'x-ratelimit-remaining': '0' },
  ));
  await assert.rejects(
    deleteNoteFile(baseConfig(), 'notes/example.md', 'sha-1', 'msg', {
      fetchImpl: rateLimit.fetchImpl,
    }),
    (error) => error.status === 403 && error.isRateLimit === true && error.code === 'rate_limit',
  );

  const notFound = createFetchMock(() => makeResponse(404, { message: 'Not Found' }));
  await assert.rejects(
    deleteNoteFile(baseConfig(), 'notes/example.md', 'sha-1', 'msg', {
      fetchImpl: notFound.fetchImpl,
    }),
    (error) => error.status === 404 && error.isNotFound === true && error.code === 'not_found',
  );
});

test('github: understandable HTTP errors for 401/403/404/500', async () => {
  const unauthorized = createFetchMock(() => makeResponse(401, { message: 'Bad credentials' }));
  await assert.rejects(
    fetchGraph(baseConfig(), { fetchImpl: unauthorized.fetchImpl }),
    (error) => {
      assert.equal(error.status, 401);
      assert.equal(error.isAuthError, true);
      assert.equal(error.code, 'unauthorized');
      assert.match(error.message, /PAT/);
      assert.ok(!error.message.includes(TOKEN));
      return true;
    },
  );

  const rateLimit = createFetchMock(() => makeResponse(
    403,
    { message: 'API rate limit exceeded' },
    { 'x-ratelimit-remaining': '0' },
  ));
  await assert.rejects(
    fetchGraph(baseConfig(), { fetchImpl: rateLimit.fetchImpl }),
    (error) => error.status === 403
      && error.isForbidden === true
      && error.isRateLimit === true
      && error.code === 'rate_limit',
  );

  const forbidden = createFetchMock(() => makeResponse(
    403,
    { message: 'Resource not accessible by personal access token' },
    { 'x-ratelimit-remaining': '4999' },
  ));
  await assert.rejects(
    fetchGraph(baseConfig(), { fetchImpl: forbidden.fetchImpl }),
    (error) => {
      assert.equal(error.status, 403);
      assert.equal(error.code, 'forbidden');
      assert.equal(error.isRateLimit, false);
      assert.match(error.message, /Contents/);
      assert.match(error.message, /Actions/);
      return true;
    },
  );

  const notFound = createFetchMock(() => makeResponse(404, { message: 'Not Found' }));
  await assert.rejects(
    fetchFile(baseConfig(), 'missing.md', { fetchImpl: notFound.fetchImpl }),
    (error) => error.status === 404 && error.isNotFound === true && error.code === 'not_found',
  );

  const serverError = createFetchMock(() => makeResponse(502, { message: 'Bad Gateway' }));
  await assert.rejects(
    fetchGraph(baseConfig(), { fetchImpl: serverError.fetchImpl }),
    (error) => error.status === 502 && error.code === 'server_error',
  );
});

test('github: network errors, invalid JSON and abort handling', async () => {
  const network = createFetchMock(() => {
    throw new Error('getaddrinfo ENOTFOUND api.github.com');
  });
  await assert.rejects(
    fetchGraph(baseConfig(), { fetchImpl: network.fetchImpl }),
    (error) => {
      assert.equal(error.status, 0);
      assert.equal(error.code, 'network');
      assert.equal(error.isNetworkError, true);
      assert.ok(!error.message.includes(TOKEN));
      return true;
    },
  );

  const invalidJson = createFetchMock(() => makeResponse(200, '<html>oops</html>'));
  await assert.rejects(
    fetchGraph(baseConfig(), { fetchImpl: invalidJson.fetchImpl }),
    (error) => error.code === 'invalid_json',
  );

  const aborted = createFetchMock(() => {
    throw createAbortError();
  });
  await assert.rejects(
    fetchGraph(baseConfig(), { fetchImpl: aborted.fetchImpl }),
    (error) => error.name === 'AbortError',
  );
  assert.equal(createAbortError().name, 'AbortError');
});

test('github: triggerIngestWorkflow and listIngestRuns', async () => {
  const triggerMock = createFetchMock(() => makeResponse(204, undefined));
  const before = Date.now();
  const trigger = await triggerIngestWorkflow(baseConfig(), { fetchImpl: triggerMock.fetchImpl });
  assert.equal(triggerMock.calls.length, 1);
  const triggerCall = triggerMock.calls[0];
  assert.equal(triggerCall.method, 'POST');
  assert.equal(
    triggerCall.url,
    'https://api.github.com/repos/SvinayaRulka/corp-kb/actions/workflows/ingest.yml/dispatches',
  );
  assertRequestHeaders(triggerCall, { hasBody: true });
  assert.deepEqual(triggerCall.body, { ref: 'main' });
  assert.equal(trigger.ok, true);
  assert.equal(trigger.ref, 'main');
  assert.equal(trigger.workflow, 'ingest.yml');
  assert.ok(trigger.dispatchedAt >= before && trigger.dispatchedAt <= Date.now());

  const runsMock = createFetchMock(() => makeResponse(200, {
    total_count: 2,
    workflow_runs: [
      { id: 2, status: 'completed', conclusion: 'success' },
      { id: 1, status: 'completed', conclusion: 'failure' },
    ],
  }));
  const runs = await listIngestRuns(baseConfig(), { fetchImpl: runsMock.fetchImpl });
  assert.equal(runsMock.calls.length, 1);
  assert.equal(
    runsMock.calls[0].url,
    'https://api.github.com/repos/SvinayaRulka/corp-kb/actions/workflows/ingest.yml/runs?event=workflow_dispatch&per_page=5',
  );
  assert.equal(runsMock.calls[0].method, 'GET');
  assert.deepEqual(runs.map((run) => run.id), [2, 1]);

  const emptyRuns = createFetchMock(() => makeResponse(200, { workflow_runs: 'nope' }));
  assert.deepEqual(await listIngestRuns(baseConfig(), { fetchImpl: emptyRuns.fetchImpl }), []);
});

test('github: pollIngestRun polls queued -> in_progress -> completed success', async () => {
  const baseline = {
    id: 101,
    status: 'completed',
    conclusion: 'success',
    created_at: '2026-12-30T09:00:00Z',
    run_number: 1,
    html_url: 'https://github.com/SvinayaRulka/corp-kb/actions/runs/101',
  };
  let polls = 0;
  const mock = createFetchMock(() => {
    polls += 1;
    const baseRun = {
      id: 102,
      created_at: '2026-12-30T09:05:00Z',
      run_number: 2,
      html_url: 'https://github.com/SvinayaRulka/corp-kb/actions/runs/102',
    };
    let run;
    if (polls === 1) run = { ...baseRun, status: 'queued', conclusion: null };
    else if (polls === 2) run = { ...baseRun, status: 'in_progress', conclusion: null };
    else run = { ...baseRun, status: 'completed', conclusion: 'success' };
    return makeResponse(200, { workflow_runs: [run, baseline] });
  });
  const progress = [];
  const result = await pollIngestRun(baseConfig(), {
    fetchImpl: mock.fetchImpl,
    baselineRunId: 101,
    intervalMs: 1,
    timeoutMs: 5000,
    onProgress: (update) => progress.push({
      status: update.status,
      conclusion: update.conclusion,
      runId: update.runId,
    }),
  });

  assert.deepEqual(progress.map((item) => item.status), ['queued', 'in_progress', 'completed']);
  assert.deepEqual(progress.map((item) => item.runId), [102, 102, 102]);
  assert.equal(progress[0].conclusion, null);
  assert.equal(progress[2].conclusion, 'success');
  assert.equal(result.status, 'completed');
  assert.equal(result.conclusion, 'success');
  assert.equal(result.runId, 102);
  assert.equal(mock.calls.length, 3);
});

test('github: pollIngestRun returns completed failure conclusion', async () => {
  let polls = 0;
  const mock = createFetchMock(() => {
    polls += 1;
    const run = {
      id: 200,
      created_at: '2026-12-30T10:00:00Z',
      status: polls === 1 ? 'queued' : 'completed',
      conclusion: polls === 1 ? null : 'failure',
      run_number: 3,
      html_url: 'https://github.com/SvinayaRulka/corp-kb/actions/runs/200',
    };
    return makeResponse(200, { workflow_runs: [run] });
  });
  const statuses = [];
  const result = await pollIngestRun(baseConfig(), {
    fetchImpl: mock.fetchImpl,
    intervalMs: 1,
    timeoutMs: 5000,
    onProgress: (update) => statuses.push(update.status),
  });
  assert.deepEqual(statuses, ['queued', 'completed']);
  assert.equal(result.status, 'completed');
  assert.equal(result.conclusion, 'failure');
  assert.equal(result.runId, 200);
});

test('github: pollIngestRun selects specific runId and respects triggeredAt', async () => {
  const now = Date.now();
  const oldRun = {
    id: 300,
    status: 'completed',
    conclusion: 'success',
    created_at: new Date(now - 3600000).toISOString(),
  };
  const newRun = {
    id: 301,
    status: 'completed',
    conclusion: 'failure',
    created_at: new Date(now - 1000).toISOString(),
  };
  const mock = createFetchMock(() => makeResponse(200, { workflow_runs: [newRun, oldRun] }));
  const byId = await pollIngestRun(baseConfig(), {
    fetchImpl: mock.fetchImpl,
    runId: 300,
    intervalMs: 0,
    timeoutMs: 5000,
  });
  assert.equal(byId.runId, 300);
  assert.equal(byId.conclusion, 'success');

  const byTime = await pollIngestRun(baseConfig(), {
    fetchImpl: mock.fetchImpl,
    triggeredAt: now,
    intervalMs: 0,
    timeoutMs: 5000,
  });
  assert.equal(byTime.runId, 301);
  assert.equal(byTime.conclusion, 'failure');
});

test('github: pollIngestRun timeout and abort', async () => {
  const alwaysRunning = createFetchMock(() => makeResponse(200, {
    workflow_runs: [{
      id: 400,
      status: 'in_progress',
      conclusion: null,
      created_at: '2026-12-30T10:00:00Z',
    }],
  }));
  await assert.rejects(
    pollIngestRun(baseConfig(), {
      fetchImpl: alwaysRunning.fetchImpl,
      intervalMs: 1,
      timeoutMs: 0,
      maxPolls: 5,
    }),
    (error) => error instanceof GitHubApiError && error.code === 'timeout',
  );
  assert.equal(alwaysRunning.calls.length, 1);

  const alwaysQueued = createFetchMock(() => makeResponse(200, {
    workflow_runs: [{
      id: 401,
      status: 'queued',
      conclusion: null,
      created_at: '2026-12-30T10:00:00Z',
    }],
  }));
  await assert.rejects(
    pollIngestRun(baseConfig(), {
      fetchImpl: alwaysQueued.fetchImpl,
      intervalMs: 0,
      timeoutMs: 60000,
      maxPolls: 2,
    }),
    (error) => error instanceof GitHubApiError && error.code === 'timeout',
  );
  assert.equal(alwaysQueued.calls.length, 2);

  const controller = new AbortController();
  controller.abort();
  const notCalled = createFetchMock(() => makeResponse(200, { workflow_runs: [] }));
  await assert.rejects(
    pollIngestRun(baseConfig(), {
      fetchImpl: notCalled.fetchImpl,
      signal: controller.signal,
      intervalMs: 1,
      timeoutMs: 5000,
    }),
    (error) => error.name === 'AbortError',
  );
  assert.equal(notCalled.calls.length, 0);

  const abortDuring = new AbortController();
  const abortMock = createFetchMock(() => makeResponse(200, {
    workflow_runs: [{
      id: 402,
      status: 'queued',
      conclusion: null,
      created_at: '2026-12-30T10:00:00Z',
    }],
  }));
  await assert.rejects(
    pollIngestRun(baseConfig(), {
      fetchImpl: abortMock.fetchImpl,
      signal: abortDuring.signal,
      intervalMs: 10000,
      timeoutMs: 60000,
      onProgress: () => abortDuring.abort(),
    }),
    (error) => error.name === 'AbortError',
  );
  assert.equal(abortMock.calls.length, 1);
});

test('github: pollIngestRun aborts hung fetch when timeoutMs elapses', async () => {
  let capturedSignal = null;
  const fetchImpl = (url, init) => {
    capturedSignal = init.signal;
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(init.signal?.reason ?? createAbortError());
      if (init.signal?.aborted) onAbort();
      else init.signal?.addEventListener('abort', onAbort, { once: true });
    });
  };
  const startedAt = Date.now();
  await assert.rejects(
    pollIngestRun(baseConfig(), {
      fetchImpl,
      intervalMs: 1,
      timeoutMs: 60,
      maxPolls: 3,
    }),
    (error) => error instanceof GitHubApiError && error.code === 'timeout',
  );
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed >= 40 && elapsed < 2000, `unexpected elapsed time ${elapsed}`);
  assert.ok(capturedSignal, 'fetch must receive an AbortSignal');
  assert.equal(capturedSignal.aborted, true);
});

test('github: pollIngestRun timeout aborts hung fetch without AbortSignal.any/timeout', async () => {
  const nativeTimeout = AbortSignal.timeout;
  const nativeAny = AbortSignal.any;
  try {
    AbortSignal.timeout = undefined;
    AbortSignal.any = undefined;
    let capturedSignal = null;
    const fetchImpl = (url, init) => {
      capturedSignal = init.signal;
      return new Promise((resolve, reject) => {
        const onAbort = () => reject(init.signal?.reason ?? createAbortError());
        if (init.signal?.aborted) onAbort();
        else init.signal?.addEventListener('abort', onAbort, { once: true });
      });
    };
    const startedAt = Date.now();
    await assert.rejects(
      pollIngestRun(baseConfig(), {
        fetchImpl,
        intervalMs: 1,
        timeoutMs: 60,
        maxPolls: 3,
      }),
      (error) => error instanceof GitHubApiError && error.code === 'timeout',
    );
    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed >= 40 && elapsed < 2000, `unexpected fallback elapsed time ${elapsed}`);
    assert.ok(capturedSignal, 'fallback fetch must receive an AbortSignal');
    assert.equal(capturedSignal.aborted, true);
  } finally {
    AbortSignal.timeout = nativeTimeout;
    AbortSignal.any = nativeAny;
  }
});
