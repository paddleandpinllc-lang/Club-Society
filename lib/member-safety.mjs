import { hasObjectionableContent } from "./member-content.mjs";

export const memberEmail = (value) => String(value || "").trim().toLowerCase().slice(0, 320);
export const shortText = (value, length) => String(value ?? "").trim().slice(0, length);

const schema = [
  "CREATE TABLE IF NOT EXISTS member_apns_devices (installation_id TEXT PRIMARY KEY, device_token TEXT NOT NULL UNIQUE, member_id INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS idx_member_apns_devices_member ON member_apns_devices(member_id,updated_at)",
  "CREATE TABLE IF NOT EXISTS member_push_subscriptions (endpoint TEXT PRIMARY KEY, member_id INTEGER NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, updated_at INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS idx_member_push_member ON member_push_subscriptions(member_id,updated_at)",
  "CREATE TABLE IF NOT EXISTS member_connections (requester_email TEXT NOT NULL, target_email TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, seen_at TEXT, PRIMARY KEY(requester_email,target_email))",
  "CREATE TABLE IF NOT EXISTS member_blocks (blocker_email TEXT NOT NULL, blocked_email TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(blocker_email,blocked_email))",
  "CREATE INDEX IF NOT EXISTS idx_member_blocks_blocked ON member_blocks(blocked_email)",
  "CREATE TABLE IF NOT EXISTS member_messages (id TEXT PRIMARY KEY, sender_id INTEGER NOT NULL, recipient_id INTEGER NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, post_context TEXT, read_at TEXT)",
  "CREATE INDEX IF NOT EXISTS idx_member_messages_sender ON member_messages(sender_id, created_at)",
  "CREATE INDEX IF NOT EXISTS idx_member_messages_recipient ON member_messages(recipient_id, created_at)",
  "CREATE TABLE IF NOT EXISTS member_reports (id TEXT PRIMARY KEY, reporter_id INTEGER NOT NULL, target_id INTEGER NOT NULL, kind TEXT NOT NULL, content_id TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL, details TEXT NOT NULL, evidence TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, resolved_at TEXT)",
  "CREATE INDEX IF NOT EXISTS idx_member_reports_reporter ON member_reports(reporter_id, created_at)",
  "CREATE TABLE IF NOT EXISTS member_hidden_content (target_id INTEGER NOT NULL, kind TEXT NOT NULL, content_id TEXT NOT NULL DEFAULT '', PRIMARY KEY(target_id,kind,content_id))",
  "CREATE TABLE IF NOT EXISTS member_review_images (owner_id INTEGER NOT NULL, digest TEXT NOT NULL, image_data TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(owner_id,digest))",
  "CREATE TABLE IF NOT EXISTS member_event_reservations (member_id INTEGER NOT NULL REFERENCES club_members(id) ON DELETE CASCADE, owner_id INTEGER NOT NULL REFERENCES club_members(id) ON DELETE CASCADE, event_id TEXT NOT NULL, PRIMARY KEY(member_id,owner_id,event_id))",
  "CREATE INDEX IF NOT EXISTS idx_member_event_reservations_owner ON member_event_reservations(owner_id)",
];

export const hostedEventTables = [
  "CREATE TABLE IF NOT EXISTS member_hosted_events (id TEXT PRIMARY KEY, event_name TEXT NOT NULL, join_code TEXT NOT NULL UNIQUE, passcode TEXT, host_email TEXT NOT NULL, event_json TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)",
  "CREATE TABLE IF NOT EXISTS member_hosted_event_members (event_id TEXT NOT NULL, member_email TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'player', joined_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (event_id, member_email))",
  "CREATE INDEX IF NOT EXISTS idx_member_hosted_events_name ON member_hosted_events(event_name)",
];

let ready;
export async function ensureSafetyTables(db) {
  if (ready?.db === db) return ready.promise;
  const promise = db.batch(schema.map((sql) => db.prepare(sql))).then(async () => {
    await Promise.all([
      addMissingColumns(db, "member_messages", ["post_context", "read_at"]),
      addMissingColumns(db, "member_connections", ["seen_at"]),
    ]);
  }).catch((error) => {
    if (ready?.promise === promise) ready = null;
    throw error;
  });
  ready = { db, promise };
  return promise;
}

async function addMissingColumns(db, table, columns) {
  const { results } = await db.prepare(`PRAGMA table_info(${table})`).all();
  for (const column of columns) {
    if (results.some((item) => item.name === column)) continue;
    try {
      await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`).run();
    } catch (error) {
      if (!/duplicate column name/i.test(error.message)) throw error;
    }
  }
}

export async function authorizeMember(db, body) {
  const email = memberEmail(body.email);
  const token = shortText(body.syncToken, 300);
  if (!email || !token) return null;
  return db.prepare("SELECT id,email FROM club_members WHERE email=? AND sync_token=?")
    .bind(email, token).first();
}

export async function membersBlocked(db, first, second) {
  if (!first || !second || first === second) return false;
  return Boolean(await db.prepare(`SELECT 1 FROM member_blocks
    WHERE (blocker_email=? AND blocked_email=?) OR (blocker_email=? AND blocked_email=?) LIMIT 1`)
    .bind(first, second, second, first).first());
}

export async function blockedMemberEmails(db, email) {
  const { results } = await db.prepare(`SELECT blocked_email AS email FROM member_blocks WHERE blocker_email=?
    UNION SELECT blocker_email AS email FROM member_blocks WHERE blocked_email=?`).bind(email, email).all();
  return new Set(results.map((row) => row.email));
}

export function parseState(value) {
  try { return JSON.parse(value) || {}; } catch { return {}; }
}

export function savedMemberProfile(row, appState = parseState(row.app_state_json)) {
  return array(appState.profiles).find((profile) => memberEmail(profile?.email) === row.email) || {};
}

export function memberDisplayName(row) {
  const profile = savedMemberProfile(row);
  if (profile.useUsername && profile.username && !hasObjectionableContent({ username: profile.username })) {
    return `@${shortText(profile.username, 32).replace(/^@+/, "")}`;
  }
  if (hasObjectionableContent({ firstName: row.first_name, lastName: row.last_name })) return "Club member";
  return [row.first_name, row.last_name ? `${row.last_name[0]}.` : ""].filter(Boolean).join(" ") || "Club member";
}

export const array = (value) => Array.isArray(value) ? value : [];
export const collectionForKind = {
  game: ["quickGames"], match: ["casualMatches", "posts"], round: ["golfTeeTimes"], event: ["memberEvents"],
  group: ["clubGroups", "golfGroups"], lesson: ["lessonListings"],
};

export function ownedContent(items, email) {
  return array(items).filter((item) => item && typeof item === "object" && !item.remoteCopy
    && (!item.ownerEmail || memberEmail(item.ownerEmail) === email));
}

export function findMemberPost(row, kind, contentId) {
  const state = parseState(row.app_state_json);
  return (collectionForKind[kind] || []).flatMap((collection) => ownedContent(state[collection], row.email))
    .find((record) => String(record.id) === contentId);
}

export function findReportedContent(row, kind, contentId) {
  if (kind === "profile" || kind === "dating") {
    const state = parseState(row.app_state_json);
    const profile = savedMemberProfile(row, state);
    return kind === "dating" ? [profile.dateBio, profile.dateIdea].filter(Boolean).join(" | ")
      : [memberDisplayName(row), profile.bio].filter(Boolean).join(" | ");
  }
  const item = findMemberPost(row, kind, contentId);
  if (!item) return null;
  return [item.title || item.name || item.course, item.note || item.description || item.bio, item.location].filter(Boolean).join(" | ");
}

async function imageDigest(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function moderationImage(value) {
  return typeof value === "string" && value.length <= 250000
    && /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/u.test(value);
}

export async function memberImageStatements(db, member, state, token, savedState = null) {
  const images = new Set([
    savedMemberProfile(member, state).photoDataUrl,
    ...["quickGames", "golfTeeTimes", "memberEvents"].flatMap((key) => ownedContent(state[key], member.email).map((item) => item.imageDataUrl)),
  ].filter(moderationImage));
  return Promise.all([...images].slice(0, 30).map(async (image) => db.prepare(`INSERT OR IGNORE INTO member_review_images
    (owner_id,digest,image_data) SELECT ?,?,? WHERE EXISTS
    (SELECT 1 FROM club_members WHERE id=? AND sync_token=? AND (? IS NULL OR app_state_json=?))`)
    .bind(member.id, await imageDigest(image), image, member.id, token, savedState, savedState)));
}

export async function publicModeration(db, rows) {
  const tables = await db.batch([
    db.prepare("SELECT target_id,kind,content_id FROM member_hidden_content"),
    db.prepare("SELECT owner_id,digest FROM member_review_images WHERE status='approved'"),
  ]);
  const hidden = new Set(tables[0].results.map((row) => `${row.target_id}:${row.kind}:${row.content_id}`));
  const approved = new Set(tables[1].results.map((row) => `${row.owner_id}:${row.digest}`));
  return Promise.all(rows.map(async (row) => {
    if (hidden.has(`${row.id}:member:`)) return null;
    const state = parseState(row.app_state_json);
    const profile = savedMemberProfile(row, state);
    const allowedImage = async (image) => moderationImage(image) && approved.has(`${row.id}:${await imageDigest(image)}`) ? image : "";
    const name = { firstName: row.first_name, lastName: row.last_name };
    const hideProfile = hidden.has(`${row.id}:profile:`) || hasObjectionableContent({ ...profile, ...name });
    state.profiles = [{ ...profile, email: row.email,
      discoverable: !hideProfile && profile.discoverable === true,
      dateProfileActive: !hideProfile && !hidden.has(`${row.id}:dating:`) && profile.dateProfileActive === true,
      photoDataUrl: hideProfile ? "" : await allowedImage(profile.photoDataUrl),
    }];
    const collections = Object.entries(collectionForKind).flatMap(([kind, keys]) => keys.map((key) => [kind, key]));
    await Promise.all(collections.map(async ([kind, key]) => {
      state[key] = await Promise.all(ownedContent(state[key], row.email)
        .filter((item) => !hidden.has(`${row.id}:${kind}:${item.id}`) && !hasObjectionableContent(item))
        .map(async (item) => item.imageDataUrl ? { ...item, imageDataUrl: await allowedImage(item.imageDataUrl) } : item));
    }));
    return { ...row, first_name: hideProfile && hasObjectionableContent(name) ? "Club" : row.first_name, last_name: hasObjectionableContent(name) ? "Member" : row.last_name, app_state_json: JSON.stringify(state) };
  })).then((cleanRows) => cleanRows.filter(Boolean));
}
