export async function onRequestGet({ request }) {
  const url = new URL(request.url);
  const miles = Math.min(250, Math.max(5, Number(url.searchParams.get("miles")) || 25));
  const rawLat = url.searchParams.get("lat");
  const rawLon = url.searchParams.get("lon");
  let lat = rawLat === null || rawLat === "" ? NaN : Number(rawLat);
  let lon = rawLon === null || rawLon === "" ? NaN : Number(rawLon);
  let locationLabel = "Current location";
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    const location = String(url.searchParams.get("location") || "Watkinsville, GA 30677").slice(0, 160);
    const geocode = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=us&q=${encodeURIComponent(location)}`, { headers: { "User-Agent": "ClubSociety/1.0 (clubsociety.app)" } });
    const places = await geocode.json();
    if (!places[0]) return Response.json({ ok: false, error: "We could not locate that profile city or ZIP." }, { status: 404 });
    lat = Number(places[0].lat); lon = Number(places[0].lon); locationLabel = places[0].display_name;
  }
  const radius = Math.round(miles * 1609.344);
  const query = `[out:json][timeout:20];nwr(around:${radius},${lat},${lon})[leisure=golf_course];out center tags;`;
  const data = await fetchOverpass(query);
  if (!data) {
    const courses = await fetchNominatimCourses(lat, lon, miles);
    if (!courses) return Response.json({ ok: false, error: "Nearby course search is temporarily busy." }, { status: 503 });
    return Response.json({ ok: true, locationLabel, courses, dataSource: "OpenStreetMap search" }, { headers: { "Cache-Control": "public, max-age=900" } });
  }
  const courses = data.elements.map((item) => {
    const tags = item.tags || {}; const courseLat = item.lat || item.center?.lat; const courseLon = item.lon || item.center?.lon;
    const accessValue = String(tags.access || "").toLowerCase();
    const access = accessValue === "private" || /country club/i.test(tags.name || "") ? "Private" : "Public / verify access";
    const website = safeUrl(tags.website || tags["contact:website"]);
    const bookingUrl = access === "Private" ? "" : safeUrl(tags.booking || tags["contact:booking"] || tags.reservation || tags["tee_times"]);
    const phone = String(tags.phone || tags["contact:phone"] || "").trim();
    const cost = String(tags.charge || tags.fee || tags["fee:amount"] || tags["green_fee"] || "").trim();
    return { name: tags.name || "Golf course", miles: haversine(lat, lon, courseLat, courseLon).toFixed(1), access, membershipRequired: access === "Private", address: [tags["addr:housenumber"], tags["addr:street"], tags["addr:city"], tags["addr:state"], tags["addr:postcode"]].filter(Boolean).join(" "), lat: courseLat, lon: courseLon, website, bookingUrl, phone, cost: cost || "Not published", openingHours: String(tags.opening_hours || "").trim() };
  }).filter((course) => course.name !== "Golf course").sort((a, b) => Number(a.miles) - Number(b.miles));
  return Response.json({ ok: true, locationLabel, courses, dataSource: "OpenStreetMap" }, { headers: { "Cache-Control": "public, max-age=900" } });
}

async function fetchOverpass(query) {
  const endpoints = ["https://overpass.osm.ch/api/interpreter", "https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter", "https://overpass.private.coffee/api/interpreter"];
  try {
    return await Promise.any(endpoints.map(async (endpoint) => {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "ClubSociety/1.0 (clubsociety.app)" }, body: `data=${encodeURIComponent(query)}`, signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error("Overpass unavailable");
      return response.json();
    }));
  } catch {
    return null;
  }
}

async function fetchNominatimCourses(lat, lon, miles) {
  try {
    const latOffset = miles / 69;
    const lonOffset = miles / Math.max(20, 69 * Math.cos(lat * Math.PI / 180));
    const viewbox = [lon - lonOffset, lat + latOffset, lon + lonOffset, lat - latOffset].join(",");
    const params = new URLSearchParams({ format: "jsonv2", limit: "50", countrycodes: "us", q: "golf course", viewbox, bounded: "1", addressdetails: "1", extratags: "1" });
    const response = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, { headers: { "User-Agent": "ClubSociety/1.0 (+https://clubsociety.app)" }, signal: AbortSignal.timeout(12000) });
    if (!response.ok) return null;
    const places = await response.json();
    return places.map((place) => {
      const tags = place.extratags || {};
      const name = String(place.name || place.display_name?.split(",")[0] || "").trim();
      const courseLat = Number(place.lat);
      const courseLon = Number(place.lon);
      const accessValue = String(tags.access || "").toLowerCase();
      const access = accessValue === "private" || /country club/i.test(name) ? "Private" : "Public / verify access";
      return {
        name,
        miles: haversine(lat, lon, courseLat, courseLon).toFixed(1),
        access,
        membershipRequired: access === "Private",
        address: String(place.display_name || ""),
        lat: courseLat,
        lon: courseLon,
        website: safeUrl(tags.website || tags["contact:website"]),
        bookingUrl: safeUrl(tags.booking || tags["contact:booking"] || tags.reservation || tags["tee_times"]),
        phone: String(tags.phone || tags["contact:phone"] || "").trim(),
        cost: String(tags.charge || tags.fee || tags["fee:amount"] || tags["green_fee"] || "Not published"),
        openingHours: String(tags.opening_hours || "").trim(),
      };
    }).filter((course) => course.name && Number(course.miles) <= miles).sort((a, b) => Number(a.miles) - Number(b.miles));
  } catch {
    return null;
  }
}

function safeUrl(value) { try { const url = new URL(String(value || "")); return ["http:", "https:"].includes(url.protocol) ? url.toString() : ""; } catch { return ""; } }
function haversine(aLat, aLon, bLat, bLon) { const rad = (n) => n * Math.PI / 180; const dLat = rad(bLat - aLat); const dLon = rad(bLon - aLon); const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLon / 2) ** 2; return 3958.8 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x)); }
