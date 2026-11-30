const healthService = require('../services/healthService');
const { aiQueue } = require('../services/aiQueue');

/**
 * Health Controller
 * Handles the HTTP request/response for the health check endpoint.
 */
const getHealthStatus = async (req, res, next) => {
  try {
    const dbStatus = await healthService.checkDatabaseStatus();
    const memoryRssMB = Math.round(process.memoryUsage().rss / (1024 * 1024));

    if (dbStatus.connected) {
      return res.status(200).json({
        success: true,
        status: 'healthy',
        server: 'online',
        database: 'connected',
        uptime: Math.floor(process.uptime()),
        memoryRssMB,
        aiQueue: aiQueue.getStats(),
        timestamp: new Date().toISOString(),
      });
    }

    return res.status(503).json({
      success: false,
      status: 'degraded',
      server: 'online',
      database: 'disconnected',
      uptime: Math.floor(process.uptime()),
      error: dbStatus.error,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getHealthStatus,
};
