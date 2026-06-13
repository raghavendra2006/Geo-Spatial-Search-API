/**
 * k6 Load Test — Geo-Spatial Search API
 *
 * Benchmarks the search endpoints through the NGINX reverse proxy.
 * Tests both radius and bounding box searches with realistic workloads.
 *
 * Usage:
 *   k6 run tests/load-test.js
 *   k6 run tests/load-test.js --env BASE_URL=http://localhost:80
 *
 * Environment Variables:
 *   BASE_URL — Target URL (default: http://localhost)
 */

import http from "k6/http";
import { check, sleep } from "k6";
import { Rate, Trend } from "k6/metrics";

// ─── Custom Metrics ──────────────────────────────────────────
const cacheHitRate = new Rate("cache_hit_rate");
const searchLatency = new Trend("search_latency", true);

// ─── Test Configuration ──────────────────────────────────────
export const options = {
  stages: [
    { duration: "10s", target: 5 },   // Ramp up to 5 VUs
    { duration: "40s", target: 15 },   // Hold at 15 VUs
    { duration: "10s", target: 0 },    // Ramp down
  ],
  thresholds: {
    http_req_duration: ["p(95)<500"],   // P95 latency < 500ms
    http_req_failed: ["rate<0.05"],     // < 5% error rate
    cache_hit_rate: ["rate>0.4"],       // > 40% cache hit ratio
  },
};

const BASE_URL = __ENV.BASE_URL || "http://localhost";

// ─── Search Coordinates (California locations) ───────────────
// Using a mix of repeated and unique queries to test caching
const RADIUS_QUERIES = [
  { lat: 37.7749, lon: -122.4194, radius_km: 20 },  // San Francisco
  { lat: 34.0522, lon: -118.2437, radius_km: 25 },  // Los Angeles
  { lat: 36.7783, lon: -119.4179, radius_km: 30 },  // Fresno area
  { lat: 37.3382, lon: -121.8863, radius_km: 15 },  // San Jose
  { lat: 38.5816, lon: -121.4944, radius_km: 20 },  // Sacramento
  { lat: 33.4484, lon: -112.074, radius_km: 10 },   // Outside CA (few hits)
  { lat: 37.7749, lon: -122.4194, radius_km: 20 },  // SF (repeat for cache hit)
  { lat: 34.0522, lon: -118.2437, radius_km: 25 },  // LA (repeat for cache hit)
];

const BBOX_QUERIES = [
  { tl_lat: 38.0, tl_lon: -123.0, br_lat: 37.5, br_lon: -122.0 },  // SF Bay Area
  { tl_lat: 34.5, tl_lon: -118.8, br_lat: 33.8, br_lon: -117.8 },  // LA Metro
  { tl_lat: 37.0, tl_lon: -120.0, br_lat: 36.5, br_lon: -119.0 },  // Central Valley
  { tl_lat: 38.0, tl_lon: -123.0, br_lat: 37.5, br_lon: -122.0 },  // SF (repeat)
  { tl_lat: 34.5, tl_lon: -118.8, br_lat: 33.8, br_lon: -117.8 },  // LA (repeat)
];

// ─── Test Scenarios ──────────────────────────────────────────
export default function () {
  const iteration = __ITER;

  // Alternate between radius and bbox searches
  if (iteration % 3 !== 2) {
    // Radius search (2 out of 3 iterations)
    const query = RADIUS_QUERIES[iteration % RADIUS_QUERIES.length];
    const url = `${BASE_URL}/api/properties/search/radius?lat=${query.lat}&lon=${query.lon}&radius_km=${query.radius_km}&size=20`;

    const res = http.get(url, {
      tags: { type: "radius_search" },
    });

    // Record cache status
    const cacheStatus = res.headers["X-Cache-Status"] || res.headers["x-cache-status"];
    cacheHitRate.add(cacheStatus === "HIT");
    searchLatency.add(res.timings.duration);

    check(res, {
      "radius: status 200": (r) => r.status === 200,
      "radius: has hits": (r) => {
        try {
          const body = JSON.parse(r.body);
          return body.hits && body.hits.length > 0;
        } catch {
          return false;
        }
      },
      "radius: has ranking explanation": (r) => {
        try {
          const body = JSON.parse(r.body);
          return body.hits[0]._ranking_explanation !== undefined;
        } catch {
          return false;
        }
      },
      "radius: has cache header": (r) => cacheStatus !== undefined,
    });
  } else {
    // Bounding box search (1 out of 3 iterations)
    const query = BBOX_QUERIES[iteration % BBOX_QUERIES.length];
    const url = `${BASE_URL}/api/properties/search/bbox?top_left_lat=${query.tl_lat}&top_left_lon=${query.tl_lon}&bottom_right_lat=${query.br_lat}&bottom_right_lon=${query.br_lon}&size=20`;

    const res = http.get(url, {
      tags: { type: "bbox_search" },
    });

    const cacheStatus = res.headers["X-Cache-Status"] || res.headers["x-cache-status"];
    cacheHitRate.add(cacheStatus === "HIT");
    searchLatency.add(res.timings.duration);

    check(res, {
      "bbox: status 200": (r) => r.status === 200,
      "bbox: has hits": (r) => {
        try {
          const body = JSON.parse(r.body);
          return body.hits && body.hits.length > 0;
        } catch {
          return false;
        }
      },
      "bbox: has cache header": (r) => cacheStatus !== undefined,
    });
  }

  // Small sleep to simulate realistic user behavior
  sleep(0.5 + Math.random() * 1.5);
}

// ─── Summary Handler ─────────────────────────────────────────
export function handleSummary(data) {
  const p95 = data.metrics.http_req_duration.values["p(95)"];
  const rps = data.metrics.http_reqs.values.rate;
  const cacheHit = data.metrics.cache_hit_rate
    ? (data.metrics.cache_hit_rate.values.rate * 100).toFixed(1)
    : "N/A";

  const summary = `
╔══════════════════════════════════════════════════════╗
║        GEO-SPATIAL SEARCH API — Load Test Results    ║
╠══════════════════════════════════════════════════════╣
║  P95 Latency:     ${String(p95.toFixed(2) + "ms").padEnd(20)}             ║
║  Requests/sec:    ${String(rps.toFixed(2)).padEnd(20)}             ║
║  Cache Hit Rate:  ${String(cacheHit + "%").padEnd(20)}             ║
╚══════════════════════════════════════════════════════╝
  `;

  console.log(summary);

  return {
    stdout: summary,
  };
}
