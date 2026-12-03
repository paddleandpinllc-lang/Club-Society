const topic = "com.paddleandpin.clubsociety";
const applePushUrl = "https://api.push.apple.com/3/device/";
let cachedAuthorization;

export function apnsCredentials(env) {
  try {
    const { keyId, teamId, privateKey } = JSON.parse(env.CLUB_SOCIETY_APNS_KEY || "{}");
    if (/^[A-Z0-9]{10}$/.test(keyId) && /^[A-Z0-9]{10}$/.test(teamId)
      && typeof privateKey === "string" && privateKey.includes("-----BEGIN PRIVATE KEY-----")) {
      return { keyId, teamId, privateKey };
    }
  } catch {
    // Native push is optional for unconfigured deployments.
  }
  return null;
}

export function apnsDeviceToken(value) {
  // Apple documents this as variable-length binary data.
  return typeof value === "string" && /^(?:[0-9a-f]{2}){16,128}$/i.test(value) ? value.toLowerCase() : "";
}

function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

async function makeProviderToken({ keyId, teamId, privateKey }, issuedAt) {
  const keyBytes = Uint8Array.from(atob(privateKey.replace(/-----[^-]+-----|\s/g, "")), (value) => value.charCodeAt(0));
  const signingKey = await crypto.subtle.importKey("pkcs8", keyBytes, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const encode = (value) => base64Url(new TextEncoder().encode(JSON.stringify(value)));
  const unsigned = `${encode({ alg: "ES256", kid: keyId })}.${encode({ iss: teamId, iat: issuedAt })}`;
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signingKey, new TextEncoder().encode(unsigned));
  return `${unsigned}.${base64Url(new Uint8Array(signature))}`;
}

function providerToken(keys) {
  const issuedAt = Math.floor(Date.now() / 1000);
  if (cachedAuthorization?.privateKey === keys.privateKey && cachedAuthorization.keyId === keys.keyId
    && cachedAuthorization.teamId === keys.teamId && issuedAt - cachedAuthorization.issuedAt < 3000) {
    return cachedAuthorization.token;
  }
  const token = makeProviderToken(keys, issuedAt).catch((error) => {
    if (cachedAuthorization?.token === token) cachedAuthorization = null;
    throw error;
  });
  cachedAuthorization = { ...keys, issuedAt, token };
  return token;
}

export async function sendApplePush(db, keys, sender, recipient, copy) {
  const { results } = await db.prepare(`SELECT p.device_token,p.updated_at FROM member_apns_devices p
    JOIN club_members target ON target.id=p.member_id
    WHERE target.email=? AND target.id NOT IN (SELECT target_id FROM member_hidden_content WHERE kind='member')
    AND NOT EXISTS (SELECT 1 FROM member_blocks WHERE
      (blocker_email=? AND blocked_email=target.email) OR (blocker_email=target.email AND blocked_email=?))
    ORDER BY p.updated_at DESC LIMIT 10`).bind(recipient, sender.email, sender.email).all();
  if (!results.length) return;
  const jwt = await providerToken(keys);
  const body = JSON.stringify({
    aps: { alert: { title: "Club Society", body: copy.body }, sound: "default" },
    inbox: copy.section,
  });
  const requests = results.map(async ({ device_token, updated_at }) => {
    const token = apnsDeviceToken(device_token);
    if (!token) return;
    const response = await fetch(applePushUrl + token, {
      method: "POST",
      headers: {
        Authorization: `bearer ${jwt}`,
        "Content-Type": "application/json",
        "apns-topic": topic,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-expiration": String(Math.floor(Date.now() / 1000) + 3600),
      },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
    });
    if (response.ok) {
      console.info("Apple push accepted", response.status);
      return;
    }
    const { reason, timestamp } = await response.json().catch(() => ({}));
    if ((response.status === 410 && (!Number.isFinite(timestamp) || updated_at <= timestamp))
      || (response.status === 400 && reason === "BadDeviceToken")) {
      await db.prepare("DELETE FROM member_apns_devices WHERE device_token=? AND updated_at=?").bind(token, updated_at).run();
    } else {
      console.warn("Apple push service returned", response.status, /^[A-Za-z0-9]{1,60}$/.test(reason) ? reason : "");
    }
  });
  const outcomes = await Promise.allSettled(requests);
  for (const outcome of outcomes) {
    if (outcome.status !== "rejected") continue;
    const error = outcome.reason;
    const detail = String(error?.message || "")
      .replace(/https?:\/\/[^\s]+/g, "[URL]")
      .replace(/[a-z\d_-]{30,}/gi, "[redacted]")
      .slice(0, 160);
    console.warn("Apple push transport failed", error?.name || "Error", detail);
  }
}
