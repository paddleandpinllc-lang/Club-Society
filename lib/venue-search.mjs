export async function lookupUsZip(zip) {
  if (!/^\d{5}$/.test(zip)) {
    return { status: 400, error: "Enter a valid five-digit U.S. ZIP code." };
  }
  const response = await fetch(`https://api.zippopotam.us/us/${encodeURIComponent(zip)}`, {
    headers: { "User-Agent": "ClubSociety/1.0 (clubsociety.app)" },
    cf: { cacheEverything: true, cacheTtl: 86400 },
    signal: AbortSignal.timeout(6500),
  });
  if (response.status === 404) return { status: 404, error: "We could not locate that U.S. ZIP code." };
  if (!response.ok) throw new Error("ZIP lookup unavailable");
  const { places } = await response.json();
  const place = places?.[0];
  const lat = Number.parseFloat(place?.latitude);
  const lon = Number.parseFloat(place?.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { status: 404, error: "That ZIP code did not return a usable location." };
  }
  return { lat, lon, locationLabel: `${place["place name"]}, ${place["state abbreviation"]} ${zip}` };
}

export function selectNearbyVenues(venues, origin, radius, isDuplicate) {
  const matches = [];
  for (const venue of venues) {
    const miles = distanceMiles(origin, venue);
    if (!(miles <= radius) || matches.some((match) => isDuplicate(match, venue))) continue;
    matches.push({ ...venue, miles });
  }
  return matches.sort((left, right) => left.miles - right.miles).slice(0, 80).map((venue) => ({
    ...venue,
    miles: Number(venue.miles.toFixed(1)),
    phone: (venue.phone || "").replace(/[^+\d(). -]/g, ""),
    website: safeVenueUrl(venue.website),
  }));
}

export function venueKey(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function safeVenueUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return ["http:", "https:"].includes(url.protocol) ? url.toString() : "";
  } catch {
    return "";
  }
}

export function distanceMiles(origin, destination) {
  const radians = Math.PI / 180;
  const latitude = (destination.lat - origin.lat) * radians;
  const longitude = (destination.lon - origin.lon) * radians;
  const value = Math.sin(latitude / 2) ** 2
    + Math.cos(origin.lat * radians) * Math.cos(destination.lat * radians) * Math.sin(longitude / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(Math.min(1, value)));
}
