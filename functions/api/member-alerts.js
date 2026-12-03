import { pushEndpoint, pushPublicKey, pushSubscription, unreadMemberActivity } from "../../lib/member-alerts.mjs";
import { authorizeMember, ensureSafetyTables, memberEmail, shortText } from "../../lib/member-safety.mjs";

export async function onRequestPost({ request, env }) {
  const body = await request.json().catch(() => null);
  if (!body || !env.DB) return reply({ error: "Member alerts are unavailable." }, body ? 503 : 400);
  try {
    const db = env.DB;
    const member = await authorizeMember(db, body);
    if (!member) return reply({ error: "Sign in again to manage notifications." }, 401);
    await ensureSafetyTables(db);
    if (body.action === "unread") {
      return reply({ ok: true, unread: await unreadMemberActivity(db, member), pushPublicKey: pushPublicKey(env) });
    }
    if (body.action === "read") {
      const ids = Array.isArray(body.ids)
        ? body.ids.slice(0, 90).filter((id) => typeof id === "string" && /^[\da-f-]{36}$/i.test(id))
        : [];
      if (ids.length) {
        await db.prepare(`UPDATE member_messages SET read_at=CURRENT_TIMESTAMP
          WHERE recipient_id=? AND read_at IS NULL AND id IN (${ids.map(() => "?").join(",")})`)
          .bind(member.id, ...ids).run();
      }
      return reply({ ok: true, unread: await unreadMemberActivity(db, member) });
    }
    if (body.action === "seen_connections") {
      const requests = Array.isArray(body.requests) ? body.requests.slice(0, 90) : [];
      const markSeen = requests.filter((item) => memberEmail(item?.email) && typeof item?.updatedAt === "string")
        .map((item) => db.prepare(`UPDATE member_connections SET seen_at=CURRENT_TIMESTAMP
          WHERE target_email=? AND requester_email=? AND updated_at=? AND status='pending' AND seen_at IS NULL`)
          .bind(member.email, memberEmail(item.email), shortText(item.updatedAt, 32)));
      if (markSeen.length) await db.batch(markSeen);
      return reply({ ok: true, unread: await unreadMemberActivity(db, member) });
    }
    const endpoint = pushEndpoint(body.subscription?.endpoint || body.endpoint);
    if (!endpoint) return reply({ error: "This device’s push subscription is invalid." }, 400);
    if (body.action === "push_status") {
      const row = await db.prepare("SELECT 1 FROM member_push_subscriptions WHERE endpoint=? AND member_id=?")
        .bind(endpoint, member.id).first();
      return reply({ ok: true, enabled: Boolean(row) });
    }
    if (body.action === "push_subscribe") {
      if (!pushPublicKey(env)) return reply({ error: "Push notifications are temporarily unavailable." }, 503);
      const subscription = pushSubscription(body.subscription);
      if (!subscription) return reply({ error: "This device’s push subscription is invalid." }, 400);
      await db.prepare(`INSERT INTO member_push_subscriptions(endpoint,member_id,p256dh,auth,updated_at)
        SELECT ?,id,?,?,? FROM club_members WHERE id=? AND sync_token=?
        ON CONFLICT(endpoint) DO UPDATE SET member_id=excluded.member_id,p256dh=excluded.p256dh,
          auth=excluded.auth,updated_at=excluded.updated_at WHERE
          excluded.p256dh=member_push_subscriptions.p256dh AND excluded.auth=member_push_subscriptions.auth`)
        .bind(subscription.endpoint, subscription.p256dh, subscription.auth, Date.now(), member.id, body.syncToken).run();
      const saved = await db.prepare("SELECT 1 FROM member_push_subscriptions WHERE endpoint=? AND member_id=? AND p256dh=? AND auth=?")
        .bind(endpoint, member.id, subscription.p256dh, subscription.auth).first();
      return saved ? reply({ ok: true, enabled: true }) : reply({ error: "The subscription could not be saved. Try turning notifications off and on." }, 409);
    }
    if (body.action === "push_unsubscribe") {
      await db.prepare("DELETE FROM member_push_subscriptions WHERE endpoint=? AND member_id=?").bind(endpoint, member.id).run();
      return reply({ ok: true, enabled: false });
    }
    return reply({ error: "Unknown member alert action." }, 400);
  } catch (error) {
    console.error("Member alerts failed", error?.name);
    return reply({ error: "Member alerts are temporarily unavailable." }, 503);
  }
}

function reply(body, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
