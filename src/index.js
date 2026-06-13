/**
 * Geo-Spatial Search API — Main Entry Point
 *
 * Express server that provides geo-spatial property search endpoints
 * backed by OpenSearch with custom ranking and PostGIS as source of truth.
 */
const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const config = require('./config');
const propertiesRouter = require('./routes/properties');
const dbService = require('./services/dbService');
const searchService = require('./services/searchService');

const app = express();

// ─── Middleware ───────────────────────────────────────────────
app.use(cors());
app.use(express.json());
app.use(morgan('combined'));

// ─── Health Check ────────────────────────────────────────────
app.get('/health', async (req, res) => {
  try {
    const dbOk = await dbService.healthCheck();
    const osOk = await searchService.healthCheck();

    const status = dbOk && osOk ? 'healthy' : 'degraded';
    const httpCode = status === 'healthy' ? 200 : 503;

    res.status(httpCode).json({
      status,
      timestamp: new Date().toISOString(),
      services: {
        postgresql: dbOk ? 'connected' : 'disconnected',
        opensearch: osOk ? 'connected' : 'disconnected',
      },
    });
  } catch (err) {
    res.status(503).json({
      status: 'unhealthy',
      error: err.message,
    });
  }
});

// ─── Stats Endpoint ──────────────────────────────────────────
app.get('/api/stats', async (req, res) => {
  try {
    const [pgCount, osCount] = await Promise.all([
      dbService.getRecordCount(),
      searchService.getDocumentCount(),
    ]);

    res.json({
      postgresql_records: pgCount,
      opensearch_documents: osCount,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── API Routes ──────────────────────────────────────────────
app.use('/api/properties', propertiesRouter);

// ─── 404 Handler ─────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// ─── Error Handler ───────────────────────────────────────────
app.use((err, req, res, next) => {
  console.error('[Server] Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// ─── Start Server ────────────────────────────────────────────
const PORT = config.app.port;

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`
╔══════════════════════════════════════════════════╗
║   Geo-Spatial Search API                         ║
║   Running on port ${PORT}                           ║
║   Environment: ${config.app.env.padEnd(18)}       ║
╚══════════════════════════════════════════════════╝
  `);
});

// Graceful shutdown
const gracefulShutdown = async (signal) => {
  console.log(`[Server] Received ${signal}. Starting graceful shutdown...`);
  
  // Stop accepting new connections
  server.close(async () => {
    console.log('[Server] HTTP server closed.');
    
    try {
      // Close database connection pool
      await dbService.pool.end();
      console.log('[DB] PostgreSQL pool closed.');
      
      console.log('[Server] Graceful shutdown complete. Exiting.');
      process.exit(0);
    } catch (err) {
      console.error('[Server] Error during graceful shutdown:', err.message);
      process.exit(1);
    }
  });

  // Force close after 10s if graceful shutdown hangs
  setTimeout(() => {
    console.error('[Server] Force shutdown after timeout.');
    process.exit(1);
  }, 10000);
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

module.exports = app;
