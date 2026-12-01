# U.S. pickleball court and golf course data

`pickleball-courts-us.mjs` and `golf-courses-us.mjs` are extracts of [Overture Maps Places](https://docs.overturemaps.org/guides/places/). Club Society selects U.S. pickleball venues and golf courses with usable street addresses and reformats the records for radius search. See the `release` field for the source version. Course websites provide additional access, booking, and rate details where verified.

See [Overture's complete contributors and license notices](https://docs.overturemaps.org/attribution/#places), including the [CDLA Permissive 2.0 agreement](https://cdla.dev/permissive-2-0/) and [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).

Contains Foursquare data. Copyright 2024 Foursquare Labs, Inc. All rights reserved. Distributed under the [Apache License, Version 2.0](https://www.apache.org/licenses/LICENSE-2.0). See the [Foursquare OS Places NOTICE](https://opensource.foursquare.com/places-notice-txt/) for its full text.

To refresh, run `python tools/refresh-pickleball-courts.py <overture-release>` from the project directory with DuckDB installed. Add `--golf` to refresh the golf course catalog. Review the resulting changes and sample ZIP codes before deploying.

`pickleball-courts-osm.json` contains independently sourced © OpenStreetMap contributors data under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). It contains sport-tagged features with name, street address, and coordinates. The derived extract is [available to download](/pickleball-courts-osm.json). Regenerate it with `node tools/refresh-pickleball-osm.mjs`.
