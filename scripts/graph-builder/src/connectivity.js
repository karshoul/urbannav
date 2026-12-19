/**
 * Stage (c) library: weak/strong connectivity analysis and largest-component
 * filtering.
 *
 * All graph traversals are iterative (no recursion) so large chain graphs
 * cannot overflow the JS call stack. Results are deterministic: components
 * are sorted by size descending, then smallest node id ascending, and node id
 * lists are sorted numerically.
 */

import { roundTo } from './constants.js';

/**
 * Build indexed directed/undirected adjacency lists from a graph object.
 * Malformed/dangling edges are skipped and counted.
 *
 * @param {any} graph
 */
function buildIndex(graph) {
  const rawNodes =
    graph && typeof graph === 'object' && graph.nodes && typeof graph.nodes === 'object'
      ? graph.nodes
      : {};

  const nodeIds = [];
  for (const key of Object.keys(rawNodes)) {
    const id = Number(key);
    if (Number.isSafeInteger(id)) {
      nodeIds.push(id);
    }
  }
  nodeIds.sort((a, b) => a - b);

  const index = new Map();
  for (let i = 0; i < nodeIds.length; i++) {
    index.set(nodeIds[i], i);
  }

  const n = nodeIds.length;
  const adj = Array.from({ length: n }, () => []);
  const radj = Array.from({ length: n }, () => []);

  const rawEdges = graph && Array.isArray(graph.edges) ? graph.edges : [];
  let danglingEdges = 0;

  for (const edge of rawEdges) {
    if (!edge || typeof edge !== 'object') {
      continue;
    }
    const u = index.get(edge.from);
    const v = index.get(edge.to);
    if (u === undefined || v === undefined) {
      danglingEdges++;
      continue;
    }
    adj[u].push(v);
    radj[v].push(u);
  }

  return { nodeIds, adj, radj, edgeCount: rawEdges.length, danglingEdges };
}

function sortComponents(components) {
  components.sort((a, b) => b.size - a.size || a.minNodeId - b.minNodeId);
  return components;
}

/**
 * Weakly connected components (direction ignored).
 *
 * @param {any} graph
 * @returns {Array<{size:number,minNodeId:number,members:number[]}>}
 */
export function findWeakComponents(graph) {
  const { nodeIds, adj, radj } = buildIndex(graph);
  const n = nodeIds.length;
  const seen = new Uint8Array(n);
  const components = [];

  for (let start = 0; start < n; start++) {
    if (seen[start]) continue;
    seen[start] = 1;
    const stack = [start];
    const members = [];
    while (stack.length > 0) {
      const u = stack.pop();
      members.push(nodeIds[u]);
      const outgoing = adj[u];
      for (let i = 0; i < outgoing.length; i++) {
        const v = outgoing[i];
        if (!seen[v]) {
          seen[v] = 1;
          stack.push(v);
        }
      }
      const incoming = radj[u];
      for (let i = 0; i < incoming.length; i++) {
        const v = incoming[i];
        if (!seen[v]) {
          seen[v] = 1;
          stack.push(v);
        }
      }
    }
    members.sort((a, b) => a - b);
    components.push({
      size: members.length,
      minNodeId: members[0],
      members,
    });
  }

  return sortComponents(components);
}

/**
 * Strongly connected components via iterative Kosaraju.
 *
 * @param {any} graph
 * @returns {Array<{size:number,minNodeId:number,members:number[]}>}
 */
export function findStronglyConnectedComponents(graph) {
  const { nodeIds, adj, radj } = buildIndex(graph);
  const n = nodeIds.length;
  if (n === 0) {
    return [];
  }

  // First pass: finishing order on the original graph.
  const visited = new Uint8Array(n);
  const finishOrder = [];
  const stackNodes = [];
  const stackNext = [];

  for (let start = 0; start < n; start++) {
    if (visited[start]) continue;
    visited[start] = 1;
    stackNodes.push(start);
    stackNext.push(0);

    while (stackNodes.length > 0) {
      const u = stackNodes[stackNodes.length - 1];
      const nextIdx = stackNext[stackNext.length - 1];
      if (nextIdx < adj[u].length) {
        const v = adj[u][nextIdx];
        stackNext[stackNext.length - 1] = nextIdx + 1;
        if (!visited[v]) {
          visited[v] = 1;
          stackNodes.push(v);
          stackNext.push(0);
        }
      } else {
        stackNodes.pop();
        stackNext.pop();
        finishOrder.push(u);
      }
    }
  }

  // Second pass: DFS on the reversed graph in reverse finishing order.
  const componentOf = new Int32Array(n);
  componentOf.fill(-1);
  const components = [];

  for (let k = finishOrder.length - 1; k >= 0; k--) {
    const root = finishOrder[k];
    if (componentOf[root] !== -1) continue;

    const componentId = components.length;
    componentOf[root] = componentId;
    const stack = [root];
    const members = [];

    while (stack.length > 0) {
      const u = stack.pop();
      members.push(nodeIds[u]);
      for (let i = 0; i < radj[u].length; i++) {
        const v = radj[u][i];
        if (componentOf[v] === -1) {
          componentOf[v] = componentId;
          stack.push(v);
        }
      }
    }

    members.sort((a, b) => a - b);
    components.push({
      size: members.length,
      minNodeId: members[0],
      members,
    });
  }

  return sortComponents(components);
}

/**
 * Summarize connectivity for graph_validation.json.
 *
 * @param {any} graph
 */
export function analyzeConnectivity(graph) {
  const indexed = buildIndex(graph);
  const nodeCount = indexed.nodeIds.length;
  const edgeCount = indexed.edgeCount;
  const danglingEdges = indexed.danglingEdges;

  const weak = findWeakComponents(graph);
  const strong = findStronglyConnectedComponents(graph);

  const largestWcc = weak[0] || null;
  const largestScc = strong[0] || null;
  const wccCount = weak.length;
  const sccCount = strong.length;
  const largestWccSize = largestWcc ? largestWcc.size : 0;
  const largestSccSize = largestScc ? largestScc.size : 0;
  const largestWccPercent =
    nodeCount > 0 ? roundTo((largestWccSize / nodeCount) * 100, 3) : 0;
  const largestSccPercent =
    nodeCount > 0 ? roundTo((largestSccSize / nodeCount) * 100, 3) : 0;

  const islands = weak.slice(1, 21).map((component) => ({
    size: component.size,
    minNodeId: component.minNodeId,
    sampleNodeIds: component.members.slice(0, 5),
  }));

  const warnings = [];
  if (nodeCount === 0) {
    warnings.push('Graph has no nodes.');
  } else if (wccCount > 1) {
    warnings.push(
      `Disconnected graph: ${wccCount - 1} island component(s) outside the largest weak component ` +
        `(${largestWccSize}/${nodeCount} nodes, ${largestWccPercent}%).`,
    );
  }
  if (danglingEdges > 0) {
    warnings.push(
      `${danglingEdges} edge(s) reference missing nodes and were ignored during connectivity analysis.`,
    );
  }

  return {
    nodeCount,
    edgeCount,
    wccCount,
    sccCount,
    largestWccSize,
    largestWccPercent,
    largestWccNodeId: largestWcc ? largestWcc.minNodeId : null,
    largestSccSize,
    largestSccPercent,
    largestSccNodeId: largestScc ? largestScc.minNodeId : null,
    wccTopSizes: weak.slice(0, 3).map((component) => component.size),
    sccTopSizes: strong.slice(0, 3).map((component) => component.size),
    islandCount: Math.max(0, wccCount - 1),
    islandNodeCount: nodeCount - largestWccSize,
    largestIslandSize: weak.length > 1 ? weak[1].size : 0,
    islands,
    danglingEdges,
    warnings,
  };
}

/**
 * Return a copy of the graph restricted to the largest weak component.
 * Ties are broken by the smallest node id in the component.
 *
 * Does not mutate the input graph.
 *
 * @param {any} graph
 */
export function keepLargestComponent(graph) {
  const weak = findWeakComponents(graph);
  const totalNodes = weak.reduce((sum, component) => sum + component.size, 0);
  const rawEdges = graph && Array.isArray(graph.edges) ? graph.edges : [];
  const totalEdges = rawEdges.length;

  const largest = weak[0] || null;
  const keepIds = largest ? new Set(largest.members) : new Set();
  const sourceNodes =
    graph && graph.nodes && typeof graph.nodes === 'object' ? graph.nodes : {};

  const nodes = {};
  if (largest) {
    for (const id of largest.members) {
      const node = sourceNodes[String(id)];
      if (node) {
        nodes[id] = node;
      }
    }
  }

  const edges = rawEdges.filter(
    (edge) => edge && keepIds.has(edge.from) && keepIds.has(edge.to),
  );

  const filter = {
    applied: true,
    keptNodes: Object.keys(nodes).length,
    removedNodes: totalNodes - Object.keys(nodes).length,
    keptEdges: edges.length,
    removedEdges: totalEdges - edges.length,
    largestWccSize: largest ? largest.size : 0,
    largestWccNodeId: largest ? largest.minNodeId : null,
  };

  const baseMeta =
    graph && graph.meta && typeof graph.meta === 'object' ? graph.meta : {};
  const nextGraph = {
    ...(graph && typeof graph === 'object' ? graph : {}),
    meta: {
      ...baseMeta,
      componentFilter: filter,
    },
    nodes,
    edges,
  };

  return { graph: nextGraph, filter };
}
