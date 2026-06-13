/**
 * NGINX cache invalidation service.
 * Clears the NGINX proxy cache by removing cache files from the shared volume.
 */
const fs = require('fs').promises;
const path = require('path');
const config = require('../config');

const CACHE_DIR = config.cache.dir;

/**
 * Purge the entire NGINX proxy cache asynchronously.
 * This removes all cached responses, forcing NGINX to fetch fresh data.
 * The cache directory is mounted as a shared Docker volume.
 */
async function purgeAllCache() {
  try {
    if (await exists(CACHE_DIR)) {
      const entries = await fs.readdir(CACHE_DIR);
      await Promise.all(
        entries.map(async (entry) => {
          const fullPath = path.join(CACHE_DIR, entry);
          try {
            const stat = await fs.stat(fullPath);
            if (stat.isDirectory()) {
              await fs.rm(fullPath, { recursive: true, force: true });
            } else {
              await fs.unlink(fullPath);
            }
          } catch (err) {
            // Ignore if file was already deleted by another process
            if (err.code !== 'ENOENT') throw err;
          }
        })
      );
      console.log('[Cache] NGINX cache purged successfully');
      return true;
    }
    console.log('[Cache] Cache directory does not exist:', CACHE_DIR);
    return false;
  } catch (err) {
    console.error('[Cache] Error purging cache:', err.message);
    return false;
  }
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  purgeAllCache,
};
