import nationalDirectory from "../../lib/pickleball-courts-us.mjs";
import mappedDirectory from "../../lib/pickleball-courts-osm.mjs";
import { distanceMiles, lookupUsZip, selectNearbyVenues, venueKey } from "../../lib/venue-search.mjs";

const ATHENS_PICKLEBALL = "https://athensareapickleball.com/where-we-play/";
const ACC_PICKLEBALL = "https://www.accgov.com/2443/Adult-Sports";
const OCONEE_RECREATION_PHONE = "706-769-3965";

// Local sources supplement the national catalog with access and schedule details.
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
  {
    id: "livingston-civic-center", name: "Livingston Civic Center", city: "Livingston",
    address: "229 River Drive, Livingston, MT 59047", lat: 45.65509, lon: -110.55659,
    surface: "Indoor", courts: "Scheduled open play",
    website: "https://www.livingstonmontana.org/rec/page/pickleball-open-play",
    note: "Check the city open play schedule.",
  },
  {
    id: "anchorage-boeke", name: "Ben Boeke Outdoor Pickleball Courts", city: "Anchorage",
    address: "Beside Ben Boeke Ice Arena, 534 East 16th Avenue, Anchorage, AK 99501", lat: 61.20434, lon: -149.87302,
    surface: "Outdoor", courts: "Seasonal outdoor courts", access: "Public / check fees",
    website: "https://www.anchoragepickleballclub.com/places-to-play",
    note: "Use the outdoor rinks beside the ice arena. Check the seasonal open play schedule.",
  },
  {
    id: "honolulu-keehi", name: "Keʻehi Lagoon Beach Park Pickleball Complex", city: "Honolulu",
    address: "465 Lagoon Drive, Honolulu, HI 96819", lat: 21.33093, lon: -157.89844,
    surface: "Outdoor", courts: "12 dedicated courts",
    website: "https://oahupickleballassociation.org/play-pickleball/places-to-play/",
    note: "Map pin marks the park. Follow signs to the pickleball complex.",
  },
  {
    id: "moab-center-street-gym", name: "Center Street Gym", city: "Moab",
    address: "203 East Center Street, Moab, UT 84532", lat: 38.57333, lon: -109.54674,
    surface: "Indoor", courts: "Scheduled gym play",
    website: "https://moabcity.gov/630/Parks-Recreation-Trails",
    note: "Check the city gym schedule for pickleball.",
  },
  {
    id: "boise-hobble-creek", name: "Hobble Creek Park", city: "Boise",
    address: "6050 North Park Meadow Way, Boise, ID 83713", lat: 43.65763, lon: -116.34414,
    surface: "Outdoor", courts: "Dedicated courts",
    website: "https://www.cityofboise.org/departments/parks-and-recreation/parks/hobble-creek-park/",
    note: "Map pin marks the park. Check the city page for reservations.",
  },
  {
    id: "boston-common-courts", name: "Boston Common Courts", city: "Boston",
    address: "115 Boylston Street, Boston, MA 02116", lat: 42.35378, lon: -71.06608,
    surface: "Outdoor", courts: "Shared courts", website: "https://www.boston.gov/parks/boston-common",
    note: "The courts are near the Boylston Street side of the Common.",
  },
  {
    id: "bismarck-sertoma-park", name: "Sertoma Park Courts", city: "Bismarck",
    address: "725 West Arbor Avenue, Bismarck, ND 58504", lat: 46.79837, lon: -100.80160,
    surface: "Outdoor", website: "https://www.bisparks.org/schedules/facility-schedules/tennis-pickleball-courts/",
  },
  {
    id: "albany-ymca-central", name: "Albany Area YMCA Central Facility", city: "Albany",
    address: "1701 Gillionville Road, Albany, GA 31707", lat: 31.58138, lon: -84.19064,
    access: "Check YMCA access", website: "https://www.albanyareaymca.com/branch/central-facility/",
  },
  {
    id: "olympia-lba-park", name: "LBA Park", city: "Olympia",
    address: "3333 Morse-Merryman Road SE, Olympia, WA 98501", lat: 47.01798, lon: -122.85427,
    surface: "Outdoor", courts: "Shared tennis courts", website: "https://tcpcwa.com/play/where-to-play/",
  },
  {
    id: "sioux-falls-riverdale", name: "Riverdale Park", city: "Sioux Falls",
    address: "2000 East 24th Street, Sioux Falls, SD 57105", lat: 43.53295, lon: -96.70195,
    surface: "Outdoor", website: "https://www.siouxfalls.gov/activities-recreation/parks-trails/directory/parks/riverdale",
  },
  {
    id: "las-cruces-apodaca", name: "Apodaca Park", city: "Las Cruces",
    address: "801 East Madrid Avenue, Las Cruces, NM 88001", lat: 32.32829, lon: -106.77782,
    surface: "Outdoor", courts: "8 outdoor courts", cost: "Free",
    website: "https://www.visitlascruces.com/things-to-do/sports-recreation/pickleball/",
  },
  {
    id: "fairbanks-big-dipper", name: "Big Dipper Outdoor Courts", city: "Fairbanks",
    address: "1920 Lathrop Street, Fairbanks, AK 99701", lat: 64.83028, lon: -147.74484,
    surface: "Outdoor", courts: "Seasonal outdoor courts",
    website: "https://www.farthestnorthpickleballclub.org/places-to-play.html",
    note: "Check the club schedule for summer and winter venues.",
  },
  {
    id: "miami-jose-marti-gym", name: "José Martí Park Gym", city: "Miami",
    address: "434 SW 3rd Avenue, Miami, FL 33130", lat: 25.76956, lon: -80.19929,
    surface: "Indoor", courts: "Scheduled gym play", phone: "305-960-2945",
    website: "https://www.miami.gov/My-Government/Departments/Parks-and-Recreation",
    note: "Check the city schedule for public pickleball hours.",
  },
];
const COURTS = [
  ...LOCAL_COURTS.map((court) => ({ access: "Public", ...court })),
  ...mappedDirectory.courts,
  ...nationalDirectory.courts,
];

export async function onRequestGet({ request }) {
  const url = new URL(request.url);
  const zip = String(url.searchParams.get("zip") || "").trim();
  const miles = Math.min(250, Math.max(5, Number(url.searchParams.get("miles")) || 25));
  try {
    const origin = await lookupUsZip(zip);
    if (origin.error) return Response.json({ ok: false, error: origin.error }, { status: origin.status });
    const fallbackUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`pickleball courts near ${zip}`)}`;
    const courts = selectNearbyVenues(COURTS, origin, miles, sameVenue)
      .map((court) => ({ ...court, access: court.access || "Check venue access" }));

    return Response.json({ ok: true, zip, miles, locationLabel: origin.locationLabel, courts, fallbackUrl }, {
      headers: { "Cache-Control": "public, max-age=900" },
    });
  } catch (error) {
    console.error("Club Society court search failed", error);
    return Response.json({ ok: false, error: "Court search is temporarily unavailable." }, { status: 503 });
  }
}

function sameVenue(a, b) {
  return distanceMiles(a, b) <= 0.25
    && (venueKey(a.name) === venueKey(b.name) || venueKey(a.address) === venueKey(b.address));
}
