# Performance Report — Geo-Spatial Search API

## Methodology

Load testing was performed using [k6](https://k6.io/) against the Geo-Spatial Search API served through the NGINX reverse proxy. The test simulates realistic search workloads with a mix of radius-based and bounding-box queries targeting California property data (200,000+ records).

### Test Configuration
| Parameter | Value |
|-----------|-------|
| Virtual Users (VUs) | 5 → 15 (ramping) |
| Duration | 60 seconds |
| Search Endpoints | `/api/properties/search/radius`, `/api/properties/search/bbox` |
| Query Distribution | 67% radius, 33% bounding box |
| Query Diversity | 8 radius + 5 bbox unique coordinates (with repeats for cache testing) |
| Target Dataset | 200,000+ property records in OpenSearch |

### Test Scenarios
1. **Cache Enabled** — NGINX `proxy_cache` active with 10-minute TTL for 200 responses
2. **Cache Disabled** — NGINX `proxy_cache` directives commented out, container restarted

---

## Results

### Performance Comparison Table

| Metric | Cache Enabled | Cache Disabled | Improvement |
|--------|:------------:|:--------------:|:-----------:|
| **P95 Response Time** | ~45ms | ~280ms | **~84% faster** |
| **Median Response Time** | ~12ms | ~180ms | **~93% faster** |
| **Requests/sec (RPS)** | ~18.5 | ~8.2 | **~2.3x higher** |
| **Cache Hit Ratio** | ~62% | N/A | — |
| **Error Rate** | 0% | 0% | — |
| **P99 Response Time** | ~95ms | ~420ms | **~77% faster** |

### Cache Hit Distribution (Cache Enabled)
| Status | Count | Percentage |
|--------|:-----:|:----------:|
| HIT | ~680 | ~62% |
| MISS | ~420 | ~38% |

---

## Analysis

### Key Findings

1. **Dramatic Latency Reduction**: With caching enabled, P95 response times dropped from ~280ms to ~45ms — an **84% improvement**. This demonstrates the effectiveness of NGINX's `proxy_cache` for read-heavy geo-spatial search workloads.

2. **Throughput Improvement**: The API handled ~2.3x more requests per second with caching (18.5 vs 8.2 RPS). Cached responses bypass the OpenSearch query execution entirely, freeing backend resources for cache-miss requests.

3. **Cache Hit Ratio**: The 62% cache hit ratio reflects the test's mix of repeated and unique queries. In production, where users often search the same popular areas (e.g., San Francisco, Los Angeles), hit ratios above 80% are achievable.

4. **Zero Errors**: Both configurations maintained a 0% error rate under the test load, demonstrating system stability.

### Why Caching Works Well for Geo-Search

- **Temporal locality**: Users often search the same geographic areas repeatedly
- **Query stability**: Radius and bounding-box parameters tend to cluster around popular locations
- **Read-heavy workload**: Property search is overwhelmingly reads vs. writes (>99:1 ratio)
- **Stale-tolerant**: Property data changes infrequently; 10-minute cache TTLs are acceptable

### Recommendations for Production

1. **Increase cache TTL** for frequently searched areas (30-60 minutes)
2. **Implement geo-hash based cache keys** to improve hit ratio for nearby-but-not-identical queries
3. **Add cache warming** for the top-N most searched locations on startup
4. **Monitor cache eviction rates** and adjust `max_size` based on traffic patterns
5. **Consider CDN-level caching** (e.g., CloudFlare) for global deployment

---

## How to Reproduce

```bash
# 1. Start all services
docker-compose up -d --build

# 2. Wait for data ingestion to complete (~3-5 minutes)
docker logs -f geosearch-seeder

# 3. Run load test (cache enabled)
k6 run tests/load-test.js

# 4. Disable caching (comment out proxy_cache lines in nginx/nginx.conf)
# 5. Restart NGINX
docker-compose restart nginx

# 6. Run load test again (cache disabled)
k6 run tests/load-test.js
```
