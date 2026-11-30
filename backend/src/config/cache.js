const NodeCache = require('node-cache');

/**
 * Shared in-memory cache for read-heavy per-user metadata (categories, streaks, preferences, AI insights).
 * Short TTLs + explicit invalidation on writes prevent stale UI while cutting PostgreSQL load.
 */
const appCache = new NodeCache({
  stdTTL: 60,
  checkperiod: 30,
  useClones: false,
});

function getCached(key) {
  return appCache.get(key);
}

function setCached(key, value, ttlSeconds = 60) {
  appCache.set(key, value, ttlSeconds);
}

function deleteCached(key) {
  appCache.del(key);
}

function invalidateByPrefix(prefix) {
  const keys = appCache.keys().filter((k) => k.startsWith(prefix));
  if (keys.length > 0) {
    appCache.del(keys);
  }
}

function invalidateUserTaskCaches(userId) {
  deleteCached(`taskstats:u:${userId}`);
  deleteCached(`gamification:u:${userId}`);
  invalidateByPrefix(`ai:prioritize:u:${userId}`);
}

module.exports = {
  appCache,
  getCached,
  setCached,
  deleteCached,
  invalidateByPrefix,
  invalidateUserTaskCaches,
};
