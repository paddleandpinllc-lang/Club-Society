const ATHENS_PICKLEBALL = "https://athensareapickleball.com/where-we-play/";
const ACC_PICKLEBALL = "https://www.accgov.com/2443/Adult-Sports";
const OCONEE_RECREATION_PHONE = "706-769-3965";

// Public facility listings supplement OpenStreetMap where courts lack sport tags.
// The pins mark the court area or the building where scheduled play takes place.
const LOCAL_COURTS = [
  {
    id: "herman-c-michael-park", name: "Herman C. Michael Park", city: "Bishop",
    address: "1051 Elder Road, Bishop, GA 30621", lat: 33.8644, lon: -83.4811,
    surface: "Indoor / outdoor", courts: "2 outdoor and 3 indoor courts",
    phone: OCONEE_RECREATION_PHONE, website: "https://www.oconeecountyga.gov/885/Herman-C-Michael-Park",
    note: "Check the schedule and any fees for indoor open play.",
  },
  {
    id: "oconee-veterans-park", name: "Oconee Veterans Park Community Center", city: "Watkinsville",
    address: "3500A Hog Mountain Road, Watkinsville, GA 30677", lat: 33.87068, lon: -83.47995,
    surface: "Indoor", courts: "Scheduled gym play",
    phone: OCONEE_RECREATION_PHONE, website: "https://www.oconeecountyga.gov/facilities/facility/details/Oconee-Veterans-Park-10",
    note: "Call ahead to confirm pickleball on the open gym calendar.",
  },
  {
    id: "mars-hill-baptist", name: "Mars Hill Baptist Church", city: "Watkinsville",
    address: "2661 Mars Hill Road, Watkinsville, GA 30677", lat: 33.90758, lon: -83.47155,
    surface: "Indoor", courts: "2 courts", cost: "Free", website: ATHENS_PICKLEBALL,
    note: "Community open play. Check the posted schedule before visiting.",
  },
  {
    id: "uga-intramural", name: "UGA Intramural Fields", city: "Athens",
    address: "5 Lake Herrick Drive, Athens, GA 30602", lat: 33.93113, lon: -83.37844,
    surface: "Outdoor", courts: "18 courts", website: "https://recsports.uga.edu/facilities/",
    access: "University facility", note: "Check UGA facility access and parking hours.",
  },
  {
    id: "se-clarke-park", name: "Southeast Clarke Park", city: "Athens",
    address: "4440 Lexington Road, Athens, GA 30605", lat: 33.92870, lon: -83.30750,
    surface: "Outdoor", courts: "6 dedicated courts", cost: "Free", website: "https://www.accgov.com/southeast",
    note: "Follow the path behind the ball fields to reach the courts.",
  },
  {
    id: "satterfield-park", name: "Satterfield Park", city: "Athens",
    address: "2950 Cherokee Road, Athens, GA 30605", lat: 33.94267, lon: -83.32050,
    surface: "Outdoor", courts: "Shared tennis courts", cost: "Free", website: "https://www.accgov.com/6147/Park-and-Facility-Closings",
    note: "Check county park updates for construction and court access.",
  },
  {
    id: "bishop-park", name: "Bishop Park", city: "Athens",
    address: "705 Sunset Drive, Athens, GA 30606", lat: 33.96427, lon: -83.41544,
    surface: "Outdoor", courts: "Shared tennis courts", cost: "Free", website: ACC_PICKLEBALL,
    note: "Look for the pickleball lines on the courts closest to Sunset Drive.",
  },
  {
    id: "heard-park", name: "Heard Park and Community Center", city: "Athens",
    address: "400 McKinley Drive, Athens, GA 30601", lat: 33.96006, lon: -83.35583,
    surface: "Indoor / outdoor", courts: "Scheduled gym play and shared outdoor courts", cost: "Free", website: ACC_PICKLEBALL,
    note: "Check the county schedule for indoor open play.",
  },
  {
    id: "lay-park", name: "Lay Park Community Center", city: "Athens",
    address: "297 Hoyt Street, Athens, GA 30601", lat: 33.96414, lon: -83.37578,
    surface: "Indoor", courts: "Scheduled gym play", cost: "Free", website: ACC_PICKLEBALL,
    note: "Check the county schedule for indoor open play.",
  },
  {
    id: "ywco-athens", name: "YWCO Athens", city: "Athens",
    address: "562 Research Drive, Athens, GA 30605", lat: 33.92800, lon: -83.34437,
    surface: "Indoor", courts: "3 courts", website: ATHENS_PICKLEBALL,
    access: "Membership or drop-in", note: "Confirm drop-in rates and check in at the front desk.",
  },
];

export async function onRequestGet({ request }) {
  const url = new URL(request.url);
  const zip = String(url.searchParams.get("zip") || "").trim();
  const miles = Math.min(250, Math.max(5, Number(url.searchParams.get("miles")) || 25));
  if (!/^\d{5}$/.test(zip)) return Response.json({ ok: false, error: "Enter a valid five-digit U.S. ZIP code." }, { status: 400 });

  try {
    const zipResponse = await fetch(`https://api.zippopotam.us/us/${encodeURIComponent(zip)}`, {
      headers: { "User-Agent": "ClubSociety/1.0 (clubsociety.app)" },
      cf: { cacheEverything: true, cacheTtl: 86400 },
    });
    if (!zipResponse.ok) return Response.json({ ok: false, error: "We could not locate that U.S. ZIP code." }, { status: 404 });
    const zipData = await zipResponse.json();
    const place = zipData?.places?.[0];
    const lat = Number(place?.latitude);
    const lon = Number(place?.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return Response.json({ ok: false, error: "That ZIP code did not return a usable location." }, { status: 404 });

    const radius = Math.round(miles * 1609.344);
    const query = `[out:json][timeout:25];(nwr(around:${radius},${lat},${lon})[sport~"pickleball",i];nwr(around:${radius},${lat},${lon})[name~"pickleball",i];);out center tags;`;
    const { elements, available } = await fetchOverpass(query);
    const fallbackUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`pickleball courts near ${zip}`)}`;
    const seen = new Set();
    const mapped = elements.map((item) => {
      const tags = item.tags || {};
      const courtLat = Number(item.lat ?? item.center?.lat);
      const courtLon = Number(item.lon ?? item.center?.lon);
      if (!Number.isFinite(courtLat) || !Number.isFinite(courtLon)) return null;
      const name = String(tags.name || tags.operator || "Pickleball courts").trim();
      const key = `${name.toLowerCase()}:${courtLat.toFixed(4)}:${courtLon.toFixed(4)}`;
      if (seen.has(key)) return null;
      seen.add(key);
      const accessTag = String(tags.access || "").toLowerCase();
      const access = ["private", "members", "customers"].includes(accessTag) ? "Club/private" : "Public / verify access";
      const surface = tags.indoor === "yes" || tags.covered === "yes" ? "Indoor/covered" : (tags.surface ? String(tags.surface).replaceAll("_", " ") : "Outdoor/verify");
      const city = tags["addr:city"] || tags["addr:town"] || tags["addr:village"] || "";
      const street = [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" ");
      const address = tags["addr:full"] || [street, city, [tags["addr:state"], tags["addr:postcode"]].filter(Boolean).join(" ")].filter(Boolean).join(", ");
      const courtCount = tags.courts || tags.capacity || tags.count || "Pickleball courts";
      const phone = String(tags.phone || tags["contact:phone"] || "").trim();
      const website = safeUrl(tags.website || tags["contact:website"]);
      const cost = String(tags.charge || tags["fee:amount"] || (tags.fee === "yes" ? "Fee applies" : tags.fee === "no" ? "Free" : "Not published")).trim();
      return {
        id: `${item.type}-${item.id}`,
        name,
        city,
        address,
        access,
        surface,
        courts: String(courtCount),
        phone,
        website,
        cost,
        membershipRequired: ["private", "members"].includes(accessTag),
        openingHours: String(tags.opening_hours || "").trim(),
        note: tags.opening_hours ? `Hours: ${tags.opening_hours}` : "Confirm hours and access before traveling.",
        lat: courtLat,
        lon: courtLon,
      };
    }).filter(Boolean);

    const local = LOCAL_COURTS.map((court) => ({ access: "Public", ...court }));
    const inRadius = (court) => haversine(lat, lon, court.lat, court.lon);
    const nearbyLocal = local.filter((court) => inRadius(court) <= miles);
    const distinctMapped = mapped.filter((court) => !nearbyLocal.some((venue) => (
      haversine(venue.lat, venue.lon, court.lat, court.lon) < 0.18
      && (!court.address || court.address === venue.address || venue.name.toLowerCase().includes(court.name.toLowerCase()))
    )));
    const courts = [...nearbyLocal, ...distinctMapped]
      .map((court) => ({ ...court, miles: inRadius(court) }))
      .filter((court) => court.miles <= miles)
      .sort((left, right) => left.miles - right.miles)
      .slice(0, 80)
      .map((court) => ({ ...court, miles: Number(court.miles.toFixed(1)) }));

    return Response.json({ ok: true, zip, miles, locationLabel: `${place["place name"]}, ${place["state abbreviation"]} ${zip}`, courts, fallbackUrl, mapSearchAvailable: available }, {
      headers: { "Cache-Control": available && courts.length ? "public, max-age=900" : "no-store" },
    });
  } catch (error) {
    console.error("Club Society court search failed", error);
    return Response.json({ ok: false, error: "Court search is temporarily unavailable." }, { status: 503 });
  }
}

function safeUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return ["http:", "https:"].includes(url.protocol) ? url.toString() : "";
  } catch {
    return "";
  }
}

async function fetchOverpass(query) {
  const endpoints = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
  ];
  let available = false;
  try {
    const elements = await Promise.any(endpoints.map(async (endpoint) => {
      const response = await fetch(`${endpoint}?data=${encodeURIComponent(query)}`, {
        headers: { "User-Agent": "ClubSociety/1.0 (+https://clubsociety.app)" },
        signal: AbortSignal.timeout(6500),
      });
      if (!response.ok) throw new Error("Overpass unavailable");
      const result = await response.json();
      if (!Array.isArray(result.elements) || result.remark) throw new Error("Incomplete map search");
      available = true;
      if (!result.elements.length) throw new Error("No mapped courts from this server");
      return result.elements;
    }));
    return { elements, available: true };
  } catch {
    return { elements: [], available };
  }
}

function haversine(aLat, aLon, bLat, bLon) {
  const radians = (value) => value * Math.PI / 180;
  const dLat = radians(bLat - aLat);
  const dLon = radians(bLon - aLon);
  const value = Math.sin(dLat / 2) ** 2 + Math.cos(radians(aLat)) * Math.cos(radians(bLat)) * Math.sin(dLon / 2) ** 2;
  return 3958.8 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}
