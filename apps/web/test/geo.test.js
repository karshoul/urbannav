import test from 'node:test';
import assert from 'node:assert/strict';

import {
  bboxToPolygon,
  buildConstructionGeoJSON,
  buildFloodGeoJSON,
  buildRouteGeoJSON,
} from '../src/geo.js';

const overlays = {
  flood: {
    scenarios: [
      {
        id: 'dry_baseline',
        name: 'Nền khô (dry baseline)',
        zones: [
          {
            id: 'dry-zone',
            name: 'Vùng khô',
            bbox: [105.7, 10.0, 105.8, 10.1],
            depth_cm: 0,
            matched: true,
            matched_edge_count: 12,
          },
        ],
      },
      {
        id: 'tide_moderate',
        name: 'Triều cường mức vừa',
        zones: [
          {
            id: 'moderate-zone',
            name: 'Vùng ngập vừa',
            bbox: [105.775, 10.02, 105.8, 10.05],
            depth_cm: 22,
            matched: true,
            matched_edge_count: 10966,
          },
          {
            id: 'invalid-zone',
            name: 'Bbox đảo chiều',
            bbox: [105.8, 10.05, 105.7, 10.02],
            depth_cm: 99,
          },
        ],
      },
    ],
  },
  construction: {
    events: [
      {
        id: 'evt-slow',
        mode: 'slowdown',
        penalty_multiplier: 1.8,
        bbox: [105.7, 10.0, 105.71, 10.01],
        matched_bbox: [105.779807, 10.0273, 105.780295, 10.0294],
        matched: true,
        matched_edge_count: 6,
        note: 'Thi công giảm tốc',
        valid_from: '2025-11-01T00:00:00Z',
        valid_to: '2026-02-28T23:59:59Z',
      },
      {
        id: 'evt-closed',
        mode: 'closed',
        penalty_multiplier: 1,
        bbox: [105.7837, 10.0384, 105.787, 10.0417],
        matched: true,
        matched_edge_count: 18,
      },
    ],
  },
};

test('bboxToPolygon tạo vòng polygon khép kín và từ chối bbox lỗi', () => {
  const ring = bboxToPolygon([105.7, 10.0, 105.8, 10.1]);
  assert.equal(ring.length, 5);
  assert.deepEqual(ring[0], [105.7, 10.0]);
  assert.deepEqual(ring[4], ring[0]);

  assert.equal(bboxToPolygon([105.8, 10.0, 105.7, 10.1]), null);
  assert.equal(bboxToPolygon([105.7, 10.0, 105.8]), null);
  assert.equal(bboxToPolygon([105.7, '10', 105.8, 10.1]), null);
  assert.equal(bboxToPolygon(null), null);
});

test('buildFloodGeoJSON chỉ lấy vùng thuộc kịch bản đang chọn và bỏ bbox lỗi', () => {
  const dry = buildFloodGeoJSON(overlays, 'dry_baseline');
  assert.equal(dry.features.length, 1);
  assert.equal(dry.features[0].properties.depth_cm, 0);

  const moderate = buildFloodGeoJSON(overlays, 'tide_moderate');
  assert.equal(moderate.features.length, 1);
  const feature = moderate.features[0];
  assert.equal(feature.id, 'moderate-zone');
  assert.equal(feature.properties.depth_cm, 22);
  assert.equal(feature.properties.scenarioId, 'tide_moderate');
  assert.equal(feature.properties.scenarioName, 'Triều cường mức vừa');
  assert.equal(feature.properties.matched_edge_count, 10966);
  assert.equal(feature.geometry.type, 'Polygon');
  assert.equal(feature.geometry.coordinates[0].length, 5);

  assert.equal(buildFloodGeoJSON(overlays, 'khong_ton_tai').features.length, 0);
  assert.equal(buildFloodGeoJSON(null, 'dry_baseline').features.length, 0);
});

test('buildConstructionGeoJSON ưu tiên matched_bbox và giữ mode/penalty', () => {
  const data = buildConstructionGeoJSON(overlays);
  assert.equal(data.features.length, 2);

  const slow = data.features[0];
  assert.equal(slow.id, 'evt-slow');
  assert.deepEqual(slow.geometry.coordinates[0][0], [105.779807, 10.0273]);
  assert.equal(slow.properties.mode, 'slowdown');
  assert.equal(slow.properties.penalty_multiplier, 1.8);
  assert.equal(slow.properties.matched_edge_count, 6);

  const closed = data.features[1];
  assert.equal(closed.properties.mode, 'closed');
  assert.deepEqual(closed.geometry.coordinates[0][0], [105.7837, 10.0384]);
  assert.equal(closed.properties.note, '');
});

test('buildRouteGeoJSON chỉ trả LineString khi route found và có geometry', () => {
  const route = {
    found: true,
    profile: 'motorbike',
    scenario: 'tide_moderate',
    distance_m: 1234.5,
    time_s: 200,
    geometry: {
      type: 'LineString',
      coordinates: [
        [105.788, 10.034],
        [105.79, 10.01],
      ],
    },
  };
  const data = buildRouteGeoJSON(route);
  assert.equal(data.features.length, 1);
  assert.equal(data.features[0].geometry.type, 'LineString');
  assert.deepEqual(data.features[0].geometry.coordinates, route.geometry.coordinates);
  assert.equal(data.features[0].properties.scenario, 'tide_moderate');

  assert.equal(buildRouteGeoJSON({ ...route, found: false }).features.length, 0);
  assert.equal(
    buildRouteGeoJSON({ ...route, geometry: { type: 'LineString', coordinates: [] } })
      .features.length,
    0,
  );
  assert.equal(buildRouteGeoJSON(null).features.length, 0);
});
