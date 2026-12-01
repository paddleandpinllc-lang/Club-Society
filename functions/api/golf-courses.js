import courseCatalog from "../../lib/golf-courses-us.mjs";
import { distanceMiles, lookupUsZip, safeVenueUrl, selectNearbyVenues, venueKey } from "../../lib/venue-search.mjs";

const courseDetails = new Map(Object.entries({
  "f69816c0-4793-4eca-8998-fc6a121d217f": {
    name: "University of Georgia Golf Course",
    address: "2600 Riverbend Road, Athens, GA 30605",
    access: "Public",
    phone: "706-369-5739",
    phoneLabel: "Call Pro Shop",
    website: "https://golfcourse.uga.edu/",
    bookingUrl: "https://golfcourse.uga.edu/play/book-a-tee-time/",
    ratesUrl: "https://golfcourse.uga.edu/play/rates/",
  },
  "76ad9ae9-9a3d-4070-80e1-59c28cf76be8": {
    name: "Lane Creek Golf Club",
    address: "1201 Club Drive, Bishop, GA 30621",
    access: "Public",
    phone: "706-769-6699",
    phoneLabel: "Call Pro Shop",
    website: "https://lanecreekgolfclub.com/",
    bookingUrl: "https://www.chronogolf.com/club/lane-creek-golf-club/teetimes",
    ratesUrl: "https://lanecreekgolfclub.com/course-rates/",
  },
  "d22e579d-9c9f-4d7b-9fcc-a4149fff27bc": {
    name: "Jennings Mill Country Club",
    address: "1150 Chambers Court, Watkinsville, GA 30677",
    city: "Watkinsville",
    access: "Private",
    membershipRequired: true,
    phone: "706-548-3266",
    website: "https://jenningsmillclub.com/",
  },
  "470d05e5-72fe-4d18-9a77-0a5e8302c08e": {
    name: "The Chimneys Golf Course",
    address: "338 Monroe Highway, Winder, GA 30680",
    access: "Public",
    phone: "770-307-4900",
    website: "https://www.chimneysgc.com/",
    bookingUrl: "https://www.chimneysgc.com/",
  },
  "519a4b61-286b-4048-8e41-7db4a749a5b6": {
    name: "The Georgia Club",
    website: "https://www.thegeorgiaclub.com/golf-experience",
  },
}));

const excludedCourseIds = new Set([
  "00144224-78b9-4647-aeda-0f467afec6e4", // Former Hawthorne Country Club
  "04577b30-2df9-43aa-991c-866c675560db", // Tee Up 24 simulators
  "0cfe622a-b97a-4df3-a325-80a6a0a405bc", // High Country Club office
  "622430bc-c225-4eb8-a864-1d1d616aafbd", // ITL Golf Club simulators
  "781692ae-12cc-4f12-929f-6c876f4b82a0", // Former Park Hill Golf Club
  "8866a45d-4c9c-4dc5-bb00-e5f80b8636a2", // Bonnie Brae indoor golf
  "aa97bba9-bfc0-411d-88a9-e0722cf801a1", // Roosevelt Golf Club simulators
  "b1c9ec5e-50b3-483a-8cf8-aefa97bbaede", // Mercer Island Golf Club simulators
  "de8d8b82-3d4f-45ae-9252-e73370019f25", // Former Park Hill Golf Club duplicate
  "ff66beca-a7d9-45eb-84f9-158f43490b46", // Former Ko'olau Golf Club
]);

// Prefer course-published details when merging duplicates from the directory.
const catalog = [
  ...courseCatalog.courts.filter((course) => courseDetails.has(course.id)),
  ...courseCatalog.courts.filter((course) => !courseDetails.has(course.id) && !excludedCourseIds.has(course.id)),
].map((course) => ({ ...course, ...courseDetails.get(course.id) }));

export async function onRequestGet({ request }) {
  const url = new URL(request.url);
  const miles = Math.min(250, Math.max(5, Number(url.searchParams.get("miles")) || 25));
  const zipParam = url.searchParams.get("zip");
  const location = url.searchParams.get("location")?.trim().slice(0, 160);
  const zip = zipParam?.trim() ?? location?.match(/\b(\d{5})(?:-\d{4})?$/)?.[1] ?? "";
  try {
    const origin = zipParam !== null
      ? await lookupUsZip(zip)
      : legacyCoordinates(url) ?? (zip || !location ? await lookupUsZip(zip || "30677") : await lookupLegacyCity(location));
    if (origin.error) return Response.json({ ok: false, error: origin.error }, { status: origin.status });

    const courses = selectNearbyVenues(catalog, origin, miles, isDuplicateCourse).map(courseResult);
    const fallbackUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`golf courses near ${origin.locationLabel}`)}`;
    return Response.json({
      ok: true, zip, miles, locationLabel: origin.locationLabel, courses, fallbackUrl,
      dataSource: "Overture Maps Places",
      dataRelease: courseCatalog.release,
    }, { headers: { "Cache-Control": "public, max-age=900" } });
  } catch {
    return Response.json({ ok: false, error: "Course search is temporarily unavailable. Please try again." }, { status: 503 });
  }
}

function courseResult(course) {
  const kind = /\bcountry club\b/i.test(course.name) ? "Country club" : "Golf course";
  const denverGolf = /^https?:\/\/(www\.)?cityofdenvergolf\.com(?:\/|$)/i.test(course.website);
  const honoluluGolf = /^https?:\/\/(www\.)?honolulu\.gov\/des\/golf\//i.test(course.website);
  const publicCourse = denverGolf || honoluluGolf || /\b(municipal|public)\b/i.test(course.name);
  const access = course.access || (publicCourse ? "Public" : "Verify access");
  const bookingUrl = course.bookingUrl
    || (denverGolf ? "https://www.cityofdenvergolf.com/info/book-a-tee-time/" : "")
    || (/\/[^?#]*tee[-_]?times?\b/i.test(course.website) ? course.website : "");
  const ratesUrl = course.ratesUrl || (denverGolf ? "https://www.cityofdenvergolf.com/info/rates/" : "");
  return { ...course, kind, access, bookingUrl: safeVenueUrl(bookingUrl), ratesUrl: safeVenueUrl(ratesUrl) };
}

function isDuplicateCourse(first, second) {
  const firstName = venueKey(first.name.replace(/^the\s+/i, ""));
  const secondName = venueKey(second.name.replace(/^the\s+/i, ""));
  const separation = distanceMiles(first, second);
  return (firstName === secondName && separation <= 1.5)
    || (venueKey(first.address) === venueKey(second.address) && separation <= 0.75);
}

function legacyCoordinates(url) {
  const rawLat = url.searchParams.get("lat")?.trim();
  const rawLon = url.searchParams.get("lon")?.trim();
  const lat = Number(rawLat);
  const lon = Number(rawLon);
  if (!rawLat || !rawLon || !(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return null;
  return { lat, lon, locationLabel: `${lat}, ${lon}` };
}

async function lookupLegacyCity(location) {
  const params = new URLSearchParams({ format: "jsonv2", limit: "1", countrycodes: "us", q: location });
  const response = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
    headers: { "User-Agent": "ClubSociety/1.0 (clubsociety.app)" },
    signal: AbortSignal.timeout(6500),
  });
  if (!response.ok) throw new Error("City lookup unavailable");
  const [place] = await response.json();
  if (!place) return { status: 404, error: "We could not locate that profile city or ZIP." };
  return { lat: Number(place.lat), lon: Number(place.lon), locationLabel: place.display_name };
}
