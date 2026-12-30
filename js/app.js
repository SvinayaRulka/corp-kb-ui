import {
  DELETE_COMMIT_MESSAGE,
  GitHubApiError,
  assertNotePath,
  createInboxFile,
  deleteNoteFile,
  fetchFile,
  fetchGraph,
  listIngestRuns,
  pollIngestRun,
  triggerIngestWorkflow,
  updateNoteFile,
} from './github.js';
import { buildInboxFile } from './inbox.js';
import { KB_KINDS, KB_STATUSES, KB_TOPICS, collectFacets, searchNotes } from './search.js';
import { parseFrontmatter, renderMarkdown, sanitizeUrl } from './markdown.js';
import { buildNeighborGraph, layoutNeighborGraph, renderNeighborGraphSvg } from './graph.js';
import { KbStorage } from './storage.js';

const THEME_KEY = 'corp_kb_theme_v1';
const INGEST_TIMEOUT_MS = 120000;
const TOPIC_LABELS = {
  stocks: 'Акции и стоки',
  career: 'Карьера',
  'ai-it': 'AI и IT',
  home: 'Дом',
  finance: 'Финансы',
  ideas: 'Идеи',
  life: 'Жизнь',
  unsorted: 'Без темы',
};
const KIND_LABELS = {
  quote: 'Цитата',
  link: 'Ссылка',
  idea: 'Идея',
  howto: 'Инструкция',
  ref: 'Справочник',
};
const STATUS_LABELS = {
  processed: 'Разобрано',
  pending_ai: 'Ждёт AI',
};
const RELATION_TYPE_LABELS = {
  related: 'related',
  manual: 'ручная связь',
  backlink: 'backlink',
};

function createDefaultFilters() {
  return {
    query: '',
    topic: '',
    tag: '',
    entity: '',
    kind: '',
    status: '',
    sort: 'relevance',
  };
}

const pendingStorageWrites = new Set();

const state = {
  storage: null,
  sessionId: 0,
  config: null,
  graph: null,
  graphSha: '',
  nodesById: new Map(),
  filters: createDefaultFilters(),
  activeNote: null,
  editor: null,
  conflict: null,
  outboxCount: 0,
  ingestAbort: null,
  deleteInFlight: null,
  toastTimer: null,
  theme: 'auto',
};

function byId(id) {
  return document.getElementById(id);
}

function show(node, visible) {
  if (!node) return;
  node.hidden = !visible;
}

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

function clear(node) {
  if (node) node.replaceChildren();
}

function setText(node, text) {
  if (node) node.textContent = String(text ?? '');
}

function appendChildren(node, children) {
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === undefined || child === null || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else {
      node.appendChild(child);
    }
  }
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') {
      node.textContent = String(value);
    } else if (key === 'class') {
      node.className = String(value);
    } else if (key === 'dataset') {
      for (const [dataKey, dataValue] of Object.entries(value)) {
        if (dataValue !== undefined && dataValue !== null) node.dataset[dataKey] = String(dataValue);
      }
    } else if (key === 'hidden') {
      node.hidden = Boolean(value);
    } else if (key === 'disabled') {
      node.disabled = Boolean(value);
    } else if (key === 'value') {
      node.value = String(value);
    } else {
      node.setAttribute(key, String(value));
    }
  }
  appendChildren(node, children);
  return node;
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  try {
    return date.toLocaleDateString('ru-RU', { year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function formatDateTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  try {
    return date.toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
  } catch {
    return date.toISOString();
  }
}

function showError(message) {
  const box = byId('global-error');
  if (!box) return;
  box.textContent = message ? String(message) : '';
  box.hidden = !message;
}

function showToast(message) {
  const toast = byId('toast');
  if (!toast) return;
  toast.textContent = message ? String(message) : '';
  toast.hidden = !message;
  if (state.toastTimer) clearTimeout(state.toastTimer);
  if (message) {
    state.toastTimer = setTimeout(() => {
      toast.hidden = true;
    }, 4200);
  }
}

function setLoginError(message) {
  const box = byId('login-error');
  if (!box) return;
  box.textContent = message ? String(message) : '';
  box.hidden = !message;
}

function setEditorStatus(message, isError = false) {
  const box = byId('editor-status');
  if (!box) return;
  box.textContent = message ? String(message) : '';
  box.hidden = !message;
  box.classList.toggle('is-error', Boolean(isError));
}

function setCaptureError(message) {
  const box = byId('capture-error');
  if (!box) return;
  box.textContent = message ? String(message) : '';
  box.hidden = !message;
}

function applyTheme() {
  const root = document.documentElement;
  if (state.theme === 'auto') {
    delete root.dataset.theme;
  } else {
    root.dataset.theme = state.theme;
  }
  const labels = {
    auto: 'Тема: авто',
    light: 'Тема: светлая',
    dark: 'Тема: тёмная',
  };
  document.querySelectorAll('.theme-toggle-button').forEach((button) => {
    button.textContent = labels[state.theme];
    button.setAttribute('aria-label', `Переключить тему, сейчас: ${labels[state.theme]}`);
  });
}

function initTheme() {
  let stored = null;
  try {
    stored = window.localStorage.getItem(THEME_KEY);
  } catch {
    stored = null;
  }
  state.theme = ['auto', 'light', 'dark'].includes(stored) ? stored : 'auto';
  applyTheme();
}

function toggleTheme() {
  const order = ['auto', 'light', 'dark'];
  const nextIndex = (order.indexOf(state.theme) + 1) % order.length;
  state.theme = order[nextIndex];
  try {
    window.localStorage.setItem(THEME_KEY, state.theme);
  } catch {
    // ignore storage restriction
  }
  applyTheme();
}

function currentOnline() {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false;
}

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

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const register = () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // service worker is an enhancement; the app still works without it
    });
  };
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

function showView(name) {
  show(byId('list-view'), name === 'list');
  show(byId('detail-view'), name === 'detail');
  show(byId('editor-view'), name === 'editor');
}

function updateGraphMeta() {
  const meta = byId('graph-meta');
  if (!meta) return;
  if (!state.graph) {
    meta.textContent = 'graph.json не загружен';
    return;
  }
  const nodes = Array.isArray(state.graph.nodes) ? state.graph.nodes.length : 0;
  const generated = state.graph.generated_at ? formatDateTime(state.graph.generated_at) : 'дата не указана';
  meta.textContent = `graph.json · заметок: ${nodes} · обновлён: ${generated}`;
}

function applyGraph(graph, sha) {
  state.graph = graph;
  state.graphSha = sha || '';
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  state.nodesById = new Map(
    nodes.filter((node) => node && node.id).map((node) => [node.id, node]),
  );
}

function fillSelect(select, options, currentValue) {
  if (!select) return;
  clear(select);
  for (const option of options) {
    const element = document.createElement('option');
    element.value = option.value;
    element.textContent = option.label;
    select.appendChild(element);
  }
  if (currentValue && !options.some((option) => option.value === currentValue)) {
    const extra = document.createElement('option');
    extra.value = currentValue;
    extra.textContent = currentValue;
    select.appendChild(extra);
  }
  select.value = currentValue || '';
}

function facetCount(facetsList, value) {
  const found = (facetsList || []).find((item) => item.value === value);
  return found ? found.count : 0;
}

function syncFilterControls() {
  const facets = collectFacets(state.graph);
  fillSelect(
    byId('filter-topic'),
    [
      { value: '', label: 'Все темы' },
      ...KB_TOPICS.map((topic) => ({
        value: topic,
        label: `${TOPIC_LABELS[topic] || topic} (${facetCount(facets.topics, topic)})`,
      })),
    ],
    state.filters.topic,
  );
  fillSelect(
    byId('filter-tag'),
    [
      { value: '', label: 'Все теги' },
      ...facets.tags.map((item) => ({ value: item.value, label: `${item.value} (${item.count})` })),
    ],
    state.filters.tag,
  );
  fillSelect(
    byId('filter-entity'),
    [
      { value: '', label: 'Все сущности' },
      ...facets.entities.map((item) => ({ value: item.value, label: `${item.value} (${item.count})` })),
    ],
    state.filters.entity,
  );
  fillSelect(
    byId('filter-kind'),
    [
      { value: '', label: 'Все типы' },
      ...KB_KINDS.map((kind) => ({
        value: kind,
        label: `${KIND_LABELS[kind] || kind} (${facetCount(facets.kinds, kind)})`,
      })),
    ],
    state.filters.kind,
  );
  fillSelect(
    byId('filter-status'),
    [
      { value: '', label: 'Все статусы' },
      ...KB_STATUSES.map((status) => ({
        value: status,
        label: `${STATUS_LABELS[status] || status} (${facetCount(facets.statuses, status)})`,
      })),
    ],
    state.filters.status,
  );
  const sortSelect = byId('sort-select');
  if (sortSelect) sortSelect.value = state.filters.sort || 'relevance';
}

function renderNoteCard(node) {
  const listItem = el('li', { class: 'note-item' });
  const button = el('button', {
    type: 'button',
    class: 'note-card-button',
    dataset: { noteId: node.id },
  });
  button.appendChild(el('span', { class: 'note-card-title', text: node.title || node.id }));

  const metaRow = el('span', { class: 'note-card-meta' });
  if (node.topic) {
    metaRow.appendChild(el('span', {
      class: 'chip chip-topic',
      text: TOPIC_LABELS[node.topic] || node.topic,
    }));
  }
  if (node.kind) {
    metaRow.appendChild(el('span', {
      class: 'chip chip-kind',
      text: KIND_LABELS[node.kind] || node.kind,
    }));
  }
  if (node.status) {
    metaRow.appendChild(el('span', {
      class: 'chip chip-status',
      text: STATUS_LABELS[node.status] || node.status,
    }));
  }
  if (node.created) {
    metaRow.appendChild(el('span', { class: 'note-card-date', text: formatDate(node.created) }));
  }
  button.appendChild(metaRow);

  if (node.summary) {
    button.appendChild(el('span', { class: 'note-card-summary', text: node.summary }));
  }

  const tags = Array.isArray(node.tags) ? node.tags : [];
  const entities = Array.isArray(node.entities) ? node.entities : [];
  if (tags.length > 0 || entities.length > 0) {
    const chips = el('span', { class: 'note-card-tags' });
    for (const tag of tags) chips.appendChild(el('span', { class: 'chip chip-tag', text: `#${tag}` }));
    for (const entity of entities) chips.appendChild(el('span', { class: 'chip chip-entity', text: `@${entity}` }));
    button.appendChild(chips);
  }

  listItem.appendChild(button);
  return listItem;
}

function renderNotesList() {
  const list = byId('notes-list');
  if (!list) return;
  clear(list);
  const results = searchNotes(state.graph, state.filters);
  const count = byId('results-count');
  if (!state.graph) {
    if (count) count.textContent = 'Нет данных: нажмите «Обновить» или войдите заново.';
    list.appendChild(el('li', { class: 'empty-state', text: 'graph.json ещё не загружен.' }));
    return;
  }
  if (count) count.textContent = results.length > 0 ? `Найдено: ${results.length}` : 'Ничего не найдено';
  if (results.length === 0) {
    list.appendChild(el('li', { class: 'empty-state', text: 'Нет заметок по выбранным условиям.' }));
    return;
  }
  for (const node of results) {
    list.appendChild(renderNoteCard(node));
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

function externalLink(url) {
  const safeUrl = sanitizeUrl(url);
  if (!safeUrl) return String(url);
  const anchor = document.createElement('a');
  anchor.setAttribute('href', safeUrl);
  anchor.setAttribute('target', '_blank');
  anchor.setAttribute('rel', 'noopener noreferrer');
  anchor.textContent = String(url);
  return anchor;
}

function addMetaItem(container, label, value) {
  const item = el('div', { class: 'meta-item' });
  item.appendChild(el('dt', { text: label }));
  const dd = el('dd');
  if (value && typeof value === 'object' && typeof value.nodeType === 'number') {
    dd.appendChild(value);
  } else {
    dd.textContent = value === undefined || value === null || value === '' ? '—' : String(value);
  }
  item.appendChild(dd);
  container.appendChild(item);
}

function renderNoteMeta(data, node, active) {
  const container = byId('note-meta');
  if (!container) return;
  clear(container);
  addMetaItem(container, 'ID', active.id);
  const created = data.created || node?.created || '';
  if (created) addMetaItem(container, 'Создано', formatDateTime(created));
  const topic = data.topic || node?.topic || '';
  if (topic) {
    addMetaItem(container, 'Тема', `${topic}${TOPIC_LABELS[topic] ? ` · ${TOPIC_LABELS[topic]}` : ''}`);
  }
  const kind = data.kind || node?.kind || '';
  if (kind) addMetaItem(container, 'Тип', `${kind}${KIND_LABELS[kind] ? ` · ${KIND_LABELS[kind]}` : ''}`);
  const status = data.status || node?.status || '';
  if (status) addMetaItem(container, 'Статус', `${status}${STATUS_LABELS[status] ? ` · ${STATUS_LABELS[status]}` : ''}`);
  if (data.source) addMetaItem(container, 'Источник', data.source);
  if (data.device) addMetaItem(container, 'Устройство', data.device);
  if (data.url) addMetaItem(container, 'URL', externalLink(data.url));

  const tags = Array.isArray(data.tags) ? data.tags : [];
  if (tags.length > 0) {
    const chips = el('div', { class: 'meta-chips' });
    for (const tag of tags) chips.appendChild(el('span', { class: 'chip chip-tag', text: `#${tag}` }));
    addMetaItem(container, 'Теги', chips);
  }
  const entities = Array.isArray(data.entities) ? data.entities : [];
  if (entities.length > 0) {
    const chips = el('div', { class: 'meta-chips' });
    for (const entity of entities) chips.appendChild(el('span', { class: 'chip chip-entity', text: `@${entity}` }));
    addMetaItem(container, 'Сущности', chips);
  }
  if (data.sha256) addMetaItem(container, 'sha256', data.sha256);
}

function renderRelationList(listElement, emptyText, entries) {
  if (!listElement) return;
  clear(listElement);
  if (entries.length === 0) {
    listElement.appendChild(el('li', { class: 'empty-state small', text: emptyText }));
    return;
  }
  for (const entry of entries) {
    const item = el('li', { class: 'relation-item' });
    item.appendChild(el('button', {
      type: 'button',
      class: 'relation-link',
      dataset: { noteId: entry.neighbor.id },
      text: entry.neighbor.title || entry.neighbor.id,
    }));
    if (entry.detail) {
      item.appendChild(el('span', { class: 'relation-why', text: ` — ${entry.detail}` }));
    }
    listElement.appendChild(item);
  }
}

function renderRelations(noteId) {
  const graph = state.graph || { nodes: [], edges: [], backlinks: {} };
  const model = buildNeighborGraph(graph, noteId);
  const outgoing = model.neighbors
    .filter((neighbor) => neighbor.outgoing)
    .map((neighbor) => {
      const relations = neighbor.relations.filter((relation) => relation.direction === 'outgoing');
      const why = relations.map((relation) => relation.why).filter(Boolean).join('; ');
      const type = relations[0]?.type || 'related';
      return { neighbor, detail: why || RELATION_TYPE_LABELS[type] || type };
    });
  const incoming = model.neighbors
    .filter((neighbor) => neighbor.incoming)
    .map((neighbor) => {
      const relations = neighbor.relations.filter((relation) => relation.direction === 'incoming');
      const why = relations.map((relation) => relation.why).filter(Boolean).join('; ');
      const type = relations[0]?.type || 'backlink';
      return { neighbor, detail: why || RELATION_TYPE_LABELS[type] || type };
    });
  renderRelationList(byId('note-outgoing-list'), 'Нет исходящих связей.', outgoing);
  renderRelationList(byId('note-incoming-list'), 'Нет входящих связей.', incoming);
}

function renderNoteGraph(noteId) {
  const container = byId('note-graph');
  if (!container) return;
  clear(container);
  const graph = state.graph || { nodes: [], edges: [], backlinks: {} };
  const model = buildNeighborGraph(graph, noteId);
  const layout = layoutNeighborGraph(model, { width: 360, height: 280 });
  container.appendChild(renderNeighborGraphSvg(layout, { document }));
}

function extractTitle(data, body, node, id) {
  const headingMatch = /^#\s+(.+)$/m.exec(body || '');
  if (headingMatch) return headingMatch[1].trim();
  if (typeof data?.title === 'string' && data.title.trim()) return data.title.trim();
  if (node?.title) return node.title;
  return id;
}

function renderActiveNote() {
  const active = state.activeNote;
  if (!active) return;
  const node = state.nodesById.get(active.id) || active.node || {};
  const { data, body } = parseFrontmatter(active.content || '');
  setText(byId('note-title'), extractTitle(data, body, node, active.id));
  renderNoteMeta(data, node, active);

  const bodyElement = byId('note-body');
  if (bodyElement) {
    clear(bodyElement);
    if (body.trim()) {
      bodyElement.appendChild(renderMarkdown(body, { existingIds: state.nodesById }));
    } else {
      bodyElement.appendChild(el('p', { class: 'empty-state small', text: 'Пустая заметка.' }));
    }
  }
  renderRelations(active.id);
  renderNoteGraph(active.id);
  show(byId('note-edit-button'), Boolean(active.sha));
  const deleteButton = byId('note-delete-button');
  if (deleteButton) {
    deleteButton.hidden = !active.sha;
    deleteButton.disabled = !active.sha || !currentOnline() || Boolean(state.deleteInFlight);
  }
}

function hideNoteDeleteButton() {
  const button = byId('note-delete-button');
  if (!button) return;
  button.hidden = true;
  button.disabled = true;
}

function renderNoteLoading() {
  const active = state.activeNote;
  const node = active ? state.nodesById.get(active.id) : null;
  setText(byId('note-title'), node?.title || active?.id || 'Заметка');
  clear(byId('note-meta'));
  const bodyElement = byId('note-body');
  if (bodyElement) {
    clear(bodyElement);
    bodyElement.appendChild(el('p', { class: 'empty-state small', text: 'Загрузка заметки…' }));
  }
  clear(byId('note-outgoing-list'));
  clear(byId('note-incoming-list'));
  clear(byId('note-graph'));
  show(byId('note-edit-button'), false);
  hideNoteDeleteButton();
}

function showNoteError(message) {
  setText(byId('note-title'), state.activeNote?.id || 'Заметка');
  clear(byId('note-meta'));
  const bodyElement = byId('note-body');
  if (bodyElement) {
    clear(bodyElement);
    bodyElement.appendChild(el('p', { class: 'form-error', text: message }));
  }
  clear(byId('note-outgoing-list'));
  clear(byId('note-incoming-list'));
  clear(byId('note-graph'));
  show(byId('note-edit-button'), false);
  hideNoteDeleteButton();
}

async function openNote(noteId) {
  const config = state.config;
  if (!noteId || !config) return;
  const sessionId = state.sessionId;
  const isSameSession = () => state.sessionId === sessionId && Boolean(state.config);
  const node = state.nodesById.get(noteId);
  let path;
  try {
    path = assertNotePath(node?.path || `notes/${noteId}.md`);
  } catch (error) {
    const message = error?.message || 'Недопустимый путь заметки.';
    state.activeNote = { id: noteId, path: node?.path || '', node, sha: '', content: '' };
    state.conflict = null;
    showView('detail');
    showNoteError(message);
    showError(message);
    return;
  }
  const active = { id: noteId, path, node, sha: '', content: '' };
  state.activeNote = active;
  state.conflict = null;
  showError('');
  showView('detail');
  renderNoteLoading();

  let cached = null;
  try {
    cached = await state.storage.getCachedNote(path);
  } catch {
    cached = null;
  }
  if (state.activeNote !== active) return;
  if (cached && typeof cached.content === 'string') {
    active.sha = cached.sha || '';
    active.content = cached.content;
    renderActiveNote();
  }

  if (!currentOnline()) {
    if (!cached) {
      showNoteError('Заметка не сохранена на устройстве. Подключитесь к сети, чтобы открыть её.');
    }
    return;
  }

  try {
    const file = await fetchFile(config, path);
    if (!isSameSession() || state.activeNote !== active) return;
    active.sha = file.sha;
    active.content = file.content;
    active.path = path;
    try {
      await runStorageWrite(sessionId, () => state.storage.cacheNote({ id: noteId, path: active.path, sha: file.sha, content: file.content }));
    } catch {
      // cache is optional
    }
    if (!isSameSession() || state.activeNote !== active) return;
    renderActiveNote();
  } catch (error) {
    if (!isSameSession() || state.activeNote !== active) return;
    if (!cached) {
      showNoteError(error?.message || 'Не удалось открыть заметку.');
    } else {
      showError(error?.message || 'Не удалось обновить заметку, показана кешированная версия.');
    }
  }
}

async function loadGraphFromNetwork(options = {}) {
  const showErrors = options.showErrors !== false;
  const config = state.config;
  if (!config || !currentOnline()) return false;
  const sessionId = state.sessionId;
  const isSameSession = () => state.sessionId === sessionId && Boolean(state.config);
  const refreshButton = byId('refresh-button');
  if (refreshButton) {
    refreshButton.dataset.busy = '1';
    refreshButton.disabled = true;
  }
  try {
    const { graph, sha } = await fetchGraph(config);
    if (!isSameSession()) return false;
    try {
      await runStorageWrite(sessionId, () => state.storage.saveGraph(graph, sha));
    } catch {
      // cache is optional; UI still gets fresh graph
    }
    if (!isSameSession()) return false;
    applyGraph(graph, sha);
    renderAll();
    return true;
  } catch (error) {
    if (!isSameSession()) return false;
    if (showErrors) showError(error?.message || 'Не удалось обновить graph.json.');
    return false;
  } finally {
    if (refreshButton) {
      delete refreshButton.dataset.busy;
      refreshButton.disabled = !currentOnline();
    }
  }
}

async function flushOutbox(options = {}) {
  const silent = Boolean(options.silent);
  const config = state.config;
  if (!config) return null;
  const sessionId = state.sessionId;
  const isSameSession = () => state.sessionId === sessionId && Boolean(state.config);
  if (!currentOnline()) {
    if (!silent) showToast('Нет сети — синхронизация очереди отложена.');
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
      showToast(`Отправлено из офлайн-очереди: ${result.sent.length}.`);
    } else if (!silent && result.remaining.length === 0) {
      showToast('Офлайн-очередь пуста.');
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

async function enterApp(config, preloaded = null) {
  state.sessionId += 1;
  const sessionId = state.sessionId;
  const isSameSession = () => state.sessionId === sessionId && Boolean(state.config);
  state.config = config;
  show(byId('login-screen'), false);
  show(byId('app-screen'), true);
  showError('');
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
  await refreshOutboxBadge(sessionId);
  if (!isSameSession()) return;
  if (currentOnline() && state.outboxCount > 0) {
    await flushOutbox({ silent: true });
  }
}

function resetFilterSelects() {
  for (const id of ['filter-topic', 'filter-tag', 'filter-entity', 'filter-kind', 'filter-status']) {
    const select = byId(id);
    if (!select) continue;
    clear(select);
    const option = document.createElement('option');
    option.value = '';
    option.textContent = '';
    select.appendChild(option);
    select.value = '';
  }
  const sortSelect = byId('sort-select');
  if (sortSelect) sortSelect.value = 'relevance';
}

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

const POST_DELETE_REBUILD_FALLBACK = 'graph.json и ссылки соседей дочистятся при ближайшем kb ingest на ПК или cron.';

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

function clearActiveNoteDom() {
  setText(byId('note-title'), '');
  clear(byId('note-meta'));
  clear(byId('note-body'));
  clear(byId('note-outgoing-list'));
  clear(byId('note-incoming-list'));
  clear(byId('note-graph'));
  const textarea = byId('editor-textarea');
  if (textarea) textarea.value = '';
  setText(byId('editor-path'), '');
  setEditorStatus('');
  show(byId('conflict-panel'), false);
  setText(byId('conflict-local'), '');
  setText(byId('conflict-remote'), '');
  hideNoteDeleteButton();
}

function clearPrivateDom() {
  clear(byId('notes-list'));
  clearActiveNoteDom();
  setText(byId('results-count'), 'Нет данных');
  setText(byId('graph-meta'), 'graph.json не загружен');
  const searchInput = byId('search-input');
  if (searchInput) searchInput.value = '';
  resetFilterSelects();
  const tokenInput = byId('login-token');
  if (tokenInput) tokenInput.value = '';
  setText(byId('outbox-count'), '0');
  const syncButton = byId('outbox-sync-button');
  if (syncButton) syncButton.classList.remove('has-items');
  setText(byId('ingest-status'), '');
  show(byId('ingest-status'), false);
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
    const { graph, sha } = await fetchGraph(candidate);
    state.storage.saveConfig(candidate);
    try {
      await state.storage.saveGraph(graph, sha);
    } catch {
      // cache is optional
    }
    if (byId('login-token')) byId('login-token').value = '';
    await enterApp(candidate, { graph, sha });
    showToast('Вход выполнен.');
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
  state.config = null;
  state.graph = null;
  state.graphSha = '';
  state.nodesById = new Map();
  state.activeNote = null;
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
  applyTheme();
  showLogin();
  showToast('PAT сброшен, локальные данные удалены.');
}

function openEditor() {
  const active = state.activeNote;
  if (!active) return;
  if (!active.sha) {
    showError('Нет sha текущей версии — обновите заметку перед редактированием.');
    return;
  }
  state.editor = {
    path: active.path,
    sha: active.sha,
    originalContent: active.content,
    localContent: active.content,
    noteId: active.id,
  };
  state.conflict = null;
  show(byId('conflict-panel'), false);
  const textarea = byId('editor-textarea');
  if (textarea) textarea.value = active.content;
  setText(byId('editor-path'), active.path);
  setEditorStatus('');
  showView('editor');
  if (textarea) textarea.focus();
}

async function handleConflict(editor, localContent, sessionId, config) {
  const isSameSession = () => state.sessionId === sessionId && Boolean(state.config) && state.editor === editor;
  if (!isSameSession()) return;
  setEditorStatus('Конфликт версий: файл изменён в GitHub. Загружаем свежую версию…', true);
  try {
    const remote = await fetchFile(config, editor.path);
    if (!isSameSession()) return;
    state.conflict = {
      remoteContent: remote.content,
      remoteSha: remote.sha,
      remotePath: remote.path || editor.path,
    };
    setText(byId('conflict-local'), localContent);
    setText(byId('conflict-remote'), remote.content);
    show(byId('conflict-panel'), true);
    setEditorStatus('Файл изменён в GitHub. Сравните версии и выберите действие.', true);
  } catch (error) {
    if (!isSameSession()) return;
    setEditorStatus(`Конфликт версий, но свежую версию не удалось загрузить: ${error?.message || 'ошибка сети'}`, true);
  }
}

async function saveEditor() {
  const editor = state.editor;
  const config = state.config;
  if (!editor || !config) return;
  const sessionId = state.sessionId;
  const isSameSession = () => state.sessionId === sessionId && Boolean(state.config) && state.editor === editor;
  const textarea = byId('editor-textarea');
  const content = textarea ? textarea.value : '';
  editor.localContent = content;
  if (!currentOnline()) {
    setEditorStatus('Нет сети — сохранение правок недоступно. Текст остался в редакторе.', true);
    return;
  }
  const saveButton = byId('editor-save-button');
  const overwriteButton = byId('conflict-overwrite-button');
  if (saveButton) saveButton.disabled = true;
  if (overwriteButton) overwriteButton.disabled = true;
  setEditorStatus('Сохранение…');
  try {
    const result = await updateNoteFile(config, editor.path, content, editor.sha, 'kb: update note from ui');
    if (!isSameSession()) return;
    editor.sha = result.sha;
    editor.originalContent = content;
    state.conflict = null;
    show(byId('conflict-panel'), false);
    if (state.activeNote && state.activeNote.id === editor.noteId) {
      state.activeNote.sha = result.sha;
      state.activeNote.content = content;
      state.activeNote.path = result.path || editor.path;
      try {
        await runStorageWrite(sessionId, () => state.storage.cacheNote({
          id: state.activeNote.id,
          path: state.activeNote.path,
          sha: result.sha,
          content,
        }));
      } catch {
        // cache is optional
      }
      if (!isSameSession()) return;
    }
    setEditorStatus('Сохранено.');
    showView('detail');
    renderActiveNote();
    showToast('Заметка сохранена.');
  } catch (error) {
    if (!isSameSession()) return;
    if (error instanceof GitHubApiError && error.isConflict) {
      await handleConflict(editor, content, sessionId, config);
    } else {
      setEditorStatus(error?.message || 'Не удалось сохранить заметку.', true);
    }
  } finally {
    if (saveButton) saveButton.disabled = false;
    if (overwriteButton) overwriteButton.disabled = false;
  }
}

async function overwriteWithConflict() {
  const editor = state.editor;
  const conflict = state.conflict;
  if (!editor || !conflict) return;
  editor.sha = conflict.remoteSha;
  state.conflict = null;
  show(byId('conflict-panel'), false);
  await saveEditor();
}

async function discardLocalEdits() {
  const editor = state.editor;
  const conflict = state.conflict;
  if (!editor || !conflict || !state.config) return;
  const sessionId = state.sessionId;
  const isSameSession = () => state.sessionId === sessionId && Boolean(state.config) && state.editor === editor;
  editor.sha = conflict.remoteSha;
  editor.originalContent = conflict.remoteContent;
  editor.localContent = conflict.remoteContent;
  const textarea = byId('editor-textarea');
  if (textarea) textarea.value = conflict.remoteContent;
  const activeNote = state.activeNote;
  if (activeNote && activeNote.id === editor.noteId) {
    const path = conflict.remotePath || editor.path;
    activeNote.sha = conflict.remoteSha;
    activeNote.content = conflict.remoteContent;
    activeNote.path = path;
    try {
      await runStorageWrite(sessionId, () => state.storage.cacheNote({
        id: activeNote.id,
        path,
        sha: conflict.remoteSha,
        content: conflict.remoteContent,
      }));
    } catch {
      // cache is optional
    }
    if (!isSameSession()) return;
  }
  if (!isSameSession()) return;
  state.conflict = null;
  show(byId('conflict-panel'), false);
  setEditorStatus('');
  showView('detail');
  renderActiveNote();
  showToast('Локальные правки отменены, показана версия из GitHub main.');
}

async function copyLocalConflict() {
  const textarea = byId('editor-textarea');
  const local = textarea ? textarea.value : (byId('conflict-local')?.textContent || '');
  try {
    await navigator.clipboard.writeText(local);
    showToast('Твоя версия скопирована в буфер обмена.');
  } catch {
    showToast('Не удалось скопировать автоматически — выделите текст вручную.');
  }
}

function openCaptureDialog() {
  const dialog = byId('capture-dialog');
  if (!dialog) return;
  setCaptureError('');
  if (typeof dialog.showModal === 'function') {
    if (!dialog.open) dialog.showModal();
  } else {
    dialog.setAttribute('open', '');
  }
  const textarea = byId('capture-text');
  if (textarea) textarea.focus();
}

function closeCaptureDialog() {
  const dialog = byId('capture-dialog');
  if (!dialog) return;
  if (typeof dialog.close === 'function' && dialog.open) dialog.close();
  else dialog.removeAttribute('open');
}

function resetCaptureForm() {
  const form = byId('capture-form');
  if (form) form.reset();
  setCaptureError('');
}

async function submitCapture(event) {
  event.preventDefault();
  const config = state.config;
  if (!config) return;
  const sessionId = state.sessionId;
  const isSameSession = () => state.sessionId === sessionId && Boolean(state.config);
  const text = byId('capture-text')?.value || '';
  const url = byId('capture-url')?.value.trim() || '';
  const note = byId('capture-note')?.value.trim() || '';
  const source = byId('capture-source')?.value || 'manual';
  const device = byId('capture-device')?.value || 'ui';
  setCaptureError('');
  let documentData;
  try {
    documentData = buildInboxFile({ text, url, note, source, device, date: new Date() });
  } catch (error) {
    setCaptureError(error?.message || 'Проверьте поля формы.');
    return;
  }
  const submitButton = byId('capture-submit-button');
  if (submitButton) submitButton.disabled = true;
  try {
    const enqueue = async () => {
      if (!isSameSession()) return false;
      await runStorageWrite(sessionId, () => state.storage.enqueueOutbox({
        filename: documentData.filename,
        content: documentData.content,
      }));
      if (!isSameSession()) return false;
      await refreshOutboxBadge(sessionId);
      return isSameSession();
    };
    if (!currentOnline()) {
      if (!(await enqueue())) return;
      closeCaptureDialog();
      resetCaptureForm();
      showToast('Нет сети — фрагмент сохранён в офлайн-очередь.');
      return;
    }
    try {
      await createInboxFile(config, documentData.filename, documentData.content);
      if (!isSameSession()) return;
      closeCaptureDialog();
      resetCaptureForm();
      showToast('Фрагмент сохранён в inbox/. Нажмите «Разобрать», чтобы создать заметку.');
    } catch (error) {
      if (!isSameSession()) return;
      if (error instanceof GitHubApiError && error.isNetworkError) {
        if (!(await enqueue())) return;
        closeCaptureDialog();
        resetCaptureForm();
        showToast('Сеть недоступна — фрагмент сохранён в офлайн-очередь.');
        return;
      }
      setCaptureError(error?.message || 'Не удалось сохранить фрагмент.');
    }
  } catch (error) {
    if (!isSameSession()) return;
    setCaptureError(error?.message || 'Не удалось сохранить фрагмент.');
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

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
      await loadGraphFromNetwork({ showErrors: true });
      if (!isCurrent()) return;
      setText(statusBox, 'Разбор завершён успешно.');
      showToast('Разбор завершён, graph.json обновлён.');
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

function clearFilters() {
  state.filters = { ...createDefaultFilters(), sort: state.filters.sort || 'relevance' };
  const searchInput = byId('search-input');
  if (searchInput) searchInput.value = '';
  const topicSelect = byId('filter-topic');
  if (topicSelect) topicSelect.value = '';
  const tagSelect = byId('filter-tag');
  if (tagSelect) tagSelect.value = '';
  const entitySelect = byId('filter-entity');
  if (entitySelect) entitySelect.value = '';
  const kindSelect = byId('filter-kind');
  if (kindSelect) kindSelect.value = '';
  const statusSelect = byId('filter-status');
  if (statusSelect) statusSelect.value = '';
  renderNotesList();
}

function handleOnline() {
  updateNetworkStatus();
  if (!state.config) return;
  loadGraphFromNetwork({ showErrors: false });
  flushOutbox({ silent: true });
}

function handleOffline() {
  updateNetworkStatus();
  showToast('Нет сети — работаем с офлайн-кешем.');
}

function bindFilterSelect(id, key) {
  const select = byId(id);
  if (!select) return;
  select.addEventListener('change', (event) => {
    state.filters[key] = event.target.value;
    renderNotesList();
  });
}

function bindEvents() {
  byId('login-form')?.addEventListener('submit', handleLogin);
  byId('refresh-button')?.addEventListener('click', () => loadGraphFromNetwork({ showErrors: true }));
  byId('ingest-button')?.addEventListener('click', runIngest);
  byId('outbox-sync-button')?.addEventListener('click', () => flushOutbox());
  byId('new-note-button')?.addEventListener('click', openCaptureDialog);
  byId('logout-button')?.addEventListener('click', handleLogout);

  byId('search-input')?.addEventListener('input', (event) => {
    state.filters.query = event.target.value;
    renderNotesList();
  });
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
      ? event.target.closest('[data-note-id]')
      : null;
    if (target) openNote(target.getAttribute('data-note-id'));
  });

  byId('detail-view')?.addEventListener('click', (event) => {
    const target = event.target && typeof event.target.closest === 'function'
      ? event.target.closest('[data-note-id]')
      : null;
    if (target) openNote(target.getAttribute('data-note-id'));
  });

  byId('note-graph')?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const target = event.target && typeof event.target.closest === 'function'
      ? event.target.closest('[data-note-id]')
      : null;
    if (target) {
      event.preventDefault();
      openNote(target.getAttribute('data-note-id'));
    }
  });

  byId('note-back-button')?.addEventListener('click', () => {
    showError('');
    showView('list');
  });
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
    button.addEventListener('click', toggleTheme);
  });

  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);
}

export async function init() {
  state.storage = new KbStorage();
  initTheme();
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
