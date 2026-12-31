import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SVG_NAMESPACE,
  buildGlobalGraph,
  buildGraphSvgModel,
  buildNeighborGraph,
  layoutGlobalGraph,
  layoutNeighborGraph,
  renderGlobalGraphSvg,
  renderNeighborGraphSvg,
} from '../js/graph.js';

class FakeNode {
  constructor(nodeType, tagName = null, namespaceURI = null) {
    this.nodeType = nodeType;
    this.tagName = tagName;
    this.namespaceURI = namespaceURI;
    this.childNodes = [];
    this.attributes = new Map();
    this.parentNode = null;
    this._text = '';
  }

  appendChild(child) {
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  setAttribute(name, value) {
    this.attributes.set(String(name), String(value));
  }

  getAttribute(name) {
    return this.attributes.has(String(name)) ? this.attributes.get(String(name)) : null;
  }

  get textContent() {
    if (this.nodeType === 3) return this._text;
    return this.childNodes.map((child) => child.textContent).join('');
  }

  set textContent(value) {
    if (this.nodeType === 3) {
      this._text = String(value ?? '');
      return;
    }
    this.childNodes = [];
    if (value !== undefined && value !== null && value !== '') {
      const text = new FakeNode(3);
      text._text = String(value);
      this.appendChild(text);
    }
  }
}

function createFakeDocument() {
  return {
    createElementNS(namespace, tag) {
      return new FakeNode(1, String(tag), namespace);
    },
  };
}

function allElements(root, tag = null) {
  const found = [];
  const walk = (node) => {
    for (const child of node.childNodes || []) {
      if (child.nodeType === 1) {
        if (!tag || child.tagName === tag) found.push(child);
        walk(child);
      }
    }
  };
  walk(root);
  return found;
}

const fixture = {
  nodes: [
    { id: 'c', title: 'Центр', topic: 'ideas', kind: 'idea', status: 'processed' },
    { id: 'a', title: 'Входящая', topic: 'home', kind: 'ref', status: 'processed' },
    { id: 'b', title: 'Исходящая related', topic: 'finance', kind: 'ref', status: 'pending_ai' },
    { id: 'd', title: 'Backlink', topic: 'life', kind: 'quote', status: 'processed' },
    { id: 'e', title: 'Обе стороны', topic: 'stocks', kind: 'ref', status: 'processed' },
    { id: 'm', title: 'Ручная связь', topic: 'career', kind: 'idea', status: 'pending_ai' },
  ],
  edges: [
    { from: 'c', to: 'b', type: 'related', why: 'дополняет' },
    { from: 'c', to: 'b', type: 'related', why: 'дополняет' },
    { from: 'a', to: 'c', type: 'related', why: 'ссылается на центр' },
    { from: 'c', to: 'e', type: 'related', why: 'вперёд' },
    { from: 'e', to: 'c', type: 'manual', why: 'назад' },
    { from: 'c', to: 'c', type: 'related', why: 'self' },
    { from: 'c', to: 'missing', type: 'related', why: 'нет в nodes' },
    { from: 'c', to: 'm', type: 'manual', why: 'вручную' },
  ],
  backlinks: { c: ['d', 'a', 'c', 'e'] },
};

test('graph: center and neighbor merge from edges and backlinks', () => {
  const model = buildNeighborGraph(fixture, 'c');
  assert.deepEqual(model.center, {
    id: 'c',
    title: 'Центр',
    topic: 'ideas',
    kind: 'idea',
    status: 'processed',
  });
  assert.deepEqual(model.neighbors.map((neighbor) => neighbor.id), ['a', 'b', 'd', 'e', 'm', 'missing']);

  const byId = new Map(model.neighbors.map((neighbor) => [neighbor.id, neighbor]));

  const a = byId.get('a');
  assert.equal(a.incoming, true);
  assert.equal(a.outgoing, false);
  assert.equal(a.direction, 'incoming');
  assert.equal(a.relations.length, 1);
  assert.deepEqual(a.relations[0], {
    direction: 'incoming',
    type: 'related',
    why: 'ссылается на центр',
  });

  const b = byId.get('b');
  assert.equal(b.outgoing, true);
  assert.equal(b.incoming, false);
  assert.equal(b.direction, 'outgoing');
  assert.equal(b.relations.length, 1);
  assert.equal(b.type, 'related');
  assert.equal(b.why, 'дополняет');

  const d = byId.get('d');
  assert.equal(d.incoming, true);
  assert.deepEqual(d.relations, [{ direction: 'incoming', type: 'backlink', why: '' }]);
  assert.equal(d.direction, 'incoming');

  const e = byId.get('e');
  assert.equal(e.outgoing, true);
  assert.equal(e.incoming, true);
  assert.equal(e.direction, 'both');
  assert.equal(e.relations.length, 2);
  assert.deepEqual(e.relations.map((relation) => relation.direction), ['outgoing', 'incoming']);
  assert.equal(e.whys.length, 2);
  assert.equal(e.why, 'вперёд; назад');

  const m = byId.get('m');
  assert.equal(m.outgoing, true);
  assert.equal(m.type, 'manual');
  assert.equal(m.why, 'вручную');

  const missing = byId.get('missing');
  assert.equal(missing.title, 'missing');
  assert.equal(missing.outgoing, true);
  assert.equal(missing.why, 'нет в nodes');

  assert.ok(!byId.has('c'), 'self edge must be ignored');
});

test('graph: incoming neighbors of a target note include edge why', () => {
  const model = buildNeighborGraph(fixture, 'b');
  assert.equal(model.center.title, 'Исходящая related');
  assert.equal(model.neighbors.length, 1);
  assert.equal(model.neighbors[0].id, 'c');
  assert.equal(model.neighbors[0].direction, 'incoming');
  assert.equal(model.neighbors[0].why, 'дополняет');
  assert.equal(model.neighbors[0].title, 'Центр');
});

test('graph: handles missing center and empty graph', () => {
  const model = buildNeighborGraph({ nodes: [], edges: [], backlinks: {} }, 'unknown');
  assert.equal(model.center.id, 'unknown');
  assert.equal(model.center.title, 'unknown');
  assert.deepEqual(model.neighbors, []);

  const noGraph = buildNeighborGraph(null, 'c');
  assert.equal(noGraph.center.id, 'c');
  assert.deepEqual(noGraph.neighbors, []);
});

test('graph: layout is deterministic and keeps nodes in bounds', () => {
  const model = buildNeighborGraph(fixture, 'c');
  const first = layoutNeighborGraph(model, { width: 360, height: 280 });
  const second = layoutNeighborGraph(buildNeighborGraph(fixture, 'c'), { width: 360, height: 280 });
  assert.deepEqual(first, second);
  assert.equal(first.width, 360);
  assert.equal(first.height, 280);
  assert.equal(first.center.x, 180);
  assert.equal(first.center.y, 140);
  assert.equal(first.center.isCenter, true);
  assert.equal(first.nodes.length, model.neighbors.length);
  for (const node of first.nodes) {
    assert.ok(Number.isFinite(node.x));
    assert.ok(Number.isFinite(node.y));
    assert.ok(node.x >= 0 && node.x <= 360);
    assert.ok(node.y >= 0 && node.y <= 280);
  }

  const single = layoutNeighborGraph({
    center: { id: 'c', title: 'Центр' },
    neighbors: [{ id: 'n1', title: 'Один', direction: 'outgoing' }],
  }, { width: 360, height: 280 });
  assert.equal(single.nodes[0].y, 140);
  assert.ok(single.nodes[0].x > single.center.x);
});

test('graph: SVG model builds edges from center to neighbors', () => {
  const model = buildNeighborGraph(fixture, 'c');
  const svgModel = buildGraphSvgModel(model, { width: 360, height: 280 });
  assert.equal(svgModel.edges.length, model.neighbors.length);
  for (const edge of svgModel.edges) {
    assert.equal(edge.from, 'c');
    assert.equal(edge.x1, svgModel.center.x);
    assert.equal(edge.y1, svgModel.center.y);
  }
});

test('graph: renderNeighborGraphSvg creates namespaced clickable nodes', () => {
  const doc = createFakeDocument();
  const model = buildNeighborGraph(fixture, 'c');
  const layout = layoutNeighborGraph(model, { width: 360, height: 280 });
  const svg = renderNeighborGraphSvg(layout, { document: doc });

  assert.equal(svg.tagName, 'svg');
  assert.equal(svg.namespaceURI, SVG_NAMESPACE);
  assert.equal(svg.getAttribute('viewBox'), '0 0 360 280');
  assert.equal(svg.getAttribute('class'), 'neighbor-graph');
  assert.equal(svg.getAttribute('role'), 'img');

  const lines = allElements(svg, 'line');
  assert.equal(lines.length, model.neighbors.length);
  for (const line of lines) {
    assert.ok(line.getAttribute('class').includes('graph-edge'));
    assert.equal(line.namespaceURI, SVG_NAMESPACE);
  }

  const groups = allElements(svg, 'g');
  const neighborGroups = groups.filter((group) => group.getAttribute('data-note-id'));
  const centerGroups = groups.filter((group) => group.getAttribute('data-center-id'));
  assert.equal(neighborGroups.length, model.neighbors.length);
  assert.equal(centerGroups.length, 1);
  assert.equal(centerGroups[0].getAttribute('data-center-id'), 'c');

  for (const group of neighborGroups) {
    assert.equal(group.getAttribute('role'), 'button');
    assert.equal(group.getAttribute('tabindex'), '0');
    assert.ok(group.getAttribute('aria-label').startsWith('Открыть заметку: '));
    assert.equal(group.namespaceURI, SVG_NAMESPACE);
    assert.ok(allElements(group, 'circle').length === 1);
    assert.ok(allElements(group, 'title').length === 1);
  }

  const eGroup = neighborGroups.find((group) => group.getAttribute('data-note-id') === 'e');
  assert.ok(eGroup);
  assert.equal(eGroup.getAttribute('class'), 'graph-node graph-node-neighbor graph-node-both');
  assert.ok(eGroup.textContent.includes('вперёд; назад'));
});

test('graph: empty state renders message and only center', () => {
  const doc = createFakeDocument();
  const model = buildNeighborGraph({ nodes: [], edges: [], backlinks: {} }, 'lonely');
  const layout = layoutNeighborGraph(model, { width: 320, height: 220 });
  const svg = renderNeighborGraphSvg(layout, { document: doc });
  assert.equal(allElements(svg, 'line').length, 0);
  const groups = allElements(svg, 'g');
  assert.equal(groups.length, 1);
  assert.equal(groups[0].getAttribute('data-center-id'), 'lonely');
  const emptyLabels = allElements(svg, 'text').filter((node) => node.getAttribute('class') === 'graph-empty-label');
  assert.equal(emptyLabels.length, 1);
  assert.equal(emptyLabels[0].textContent, 'Связей пока нет');
});

test('graph: untrusted titles/ids stay attribute values and text', () => {
  const doc = createFakeDocument();
  const graph = {
    nodes: [
      { id: 'c"><script>alert(1)</script>', title: 'Центр' },
      { id: 'n1', title: '<img src=x onerror=alert(1)>' },
    ],
    edges: [{ from: 'c"><script>alert(1)</script>', to: 'n1', type: 'related', why: '" onload="alert(1)' }],
    backlinks: {},
  };
  const model = buildNeighborGraph(graph, 'c"><script>alert(1)</script>');
  const layout = layoutNeighborGraph(model);
  const svg = renderNeighborGraphSvg(layout, { document: doc });

  assert.equal(allElements(svg, 'script').length, 0);
  assert.equal(allElements(svg, 'img').length, 0);
  for (const element of allElements(svg)) {
    for (const name of element.attributes.keys()) {
      assert.ok(!name.toLowerCase().startsWith('on'));
    }
  }
  const neighbor = allElements(svg, 'g').find((group) => group.getAttribute('data-note-id') === 'n1');
  assert.ok(neighbor);
  assert.equal(neighbor.getAttribute('onload'), null);
  assert.ok(neighbor.textContent.includes('" onload="alert(1)'));
});

test('graph: buildGlobalGraph deduplicates undirected edges, counts degrees and respects visibleNodes', () => {
  const model = buildGlobalGraph(fixture);
  assert.equal(model.nodes.length, 6);
  const byId = new Map(model.nodes.map((node) => [node.id, node]));
  const center = byId.get('c');
  assert.ok(center);
  assert.equal(center.outgoingCount, 3); // b, e, m (missing ignored)
  assert.equal(center.incomingCount, 3); // a, d, e
  assert.equal(center.degree, 5); // a, b, d, e, m
  assert.deepEqual(center.neighbors, ['a', 'b', 'd', 'e', 'm']);
  assert.equal(model.edges.length, 5);

  const subset = buildGlobalGraph(fixture, fixture.nodes.filter((n) => n.id === 'c' || n.id === 'b'));
  assert.deepEqual(subset.nodes.map((n) => n.id).sort(), ['b', 'c']);
  assert.equal(subset.edges.length, 1);
  assert.deepEqual(subset.edges[0], { from: 'b', to: 'c' });
});

test('graph: layoutGlobalGraph is deterministic and keeps nodes inside bounds', () => {
  const model = buildGlobalGraph(fixture);
  const first = layoutGlobalGraph(model, { width: 720, height: 460 });
  const second = layoutGlobalGraph(buildGlobalGraph(fixture), { width: 720, height: 460 });
  assert.deepEqual(first, second);
  assert.equal(first.nodes.length, 6);
  assert.equal(first.edges.length, 5);
  for (const node of first.nodes) {
    const radius = 5.5 + Math.min(Number(node.degree) || 0, 5) * 1.5;
    const labelBottom = node.y + radius + 13 + 8;
    assert.ok(Number.isFinite(node.x) && node.x >= 48 && node.x <= 720 - 48);
    assert.ok(Number.isFinite(node.y) && node.y >= 32 && labelBottom <= 460 - 20);
  }

  const empty = layoutGlobalGraph({ nodes: [], edges: [] }, { width: 720, height: 460 });
  assert.deepEqual(empty.nodes, []);
  assert.deepEqual(empty.edges, []);

  const single = layoutGlobalGraph({ nodes: [{ id: 'only', title: 'Only' }], edges: [] }, { width: 720, height: 460 });
  assert.equal(single.nodes[0].x, 360);
  assert.equal(single.nodes[0].y, 230);
});

test('graph: renderGlobalGraphSvg highlights selected node, dims unrelated and marks pending_ai', () => {
  const doc = createFakeDocument();
  const layout = layoutGlobalGraph(buildGlobalGraph(fixture), { width: 720, height: 460 });
  const svg = renderGlobalGraphSvg(layout, { document: doc, selectedId: 'b' });

  assert.equal(svg.tagName, 'svg');
  assert.equal(svg.namespaceURI, SVG_NAMESPACE);
  assert.equal(svg.getAttribute('class'), 'global-graph-svg');
  assert.equal(svg.getAttribute('role'), 'group');

  const groups = allElements(svg, 'g');
  assert.equal(groups.length, 6);
  const nodeB = groups.find((g) => g.getAttribute('data-graph-node-id') === 'b');
  const nodeC = groups.find((g) => g.getAttribute('data-graph-node-id') === 'c');
  const nodeD = groups.find((g) => g.getAttribute('data-graph-node-id') === 'd');
  assert.ok(nodeB.getAttribute('class').includes('is-selected'));
  assert.equal(nodeB.getAttribute('aria-pressed'), 'true');
  assert.equal(nodeB.getAttribute('aria-label'), 'Узел графа: Исходящая related');
  assert.equal(nodeC.getAttribute('aria-pressed'), 'false');
  assert.ok(nodeB.getAttribute('class').includes('is-pending'));
  assert.ok(!nodeC.getAttribute('class').includes('is-dimmed'));
  assert.ok(nodeD.getAttribute('class').includes('is-dimmed'));

  const lines = allElements(svg, 'line');
  const hiLines = lines.filter((l) => l.getAttribute('class').includes('is-highlighted'));
  const dimLines = lines.filter((l) => l.getAttribute('class').includes('is-dimmed'));
  assert.equal(hiLines.length, 1);
  assert.equal(dimLines.length, 4);

  const emptySvg = renderGlobalGraphSvg({ width: 720, height: 460, nodes: [], edges: [] }, { document: doc });
  const emptyTexts = allElements(emptySvg, 'text');
  assert.equal(emptyTexts.length, 1);
  assert.equal(emptyTexts[0].textContent, 'Нет заметок для графа');
});
