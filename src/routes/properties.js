/**
 * Property search API routes.
 * Endpoints:
 *   GET  /api/properties/search/radius  — Radius-based geo search
 *   GET  /api/properties/search/bbox    — Bounding box geo search
 *   POST /api/properties/:id/update     — Update property + invalidate cache
 */
const express = require('express');
const searchService = require('../services/searchService');
const dbService = require('../services/dbService');
const cacheService = require('../services/cacheService');

const router = express.Router();

/**
 * GET /api/properties/search/radius
 * Search properties within a radius from a center point.
 *
 * Query params:
 *   lat        (float, required) — Center latitude
 *   lon        (float, required) — Center longitude
 *   radius_km  (int, required)   — Search radius in km
 *   size       (int, optional)   — Max results (default: 20)
 */
router.get('/search/radius', async (req, res) => {
  try {
    const { lat, lon, radius_km, size } = req.query;

    if (!lat || !lon || !radius_km) {
      return res.status(400).json({
        error: 'Missing required parameters: lat, lon, radius_km',
      });
    }

    const latF = parseFloat(lat);
    const lonF = parseFloat(lon);
    const radiusKm = parseInt(radius_km, 10);
    const maxSize = parseInt(size, 10) || 20;

    if (isNaN(latF) || isNaN(lonF) || isNaN(radiusKm) || isNaN(maxSize)) {
      return res.status(400).json({ error: 'Invalid parameter values' });
    }

    if (maxSize <= 0 || maxSize > 1000) {
      return res.status(400).json({ error: 'size must be between 1 and 1000' });
    }

    if (latF < -90 || latF > 90 || lonF < -180 || lonF > 180) {
      return res.status(400).json({ error: 'Coordinates out of range' });
    }

    if (radiusKm <= 0 || radiusKm > 40075) {
      return res.status(400).json({ error: 'radius_km must be between 1 and 40075' });
    }

    const results = await searchService.searchByRadius(latF, lonF, radiusKm, maxSize);

    return res.json({
      total: results.total,
      hits: results.hits,
    });
  } catch (err) {
    console.error('[API] Radius search error:', err.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/properties/search/bbox
 * Search properties within a rectangular bounding box.
 *
 * Query params:
 *   top_left_lat      (float, required)
 *   top_left_lon      (float, required)
 *   bottom_right_lat  (float, required)
 *   bottom_right_lon  (float, required)
 *   size              (int, optional) — Max results (default: 20)
 */
router.get('/search/bbox', async (req, res) => {
  try {
    const { top_left_lat, top_left_lon, bottom_right_lat, bottom_right_lon, size } = req.query;

    if (!top_left_lat || !top_left_lon || !bottom_right_lat || !bottom_right_lon) {
      return res.status(400).json({
        error: 'Missing required parameters: top_left_lat, top_left_lon, bottom_right_lat, bottom_right_lon',
      });
    }

    const tlLat = parseFloat(top_left_lat);
    const tlLon = parseFloat(top_left_lon);
    const brLat = parseFloat(bottom_right_lat);
    const brLon = parseFloat(bottom_right_lon);
    const maxSize = parseInt(size, 10) || 20;

    if ([tlLat, tlLon, brLat, brLon, maxSize].some(isNaN)) {
      return res.status(400).json({ error: 'Invalid parameter values' });
    }

    if (maxSize <= 0 || maxSize > 1000) {
      return res.status(400).json({ error: 'size must be between 1 and 1000' });
    }

    if (
      tlLat < -90 || tlLat > 90 ||
      brLat < -90 || brLat > 90 ||
      tlLon < -180 || tlLon > 180 ||
      brLon < -180 || brLon > 180
    ) {
      return res.status(400).json({ error: 'Coordinates out of range' });
    }

    if (tlLat < brLat) {
      return res.status(400).json({ error: 'top_left_lat must be greater than or equal to bottom_right_lat' });
    }

    const results = await searchService.searchByBBox(tlLat, tlLon, brLat, brLon, maxSize);

    return res.json({
      total: results.total,
      hits: results.hits,
    });
  } catch (err) {
    console.error('[API] BBox search error:', err.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/properties/:id/update
 * Update a property in both PostgreSQL and OpenSearch, then invalidate cache.
 *
 * Body (JSON): { price, date_of_transfer, property_type, rooms, views, saves }
 */
router.post('/:id/update', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) {
      return res.status(400).json({ error: 'Invalid property ID' });
    }

    const updates = {};
    const allowedFields = ['price', 'date_of_transfer', 'property_type', 'rooms', 'views', 'saves'];

    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        updates[field] = req.body[field];
      }
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'No valid fields to update' });
    }

    // 1. Update in PostgreSQL
    const updatedProperty = await dbService.updateProperty(id, updates);
    if (!updatedProperty) {
      return res.status(404).json({ error: 'Property not found' });
    }

    // 2. Update in OpenSearch
    await searchService.updateDocument(id, updates);

    // 3. Invalidate NGINX cache
    await cacheService.purgeAllCache();

    return res.json({
      message: 'Property updated successfully',
      property: updatedProperty,
      cache_invalidated: true,
    });
  } catch (err) {
    console.error('[API] Update error:', err.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
