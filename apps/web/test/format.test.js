import test from 'node:test';
import assert from 'node:assert/strict';

import {
  deltaTone,
  formatDistance,
  formatDuration,
  formatSignedCost,
  formatSignedDistance,
  formatSignedDuration,
} from '../src/format.js';

test('formatDistance hiển thị mét/km và dấu gạch cho giá trị thiếu', () => {
  assert.equal(formatDistance(450.4), '450 m');
  assert.equal(formatDistance(1456.78), '1.46 km');
  assert.equal(formatDistance(null), '—');
  assert.equal(formatDistance(Number.NaN), '—');
});

test('formatDuration hiển thị giây/phút/giờ', () => {
  assert.equal(formatDuration(35.6), '35.6 s');
  assert.equal(formatDuration(90), '1.5 phút (90 s)');
  assert.equal(formatDuration(3600), '1.00 giờ');
  assert.equal(formatDuration(undefined), '—');
});

test('formatSigned* thêm dấu và xử lý giá trị 0/null', () => {
  assert.equal(formatSignedDistance(1500), '+1.50 km');
  assert.equal(formatSignedDistance(-80.4), '−80 m');
  assert.equal(formatSignedDistance(null), '—');
  assert.equal(formatSignedDuration(35.6), '+35.6 s');
  assert.equal(formatSignedDuration(0), '0.0 s');
  assert.match(formatSignedCost(12.5), /^\+12,5$/);
  assert.equal(formatSignedCost(null), '—');
});

test('deltaTone phân loại tốt hơn/xấu hơn/không đổi', () => {
  assert.equal(deltaTone(10), 'delta-worse');
  assert.equal(deltaTone(-10), 'delta-better');
  assert.equal(deltaTone(0), 'delta-same');
  assert.equal(deltaTone(null), 'delta-neutral');
});
