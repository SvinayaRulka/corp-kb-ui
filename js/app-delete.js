import { DELETE_COMMIT_MESSAGE, GitHubApiError, deleteNoteFile, listIngestRuns, pollIngestRun, triggerIngestWorkflow } from './github.js';
import { byId, clear, el, setText, show, showError, showToast, currentOnline, showView, setEditorStatus } from './app-ui.js';
const POST_DELETE_REBUILD_FALLBACK = 'graph.json и ссылки соседей дочистятся при ближайшем kb ingest на ПК или cron.';

export function createDeleteController(context) {
  const { state, ...ctx } = context;
  const INGEST_TIMEOUT_MS = context.ingestTimeoutMs;
  const { createDefaultFilters, byId, clear, setText, show, showError, showToast, currentOnline, showView, setEditorStatus, setCaptureError, hideNoteDeleteButton, runStorageWrite, applyGraph, renderAll, renderActiveNote, renderNotesList, updateNetworkStatus, createIngestSignal, loadGraphFromNetwork, refreshOutboxBadge, clearActiveNoteDom } = ctx;

function setDeleteError(message) {
  const box = byId('delete-error');
  if (!box) return;
  box.textContent = message ? String(message) : '';
  box.hidden = !message;
}

function clearDeleteDialogFields() {
  setText(byId('delete-note-info'), '');
  setText(byId('delete-backlinks-summary'), '');
  clear(byId('delete-backlinks-list'));
  setDeleteError('');
}

function closeDeleteDialog() {
  const dialog = byId('delete-dialog');
  if (dialog) {
    if (typeof dialog.close === 'function' && dialog.open) dialog.close();
    else dialog.removeAttribute('open');
  }
  clearDeleteDialogFields();
}

function collectIncomingLinks(noteId) {
  const graph = state.graph || { edges: [], backlinks: {} };
  const related = new Set();
  const manual = new Set();
  const edges = Array.isArray(graph.edges) ? graph.edges : [];
  for (const edge of edges) {
    if (!edge || !edge.from || edge.from === noteId || edge.to !== noteId) continue;
    if (edge.type === 'manual') {
      related.delete(edge.from);
      manual.add(edge.from);
    } else if (!manual.has(edge.from)) {
      related.add(edge.from);
    }
  }
  const backlinks = graph.backlinks && typeof graph.backlinks === 'object' ? graph.backlinks[noteId] : null;
  if (Array.isArray(backlinks)) {
    for (const sourceId of backlinks) {
      if (!sourceId || sourceId === noteId || manual.has(sourceId)) continue;
      related.add(sourceId);
    }
  }
  return {
    related: [...related].sort((a, b) => String(a).localeCompare(String(b))),
    manual: [...manual].sort((a, b) => String(a).localeCompare(String(b))),
  };
}

function renderDeleteBacklinkEntry(entry, kind) {
  const item = el('li', {
    class: `delete-backlink-item delete-backlink-${kind}`,
    dataset: { deleteBacklinkId: entry.id, deleteBacklinkKind: kind },
  });
  item.appendChild(el('span', {
    class: 'delete-backlink-title',
    text: entry.title || entry.id,
  }));
  const detail = kind === 'manual'
    ? `id: ${entry.id} · ручной [[wikilink]] останется в тексте`
    : `id: ${entry.id} · related (очистится при пересборке)`;
  item.appendChild(el('span', { class: 'delete-backlink-kind', text: ` — ${detail}` }));
  return item;
}

function openDeleteDialog() {
  if (state.deleteInFlight) return;
  const active = state.activeNote;
  if (!active || !state.config) return;
  if (!active.sha) {
    showError('Нет sha текущей версии — обновите заметку перед удалением.');
    return;
  }
  if (!currentOnline()) {
    showError('Нет сети — удаление недоступно. Подключитесь к интернету и повторите.');
    return;
  }
  const dialog = byId('delete-dialog');
  if (!dialog) return;
  const node = state.nodesById.get(active.id) || active.node || {};
  clearDeleteDialogFields();
  const confirmButton = byId('delete-confirm-button');
  const cancelButton = byId('delete-cancel-button');
  if (confirmButton) confirmButton.disabled = false;
  if (cancelButton) cancelButton.disabled = false;
  setText(
    byId('delete-note-info'),
    `Заметка: ${node.title || active.id} · id: ${active.id} · файл: ${active.path}`,
  );
  const { related, manual } = collectIncomingLinks(active.id);
  const summaryParts = [];
  if (related.length > 0) {
    summaryParts.push(`Связи related (${related.length}) очистятся автоматически при пересборке.`);
  }
  if (manual.length > 0) {
    summaryParts.push(`Ручные [[wikilinks]] (${manual.length}) останутся в тексте с предупреждением.`);
  }
  setText(
    byId('delete-backlinks-summary'),
    summaryParts.length > 0 ? summaryParts.join(' ') : 'Входящих ссылок нет.',
  );
  const list = byId('delete-backlinks-list');
  if (list) {
    for (const id of related) {
      list.appendChild(renderDeleteBacklinkEntry({
        id,
        title: state.nodesById.get(id)?.title || id,
      }, 'related'));
    }
    for (const id of manual) {
      list.appendChild(renderDeleteBacklinkEntry({
        id,
        title: state.nodesById.get(id)?.title || id,
      }, 'manual'));
    }
  }
  if (typeof dialog.showModal === 'function') {
    if (!dialog.open) dialog.showModal();
  } else {
    dialog.setAttribute('open', '');
  }
  if (cancelButton) cancelButton.focus();
}

function stripNoteMentions(value, noteId) {
  if (Array.isArray(value)) {
    const next = [];
    for (const item of value) {
      if (item === noteId) continue;
      const cleaned = stripNoteMentions(item, noteId);
      if (cleaned === undefined) continue;
      if (Array.isArray(cleaned) && cleaned.length === 0) continue;
      next.push(cleaned);
    }
    return next;
  }
  if (value && typeof value === 'object') {
    const next = {};
    let hasKeys = false;
    for (const [key, item] of Object.entries(value)) {
      if (key === noteId) continue;
      const cleaned = stripNoteMentions(item, noteId);
      if (cleaned === undefined) continue;
      if (Array.isArray(cleaned) && cleaned.length === 0) continue;
      if (cleaned && typeof cleaned === 'object' && !Array.isArray(cleaned)
        && Object.keys(cleaned).length === 0) continue;
      next[key] = cleaned;
      hasKeys = true;
    }
    return hasKeys ? next : undefined;
  }
  return value;
}

function removeNoteFromGraphData(graph, noteId) {
  if (!graph || typeof graph !== 'object') return graph;
  const nodes = Array.isArray(graph.nodes)
    ? graph.nodes.filter((node) => node && node.id !== noteId)
    : graph.nodes;
  const edges = Array.isArray(graph.edges)
    ? graph.edges.filter((edge) => edge && edge.from !== noteId && edge.to !== noteId)
    : graph.edges;
  let backlinks = graph.backlinks;
  if (backlinks && typeof backlinks === 'object' && !Array.isArray(backlinks)) {
    const next = {};
    for (const [key, value] of Object.entries(backlinks)) {
      if (key === noteId) continue;
      next[key] = Array.isArray(value) ? value.filter((id) => id !== noteId) : value;
    }
    backlinks = next;
  }
  const nextGraph = { ...graph, nodes, edges, backlinks };
  for (const key of ['tags', 'entities']) {
    if (!(key in nextGraph)) continue;
    const cleaned = stripNoteMentions(nextGraph[key], noteId);
    if (cleaned === undefined) delete nextGraph[key];
    else nextGraph[key] = cleaned;
  }
  return nextGraph;
}

async function runPostDeleteIngest(sessionId) {
  const config = state.config;
  if (!config) return;
  const isCurrent = () => state.sessionId === sessionId && Boolean(state.config);
  if (!currentOnline()) {
    showError(`Заметка уже удалена из main. ${POST_DELETE_REBUILD_FALLBACK}`);
    return;
  }
  if (state.ingestAbort) {
    showError('Заметка уже удалена из main, но пересборка уже идёт. graph.json обновится после текущего прогона или при ближайшем kb ingest на ПК или cron.');
    return;
  }
  const controller = new AbortController();
  state.ingestAbort = controller;
  updateNetworkStatus();
  const combined = createIngestSignal(controller.signal);
  try {
    let baselineRunId = null;
    try {
      const runs = await listIngestRuns(config, { signal: combined.signal });
      if (!isCurrent()) return;
      baselineRunId = runs.length > 0 && runs[0]?.id !== undefined ? runs[0].id : null;
    } catch (error) {
      if (!isCurrent()) return;
      if (error instanceof GitHubApiError && error.isNetworkError) throw error;
      if (error && (error.name === 'AbortError' || error.name === 'TimeoutError')) throw error;
    }
    if (!isCurrent()) return;
    const trigger = await triggerIngestWorkflow(config, { signal: combined.signal });
    if (!isCurrent()) return;
    const result = await pollIngestRun(config, {
      baselineRunId,
      triggeredAt: trigger.dispatchedAt,
      timeoutMs: INGEST_TIMEOUT_MS,
      signal: combined.signal,
    });
    if (!isCurrent()) return;
    if (result.conclusion === 'success') {
      await loadGraphFromNetwork({ showErrors: false });
      if (!isCurrent()) return;
      showToast('Заметка удалена, graph.json обновлён.');
    } else {
      showError(
        `Заметка уже удалена из main, но пересборка завершилась со статусом «${result.conclusion}». ${POST_DELETE_REBUILD_FALLBACK}`,
      );
    }
  } catch (error) {
    if (!isCurrent()) return;
    const reason = error?.message || 'ошибка пересборки';
    showError(`Заметка уже удалена из main, но не удалось пересобрать graph.json: ${reason}. ${POST_DELETE_REBUILD_FALLBACK}`);
  } finally {
    combined.cleanup();
    if (state.ingestAbort === controller) state.ingestAbort = null;
    updateNetworkStatus();
  }
}

async function confirmDelete() {
  if (state.deleteInFlight) return;
  const active = state.activeNote;
  const config = state.config;
  if (!active || !config) return;
  if (!active.sha) {
    setDeleteError('Нет sha текущей версии — обновите заметку перед удалением.');
    return;
  }
  if (!currentOnline()) {
    setDeleteError('Нет сети — удаление недоступно. Подключитесь к интернету и повторите.');
    return;
  }
  const sessionId = state.sessionId;
  const isSameSession = () => state.sessionId === sessionId && Boolean(state.config);
  const deleteToken = { sessionId, noteId: active.id, path: active.path };
  state.deleteInFlight = deleteToken;
  const confirmButton = byId('delete-confirm-button');
  const cancelButton = byId('delete-cancel-button');
  if (confirmButton) confirmButton.disabled = true;
  if (cancelButton) cancelButton.disabled = true;
  updateNetworkStatus();
  setDeleteError('');
  showError('');
  let deleted = false;
  try {
    await deleteNoteFile(config, active.path, active.sha, DELETE_COMMIT_MESSAGE);
    if (!isSameSession()) return;
    try {
      await runStorageWrite(sessionId, () => state.storage.deleteCachedNote(active.path));
    } catch {
      // cache cleanup is best effort after remote delete
    }
    if (!isSameSession()) return;
    const nextGraph = state.graph ? removeNoteFromGraphData(state.graph, active.id) : state.graph;
    const nextGraphSha = state.graphSha;
    if (nextGraph) {
      try {
        await runStorageWrite(sessionId, () => state.storage.saveGraph(nextGraph, nextGraphSha));
      } catch {
        // graph cache save is best effort; UI graph is still updated below
      }
      if (!isSameSession()) return;
      applyGraph(nextGraph, nextGraphSha);
    }
    if (state.activeNote === active) {
      state.activeNote = null;
      state.editor = null;
      state.conflict = null;
      clearActiveNoteDom();
      closeDeleteDialog();
      showView('list');
    }
    renderAll();
    deleted = true;
  } catch (error) {
    if (!isSameSession()) return;
    if (error instanceof GitHubApiError && error.isConflict) {
      const message = 'Конфликт версий (409): заметка изменена в GitHub main. Обновите заметку и повторите удаление.';
      setDeleteError(message);
      showError(message);
      return;
    }
    setDeleteError(error?.message || 'Не удалось удалить заметку.');
  } finally {
    if (state.deleteInFlight === deleteToken) {
      state.deleteInFlight = null;
      if (confirmButton) confirmButton.disabled = false;
      if (cancelButton) cancelButton.disabled = false;
      updateNetworkStatus();
    }
  }
  if (!deleted || !isSameSession()) return;
  showToast('Заметка удалена из main.');
  await runPostDeleteIngest(sessionId);
}

  return { setDeleteError, clearDeleteDialogFields, closeDeleteDialog, collectIncomingLinks, renderDeleteBacklinkEntry, openDeleteDialog, stripNoteMentions, removeNoteFromGraphData, runPostDeleteIngest, confirmDelete };
}
