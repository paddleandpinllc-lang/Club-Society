import { buildPushPayload } from "@block65/webcrypto-web-push";
import { memberEmail, shortText } from "./member-safety.mjs";
import { apnsCredentials, sendApplePush } from "./member-apns.mjs";

const alertCopy = {
  message: { body: "You have a new private message.", section: "messages" },
  post: { body: "You have a new reply about a post.", section: "messages" },
  connection: { body: "You have a new Play Partner request.", section: "connections" },
  eventRsvp: { body: "Someone RSVP’d for your event." },
  eventRsvpCanceled: { body: "Someone canceled their event RSVP." },
};

function readPushKeys(env) {
  try {
    const keys = JSON.parse(env.CLUB_SOCIETY_WEB_PUSH_KEYS || "{}");
    if (/^B[A-Za-z0-9_-]{86}$/.test(keys.publicKey) && /^[A-Za-z0-9_-]{43}$/.test(keys.privateKey)) {
      return { ...keys, subject: "mailto:feedback@clubsocietyapp.com" };
    }
  } catch {
    // Unconfigured deployments still provide the in-app badge.
  }
  return null;
}

export function pushPublicKey(env) {
  return readPushKeys(env)?.publicKey || "";
}

export function pushEndpoint(value) {
  if (typeof value !== "string" || value.length > 2048) return "";
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) return "";
    const host = url.hostname;
    const knownProvider = (host === "fcm.googleapis.com" && url.pathname.startsWith("/fcm/send/"))
      || (host === "updates.push.services.mozilla.com" && url.pathname.startsWith("/wpush/"))
      || host.endsWith(".push.apple.com") || host.endsWith(".notify.windows.com");
    return knownProvider ? url.href : "";
  } catch {
    return "";
  }
}

export function pushSubscription(value) {
  const endpoint = pushEndpoint(value?.endpoint);
  const { p256dh, auth } = value?.keys || {};
  if (!endpoint || typeof p256dh !== "string" || typeof auth !== "string"
    || !/^B[A-Za-z0-9_-]{86}$/.test(p256dh) || !/^[A-Za-z0-9_-]{22}$/.test(auth)) return null;
  return { endpoint, p256dh, auth };
}

export async function unreadMemberActivity(db, member) {
  // Apply the same block and moderation rules as Message Center.
  const eligible = `other.id NOT IN (SELECT target_id FROM member_hidden_content WHERE kind='member')
    AND ?1 NOT IN (SELECT target_id FROM member_hidden_content WHERE kind='member')
    AND NOT EXISTS (SELECT 1 FROM member_blocks WHERE
      (blocker_email=other.email AND blocked_email=?2) OR (blocker_email=?2 AND blocked_email=other.email))`;
  const result = await db.prepare(`SELECT
    (SELECT count(*) FROM member_messages msg JOIN club_members other ON other.id=msg.sender_id
      WHERE msg.recipient_id=?1 AND msg.read_at IS NULL AND ${eligible}
      AND NOT EXISTS (SELECT 1 FROM member_hidden_content WHERE
        target_id=msg.sender_id AND kind='message' AND content_id=msg.id)) AS messages,
    (SELECT count(*) FROM member_connections c JOIN club_members other ON other.email=c.requester_email
      WHERE c.target_email=?2 AND c.status='pending' AND c.seen_at IS NULL AND ${eligible}) AS connections`)
    .bind(member.id, member.email).first();
  return result;
}

export function queueMemberAlert(context, sender, targetEmail, kind, eventTitle = "") {
  const template = alertCopy[kind];
  if (!template) return;
  const title = shortText(eventTitle, 120).replace(/\s+/g, " ");
  const copy = title ? { ...template, body: `${template.body}\n${title}` } : template;
  const keys = readPushKeys(context.env);
  const appleKeys = apnsCredentials(context.env);
  const recipient = memberEmail(targetEmail);
  const db = context.env.DB;
  const deliveries = [];
  if (keys) deliveries.push(sendPush(db, keys, sender, recipient, copy));
  if (appleKeys) deliveries.push(sendApplePush(db, appleKeys, sender, recipient, copy));
  if (deliveries.length) {
    context.waitUntil?.(Promise.allSettled(deliveries).then((results) => {
      if (results.some((result) => result.status === "rejected")) console.warn("Member push delivery failed.");
    }));
  }
}

async function sendPush(db, vapid, sender, recipient, copy) {
  const { results } = await db.prepare(`SELECT p.endpoint,p.p256dh,p.auth,p.updated_at FROM member_push_subscriptions p
    JOIN club_members target ON target.id=p.member_id
    WHERE target.email=? AND target.id NOT IN (SELECT target_id FROM member_hidden_content WHERE kind='member')
    AND NOT EXISTS (SELECT 1 FROM member_blocks WHERE
      (blocker_email=? AND blocked_email=target.email) OR (blocker_email=target.email AND blocked_email=?))
    ORDER BY p.updated_at DESC LIMIT 10`).bind(recipient, sender.email, sender.email).all();
  const data = JSON.stringify({
    title: "Club Society", body: copy.body, url: copy.section ? `/?app=1&inbox=${copy.section}` : "/?app=1",
  });
  await Promise.allSettled(results.map(async ({ endpoint, p256dh, auth, updated_at }) => {
    if (!pushEndpoint(endpoint)) return;
    const payload = await buildPushPayload({ data, options: { ttl: 3600 } },
      { endpoint, expirationTime: null, keys: { p256dh, auth } }, vapid);
    const response = await fetch(endpoint, { ...payload, redirect: "manual", signal: AbortSignal.timeout(8000) });
    if ([404, 410].includes(response.status)) {
      await db.prepare("DELETE FROM member_push_subscriptions WHERE endpoint=? AND updated_at=?").bind(endpoint, updated_at).run();
    } else if (!response.ok) {
      console.warn("Member push service returned", response.status);
    }
  }));
}
