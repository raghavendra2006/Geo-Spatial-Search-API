/**
 * PostgreSQL / PostGIS database service.
 * Provides connection pooling and property CRUD operations.
 */
const { Pool } = require('pg');
const config = require('../config');

const pool = new Pool({
  host: config.postgres.host,
  port: config.postgres.port,
  user: config.postgres.user,
  password: config.postgres.password,
  database: config.postgres.database,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on('error', (err) => {
  console.error('[DB] Unexpected pool error:', err.message);
});

/**
 * Check database connectivity.
 */
async function healthCheck() {
  const client = await pool.connect();
  try {
    await client.query('SELECT 1');
    return true;
  } finally {
    client.release();
  }
}

/**
 * Get a property by ID from PostgreSQL.
 * @param {number} id - Property ID
 * @returns {object|null} Property row or null
 */
async function getPropertyById(id) {
  const result = await pool.query(
    `SELECT id, price, date_of_transfer, property_type, rooms, 
            ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lon,
            views, saves
     FROM properties WHERE id = $1`,
    [id]
  );
  return result.rows[0] || null;
}

/**
 * Update a property's fields in PostgreSQL.
 * @param {number} id - Property ID
 * @param {object} updates - Fields to update (price, etc.)
 * @returns {object|null} Updated property or null
 */
async function updateProperty(id, updates) {
  const setClauses = [];
  const values = [];
  let paramIndex = 1;

  if (updates.price !== undefined) {
    setClauses.push(`price = $${paramIndex++}`);
    values.push(updates.price);
  }
  if (updates.date_of_transfer !== undefined) {
    setClauses.push(`date_of_transfer = $${paramIndex++}`);
    values.push(updates.date_of_transfer);
  }
  if (updates.property_type !== undefined) {
    setClauses.push(`property_type = $${paramIndex++}`);
    values.push(updates.property_type);
  }
  if (updates.rooms !== undefined) {
    setClauses.push(`rooms = $${paramIndex++}`);
    values.push(updates.rooms);
  }
  if (updates.views !== undefined) {
    setClauses.push(`views = $${paramIndex++}`);
    values.push(updates.views);
  }
  if (updates.saves !== undefined) {
    setClauses.push(`saves = $${paramIndex++}`);
    values.push(updates.saves);
  }

  if (setClauses.length === 0) return null;

  values.push(id);
  const query = `
    UPDATE properties SET ${setClauses.join(', ')}
    WHERE id = $${paramIndex}
    RETURNING id, price, date_of_transfer, property_type, rooms,
              ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lon,
              views, saves
  `;

  const result = await pool.query(query, values);
  return result.rows[0] || null;
}

/**
 * Get total record count.
 */
async function getRecordCount() {
  const result = await pool.query('SELECT COUNT(*)::int AS count FROM properties');
  return result.rows[0].count;
}

module.exports = {
  pool,
  healthCheck,
  getPropertyById,
  updateProperty,
  getRecordCount,
};
