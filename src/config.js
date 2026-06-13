/**
 * Centralized configuration from environment variables.
 * All env vars are read here and exported as a single config object.
 */
require('dotenv').config();

module.exports = {
  app: {
    port: parseInt(process.env.APP_PORT, 10) || 3000,
    env: process.env.NODE_ENV || 'development',
  },
  postgres: {
    host: process.env.POSTGRES_HOST || 'db',
    port: parseInt(process.env.POSTGRES_PORT, 10) || 5432,
    user: process.env.POSTGRES_USER || 'geosearch',
    password: process.env.POSTGRES_PASSWORD || 'changeme_password',
    database: process.env.POSTGRES_DB || 'properties_db',
  },
  opensearch: {
    url: process.env.OPENSEARCH_URL || 'http://opensearch:9200',
    index: process.env.OPENSEARCH_INDEX || 'properties',
  },
  cache: {
    dir: process.env.NGINX_CACHE_DIR || '/var/cache/nginx',
  },
};
