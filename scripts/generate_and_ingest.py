#!/usr/bin/env python3
"""
generate_and_ingest.py — Data Generation & Ingestion Pipeline

Loads the California Housing dataset, generates synthetic property records
to reach 200,000+ total, and ingests into both PostgreSQL/PostGIS and OpenSearch.

Usage:
    python generate_and_ingest.py

Environment Variables:
    POSTGRES_HOST, POSTGRES_PORT, POSTGRES_USER, POSTGRES_PASSWORD, POSTGRES_DB
    OPENSEARCH_URL
    SEED_RECORD_COUNT (default: 200000)
"""

import os
import sys
import time
import random
import logging
from datetime import datetime, timedelta

import numpy as np
import psycopg2
from psycopg2.extras import execute_values
from opensearchpy import OpenSearch, helpers

# ─── Configuration ─────────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
log = logging.getLogger(__name__)

PG_HOST = os.getenv("POSTGRES_HOST", "db")
PG_PORT = int(os.getenv("POSTGRES_PORT", "5432"))
PG_USER = os.getenv("POSTGRES_USER", "geosearch")
PG_PASS = os.getenv("POSTGRES_PASSWORD", "changeme_password")
PG_DB = os.getenv("POSTGRES_DB", "properties_db")
OS_URL = os.getenv("OPENSEARCH_URL", "http://opensearch:9200")
TARGET_COUNT = int(os.getenv("SEED_RECORD_COUNT", "200000"))

PROPERTY_TYPES = ["Detached", "Semi-Detached", "Terraced", "Flat", "Condo", "Townhouse", "Bungalow"]

# California bounding box for synthetic data
CA_LAT_MIN, CA_LAT_MAX = 32.5, 42.0
CA_LON_MIN, CA_LON_MAX = -124.5, -114.0

# ─── Wait for services ────────────────────────────────────────
def wait_for_postgres(max_retries=30, delay=5):
    """Wait for PostgreSQL to become available."""
    for attempt in range(1, max_retries + 1):
        try:
            conn = psycopg2.connect(
                host=PG_HOST, port=PG_PORT,
                user=PG_USER, password=PG_PASS,
                dbname=PG_DB,
            )
            conn.close()
            log.info("PostgreSQL is ready.")
            return
        except psycopg2.OperationalError:
            log.info(f"Waiting for PostgreSQL... ({attempt}/{max_retries})")
            time.sleep(delay)
    log.error("PostgreSQL did not become available in time.")
    sys.exit(1)


def wait_for_opensearch(max_retries=30, delay=5):
    """Wait for OpenSearch to become available."""
    os_client = OpenSearch(
        hosts=[OS_URL],
        use_ssl=False,
        verify_certs=False,
        ssl_show_warn=False,
    )
    for attempt in range(1, max_retries + 1):
        try:
            health = os_client.cluster.health()
            if health.get("status") in ("green", "yellow"):
                log.info(f"OpenSearch is ready (status: {health['status']}).")
                return os_client
        except Exception:
            pass
        log.info(f"Waiting for OpenSearch... ({attempt}/{max_retries})")
        time.sleep(delay)
    log.error("OpenSearch did not become available in time.")
    sys.exit(1)


# ─── Load California Housing Dataset ──────────────────────────
def load_california_housing():
    """Load the California Housing dataset from scikit-learn."""
    from sklearn.datasets import fetch_california_housing

    log.info("Loading California Housing dataset from scikit-learn...")
    housing = fetch_california_housing(as_frame=True)
    df = housing.frame

    records = []
    base_date = datetime(2020, 1, 1)

    for idx, row in df.iterrows():
        # median_house_value is in $100k units in the dataset, convert to actual price
        price = int(row["MedHouseVal"] * 100000)
        lat = round(float(row["Latitude"]), 6)
        lon = round(float(row["Longitude"]), 6)
        age = int(row["HouseAge"])
        rooms = max(1, int(row["AveRooms"]))

        # Generate a random date based on age (older houses listed earlier)
        days_offset = random.randint(0, 1800)
        date_of_transfer = base_date + timedelta(days=days_offset)

        # Simulated engagement
        views = random.randint(5, 500)
        saves = random.randint(0, int(views * 0.3))

        prop_type = random.choice(PROPERTY_TYPES)

        records.append({
            "price": price,
            "date_of_transfer": date_of_transfer.strftime("%Y-%m-%d"),
            "property_type": prop_type,
            "rooms": min(rooms, 20),
            "lat": lat,
            "lon": lon,
            "views": views,
            "saves": saves,
        })

    log.info(f"Loaded {len(records)} records from California Housing dataset.")
    return records


# ─── Generate Synthetic Data ──────────────────────────────────
def generate_synthetic_records(existing_records, target_count):
    """
    Generate synthetic property records using realistic distributions.
    - Prices: log-normal distribution
    - Locations: Gaussian clusters around existing centroids
    - Dates: uniform random within 2020–2025
    - Engagement: Poisson distribution
    """
    needed = target_count - len(existing_records)
    if needed <= 0:
        return existing_records

    log.info(f"Generating {needed} synthetic records...")
    np.random.seed(42)

    # Extract centroids from real data for geographic clustering
    real_lats = np.array([r["lat"] for r in existing_records])
    real_lons = np.array([r["lon"] for r in existing_records])
    real_prices = np.array([r["price"] for r in existing_records])

    # Generate prices using log-normal distribution centered on real data
    price_mean = np.log(real_prices.mean())
    price_std = np.log(real_prices.std()) * 0.3
    synth_prices = np.random.lognormal(mean=price_mean, sigma=0.5, size=needed)
    synth_prices = np.clip(synth_prices, 50000, 5000000).astype(int)

    # Generate locations by adding Gaussian jitter to random real centroids
    centroid_indices = np.random.randint(0, len(real_lats), size=needed)
    synth_lats = real_lats[centroid_indices] + np.random.normal(0, 0.15, size=needed)
    synth_lons = real_lons[centroid_indices] + np.random.normal(0, 0.15, size=needed)
    synth_lats = np.clip(synth_lats, CA_LAT_MIN, CA_LAT_MAX).round(6)
    synth_lons = np.clip(synth_lons, CA_LON_MIN, CA_LON_MAX).round(6)

    # Generate dates uniformly between 2020-01-01 and 2025-12-31
    base_date = datetime(2020, 1, 1)
    max_days = (datetime(2025, 12, 31) - base_date).days
    synth_days = np.random.randint(0, max_days, size=needed)

    # Engagement: Poisson-distributed views, saves as fraction of views
    synth_views = np.random.poisson(lam=80, size=needed)
    synth_views = np.clip(synth_views, 1, 2000)
    synth_saves = (synth_views * np.random.uniform(0.05, 0.3, size=needed)).astype(int)

    # Rooms: normal distribution centered around 5
    synth_rooms = np.random.normal(5, 2, size=needed).astype(int)
    synth_rooms = np.clip(synth_rooms, 1, 20)

    synthetic = []
    for i in range(needed):
        date_of_transfer = base_date + timedelta(days=int(synth_days[i]))
        synthetic.append({
            "price": int(synth_prices[i]),
            "date_of_transfer": date_of_transfer.strftime("%Y-%m-%d"),
            "property_type": random.choice(PROPERTY_TYPES),
            "rooms": int(synth_rooms[i]),
            "lat": float(synth_lats[i]),
            "lon": float(synth_lons[i]),
            "views": int(synth_views[i]),
            "saves": int(synth_saves[i]),
        })

    log.info(f"Generated {len(synthetic)} synthetic records.")
    return existing_records + synthetic


# ─── PostgreSQL Ingestion ─────────────────────────────────────
def create_postgres_schema(conn):
    """Create the properties table with PostGIS GEOMETRY column and GIST index."""
    with conn.cursor() as cur:
        cur.execute("CREATE EXTENSION IF NOT EXISTS postgis;")

        cur.execute("""
            DROP TABLE IF EXISTS properties CASCADE;
            CREATE TABLE properties (
                id              SERIAL PRIMARY KEY,
                price           INTEGER NOT NULL,
                date_of_transfer DATE NOT NULL,
                property_type   VARCHAR(50) NOT NULL,
                rooms           INTEGER NOT NULL DEFAULT 1,
                location        GEOMETRY(Point, 4326) NOT NULL,
                views           INTEGER NOT NULL DEFAULT 0,
                saves           INTEGER NOT NULL DEFAULT 0
            );
        """)

        # Create the GIST spatial index on the location column
        cur.execute("""
            CREATE INDEX idx_properties_location_gist
            ON properties USING GIST (location);
        """)

        # Additional indexes for common queries
        cur.execute("CREATE INDEX idx_properties_price ON properties (price);")
        cur.execute("CREATE INDEX idx_properties_date ON properties (date_of_transfer);")

        conn.commit()
        log.info("PostgreSQL schema created with GIST spatial index.")


def ingest_into_postgres(conn, records, batch_size=5000):
    """Bulk insert records into PostgreSQL using execute_values for speed."""
    log.info(f"Ingesting {len(records)} records into PostgreSQL...")

    with conn.cursor() as cur:
        for i in range(0, len(records), batch_size):
            batch = records[i : i + batch_size]
            values = [
                (
                    r["price"],
                    r["date_of_transfer"],
                    r["property_type"],
                    r["rooms"],
                    r["lon"],
                    r["lat"],
                    r["views"],
                    r["saves"],
                )
                for r in batch
            ]

            execute_values(
                cur,
                """
                INSERT INTO properties (price, date_of_transfer, property_type, rooms, location, views, saves)
                VALUES %s
                """,
                values,
                template="(%s, %s, %s, %s, ST_SetSRID(ST_MakePoint(%s, %s), 4326), %s, %s)",
                page_size=batch_size,
            )
            conn.commit()

            done = min(i + batch_size, len(records))
            if done % 50000 == 0 or done == len(records):
                log.info(f"  PostgreSQL: {done}/{len(records)} records inserted")

    # Verify count
    with conn.cursor() as cur:
        cur.execute("SELECT COUNT(*) FROM properties;")
        count = cur.fetchone()[0]
        log.info(f"PostgreSQL ingestion complete. Total records: {count}")
        return count


# ─── OpenSearch Ingestion ─────────────────────────────────────
def create_opensearch_index(os_client, index_name="properties"):
    """Create the OpenSearch index with geo_point mapping."""
    if os_client.indices.exists(index=index_name):
        log.info(f"Deleting existing OpenSearch index '{index_name}'...")
        os_client.indices.delete(index=index_name)

    mapping = {
        "settings": {
            "number_of_shards": 2,
            "number_of_replicas": 0,
            "refresh_interval": "-1",  # Disable refresh during bulk indexing
        },
        "mappings": {
            "properties": {
                "id": {"type": "integer"},
                "price": {"type": "integer"},
                "date_of_transfer": {"type": "date", "format": "yyyy-MM-dd"},
                "property_type": {"type": "keyword"},
                "rooms": {"type": "integer"},
                "location": {"type": "geo_point"},
                "views": {"type": "integer"},
                "saves": {"type": "integer"},
            }
        },
    }

    os_client.indices.create(index=index_name, body=mapping)
    log.info(f"OpenSearch index '{index_name}' created with geo_point mapping.")


def ingest_into_opensearch(os_client, records, index_name="properties", batch_size=5000):
    """Bulk index records into OpenSearch."""
    log.info(f"Ingesting {len(records)} records into OpenSearch...")

    total_indexed = 0
    for i in range(0, len(records), batch_size):
        batch = records[i : i + batch_size]
        actions = []
        for j, r in enumerate(batch):
            doc_id = i + j + 1  # 1-indexed to match PostgreSQL serial IDs
            actions.append({
                "_index": index_name,
                "_id": str(doc_id),
                "_source": {
                    "id": doc_id,
                    "price": r["price"],
                    "date_of_transfer": r["date_of_transfer"],
                    "property_type": r["property_type"],
                    "rooms": r["rooms"],
                    "location": {"lat": r["lat"], "lon": r["lon"]},
                    "views": r["views"],
                    "saves": r["saves"],
                },
            })

        success, errors = helpers.bulk(os_client, actions, raise_on_error=False)
        total_indexed += success

        done = min(i + batch_size, len(records))
        if done % 50000 == 0 or done == len(records):
            log.info(f"  OpenSearch: {done}/{len(records)} records indexed")

        if errors:
            log.warning(f"  OpenSearch bulk errors in batch: {len(errors)}")

    # Re-enable refresh and force a refresh
    os_client.indices.put_settings(
        index=index_name,
        body={"settings": {"refresh_interval": "1s"}},
    )
    os_client.indices.refresh(index=index_name)

    # Verify count
    count_resp = os_client.count(index=index_name)
    count = count_resp["count"]
    log.info(f"OpenSearch ingestion complete. Total documents: {count}")
    return count


# ─── Main Pipeline ────────────────────────────────────────────
def main():
    log.info("=" * 60)
    log.info("  GEO-SPATIAL SEARCH API — Data Ingestion Pipeline")
    log.info("=" * 60)
    log.info(f"Target record count: {TARGET_COUNT}")

    # 1. Wait for services
    wait_for_postgres()
    os_client = wait_for_opensearch()

    # 2. Load source dataset
    real_records = load_california_housing()

    # 3. Generate synthetic data to reach target count
    all_records = generate_synthetic_records(real_records, TARGET_COUNT)
    log.info(f"Total records prepared: {len(all_records)}")

    # 4. Connect to PostgreSQL
    conn = psycopg2.connect(
        host=PG_HOST, port=PG_PORT,
        user=PG_USER, password=PG_PASS,
        dbname=PG_DB,
    )
    conn.autocommit = False

    # 5. Create schemas and ingest
    start_time = time.time()

    create_postgres_schema(conn)
    pg_count = ingest_into_postgres(conn, all_records)

    create_opensearch_index(os_client)
    os_count = ingest_into_opensearch(os_client, all_records)

    elapsed = time.time() - start_time

    # 6. Summary
    log.info("=" * 60)
    log.info("  INGESTION COMPLETE")
    log.info(f"  PostgreSQL records:     {pg_count}")
    log.info(f"  OpenSearch documents:   {os_count}")
    log.info(f"  Time elapsed:           {elapsed:.1f}s")
    log.info("=" * 60)

    conn.close()

    if pg_count < TARGET_COUNT or os_count < TARGET_COUNT:
        log.error(f"FAILED: Did not reach target of {TARGET_COUNT} records!")
        sys.exit(1)

    log.info("Data ingestion pipeline completed successfully.")


if __name__ == "__main__":
    main()
