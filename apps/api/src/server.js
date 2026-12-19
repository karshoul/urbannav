/**
 * UrbanNav+ API entry point.
 *
 * Loads graph + flood/construction datasets once into memory, then starts the
 * Express server. Reads only; never writes into data/raw/.
 */

import { createApp } from './app.js';
import { loadRuntime } from './runtime.js';

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error(`Invalid PORT: ${process.env.PORT}`);
}

const startedAt = performance.now();
const runtime = await loadRuntime();
const loadMs = Math.round(performance.now() - startedAt);
const app = createApp(runtime);

const server = app.listen(port, () => {
  const address = server.address();
  const actualPort =
    address && typeof address === 'object' ? address.port : port;
  console.log(
    `[api] UrbanNav+ API listening on http://localhost:${actualPort} ` +
      `(nodes=${runtime.router.nodeCount}, edges=${runtime.graph.edges.length}, ` +
      `scenarios=${runtime.scenarioIds.join(',')}, load=${loadMs} ms)`,
  );
});

function shutdown(signal) {
  console.log(`[api] Received ${signal}, shutting down...`);
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
