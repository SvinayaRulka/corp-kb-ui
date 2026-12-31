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
      r: isCenter ? 14 : 9,
    });
    group.appendChild(circle);

    const label = createSvgElement(doc, 'text', {
      x: node.x,
      y: Number(node.y) + (isCenter ? 28 : 22),
      'text-anchor': 'middle',
      class: 'graph-label',
    });
    label.textContent = truncateLabel(node.title || node.id, isCenter ? 22 : 16);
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

export function buildGlobalGraph(graph, visibleNodes = null) {
  const rawNodes = Array.isArray(visibleNodes)
    ? visibleNodes.filter((node) => node && node.id)
    : (Array.isArray(graph?.nodes) ? graph.nodes.filter((node) => node && node.id) : []);

  const nodeMap = new Map();
  for (const node of rawNodes) {
    if (nodeMap.has(node.id)) continue;
    nodeMap.set(node.id, {
      id: node.id,
      title: node.title || node.id,
      topic: node.topic || '',
      kind: node.kind || '',
      status: node.status || '',
      created: node.created || '',
      outgoing: new Set(),
      incoming: new Set(),
      neighbors: new Set(),
    });
  }

  const edgeMap = new Map();
  const registerEdge = (fromId, toId) => {
    if (!fromId || !toId || fromId === toId) return;
    const fromNode = nodeMap.get(fromId);
    const toNode = nodeMap.get(toId);
    if (!fromNode || !toNode) return;
    fromNode.outgoing.add(toId);
    toNode.incoming.add(fromId);
    fromNode.neighbors.add(toId);
    toNode.neighbors.add(fromId);
    const pairKey = compareStrings(fromId, toId) < 0 ? `${fromId}::${toId}` : `${toId}::${fromId}`;
    if (!edgeMap.has(pairKey)) {
      const [a, b] = compareStrings(fromId, toId) < 0 ? [fromId, toId] : [toId, fromId];
      edgeMap.set(pairKey, { from: a, to: b });
    }
  };

  const rawEdges = Array.isArray(graph?.edges) ? graph.edges : [];
  for (const edge of rawEdges) {
    if (!edge || !edge.from || !edge.to) continue;
    registerEdge(edge.from, edge.to);
  }

  const backlinks = graph?.backlinks && typeof graph.backlinks === 'object' ? graph.backlinks : {};
  for (const [targetId, sources] of Object.entries(backlinks)) {
    if (!Array.isArray(sources)) continue;
    for (const sourceId of sources) {
      registerEdge(sourceId, targetId);
    }
  }

  const nodes = [...nodeMap.values()]
    .map((entry) => ({
      id: entry.id,
      title: entry.title,
      topic: entry.topic,
      kind: entry.kind,
      status: entry.status,
      created: entry.created,
      outgoingCount: entry.outgoing.size,
      incomingCount: entry.incoming.size,
      degree: entry.neighbors.size,
      neighbors: [...entry.neighbors].sort(compareStrings),
    }))
    .sort((a, b) => {
      const byTopic = compareStrings(a.topic, b.topic);
      if (byTopic !== 0) return byTopic;
      if (b.degree !== a.degree) return b.degree - a.degree;
      return compareStrings(a.id, b.id);
    });

  const edges = [...edgeMap.values()].sort((a, b) => {
    const byFrom = compareStrings(a.from, b.from);
    return byFrom !== 0 ? byFrom : compareStrings(a.to, b.to);
  });

  return { nodes, edges };
}

export function layoutGlobalGraph(model, options = {}) {
  const width = Number(options.width) > 0 ? Number(options.width) : 720;
  const height = Number(options.height) > 0 ? Number(options.height) : 460;
  const padX = Math.min(76, width * 0.11);
  const padTop = Math.min(52, height * 0.11);
  const padBottom = Math.min(height * 0.3, Math.max(58, height * 0.15));
  const nodes = Array.isArray(model?.nodes) ? model.nodes : [];
  const edges = Array.isArray(model?.edges) ? model.edges : [];

  if (nodes.length === 0) {
    return { width, height, nodes: [], edges: [] };
  }
  if (nodes.length === 1) {
    const single = { ...nodes[0], x: round2(width / 2), y: round2(height / 2) };
    return { width, height, nodes: [single], edges: [] };
  }

  const cx = width / 2;
  const cy = height / 2;
  const topics = [...new Set(nodes.map((node) => node.topic || 'unsorted'))].sort(compareStrings);
  const topicIndex = new Map(topics.map((topic, index) => [topic, index]));
  const topicCounts = new Map();

  const coords = nodes.map((node, index) => {
    const topicKey = node.topic || 'unsorted';
    const tIdx = topicIndex.get(topicKey) || 0;
    const localIdx = topicCounts.get(topicKey) || 0;
    topicCounts.set(topicKey, localIdx + 1);
    const clusterAngle = (2 * Math.PI * tIdx) / Math.max(topics.length, 1) - Math.PI / 2;
    const clusterR = topics.length > 1 ? Math.min(width, height) * 0.24 : 0;
    const spreadAngle = localIdx * 2.399963229728653; // golden angle
    const spreadR = 20 + Math.sqrt(localIdx + 1) * (nodes.length > 60 ? 18 : 26);
    const x = cx + Math.cos(clusterAngle) * clusterR + Math.cos(spreadAngle) * spreadR;
    const y = cy + Math.sin(clusterAngle) * clusterR + Math.sin(spreadAngle) * spreadR;
    return { id: node.id, x, y, dx: 0, dy: 0, index };
  });

  const coordById = new Map(coords.map((item) => [item.id, item]));
  const n = coords.length;
  const area = Math.max((width - padX * 2) * (height - padTop - padBottom), 1);
  const k = Math.sqrt(area / Math.max(n, 1));
  const iterations = n <= 120 ? 40 : 14;
  const usePairwiseRepulsion = n <= 120;
  let temp = Math.min(width, height) * 0.14;
  const cool = temp / (iterations + 1);

  for (let iter = 0; iter < iterations; iter += 1) {
    for (const point of coords) {
      point.dx = 0;
      point.dy = 0;
    }

    if (usePairwiseRepulsion) {
      for (let i = 0; i < n; i += 1) {
        const a = coords[i];
        for (let j = i + 1; j < n; j += 1) {
          const b = coords[j];
          let vx = a.x - b.x;
          let vy = a.y - b.y;
          const distSq = vx * vx + vy * vy;
          const dist = Math.sqrt(distSq) || 0.01;
          if (distSq === 0) {
            vx = 0.01 * ((i % 2 === 0) ? 1 : -1);
            vy = 0.01;
          }
          const force = (k * k) / dist;
          const fx = (vx / dist) * force;
          const fy = (vy / dist) * force;
          a.dx += fx;
          a.dy += fy;
          b.dx -= fx;
          b.dy -= fy;
        }
      }
    }

    for (const edge of edges) {
      const a = coordById.get(edge.from);
      const b = coordById.get(edge.to);
      if (!a || !b) continue;
      const vx = a.x - b.x;
      const vy = a.y - b.y;
      const dist = Math.sqrt(vx * vx + vy * vy) || 0.01;
      const force = (dist * dist) / (k * 1.4);
      const fx = (vx / dist) * force;
      const fy = (vy / dist) * force;
      a.dx -= fx;
      a.dy -= fy;
      b.dx += fx;
      b.dy += fy;
    }

    for (const point of coords) {
      point.dx += (cx - point.x) * 0.05;
      point.dy += (cy - point.y) * 0.05;
      const disp = Math.sqrt(point.dx * point.dx + point.dy * point.dy) || 0.01;
      const step = Math.min(disp, temp);
      point.x += (point.dx / disp) * step;
      point.y += (point.dy / disp) * step;
    }
    temp = Math.max(2, temp - cool);
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const point of coords) {
    if (point.x < minX) minX = point.x;
    if (point.x > maxX) maxX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.y > maxY) maxY = point.y;
  }
  const rawSpanX = maxX - minX;
  const rawSpanY = maxY - minY;
  const usableW = Math.max(width - padX * 2, 1);
  const usableH = Math.max(height - padTop - padBottom, 1);

  const positionedNodes = nodes.map((node, index) => {
    const point = coords[index];
    const nx = rawSpanX < 1e-6 ? padX + usableW / 2 : padX + ((point.x - minX) / rawSpanX) * usableW;
    const ny = rawSpanY < 1e-6 ? padTop + usableH / 2 : padTop + ((point.y - minY) / rawSpanY) * usableH;
    return {
      ...node,
      x: round2(nx),
      y: round2(ny),
    };
  });

  const posById = new Map(positionedNodes.map((node) => [node.id, node]));
  const positionedEdges = [];
  for (const edge of edges) {
    const a = posById.get(edge.from);
    const b = posById.get(edge.to);
    if (!a || !b) continue;
    positionedEdges.push({
      from: edge.from,
      to: edge.to,
      x1: a.x,
      y1: a.y,
      x2: b.x,
      y2: b.y,
    });
  }

  return {
    width,
    height,
    nodes: positionedNodes,
    edges: positionedEdges,
  };
}

export function renderGlobalGraphSvg(layout, options = {}) {
  const doc = options.document || (typeof document !== 'undefined' ? document : null);
  if (!doc) throw new Error('DOM document недоступен');
  const width = Number(layout?.width) > 0 ? Number(layout.width) : 720;
  const height = Number(layout?.height) > 0 ? Number(layout.height) : 460;
  const nodes = Array.isArray(layout?.nodes) ? layout.nodes : [];
  const edges = Array.isArray(layout?.edges) ? layout.edges : [];
  const selectedId = options.selectedId && nodes.some((node) => node.id === options.selectedId)
    ? options.selectedId
    : null;

  const selectedNode = selectedId ? nodes.find((node) => node.id === selectedId) : null;
  const highlightSet = selectedNode
    ? new Set([selectedNode.id, ...(Array.isArray(selectedNode.neighbors) ? selectedNode.neighbors : [])])
    : null;

  const svg = createSvgElement(doc, 'svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'global-graph-svg',
    role: 'group',
    'aria-label': 'Общий граф связей базы знаний',
  });

  if (nodes.length === 0) {
    const emptyText = createSvgElement(doc, 'text', {
      x: width / 2,
      y: height / 2,
      'text-anchor': 'middle',
      class: 'graph-empty-label',
    });
    emptyText.textContent = 'Нет заметок для графа';
    svg.appendChild(emptyText);
    return svg;
  }

  for (const edge of edges) {
    const isHighlighted = Boolean(selectedId && (edge.from === selectedId || edge.to === selectedId));
    const isDimmed = Boolean(selectedId && !isHighlighted);
    const classes = ['global-edge'];
    if (isHighlighted) classes.push('is-highlighted');
    if (isDimmed) classes.push('is-dimmed');
    const line = createSvgElement(doc, 'line', {
      x1: edge.x1,
      y1: edge.y1,
      x2: edge.x2,
      y2: edge.y2,
      class: classes.join(' '),
      'data-from': edge.from,
      'data-to': edge.to,
    });
    svg.appendChild(line);
  }

  const dense = nodes.length > 60;
  for (const node of nodes) {
    const degree = Number(node.degree) || 0;
    const radius = round2(5.5 + Math.min(degree, 5) * 1.5);
    const isSelected = Boolean(selectedId && node.id === selectedId);
    const isNeighbor = Boolean(highlightSet && highlightSet.has(node.id) && !isSelected);
    const isDimmed = Boolean(highlightSet && !highlightSet.has(node.id));
    const isPending = node.status === 'pending_ai';
    const classes = ['global-node'];
    if (isSelected) classes.push('is-selected');
    if (isDimmed) classes.push('is-dimmed');
    if (isPending) classes.push('is-pending');

    const group = createSvgElement(doc, 'g', {
      class: classes.join(' '),
      'data-graph-node-id': node.id,
      role: 'button',
      tabindex: '0',
      'aria-pressed': String(isSelected),
      'aria-label': `Узел графа: ${node.title || node.id}`,
    });

    group.appendChild(createSvgElement(doc, 'circle', {
      class: 'global-node-halo',
      cx: node.x,
      cy: node.y,
      r: round2(radius + 5),
    }));
    group.appendChild(createSvgElement(doc, 'circle', {
      class: 'global-node-core',
      cx: node.x,
      cy: node.y,
      r: radius,
    }));

    const labelClasses = ['global-node-label'];
    if (dense && !isSelected && !isNeighbor && degree < 3) {
      labelClasses.push('is-minor');
    }
    const label = createSvgElement(doc, 'text', {
      x: node.x,
      y: round2(Number(node.y) + radius + 13),
      'text-anchor': 'middle',
      class: labelClasses.join(' '),
    });
    label.textContent = truncateLabel(node.title || node.id, 20);
    group.appendChild(label);

    const title = createSvgElement(doc, 'title');
    title.textContent = `${node.title || node.id} (⇄ ${degree})`;
    group.appendChild(title);

    svg.appendChild(group);
  }

  return svg;
}
