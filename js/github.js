import { decodeBase64, encodeBase64 } from './base64.js';

export const API_BASE_URL = 'https://api.github.com';
export const API_VERSION = '2022-11-28';
export const INGEST_WORKFLOW_FILE = 'ingest.yml';
export const INBOX_COMMIT_MESSAGE = 'kb: capture from ui';
export const UPDATE_COMMIT_MESSAGE = 'kb: update note from ui';
export const DELETE_COMMIT_MESSAGE = 'kb: delete note from ui';
const CLOCK_SKEW_MS = 120000;

export class GitHubApiError extends Error {
  constructor(message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = 'GitHubApiError';
    this.status = options.status ?? 0;
    this.code = options.code || 'api_error';
    this.isConflict = Boolean(options.isConflict);
    this.isAuthError = this.status === 401;
    this.isForbidden = this.status === 403;
    this.isNotFound = this.status === 404;
    this.isNetworkError = Boolean(options.isNetworkError);
    this.isRateLimit = Boolean(options.isRateLimit);
    this.isValidation = this.status === 422;
    this.bodyMessage = options.bodyMessage || '';
    this.documentationUrl = options.documentationUrl || '';
    this.details = options.details || null;
  }
}

export function createAbortError(message = 'Запрос отменён') {
  if (typeof DOMException === 'function') {
    return new DOMException(message, 'AbortError');
  }
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

function requireConfig(config) {
  const owner = String(config?.owner || '').trim();
  const repo = String(config?.repo || '').trim();
  const branch = String(config?.branch || 'main').trim() || 'main';
  const token = String(config?.token || '').trim();
  if (!owner || !repo) {
    throw new Error('Не заданы owner и repo');
  }
  if (!token) {
    throw new GitHubApiError('Не задан PAT. Введите токен на экране входа.', { status: 401 });
  }
  return { owner, repo, branch, token };
}

function encodePath(path) {
  return String(path)
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

const NOTE_PATH_PATTERN = /^notes\/[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;

export function assertNotePath(path) {
  const value = typeof path === 'string' ? path : String(path ?? '');
  if (!value || value.includes('..') || !NOTE_PATH_PATTERN.test(value)) {
    throw new GitHubApiError('Недопустимый путь заметки', { status: 0, code: 'invalid_path' });
  }
  return value;
}

function buildHeaders(config, hasBody) {
  const headers = {
    Authorization: `Bearer ${config.token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': API_VERSION,
  };
  if (hasBody) headers['Content-Type'] = 'application/json';
  return headers;
}

function getHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  const lowerName = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lowerName) return value;
  }
  return null;
}

async function readResponseText(response) {
  if (response && typeof response.text === 'function') {
    return response.text();
  }
  if (response && typeof response.json === 'function') {
    try {
      const data = await response.json();
      return JSON.stringify(data);
    } catch {
      return '';
    }
  }
  return '';
}

async function parseResponseBody(response) {
  const text = await readResponseText(response);
  if (!text) return { json: null, text: '' };
  try {
    return { json: JSON.parse(text), text };
  } catch {
    return { json: null, text };
  }
}

export function isShaMismatchMessage(message) {
  const text = String(message || '').toLowerCase();
  if (!text || !text.includes('sha')) return false;
  return /(does not match|doesn't match|not match|mismatch|changed|conflict|expected|current|is at|out of date|stale)/.test(text);
}

function buildHttpError(status, bodyJson, bodyText, headers) {
  const apiMessage = typeof bodyJson?.message === 'string'
    ? bodyJson.message
    : (bodyText ? bodyText.trim().slice(0, 300) : '');
  const rateRemaining = getHeader(headers, 'x-ratelimit-remaining');
  const rateLimit = status === 403 && (String(rateRemaining) === '0' || /rate limit/i.test(apiMessage));

  if (status === 401) {
    return new GitHubApiError('Неверный или просроченный PAT (401). Проверьте токен и при необходимости сбросьте его.', {
      status,
      code: 'unauthorized',
      bodyMessage: apiMessage,
      details: bodyJson,
    });
  }
  if (status === 403) {
    if (rateLimit) {
      return new GitHubApiError('Исчерпан лимит запросов GitHub API (403). Попробуйте позже.', {
        status,
        code: 'rate_limit',
        isRateLimit: true,
        bodyMessage: apiMessage,
        details: bodyJson,
      });
    }
    return new GitHubApiError('Недостаточно прав у PAT (403). Нужны Contents: Read and write и Actions: Read and write на SvinayaRulka/corp-kb.', {
      status,
      code: 'forbidden',
      bodyMessage: apiMessage,
      details: bodyJson,
    });
  }
  if (status === 404) {
    return new GitHubApiError('Не найдено (404). Проверьте owner/repo/branch, путь к файлу и права PAT на репозиторий.', {
      status,
      code: 'not_found',
      bodyMessage: apiMessage,
      details: bodyJson,
    });
  }
  if (status === 409) {
    return new GitHubApiError('Конфликт версий файла (409): файл уже изменён в GitHub. Обновите заметку перед сохранением.', {
      status: 409,
      code: 'conflict',
      isConflict: true,
      bodyMessage: apiMessage,
      details: bodyJson,
    });
  }
  if (status === 422) {
    if (isShaMismatchMessage(apiMessage)) {
      return new GitHubApiError('Конфликт версий файла: sha не совпадает с версией в GitHub. Обновите заметку перед сохранением.', {
        status: 409,
        code: 'conflict',
        isConflict: true,
        bodyMessage: apiMessage,
        details: bodyJson,
      });
    }
    return new GitHubApiError(`GitHub отклонил запрос (422)${apiMessage ? `: ${apiMessage}` : ''}`, {
      status,
      code: 'validation',
      bodyMessage: apiMessage,
      details: bodyJson,
    });
  }
  if (status >= 500) {
    return new GitHubApiError(`GitHub API временно недоступен (${status}). Попробуйте позже.`, {
      status,
      code: 'server_error',
      bodyMessage: apiMessage,
      details: bodyJson,
    });
  }
  return new GitHubApiError(`Ошибка GitHub API (${status})${apiMessage ? `: ${apiMessage}` : ''}`, {
    status,
    code: 'api_error',
    bodyMessage: apiMessage,
    details: bodyJson,
  });
}

async function githubRequest(config, method, path, options = {}) {
  const cfg = requireConfig(config);
  const fetchImpl = options.fetchImpl || config?.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new GitHubApiError('fetch недоступен в этой среде.', { code: 'environment' });
  }
  const url = `${API_BASE_URL}${path}`;
  const hasBody = options.body !== undefined;
  const init = {
    method,
    headers: buildHeaders(cfg, hasBody),
    cache: 'no-store',
  };
  if (options.etag) init.headers['If-None-Match'] = String(options.etag);
  if (hasBody) init.body = JSON.stringify(options.body);
  if (options.signal) init.signal = options.signal;

  let response;
  try {
    response = await fetchImpl(url, init);
  } catch (error) {
    if (error && error.name === 'AbortError') throw error;
    if (options.signal && options.signal.aborted) throw createAbortError();
    throw new GitHubApiError('Нет сети или GitHub API недоступен. Проверьте подключение к интернету.', {
      status: 0,
      code: 'network',
      isNetworkError: true,
      cause: error,
    });
  }

  if (response.status === 304) {
    return { status: 304, data: null, headers: response.headers, notModified: true, etag: getHeader(response.headers, 'etag') || options.etag || null };
  }
  if (response.ok) {
    if (response.status === 204) {
      return { status: 204, data: null, headers: response.headers };
    }
    const body = await parseResponseBody(response);
    if (!body.text) {
      return { status: response.status, data: null, headers: response.headers };
    }
    if (body.json === null) {
      throw new GitHubApiError('GitHub API вернул некорректный JSON.', {
        status: response.status,
        code: 'invalid_json',
        bodyMessage: body.text.slice(0, 200),
      });
    }
    return { status: response.status, data: body.json, headers: response.headers };
  }

  const body = await parseResponseBody(response);
  throw buildHttpError(response.status, body.json, body.text, response.headers);
}

export async function fetchFile(config, path, options = {}) {
  const cfg = requireConfig(config);
  const cleanPath = String(path || '').replace(/^\/+/, '').trim();
  if (!cleanPath) throw new Error('Не указан путь файла');
  const contentsPath = `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${encodePath(cleanPath)}?ref=${encodeURIComponent(cfg.branch)}`;
  const result = await githubRequest(cfg, 'GET', contentsPath, options);
  if (result.notModified) return { notModified: true, etag: result.etag };
  const meta = result.data;
  if (!meta || typeof meta !== 'object') {
    throw new GitHubApiError('Пустой ответ GitHub Contents API.', { code: 'invalid_response' });
  }
  const sha = typeof meta.sha === 'string' ? meta.sha : '';
  if (!sha) {
    throw new GitHubApiError('В ответе GitHub нет sha файла.', { code: 'invalid_response' });
  }
  const pathFromApi = typeof meta.path === 'string' && meta.path ? meta.path : cleanPath;

  const hasBase64Content = typeof meta.content === 'string'
    && meta.content.length > 0
    && meta.encoding === 'base64';
  if (hasBase64Content) {
    return {
      content: decodeBase64(meta.content),
      sha,
      path: pathFromApi,
      size: meta.size ?? null,
      viaBlob: false,
      etag: getHeader(result.headers, 'etag'),
    };
  }

  const isEmptyFile = meta.content === '' && meta.size === 0 && meta.encoding !== 'none';
  if (isEmptyFile) {
    return { content: '', sha, path: pathFromApi, size: 0, viaBlob: false, etag: getHeader(result.headers, 'etag') };
  }

  const blobPath = `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/git/blobs/${encodeURIComponent(sha)}`;
  const { data: blob } = await githubRequest(cfg, 'GET', blobPath, { ...options, etag: undefined });
  if (!blob || typeof blob.content !== 'string') {
    throw new GitHubApiError('GitHub Blobs API не вернул содержимое файла.', { code: 'invalid_response' });
  }
  const content = blob.encoding === 'base64'
    ? decodeBase64(blob.content)
    : String(blob.content);
  return {
    content,
    sha,
    path: pathFromApi,
    size: blob.size ?? meta.size ?? null,
    viaBlob: true,
    etag: getHeader(result.headers, 'etag'),
  };
}

export async function fetchGraph(config, options = {}) {
  const file = await fetchFile(config, 'graph.json', options);
  if (file.notModified) return file;
  let graph;
  try {
    graph = JSON.parse(file.content);
  } catch (error) {
    throw new GitHubApiError('Не удалось разобрать graph.json: файл повреждён или имеет неверный формат.', {
      status: 0,
      code: 'invalid_graph',
      cause: error,
    });
  }
  if (!graph || typeof graph !== 'object' || !Array.isArray(graph.nodes)) {
    throw new GitHubApiError('Некорректный формат graph.json: отсутствует список nodes.', {
      status: 0,
      code: 'invalid_graph',
    });
  }
  return { graph, sha: file.sha, etag: file.etag };
}

export function validateInboxFilename(filename) {
  let name = String(filename ?? '').trim();
  if (name.startsWith('inbox/')) name = name.slice('inbox/'.length);
  if (!name) throw new Error('Не указано имя файла inbox');
  if (name.startsWith('.')) throw new Error('Имя файла inbox не должно начинаться с точки');
  if (name.includes('/') || name.includes('\\')) throw new Error('Имя файла inbox должно быть без каталогов');
  if (!name.endsWith('.md') || name.length <= 3) throw new Error('Файл inbox должен иметь расширение .md');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/.test(name)) {
    throw new Error('Недопустимые символы в имени файла inbox');
  }
  return name;
}

export async function createInboxFile(config, filename, content, options = {}) {
  const cfg = requireConfig(config);
  const name = validateInboxFilename(filename);
  const body = {
    message: INBOX_COMMIT_MESSAGE,
    content: encodeBase64(String(content ?? '')),
    branch: cfg.branch,
  };
  const path = `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/inbox/${encodeURIComponent(name)}`;
  const { data } = await githubRequest(cfg, 'PUT', path, { ...options, body });
  return {
    sha: data?.content?.sha || '',
    path: data?.content?.path || `inbox/${name}`,
    commit: data?.commit || null,
    filename: name,
  };
}

export async function updateNoteFile(config, path, content, sha, message = UPDATE_COMMIT_MESSAGE, options = {}) {
  const cfg = requireConfig(config);
  const cleanPath = assertNotePath(path);
  const shaValue = typeof sha === 'string' ? sha.trim() : '';
  if (!shaValue) {
    throw new GitHubApiError('Не передан sha текущей версии файла. Сохранение без sha запрещено, чтобы не перезаписать чужие правки.', {
      status: 0,
      code: 'missing_sha',
    });
  }
  const body = {
    message: String(message || UPDATE_COMMIT_MESSAGE),
    content: encodeBase64(String(content ?? '')),
    sha: shaValue,
    branch: cfg.branch,
  };
  const requestPath = `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${encodePath(cleanPath)}`;
  const { data } = await githubRequest(cfg, 'PUT', requestPath, { ...options, body });
  const newSha = data?.content?.sha || data?.sha || '';
  if (!newSha) {
    throw new GitHubApiError('GitHub не вернул новый sha после сохранения.', { code: 'invalid_response' });
  }
  return {
    sha: newSha,
    path: data?.content?.path || cleanPath,
    commit: data?.commit || null,
  };
}

export async function deleteNoteFile(config, path, sha, message = DELETE_COMMIT_MESSAGE, options = {}) {
  const cfg = requireConfig(config);
  const cleanPath = assertNotePath(path);
  const shaValue = typeof sha === 'string' ? sha.trim() : '';
  if (!shaValue) {
    throw new GitHubApiError('Не передан sha текущей версии файла. Удаление без sha запрещено, чтобы не удалить чужие правки.', {
      status: 0,
      code: 'missing_sha',
    });
  }
  const body = {
    message: String(message || DELETE_COMMIT_MESSAGE),
    sha: shaValue,
    branch: cfg.branch,
  };
  const requestPath = `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${encodePath(cleanPath)}`;
  const { data } = await githubRequest(cfg, 'DELETE', requestPath, { ...options, body });
  return {
    path: cleanPath,
    commit: data?.commit || null,
  };
}

export async function triggerIngestWorkflow(config, options = {}) {
  const cfg = requireConfig(config);
  const path = `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/workflows/${INGEST_WORKFLOW_FILE}/dispatches`;
  const dispatchedAt = Date.now();
  await githubRequest(cfg, 'POST', path, { ...options, body: { ref: cfg.branch } });
  return { ok: true, ref: cfg.branch, dispatchedAt, workflow: INGEST_WORKFLOW_FILE };
}

export async function listIngestRuns(config, options = {}) {
  const cfg = requireConfig(config);
  const path = `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/workflows/${INGEST_WORKFLOW_FILE}/runs?event=workflow_dispatch&per_page=5`;
  const { data } = await githubRequest(cfg, 'GET', path, options);
  return Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
}

function toTimestamp(value) {
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(String(value ?? ''));
  return Number.isNaN(parsed) ? 0 : parsed;
}

function pickNewestRun(runs) {
  if (!Array.isArray(runs) || runs.length === 0) return null;
  return runs.slice().sort((a, b) => {
    const byCreated = toTimestamp(b?.created_at) - toTimestamp(a?.created_at);
    if (byCreated !== 0) return byCreated;
    return (Number(b?.id) || 0) - (Number(a?.id) || 0);
  })[0];
}

function selectRun(runs, options) {
  if (!Array.isArray(runs) || runs.length === 0) return null;
  if (options.runId !== undefined && options.runId !== null) {
    return runs.find((run) => String(run?.id) === String(options.runId)) || null;
  }
  if (options.baselineRunId !== undefined && options.baselineRunId !== null && options.baselineRunId !== '') {
    const baselineId = String(options.baselineRunId);
    const baseline = runs.find((run) => String(run?.id) === baselineId);
    const baselineTime = baseline ? toTimestamp(baseline.created_at) : 0;
    const baselineNumericId = Number(options.baselineRunId) || 0;
    const candidates = runs.filter((run) => {
      if (String(run?.id) === baselineId) return false;
      const created = toTimestamp(run?.created_at);
      if (baselineTime && created) {
        if (created > baselineTime) return true;
        if (created === baselineTime && (Number(run?.id) || 0) > baselineNumericId) return true;
        return false;
      }
      return (Number(run?.id) || 0) > baselineNumericId;
    });
    return pickNewestRun(candidates);
  }
  if (options.triggeredAt !== undefined && options.triggeredAt !== null) {
    const threshold = toTimestamp(options.triggeredAt) - CLOCK_SKEW_MS;
    const candidates = runs.filter((run) => toTimestamp(run?.created_at) >= threshold);
    return pickNewestRun(candidates);
  }
  return pickNewestRun(runs);
}

function normalizeRunStatus(status) {
  if (status === 'completed') return 'completed';
  if (status === 'in_progress') return 'in_progress';
  return 'queued';
}

function sleep(ms, signal) {
  if (signal?.aborted) return Promise.reject(createAbortError());
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function createPollRequestSignal(parentSignal, timeoutMs) {
  const ms = Number.isFinite(timeoutMs) ? Math.max(0, timeoutMs) : null;
  const canUseNative = typeof AbortSignal !== 'undefined'
    && typeof AbortSignal.timeout === 'function'
    && typeof AbortSignal.any === 'function';
  if (canUseNative) {
    const timeoutSignal = ms === null ? null : AbortSignal.timeout(ms);
    if (parentSignal && timeoutSignal) {
      return { signal: AbortSignal.any([parentSignal, timeoutSignal]), cleanup() {} };
    }
    return { signal: parentSignal || timeoutSignal || undefined, cleanup() {} };
  }
  const controller = new AbortController();
  let timer = null;
  let onParentAbort = null;
  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason);
    } else {
      onParentAbort = () => controller.abort(parentSignal.reason);
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }
  if (ms !== null && !controller.signal.aborted) {
    timer = setTimeout(() => controller.abort(createAbortError()), ms);
  }
  return {
    signal: controller.signal,
    cleanup() {
      if (timer !== null) clearTimeout(timer);
      if (onParentAbort && parentSignal) {
        parentSignal.removeEventListener('abort', onParentAbort);
      }
    },
  };
}

export async function pollIngestRun(config, options = {}) {
  const signal = options.signal;
  const intervalMs = Number.isFinite(options.intervalMs) ? Math.max(0, options.intervalMs) : 2500;
  const timeoutMs = Number.isFinite(options.timeoutMs) ? Math.max(0, options.timeoutMs) : 90000;
  const maxPolls = Number.isFinite(options.maxPolls) && options.maxPolls > 0 ? options.maxPolls : 600;
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
  const startedAt = Date.now();
  const timeoutError = () => new GitHubApiError(
    `Не дождались завершения ${INGEST_WORKFLOW_FILE} за ${Math.max(1, Math.round(timeoutMs / 1000))} с. Проверьте статус во вкладке Actions на GitHub.`,
    { status: 0, code: 'timeout' },
  );

  for (let poll = 0; poll < maxPolls; poll += 1) {
    if (signal?.aborted) throw createAbortError();
    const remainingMs = timeoutMs - (Date.now() - startedAt);
    const pollSignal = createPollRequestSignal(signal, Math.max(0, remainingMs));
    let runs;
    try {
      runs = await listIngestRuns(config, { ...options, signal: pollSignal.signal });
    } catch (error) {
      if (signal?.aborted) throw createAbortError();
      if (pollSignal.signal?.aborted) throw timeoutError();
      throw error;
    } finally {
      pollSignal.cleanup();
    }
    if (signal?.aborted) throw createAbortError();
    const run = selectRun(runs, options);
    const status = run ? normalizeRunStatus(run.status) : 'queued';
    const conclusion = run && run.conclusion ? String(run.conclusion) : null;
    const progress = {
      status,
      conclusion,
      run: run || null,
      runId: run ? run.id : null,
      runNumber: run?.run_number ?? null,
      htmlUrl: run?.html_url || null,
    };
    if (onProgress) onProgress(progress);
    if (status === 'completed') {
      return {
        status: 'completed',
        conclusion: conclusion || 'unknown',
        run,
        runId: run.id,
        htmlUrl: run.html_url || null,
      };
    }
    const remainingAfterPoll = timeoutMs - (Date.now() - startedAt);
    if (remainingAfterPoll <= 0) throw timeoutError();
    await sleep(Math.min(intervalMs, remainingAfterPoll), signal);
  }
  throw new GitHubApiError('Превышен лимит проверок статуса ingest.yml.', { status: 0, code: 'timeout' });
}
