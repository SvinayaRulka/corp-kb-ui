import { fetchGraph } from './github.js';
import { KbStorage } from './storage.js';
import {
  createDefaultFilters,
  byId,
  show,
  clear,
  setText,
  showError,
  showToast,
  setLoginError,
  setEditorStatus,
  applyTheme,
  initTheme,
  toggleTheme,
  currentOnline,
  registerServiceWorker,
  showView,
  openSidebar,
  closeSidebar,
  setDetailMobileTab,
  resetFilterSelects,
} from './app-ui.js';
import { createSyncController } from './app-sync.js';
import { createNotesController } from './app-notes.js';
import { createDeleteController } from './app-delete.js';
import { createEditorController } from './app-editor.js';

const pendingStorageWrites = new Set();
let graphSyncTimer = null;

const state = {
  storage: null,
  sessionId: 0,
  config: null,
  graph: null,
  graphSha: '',
  graphEtag: '',
  graphMutationId: 0,
  nodesById: new Map(),
  linkCounts: new Map(),
  filters: createDefaultFilters(),
  viewMode: 'list',
  lastListViewMode: 'list',
  sidebarTopicsOpen: true,
  sidebarTagsOpen: false,
  secondaryFiltersOpen: false,
  graphSelectedId: null,
  activeNote: null,
  noteHistory: [],
  detailTab: 'doc',
  editor: null,
  conflict: null,
  outboxCount: 0,
  ingestAbort: null,
  deleteInFlight: null,
  toastTimer: null,
  theme: 'auto',
};

async function runStorageWrite(sessionId, writeFn) {
  if (state.sessionId !== sessionId || !state.config) return null;
  const promise = Promise.resolve().then(writeFn);
  pendingStorageWrites.add(promise);
  try {
    return await promise;
  } finally {
    pendingStorageWrites.delete(promise);
  }
}

const context = {
  state,
  runStorageWrite,
  applyGraph: (...args) => notes.applyGraph(...args),
  renderAll: (...args) => renderAll(...args),
  renderActiveNote: (...args) => renderActiveNote(...args),
  updateNetworkStatus: (...args) => updateNetworkStatus(...args),
  createIngestSignal: (...args) => sync.createIngestSignal(...args),
  loadGraphFromNetwork: (...args) => sync.loadGraphFromNetwork(...args),
  refreshOutboxBadge: (...args) => sync.refreshOutboxBadge(...args),
  clearActiveNoteDom: (...args) => clearActiveNoteDom(...args),
};
const notes = createNotesController(context);
const sync = createSyncController(context);
const deletion = createDeleteController(context);
const editor = createEditorController(context);
const {
  updateGraphMeta,
  applyGraph,
  syncFilterControls,
  renderNotesList,
  setViewMode,
  selectGraphNode,
  renderActiveNote,
  openNote,
  navigateBackInHistory,
  showActiveNoteInGraph,
  clearFilters,
  clearActiveNoteDom,
} = notes;
const { loadGraphFromNetwork, refreshOutboxBadge, flushOutbox, runIngest } = sync;
const { clearDeleteDialogFields, closeDeleteDialog, openDeleteDialog, confirmDelete } = deletion;
const {
  openEditor,
  saveEditor,
  overwriteWithConflict,
  discardLocalEdits,
  copyLocalConflict,
  openCaptureDialog,
  closeCaptureDialog,
  resetCaptureForm,
  submitCapture,
  submitQuickCapture,
} = editor;

function updateNetworkStatus() {
  const online = currentOnline();
  const badge = byId('network-status');
  if (badge) {
    badge.textContent = online ? 'Онлайн' : 'Оффлайн';
    badge.classList.toggle('is-online', online);
    badge.classList.toggle('is-offline', !online);
  }
  const refreshButton = byId('refresh-button');
  if (refreshButton && !refreshButton.dataset.busy) refreshButton.disabled = !online;
  const ingestButton = byId('ingest-button');
  if (ingestButton) ingestButton.disabled = !online || Boolean(state.ingestAbort);
  const deleteButton = byId('note-delete-button');
  if (deleteButton) {
    deleteButton.disabled = !online || deleteButton.hidden || !state.activeNote?.sha || Boolean(state.deleteInFlight);
  }
}

function renderAll() {
  syncFilterControls();
  renderNotesList();
  updateGraphMeta();
  updateNetworkStatus();
  const detailView = byId('detail-view');
  if (state.activeNote && detailView && !detailView.hidden) {
    renderActiveNote();
  }
}

async function enterApp(config, preloaded = null) {
  stopGraphSync();
  state.sessionId += 1;
  const sessionId = state.sessionId;
  const isSameSession = () => state.sessionId === sessionId && Boolean(state.config);
  state.config = config;
  state.graphEtag = preloaded?.etag || '';
  show(byId('login-screen'), false);
  show(byId('app-screen'), true);
  showError('');
  closeSidebar();
  showView('list');

  if (preloaded && preloaded.graph) {
    applyGraph(preloaded.graph, preloaded.sha || '');
    renderAll();
  } else {
    let cached = null;
    try {
      cached = await state.storage.getCachedGraph();
    } catch {
      cached = null;
    }
    if (!isSameSession()) return;
    if (cached && cached.graph) {
      applyGraph(cached.graph, cached.sha || '');
      renderAll();
      if (currentOnline()) {
        await loadGraphFromNetwork({ showErrors: false });
      }
    } else {
      renderAll();
      if (currentOnline()) {
        await loadGraphFromNetwork({ showErrors: true });
      } else {
        showError('Нет сети и нет локального кеша graph.json. Подключитесь к интернету и нажмите «Обновить».');
      }
    }
  }

  if (!isSameSession()) return;
  reconcileGraphSync();
  await refreshOutboxBadge(sessionId);
  if (!isSameSession()) return;
  if (currentOnline() && state.outboxCount > 0) {
    await flushOutbox({ silent: true });
  }
}

function stopGraphSync() {
  if (graphSyncTimer !== null) clearInterval(graphSyncTimer);
  graphSyncTimer = null;
}

function reconcileGraphSync() {
  stopGraphSync();
  if (!state.config || !currentOnline() || document.visibilityState === 'hidden') return;
  const sessionId = state.sessionId;
  graphSyncTimer = setInterval(() => {
    if (state.sessionId !== sessionId || !state.config) {
      stopGraphSync();
      return;
    }
    if (currentOnline() && document.visibilityState !== 'hidden') {
      loadGraphFromNetwork({ silent: true, force: false });
    }
  }, 60000);
  if (typeof graphSyncTimer?.unref === 'function') graphSyncTimer.unref();
}

function handleVisibilityChange() {
  reconcileGraphSync();
  if (document.visibilityState === 'visible' && state.config && currentOnline()) {
    loadGraphFromNetwork({ silent: true, force: false });
  }
}

function handleFocus() {
  if (state.config && currentOnline() && document.visibilityState !== 'hidden') {
    loadGraphFromNetwork({ silent: true, force: false });
  }
}

function clearPrivateDom() {
  clear(byId('notes-list'));
  clear(byId('sidebar-topics-list'));
  clear(byId('sidebar-tags-list'));
  clear(byId('global-graph-stage'));
  show(byId('global-graph-view'), false);
  show(byId('global-graph-card'), false);
  setText(byId('global-graph-card-title'), '');
  setText(byId('global-graph-card-meta'), '');
  setText(byId('global-graph-hud'), '0 узлов · 0 связей');
  setText(byId('nav-count-all'), '0');
  setText(byId('nav-count-pending'), '0');
  setText(byId('nav-count-graph'), '0');
  setText(byId('tree-topics-count'), '0');
  setText(byId('tree-tags-count'), '0');
  show(byId('nav-pending-dot'), false);
  show(byId('nav-pending-icon'), true);
  clearActiveNoteDom();
  setText(byId('workspace-kicker'), 'Все заметки');
  setText(byId('results-count'), 'Нет данных');
  setText(byId('graph-meta'), 'graph.json не загружен');
  const searchInput = byId('search-input');
  const refreshButton = byId('refresh-button');
  if (refreshButton) {
    delete refreshButton.dataset.busy;
    refreshButton.disabled = !currentOnline();
  }
  if (searchInput) searchInput.value = '';
  const mobileSearch = byId('mobile-search-input');
  if (mobileSearch) mobileSearch.value = '';
  const quickInput = byId('quick-capture-input');
  if (quickInput) quickInput.value = '';
  show(byId('search-clear-button'), false);
  show(byId('mobile-search-clear'), false);
  show(byId('clear-filters-button'), false);
  show(byId('secondary-filters'), false);
  resetFilterSelects();
  const tokenInput = byId('login-token');
  if (tokenInput) tokenInput.value = '';
  setText(byId('outbox-count'), '0');
  const syncButton = byId('outbox-sync-button');
  if (syncButton) syncButton.classList.remove('has-items');
  setText(byId('ingest-status'), '');
  show(byId('ingest-status'), false);
  closeSidebar();
  const dialog = byId('capture-dialog');
  if (dialog && dialog.open) {
    closeCaptureDialog();
  }
  resetCaptureForm();
  const deleteDialog = byId('delete-dialog');
  if (deleteDialog && deleteDialog.open) {
    closeDeleteDialog();
  } else {
    clearDeleteDialogFields();
  }
  showError('');
}

function showLogin(message = '') {
  show(byId('app-screen'), false);
  show(byId('login-screen'), true);
  showView('list');
  clearPrivateDom();
  state.activeNote = null;
  state.noteHistory = [];
  state.detailTab = 'doc';
  state.viewMode = 'list';
  state.lastListViewMode = 'list';
  state.secondaryFiltersOpen = false;
  state.graphSelectedId = null;
  state.editor = null;
  state.conflict = null;
  state.deleteInFlight = null;
  state.filters = createDefaultFilters();
  setLoginError(message);
}

async function handleLogin(event) {
  event.preventDefault();
  const token = byId('login-token')?.value.trim() || '';
  const owner = byId('login-owner')?.value.trim() || 'SvinayaRulka';
  const repo = byId('login-repo')?.value.trim() || 'corp-kb';
  const branch = byId('login-branch')?.value.trim() || 'main';
  setLoginError('');
  if (!token) {
    setLoginError('Введите Fine-grained PAT.');
    return;
  }
  const candidate = { owner, repo, branch, token };
  const submit = byId('login-submit-button');
  if (submit) submit.disabled = true;
  try {
    const { graph, sha, etag } = await fetchGraph(candidate);
    state.storage.saveConfig(candidate);
    try {
      await state.storage.saveGraph(graph, sha);
    } catch {
      // cache is optional
    }
    if (byId('login-token')) byId('login-token').value = '';
    await enterApp(candidate, { graph, sha, etag });
    showToast('Вход выполнен.', state);
  } catch (error) {
    setLoginError(error?.message || 'Не удалось проверить PAT.');
  } finally {
    if (submit) submit.disabled = false;
  }
}

async function handleLogout() {
  const confirmed = window.confirm('Сбросить PAT и удалить все локальные данные (кеш заметок и офлайн-очередь) на этом устройстве?');
  if (!confirmed) return;
  state.sessionId += 1;
  stopGraphSync();
  state.config = null;
  state.graph = null;
  state.graphSha = '';
  state.graphEtag = '';
  state.nodesById = new Map();
  state.linkCounts = new Map();
  state.activeNote = null;
  state.noteHistory = [];
  state.editor = null;
  state.conflict = null;
  state.deleteInFlight = null;
  state.outboxCount = 0;
  closeDeleteDialog();
  if (state.ingestAbort) {
    try {
      state.ingestAbort.abort();
    } catch {
      // ignore abort errors
    }
    state.ingestAbort = null;
  }
  if (pendingStorageWrites.size > 0) {
    await Promise.allSettled([...pendingStorageWrites]);
  }
  try {
    await state.storage.wipeAll();
  } catch (error) {
    showError(`Не удалось полностью очистить локальные данные: ${error?.message || 'ошибка'}`);
  }
  state.theme = 'auto';
  applyTheme(state);
  showLogin();
  showToast('PAT сброшен, локальные данные удалены.', state);
}

function handleOnline() {
  updateNetworkStatus();
  if (!state.config) return;
  reconcileGraphSync();
  loadGraphFromNetwork({ silent: true, force: false });
  flushOutbox({ silent: true });
}

function handleOffline() {
  reconcileGraphSync();
  updateNetworkStatus();
  showToast('Нет сети — работаем с офлайн-кешем.', state);
}

function bindFilterSelect(id, key) {
  const select = byId(id);
  if (!select) return;
  select.addEventListener('change', (event) => {
    state.filters[key] = event.target.value;
    renderNotesList();
  });
}

function updateSearchQuery(value) {
  state.filters.query = value;
  renderNotesList();
}

function handleSidebarNavClick(event) {
  const target = event.target;
  if (!target || typeof target.closest !== 'function') return;

  const treeToggle = target.closest('[data-tree-toggle]');
  if (treeToggle) {
    const which = treeToggle.getAttribute('data-tree-toggle');
    if (which === 'topics') state.sidebarTopicsOpen = !state.sidebarTopicsOpen;
    if (which === 'tags') state.sidebarTagsOpen = !state.sidebarTagsOpen;
    notes.renderSidebar();
    return;
  }

  const navView = target.closest('[data-nav-view]');
  if (navView) {
    const view = navView.getAttribute('data-nav-view');
    state.noteHistory = [];
    showView('list');
    if (view === 'graph') {
      setViewMode('graph');
    } else {
      state.filters.topic = '';
      state.filters.tag = '';
      state.filters.entity = '';
      state.filters.kind = '';
      state.filters.status = view === 'pending' ? 'pending_ai' : '';
      syncFilterControls();
      setViewMode(state.lastListViewMode || 'list');
    }
    closeSidebar();
    return;
  }

  const topicBtn = target.closest('[data-sidebar-topic]');
  if (topicBtn) {
    state.noteHistory = [];
    state.filters.topic = topicBtn.getAttribute('data-sidebar-topic') || '';
    state.filters.tag = '';
    state.filters.entity = '';
    state.filters.kind = '';
    state.filters.status = '';
    syncFilterControls();
    showView('list');
    if (state.viewMode === 'graph') state.viewMode = state.lastListViewMode || 'list';
    renderNotesList();
    closeSidebar();
    return;
  }

  const tagBtn = target.closest('[data-sidebar-tag]');
  if (tagBtn) {
    state.noteHistory = [];
    state.filters.tag = tagBtn.getAttribute('data-sidebar-tag') || '';
    state.filters.topic = '';
    state.filters.entity = '';
    state.filters.kind = '';
    state.filters.status = '';
    syncFilterControls();
    showView('list');
    if (state.viewMode === 'graph') state.viewMode = state.lastListViewMode || 'list';
    renderNotesList();
    closeSidebar();
  }
}

function bindEvents() {
  byId('login-form')?.addEventListener('submit', handleLogin);
  byId('refresh-button')?.addEventListener('click', () => {
    closeSidebar();
    loadGraphFromNetwork({ showErrors: true, force: true });
  });
  byId('ingest-button')?.addEventListener('click', () => {
    closeSidebar();
    runIngest();
  });
  byId('outbox-sync-button')?.addEventListener('click', () => {
    closeSidebar();
    flushOutbox();
  });
  byId('new-note-button')?.addEventListener('click', () => {
    closeSidebar();
    openCaptureDialog();
  });
  byId('logout-button')?.addEventListener('click', handleLogout);

  byId('sidebar-nav')?.addEventListener('click', handleSidebarNavClick);
  byId('mobile-menu-button')?.addEventListener('click', openSidebar);
  byId('sidebar-close-button')?.addEventListener('click', closeSidebar);
  byId('sidebar-scrim')?.addEventListener('click', closeSidebar);

  byId('mobile-graph-button')?.addEventListener('click', () => {
    state.noteHistory = [];
    showView('list');
    setViewMode(state.viewMode === 'graph' ? (state.lastListViewMode || 'list') : 'graph');
  });
  byId('mobile-capture-trigger')?.addEventListener('click', openCaptureDialog);
  byId('mobile-capture-plus')?.addEventListener('click', openCaptureDialog);

  byId('search-input')?.addEventListener('input', (event) => updateSearchQuery(event.target.value));
  byId('mobile-search-input')?.addEventListener('input', (event) => updateSearchQuery(event.target.value));
  byId('search-clear-button')?.addEventListener('click', () => updateSearchQuery(''));
  byId('mobile-search-clear')?.addEventListener('click', () => updateSearchQuery(''));

  byId('filters-toggle-button')?.addEventListener('click', () => {
    state.secondaryFiltersOpen = !state.secondaryFiltersOpen;
    renderNotesList();
  });

  byId('view-switcher')?.addEventListener('click', (event) => {
    const btn = event.target && typeof event.target.closest === 'function'
      ? event.target.closest('[data-view-mode]')
      : null;
    if (btn) setViewMode(btn.getAttribute('data-view-mode'));
  });

  byId('quick-capture-form')?.addEventListener('submit', submitQuickCapture);

  bindFilterSelect('filter-topic', 'topic');
  bindFilterSelect('filter-tag', 'tag');
  bindFilterSelect('filter-entity', 'entity');
  bindFilterSelect('filter-kind', 'kind');
  bindFilterSelect('filter-status', 'status');
  byId('sort-select')?.addEventListener('change', (event) => {
    state.filters.sort = event.target.value || 'relevance';
    renderNotesList();
  });
  byId('clear-filters-button')?.addEventListener('click', clearFilters);

  byId('notes-list')?.addEventListener('click', (event) => {
    const target = event.target && typeof event.target.closest === 'function'
      ? event.target.closest('[data-note-id], [data-action]')
      : null;
    if (!target) return;
    if (target.getAttribute('data-action') === 'clear-filters') {
      clearFilters();
      return;
    }
    if (target.getAttribute('data-note-id')) {
      state.noteHistory = [];
      openNote(target.getAttribute('data-note-id'), { pushHistory: false });
    }
  });

  byId('global-graph-stage')?.addEventListener('click', (event) => {
    const nodeEl = event.target && typeof event.target.closest === 'function'
      ? event.target.closest('[data-graph-node-id]')
      : null;
    if (nodeEl) selectGraphNode(nodeEl.getAttribute('data-graph-node-id'));
  });
  byId('global-graph-stage')?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const nodeEl = event.target && typeof event.target.closest === 'function'
      ? event.target.closest('[data-graph-node-id]')
      : null;
    if (nodeEl) {
      event.preventDefault();
      selectGraphNode(nodeEl.getAttribute('data-graph-node-id'));
    }
  });
  byId('global-graph-open-button')?.addEventListener('click', (event) => {
    const id = event.currentTarget?.dataset?.noteId || state.graphSelectedId;
    if (id) {
      state.noteHistory = [];
      openNote(id, { pushHistory: false });
    }
  });

  byId('detail-view')?.addEventListener('click', (event) => {
    const target = event.target && typeof event.target.closest === 'function'
      ? event.target.closest('[data-note-id]')
      : null;
    if (target) openNote(target.getAttribute('data-note-id'), { pushHistory: true });
  });

  byId('detail-mobile-tabs')?.addEventListener('click', (event) => {
    const btn = event.target && typeof event.target.closest === 'function'
      ? event.target.closest('[data-detail-tab]')
      : null;
    if (!btn) return;
    state.detailTab = btn.getAttribute('data-detail-tab') === 'relations' ? 'relations' : 'doc';
    setDetailMobileTab(state.detailTab);
  });

  byId('note-graph')?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const target = event.target && typeof event.target.closest === 'function'
      ? event.target.closest('[data-note-id]')
      : null;
    if (target) {
      event.preventDefault();
      openNote(target.getAttribute('data-note-id'), { pushHistory: true });
    }
  });

  byId('note-back-button')?.addEventListener('click', () => {
    state.noteHistory = [];
    showError('');
    showView('list');
  });
  byId('note-history-back-button')?.addEventListener('click', navigateBackInHistory);
  byId('note-show-in-graph-button')?.addEventListener('click', showActiveNoteInGraph);
  byId('note-edit-button')?.addEventListener('click', openEditor);
  byId('note-delete-button')?.addEventListener('click', openDeleteDialog);
  byId('delete-cancel-button')?.addEventListener('click', closeDeleteDialog);
  byId('delete-confirm-button')?.addEventListener('click', confirmDelete);
  const deleteDialog = byId('delete-dialog');
  deleteDialog?.addEventListener('cancel', (event) => {
    if (state.deleteInFlight) event.preventDefault();
  });
  deleteDialog?.addEventListener('close', () => {
    clearDeleteDialogFields();
  });
  byId('editor-save-button')?.addEventListener('click', saveEditor);
  byId('editor-cancel-button')?.addEventListener('click', () => {
    state.conflict = null;
    show(byId('conflict-panel'), false);
    setEditorStatus('');
    showView('detail');
    renderActiveNote();
  });
  byId('conflict-overwrite-button')?.addEventListener('click', overwriteWithConflict);
  byId('conflict-discard-button')?.addEventListener('click', discardLocalEdits);
  byId('conflict-copy-button')?.addEventListener('click', copyLocalConflict);

  byId('capture-form')?.addEventListener('submit', submitCapture);
  byId('capture-cancel-button')?.addEventListener('click', closeCaptureDialog);

  document.querySelectorAll('.theme-toggle-button').forEach((button) => {
    button.addEventListener('click', () => toggleTheme(state));
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && byId('sidebar')?.classList.contains('is-open')) {
      closeSidebar();
    }
  });

  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);
  document.addEventListener('visibilitychange', handleVisibilityChange);
  window.addEventListener('focus', handleFocus);
}

export async function init() {
  state.storage = new KbStorage();
  initTheme(state);
  bindEvents();
  updateNetworkStatus();
  registerServiceWorker();
  const config = state.storage.getConfig();
  if (config && config.token) {
    await enterApp(config);
  } else {
    showLogin();
  }
}

function start() {
  init().catch((error) => {
    const box = byId('global-error');
    if (box) {
      box.textContent = error?.message || 'Ошибка запуска интерфейса.';
      box.hidden = false;
    }
  });
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
}
