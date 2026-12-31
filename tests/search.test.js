import test from 'node:test';
import assert from 'node:assert/strict';
import {
  KB_KINDS,
  KB_STATUSES,
  KB_TOPICS,
  collectFacets,
  countNodeLinks,
  scoreNote,
  searchNotes,
  tokenizeQuery,
} from '../js/search.js';

const graph = {
  nodes: [
    {
      id: 'tarify-svyaz',
      title: 'Тарифы связи',
      summary: 'Сравнение тарифов мобильной связи',
      topic: 'finance',
      tags: ['связь', 'связь', 'деньги'],
      entities: ['МТС', 'Tele2'],
      kind: 'ref',
      status: 'processed',
      created: '2026-12-01T10:00:00Z',
    },
    {
      id: 'dividends-2026',
      title: 'Dividends 2026',
      summary: 'План дивидендов',
      topic: 'stocks',
      tags: ['dividends', 'portfolio'],
      entities: ['SBER'],
      kind: 'idea',
      status: 'pending_ai',
      created: '2026-12-20T10:00:00Z',
    },
    {
      id: 'domashniy-server',
      title: 'Домашний сервер',
      summary: 'Заметка про домашний сервер и бэкапы',
      topic: 'home',
      tags: ['homelab'],
      entities: ['Proxmox'],
      kind: 'howto',
      status: 'processed',
      created: '2026-12-10T10:00:00Z',
    },
    {
      id: 'server-summary',
      title: 'Заметка без заголовка',
      summary: 'Только упоминание сервер в summary',
      topic: 'ideas',
      tags: [],
      entities: [],
      kind: 'quote',
      status: 'pending_ai',
      created: '2026-12-25T10:00:00Z',
    },
  ],
};

test('search: taxonomy constants match corp-kb', () => {
  assert.deepEqual([...KB_TOPICS], ['stocks', 'career', 'ai-it', 'home', 'finance', 'ideas', 'life', 'unsorted']);
  assert.deepEqual([...KB_KINDS], ['quote', 'link', 'idea', 'howto', 'ref']);
  assert.deepEqual([...KB_STATUSES], ['processed', 'pending_ai']);
});

test('search: tokenizeQuery splits and lowercases', () => {
  assert.deepEqual(tokenizeQuery('  Тарифы   СВЯЗЬ  '), ['тарифы', 'связь']);
  assert.deepEqual(tokenizeQuery(''), []);
  assert.deepEqual(tokenizeQuery(null), []);
});

test('search: multiword case-insensitive AND across fields', () => {
  const ids = (filters) => searchNotes(graph, filters).map((node) => node.id);
  assert.deepEqual(ids({ query: 'тарифы связь' }), ['tarify-svyaz']);
  assert.deepEqual(ids({ query: 'ТАРИФЫ мтс' }), ['tarify-svyaz']);
  assert.deepEqual(ids({ query: 'dividends SBER' }), ['dividends-2026']);
  assert.deepEqual(ids({ query: 'сервер' }), ['domashniy-server', 'server-summary']);
  assert.deepEqual(ids({ query: 'несуществующееслово' }), []);
  assert.deepEqual(ids({ query: 'тарифы dividends' }), []);
});

test('search: filters topic, tag, entity, kind, status are combinable', () => {
  const ids = (filters) => searchNotes(graph, filters).map((node) => node.id);
  assert.deepEqual(ids({ topic: 'finance' }), ['tarify-svyaz']);
  assert.deepEqual(ids({ topic: 'FINANCE' }), ['tarify-svyaz']);
  assert.deepEqual(ids({ tag: '#деньги' }), ['tarify-svyaz']);
  assert.deepEqual(ids({ tag: 'dividends' }), ['dividends-2026']);
  assert.deepEqual(ids({ entity: 'sber' }), ['dividends-2026']);
  assert.deepEqual(ids({ kind: 'idea' }), ['dividends-2026']);
  assert.deepEqual(ids({ status: 'pending_ai' }), ['server-summary', 'dividends-2026']);
  assert.deepEqual(
    ids({ topic: 'stocks', tag: 'dividends', entity: 'sber', kind: 'idea', status: 'pending_ai' }),
    ['dividends-2026'],
  );
  assert.deepEqual(ids({ topic: 'stocks', tag: 'связь' }), []);
});

test('search: sorting by relevance and date', () => {
  const relevance = searchNotes(graph, { query: 'сервер' }).map((node) => node.id);
  assert.deepEqual(relevance, ['domashniy-server', 'server-summary']);

  const byDateDefault = searchNotes(graph, {}).map((node) => node.id);
  assert.deepEqual(byDateDefault, ['server-summary', 'dividends-2026', 'domashniy-server', 'tarify-svyaz']);

  const byDateExplicit = searchNotes(graph, { sort: 'date' }).map((node) => node.id);
  assert.deepEqual(byDateExplicit, byDateDefault);

  const ascending = searchNotes(graph, { sort: 'date_asc' }).map((node) => node.id);
  assert.deepEqual(ascending, ['tarify-svyaz', 'domashniy-server', 'dividends-2026', 'server-summary']);

  const dateOverride = searchNotes(graph, { query: 'сервер', sort: 'date' }).map((node) => node.id);
  assert.deepEqual(dateOverride, ['server-summary', 'domashniy-server']);
});

test('search: scoreNote reflects field weights', () => {
  const node = graph.nodes[2];
  assert.ok(scoreNote(node, 'сервер') > 0);
  assert.equal(scoreNote(node, 'отсутствует'), 0);
  assert.ok(scoreNote(graph.nodes[0], 'тарифы') > scoreNote(graph.nodes[0], 'мобильной'));
});

test('search: empty and null graph handling', () => {
  assert.deepEqual(searchNotes(null, { query: 'x' }), []);
  assert.deepEqual(searchNotes({ nodes: [] }, {}), []);
  assert.deepEqual(searchNotes({}, { query: 'x', topic: 'home' }), []);
});

test('search: collectFacets counts and deduplicates per node', () => {
  const facets = collectFacets(graph);
  const asObject = (list) => Object.fromEntries(list.map((item) => [item.value, item.count]));
  assert.deepEqual(asObject(facets.topics), { finance: 1, stocks: 1, home: 1, ideas: 1 });
  assert.deepEqual(asObject(facets.tags), { связь: 1, деньги: 1, dividends: 1, portfolio: 1, homelab: 1 });
  assert.deepEqual(asObject(facets.entities), { мтс: 1, tele2: 1, sber: 1, proxmox: 1 });
  assert.deepEqual(asObject(facets.kinds), { ref: 1, idea: 1, howto: 1, quote: 1 });
  assert.deepEqual(asObject(facets.statuses), { processed: 2, pending_ai: 2 });
  assert.equal(facets.statuses[0].value, 'pending_ai');
  assert.equal(facets.statuses[0].count, 2);
  assert.deepEqual(collectFacets(null), {
    topics: [],
    tags: [],
    entities: [],
    kinds: [],
    statuses: [],
  });
});

test('search: countNodeLinks and sorting by links and title', () => {
  const linkedGraph = {
    ...graph,
    edges: [
      { from: 'tarify-svyaz', to: 'dividends-2026', type: 'related' },
      { from: 'tarify-svyaz', to: 'domashniy-server', type: 'manual' },
      { from: 'domashniy-server', to: 'tarify-svyaz', type: 'related' },
    ],
    backlinks: {
      'tarify-svyaz': ['server-summary'],
    },
  };
  const counts = countNodeLinks(linkedGraph);
  assert.equal(counts.get('tarify-svyaz'), 3);
  assert.equal(counts.get('domashniy-server'), 1);
  assert.equal(counts.get('dividends-2026'), 1);
  assert.equal(counts.get('server-summary'), 1);

  const byLinks = searchNotes(linkedGraph, { sort: 'links' }).map((n) => n.id);
  assert.equal(byLinks[0], 'tarify-svyaz');

  const byTitle = searchNotes(linkedGraph, { sort: 'title' }).map((n) => n.id);
  assert.deepEqual(byTitle, ['domashniy-server', 'server-summary', 'tarify-svyaz', 'dividends-2026']);
});
