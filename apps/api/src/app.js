/**
 * Express application factory for the UrbanNav+ API.
 */

import cors from 'cors';
import express from 'express';

import {
  ValidationError,
  compareRoutes,
  route,
} from './routingService.js';

function handleValidationError(error, res) {
  if (error instanceof ValidationError || error?.statusCode === 400) {
    res.status(400).json({
      error: 'Invalid request parameters',
      message: error.message,
      details: Array.isArray(error.details) ? error.details : [error.message],
    });
    return true;
  }
  return false;
}

/**
 * @param {any} runtime returned by loadRuntime()
 */
export function createApp(runtime) {
  if (!runtime || !runtime.router) {
    throw new Error('createApp requires a runtime created by loadRuntime()');
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(cors());
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'urbannav-api',
      uptime_s: Math.round(process.uptime() * 1000) / 1000,
      nodeCount: runtime.router.nodeCount,
      edgeCount: runtime.graph.edges.length,
      arcCount: runtime.router.arcCount,
      scenarios: runtime.flood.scenarios.map((scenario) => ({
        id: scenario.id,
        name: scenario.name,
        zoneCount: scenario.zones.length,
      })),
      scenarioIds: runtime.scenarioIds,
      loadedAt: runtime.loadedAt,
    });
  });

  app.get('/api/overlays', (_req, res) => {
    res.json(runtime.overlays);
  });

  app.post('/api/route', (req, res, next) => {
    try {
      res.json(route(runtime, req.body));
    } catch (error) {
      if (!handleValidationError(error, res)) next(error);
    }
  });

  app.post('/api/route/compare', (req, res, next) => {
    try {
      res.json(compareRoutes(runtime, req.body));
    } catch (error) {
      if (!handleValidationError(error, res)) next(error);
    }
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Express error middleware (malformed JSON, payload too large, unexpected).
  app.use((error, _req, res, _next) => {
    if (
      error &&
      (error.type === 'entity.parse.failed' ||
        (error instanceof SyntaxError && error.status === 400))
    ) {
      res.status(400).json({
        error: 'Invalid JSON body',
        message: error.message,
      });
      return;
    }
    if (error && error.type === 'entity.too.large') {
      res.status(413).json({
        error: 'Request body too large',
        message: error.message,
      });
      return;
    }
    console.error('[api] Unhandled error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: error instanceof Error ? error.message : String(error),
    });
  });

  return app;
}
