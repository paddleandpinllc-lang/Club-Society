"""Regenerate a U.S. sports venue catalog from Overture Maps Places."""

import argparse
import json
import re
from pathlib import Path

import duckdb

COURT_SQL = """
    SELECT id, names.primary, addresses, (bbox.ymin + bbox.ymax) / 2 AS lat,
           (bbox.xmin + bbox.xmax) / 2 AS lon, websites, phones
    FROM read_parquet(?)
    WHERE (
        taxonomy.primary = 'pickleball_court'
        OR (
            names.primary ILIKE '%pickleball%'
            AND regexp_matches(coalesce(taxonomy.primary, ''), 'sport|tennis|court|recreation|gym|fitness|park|social_club')
            AND NOT regexp_matches(coalesce(taxonomy.primary, ''), 'shop|store|retail|goods|coach|instructor|league|association|parking|dog_park')
        )
    )
    AND coalesce(operating_status, 'open') = 'open'
    AND bbox.ymin BETWEEN 18 AND 72
    AND (bbox.xmin BETWEEN -180 AND -65 OR bbox.xmin BETWEEN 172 AND 180)
    AND list_contains(list_transform(addresses, lambda address: address.country), 'US')
    AND trim(names.primary) <> ''
    ORDER BY id
"""

GOLF_SQL = """
    SELECT id, names.primary, addresses, (bbox.ymin + bbox.ymax) / 2 AS lat,
           (bbox.xmin + bbox.xmax) / 2 AS lon, websites, phones
    FROM read_parquet(?)
    WHERE taxonomy.primary IN ('golf_course', 'golf_club', 'country_club')
    AND coalesce(operating_status, 'open') = 'open'
    AND bbox.ymin BETWEEN 18 AND 72
    AND (bbox.xmin BETWEEN -180 AND -65 OR bbox.xmin BETWEEN 172 AND 180)
    AND list_contains(list_transform(addresses, lambda address: address.country), 'US')
    AND trim(names.primary) <> ''
    ORDER BY id
"""


def format_address(record):
    street = (record["freeform"] or "").strip()
    city = (record["locality"] or "").strip()
    state = (record["region"] or "").removeprefix("US-")
    postcode = (record["postcode"] or "").strip()
    if not city or not re.search(r"\d", street) or not re.search(r"[a-zA-Z]", street):
        return None
    area = " ".join(part for part in (state, postcode) if part)
    if re.search(r"\b" + re.escape(city) + r"\b", street, re.IGNORECASE) and "," in street:
        return street
    return ", ".join(part for part in (street, city, area) if part)


def is_golf_course(name):
    # Some source features are offices, stores or indoor facilities even
    # though their category maps to golf. Require a course-like venue name.
    venue = r"\b(golf\s*(course|links|club|resort|park|& country club|and country club)|country\s*club|club de golf|golf at)\b"
    excluded = r"\b(mini(?:ature)? golf|disc golf|driving range|simulators?|indoor|academy|shop|repair|retail|events|association|vacations|historic neighborhood)\b"
    return re.search(venue, name, re.IGNORECASE) and not re.search(excluded, name, re.IGNORECASE)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("release")
    parser.add_argument("--golf", action="store_true", help="Generate the golf course catalog")
    args = parser.parse_args()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}\.\d+", args.release):
        parser.error("Expected an Overture release such as 2026-11-18.0")
    source = (
        "s3://overturemaps-us-west-2/release/"
        f"{args.release}/theme=places/type=place/*.parquet"
    )
    with duckdb.connect() as db:
        db.execute("INSTALL httpfs; LOAD httpfs; SET s3_region = 'us-west-2'; SET threads = 8;")
        rows = db.execute(GOLF_SQL if args.golf else COURT_SQL, [source]).fetchall()
    catalog = []
    for court_id, name, addresses, lat, lon, websites, phones in rows:
        if args.golf and not is_golf_course(name):
            continue
        if not args.golf and re.search(r"\b(academy|association|organization|shop|lessons|coaching|supply|online)\b", name, re.IGNORECASE):
            continue
        for record in addresses:
            if record["country"] != "US":
                continue
            address = format_address(record)
            if address:
                catalog.append({
                    "id": court_id, "name": name.strip(), "address": address,
                    "city": record["locality"].strip(), "lat": round(lat, 6), "lon": round(lon, 6),
                    "website": (websites or [""])[0], "phone": (phones or [""])[0],
                })
                break
    if not catalog:
        raise SystemExit("No U.S. venues with usable addresses were found.")
    filename = "golf-courses-us.mjs" if args.golf else "pickleball-courts-us.mjs"
    output = Path(__file__).resolve().parents[1] / "lib" / filename
    write_catalog(output, args.release, catalog)
    print(f"{len(catalog):,} addressed venues out of {len(rows):,} U.S. listings")


def write_catalog(output, release, catalog):
    records = ",\n".join(json.dumps(court, ensure_ascii=True, separators=(",", ":")) for court in catalog)
    output.write_text(
        f'export default {{"release":"{release}","courts":[\n{records}\n]}};\n', encoding="utf-8"
    )


if __name__ == "__main__":
    main()
