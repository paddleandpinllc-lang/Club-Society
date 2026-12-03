import { queueMemberAlert } from "../../lib/member-alerts.mjs";
import { CONTENT_NOTICE, hasObjectionableContent } from "../../lib/member-content.mjs";
import { authorizeMember, ensureSafetyTables, findMemberPost, findReportedContent, memberDisplayName, memberEmail, shortText } from "../../lib/member-safety.mjs";

const reportKinds = new Set(["profile", "dating", "game", "match", "round", "event", "group", "lesson", "message"]);
const reportReasons = new Set(["Harassment or threats", "Hate or discrimination", "Explicit content", "Spam or scam", "Privacy or safety", "Other"]);
const blockedPair = `EXISTS (SELECT 1 FROM member_blocks
  WHERE (blocker_email=? AND blocked_email=?) OR (blocker_email=? AND blocked_email=?))`;
const hiddenMember = "SELECT target_id FROM member_hidden_content WHERE kind='member'";
const postKinds = new Set(["game", "match", "round", "event", "group"]);

export async function onRequestPost(context) {
  const { request, env } = context;
  const body = await request.json().catch(() => null);
  if (!body || !env.DB) return reply({ error: "The request could not be processed." }, body ? 503 : 400);
  try {
    if (body.action === "moderation") return await moderate(request, env, body);
    const member = await authorizeMember(env.DB, body);
    if (!member) return reply({ error: "Sign in again to use member safety features." }, 401);
    await ensureSafetyTables(env.DB);
    if (body.action === "report") return await fileReport(env.DB, member, body);
    if (body.action === "messages") return await listMessages(env.DB, member, body);
    if (body.action === "send") return await sendMessage(context, member, body);
    return reply({ error: "Unknown safety action." }, 400);
  } catch (error) {
    console.error("Member safety request failed", error?.name);
    return reply({ error: "The request could not be completed. Please try again." }, 503);
  }
}

async function fileReport(db, member, body) {
  const kind = shortText(body.kind, 20);
  const contentId = ["profile", "dating"].includes(kind) ? "" : shortText(body.contentId, 150);
  const reason = shortText(body.reason, 60);
  const details = shortText(body.details, 1500);
  if (!reportKinds.has(kind) || !reportReasons.has(reason) || (!contentId && !["profile", "dating"].includes(kind))) {
    return reply({ error: "Choose a reason and an item to report." }, 400);
  }
  const target = await db.prepare("SELECT id,email,first_name,last_name,app_state_json FROM club_members WHERE email=?")
    .bind(memberEmail(body.targetEmail)).first();
  if (!target || target.id === member.id) return reply({ error: "This member is unavailable for reporting." }, 404);
  let evidence;
  if (kind === "message") {
    const message = await db.prepare("SELECT body FROM member_messages WHERE id=? AND sender_id=? AND recipient_id=?")
      .bind(contentId, target.id, member.id).first();
    evidence = message?.body ?? null;
  } else {
    evidence = findReportedContent(target, kind, contentId);
  }
  if (evidence === null) return reply({ error: "That content is no longer available to report." }, 404);
  const id = crypto.randomUUID();
  const saved = await db.prepare(`INSERT INTO member_reports (id,reporter_id,target_id,kind,content_id,reason,details,evidence)
    SELECT ?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM club_members WHERE id=?)
    AND EXISTS (SELECT 1 FROM club_members WHERE id=?)
    AND (SELECT COUNT(*) FROM member_reports WHERE reporter_id=? AND created_at >= datetime('now','-1 day')) < 20
    AND NOT EXISTS (SELECT 1 FROM member_reports WHERE reporter_id=? AND target_id=? AND kind=? AND content_id=? AND status='open')`)
    .bind(id, member.id, target.id, kind, contentId, reason, details, shortText(evidence, 1500),
      member.id, target.id, member.id, member.id, target.id, kind, contentId).run();
  if (!saved.meta.changes) return reply({ error: "You have already reported this item or reached the daily report limit." }, 409);
  return reply({ ok: true, reportId: id }, 201);
}

async function listMessages(db, member, body) {
  const before = shortText(body.before, 36);
  const cursor = before ? await db.prepare("SELECT id,created_at FROM member_messages WHERE id=? AND (sender_id=? OR recipient_id=?)")
    .bind(before, member.id, member.id).first() : null;
  if (before && !cursor) return reply({ error: "Refresh the inbox to load older messages." }, 404);
  const { results } = await db.prepare(`SELECT msg.id, msg.sender_id, msg.body, msg.created_at, msg.post_context, msg.read_at,
      other.email,other.first_name,other.last_name,other.app_state_json
    FROM member_messages msg JOIN club_members other
      ON other.id=CASE WHEN msg.sender_id=? THEN msg.recipient_id ELSE msg.sender_id END
    WHERE (msg.sender_id=? OR msg.recipient_id=?)
      AND other.id NOT IN (${hiddenMember})
      AND ? NOT IN (${hiddenMember})
      AND NOT EXISTS (SELECT 1 FROM member_blocks
        WHERE (blocker_email=? AND blocked_email=other.email) OR (blocker_email=other.email AND blocked_email=?))
      AND NOT EXISTS (SELECT 1 FROM member_hidden_content
        WHERE target_id=msg.sender_id AND kind='message' AND content_id=msg.id)
      AND (? IS NULL OR (msg.created_at,msg.id)<(?,?))
    ORDER BY msg.created_at DESC,msg.id DESC LIMIT 101`)
    .bind(member.id, member.id, member.id, member.id, member.email, member.email,
      cursor?.created_at ?? null, cursor?.created_at ?? null, cursor?.id ?? null).all();
  const nextBefore = results.length > 100 ? results[99].id : "";
  const messages = results.slice(0, 100).filter((row) => !hasObjectionableContent({ body: row.body })).map((row) => ({
    id: row.id, email: row.email, name: memberDisplayName(row), body: row.body,
    incoming: row.sender_id !== member.id, createdAt: row.created_at.replace(" ", "T") + "Z",
    post: row.post_context ? JSON.parse(row.post_context) : null,
    unread: row.sender_id !== member.id && row.read_at == null,
  }));
  return reply({ ok: true, messages, nextBefore });
}

async function getMessagePost(db, member, target, reference) {
  const kind = shortText(reference?.kind, 20);
  const id = shortText(reference?.id, 150);
  if (!postKinds.has(kind) || !id) return null;
  const recipient = await db.prepare("SELECT id,email,app_state_json FROM club_members WHERE email=?").bind(target).first();
  if (!recipient) return null;
  const prior = await db.prepare(`SELECT post_context FROM member_messages
    WHERE ((sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?))
    AND json_extract(post_context,'$.kind')=? AND json_extract(post_context,'$.id')=? LIMIT 1`)
    .bind(member.id, recipient.id, recipient.id, member.id, kind, id).first();
  if (prior) return JSON.parse(prior.post_context);
  const post = findMemberPost(recipient, kind, id);
  const groupMembers = [post?.members, post?.invitees].flatMap((list) => Array.isArray(list) ? list : []);
  if (!post || post.published === false || hasObjectionableContent(post)
    || (kind === "group" && post.visibility === "private" && !groupMembers.some((email) => memberEmail(email) === member.email))) return null;
  const hidden = await db.prepare("SELECT 1 FROM member_hidden_content WHERE target_id=? AND kind=? AND content_id=?")
    .bind(recipient.id, kind, id).first();
  return hidden ? null : { kind, id, title: shortText(post.title || post.course || post.name || "Member post", 140) };
}

async function sendMessage(context, member, body) {
  const db = context.env.DB;
  const text = shortText(body.body, 2001);
  if (!text || text.length > 2000) return reply({ error: "Enter a message up to 2,000 characters." }, 400);
  if (hasObjectionableContent({ body: text })) return reply({ error: CONTENT_NOTICE }, 422);
  const target = memberEmail(body.targetEmail);
  if (!target || target === member.email) return reply({ error: "Choose another member." }, 400);
  const id = shortText(body.messageId, 36);
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) return reply({ error: "Invalid message reference." }, 400);
  const post = body.post ? await getMessagePost(db, member, target, body.post) : null;
  if (body.post && !post) return reply({ error: "This post is unavailable. Start a new conversation to message the member directly." }, 404);
  const postContext = post ? JSON.stringify(post) : null;
  const saved = await db.prepare(`INSERT INTO member_messages (id,sender_id,recipient_id,body,post_context,created_at)
    SELECT ?,sender.id,recipient.id,?,?,strftime('%Y-%m-%d %H:%M:%f','now') FROM club_members sender, club_members recipient
    WHERE sender.id=? AND sender.sync_token=? AND recipient.email=?
      AND sender.id NOT IN (${hiddenMember}) AND recipient.id NOT IN (${hiddenMember})
      AND NOT ${blockedPair}
      AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(recipient.app_state_json) THEN recipient.app_state_json ELSE '{}' END, '$.profiles')
        WHERE lower(json_extract(value,'$.email'))=recipient.email AND json_extract(value,'$.allowMessages')=0)
    ON CONFLICT(id) DO NOTHING`)
    .bind(id, text, postContext, member.id, body.syncToken, target, member.email, target, target, member.email).run();
  if (saved.meta.changes) {
    queueMemberAlert(context, member, target, post ? "post" : "message");
    return reply({ ok: true, messageId: id }, 201);
  }
  const existing = await db.prepare(`SELECT msg.id FROM member_messages msg JOIN club_members recipient ON recipient.id=msg.recipient_id
    WHERE msg.id=? AND msg.sender_id=? AND msg.body=? AND recipient.email=? AND msg.post_context IS ?`)
    .bind(id, member.id, text, target, postContext).first();
  return existing ? reply({ ok: true, messageId: id }) : reply({ error: "This member is unavailable for messages." }, 403);
}

async function moderate(request, env, body) {
  const key = env.CLUB_SOCIETY_MODERATION_KEY;
  if (!key) return reply({ error: "Moderation access is not configured." }, 503);
  const supplied = request.headers.get("Authorization");
  if (!supplied || !await sameSecret(supplied, `Bearer ${key}`)) return reply({ error: "Moderation access denied." }, 401);
  const db = env.DB;
  await ensureSafetyTables(db);
  if (body.command === "list") {
    const results = await db.batch([
      db.prepare("SELECT * FROM member_reports WHERE status='open' ORDER BY created_at LIMIT 100"),
      db.prepare("SELECT owner_id, digest, created_at FROM member_review_images WHERE status='pending' ORDER BY created_at LIMIT 100"),
    ]);
    return reply({ ok: true, reports: results[0].results, images: results[1].results });
  }
  if (body.command === "image") {
    const row = await db.prepare("SELECT image_data FROM member_review_images WHERE owner_id=? AND digest=? AND status='pending'")
      .bind(Number(body.ownerId), shortText(body.digest, 64)).first();
    return row ? reply({ ok: true, image: row.image_data }) : reply({ error: "Image is no longer pending." }, 404);
  }
  if (["approve-image", "reject-image"].includes(body.command)) {
    const status = body.command === "approve-image" ? "approved" : "rejected";
    const saved = await db.prepare("UPDATE member_review_images SET status=?, image_data='' WHERE owner_id=? AND digest=? AND status='pending'")
      .bind(status, Number(body.ownerId), shortText(body.digest, 64)).run();
    return saved.meta.changes ? reply({ ok: true }) : reply({ error: "Image is no longer pending." }, 404);
  }
  if (["hide", "dismiss", "restrict"].includes(body.command)) {
    const id = shortText(body.reportId, 36);
    const status = body.command === "dismiss" ? "dismissed" : "actioned";
    const commands = [];
    if (body.command !== "dismiss") {
      const restricted = body.command === "restrict";
      commands.push(db.prepare(`INSERT OR IGNORE INTO member_hidden_content (target_id,kind,content_id)
        SELECT target_id,${restricted ? "'member',''" : "kind,content_id"} FROM member_reports WHERE id=? AND status='open'`).bind(id));
    }
    commands.push(db.prepare("UPDATE member_reports SET status=?,resolved_at=CURRENT_TIMESTAMP WHERE id=? AND status='open'").bind(status, id));
    const result = await db.batch(commands);
    return result.at(-1).meta.changes ? reply({ ok: true }) : reply({ error: "Report is no longer open." }, 404);
  }
  return reply({ error: "Unknown moderation action." }, 400);
}

async function sameSecret(first, second) {
  const hash = async (value) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  const [left, right] = await Promise.all([hash(first), hash(second)]);
  return left.reduce((difference, byte, index) => difference | (byte ^ right[index]), 0) === 0;
}

function reply(body, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
