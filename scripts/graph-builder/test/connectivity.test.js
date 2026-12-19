import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import {
  DEFAULT_GRAPH_FILENAME,
  DEFAULT_OSM_DIR,
} from '../src/constants.js';
import {
  analyzeConnectivity,
  findStronglyConnectedComponents,
  findWeakComponents,
  keepLargestComponent,
} from '../src/connectivity.js';
import { buildValidationReport, validateGraph } from '../src/validate.js';
import { assertValidGraph, buildTestGraph, makeExtract } from './helpers.js';

function mixedExtract() {
  return makeExtract({
    nodes: {
      // Main weak component: 1 <-> 2, 2 -> 3 (one-way)
      1: [10.0, 105.75],
      2: [10.001, 105.75],
      3: [10.002, 105.75],
      // Island component: 4 <-> 5
      4: [10.1, 105.75],
      5: [10.101, 105.75],
    },
    ways: [
      { id: 300, refs: [1, 2], tags: { highway: 'residential' } },
      {
        id: 301,
        refs: [2, 3],
        tags: { highway: 'residential', oneway: 'yes' },
      },
      { id: 302, refs: [4, 5], tags: { highway: 'residential' } },
    ],
  });
}

test('analyzeConnectivity reports WCC, SCC and islands deterministically', () => {
  const { graph } = buildTestGraph(mixedExtract());
  assertValidGraph(graph);

  const wcc = findWeakComponents(graph);
  assert.deepEqual(
    wcc.map((component) => ({ size: component.size, minNodeId: component.minNodeId })),
    [
      { size: 3, minNodeId: 1 },
      { size: 2, minNodeId: 4 },
    ],
  );

  const scc = findStronglyConnectedComponents(graph);
  assert.deepEqual(
    scc.map((component) => ({
      size: component.size,
      minNodeId: component.minNodeId,
      members: component.members,
    })),
    [
      { size: 2, minNodeId: 1, members: [1, 2] },
      { size: 2, minNodeId: 4, members: [4, 5] },
      { size: 1, minNodeId: 3, members: [3] },
    ],
  );

  const analysis = analyzeConnectivity(graph);
  assert.deepEqual(analysis, analyzeConnectivity(graph));
  assert.equal(analysis.nodeCount, 5);
  assert.equal(analysis.edgeCount, 5); // 1<->2 (2), 2->3 (1), 4<->5 (2)
  assert.equal(analysis.wccCount, 2);
  assert.equal(analysis.sccCount, 3);
  assert.equal(analysis.largestWccSize, 3);
  assert.equal(analysis.largestWccNodeId, 1);
  assert.equal(analysis.largestWccPercent, 60);
  assert.deepEqual(analysis.wccTopSizes, [3, 2]);
  assert.equal(analysis.largestSccSize, 2);
  assert.equal(analysis.largestSccNodeId, 1);
  assert.deepEqual(analysis.sccTopSizes, [2, 2, 1]);
  assert.equal(analysis.islandCount, 1);
  assert.equal(analysis.islandNodeCount, 2);
  assert.equal(analysis.largestIslandSize, 2);
  assert.deepEqual(analysis.islands, [
    { size: 2, minNodeId: 4, sampleNodeIds: [4, 5] },
  ]);
  assert.ok(
    analysis.warnings.some((warning) => warning.includes('Disconnected graph')),
  );
});

test('iterative SCC handles a long directed chain without stack overflow', () => {
  const nodeCount = 3000;
  const nodes = {};
  for (let i = 1; i <= nodeCount; i++) {
    nodes[i] = { id: i, lat: 10, lon: 105.75 };
  }
  const edges = [];
  for (let i = 1; i < nodeCount; i++) {
    edges.push({
      id: `e:${i}`,
      from: i,
      to: i + 1,
    });
  }
  const chain = { nodes, edges };

  const analysis = analyzeConnectivity(chain);
  assert.equal(analysis.wccCount, 1);
  assert.equal(analysis.sccCount, nodeCount);
  assert.equal(analysis.largestWccSize, nodeCount);
  assert.equal(analysis.largestSccSize, 1);
  assert.deepEqual(analysis.sccTopSizes, [1, 1, 1]);
  assert.equal(analysis.islandCount, 0);
  assert.deepEqual(analysis.warnings, []);

  const scc = findStronglyConnectedComponents(chain);
  assert.equal(scc.length, nodeCount);
  assert.equal(scc[0].size, 1);
  assert.equal(scc[0].minNodeId, 1);
  assert.equal(scc[scc.length - 1].minNodeId, nodeCount);
});

test('keepLargestComponent drops islands without mutating the input', () => {
  const { graph } = buildTestGraph(mixedExtract());
  const originalNodeKeys = Object.keys(graph.nodes);
  const originalEdgeCount = graph.edges.length;

  const { graph: filtered, filter } = keepLargestComponent(graph);
  assert.deepEqual(filter, {
    applied: true,
    keptNodes: 3,
    removedNodes: 2,
    keptEdges: 3,
    removedEdges: 2,
    largestWccSize: 3,
    largestWccNodeId: 1,
  });

  assert.deepEqual(Object.keys(filtered.nodes), ['1', '2', '3']);
  assert.equal(filtered.edges.length, 3);
  assert.ok(filtered.edges.every((edge) => edge.from <= 3 && edge.to <= 3));
  assert.deepEqual(filtered.meta.componentFilter, filter);
  assertValidGraph(filtered);

  const analysis = analyzeConnectivity(filtered);
  assert.equal(analysis.wccCount, 1);
  assert.equal(analysis.largestWccSize, 3);
  assert.equal(analysis.islandCount, 0);
  assert.deepEqual(analysis.warnings, []);

  // Input graph untouched.
  assert.deepEqual(Object.keys(graph.nodes), originalNodeKeys);
  assert.equal(graph.edges.length, originalEdgeCount);
  assert.equal(graph.meta.componentFilter, undefined);
});

test('keepLargestComponent breaks equal-size ties by smallest node id', () => {
  const graph = {
    meta: { schemaVersion: 1 },
    nodes: {
      10: { id: 10, lat: 10, lon: 105.75 },
      20: { id: 20, lat: 10.1, lon: 105.75 },
    },
    edges: [],
  };
  const { graph: filtered, filter } = keepLargestComponent(graph);
  assert.deepEqual(Object.keys(filtered.nodes), ['10']);
  assert.equal(filter.removedNodes, 1);
  assert.equal(filter.largestWccNodeId, 10);
});

test('buildGraph supports keepLargestComponent and records componentFilter', () => {
  const result = buildTestGraph(mixedExtract(), { keepLargestComponent: true });
  assertValidGraph(result.graph);
  assert.equal(result.stats.nodes, 3);
  assert.equal(result.stats.edges, 3);
  assert.equal(result.stats.componentFilter.applied, true);
  assert.equal(result.stats.componentFilter.removedNodes, 2);
  assert.equal(result.stats.componentFilter.removedEdges, 2);
  assert.deepEqual(result.graph.meta.componentFilter, result.stats.componentFilter);
  assert.equal(analyzeConnectivity(result.graph).wccCount, 1);
});

test('buildValidationReport includes connectivity and warnings', () => {
  const { graph } = buildTestGraph(mixedExtract());
  const graphPath = path.join(DEFAULT_OSM_DIR, DEFAULT_GRAPH_FILENAME);
  const report = buildValidationReport(graph, { graphPath });
  assert.equal(report.ok, true);
  assert.equal(report.errorCount, 0);
  assert.equal(report.graphFile, 'data/osm/cantho_graph.json');
  assert.equal(report.summary.nodes, 5);
  assert.equal(report.summary.edges, 5);
  assert.equal(report.summary.wccCount, 2);
  assert.equal(report.summary.sccCount, 3);
  assert.equal(report.summary.largestWccSize, 3);
  assert.equal(report.summary.largestSccSize, 2);
  assert.equal(report.summary.islandCount, 1);
  assert.equal(report.summary.islandNodeCount, 2);
  assert.equal(report.componentFilter.applied, false);
  assert.ok(
    report.warnings.some((warning) => warning.includes('Disconnected graph')),
  );
});

test('validateGraph summary counts oneway and construction edges', () => {
  const { graph } = buildTestGraph(mixedExtract());
  const validation = validateGraph(graph);
  assert.equal(validation.ok, true);
  assert.equal(validation.summary.onewayEdges, 1);
  assert.equal(validation.summary.bidirectionalEdges, 4);
  assert.equal(validation.summary.constructionEdges, 0);
});
