/**
 * OpenSearch search service.
 * Builds geo-spatial queries with custom ranking (function_score + script_score).
 */
const { Client } = require('@opensearch-project/opensearch');
const config = require('../config');

const client = new Client({
  node: config.opensearch.url,
  ssl: { rejectUnauthorized: false },
});

const INDEX = config.opensearch.index;

/**
 * Check OpenSearch cluster health.
 */
async function healthCheck() {
  const resp = await client.cluster.health();
  return resp.body.status !== 'red';
}

/**
 * Build the custom ranking script_score source.
 * Factors: price_score, recency_score, geo_distance_score, engagement_score.
 * All scores normalized to [0, 1] range.
 */
function buildRankingScript(lat, lon, now) {
  return {
    source: `
      // --- Price Score: lower price → higher score (normalized log scale) ---
      double price = doc['price'].value;
      double price_score = 1.0 / (1.0 + Math.log1p(price / 100000.0));

      // --- Recency Score: newer → higher score (exponential decay) ---
      long now = params.now;
      long transfer = doc['date_of_transfer'].value.toInstant().toEpochMilli();
      double days_old = (now - transfer) / 86400000.0;
      double recency_score = Math.exp(-0.001 * days_old);

      // --- Geo-distance Score: closer → higher score ---
      double dist_km = doc['location'].arcDistance(params.lat, params.lon) / 1000.0;
      double geo_distance_score = 1.0 / (1.0 + dist_km);

      // --- Engagement Score: more views → higher score ---
      double views = doc.containsKey('views') && doc['views'].size() > 0 ? doc['views'].value : 0;
      double engagement_score = 1.0 - 1.0 / (1.0 + Math.log1p(views));

      // --- Weighted combination ---
      double total = 0.30 * price_score + 0.25 * recency_score + 0.30 * geo_distance_score + 0.15 * engagement_score;

      return total;
    `,
    params: { lat, lon, now },
  };
}

/**
 * Compute ranking explanation for a hit (server-side recalculation).
 * This is more reliable than trying to encode sub-scores in the _score field.
 */
function computeRankingExplanation(hit, centerLat, centerLon, now) {
  const source = hit._source;
  const price = source.price || 0;
  const dateStr = source.date_of_transfer;
  const views = source.views || 0;
  const loc = source.location;

  // Price score
  const price_score = 1.0 / (1.0 + Math.log1p(price / 100000.0));

  // Recency score
  const transfer = new Date(dateStr + 'T00:00:00Z').getTime(); // Ensure UTC parsing
  const daysOld = (now - transfer) / 86400000.0;
  const recency_score = Math.exp(-0.001 * daysOld);

  // Geo-distance score (Haversine using exact OpenSearch radius)
  const distKm = haversineDistance(centerLat, centerLon, loc.lat, loc.lon);
  const geo_distance_score = 1.0 / (1.0 + distKm);

  // Engagement score
  const engagement_score = 1.0 - 1.0 / (1.0 + Math.log1p(views));

  // Weighted total
  const total_score =
    0.30 * price_score +
    0.25 * recency_score +
    0.30 * geo_distance_score +
    0.15 * engagement_score;

  return {
    total_score: round4(total_score),
    price_score: round4(price_score),
    recency_score: round4(recency_score),
    geo_distance_score: round4(geo_distance_score),
    engagement_score: round4(engagement_score),
    distance_km: round4(distKm),
    weights: { price: 0.30, recency: 0.25, geo_distance: 0.30, engagement: 0.15 },
  };
}

/**
 * Haversine distance between two coordinates in km.
 * Uses the exact same Earth radius as OpenSearch's arcDistance for exact consistency.
 */
function haversineDistance(lat1, lon1, lat2, lon2) {
  const R = 6371.0087714; // OpenSearch earth radius constant in km
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

/**
 * Format hits from OpenSearch response with ranking explanations.
 */
function formatHits(hits, centerLat, centerLon, now) {
  return hits.map((hit) => {
    const s = hit._source;
    return {
      id: s.id,
      price: s.price,
      date_of_transfer: s.date_of_transfer,
      property_type: s.property_type,
      rooms: s.rooms,
      views: s.views,
      saves: s.saves,
      location: s.location,
      _score: hit._score,
      _ranking_explanation: computeRankingExplanation(hit, centerLat, centerLon, now),
    };
  });
}

/**
 * Search properties within a radius from a center point.
 * Uses geo_distance filter + function_score for custom ranking.
 *
 * @param {number} lat - Center latitude
 * @param {number} lon - Center longitude
 * @param {number} radiusKm - Radius in kilometers
 * @param {number} [size=20] - Max results
 * @returns {object} { total, hits }
 */
async function searchByRadius(lat, lon, radiusKm, size = 20) {
  const now = Date.now();
  const body = {
    size,
    query: {
      function_score: {
        query: {
          bool: {
            filter: [
              {
                geo_distance: {
                  distance: `${radiusKm}km`,
                  location: { lat, lon },
                },
              },
            ],
          },
        },
        script_score: {
          script: buildRankingScript(lat, lon, now),
        },
        boost_mode: 'replace',
      },
    },
    sort: [{ _score: { order: 'desc' } }],
  };

  const resp = await client.search({ index: INDEX, body });
  const total =
    typeof resp.body.hits.total === 'object'
      ? resp.body.hits.total.value
      : resp.body.hits.total;

  return {
    total,
    hits: formatHits(resp.body.hits.hits, lat, lon, now),
  };
}

/**
 * Search properties within a bounding box.
 * Uses geo_bounding_box filter + function_score for custom ranking.
 *
 * @param {number} topLeftLat
 * @param {number} topLeftLon
 * @param {number} bottomRightLat
 * @param {number} bottomRightLon
 * @param {number} [size=20] - Max results
 * @returns {object} { total, hits }
 */
async function searchByBBox(topLeftLat, topLeftLon, bottomRightLat, bottomRightLon, size = 20) {
  // Use center of bounding box for distance-based ranking
  const centerLat = (topLeftLat + bottomRightLat) / 2;
  const centerLon = (topLeftLon + bottomRightLon) / 2;
  const now = Date.now();

  const body = {
    size,
    query: {
      function_score: {
        query: {
          bool: {
            filter: [
              {
                geo_bounding_box: {
                  location: {
                    top_left: { lat: topLeftLat, lon: topLeftLon },
                    bottom_right: { lat: bottomRightLat, lon: bottomRightLon },
                  },
                },
              },
            ],
          },
        },
        script_score: {
          script: buildRankingScript(centerLat, centerLon, now),
        },
        boost_mode: 'replace',
      },
    },
    sort: [{ _score: { order: 'desc' } }],
  };

  const resp = await client.search({ index: INDEX, body });
  const total =
    typeof resp.body.hits.total === 'object'
      ? resp.body.hits.total.value
      : resp.body.hits.total;

  return {
    total,
    hits: formatHits(resp.body.hits.hits, centerLat, centerLon, now),
  };
}

/**
 * Update a document in the OpenSearch index.
 * @param {number} id - Property ID
 * @param {object} updates - Fields to update
 */
async function updateDocument(id, updates) {
  await client.update({
    index: INDEX,
    id: String(id),
    body: { doc: updates },
    refresh: 'true',
  });
}

/**
 * Get document count in the index.
 */
async function getDocumentCount() {
  const resp = await client.count({ index: INDEX });
  return resp.body.count;
}

module.exports = {
  client,
  healthCheck,
  searchByRadius,
  searchByBBox,
  updateDocument,
  getDocumentCount,
};
