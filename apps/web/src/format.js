export function formatDistance(meters) {
  if (typeof meters !== 'number' || !Number.isFinite(meters)) return '—';
  if (Math.abs(meters) >= 1000) return `${(meters / 1000).toFixed(2)} km`;
  return `${Math.round(meters)} m`;
}

export function formatDuration(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return '—';
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  if (seconds < 3600) {
    return `${(seconds / 60).toFixed(1)} phút (${Math.round(seconds)} s)`;
  }
  return `${(seconds / 3600).toFixed(2)} giờ`;
}

export function formatCost(cost) {
  if (typeof cost !== 'number' || !Number.isFinite(cost)) return '—';
  return new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(cost);
}

export function formatInteger(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('vi-VN').format(value);
}

function formatSigned(value, formatter) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (Math.abs(value) < 0.0005) return formatter(0);
  const sign = value > 0 ? '+' : '−';
  return `${sign}${formatter(Math.abs(value))}`;
}

export function formatSignedDistance(deltaM) {
  return formatSigned(deltaM, formatDistance);
}

export function formatSignedDuration(deltaS) {
  return formatSigned(deltaS, formatDuration);
}

export function formatSignedCost(deltaCost) {
  return formatSigned(deltaCost, formatCost);
}

/**
 * CSS helper: chi phí/quãng đường/thời gian tăng so với nền khô là xấu hơn.
 */
export function deltaTone(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'delta-neutral';
  if (Math.abs(value) < 0.0005) return 'delta-same';
  return value > 0 ? 'delta-worse' : 'delta-better';
}

export function formatCoordinate(lat, lon) {
  if (
    typeof lat !== 'number' ||
    !Number.isFinite(lat) ||
    typeof lon !== 'number' ||
    !Number.isFinite(lon)
  ) {
    return '—';
  }
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
}
