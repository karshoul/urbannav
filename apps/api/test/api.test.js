import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { createApp } from '../src/app.js';
import { loadRuntime } from '../src/runtime.js';

let runtime;
let server;
let baseUrl;

before(async () => {
  runtime = await loadRuntime();
  const app = createApp(runtime);
  server = await new Promise((resolve, reject) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    instance.once('error', reject);
  });
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (!server) return;
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

async function getJson(path) {
  const response = await fetch(`${baseUrl}${path}`);
  const body = await response.json();
  return { response, body };
}

async function postJson(path, payload) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await response.json();
  return { response, body };
}

const CROSS_BINH_THUY = {
  from: [10.02, 105.745],
  to: [10.09, 105.745],
  profile: 'motorbike',
  scenario: 'dry_baseline',
  avoidConstruction: false,
};

test('GET /api/health returns status, loaded graph counts and scenarios', async () => {
  const { response, body } = await getJson('/api/health');
  assert.equal(response.status, 200);
  assert.equal(body.status, 'ok');
  assert.equal(body.nodeCount, runtime.router.nodeCount);
  assert.equal(body.edgeCount, runtime.graph.edges.length);
  assert.ok(body.nodeCount > 0);
  assert.ok(body.edgeCount > 0);
  assert.equal(body.scenarios.length, 3);
  assert.deepEqual(body.scenarioIds, [
    'dry_baseline',
    'tide_moderate',
    'tide_peak_2025',
  ]);
  assert.ok(body.scenarios.every((scenario) => scenario.id && scenario.name));
});

test('GET /api/overlays returns flood scenarios and construction events with bbox metadata', async () => {
  const { response, body } = await getJson('/api/overlays');
  assert.equal(response.status, 200);
  assert.equal(body.flood.scenarios.length, 3);
  for (const scenario of body.flood.scenarios) {
    assert.equal(typeof scenario.id, 'string');
    assert.ok(Array.isArray(scenario.bbox) && scenario.bbox.length === 4);
    assert.ok(Array.isArray(scenario.zones) && scenario.zones.length > 0);
    for (const zone of scenario.zones) {
      assert.ok(Array.isArray(zone.bbox) && zone.bbox.length === 4);
      assert.equal(typeof zone.depth_cm, 'number');
      assert.equal(typeof zone.confidence, 'number');
    }
  }
  assert.equal(body.construction.events.length, 5);
  for (const event of body.construction.events) {
    assert.equal(typeof event.id, 'string');
    assert.ok(['slowdown', 'closed'].includes(event.mode));
    assert.ok(Array.isArray(event.bbox) && event.bbox.length === 4);
    assert.equal(typeof event.matched_edge_count, 'number');
  }
});

test('POST /api/route returns a valid GeoJSON route inside Can Tho', async () => {
  const { response, body } = await postJson('/api/route', CROSS_BINH_THUY);
  assert.equal(response.status, 200);
  assert.equal(body.found, true);
  assert.equal(body.geometry.type, 'LineString');
  assert.ok(Array.isArray(body.geometry.coordinates));
  assert.ok(body.geometry.coordinates.length >= 2);
  for (const [lon, lat] of body.geometry.coordinates) {
    assert.equal(typeof lon, 'number');
    assert.equal(typeof lat, 'number');
    assert.ok(lon >= 105.68 && lon <= 105.84);
    assert.ok(lat >= 9.95 && lat <= 10.14);
  }
  assert.equal(body.geojson.type, 'Feature');
  assert.equal(body.geojson.geometry.type, 'LineString');
  assert.ok(body.distance_m > 0);
  assert.ok(body.time_s > 0);
  assert.ok(body.cost > 0);
  assert.ok(body.expandedNodes > 0);
  assert.ok(Array.isArray(body.warnings));
  assert.ok(body.snap.from.nodeId && body.snap.to.nodeId);
  assert.equal(body.profile, 'motorbike');
  assert.equal(body.scenario, 'dry_baseline');
});

test('tide_peak_2025 avoids flooded edges or blocks routes that must cross flood zones', async () => {
  const baseline = await postJson('/api/route', CROSS_BINH_THUY);
  assert.equal(baseline.response.status, 200);
  assert.equal(baseline.body.found, true);

  const peak = await postJson('/api/route', {
    ...CROSS_BINH_THUY,
    scenario: 'tide_peak_2025',
  });
  assert.equal(peak.response.status, 200);
  assert.equal(peak.body.found, true);
  assert.equal(peak.body.floodedEdges, 0);
  assert.ok(peak.body.cost > baseline.body.cost);
  assert.notDeepEqual(
    peak.body.geometry.coordinates,
    baseline.body.geometry.coordinates,
  );

  // A trip starting inside the Binh Thuy flood zone is passable in dry
  // baseline but blocked under tide_peak_2025 for motorbikes (55 cm > 30 cm).
  const insideZone = {
    from: [10.045, 105.74],
    to: [9.998, 105.79],
    profile: 'motorbike',
    scenario: 'dry_baseline',
    avoidConstruction: false,
  };
  const dry = await postJson('/api/route', insideZone);
  assert.equal(dry.response.status, 200);
  assert.equal(dry.body.found, true);

  const blocked = await postJson('/api/route', {
    ...insideZone,
    scenario: 'tide_peak_2025',
  });
  assert.equal(blocked.response.status, 200);
  assert.equal(blocked.body.found, false);
  assert.equal(blocked.body.geometry, null);
  assert.equal(blocked.body.reason, 'no_path');
  assert.ok(blocked.body.warnings.length > 0);
  assert.match(blocked.body.warnings[0], /Không tìm thấy tuyến đường/);
});

test('POST /api/route/compare returns baseline and selected scenario routes', async () => {
  const payload = {
    ...CROSS_BINH_THUY,
    scenario: 'tide_moderate',
  };
  const { response, body } = await postJson('/api/route/compare', payload);
  assert.equal(response.status, 200);
  assert.equal(body.baseline.scenario, 'dry_baseline');
  assert.equal(body.baseline.found, true);
  assert.equal(body.scenario.scenario, 'tide_moderate');
  assert.equal(body.scenario.found, true);
  assert.equal(body.comparison.baselineScenario, 'dry_baseline');
  assert.equal(body.comparison.selectedScenario, 'tide_moderate');
  assert.equal(body.comparison.bothFound, true);
  assert.equal(typeof body.comparison.costDelta, 'number');
  assert.ok(body.comparison.costDelta > 0);
  assert.ok(Number.isFinite(body.comparison.distanceDeltaM));
});

test('invalid or missing parameters return HTTP 400 with details', async () => {
  const cases = [
    ['missing body fields', {}],
    ['missing to', { ...CROSS_BINH_THUY, to: undefined }],
    [
      'bad from shape',
      { ...CROSS_BINH_THUY, from: [10.02, 105.745, 1] },
    ],
    [
      'non-numeric coordinate',
      { ...CROSS_BINH_THUY, from: [10.02, '105.745'] },
    ],
    ['unknown profile', { ...CROSS_BINH_THUY, profile: 'plane' }],
    ['unknown scenario', { ...CROSS_BINH_THUY, scenario: 'unknown' }],
    [
      'non-boolean avoidConstruction',
      { ...CROSS_BINH_THUY, avoidConstruction: 'yes' },
    ],
    ['shadeWeight out of range', { ...CROSS_BINH_THUY, shadeWeight: 2 }],
    ['shadeWeight wrong type', { ...CROSS_BINH_THUY, shadeWeight: '0.5' }],
  ];

  for (const [label, payload] of cases) {
    const { response, body } = await postJson('/api/route', payload);
    assert.equal(response.status, 400, label);
    assert.ok(body.error, label);
    assert.ok(Array.isArray(body.details) && body.details.length > 0, label);
  }

  const compareInvalid = await postJson('/api/route/compare', {
    ...CROSS_BINH_THUY,
    scenario: 'not_a_scenario',
  });
  assert.equal(compareInvalid.response.status, 400);
  assert.ok(compareInvalid.body.details.length > 0);

  const response = await fetch(`${baseUrl}/api/route`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{not-json',
  });
  const body = await response.json();
  assert.equal(response.status, 400);
  assert.equal(body.error, 'Invalid JSON body');
});
