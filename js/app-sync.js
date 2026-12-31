import { GitHubApiError, createInboxFile, fetchGraph, listIngestRuns, pollIngestRun, triggerIngestWorkflow } from './github.js';
import { byId, currentOnline, show, setText, showError, showToast } from './app-ui.js';
export const INGEST_TIMEOUT_MS = 120000;
export const AUTO_SYNC_COOLDOWN_MS = 25000;

export function createSyncController(context) {
  const { state, runStorageWrite, applyGraph, renderAll } = context;
  let graphRequest = null;
  let lastAutomaticCheck = 0;
  let lastAutomaticSessionId = null;

function createIngestSignal(baseSignal) {
  if (typeof AbortSignal !== 'undefined'
    && typeof AbortSignal.timeout === 'function'
    && typeof AbortSignal.any === 'function') {
    return {
      signal: AbortSignal.any([baseSignal, AbortSignal.timeout(INGEST_TIMEOUT_MS)]),
      cleanup() {},
    };
  }
  const controller = new AbortController();
  let timer = null;
  let onBaseAbort = null;
  if (baseSignal) {
    if (baseSignal.aborted) {
      controller.abort();
    } else {
      onBaseAbort = () => controller.abort();
      baseSignal.addEventListener('abort', onBaseAbort, { once: true });
    }
  }
  if (!controller.signal.aborted) {
    timer = setTimeout(() => controller.abort(), INGEST_TIMEOUT_MS);
  }
  return {
    signal: controller.signal,
    cleanup() {
      if (timer !== null) clearTimeout(timer);
      if (onBaseAbort && baseSignal) {
        baseSignal.removeEventListener('abort', onBaseAbort);
      }
    },
  };
}

async function loadGraphFromNetwork(options = {}) {
  const silent = Boolean(options.silent);
  const force = Boolean(options.force);
  const showErrors = options.showErrors !== false && !silent;
  const config = state.config;
  if (!config || !currentOnline()) return false;
  const sessionId = state.sessionId;
  const refreshButton = byId('refresh-button');
  if (force && refreshButton) {
    refreshButton.dataset.busy = '1';
    refreshButton.disabled = true;
  }
  const clearForcedBusy = () => {
    if (!force || !refreshButton || state.sessionId !== sessionId) return;
    if (graphRequest?.sessionId === sessionId) return;
    delete refreshButton.dataset.busy;
    refreshButton.disabled = !currentOnline();
  };
  while (graphRequest?.sessionId === sessionId) {
    if (!force) return graphRequest.promise;
    const waitingFor = graphRequest.promise;
    await waitingFor;
    if (state.sessionId !== sessionId || !state.config || !currentOnline()) {
      clearForcedBusy();
      return false;
    }
  }
  if (lastAutomaticSessionId !== sessionId) {
    lastAutomaticSessionId = sessionId;
    lastAutomaticCheck = 0;
  }
  const now = Date.now();
  if (!force && now - lastAutomaticCheck < AUTO_SYNC_COOLDOWN_MS) return false;
  if (!force) lastAutomaticCheck = now;
  const isSameSession = () => state.sessionId === sessionId && Boolean(state.config);
  const graphMutationId = state.graphMutationId || 0;
  if (refreshButton && !silent) {
    refreshButton.dataset.busy = '1';
    refreshButton.disabled = true;
  }
  const request = (async () => {
    try {
      const result = await fetchGraph(config, { etag: state.graphEtag || undefined });
      if (!isSameSession()) return false;
      if (result.notModified) {
        if (graphMutationId === (state.graphMutationId || 0) && !state.deleteInFlight) {
          state.graphEtag = result.etag || state.graphEtag || '';
        }
        return false;
      }
      const { graph, sha, etag } = result;
      const activeWork = silent && (
        !byId('editor-view')?.hidden
        || Boolean(byId('capture-dialog')?.open)
        || Boolean(byId('delete-dialog')?.open)
        || Boolean(state.deleteInFlight)
      );
      if (activeWork || graphMutationId !== (state.graphMutationId || 0)) return false;
      state.graphEtag = etag || '';
      if (sha === state.graphSha
        && (graph?.generated_at ?? null) === (state.graph?.generated_at ?? null)) return false;
      try {
        await runStorageWrite(sessionId, () => {
          if (graphMutationId !== (state.graphMutationId || 0) || state.deleteInFlight) return null;
          return state.storage.saveGraph(graph, sha);
        });
      } catch {
        // cache is optional; UI still gets fresh graph
      }
      if (!isSameSession() || graphMutationId !== (state.graphMutationId || 0) || state.deleteInFlight) return false;
      applyGraph(graph, sha);
      renderAll();
      return true;
    } catch (error) {
      if (!isSameSession()) return false;
      if (showErrors) showError(error?.message || 'Не удалось обновить graph.json.');
      return false;
    } finally {
      if (refreshButton && !silent && graphRequest?.promise === request) {
        delete refreshButton.dataset.busy;
        refreshButton.disabled = !currentOnline();
      }
    }
  })();
  graphRequest = { sessionId, promise: request };
  try {
    return await request;
  } finally {
    if (graphRequest?.promise === request) graphRequest = null;
  }
}

async function refreshOutboxBadge(sessionId = state.sessionId) {
  let count = 0;
  try {
    count = state.storage ? await state.storage.countOutbox() : 0;
  } catch {
    count = 0;
  }
  if (state.sessionId !== sessionId || !state.config) return;
  state.outboxCount = count;
  setText(byId('outbox-count'), String(count));
  const syncButton = byId('outbox-sync-button');
  if (syncButton) syncButton.classList.toggle('has-items', count > 0);
}

async function flushOutbox(options = {}) {
  const silent = Boolean(options.silent);
  const config = state.config;
  if (!config) return null;
  const sessionId = state.sessionId;
  const isSameSession = () => state.sessionId === sessionId && Boolean(state.config);
  if (!currentOnline()) {
    if (!silent) showToast('Нет сети — синхронизация очереди отложена.', state);
    return null;
  }
  const button = byId('outbox-sync-button');
  if (button) button.disabled = true;
  try {
    const result = await state.storage.flushOutbox((item) => {
      if (!isSameSession()) {
        throw new GitHubApiError('Сессия завершена.', { status: 0, code: 'network' });
      }
      return createInboxFile(config, item.filename, item.content);
    });
    if (!isSameSession()) return null;
    await refreshOutboxBadge(sessionId);
    if (!isSameSession()) return null;
    if (result.sent.length > 0) {
      showToast(`Отправлено из офлайн-очереди: ${result.sent.length}.`, state);
    } else if (!silent && result.remaining.length === 0) {
      showToast('Офлайн-очередь пуста.', state);
    }
    if (result.remaining.length > 0) {
      const firstError = result.failed[0]?.error;
      if (!silent || result.failed.some((failure) => !failure.error?.isNetworkError)) {
        showError(
          firstError?.message
          || `В офлайн-очереди осталось ${result.remaining.length}. Повторите синхронизацию.`,
        );
      }
    }
    return result;
  } catch (error) {
    if (!isSameSession()) return null;
    if (!silent) showError(error?.message || 'Не удалось синхронизировать очередь.');
    return null;
  } finally {
    if (button) button.disabled = false;
  }
}

async function runIngest() {
  if (!state.config) return;
  if (!currentOnline()) {
    showError('Нет сети — запуск разбора недоступен.');
    return;
  }
  if (state.ingestAbort) return;
  const button = byId('ingest-button');
  const statusBox = byId('ingest-status');
  const controller = new AbortController();
  state.ingestAbort = controller;
  const combined = createIngestSignal(controller.signal);
  const isCurrent = () => state.ingestAbort === controller;
  if (button) button.disabled = true;
  show(statusBox, true);
  setText(statusBox, 'Запуск разбора…');
  try {
    let baselineRunId = null;
    try {
      const runs = await listIngestRuns(state.config, { signal: combined.signal });
      baselineRunId = runs.length > 0 && runs[0]?.id !== undefined ? runs[0].id : null;
    } catch (error) {
      if (error instanceof GitHubApiError && (error.isAuthError || error.isForbidden || error.isNetworkError)) {
        throw error;
      }
      if (error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
        throw error;
      }
      if (!isCurrent()) return;
    }
    if (!isCurrent()) return;
    const trigger = await triggerIngestWorkflow(state.config, { signal: combined.signal });
    if (!isCurrent()) return;
    setText(statusBox, 'Разбор запущен, ждём прогон…');
    const result = await pollIngestRun(state.config, {
      baselineRunId,
      triggeredAt: trigger.dispatchedAt,
      timeoutMs: INGEST_TIMEOUT_MS,
      signal: combined.signal,
      onProgress: (progress) => {
        if (!isCurrent()) return;
        if (progress.status === 'queued') setText(statusBox, 'Прогон в очереди…');
        else if (progress.status === 'in_progress') setText(statusBox, 'Идёт разбор inbox/…');
        else if (progress.status === 'completed') {
          setText(statusBox, progress.conclusion === 'success'
            ? 'Разбор завершён успешно.'
            : `Разбор завершён: ${progress.conclusion}.`);
        }
      },
    });
    if (!isCurrent()) return;
    if (result.conclusion === 'success') {
      await loadGraphFromNetwork({ showErrors: true, force: true });
      if (!isCurrent()) return;
      setText(statusBox, 'Разбор завершён успешно.');
      showToast('Разбор завершён, graph.json обновлён.', state);
    } else {
      setText(statusBox, `Прогон завершён: ${result.conclusion}.`);
      showError(`Прогон ingest.yml завершился со статусом «${result.conclusion}». Проверьте Actions в GitHub.`);
    }
  } catch (error) {
    if (!isCurrent()) return;
    if (error && error.name === 'AbortError') {
      setText(statusBox, 'Опрос отменён.');
    } else {
      setText(statusBox, 'Ошибка запуска разбора.');
      showError(error?.message || 'Не удалось запустить разбор.');
    }
  } finally {
    combined.cleanup();
    if (isCurrent()) state.ingestAbort = null;
    if (button) button.disabled = !currentOnline() || Boolean(state.ingestAbort);
  }
}

  return { createIngestSignal, loadGraphFromNetwork, refreshOutboxBadge, flushOutbox, runIngest };
}
