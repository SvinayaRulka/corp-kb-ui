import { assertNotePath, fetchFile } from './github.js';
import { KB_KINDS, KB_STATUSES, KB_TOPICS, collectFacets, searchNotes } from './search.js';
import { parseFrontmatter, renderMarkdown } from './markdown.js';
import { buildNeighborGraph, layoutNeighborGraph, renderNeighborGraphSvg } from './graph.js';
import { TOPIC_LABELS, KIND_LABELS, STATUS_LABELS, RELATION_TYPE_LABELS, byId, clear, el, setText, show, externalLink, addMetaItem, formatDate, formatDateTime, currentOnline, showError, showView, hideNoteDeleteButton } from './app-ui.js';

export function createNotesController(context) {
  const { state, ...ctx } = context;
  const { createDefaultFilters, byId, clear, setText, show, showError, showToast, currentOnline, showView, setEditorStatus, setCaptureError, hideNoteDeleteButton, runStorageWrite, renderAll, updateNetworkStatus, createIngestSignal, loadGraphFromNetwork, refreshOutboxBadge } = ctx;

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

  return { updateGraphMeta, applyGraph, fillSelect, facetCount, syncFilterControls, renderNoteCard, renderNotesList, renderNoteMeta, renderRelationList, renderRelations, renderNoteGraph, extractTitle, renderActiveNote, renderNoteLoading, showNoteError, openNote, clearFilters, clearActiveNoteDom };
}
