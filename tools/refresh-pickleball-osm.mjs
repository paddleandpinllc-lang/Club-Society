import { writeFile } from "node:fs/promises";

const endpoint = "https://maps.mail.ru/osm/tools/overpass/api/interpreter";
const regions = [
  { bounds: "24,-126,50,-66", requireUsAddress: true },
];
const stateCodes = new Set("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(" "));

function venueFromMap(item, region) {
  const tags = item.tags || {};
  const name = tags.name?.trim();
  const lat = item.lat ?? item.center?.lat;
  const lon = item.lon ?? item.center?.lon;
  const zip = tags["addr:postcode"]?.trim();
  const state = tags["addr:state"]?.toUpperCase().replace(/^US-/, "") || region.state;
  const country = tags["addr:country"]?.toUpperCase();
  if (!name || !Number.isFinite(lat) || !Number.isFinite(lon) || (country && country !== "US")) return null;
  if (region.requireUsAddress && country !== "US" && !stateCodes.has(state) && !/^\d{5}(?:-\d{4})?$/.test(zip || "")) return null;
  if (tags.shop || tags.leisure === "construction" || tags.building === "construction" || tags["disused:leisure"] || tags["abandoned:leisure"]) return null;
  const street = tags["addr:street"] && tags["addr:housenumber"]
    ? [tags["addr:housenumber"], tags["addr:street"]].join(" ") : "";
  const city = tags["addr:city"] || tags["addr:town"] || tags["addr:village"] || "";
  const address = tags["addr:full"] || [street, city, [state, zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  if (!street && !tags["addr:full"]?.match(/\d+\s+\S/)) return null;
  const restricted = /^(private|members|customers)$/.test(tags.access || "");
  return {
    id: "osm-" + item.type + "-" + item.id,
    name, address, city, lat, lon,
    access: restricted ? "Club/private" : tags.access === "yes" ? "Public" : "",
    membershipRequired: tags.access === "members",
    website: tags.website || tags["contact:website"] || "",
    phone: tags.phone || tags["contact:phone"] || "",
    surface: tags.indoor === "yes" ? "Indoor" : tags.indoor === "no" ? "Outdoor" : "",
  };
}

async function extract(region) {
  const query = '[out:json][timeout:60];nwr["sport"~"(^|;)pickleball(;|$)",i](' + region.bounds + ');out center tags;';
  const response = await fetch(endpoint + "?data=" + encodeURIComponent(query), {
    headers: { "User-Agent": "ClubSociety/1.0 (+https://clubsociety.app)" },
    signal: AbortSignal.timeout(90000),
  });
  if (!response.ok) throw new Error("Overpass returned " + response.status + " for " + region.bounds);
  const result = await response.json();
  if (!Array.isArray(result.elements) || result.remark) throw new Error("Incomplete OSM extract");
  return result.elements.map((item) => venueFromMap(item, region)).filter(Boolean);
}

const courts = (await Promise.all(regions.map(extract))).flat().sort((a, b) => a.id.localeCompare(b.id));
if (!courts.length) throw new Error("The addressed OSM court extract is empty");
const records = courts.map((court) => JSON.stringify(court)).join(",\n");
const output = new URL("../lib/pickleball-courts-osm.mjs", import.meta.url);
await writeFile(output, 'export default { "source": "OpenStreetMap", "courts": [\n' + records + '\n] };\n', "utf8");
console.log(courts.length + " mapped pickleball venues with street addresses");
