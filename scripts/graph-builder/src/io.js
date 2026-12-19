/**
 * Deterministic, atomic file helpers shared by graph-builder stages.
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { REPO_ROOT, RAW_DATA_DIR } from './constants.js';

let tempCounter = 0;

/**
 * @param {...string} segments
 * @returns {Promise<void>}
 */
export async function ensureDir(...segments) {
  const dir = path.resolve(...segments);
  await fs.mkdir(dir, { recursive: true });
}

/**
 * @param {string} filePath
 * @returns {Promise<any>}
 */
export async function readJson(filePath) {
  const text = await fs.readFile(filePath, 'utf8');
  return JSON.parse(text);
}

/**
 * @param {string} filePath
 * @returns {Promise<boolean>}
 */
export async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Convert a path to a stable, forward-slash path for metadata/output.
 *
 * @param {string} filePath
 * @returns {string}
 */
export function toPosixPath(filePath) {
  return filePath.split(path.sep).join('/');
}

/**
 * Store paths inside the repo relative to the repo root; keep outside paths
 * absolute. This keeps output stable regardless of the current directory.
 *
 * @param {string} filePath
 * @returns {string}
 */
export function displayPath(filePath) {
  const absolute = path.resolve(filePath);
  const relative = path.relative(REPO_ROOT, absolute);
  if (
    relative &&
    !relative.startsWith('..') &&
    !path.isAbsolute(relative)
  ) {
    return toPosixPath(relative);
  }
  return toPosixPath(absolute);
}

/**
 * True when `targetPath` is equal to or inside `parentDir`.
 *
 * @param {string} targetPath
 * @param {string} parentDir
 * @returns {boolean}
 */
export function isInsideDir(targetPath, parentDir) {
  const target = path.resolve(targetPath);
  const parent = path.resolve(parentDir);
  const relative = path.relative(parent, target);
  return (
    relative === '' ||
    (!relative.startsWith('..') && !path.isAbsolute(relative))
  );
}

/**
 * Refuse any write into data/raw (project invariant).
 *
 * @param {string} targetPath
 */
export function assertSafeOutputPath(targetPath) {
  if (isInsideDir(targetPath, RAW_DATA_DIR)) {
    throw new Error(
      `Refusing to write inside data/raw (invariant): ${targetPath}`,
    );
  }
}

/**
 * Write a file atomically: temp file in the same directory, fsync, rename,
 * and always clean up the temp file on failure.
 *
 * @param {string} filePath
 * @param {string|Uint8Array} data
 * @returns {Promise<void>}
 */
export async function writeFileAtomic(filePath, data) {
  const target = path.resolve(filePath);
  assertSafeOutputPath(target);
  const dir = path.dirname(target);
  await ensureDir(dir);

  const tempPath = path.join(
    dir,
    `.${path.basename(target)}.tmp-${process.pid}-${tempCounter++}`,
  );

  let handle;
  try {
    handle = await fs.open(tempPath, 'w');
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await moveFileAtomic(tempPath, target);
  } catch (error) {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // Ignore close errors while cleaning up.
      }
    }
    try {
      await fs.unlink(tempPath);
    } catch {
      // Temp file may not exist.
    }
    throw error;
  }
}

/**
 * Rename/move a file with a few retries for transient Windows locking errors.
 *
 * @param {string} source
 * @param {string} target
 */
export async function moveFileAtomic(source, target) {
  assertSafeOutputPath(target);
  const maxAttempts = 4;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await fs.rename(source, target);
      return;
    } catch (error) {
      const retryable =
        error &&
        (error.code === 'EPERM' ||
          error.code === 'EBUSY' ||
          error.code === 'EACCES');
      if (!retryable || attempt === maxAttempts - 1) {
        throw error;
      }
      // Windows antivirus/indexer can briefly lock a file being replaced.
      await new Promise((resolve) =>
        setTimeout(resolve, 50 * (attempt + 1)),
      );
    }
  }
}

/**
 * Serialize JSON deterministically and write atomically.
 *
 * @param {string} filePath
 * @param {any} value
 * @param {{space?: number}} [options]
 * @returns {Promise<void>}
 */
export async function writeJsonAtomic(filePath, value, options = {}) {
  const space = options.space ?? 0;
  const text = `${JSON.stringify(value, null, space)}\n`;
  await writeFileAtomic(filePath, text);
}

/**
 * SHA-256 hex digest of a JS value's JSON representation (deterministic for
 * objects built in a fixed key order).
 *
 * @param {any} value
 * @returns {string}
 */
export function hashJson(value) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(value))
    .digest('hex');
}

/**
 * Timestamp used in graph/benchmark metadata. Set SOURCE_DATE_EPOCH (seconds)
 * for byte-reproducible output; otherwise current UTC time.
 *
 * @returns {string}
 */
export function getGeneratedAt() {
  const raw = process.env.SOURCE_DATE_EPOCH;
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const millis = Number(raw.trim()) * 1000;
    if (Number.isFinite(millis)) {
      return new Date(millis).toISOString();
    }
  }
  return new Date().toISOString();
}

/**
 * @param {number} ms
 * @returns {string}
 */
export function formatDurationMs(ms) {
  if (ms < 1000) {
    return `${Math.round(ms)} ms`;
  }
  if (ms < 60000) {
    return `${(ms / 1000).toFixed(1)} s`;
  }
  const minutes = Math.floor(ms / 60000);
  const seconds = ((ms % 60000) / 1000).toFixed(1);
  return `${minutes}m ${seconds}s`;
}

/**
 * @returns {string}
 */
export function formatMemoryMb() {
  const rssMb = process.memoryUsage().rss / (1024 * 1024);
  return `${rssMb.toFixed(1)} MB`;
}

/**
 * @param {string} message
 */
export function logInfo(message) {
  console.log(`[graph-builder] ${message}`);
}

/**
 * @param {string} message
 */
export function logWarn(message) {
  console.warn(`[graph-builder] WARN: ${message}`);
}
