/**
 * Shared test helpers: small deterministic extracts, graph builders, directed
 * path lookup and validation assertions.
 */

import assert from 'node:assert/strict';
import { DEFAULT_BBOX } from '../src/constants.js';
import { buildGraph } from '../src/build-graph.js';
import { validateGraph } from '../src/validate.js';

export const FIXED_GENERATED_AT = '2026-01-01T00:00:00.000Z';

export function makeExtract({
  nodes,
  ways,
  meta = {},
}) {
  return {
    meta: {
      schemaVersion: 1,
      sourceFile: 'test/fixture.osm.pbf',
      bbox: { ...DEFAULT_BBOX },
      ...meta,
    },
    nodes,
    ways,
  };
}

export function buildTestGraph(extract, options = {}) {
  return buildGraph(extract, {
    generatedAt: FIXED_GENERATED_AT,
    statsRef: 'data/osm/graph_stats.json',
    ...options,
  });
}

export function assertValidGraph(graph) {
  const result = validateGraph(graph);
  assert.equal(
    result.ok,
    true,
    `Graph should be valid, got errors:\n${result.errors.join('\n')}`,
  );
  return result;
}

export function edgesBetween(graph, from, to) {
  return graph.edges.filter((edge) => edge.from === from && edge.to === to);
}

/**
 * Directed BFS path for structural one-way assertions (routing proper lives
 * in M4). Returns `{ nodes, edges }` or null.
 *
 * @param {any} graph
 * @param {number} start
 * @param {number} target
 */
export function findDirectedPath(graph, start, target) {
  const adjacency = new Map();
  for (const edge of graph.edges) {
    if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
    adjacency.get(edge.from).push(edge);
  }
  const queue = [start];
  const visited = new Set([start]);
  const parentEdge = new Map();

  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    if (current === target) break;
    const outgoing = adjacency.get(current) || [];
    for (const edge of outgoing) {
      if (visited.has(edge.to)) continue;
      visited.add(edge.to);
      parentEdge.set(edge.to, edge);
      queue.push(edge.to);
    }
  }

  if (!visited.has(target)) {
    return null;
  }

  const edges = [];
  const nodes = [target];
  let cursor = target;
  while (cursor !== start) {
    const edge = parentEdge.get(cursor);
    if (!edge) return null;
    edges.push(edge);
    nodes.push(edge.from);
    cursor = edge.from;
  }
  edges.reverse();
  nodes.reverse();
  return { nodes, edges };
}
