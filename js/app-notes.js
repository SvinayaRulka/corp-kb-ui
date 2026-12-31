import { assertNotePath, fetchFile } from './github.js';
import { KB_KINDS, KB_STATUSES, KB_TOPICS, collectFacets, countNodeLinks, searchNotes } from './search.js';
import { parseFrontmatter, renderMarkdown } from './markdown.js';
import {
  buildGlobalGraph,
  buildNeighborGraph,
  layoutGlobalGraph,
  layoutNeighborGraph,
  renderGlobalGraphSvg,
  renderNeighborGraphSvg,
} from './graph.js';
import {
  createDefaultFilters,
  hasActiveFilters,
  TOPIC_LABELS,
  KIND_LABELS,
  STATUS_LABELS,
  RELATION_TYPE_LABELS,
  byId,
  clear,
  el,
  setText,
  show,
  externalLink,
  addMetaItem,
  formatShortDate,
  formatIsoDate,
  formatDateTime,
  currentOnline,
  showError,
  showView,
  setDetailMobileTab,
  hideNoteDeleteButton,
  setEditorStatus,
} from './app-ui.js';

export function createNotesController(context) {
  const { state, runStorageWrite } = context;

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
    state.linkCounts = countNodeLinks(graph);
    if (state.graphSelectedId && !state.nodesById.has(state.graphSelectedId)) {
      state.graphSelectedId = null;
    }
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

  function syncSearchInputs() {
    const query = state.filters.query || '';
    const desktopInput = byId('search-input');
    const mobileInput = byId('mobile-search-input');
    if (desktopInput && desktopInput.value !== query) desktopInput.value = query;
    if (mobileInput && mobileInput.value !== query) mobileInput.value = query;
    const hasQuery = query.length > 0;
    show(byId('search-clear-button'), hasQuery);
    show(byId('mobile-search-clear'), hasQuery);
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
    syncSearchInputs();
  }

  function renderSidebar() {
    const nodes = Array.isArray(state.graph?.nodes) ? state.graph.nodes : [];
    const facets = collectFacets(state.graph);
    const totalCount = nodes.length;
    const pendingCount = facetCount(facets.statuses, 'pending_ai');
    const isGraph = state.viewMode === 'graph';
    const f = state.filters;
    const isPending = !isGraph && f.status === 'pending_ai' && !f.topic && !f.tag && !f.entity && !f.kind;
    const isAll = !isGraph && !f.status && !f.topic && !f.tag && !f.entity && !f.kind;

    setText(byId('nav-count-all'), String(totalCount));
    setText(byId('nav-count-pending'), String(pendingCount));
    setText(byId('nav-count-graph'), String(totalCount));
    show(byId('nav-pending-dot'), pendingCount > 0);
    show(byId('nav-pending-icon'), pendingCount === 0);

    byId('nav-all')?.classList.toggle('is-active', isAll);
    byId('nav-pending')?.classList.toggle('is-active', isPending);
    byId('nav-graph')?.classList.toggle('is-active', isGraph);

    const topicEntries = facets.topics.slice();
    if (f.topic && !topicEntries.some((item) => item.value === f.topic)) {
      topicEntries.push({ value: f.topic, count: 0 });
    }
    setText(byId('tree-topics-count'), String(topicEntries.length));
    const topicsToggle = byId('tree-topics-toggle');
    const topicsList = byId('sidebar-topics-list');
    if (topicsToggle) {
      topicsToggle.classList.toggle('is-open', Boolean(state.sidebarTopicsOpen));
      topicsToggle.setAttribute('aria-expanded', String(Boolean(state.sidebarTopicsOpen)));
    }
    if (topicsList) {
      topicsList.classList.toggle('is-open', Boolean(state.sidebarTopicsOpen));
      show(topicsList, Boolean(state.sidebarTopicsOpen));
      clear(topicsList);
      for (const item of topicEntries) {
        const active = !isGraph && f.topic === item.value;
        const btn = el('button', {
          type: 'button',
          class: `nav-item tree-item${active ? ' is-active' : ''}`,
          dataset: { sidebarTopic: item.value },
        }, [
          el('span', { class: 'nav-item-label' }, [
            el('span', { class: 'tree-dot', 'aria-hidden': 'true' }),
            el('span', { text: TOPIC_LABELS[item.value] || item.value }),
          ]),
          el('span', { class: 'nav-count', text: String(item.count) }),
        ]);
        topicsList.appendChild(btn);
      }
    }

    const tagEntries = facets.tags.slice();
    if (f.tag && !tagEntries.some((item) => item.value === f.tag)) {
      tagEntries.push({ value: f.tag, count: 0 });
    }
    setText(byId('tree-tags-count'), String(tagEntries.length));
    const tagsToggle = byId('tree-tags-toggle');
    const tagsList = byId('sidebar-tags-list');
    if (tagsToggle) {
      tagsToggle.classList.toggle('is-open', Boolean(state.sidebarTagsOpen));
      tagsToggle.setAttribute('aria-expanded', String(Boolean(state.sidebarTagsOpen)));
    }
    if (tagsList) {
      tagsList.classList.toggle('is-open', Boolean(state.sidebarTagsOpen));
      show(tagsList, Boolean(state.sidebarTagsOpen));
      clear(tagsList);
      for (const item of tagEntries) {
        const active = !isGraph && f.tag === item.value;
        const btn = el('button', {
          type: 'button',
          class: `nav-item tree-item${active ? ' is-active' : ''}`,
          dataset: { sidebarTag: item.value },
        }, [
          el('span', { class: 'nav-item-label' }, [
            el('span', { class: 'tree-tag-text', text: `#${item.value}` }),
          ]),
          el('span', { class: 'nav-count', text: String(item.count) }),
        ]);
        tagsList.appendChild(btn);
      }
    }
  }

  function resolveWorkspaceKicker() {
    if (state.viewMode === 'graph') return 'Граф связей';
    const f = state.filters;
    if (f.status === 'pending_ai') return 'Входящие · AI';
    if (f.topic) return TOPIC_LABELS[f.topic] || f.topic;
    if (f.tag) return `#${f.tag}`;
    if (f.entity) return `@${f.entity}`;
    if (f.kind) return KIND_LABELS[f.kind] || f.kind;
    if (f.status) return STATUS_LABELS[f.status] || f.status;
    return 'Все заметки';
  }

  function syncWorkspaceChrome(results) {
    const isGraph = state.viewMode === 'graph';
    setText(byId('workspace-kicker'), resolveWorkspaceKicker());
    const count = byId('results-count');
    if (count) {
      if (!state.graph) {
        count.textContent = 'Нет данных: нажмите «Обновить» или войдите заново.';
      } else {
        count.textContent = results.length > 0 ? `Найдено: ${results.length}` : 'Ничего не найдено';
      }
    }
    show(byId('clear-filters-button'), hasActiveFilters(state.filters));
    show(byId('quick-capture-strip'), !isGraph);
    show(byId('sort-select'), !isGraph);

    const switcher = byId('view-switcher');
    if (switcher) {
      for (const btn of switcher.querySelectorAll('[data-view-mode]')) {
        const active = btn.dataset.viewMode === state.viewMode;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
    }
    const mobGraphBtn = byId('mobile-graph-button');
    if (mobGraphBtn) mobGraphBtn.classList.toggle('is-active', isGraph);

    const secondary = byId('secondary-filters');
    const filtersToggle = byId('filters-toggle-button');
    if (secondary) show(secondary, Boolean(state.secondaryFiltersOpen));
    if (filtersToggle) {
      filtersToggle.classList.toggle('is-active', Boolean(state.secondaryFiltersOpen));
      filtersToggle.setAttribute('aria-expanded', String(Boolean(state.secondaryFiltersOpen)));
    }
    syncSearchInputs();
  }

  function renderIndexRow(node) {
    const listItem = el('li', { class: 'note-item note-index-item' });
    const isPending = node.status === 'pending_ai';
    const linkCount = state.linkCounts?.get(node.id) || 0;
    const topicText = node.topic ? (TOPIC_LABELS[node.topic] || node.topic) : 'Без темы';
    const shortDate = formatShortDate(node.created);

    const button = el('button', {
      type: 'button',
      class: `note-card-button idx-row${isPending ? ' is-pending' : ''}`,
      dataset: { noteId: node.id },
    });

    const mainCol = el('span', { class: 'idx-main' });
    const titleLine = el('span', { class: 'idx-title-line' });
    if (isPending) {
      titleLine.appendChild(el('span', { class: 'signal-dot', title: 'Ждёт AI', 'aria-label': 'Ждёт AI' }));
    }
    titleLine.appendChild(el('span', { class: 'note-card-title idx-title', text: node.title || node.id }));
    mainCol.appendChild(titleLine);

    if (node.summary) {
      mainCol.appendChild(el('span', { class: 'idx-excerpt', text: node.summary }));
    }

    const mobMeta = el('span', { class: 'idx-mob-meta' }, [
      el('span', { text: topicText }),
    ]);
    if (shortDate) {
      mobMeta.appendChild(el('span', { text: '·', 'aria-hidden': 'true' }));
      mobMeta.appendChild(el('span', { class: 'mono', text: shortDate }));
    }
    if (isPending) {
      mobMeta.appendChild(el('span', { class: 'idx-mob-pending', text: '· Ждёт AI' }));
    }
    mainCol.appendChild(mobMeta);
    button.appendChild(mainCol);

    button.appendChild(el('span', { class: 'idx-topic', text: topicText }));
    button.appendChild(el('span', { class: 'idx-links', text: linkCount > 0 ? `⇄ ${linkCount}` : '—' }));
    button.appendChild(el('span', { class: 'idx-date', text: shortDate || '—' }));

    listItem.appendChild(button);
    return listItem;
  }

  function renderNoteCard(node) {
    const listItem = el('li', { class: 'note-item note-card-item' });
    const isPending = node.status === 'pending_ai';
    const linkCount = state.linkCounts?.get(node.id) || 0;
    const topicText = node.topic ? (TOPIC_LABELS[node.topic] || node.topic) : 'Без темы';
    const shortDate = formatShortDate(node.created);

    const button = el('button', {
      type: 'button',
      class: `note-card-button scard${isPending ? ' is-pending' : ''}`,
      dataset: { noteId: node.id },
    });

    button.appendChild(el('span', { class: 'sc-top' }, [
      el('span', { text: topicText }),
      el('span', { class: 'sc-date', text: shortDate || '—' }),
    ]));
    button.appendChild(el('span', { class: 'note-card-title sc-title', text: node.title || node.id }));

    if (node.summary) {
      button.appendChild(el('span', { class: 'sc-excerpt', text: node.summary }));
    }

    const tags = Array.isArray(node.tags) ? node.tags.slice(0, 2) : [];
    const footLeft = isPending
      ? el('span', { class: 'sc-pending-text', text: '● Ждёт AI' })
      : el('span', { class: 'sc-tags', text: tags.map((tag) => `#${tag}`).join(' ') || '—' });

    button.appendChild(el('span', { class: 'sc-foot' }, [
      footLeft,
      el('span', { class: 'sc-links', text: linkCount > 0 ? `⇄ ${linkCount}` : '0' }),
    ]));

    listItem.appendChild(button);
    return listItem;
  }

  function renderGlobalGraph(results) {
    const stage = byId('global-graph-stage');
    const hud = byId('global-graph-hud');
    const card = byId('global-graph-card');
    const openBtn = byId('global-graph-open-button');
    if (!stage) return;
    clear(stage);

    const model = buildGlobalGraph(state.graph, results);
    setText(hud, `${model.nodes.length} узлов · ${model.edges.length} связей`);

    if (model.nodes.length === 0) {
      state.graphSelectedId = null;
      stage.appendChild(renderGlobalGraphSvg({ width: 720, height: 460, nodes: [], edges: [] }, { document }));
      show(card, false);
      return;
    }

    if (!state.graphSelectedId || !model.nodes.some((node) => node.id === state.graphSelectedId)) {
      state.graphSelectedId = model.nodes[0].id;
    }

    const layout = layoutGlobalGraph(model, { width: 720, height: 460 });
    stage.appendChild(renderGlobalGraphSvg(layout, { document, selectedId: state.graphSelectedId }));

    const selected = model.nodes.find((node) => node.id === state.graphSelectedId) || null;
    if (selected) {
      const topicText = selected.topic ? (TOPIC_LABELS[selected.topic] || selected.topic) : 'Без темы';
      setText(byId('global-graph-card-title'), selected.title || selected.id);
      setText(
        byId('global-graph-card-meta'),
        `${topicText} · → ${selected.outgoingCount} исх. · ← ${selected.incomingCount} бэклинков`,
      );
      if (openBtn) openBtn.dataset.noteId = selected.id;
      show(card, true);
    } else {
      show(card, false);
    }
  }

  function renderNotesList() {
    const list = byId('notes-list');
    const indexHeader = byId('notes-index-header');
    const graphView = byId('global-graph-view');
    const wsBody = byId('workspace-body');
    if (!list) return;

    const results = searchNotes(state.graph, state.filters);
    renderSidebar();
    syncWorkspaceChrome(results);

    const isGraph = state.viewMode === 'graph';
    if (wsBody) wsBody.classList.toggle('is-graph', isGraph);

    if (isGraph) {
      clear(list);
      show(indexHeader, false);
      show(list, false);
      show(graphView, true);
      renderGlobalGraph(results);
      return;
    }

    show(graphView, false);
    show(list, true);
    clear(list);
    list.className = state.viewMode === 'cards' ? 'notes-list is-cards' : 'notes-list is-index';

    if (!state.graph) {
      show(indexHeader, false);
      list.appendChild(el('li', { class: 'empty-state', text: 'graph.json ещё не загружен.' }));
      return;
    }

    if (results.length === 0) {
      show(indexHeader, false);
      const emptyItem = el('li', { class: 'empty-state' }, [
        el('span', { text: 'Ничего не найдено' }),
      ]);
      if (hasActiveFilters(state.filters)) {
        emptyItem.appendChild(el('button', {
          type: 'button',
          class: 'empty-reset-button',
          dataset: { action: 'clear-filters' },
          text: 'Сбросить',
        }));
      }
      list.appendChild(emptyItem);
      return;
    }

    show(indexHeader, state.viewMode === 'list');
    const renderer = state.viewMode === 'cards' ? renderNoteCard : renderIndexRow;
    for (const node of results) {
      list.appendChild(renderer(node));
    }
  }

  function setViewMode(mode) {
    const next = ['list', 'cards', 'graph'].includes(mode) ? mode : 'list';
    state.viewMode = next;
    if (next !== 'graph') state.lastListViewMode = next;
    renderNotesList();
  }

  function selectGraphNode(noteId) {
    if (!noteId) return;
    if (state.graphSelectedId === noteId) {
      openNote(noteId, { pushHistory: false });
      return;
    }
    state.graphSelectedId = noteId;
    const results = searchNotes(state.graph, state.filters);
    renderGlobalGraph(results);
  }

  function renderNoteKicker(data, node) {
    const container = byId('note-kicker');
    if (!container) return;
    clear(container);
    const topic = data.topic || node?.topic || '';
    const status = data.status || node?.status || '';
    container.appendChild(el('span', { text: topic ? (TOPIC_LABELS[topic] || topic) : 'Без темы' }));
    if (status === 'pending_ai') {
      container.appendChild(el('span', { class: 'signal-dot', 'aria-hidden': 'true' }));
      container.appendChild(el('span', { class: 'detail-kicker-signal', text: 'Ждёт AI' }));
    }
  }

  function renderNoteMeta(data, node, active) {
    const container = byId('note-meta');
    if (!container) return;
    clear(container);
    addMetaItem(container, 'ID', active.id);
    if (active.path) addMetaItem(container, 'Файл', active.path);
    const created = data.created || node?.created || '';
    if (created) addMetaItem(container, 'Создано', formatIsoDate(created));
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

  function renderRelationList(listElement, emptyText, entries, arrow) {
    if (!listElement) return;
    clear(listElement);
    if (entries.length === 0) {
      listElement.appendChild(el('li', { class: 'empty-state small', text: emptyText }));
      return;
    }
    for (const entry of entries) {
      const item = el('li', { class: 'relation-item' });
      const btn = el('button', {
        type: 'button',
        class: 'relation-link',
        dataset: { noteId: entry.neighbor.id },
      }, [
        el('span', { class: 'relation-title', text: `${arrow} ${entry.neighbor.title || entry.neighbor.id}` }),
      ]);
      if (entry.detail) {
        btn.appendChild(el('span', { class: 'relation-why', text: entry.detail }));
      }
      item.appendChild(btn);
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
    renderRelationList(byId('note-outgoing-list'), 'Нет исходящих связей.', outgoing, '→');
    renderRelationList(byId('note-incoming-list'), 'Нет бэклинков.', incoming, '←');
    setText(byId('note-outgoing-count'), String(outgoing.length));
    setText(byId('note-incoming-count'), String(incoming.length));
    setText(byId('note-graph-count'), String(model.neighbors.length));
    setText(byId('detail-tab-relations'), `Связи (${model.neighbors.length})`);
  }

  function renderNoteGraph(noteId) {
    const container = byId('note-graph');
    if (!container) return;
    clear(container);
    const graph = state.graph || { nodes: [], edges: [], backlinks: {} };
    const model = buildNeighborGraph(graph, noteId);
    const layout = layoutNeighborGraph(model, { width: 320, height: 220 });
    container.appendChild(renderNeighborGraphSvg(layout, { document }));
  }

  function extractTitle(data, body, node, id) {
    const headingMatch = /^#\s+(.+)$/m.exec(body || '');
    if (headingMatch) return headingMatch[1].trim();
    if (typeof data?.title === 'string' && data.title.trim()) return data.title.trim();
    if (node?.title) return node.title;
    return id;
  }

  function syncHistoryBackButton() {
    show(byId('note-history-back-button'), Array.isArray(state.noteHistory) && state.noteHistory.length > 0);
  }

  function renderActiveNote() {
    const active = state.activeNote;
    if (!active) return;
    const node = state.nodesById.get(active.id) || active.node || {};
    const { data, body } = parseFrontmatter(active.content || '');
    renderNoteKicker(data, node);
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
    syncHistoryBackButton();
    const showInGraphBtn = byId('note-show-in-graph-button');
    if (showInGraphBtn) show(showInGraphBtn, state.nodesById.has(active.id));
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
    renderNoteKicker({}, node);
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
    setText(byId('note-outgoing-count'), '0');
    setText(byId('note-incoming-count'), '0');
    setText(byId('note-graph-count'), '0');
    setText(byId('detail-tab-relations'), 'Связи (0)');
    syncHistoryBackButton();
    show(byId('note-edit-button'), false);
    hideNoteDeleteButton();
  }

  function showNoteError(message) {
    clear(byId('note-kicker'));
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
    setText(byId('note-outgoing-count'), '0');
    setText(byId('note-incoming-count'), '0');
    setText(byId('note-graph-count'), '0');
    setText(byId('detail-tab-relations'), 'Связи (0)');
    show(byId('note-edit-button'), false);
    hideNoteDeleteButton();
  }

  async function openNote(noteId, options = {}) {
    const config = state.config;
    if (!noteId || !config) return;
    const pushHistory = options.pushHistory !== false;
    const detailView = byId('detail-view');
    if (
      pushHistory
      && detailView
      && !detailView.hidden
      && state.activeNote
      && state.activeNote.id
      && state.activeNote.id !== noteId
    ) {
      state.noteHistory.push(state.activeNote.id);
      if (state.noteHistory.length > 50) state.noteHistory.shift();
    }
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
      state.detailTab = 'doc';
      setDetailMobileTab('doc');
      showView('detail');
      showNoteError(message);
      showError(message);
      return;
    }
    const active = { id: noteId, path, node, sha: '', content: '' };
    state.activeNote = active;
    state.conflict = null;
    state.detailTab = 'doc';
    setDetailMobileTab('doc');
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
        await runStorageWrite(sessionId, () => state.storage.cacheNote({
          id: noteId,
          path: active.path,
          sha: file.sha,
          content: file.content,
        }));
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

  function navigateBackInHistory() {
    if (!Array.isArray(state.noteHistory) || state.noteHistory.length === 0) {
      showError('');
      showView('list');
      return;
    }
    const prevId = state.noteHistory.pop();
    openNote(prevId, { pushHistory: false });
  }

  function showActiveNoteInGraph() {
    if (!state.activeNote?.id) return;
    const targetId = state.activeNote.id;
    const currentMatches = searchNotes(state.graph, state.filters);
    if (!currentMatches.some((node) => node.id === targetId)) {
      state.filters = { ...createDefaultFilters(), sort: state.filters.sort || 'relevance' };
      syncFilterControls();
    }
    state.graphSelectedId = targetId;
    state.noteHistory = [];
    state.viewMode = 'graph';
    showError('');
    showView('list');
    renderNotesList();
  }

  function clearFilters() {
    state.filters = { ...createDefaultFilters(), sort: state.filters.sort || 'relevance' };
    const searchInput = byId('search-input');
    if (searchInput) searchInput.value = '';
    const mobileSearch = byId('mobile-search-input');
    if (mobileSearch) mobileSearch.value = '';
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
    clear(byId('note-kicker'));
    setText(byId('note-title'), '');
    clear(byId('note-meta'));
    clear(byId('note-body'));
    clear(byId('note-outgoing-list'));
    clear(byId('note-incoming-list'));
    clear(byId('note-graph'));
    setText(byId('note-outgoing-count'), '0');
    setText(byId('note-incoming-count'), '0');
    setText(byId('note-graph-count'), '0');
    setText(byId('detail-tab-relations'), 'Связи (0)');
    show(byId('note-history-back-button'), false);
    setDetailMobileTab('doc');
    const textarea = byId('editor-textarea');
    if (textarea) textarea.value = '';
    setText(byId('editor-path'), '');
    setEditorStatus('');
    show(byId('conflict-panel'), false);
    setText(byId('conflict-local'), '');
    setText(byId('conflict-remote'), '');
    hideNoteDeleteButton();
  }

  return {
    updateGraphMeta,
    applyGraph,
    fillSelect,
    facetCount,
    syncFilterControls,
    renderSidebar,
    renderIndexRow,
    renderNoteCard,
    renderGlobalGraph,
    renderNotesList,
    setViewMode,
    selectGraphNode,
    renderNoteMeta,
    renderRelationList,
    renderRelations,
    renderNoteGraph,
    extractTitle,
    renderActiveNote,
    renderNoteLoading,
    showNoteError,
    openNote,
    navigateBackInHistory,
    showActiveNoteInGraph,
    clearFilters,
    clearActiveNoteDom,
  };
}
