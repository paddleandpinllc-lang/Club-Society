import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomUUID, generateKeyPairSync, createECDH, hkdfSync, createDecipheriv, verify } from "node:crypto";
import { onRequestPost as nativePush } from "../functions/api/member-native-push.js";
import { onRequestPost as alerts } from "../functions/api/member-alerts.js";
import { onRequest as account } from "../functions/api/member-signup.js";
import { onRequestPost as safety } from "../functions/api/member-safety.js";
import { onRequestPost as connections } from "../functions/api/member-connections.js";
import { onRequestPost as reservations } from "../functions/api/member-reservations.js";
import { onRequest as hostedEvent } from "../functions/api/member-event.js";
import { hasObjectionableContent } from "../lib/member-content.mjs";

const database = new DatabaseSync(":memory:");
database.exec(`CREATE TABLE member_messages (
  id TEXT PRIMARY KEY, sender_id INTEGER NOT NULL, recipient_id INTEGER NOT NULL,
  body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);
class Statement {
  constructor(sql, values = []) { this.sql = sql; this.values = values; }
  bind(...values) { return new Statement(this.sql, values); }
  async run() { return this.execute(); }
  async first() { return database.prepare(this.sql).get(...this.values) || null; }
  async all() { return { results: database.prepare(this.sql).all(...this.values) }; }
  execute() {
    const statement = database.prepare(this.sql);
    if (/^\s*SELECT\b/i.test(this.sql)) return { results: statement.all(...this.values) };
    return { meta: { changes: statement.run(...this.values).changes } };
  }
}
const DB = {
  prepare: (sql) => new Statement(sql),
  async batch(statements) {
    database.exec("BEGIN");
    try {
      const results = statements.map((statement) => statement.execute());
      database.exec("COMMIT");
      return results;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  },
};
const env = { DB, CLUB_SOCIETY_MODERATION_KEY: "moderator-test-key" };
const password = "Local-only!Pass8";

async function api(handler, payload, expected, authorization = "") {
  const background = [];
  const response = await handler({
    request: new Request("http://localhost/api/test", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(authorization ? { Authorization: authorization } : {}) },
      body: JSON.stringify(payload),
    }),
    env,
    waitUntil: (task) => background.push(task),
  });
  await Promise.all(background);
  const data = await response.json();
  assert.equal(response.status, expected, JSON.stringify(data));
  return data;
}
const signed = (handler, member, payload, expected = 200) => api(handler, { ...member, ...payload }, expected);
const moderate = (command, data = {}, expected = 200) => api(safety, { action: "moderation", command, ...data }, expected, "Bearer moderator-test-key");

async function createMember(firstName) {
  const email = `${firstName.toLowerCase()}@test.invalid`;
  const signup = await api(account, { firstName, lastName: "Player", email, password, sport: "both", zip: "30677" }, 200);
  return { email, syncToken: signup.syncToken };
}

assert.equal(hasObjectionableContent({ title: "Scunthorpe Golf Club" }), false);
assert.equal(hasObjectionableContent({ body: "I'll shoot you a text later." }), false);
assert.equal(hasObjectionableContent({ body: "I will stáb y\u200Bou." }), true);

const alex = await createMember("Alex");
const bailey = await createMember("Bailey");
const casey = await createMember("Casey");
await api(account, { email: alex.email, firstName: "Overwrite", password }, 409);
await api(account, { email: "bad@test.invalid", firstName: "fuck", password }, 422);
await api(safety, { action: "report" }, 401);
await api(safety, { action: "moderation", command: "list" }, 401);

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const profile = (email, extras = {}) => ({ id: email.split("@")[0], email, discoverable: true, bio: "Playing doubles after work.", ...extras });
const game = { id: "tee1", ownerEmail: alex.email, title: "Evening doubles", location: "City Park", zip: "30677", imageDataUrl: png };
await signed(account, alex, { action: "save_app_state", appState: { profiles: [profile(alex.email, { photoDataUrl: png })], quickGames: [game] } });
await signed(account, bailey, { action: "save_app_state", appState: { profiles: [profile(bailey.email, { useUsername: true, username: "birdie" })] } });
await signed(account, alex, { action: "save_app_state", appState: { quickGames: [{ ...game, note: "I will shoot you" }] } }, 422);

let directory = await signed(account, bailey, { action: "directory", radius: "nationwide" });
assert.equal(directory.activities[0].imageDataUrl, "");
assert.equal(directory.profiles.find((member) => member.email === alex.email).photoDataUrl, "");
const queued = await moderate("list");
assert.equal(queued.images.length, 1);
const image = queued.images[0];
const imageRef = { ownerId: image.owner_id, digest: image.digest };
assert.equal((await moderate("image", imageRef)).image, png);
await moderate("approve-image", imageRef);
directory = await signed(account, bailey, { action: "directory", radius: "nationwide" });
assert.equal(directory.activities[0].imageDataUrl, png);

const memberEvent = { id: "event-1", ownerEmail: alex.email, title: "Saturday social", location: "City Park",
  zip: "30677", date: "2027-02-13", time: "16:00", sport: "both", imageDataUrl: png };
const eventEdit = { ...memberEvent, title: "Sunday social", date: "2027-02-14", time: "17:30", editedAt: "2026-12-02T18:00:00Z" };
const eventDeletion = { collection: "memberEvents", id: memberEvent.id, ownerEmail: alex.email };
const stateSave = (member, appState) => signed(account, member, { action: "save_app_state", appState });
const eventInDirectory = async () => (await signed(account, bailey, { action: "directory", radius: "nationwide" }))
  .activities.find((item) => item.id === memberEvent.id);
await stateSave(alex, { profiles: [profile(alex.email, { photoDataUrl: png })], memberEvents: [memberEvent] });
await stateSave(casey, { memberEvents: [{ ...eventEdit, title: "Different author" }], memberPostDeletions: [eventDeletion] });
assert.equal((await eventInDirectory()).title, memberEvent.title);
const reserveEvent = { action: "reserve", ownerEmail: alex.email, eventId: memberEvent.id };
await api(reservations, reserveEvent, 401);
const reserved = await signed(reservations, bailey, reserveEvent);
assert.equal(reserved.reservations[0].title, memberEvent.title);
assert.equal((await signed(reservations, bailey, reserveEvent)).reservations.length, 1);
assert.deepEqual((await signed(reservations, casey, { action: "list" })).reservations, []);
const eventAttendees = { action: "attendees", eventId: memberEvent.id };
const cancelEvent = { ...reserveEvent, action: "cancel" };
await api(reservations, eventAttendees, 401);
await signed(reservations, bailey, { ...eventAttendees, ownerEmail: alex.email }, 404);
await signed(reservations, casey, eventAttendees, 404);
assert.deepEqual((await signed(reservations, alex, eventAttendees)).attendees, ["@birdie"]);
await signed(reservations, casey, reserveEvent);
await signed(reservations, alex, { ...cancelEvent, memberEmail: bailey.email });
assert.deepEqual((await signed(reservations, alex, eventAttendees)).attendees, ["@birdie", "Casey P."]);
assert.deepEqual((await signed(reservations, bailey, cancelEvent)).reservations, []);
assert.deepEqual((await signed(reservations, bailey, cancelEvent)).reservations, []);
assert.deepEqual((await signed(reservations, alex, eventAttendees)).attendees, ["Casey P."]);
await signed(reservations, casey, cancelEvent);
assert.deepEqual((await signed(reservations, alex, eventAttendees)).attendees, []);
await signed(reservations, bailey, reserveEvent);
await stateSave(alex, { profiles: [profile(alex.email, { photoDataUrl: png })], memberEvents: [eventEdit] });
await stateSave(alex, { profiles: [profile(alex.email, { photoDataUrl: png })], memberEvents: [memberEvent] });
const edited = await eventInDirectory();
assert.equal(edited.title, eventEdit.title);
assert.equal(edited.date || edited.day, eventEdit.date);
assert.equal(edited.time, eventEdit.time);
assert.equal(edited.imageDataUrl, png);
assert.equal((await signed(reservations, bailey, { action: "list" })).reservations[0].title, eventEdit.title);
await stateSave(alex, { profiles: [profile(alex.email, { photoDataUrl: png })], memberEvents: [], memberPostDeletions: [eventDeletion] });
await stateSave(alex, { profiles: [profile(alex.email, { photoDataUrl: png })], memberEvents: [eventEdit] });
assert.equal(await eventInDirectory(), undefined);
assert.deepEqual((await signed(reservations, bailey, { action: "list" })).reservations, []);
await signed(reservations, alex, eventAttendees, 404);
await signed(reservations, bailey, reserveEvent, 404);
assert.ok((await signed(account, bailey, { action: "directory", radius: "nationwide" })).activities.some((item) => item.id === game.id));

const brokerCalls = [];
const vapid = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" });
const vapidPublic = Buffer.concat([Buffer.from([4]), Buffer.from(vapid.x, "base64url"), Buffer.from(vapid.y, "base64url")]);
env.CLUB_SOCIETY_WEB_PUSH_KEYS = JSON.stringify({ publicKey: vapidPublic.toString("base64url"), privateKey: vapid.d });
const browserKey = createECDH("prime256v1");
const browserPublic = browserKey.generateKeys();
const authSecret = Buffer.from("local-auth-bytes");
const recipientSubscriptions = {
  alex: "https://fcm.googleapis.com/fcm/send/alex",
  bailey: "https://fcm.googleapis.com/fcm/send/bailey",
};
const subscriptionFor = (endpoint) => ({ endpoint, keys: { p256dh: browserPublic.toString("base64url"), auth: authSecret.toString("base64url") } });
await signed(alerts, bailey, { action: "push_subscribe", subscription: subscriptionFor("https://fcm.googleapis.com.test.invalid/send/test") }, 400);
await signed(alerts, bailey, { action: "push_subscribe", subscription: subscriptionFor(recipientSubscriptions.bailey) });
await signed(alerts, alex, { action: "push_subscribe", subscription: subscriptionFor(recipientSubscriptions.alex) });
assert.equal((await signed(alerts, casey, { action: "push_status", endpoint: recipientSubscriptions.alex })).enabled, false);

const apnsKeyPair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
env.CLUB_SOCIETY_APNS_KEY = JSON.stringify({
  keyId: "TESTKEY001", teamId: "TESTTEAM01",
  privateKey: apnsKeyPair.privateKey.export({ format: "pem", type: "pkcs8" }),
});
const appleCalls = [];
const alexDevice = { installation: randomUUID(), deviceToken: "ab".repeat(32) };
const baileyDevice = { installation: randomUUID(), deviceToken: "cd".repeat(32) };
const deviceAction = (member, action, device) => signed(nativePush, member, { action, ...device });
await api(nativePush, { action: "enable", ...alexDevice }, 401);
await signed(nativePush, alex, { action: "enable", ...alexDevice, deviceToken: "invalid" }, 400);
assert.equal((await deviceAction(alex, "status", alexDevice)).available, true);
assert.equal((await deviceAction(alex, "refresh", alexDevice)).enabled, false);
await deviceAction(alex, "enable", alexDevice);
await deviceAction(bailey, "enable", baileyDevice);
assert.equal((await deviceAction(casey, "status", alexDevice)).enabled, false);
assert.equal((await deviceAction(casey, "refresh", alexDevice)).enabled, false);
await deviceAction(casey, "disable", alexDevice);
assert.equal((await deviceAction(alex, "status", alexDevice)).enabled, true);

const originalFetch = globalThis.fetch;
globalThis.fetch = async (endpoint, request) => {
  if (endpoint.startsWith("https://api.push.apple.com/3/device/")) {
    const token = new URL(endpoint).pathname.split("/").at(-1);
    assert.equal(request.headers["apns-topic"], "com.paddleandpin.clubsociety");
    assert.equal(request.headers["apns-push-type"], "alert");
    assert.equal(request.redirect, "manual");
    const jwt = request.headers.Authorization.replace("bearer ", "");
    const [header, claims, signature] = jwt.split(".");
    assert.deepEqual(JSON.parse(Buffer.from(header, "base64url")), { alg: "ES256", kid: "TESTKEY001" });
    assert.equal(JSON.parse(Buffer.from(claims, "base64url")).iss, "TESTTEAM01");
    assert.ok(verify("sha256", Buffer.from(`${header}.${claims}`),
      { key: apnsKeyPair.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")));
    appleCalls.push({ token, body: JSON.parse(request.body) });
    return new Response(null, { status: 200 });
  }
  assert.ok(Object.values(recipientSubscriptions).includes(endpoint));
  assert.equal(new Headers(request.headers).get("Content-Encoding"), "aes128gcm");
  assert.equal(request.redirect, "manual");
  const bytes = Buffer.from(request.body);
  const salt = bytes.subarray(0, 16);
  const serverKey = bytes.subarray(21, 21 + bytes[20]);
  const encrypted = bytes.subarray(21 + bytes[20]);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), browserPublic, serverKey]);
  const input = hkdfSync("sha256", browserKey.computeSecret(serverKey), authSecret, keyInfo, 32);
  const contentKey = hkdfSync("sha256", input, salt, "Content-Encoding: aes128gcm\0", 16);
  const nonce = hkdfSync("sha256", input, salt, "Content-Encoding: nonce\0", 12);
  const cipher = createDecipheriv("aes-128-gcm", Buffer.from(contentKey), Buffer.from(nonce));
  cipher.setAuthTag(encrypted.subarray(-16));
  const plaintext = Buffer.concat([cipher.update(encrypted.subarray(0, -16)), cipher.final()]);
  const delimiter = plaintext.lastIndexOf(2);
  brokerCalls.push({ endpoint, ...JSON.parse(plaintext.subarray(0, delimiter).toString()) });
  return new Response(null, { status: 201 });
};
const pushEvent = { ...memberEvent, id: "event-push", title: "Sunday Pickleball Social", date: "2099-02-13" };
await stateSave(alex, { memberEvents: [pushEvent] });
const pushRsvp = { action: "reserve", ownerEmail: alex.email, eventId: pushEvent.id, title: "Untrusted title" };
const pushCancel = { ...pushRsvp, action: "cancel" };
await Promise.all([signed(reservations, bailey, pushRsvp), signed(reservations, bailey, pushRsvp)]);
await Promise.all([signed(reservations, bailey, pushCancel), signed(reservations, bailey, pushCancel)]);
await signed(reservations, alex, pushRsvp);
await signed(reservations, alex, pushCancel);
await signed(reservations, bailey, { ...pushRsvp, eventId: "missing-event" }, 404);
const rsvpBody = "Someone RSVP’d for your event.\nSunday Pickleball Social";
const cancelBody = "Someone canceled their event RSVP.\nSunday Pickleball Social";
assert.deepEqual(brokerCalls, [rsvpBody, cancelBody].map((body) => ({
  endpoint: recipientSubscriptions.alex, title: "Club Society", body, url: "/?app=1",
})));
assert.deepEqual(appleCalls, [rsvpBody, cancelBody].map((body) => ({
  token: alexDevice.deviceToken, body: { aps: { alert: { title: "Club Society", body }, sound: "default" } },
})));
await signed(reservations, casey, pushRsvp);
await signed(connections, alex, { action: "block", targetEmail: casey.email });
await signed(reservations, casey, pushCancel);
await signed(reservations, casey, pushRsvp, 409);
await signed(connections, alex, { action: "unblock", targetEmail: casey.email });
assert.equal(brokerCalls.length, 3, "Blocked cancellations and new RSVP attempts do not send web push");
assert.equal(appleCalls.length, 3, "Blocked cancellations and new RSVP attempts do not send Apple push");
brokerCalls.length = 0;
appleCalls.length = 0;

const validMessage = { action: "send", targetEmail: bailey.email, body: "Would you like to play at four?", messageId: randomUUID() };
await signed(safety, alex, { ...validMessage, body: "send me your verification code" }, 422);
await signed(safety, alex, validMessage, 201);
await signed(safety, alex, validMessage);
const messages = (await signed(safety, bailey, { action: "messages" })).messages;
assert.equal(messages.length, 1);
assert.equal(messages[0].incoming, true);
assert.equal((await signed(safety, alex, { action: "messages" })).messages[0].name, "@birdie");
const countAlerts = async (member) => (await signed(alerts, member, { action: "unread" })).unread;
await api(alerts, { action: "unread" }, 401);
assert.deepEqual(await countAlerts(alex), { messages: 0, connections: 0 });
assert.deepEqual(await countAlerts(bailey), { messages: 1, connections: 0 });
assert.equal(messages[0].unread, true);
assert.equal((await signed(safety, alex, { action: "messages" })).messages[0].unread, false);
await signed(alerts, casey, { action: "read", ids: [messages[0].id] });
assert.equal((await countAlerts(bailey)).messages, 1);
await signed(alerts, bailey, { action: "read", ids: [messages[0].id] });
assert.equal((await countAlerts(bailey)).messages, 0);
assert.equal((await signed(safety, bailey, { action: "messages" })).messages[0].unread, false);
assert.deepEqual(brokerCalls, [{ endpoint: recipientSubscriptions.bailey, title: "Club Society", body: "You have a new private message.", url: "/?app=1&inbox=messages" }]);
const report = { action: "report", targetEmail: alex.email, kind: "message", contentId: messages[0].id, reason: "Privacy or safety" };
await signed(safety, casey, report, 404);
const recorded = await signed(safety, bailey, report, 201);
await signed(safety, bailey, report, 409);
const evidence = (await moderate("list")).reports;
assert.equal(evidence[0].evidence, validMessage.body);
await moderate("hide", { reportId: recorded.reportId });
assert.equal((await signed(safety, bailey, { action: "messages" })).messages.length, 0);

const postReference = { kind: "game", id: game.id, title: "Untrusted title" };
const aboutGame = { action: "send", targetEmail: alex.email, body: "Is there a spot left?", messageId: randomUUID(), post: postReference };
await signed(safety, casey, { ...aboutGame, post: { ...postReference, id: "unknown" } }, 404);
await signed(safety, casey, aboutGame, 201);
const [postReply] = (await signed(safety, alex, { action: "messages" })).messages;
assert.equal(postReply.incoming, true);
assert.deepEqual(postReply.post, { kind: "game", id: game.id, title: game.title });
await signed(safety, alex, { ...aboutGame, targetEmail: casey.email, body: "Yes, see you there.", messageId: randomUUID() }, 201);
const caseyThread = (await signed(safety, casey, { action: "messages" })).messages;
assert.equal(caseyThread.length, 2);
assert.ok(caseyThread.every((message) => message.post.title === game.title));

assert.equal((await countAlerts(alex)).messages, 1);
assert.deepEqual(brokerCalls.at(-1), { endpoint: recipientSubscriptions.alex, title: "Club Society", body: "You have a new reply about a post.", url: "/?app=1&inbox=messages" });
const pending = await signed(connections, alex, { action: "request", targetEmail: bailey.email });
await signed(connections, alex, { action: "request", targetEmail: bailey.email });
assert.equal(brokerCalls.length, 3);
assert.deepEqual(appleCalls, [
  { token: baileyDevice.deviceToken, body: { aps: { alert: { title: "Club Society", body: "You have a new private message." }, sound: "default" }, inbox: "messages" } },
  { token: alexDevice.deviceToken, body: { aps: { alert: { title: "Club Society", body: "You have a new reply about a post." }, sound: "default" }, inbox: "messages" } },
  { token: baileyDevice.deviceToken, body: { aps: { alert: { title: "Club Society", body: "You have a new Play Partner request." }, sound: "default" }, inbox: "connections" } },
]);
await deviceAction(bailey, "disable", baileyDevice);
assert.equal((await deviceAction(bailey, "status", baileyDevice)).enabled, false);
assert.deepEqual(brokerCalls.at(-1), { endpoint: recipientSubscriptions.bailey, title: "Club Society", body: "You have a new Play Partner request.", url: "/?app=1&inbox=connections" });
assert.deepEqual(await countAlerts(bailey), { messages: 0, connections: 1 });
assert.deepEqual(pending.connections.map(({ direction, status }) => ({ direction, status })), [{ direction: "outgoing", status: "pending" }]);
await signed(connections, alex, { action: "approve", targetEmail: bailey.email }, 409);
const crossed = await signed(connections, bailey, { action: "request", targetEmail: alex.email });
assert.deepEqual(crossed.connections.map(({ direction, status }) => ({ direction, status })), [{ direction: "incoming", status: "pending" }]);

await signed(alerts, alex, { action: "seen_connections", requests: crossed.connections });
assert.equal((await countAlerts(bailey)).connections, 1);
await signed(alerts, bailey, { action: "seen_connections", requests: crossed.connections });
assert.equal((await countAlerts(bailey)).connections, 0);
assert.equal((await signed(connections, bailey, { action: "list" })).connections[0].unread, false);
await signed(alerts, bailey, { action: "push_unsubscribe", endpoint: recipientSubscriptions.bailey });
assert.equal((await signed(alerts, bailey, { action: "push_status", endpoint: recipientSubscriptions.bailey })).enabled, false);
const profileDetails = { bio: "Up for a round. Available Fridays.", interests: ["Golf"], pickleballLevel: "Novice (2.5)", handicap: "Under 10" };
await stateSave(alex, { profiles: [profile(alex.email, { ...profileDetails, photoDataUrl: png, phone: "555-0123" })] });
const accepted = await signed(connections, bailey, { action: "approve", targetEmail: alex.email });
assert.equal(accepted.connections[0].status, "approved");
assert.deepEqual(accepted.connections[0].profile, profileDetails);
await stateSave(alex, { profiles: [profile(alex.email, { ...profileDetails, discoverable: false })] });
assert.equal((await signed(connections, bailey, { action: "list" })).connections[0].profile, null);
assert.equal((await signed(connections, alex, { action: "list" })).connections[0].status, "approved");
const blocked = await signed(connections, bailey, { action: "block", targetEmail: alex.email });
assert.equal(blocked.connections.length, 0);
assert.equal(blocked.blocked[0].email, alex.email);
await signed(safety, alex, { ...validMessage, messageId: randomUUID() }, 403);
await signed(safety, bailey, { ...validMessage, targetEmail: alex.email, messageId: randomUUID() }, 403);
await signed(connections, alex, { action: "request", targetEmail: bailey.email }, 403);
assert.equal((await signed(account, bailey, { action: "directory", radius: "nationwide" })).activities.length, 0);
assert.equal((await signed(account, alex, { action: "directory", radius: "nationwide" })).profiles.some((row) => row.email === bailey.email), false);
await signed(connections, bailey, { action: "unblock", targetEmail: alex.email });
await signed(safety, alex, { ...validMessage, messageId: randomUUID() }, 201);

const event = { eventName: "Club doubles", participants: ["Alex", "Bailey"], matches: [{ playerA: "Alex", playerB: "Bailey" }] };
await signed(hostedEvent, alex, { action: "save", event: { ...event, eventName: "I will kill you" } }, 422);
const hosted = await signed(hostedEvent, alex, { action: "save", event });
await signed(hostedEvent, bailey, { action: "join", eventKey: hosted.event.joinCode });
await signed(account, bailey, { action: "save_app_state", appState: {
  profiles: [profile(bailey.email), profile(alex.email)],
  societyFavorites: ["alex", "other"],
  clubGroups: [{ id: "cached", ownerEmail: alex.email, remoteCopy: true }, { id: "keep", ownerEmail: bailey.email }],
} });
const deletion = { action: "delete_account", confirmation: "DELETE", password };
await signed(account, alex, { ...deletion, confirmation: "" }, 400);
await signed(account, alex, { ...deletion, password: "incorrect" }, 401);
await signed(account, alex, deletion);
await signed(account, alex, { action: "directory" }, 401);
await api(account, { action: "signin", email: alex.email, password }, 401);
assert.equal((await signed(safety, bailey, { action: "messages" })).messages.length, 0);
await signed(hostedEvent, bailey, { action: "get", eventId: hosted.event.id }, 403);
assert.equal(brokerCalls.length, 3);
assert.equal(appleCalls.length, 3);
globalThis.fetch = originalFetch;
for (const table of ["member_apns_devices", "member_push_subscriptions", "member_messages", "member_reports", "member_hidden_content", "member_connections", "member_review_images", "member_hosted_events", "member_hosted_event_members"]) {
  assert.equal(database.prepare(`SELECT count(*) AS count FROM ${table}`).get().count, 0, table);
}
const remaining = JSON.parse(database.prepare("SELECT app_state_json FROM club_members WHERE email=?").get(bailey.email).app_state_json);
assert.ok(remaining.clubGroups.some((group) => group.id === "keep"));
assert.equal(remaining.clubGroups.some((group) => group.id === "cached"), false);
assert.equal(remaining.profiles.length, 1);
assert.equal((await createMember("Alex")).email, alex.email);
await signed(account, alex, deletion, 401);

console.log("Member safety passed with isolated SQLite data. No live accounts, email, messages, or reports were created.");
