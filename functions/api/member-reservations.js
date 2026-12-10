import { hasObjectionableContent } from "../../lib/member-content.mjs";
import { authorizeMember, ensureSafetyTables, findMemberPost, memberEmail, shortText } from "../../lib/member-safety.mjs";

const eligibleEventOwner = (eventId) => "owner.id NOT IN (SELECT target_id FROM member_hidden_content WHERE kind='member') AND "
  + eventId + " NOT IN (SELECT content_id FROM member_hidden_content WHERE target_id=owner.id AND kind='event') "
  + "AND NOT EXISTS (SELECT 1 FROM member_blocks b WHERE (b.blocker_email=viewer.email AND b.blocked_email=owner.email) "
  + "OR (b.blocker_email=owner.email AND b.blocked_email=viewer.email))";

export async function onRequestPost({ request, env }) {
  const body = await request.json().catch(() => null);
  const db = env.DB;
  if (!body || !db) return reply({ error: "Event reservations are unavailable." }, body ? 503 : 400);
  const { action } = body;
  if (action !== "list" && action !== "reserve") return reply({ error: "Unknown reservation action." }, 400);
  try {
    const member = await authorizeMember(db, body);
    if (!member) return reply({ error: "Sign in again to use event reservations." }, 401);
    await ensureSafetyTables(db);
    const token = shortText(body.syncToken, 300);
    if (action === "reserve") {
      const eventId = shortText(body.eventId, 120);
      const ownerEmail = memberEmail(body.ownerEmail);
      if (!eventId || !ownerEmail) return reply({ error: "Choose a member event." }, 400);
      const owner = await db.prepare("SELECT id,email,app_state_json FROM club_members WHERE email=?").bind(ownerEmail).first();
      const event = owner && activeEvent(owner, eventId);
      if (!event) return reply({ error: "This event is no longer available for RSVPs." }, 404);
      await db.prepare(
        "INSERT OR IGNORE INTO member_event_reservations (member_id,owner_id,event_id) "
        + "SELECT viewer.id,owner.id,?1 FROM club_members viewer, club_members owner "
        + "WHERE viewer.id=?2 AND viewer.sync_token=?3 AND owner.id=?4 AND owner.app_state_json IS ?5 AND "
        + eligibleEventOwner("?1"),
      ).bind(eventId, member.id, token, owner.id, owner.app_state_json).run();
    }
    const { results } = await db.prepare(
      "SELECT r.event_id,owner.email,owner.app_state_json FROM member_event_reservations r "
      + "JOIN club_members viewer ON viewer.id=r.member_id JOIN club_members owner ON owner.id=r.owner_id "
      + "WHERE viewer.id=? AND viewer.sync_token=? AND " + eligibleEventOwner("r.event_id"),
    ).bind(member.id, token).all();
    const reservations = results.map((row) => {
      const event = activeEvent(row, row.event_id);
      return event ? {
        id: row.event_id, ownerEmail: row.email, title: shortText(event.title || event.name, 180),
        date: event.date, time: shortText(event.time, 30), location: shortText(event.location || event.venue, 220),
      } : null;
    }).filter(Boolean).sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
    if (action === "reserve" && !reservations.some((item) => item.id === body.eventId && item.ownerEmail === memberEmail(body.ownerEmail))) {
      return reply({ error: "The event changed or is unavailable. Refresh Events and try again." }, 409);
    }
    return reply({ ok: true, reservations });
  } catch (error) {
    console.error("Member reservations failed", error?.name);
    return reply({ error: "Event reservations are temporarily unavailable. Try again." }, 503);
  }
}

function activeEvent(owner, id) {
  const event = findMemberPost(owner, "event", id);
  const today = new Date().toISOString().slice(0, 10);
  return event && /^\d{4}-\d{2}-\d{2}$/.test(event.date) && event.date >= today
    && event.published !== false && !hasObjectionableContent(event) ? event : null;
}

function reply(body, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
