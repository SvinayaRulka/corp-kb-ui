export const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

function compareStrings(a, b) {
  const left = String(a ?? '');
  const right = String(b ?? '');
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function relationKey(relation) {
  return `${relation.direction}|${relation.type}|${relation.why || ''}`;
}

function sortRelations(relations) {
  const order = { outgoing: 0, incoming: 1 };
  return relations.slice().sort((a, b) => {
    const byDirection = (order[a.direction] ?? 9) - (order[b.direction] ?? 9);
    if (byDirection !== 0) return byDirection;
    const byType = compareStrings(a.type, b.type);
    if (byType !== 0) return byType;
    return compareStrings(a.why, b.why);
  });
}

export function buildNeighborGraph(graph, noteId) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes.filter((node) => node && node.id) : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  const backlinks = graph?.backlinks && typeof graph.backlinks === 'object' ? graph.backlinks : {};
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const centerNode = nodesById.get(noteId) || { id: noteId, title: noteId, topic: '', kind: '', status: '' };
  const neighbors = new Map();

  const ensureNeighbor = (id) => {
    if (!id || id === noteId) return null;
    if (!neighbors.has(id)) {
      const node = nodesById.get(id) || { id, title: id, topic: '', kind: '', status: '' };
      neighbors.set(id, {
        id,
        title: node.title || id,
        topic: node.topic || '',
        kind: node.kind || '',
        status: node.status || '',
        outgoing: false,
        incoming: false,
        relations: [],
        why: '',
        whys: [],
        type: 'link',
        direction: 'incoming',
      });
    }
    return neighbors.get(id);
  };

  const addRelation = (neighbor, relation) => {
    if (!neighbor) return;
    const normalized = {
      direction: relation.direction,
      type: relation.type,
      why: typeof relation.why === 'string' ? relation.why.trim() : '',
    };
    const key = relationKey(normalized);
    if (!neighbor.relations.some((item) => relationKey(item) === key)) {
      neighbor.relations.push(normalized);
    }
    if (normalized.direction === 'outgoing') neighbor.outgoing = true;
    if (normalized.direction === 'incoming') neighbor.incoming = true;
  };

  for (const edge of edges) {
    if (!edge || !edge.from || !edge.to) continue;
    if (edge.from === noteId && edge.to !== noteId) {
      const neighbor = ensureNeighbor(edge.to);
      addRelation(neighbor, {
        direction: 'outgoing',
        type: edge.type === 'manual' ? 'manual' : 'related',
        why: edge.why,
      });
    }
  }

  for (const edge of edges) {
    if (!edge || !edge.from || !edge.to) continue;
    if (edge.to === noteId && edge.from !== noteId) {
      const neighbor = ensureNeighbor(edge.from);
      addRelation(neighbor, {
        direction: 'incoming',
        type: edge.type === 'manual' ? 'manual' : 'related',
        why: edge.why,
      });
    }
  }

  const incomingIds = Array.isArray(backlinks[noteId]) ? backlinks[noteId] : [];
  for (const sourceId of incomingIds) {
    if (!sourceId || sourceId === noteId) continue;
    const neighbor = ensureNeighbor(sourceId);
    if (!neighbor) continue;
    const hasIncomingRelation = neighbor.relations.some((item) => item.direction === 'incoming');
    if (!hasIncomingRelation) {
      addRelation(neighbor, { direction: 'incoming', type: 'backlink', why: '' });
    } else {
      neighbor.incoming = true;
    }
  }

  const list = [...neighbors.values()]
    .map((neighbor) => {
      const relations = sortRelations(neighbor.relations);
      const whys = [];
      for (const relation of relations) {
        if (relation.why && !whys.includes(relation.why)) whys.push(relation.why);
      }
      const primary = relations.find((relation) => relation.direction === 'outgoing') || relations[0];
      return {
        ...neighbor,
        relations,
        why: whys.join('; '),
        whys,
        type: primary ? primary.type : 'link',
        direction: neighbor.outgoing && neighbor.incoming
          ? 'both'
          : neighbor.outgoing
            ? 'outgoing'
            : 'incoming',
      };
    })
    .sort((a, b) => compareStrings(a.id, b.id));

  return {
    center: {
      id: centerNode.id,
      title: centerNode.title || centerNode.id,
      topic: centerNode.topic || '',
      kind: centerNode.kind || '',
      status: centerNode.status || '',
    },
    neighbors: list,
  };
}

export function layoutNeighborGraph(model, options = {}) {
  const width = Number(options.width) > 0 ? Number(options.width) : 360;
  const height = Number(options.height) > 0 ? Number(options.height) : 280;
  const cx = width / 2;
  const cy = height / 2;
  const rx = width * 0.33;
  const ry = height * 0.32;
  const neighbors = Array.isArray(model?.neighbors) ? model.neighbors : [];
  const positioned = neighbors.map((neighbor, index) => {
    const angle = neighbors.length === 1
      ? 0
      : (-Math.PI / 2) + (2 * Math.PI * index) / neighbors.length;
    return {
      ...neighbor,
      x: round2(cx + rx * Math.cos(angle)),
      y: round2(cy + ry * Math.sin(angle)),
    };
  });
  const center = model?.center || {};
  return {
    width,
    height,
    center: {
      ...center,
      id: center.id || '',
      title: center.title || center.id || '',
      x: round2(cx),
      y: round2(cy),
      isCenter: true,
    },
    nodes: positioned,
  };
}

export function buildGraphSvgModel(model, options = {}) {
  const layout = layoutNeighborGraph(model, options);
  const edges = layout.nodes.map((neighbor) => ({
    from: layout.center.id,
    to: neighbor.id,
    x1: layout.center.x,
    y1: layout.center.y,
    x2: neighbor.x,
    y2: neighbor.y,
    direction: neighbor.direction,
    why: neighbor.why,
  }));
  return {
    width: layout.width,
    height: layout.height,
    center: layout.center,
    nodes: layout.nodes,
    edges,
  };
}

function truncateLabel(value, maxLength = 20) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(1, maxLength - 1))}…`;
}

function createSvgElement(doc, tag, attributes = {}) {
  const element = doc.createElementNS(SVG_NAMESPACE, tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value !== undefined && value !== null) {
      element.setAttribute(name, String(value));
    }
  }
  return element;
}

export function renderNeighborGraphSvg(layout, options = {}) {
  const doc = options.document || (typeof document !== 'undefined' ? document : null);
  if (!doc) throw new Error('DOM document недоступен');
  const model = layout && layout.center ? layout : buildGraphSvgModel(layout || { center: {}, neighbors: [] });
  const width = model.width || 360;
  const height = model.height || 280;
  const center = model.center || { id: '', title: '', x: width / 2, y: height / 2 };
  const nodes = Array.isArray(model.nodes) ? model.nodes : [];

  const svg = createSvgElement(doc, 'svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'neighbor-graph',
    role: 'img',
    'aria-label': 'Мини-граф соседей заметки',
  });

  for (const node of nodes) {
    const line = createSvgElement(doc, 'line', {
      x1: center.x,
      y1: center.y,
      x2: node.x,
      y2: node.y,
      class: `graph-edge graph-edge-${node.direction || 'incoming'}`,
    });
    svg.appendChild(line);
  }

  const makeGroup = (node, isCenter) => {
    const direction = isCenter ? 'center' : (node.direction || 'incoming');
    const group = createSvgElement(doc, 'g', {
      class: `graph-node ${isCenter ? 'graph-node-center' : 'graph-node-neighbor'} graph-node-${direction}`,
    });
    const circle = createSvgElement(doc, 'circle', {
      cx: node.x,
      cy: node.y,
      r: isCenter ? 22 : 16,
    });
    group.appendChild(circle);

    const label = createSvgElement(doc, 'text', {
      x: node.x,
      y: Number(node.y) + (isCenter ? 38 : 30),
      'text-anchor': 'middle',
      class: 'graph-label',
    });
    label.textContent = truncateLabel(node.title || node.id, isCenter ? 22 : 18);
    group.appendChild(label);

    if (isCenter) {
      group.setAttribute('data-center-id', node.id);
    } else {
      group.setAttribute('data-note-id', node.id);
      group.setAttribute('role', 'button');
      group.setAttribute('tabindex', '0');
      group.setAttribute('aria-label', `Открыть заметку: ${node.title || node.id}`);
      const title = createSvgElement(doc, 'title');
      title.textContent = node.why ? `${node.title || node.id}: ${node.why}` : (node.title || node.id);
      group.appendChild(title);
    }
    return group;
  };

  for (const node of nodes) {
    svg.appendChild(makeGroup(node, false));
  }
  svg.appendChild(makeGroup(center, true));

  if (nodes.length === 0) {
    const emptyText = createSvgElement(doc, 'text', {
      x: width / 2,
      y: height - 24,
      'text-anchor': 'middle',
      class: 'graph-empty-label',
    });
    emptyText.textContent = 'Связей пока нет';
    svg.appendChild(emptyText);
  }

  return svg;
}
