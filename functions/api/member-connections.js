import { queueMemberAlert } from "../../lib/member-alerts.mjs";
import { hasObjectionableContent } from "../../lib/member-content.mjs";
import { array, authorizeMember, ensureSafetyTables, memberDisplayName, memberEmail, savedMemberProfile, shortText } from "../../lib/member-safety.mjs";

export async function onRequestPost(context) {
  const { request, env } = context;
  const body = await request.json().catch(() => null);
  if (!body || !env.DB) return reply({ error: "Member connections are unavailable." }, body ? 503 : 400);
  try {
    const db = env.DB;
    const member = await authorizeMember(db, body);
    if (!member) return reply({ error: "Sign in again." }, 401);
    await ensureSafetyTables(db);
    const target = memberEmail(body.targetEmail);
    const action = body.action || "list";
    if (action !== "list" && (!target || target === member.email)) return reply({ error: "Choose another member." }, 400);
    const eligiblePair = `SELECT 1 FROM club_members AS target, club_members AS viewer
      WHERE target.email=? AND viewer.id=? AND viewer.sync_token=?
      AND target.id NOT IN (SELECT target_id FROM member_hidden_content WHERE kind='member')
      AND viewer.id NOT IN (SELECT target_id FROM member_hidden_content WHERE kind='member')
      AND NOT EXISTS (SELECT 1 FROM member_blocks WHERE
        (blocker_email=target.email AND blocked_email=viewer.email) OR (blocked_email=target.email AND blocker_email=viewer.email))`;
    const removed = db.prepare(`DELETE FROM member_connections WHERE
      (requester_email=? AND target_email=?) OR (requester_email=? AND target_email=?)`)
      .bind(member.email, target, target, member.email);

    if (action === "block") {
      const applied = await db.batch([
        db.prepare(`INSERT OR IGNORE INTO member_blocks (blocker_email,blocked_email)
          SELECT ?,? WHERE EXISTS (SELECT 1 FROM club_members WHERE email=?) AND EXISTS (SELECT 1 FROM club_members WHERE id=? AND sync_token=?)`)
          .bind(member.email, target, target, member.id, body.syncToken),
        removed,
        db.prepare("SELECT 1 FROM member_blocks WHERE blocker_email=? AND blocked_email=?").bind(member.email, target),
      ]);
      if (!applied[2].results.length) return reply({ error: "This member is unavailable." }, 404);
    } else if (action === "unblock") {
      await db.prepare("DELETE FROM member_blocks WHERE blocker_email=? AND blocked_email=?").bind(member.email, target).run();
    } else if (action === "request") {
      const result = await db.prepare(`INSERT INTO member_connections (requester_email,target_email,updated_at)
        SELECT ?,?,strftime('%Y-%m-%d %H:%M:%f','now') WHERE EXISTS (${eligiblePair})
          AND NOT EXISTS (SELECT 1 FROM member_connections WHERE requester_email=? AND target_email=? AND status IN ('pending','approved'))
        ON CONFLICT(requester_email,target_email) DO UPDATE SET status='pending',updated_at=excluded.updated_at,seen_at=NULL
        WHERE member_connections.status='declined'`)
        .bind(member.email, target, target, member.id, body.syncToken, target, member.email).run();
      if (result.meta.changes) queueMemberAlert(context, member, target, "connection");
      else if (!await db.prepare(eligiblePair).bind(target, member.id, body.syncToken).first()) return reply({ error: "This member is unavailable for connections." }, 403);
    } else if (action === "approve" || action === "decline") {
      const status = action === "approve" ? "approved" : "declined";
      const result = await db.prepare(`UPDATE member_connections SET status=?,updated_at=CURRENT_TIMESTAMP
        WHERE requester_email=? AND target_email=? AND status='pending' AND EXISTS (${eligiblePair})`)
        .bind(status, target, member.email, target, member.id, body.syncToken).run();
      if (!result.meta.changes && !await db.prepare("SELECT 1 FROM member_connections WHERE requester_email=? AND target_email=? AND status=?")
        .bind(target, member.email, status).first()) return reply({ error: "This request is no longer available." }, 409);
    } else if (action === "remove") {
      await removed.run();
    } else if (action !== "list") {
      return reply({ error: "Unknown connection action." }, 400);
    }
    const rows = await db.batch([
      db.prepare(`SELECT c.requester_email,c.target_email,c.status,c.updated_at,c.seen_at,m.first_name,m.last_name,m.email,m.app_state_json,
        EXISTS (SELECT 1 FROM member_hidden_content WHERE target_id=m.id AND kind='profile') AS profile_hidden
        FROM member_connections c JOIN club_members m ON m.email=CASE WHEN c.requester_email=? THEN c.target_email ELSE c.requester_email END
        WHERE (c.requester_email=? OR c.target_email=?) AND m.id NOT IN (SELECT target_id FROM member_hidden_content WHERE kind='member')
        AND ? NOT IN (SELECT target_id FROM member_hidden_content WHERE kind='member') AND NOT EXISTS (SELECT 1 FROM member_blocks b
          WHERE (b.blocker_email=m.email AND b.blocked_email=?) OR (b.blocked_email=m.email AND b.blocker_email=?))`)
        .bind(member.email, member.email, member.email, member.id, member.email, member.email),
      db.prepare(`SELECT m.email,m.first_name,m.last_name,m.app_state_json FROM member_blocks b
        JOIN club_members m ON m.email=b.blocked_email WHERE b.blocker_email=? ORDER BY b.created_at DESC`).bind(member.email),
    ]);
    return reply({
      ok: true,
      connections: rows[0].results.map((row) => ({
        email: row.email, name: memberDisplayName(row), status: row.status,
        direction: row.target_email === member.email ? "incoming" : "outgoing",
        updatedAt: row.updated_at,
        unread: row.target_email === member.email && row.status === "pending" && row.seen_at == null,
        allowMessages: savedMemberProfile(row).allowMessages !== false,
        profile: connectionProfile(row),
      })),
      blocked: rows[1].results.map((row) => ({ email: row.email, name: memberDisplayName(row) })),
    });
  } catch (error) {
    console.error("Member connections failed", error?.name);
    return reply({ error: "Member connections are temporarily unavailable." }, 503);
  }
}

function connectionProfile(row) {
  if (row.status !== "approved" || row.profile_hidden) return null;
  const profile = savedMemberProfile(row);
  if (profile.discoverable !== true || hasObjectionableContent(profile)) return null;
  return {
    interests: array(profile.interests).filter((value) => typeof value === "string").slice(0, 12)
      .map((interest) => shortText(interest, 48)).filter((interest) => interest && !hasObjectionableContent(interest, "name")),
    pickleballLevel: shortText(profile.pickleballLevel, 56),
    handicap: shortText(profile.handicap, 56),
    bio: shortText(profile.bio, 400),
  };
}

function reply(body, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
