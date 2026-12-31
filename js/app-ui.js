import { sanitizeUrl } from './markdown.js';

const THEME_KEY = 'corp_kb_theme_v1';
const TOPIC_LABELS = Object.freeze({
  stocks: 'Акции и стоки',
  career: 'Карьера',
  'ai-it': 'AI и IT',
  home: 'Дом',
  finance: 'Финансы',
  ideas: 'Идеи',
  life: 'Жизнь',
  unsorted: 'Без темы',
});
const KIND_LABELS = Object.freeze({
  quote: 'Цитата',
  link: 'Ссылка',
  idea: 'Идея',
  howto: 'Инструкция',
  ref: 'Справочник',
});
const STATUS_LABELS = Object.freeze({
  processed: 'Разобрано',
  pending_ai: 'Ждёт AI',
});
const RELATION_TYPE_LABELS = Object.freeze({
  related: 'related',
  manual: 'ручная связь',
  backlink: 'backlink',
});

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

function hasActiveFilters(filters) {
  if (!filters) return false;
  return Boolean(
    String(filters.query || '').trim()
    || filters.topic
    || filters.tag
    || filters.entity
    || filters.kind
    || filters.status,
  );
}

function byId(id) {
  return document.getElementById(id);
}

function show(node, visible) {
  if (!node) return;
  node.hidden = !visible;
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

function pad2(num) {
  return String(num).padStart(2, '0');
}

function formatShortDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return `${pad2(date.getDate())}.${pad2(date.getMonth() + 1)}`;
}

function formatIsoDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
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

function showToast(message, state) {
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

function applyTheme(state) {
  const root = document.documentElement;
  if (state.theme === 'auto') {
    delete root.dataset.theme;
  } else {
    root.dataset.theme = state.theme;
  }
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', state.theme === 'light' ? '#FFFFFF' : '#0A0A0A');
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

function initTheme(state) {
  let stored = null;
  try {
    stored = window.localStorage.getItem(THEME_KEY);
  } catch {
    stored = null;
  }
  state.theme = ['auto', 'light', 'dark'].includes(stored) ? stored : 'auto';
  applyTheme(state);
}

function toggleTheme(state) {
  const order = ['auto', 'light', 'dark'];
  const nextIndex = (order.indexOf(state.theme) + 1) % order.length;
  state.theme = order[nextIndex];
  try {
    window.localStorage.setItem(THEME_KEY, state.theme);
  } catch {
    // ignore storage restriction
  }
  applyTheme(state);
}

function currentOnline() {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false;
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

function openSidebar() {
  const sidebar = byId('sidebar');
  const scrim = byId('sidebar-scrim');
  const menuBtn = byId('mobile-menu-button');
  if (sidebar) sidebar.classList.add('is-open');
  show(scrim, true);
  if (menuBtn) menuBtn.setAttribute('aria-expanded', 'true');
}

function closeSidebar() {
  const sidebar = byId('sidebar');
  const scrim = byId('sidebar-scrim');
  const menuBtn = byId('mobile-menu-button');
  if (sidebar) sidebar.classList.remove('is-open');
  show(scrim, false);
  if (menuBtn) menuBtn.setAttribute('aria-expanded', 'false');
}

function setDetailMobileTab(tab) {
  const isRelations = tab === 'relations';
  const detailView = byId('detail-view');
  if (detailView) detailView.classList.toggle('is-relations-tab', isRelations);
  const docBtn = byId('detail-tab-doc');
  const relBtn = byId('detail-tab-relations');
  if (docBtn) {
    docBtn.classList.toggle('is-active', !isRelations);
    docBtn.setAttribute('aria-selected', String(!isRelations));
  }
  if (relBtn) {
    relBtn.classList.toggle('is-active', isRelations);
    relBtn.setAttribute('aria-selected', String(isRelations));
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

function hideNoteDeleteButton() {
  const button = byId('note-delete-button');
  if (!button) return;
  button.hidden = true;
  button.disabled = true;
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

export {
  THEME_KEY,
  TOPIC_LABELS,
  KIND_LABELS,
  STATUS_LABELS,
  RELATION_TYPE_LABELS,
  createDefaultFilters,
  hasActiveFilters,
  byId,
  show,
  clear,
  setText,
  appendChildren,
  el,
  externalLink,
  addMetaItem,
  formatShortDate,
  formatIsoDate,
  formatDate,
  formatDateTime,
  showError,
  showToast,
  setLoginError,
  setEditorStatus,
  setCaptureError,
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
  hideNoteDeleteButton,
};
