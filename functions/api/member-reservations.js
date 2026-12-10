import { hasObjectionableContent } from "../../lib/member-content.mjs";
import { queueMemberAlert } from "../../lib/member-alerts.mjs";
import { authorizeMember, ensureSafetyTables, findMemberPost, memberDisplayName, memberEmail, shortText } from "../../lib/member-safety.mjs";

const eligibleEventOwner = (eventId) => "owner.id NOT IN (SELECT target_id FROM member_hidden_content WHERE kind='member') AND "
  + eventId + " NOT IN (SELECT content_id FROM member_hidden_content WHERE target_id=owner.id AND kind='event') "
  + "AND NOT EXISTS (SELECT 1 FROM member_blocks b WHERE (b.blocker_email=viewer.email AND b.blocked_email=owner.email) "
  + "OR (b.blocker_email=owner.email AND b.blocked_email=viewer.email))";

export async function onRequestPost(context) {
  const { request, env } = context;
  const body = await request.json().catch(() => null);
  const db = env.DB;
  if (!body || !db) return reply({ error: "Event reservations are unavailable." }, body ? 503 : 400);
  const { action } = body;
  if (!["list", "reserve", "cancel", "attendees"].includes(action)) return reply({ error: "Unknown reservation action." }, 400);
  try {
    const member = await authorizeMember(db, body);
    if (!member) return reply({ error: "Sign in again to use event reservations." }, 401);
    await ensureSafetyTables(db);
    const token = shortText(body.syncToken, 300);
    const eventId = shortText(body.eventId, 120);
    const ownerEmail = memberEmail(body.ownerEmail);
    if (action === "attendees") {
      if (!eventId) return reply({ error: "Choose one of your events." }, 400);
      return await eventAttendees(db, member.id, token, eventId);
    }
    if (action !== "list" && (!eventId || !ownerEmail)) return reply({ error: "Choose a member event." }, 400);
    const owner = action === "list" ? null : await db.prepare(
      "SELECT id,email,app_state_json, EXISTS (SELECT 1 FROM member_hidden_content "
      + "WHERE (target_id=club_members.id AND kind='event' AND content_id=?) OR (target_id=? AND kind='member')) AS alert_hidden "
      + "FROM club_members WHERE email=?",
    ).bind(eventId, member.id, ownerEmail).first();
    if (action === "reserve") {
      const event = owner && activeEvent(owner, eventId);
      if (!event) return reply({ error: "This event is no longer available for RSVPs." }, 404);
      const saved = await db.prepare(
        "INSERT OR IGNORE INTO member_event_reservations (member_id,owner_id,event_id) "
        + "SELECT viewer.id,owner.id,?1 FROM club_members viewer, club_members owner "
        + "WHERE viewer.id=?2 AND viewer.sync_token=?3 AND owner.id=?4 AND owner.app_state_json IS ?5 AND "
        + eligibleEventOwner("?1"),
      ).bind(eventId, member.id, token, owner.id, owner.app_state_json).run();
      if (saved.meta.changes && owner.id !== member.id && !owner.alert_hidden) {
        queueMemberAlert(context, member, owner.email, "eventRsvp", event.title || event.name);
      }
    } else if (action === "cancel" && owner) {
      const canceled = await db.prepare(
        "DELETE FROM member_event_reservations WHERE member_id=?1 AND event_id=?2 "
        + "AND owner_id=?3 "
        + "AND EXISTS (SELECT 1 FROM club_members WHERE id=?1 AND sync_token=?4)",
      ).bind(member.id, eventId, owner.id, token).run();
      if (canceled.meta.changes && owner.id !== member.id && !owner.alert_hidden) {
        const event = visibleEvent(owner, eventId);
        if (event) queueMemberAlert(context, member, owner.email, "eventRsvpCanceled", event.title || event.name);
      }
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
    if (action === "reserve" && !reservations.some((item) => item.id === eventId && item.ownerEmail === ownerEmail)) {
      return reply({ error: "The event changed or is unavailable. Refresh Events and try again." }, 409);
    }
    return reply({ ok: true, reservations });
  } catch (error) {
    console.error("Member reservations failed", error?.name);
    return reply({ error: "Event reservations are temporarily unavailable. Try again." }, 503);
  }
}

async function eventAttendees(db, memberId, token, eventId) {
  const owner = await db.prepare("SELECT id,email,app_state_json FROM club_members WHERE id=? AND sync_token=?")
    .bind(memberId, token).first();
  if (!owner || !visibleEvent(owner, eventId)) return reply({ error: "This event is unavailable." }, 404);
  const { results } = await db.prepare(
    "SELECT viewer.email,viewer.first_name,viewer.last_name,viewer.app_state_json FROM member_event_reservations r "
    + "JOIN club_members viewer ON viewer.id=r.member_id JOIN club_members owner ON owner.id=r.owner_id "
    + "WHERE owner.id=? AND owner.sync_token=? AND r.event_id=? "
    + "AND viewer.id NOT IN (SELECT target_id FROM member_hidden_content WHERE kind='member') AND "
    + eligibleEventOwner("r.event_id"),
  ).bind(memberId, token, eventId).all();
  const attendees = results.map(memberDisplayName).sort((a, b) => a.localeCompare(b));
  return reply({ ok: true, attendees });
}

function visibleEvent(owner, id) {
  const event = findMemberPost(owner, "event", id);
  return event && event.published !== false && !hasObjectionableContent(event) ? event : null;
}

function activeEvent(owner, id) {
  const event = visibleEvent(owner, id);
  const today = new Date().toISOString().slice(0, 10);
  return event && /^\d{4}-\d{2}-\d{2}$/.test(event.date) && event.date >= today ? event : null;
}

function reply(body, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
