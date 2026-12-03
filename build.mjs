import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import mappedCourts from "./lib/pickleball-courts-osm.mjs";

const outputDir = "dist";
const buildVersion = process.env.CF_PAGES_COMMIT_SHA?.slice(0, 12) || `build-${Date.now()}`;
const appContents = (await readFile("app.js", "utf8")).replaceAll("local-dev", buildVersion);
const appHash = createHash("sha256").update(appContents).digest("hex").slice(0, 12);
const appFilename = `app.${appHash}.js`;
const staticFiles = [
  "index.html",
  "styles.css",
  "policies.css",
  "member-safety.css",
  "moderation.html",
  "moderation.mjs",
  "privacy.html",
  "terms.html",
  "community-guidelines.html",
  "safety.html",
  "contact.html",
  "app.js",
  "manifest.webmanifest",
  "sw.js",
  "_routes.json",
  "_redirects",
  "_headers",
  "club-society-mark.svg",
  "club-society-sports-background-v1.png",
  "member-pickleball-placeholder.webp",
  "member-golf-placeholder.webp",
  "favicon-32.png",
  "apple-touch-icon.png",
  "club-society-icon-192.png",
  "club-society-icon-512.png",
  "sample-rsvp-import.csv",
  "paddle-pint.js",
  "pp-crest.png",
  "supabase-schema.sql",
  "PHASE-4-LAUNCH.md"
];
const versionedTextFiles = new Set(["index.html", "app.js", "sw.js"]);

await rm(outputDir, { recursive: true, force: true });
await mkdir(outputDir, { recursive: true });
await mkdir(`${outputDir}/lib`, { recursive: true });
await copyFile("lib/member-content.mjs", `${outputDir}/lib/member-content.mjs`);
await copyFile("lib/member-posts.mjs", `${outputDir}/lib/member-posts.mjs`);

for (const file of staticFiles) {
  if (versionedTextFiles.has(file)) {
    const contents = await readFile(file, "utf8");
    let compiled = contents.replaceAll("local-dev", buildVersion);
    if (file === "index.html") compiled = compiled.replace('src="app.js?v=', `src="${appFilename}?v=`);
    if (file === "sw.js") compiled = compiled.replace('versioned("./app.js")', `versioned("./${appFilename}")`);
    await writeFile(`${outputDir}/${file}`, compiled);
  } else {
    await copyFile(file, `${outputDir}/${file}`);
  }
}

await writeFile(`${outputDir}/${appFilename}`, appContents);
await writeFile(`${outputDir}/pickleball-courts-osm.json`, JSON.stringify(mappedCourts));
await copyFile("lib/pickleball-courts-notice.md", `${outputDir}/pickleball-courts-data.md`);

console.log(`Club Society build version: ${buildVersion}`);
