import { API_DEFAULT_BASE_URL } from './constants.js';

function normalizeBaseUrl(raw) {
  const value =
    typeof raw === 'string' && raw.trim().length > 0
      ? raw.trim()
      : API_DEFAULT_BASE_URL;
  return value.replace(/\/+$/, '');
}

const env = import.meta.env ?? {};

export const API_BASE_URL = normalizeBaseUrl(env.VITE_API_BASE_URL);

export class ApiError extends Error {
  constructor(message, { status = 0, details = [] } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = Array.isArray(details) ? details : [];
  }
}

async function requestJson(path, options = {}) {
  const url = `${API_BASE_URL}${path}`;
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new ApiError(
      `Không kết nối được API tại ${API_BASE_URL}. Hãy kiểm tra apps/api đã chạy (npm start) và cấu hình VITE_API_BASE_URL.`,
      { status: 0 },
    );
  }

  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!response.ok) {
    const details = Array.isArray(data?.details) ? data.details : [];
    const message =
      data?.message || data?.error || `API trả về lỗi HTTP ${response.status}`;
    throw new ApiError(message, { status: response.status, details });
  }

  if (data === null) {
    throw new ApiError(`API trả về phản hồi không hợp lệ (${url}).`, {
      status: response.status,
    });
  }

  return data;
}

export function fetchHealth() {
  return requestJson('/api/health');
}

export function fetchOverlays() {
  return requestJson('/api/overlays');
}

export function compareRoutes(payload) {
  return requestJson('/api/route/compare', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}
