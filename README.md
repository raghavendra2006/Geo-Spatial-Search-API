# Geo-Spatial Search API

A high-performance geo-spatial search API for property listings, built with **OpenSearch**, **PostGIS**, and **NGINX** — fully containerized with Docker Compose.

![Architecture](https://img.shields.io/badge/Architecture-Microservices-blue)
![OpenSearch](https://img.shields.io/badge/Search-OpenSearch%202.11-orange)
![PostGIS](https://img.shields.io/badge/Database-PostGIS%203.4-green)
![NGINX](https://img.shields.io/badge/Proxy-NGINX%201.25-darkgreen)
![Docker](https://img.shields.io/badge/Containerized-Docker%20Compose-2496ED)

---

## Architecture

```
┌─────────────┐     ┌──────────────────────────────────────────────────┐
│   Client    │────▶│  NGINX (:80)                                     │
│  (Browser/  │     │  ├─ Rate Limiting (60 req/min per IP)            │
│   k6/curl)  │     │  ├─ Response Caching (10min TTL)                 │
│             │◀────│  └─ X-Cache-Status / X-RateLimit-* headers       │
└─────────────┘     └──────────────┬───────────────────────────────────┘
                                   │ proxy_pass
                    ┌──────────────▼───────────────────────────────────┐
                    │  Backend API — Node.js/Express (:3000)           │
                    │  ├─ GET  /api/properties/search/radius           │
                    │  ├─ GET  /api/properties/search/bbox             │
                    │  ├─ POST /api/properties/{id}/update             │
                    │  └─ Custom ranking (function_score + script)     │
                    └──────┬────────────────────────┬──────────────────┘
                           │                        │
              ┌────────────▼─────────┐  ┌───────────▼──────────────┐
              │  OpenSearch (:9200)   │  │  PostgreSQL/PostGIS      │
              │  ├─ geo_point index   │  │  ├─ GEOMETRY column      │
              │  ├─ function_score    │  │  ├─ GIST spatial index   │
              │  └─ 200K+ documents   │  │  └─ Source of truth      │
              └──────────────────────┘  └──────────────────────────┘
```

## Features

- **Radius Search** — Find properties within N km of a point
- **Bounding Box Search** — Find properties in a rectangular area
- **Custom Ranking** — Weighted scoring: price + recency + distance + engagement
- **Ranking Explanations** — Every result includes score breakdown
- **NGINX Caching** — Sub-50ms P95 for cached responses
- **Rate Limiting** — 60 req/min per IP with proper 429 responses
- **Cache Invalidation** — Automatic purge on property updates
- **200K+ Records** — California housing data with synthetic expansion

---

## Quick Start

### Prerequisites
- [Docker](https://docs.docker.com/get-docker/) and [Docker Compose](https://docs.docker.com/compose/install/)
- (Optional) [k6](https://k6.io/docs/get-started/installation/) for load testing

### Setup & Run

```bash
# 1. Clone the repository
git clone <repository-url>
cd Geo-Spatial-Search-API

# 2. Create environment file
cp .env.example .env

# 3. Build and start all services
docker-compose up -d --build

# 4. Wait for data ingestion (watch logs)
docker logs -f geosearch-seeder

# 5. Verify services are healthy
docker-compose ps
```

The data seeder will automatically:
- Load 20,640 records from the California Housing dataset
- Generate ~179,360 synthetic records (200K total)
- Ingest all records into both PostgreSQL and OpenSearch

**Typical startup time**: 3–5 minutes (depending on hardware)

---

## API Documentation

### Base URL
```
http://localhost     (via NGINX, port 80)
http://localhost:3000 (direct to backend)
```

### Health Check
```bash
curl http://localhost/health
```

### Stats
```bash
curl http://localhost/api/stats
# Response: { "postgresql_records": 200000, "opensearch_documents": 200000 }
```

### Radius Search
Search properties within a radius from a center point.

```bash
curl "http://localhost/api/properties/search/radius?lat=37.7749&lon=-122.4194&radius_km=20&size=10"
```

**Parameters:**
| Name | Type | Required | Description |
|------|------|----------|-------------|
| `lat` | float | ✅ | Center latitude (-90 to 90) |
| `lon` | float | ✅ | Center longitude (-180 to 180) |
| `radius_km` | int | ✅ | Search radius in kilometers |
| `size` | int | ❌ | Max results (default: 20) |

### Bounding Box Search
Search properties within a rectangular area.

```bash
curl "http://localhost/api/properties/search/bbox?top_left_lat=38.0&top_left_lon=-123.0&bottom_right_lat=37.5&bottom_right_lon=-122.0&size=10"
```

**Parameters:**
| Name | Type | Required | Description |
|------|------|----------|-------------|
| `top_left_lat` | float | ✅ | Top-left corner latitude |
| `top_left_lon` | float | ✅ | Top-left corner longitude |
| `bottom_right_lat` | float | ✅ | Bottom-right corner latitude |
| `bottom_right_lon` | float | ✅ | Bottom-right corner longitude |
| `size` | int | ❌ | Max results (default: 20) |

### Update Property (Cache Invalidation)
Update a property and invalidate the cache.

```bash
curl -X POST http://localhost/api/properties/1/update \
  -H "Content-Type: application/json" \
  -d '{"price": 250000}'
```

### Response Format
All search endpoints return:
```json
{
  "total": 1542,
  "hits": [
    {
      "id": 12345,
      "price": 350000,
      "date_of_transfer": "2024-06-15",
      "property_type": "Detached",
      "rooms": 4,
      "views": 127,
      "saves": 23,
      "location": { "lat": 37.7749, "lon": -122.4194 },
      "_score": 0.7234,
      "_ranking_explanation": {
        "total_score": 0.7234,
        "price_score": 0.4512,
        "recency_score": 0.8901,
        "geo_distance_score": 0.9123,
        "engagement_score": 0.6543,
        "distance_km": 2.34,
        "weights": {
          "price": 0.30,
          "recency": 0.25,
          "geo_distance": 0.30,
          "engagement": 0.15
        }
      }
    }
  ]
}
```

### Custom Ranking Formula

```
score = (0.30 × price_score) + (0.25 × recency_score) + (0.30 × geo_distance_score) + (0.15 × engagement_score)
```

| Factor | Formula | Range | Description |
|--------|---------|-------|-------------|
| Price | `1 / (1 + log1p(price/100k))` | 0–1 | Lower price → higher score |
| Recency | `exp(-0.001 × days_old)` | 0–1 | Newer listing → higher score |
| Geo-distance | `1 / (1 + distance_km)` | 0–1 | Closer → higher score |
| Engagement | `1 - 1/(1 + log1p(views))` | 0–1 | More views → higher score |

---

## NGINX Features

### Caching
- **TTL**: 10 minutes for 200 responses
- **Cache Key**: `$scheme$request_method$host$request_uri`
- **Header**: `X-Cache-Status` (HIT/MISS/BYPASS/EXPIRED)
- **Stale serving**: On upstream errors (500–504)

### Rate Limiting
- **Rate**: 60 requests/minute per IP
- **Burst**: 10 requests (nodelay)
- **Headers**: `X-RateLimit-Limit`, `X-RateLimit-Remaining`
- **Exceeded**: HTTP 429 with JSON error body

---

## Load Testing

```bash
# Install k6 (if not already installed)
# Windows: choco install k6
# macOS: brew install k6
# Linux: see https://k6.io/docs/get-started/installation/

# Run with cache enabled (default)
k6 run tests/load-test.js

# Disable cache for comparison:
# 1. Comment out proxy_cache lines in nginx/nginx.conf
# 2. Restart NGINX: docker-compose restart nginx
# 3. Run again: k6 run tests/load-test.js
```

Results are documented in [`reports/performance.md`](reports/performance.md).

---

## Configuration

All configuration is via environment variables. See [`.env.example`](.env.example) for the complete list.

| Variable | Default | Description |
|----------|---------|-------------|
| `POSTGRES_USER` | `geosearch` | PostgreSQL username |
| `POSTGRES_PASSWORD` | `changeme_password` | PostgreSQL password |
| `POSTGRES_DB` | `properties_db` | Database name |
| `OPENSEARCH_URL` | `http://opensearch:9200` | OpenSearch connection URL |
| `APP_PORT` | `3000` | Backend API port |
| `NGINX_PORT` | `80` | NGINX proxy port |
| `SEED_RECORD_COUNT` | `200000` | Number of property records to generate |

---

## Project Structure

```
├── .env.example            # Environment variables template
├── docker-compose.yml      # Service orchestration
├── Dockerfile              # Backend API image
├── package.json            # Node.js dependencies
├── README.md               # This file
├── src/
│   ├── index.js            # Express app entry point
│   ├── config.js           # Centralized configuration
│   ├── routes/
│   │   └── properties.js   # API route handlers
│   └── services/
│       ├── searchService.js # OpenSearch queries & ranking
│       ├── dbService.js     # PostgreSQL operations
│       └── cacheService.js  # NGINX cache invalidation
├── scripts/
│   ├── Dockerfile.seeder   # Data seeder image
│   ├── generate_and_ingest.py  # Data generation & ingestion
│   ├── requirements.txt    # Python dependencies
│   └── init.sql            # PostGIS extension setup
├── nginx/
│   └── nginx.conf          # NGINX configuration
├── tests/
│   └── load-test.js        # k6 load testing script
└── reports/
    └── performance.md      # Performance comparison report
```

---

## Technology Stack

| Component | Technology | Purpose |
|-----------|-----------|---------|
| Backend API | Node.js 20 + Express | REST API service |
| Database | PostgreSQL 16 + PostGIS 3.4 | Source of truth, spatial storage |
| Search Engine | OpenSearch 2.11 | Fast geo-queries, full-text search, ranking |
| Reverse Proxy | NGINX 1.25 | Caching, rate limiting, load balancing |
| Data Pipeline | Python 3.11 | Dataset loading, synthetic generation, ingestion |
| Load Testing | k6 | Performance benchmarking |
| Containerization | Docker Compose | Service orchestration |

---

## License

MIT
