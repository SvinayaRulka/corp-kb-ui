export const KB_TOPICS = Object.freeze(['stocks', 'career', 'ai-it', 'home', 'finance', 'ideas', 'life', 'unsorted']);
export const KB_KINDS = Object.freeze(['quote', 'link', 'idea', 'howto', 'ref']);
export const KB_STATUSES = Object.freeze(['processed', 'pending_ai']);

function lower(value) {
  return String(value ?? '').toLowerCase();
}

function compareStrings(a, b) {
  const left = String(a ?? '');
  const right = String(b ?? '');
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function toTimestamp(value) {
  if (!value) return 0;
  const parsed = Date.parse(String(value));
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function tokenizeQuery(query) {
  return String(query ?? '').toLowerCase().trim().split(/\s+/).filter(Boolean);
}

function getNodes(graph) {
  return Array.isArray(graph?.nodes) ? graph.nodes.filter((node) => node && typeof node === 'object') : [];
}

function toList(value) {
  if (Array.isArray(value)) return value.map(lower);
  if (value === undefined || value === null || value === '') return [];
  return [lower(value)];
}

function fieldsForNode(node) {
  const id = lower(node.id);
  const title = lower(node.title);
  const summary = lower(node.summary);
  const topic = lower(node.topic);
  const tags = toList(node.tags);
  const entities = toList(node.entities);
  return { id, title, summary, topic, tags, entities };
}

function matchesToken(fields, token) {
  if (fields.id.includes(token)) return true;
  if (fields.title.includes(token)) return true;
  if (fields.summary.includes(token)) return true;
  if (fields.topic.includes(token)) return true;
  if (fields.tags.some((tag) => tag.includes(token))) return true;
  if (fields.entities.some((entity) => entity.includes(token))) return true;
  return false;
}

function scoreFields(fields, tokens) {
  let score = 0;
  for (const token of tokens) {
    if (fields.title.includes(token)) score += 6;
    if (fields.id.includes(token)) score += 5;
    if (fields.tags.some((tag) => tag.includes(token))) score += 4;
    if (fields.entities.some((entity) => entity.includes(token))) score += 4;
    if (fields.summary.includes(token)) score += 2;
    if (fields.topic.includes(token)) score += 1;
  }
  return score;
}

export function scoreNote(node, queryOrTokens) {
  const tokens = Array.isArray(queryOrTokens) ? queryOrTokens.map(lower) : tokenizeQuery(queryOrTokens);
  return scoreFields(fieldsForNode(node || {}), tokens);
}

export function countNodeLinks(graph) {
  const neighbors = new Map();
  const link = (a, b) => {
    if (!a || !b || a === b) return;
    let setA = neighbors.get(a);
    if (!setA) {
      setA = new Set();
      neighbors.set(a, setA);
    }
    setA.add(b);
    let setB = neighbors.get(b);
    if (!setB) {
      setB = new Set();
      neighbors.set(b, setB);
    }
    setB.add(a);
  };
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  for (const edge of edges) {
    if (!edge || !edge.from || !edge.to) continue;
    link(edge.from, edge.to);
  }
  const backlinks = graph?.backlinks && typeof graph.backlinks === 'object' ? graph.backlinks : {};
  for (const [targetId, sources] of Object.entries(backlinks)) {
    if (!Array.isArray(sources)) continue;
    for (const sourceId of sources) {
      link(sourceId, targetId);
    }
  }
  const counts = new Map();
  for (const [id, set] of neighbors.entries()) {
    counts.set(id, set.size);
  }
  return counts;
}

function compareByDate(a, b, ascending = false) {
  const left = toTimestamp(a.created);
  const right = toTimestamp(b.created);
  if (left !== right) return ascending ? left - right : right - left;
  return compareStrings(a.id, b.id);
}

function compareByTitle(a, b) {
  const leftTitle = String(a.title || a.id || '');
  const rightTitle = String(b.title || b.id || '');
  const byTitle = leftTitle.localeCompare(rightTitle, 'ru', { sensitivity: 'base' });
  if (byTitle !== 0) return byTitle;
  return compareStrings(a.id, b.id);
}

export function searchNotes(graph, filters = {}) {
  const tokens = tokenizeQuery(filters.query);
  const topic = lower(filters.topic).trim();
  const tag = lower(filters.tag).trim().replace(/^#/, '');
  const entity = lower(filters.entity).trim();
  const kind = lower(filters.kind).trim();
  const status = lower(filters.status).trim();
  const sort = String(filters.sort || (tokens.length > 0 ? 'relevance' : 'date')).toLowerCase();
  const linkCounts = sort === 'links' ? countNodeLinks(graph) : null;

  const matched = [];
  for (const node of getNodes(graph)) {
    const fields = fieldsForNode(node);
    if (topic && fields.topic !== topic) continue;
    if (tag && !fields.tags.includes(tag)) continue;
    if (entity && !fields.entities.includes(entity)) continue;
    if (kind && lower(node.kind) !== kind) continue;
    if (status && lower(node.status) !== status) continue;
    if (tokens.length > 0 && !tokens.every((token) => matchesToken(fields, token))) continue;
    matched.push({ node, score: tokens.length > 0 ? scoreFields(fields, tokens) : 0 });
  }

  matched.sort((left, right) => {
    if (sort === 'relevance') {
      if (right.score !== left.score) return right.score - left.score;
      return compareByDate(left.node, right.node, false);
    }
    if (sort === 'date_asc' || sort === 'asc' || sort === 'oldest') {
      return compareByDate(left.node, right.node, true);
    }
    if (sort === 'links') {
      const leftLinks = linkCounts.get(left.node.id) || 0;
      const rightLinks = linkCounts.get(right.node.id) || 0;
      if (rightLinks !== leftLinks) return rightLinks - leftLinks;
      return compareByDate(left.node, right.node, false);
    }
    if (sort === 'title') {
      return compareByTitle(left.node, right.node);
    }
    return compareByDate(left.node, right.node, false);
  });

  return matched.map((item) => item.node);
}

function buildFacetMap(values) {
  const counts = new Map();
  for (const value of values) {
    counts.set(value, (counts.get(value) || 0) + 1);
  }
  return counts;
}

function facetArray(map) {
  return [...map.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return compareStrings(a.value, b.value);
    });
}

export function collectFacets(graph) {
  const topics = new Map();
  const tags = new Map();
  const entities = new Map();
  const kinds = new Map();
  const statuses = new Map();
  const increment = (map, value) => {
    const key = lower(value).trim();
    if (!key) return;
    map.set(key, (map.get(key) || 0) + 1);
  };
  for (const node of getNodes(graph)) {
    increment(topics, node.topic);
    increment(kinds, node.kind);
    increment(statuses, node.status);
    for (const tag of buildFacetMap(toList(node.tags)).keys()) {
      tags.set(tag, (tags.get(tag) || 0) + 1);
    }
    for (const entity of buildFacetMap(toList(node.entities)).keys()) {
      entities.set(entity, (entities.get(entity) || 0) + 1);
    }
  }
  return {
    topics: facetArray(topics),
    tags: facetArray(tags),
    entities: facetArray(entities),
    kinds: facetArray(kinds),
    statuses: facetArray(statuses),
  };
}
