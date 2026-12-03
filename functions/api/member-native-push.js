import { apnsCredentials, apnsDeviceToken } from "../../lib/member-apns.mjs";
import { authorizeMember, ensureSafetyTables } from "../../lib/member-safety.mjs";

export async function onRequestPost({ request, env }) {
  const body = await request.json().catch(() => null);
  if (!body || !env.DB) return reply({ error: "iPhone notifications are unavailable." }, body ? 503 : 400);
  try {
    const db = env.DB;
    const member = await authorizeMember(db, body);
    if (!member) return reply({ error: "Sign in again to manage notifications." }, 401);
    const installation = typeof body.installation === "string" ? body.installation.toLowerCase() : "";
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(installation)) {
      return reply({ error: "This iPhone installation is invalid." }, 400);
    }
    await ensureSafetyTables(db);
    if (body.action === "disable") {
      await db.prepare("DELETE FROM member_apns_devices WHERE installation_id=? AND member_id=?")
        .bind(installation, member.id).run();
      return reply({ ok: true, enabled: false });
    }
    const available = Boolean(apnsCredentials(env));
    if (body.action === "status") {
      const record = await db.prepare("SELECT 1 FROM member_apns_devices WHERE installation_id=? AND member_id=?")
        .bind(installation, member.id).first();
      return reply({ ok: true, available, enabled: Boolean(record) });
    }
    if (!["enable", "refresh"].includes(body.action)) return reply({ error: "Unknown notification action." }, 400);
    if (!available) return reply({ error: "iPhone notifications are temporarily unavailable." }, 503);
    const token = apnsDeviceToken(body.deviceToken);
    if (!token) return reply({ error: "This iPhone’s Apple Push token is invalid." }, 400);
    const now = Date.now();
    if (body.action === "refresh") {
      const { meta } = await db.prepare(`UPDATE OR IGNORE member_apns_devices SET device_token=?,updated_at=?
        WHERE installation_id=? AND member_id=? AND EXISTS (SELECT 1 FROM club_members WHERE id=? AND sync_token=?)`)
        .bind(token, now, installation, member.id, member.id, body.syncToken).run();
      return reply({ ok: true, enabled: meta.changes > 0 });
    }
    const authorized = "EXISTS (SELECT 1 FROM club_members WHERE id=? AND sync_token=?)";
    const records = await db.batch([
      db.prepare(`DELETE FROM member_apns_devices WHERE device_token=? AND installation_id<>? AND ${authorized}`)
        .bind(token, installation, member.id, body.syncToken),
      db.prepare(`INSERT INTO member_apns_devices(installation_id,device_token,member_id,updated_at)
        SELECT ?,?,id,? FROM club_members WHERE id=? AND sync_token=?
        ON CONFLICT(installation_id) DO UPDATE SET device_token=excluded.device_token,
          member_id=excluded.member_id,updated_at=excluded.updated_at`)
        .bind(installation, token, now, member.id, body.syncToken),
    ]);
    return records[1].meta.changes > 0 ? reply({ ok: true, enabled: true }) : reply({ error: "Sign in again to enable notifications." }, 401);
  } catch (error) {
    console.error("Native member push failed", error?.name);
    return reply({ error: "iPhone notifications are temporarily unavailable." }, 503);
  }
}

function reply(body, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
