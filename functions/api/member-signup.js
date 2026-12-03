import { CONTENT_NOTICE, hasObjectionableContent } from "../../lib/member-content.mjs";
import { memberPostCollections, mergeMemberPostState } from "../../lib/member-posts.mjs";
import { blockedMemberEmails, ensureSafetyTables, hostedEventTables, memberImageStatements, ownedContent, publicModeration, savedMemberProfile } from "../../lib/member-safety.mjs";

const APP_ORIGINS = new Set([
  "https://clubsociety.app",
  "https://www.clubsociety.app",
  "https://clubsocietyapp.com",
  "https://www.clubsocietyapp.com",
  "https://club-society.pages.dev",
]);
const ZIP_COORDINATE_CACHE = new Map();

function corsHeadersFor(request) {
  const origin = request.headers.get("Origin");
  return {
    "Access-Control-Allow-Origin": APP_ORIGINS.has(origin) ? origin : "https://clubsociety.app",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

export async function onRequest(context) {
  const { request, env } = context;
  const corsHeaders = corsHeadersFor(request);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (request.method === "GET") {
    return getMemberByToken(request, env, corsHeaders);
  }

  if (request.method !== "POST") {
    return json({ ok: false, error: "Method not allowed" }, 405, corsHeaders);
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, error: "Invalid JSON body" }, 400, corsHeaders);
  }
  if (!payload || typeof payload !== "object") return json({ ok: false, error: "Invalid JSON body" }, 400, corsHeaders);

  if (payload.action === "directory") {
    const directoryError = validateDirectoryRequest(payload);
    if (directoryError) return json({ ok: false, error: directoryError }, 400, corsHeaders);
    return getMemberDirectory(payload, env, corsHeaders);
  }

  const validationError = validateSignup(payload);
  if (payload.action === "signin") {
    const signinError = validateSignin(payload);
    if (signinError) return json({ ok: false, error: signinError }, 400, corsHeaders);
    return signInMember(payload, env, corsHeaders);
  }
  if (payload.action === "save_app_state") {
    const syncError = validateAppStateSave(payload);
    if (syncError) return json({ ok: false, error: syncError }, 400, corsHeaders);
    return saveMemberAppState(payload, env, corsHeaders);
  }
  if (payload.action === "forgot_password") {
    const resetError = validatePasswordResetRequest(payload);
    if (resetError) return json({ ok: false, error: resetError }, 400, corsHeaders);
    return sendPasswordReset(payload, request, env, corsHeaders);
  }
  if (payload.action === "reset_password") {
    const resetError = validatePasswordReset(payload);
    if (resetError) return json({ ok: false, error: resetError }, 400, corsHeaders);
    return resetMemberPassword(payload, env, corsHeaders);
  }
  if (payload.action === "delete_account") return deleteMemberAccount(payload, env, corsHeaders);

  if (validationError) return json({ ok: false, error: validationError }, 400, corsHeaders);
  if (!env.DB) return json({ ok: false, error: "Database binding DB is not configured" }, 500, corsHeaders);

  const member = normalizeMember(payload);
  const signupState = memberOwnedState(sanitizeAppState(payload.appState), member.email);
  if (hasObjectionableContent(member) || hasObjectionableContent(signupState)) {
    return json({ ok: false, error: CONTENT_NOTICE }, 422, corsHeaders);
  }
  const token = await makeToken(member.email);
  const profileLink = makeProfileLink(request, env, token);
  let signupStep = "starting signup";

  try {
    signupStep = "checking member database";
    await ensureMemberTable(env.DB);
    signupStep = "creating sync token";
    const syncToken = await makeToken(`${member.email}:sync`);
    signupStep = "saving member";
    const created = await insertMember(env.DB, member, token, payload.password, syncToken, signupState);
    if (!created.meta.changes) {
      return json({ ok: false, error: "An account already exists. Sign in or reset your password." }, 409, corsHeaders);
    }

    let emailResult = { sent: false, warning: "" };
    try {
      signupStep = "sending confirmation email";
      emailResult = await sendConfirmationEmail(env, member, profileLink);
    } catch (error) {
      console.error("Club Society confirmation email failed", error);
      emailResult = { sent: false, warning: "Signup saved, but the verification email failed to send." };
    }
    return json({
      ok: true,
      message: emailResult.sent ? "Signup saved and confirmation email sent" : "Signup saved",
      emailSent: emailResult.sent,
      emailWarning: emailResult.warning || "",
      profileLink,
      syncToken,
    }, 200, corsHeaders);
  } catch (error) {
    console.error("Club Society member signup failed", signupStep, error);
    return json({ ok: false, error: `Server error while ${signupStep}` }, 500, corsHeaders);
  }
}

async function getMemberByToken(request, env, corsHeaders) {
  if (!env.DB) return json({ ok: false, error: "Database binding DB is not configured" }, 500, corsHeaders);

  const token = new URL(request.url).searchParams.get("token");
  if (!token) return json({ ok: false, error: "Missing profile token" }, 400, corsHeaders);

  try {
    await ensureMemberTable(env.DB);
    const result = await env.DB.prepare(`
      SELECT first_name, last_name, email, phone, gender, age, sport, city, state, zip
      FROM club_members
      WHERE completion_token = ?
      LIMIT 1
    `).bind(token).first();

    if (!result) return json({ ok: false, error: "Profile link not found" }, 404, corsHeaders);

    await env.DB.prepare(`
      UPDATE club_members
      SET email_verified_at = COALESCE(email_verified_at, CURRENT_TIMESTAMP),
          updated_at = CURRENT_TIMESTAMP
      WHERE completion_token = ?
    `).bind(token).run();

    return json({
      ok: true,
      member: {
        firstName: result.first_name || "",
        lastName: result.last_name || "",
        email: result.email || "",
        phone: result.phone || "",
        gender: result.gender || "",
        age: result.age || "",
        sport: result.sport || "both",
        city: result.city || "Watkinsville",
        state: result.state || "GA",
        zip: result.zip || "30677",
      },
    }, 200, corsHeaders);
  } catch (error) {
    console.error("Club Society profile token lookup failed", error);
    return json({ ok: false, error: "Server error while loading profile" }, 500, corsHeaders);
  }
}

async function signInMember(payload, env, corsHeaders) {
  if (!env.DB) return json({ ok: false, error: "Database binding DB is not configured" }, 500, corsHeaders);

  const email = cleanEmail(payload.email);
  try {
    await ensureMemberTable(env.DB);
    const result = await env.DB.prepare(`
      SELECT id, first_name, last_name, email, phone, gender, age, sport, city, state, zip, password_hash, email_verified_at, app_state_json
      FROM club_members
      WHERE email = ?
      LIMIT 1
    `).bind(email).first();

    if (!result) {
      return json({ ok: false, error: "That email and password did not match." }, 401, corsHeaders);
    }

    if (!result.password_hash) {
      return json({
        ok: false,
        error: "This account exists, but no password has been set yet. Use Forgot password to set one.",
        needsPasswordSetup: true,
      }, 409, corsHeaders);
    }

    const passwordOk = await verifyPassword(payload.password, result.password_hash);
    if (!passwordOk) {
      return json({ ok: false, error: "That email and password did not match." }, 401, corsHeaders);
    }

    const syncToken = await makeToken(`${email}:sync`);
    const session = await env.DB.prepare(`
      UPDATE club_members
      SET sync_token = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND password_hash = ?
    `).bind(syncToken, result.id, result.password_hash).run();
    if (!session.meta.changes) return json({ ok: false, error: "Sign in again." }, 401, corsHeaders);

    return json({
      ok: true,
      emailVerified: Boolean(result.email_verified_at),
      syncToken,
      appState: memberOwnedState(safeJsonParse(result.app_state_json, {}), email),
      member: {
        firstName: result.first_name || "",
        lastName: result.last_name || "",
        email: result.email || "",
        phone: result.phone || "",
        gender: result.gender || "",
        age: result.age || "",
        sport: result.sport || "both",
        city: result.city || "Watkinsville",
        state: result.state || "GA",
        zip: result.zip || "30677",
      },
    }, 200, corsHeaders);
  } catch (error) {
    console.error("Club Society sign-in failed", error);
    return json({ ok: false, error: "Server error while signing in" }, 500, corsHeaders);
  }
}

async function sendPasswordReset(payload, request, env, corsHeaders) {
  const email = cleanEmail(payload.email);

  try {
    if (!env.DB) {
      return json({ ok: true, message: "If that email exists, reset instructions will be sent." }, 200, corsHeaders);
    }

    await ensureMemberTable(env.DB);
    const result = await env.DB.prepare(`
      SELECT first_name, last_name, email
      FROM club_members
      WHERE email = ?
      LIMIT 1
    `).bind(email).first();

    if (result) {
      const resetToken = await makeToken(`${result.email}:password-reset`);
      const resetExpiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      await env.DB.prepare(`
        UPDATE club_members
        SET password_reset_token = ?, password_reset_expires_at = ?, updated_at = CURRENT_TIMESTAMP
        WHERE email = ?
      `).bind(resetToken, resetExpiresAt, result.email).run();
      const resetLink = makePasswordResetLink(request, env, resetToken, result.email);
      await sendPasswordResetEmail(env, {
        firstName: result.first_name || "",
        lastName: result.last_name || "",
        email: result.email,
      }, resetLink);
    }

    return json({ ok: true, message: "If that email exists, reset instructions will be sent." }, 200, corsHeaders);
  } catch (error) {
    console.error("Club Society password reset request failed", error);
    return json({ ok: false, error: "Server error while starting password reset" }, 500, corsHeaders);
  }
}

async function resetMemberPassword(payload, env, corsHeaders) {
  if (!env.DB) return json({ ok: false, error: "Database binding DB is not configured" }, 500, corsHeaders);
  try {
    await ensureMemberTable(env.DB);
    const token = cleanText(payload.token);
    const member = await env.DB.prepare(`
      SELECT id FROM club_members
      WHERE password_reset_token = ? AND datetime(password_reset_expires_at) > CURRENT_TIMESTAMP
      LIMIT 1
    `).bind(token).first();
    if (!member) return json({ ok: false, error: "This password reset link is invalid or has expired. Request a new link." }, 400, corsHeaders);
    const passwordHash = await hashPassword(payload.password);
    await env.DB.prepare(`
      UPDATE club_members
      SET password_hash = ?, password_reset_token = NULL, password_reset_expires_at = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).bind(passwordHash, member.id).run();
    return json({ ok: true }, 200, corsHeaders);
  } catch (error) {
    console.error("Club Society password reset failed", error);
    return json({ ok: false, error: "Server error while resetting password" }, 500, corsHeaders);
  }
}

async function saveMemberAppState(payload, env, corsHeaders) {
  if (!env.DB) return json({ ok: false, error: "Database binding DB is not configured" }, 500, corsHeaders);

  const email = cleanEmail(payload.email);
  const syncToken = cleanText(payload.syncToken);
  const incoming = memberOwnedState(sanitizeAppState(payload.appState), email);

  try {
    await ensureMemberTable(env.DB);
    if (hasObjectionableContent(incoming)) return json({ ok: false, error: CONTENT_NOTICE }, 422, corsHeaders);
    await ensureSafetyTables(env.DB);
    for (let attempt = 0; attempt < 3; attempt++) {
      const member = await env.DB.prepare(`
        SELECT id, app_state_json FROM club_members WHERE email = ? AND sync_token = ? LIMIT 1
      `).bind(email, syncToken).first();
      if (!member) return json({ ok: false, error: "Cloud sync is not authorized" }, 401, corsHeaders);

      const saved = memberOwnedState(safeJsonParse(member.app_state_json, {}), email);
      const posts = mergeMemberPostState(saved, incoming, email);
      const appState = { ...incoming, ...posts };
      const serialized = JSON.stringify(appState);
      const update = env.DB.prepare(`
        UPDATE club_members
        SET app_state_json = ?, app_state_updated_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND sync_token = ? AND app_state_json IS ?
      `).bind(serialized, member.id, syncToken, member.app_state_json);
      const images = await memberImageStatements(env.DB, { ...member, email }, appState, syncToken, serialized);
      const [updated] = await env.DB.batch([update, ...images]);
      if (updated.meta.changes) return json({ ok: true, savedAt: new Date().toISOString() }, 200, corsHeaders);
    }
    return json({ ok: false, error: "App data changed during sync. Try again." }, 409, corsHeaders);
  } catch (error) {
    console.error("Club Society app-state save failed", error);
    return json({ ok: false, error: "Server error while saving app data" }, 500, corsHeaders);
  }
}

async function deleteMemberAccount(payload, env, corsHeaders) {
  if (!env.DB) return json({ ok: false, error: "Account deletion is temporarily unavailable." }, 503, corsHeaders);
  const email = cleanEmail(payload.email);
  const token = cleanText(payload.syncToken);
  if (payload.confirmation !== "DELETE" || !email || !token || typeof payload.password !== "string" || !payload.password || payload.password.length > 1024) {
    return json({ ok: false, error: "Enter your password and type DELETE to confirm." }, 400, corsHeaders);
  }
  const db = env.DB;
  try {
    const member = await db.prepare("SELECT id,email,password_hash,app_state_json FROM club_members WHERE email=? AND sync_token=?")
      .bind(email, token).first();
    if (!member || !await verifyPassword(payload.password, member.password_hash)) {
      return json({ ok: false, error: "Your password or session could not be verified. Sign in again if needed." }, 401, corsHeaders);
    }
    await ensureSafetyTables(db);
    await db.batch(hostedEventTables.map((sql) => db.prepare(sql)));
    const guard = "EXISTS (SELECT 1 FROM club_members WHERE id=? AND sync_token=? AND password_hash=?)";
    const guarded = (sql, ...bindings) => db.prepare(`${sql} AND ${guard}`).bind(...bindings, member.id, token, member.password_hash);
    const profileId = String(savedMemberProfile(member).id || "");
    const removeEntries = (key, predicate) => `'$.${key}',json((SELECT json_group_array(value) FROM json_each(app_state_json,'$.${key}') WHERE NOT (${predicate})))`;
    const get = (key) => `coalesce(json_extract(CASE WHEN type='object' THEN value ELSE '{}' END,'$.${key}'),'')`;
    const collections = [
      removeEntries("profiles", `lower(${get("email")})=?1`),
      ...["clubGroups", "quickGames", "casualMatches", "golfTeeTimes", "memberEvents", "golfGroups", "posts", "lessonListings"]
        .map((key) => removeEntries(key, `lower(${get("ownerEmail")})=?1`)),
      removeEntries("golfMessages", `lower(${get("toId")})=?1 OR (?2<>'' AND ${get("toId")}=?2)`),
      ...["societyFriends", "societyFavorites", "societyBlockedMembers"].map((key) => removeEntries(key, "lower(value)=?1 OR (?2<>'' AND value=?2)")),
      removeEntries("societyFriendRequests", `lower(${get("memberId")})=?1 OR (?2<>'' AND ${get("memberId")}=?2) OR lower(${get("email")})=?1`),
    ];
    const result = await db.batch([
      guarded("DELETE FROM member_connections WHERE (requester_email=? OR target_email=?)", email, email),
      guarded("DELETE FROM member_blocks WHERE (blocker_email=? OR blocked_email=?)", email, email),
      guarded("DELETE FROM member_messages WHERE (sender_id=? OR recipient_id=?)", member.id, member.id),
      guarded("DELETE FROM member_push_subscriptions WHERE member_id=?", member.id),
      guarded("DELETE FROM member_apns_devices WHERE member_id=?", member.id),
      guarded("DELETE FROM member_reports WHERE (reporter_id=? OR target_id=?)", member.id, member.id),
      guarded("DELETE FROM member_hidden_content WHERE target_id=?", member.id),
      guarded("DELETE FROM member_review_images WHERE owner_id=?", member.id),
      guarded("DELETE FROM member_hosted_event_members WHERE (member_email=? OR event_id IN (SELECT id FROM member_hosted_events WHERE host_email=?))", email, email),
      guarded("DELETE FROM member_hosted_events WHERE host_email=?", email),
      guarded(`UPDATE club_members SET app_state_json=json_set(app_state_json,${collections.join(",")})
        WHERE id<>? AND json_valid(app_state_json)
        AND (instr(lower(app_state_json),?1)>0 OR (?2<>'' AND instr(app_state_json,?2)>0))`, email, profileId, member.id),
      db.prepare("DELETE FROM club_members WHERE id=? AND sync_token=? AND password_hash=?").bind(member.id, token, member.password_hash),
    ]);
    if (result.at(-1).meta.changes !== 1) return json({ ok: false, error: "Your session changed. Sign in again to delete your account." }, 409, corsHeaders);
    return json({ ok: true }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
  } catch (error) {
    console.error("Club Society account deletion failed", error?.name);
    return json({ ok: false, error: "Account deletion did not finish. Please try again." }, 503, corsHeaders);
  }
}

async function getMemberDirectory(payload, env, corsHeaders) {
  if (!env.DB) return json({ ok: false, error: "Database binding DB is not configured" }, 500, corsHeaders);
  const email = cleanEmail(payload.email);
  const syncToken = cleanText(payload.syncToken);
  try {
    await ensureMemberTable(env.DB);
    const member = await env.DB.prepare(`
      SELECT id FROM club_members WHERE email = ? AND sync_token = ? LIMIT 1
    `).bind(email, syncToken).first();
    if (!member) return json({ ok: false, error: "Sign in again to refresh members" }, 401, corsHeaders);
    await ensureSafetyTables(env.DB);
    const blocked = await blockedMemberEmails(env.DB, email);
    const rows = await env.DB.prepare(`
      SELECT id, first_name, last_name, email, gender, age, sport, city, state, zip, app_state_json, updated_at
      FROM club_members
      ORDER BY updated_at DESC
      LIMIT 100
    `).all();
    const memberRows = await publicModeration(env.DB, (rows.results || []).filter((row) => !blocked.has(row.email)));
    let profiles = memberRows
      .filter((row) => cleanEmail(row.email) !== email)
      .map(publicMemberProfile)
      .filter(Boolean);
    const requestedZip = /^\d{5}$/.test(cleanText(payload.zip)) ? cleanText(payload.zip) : "";
    const requestedRadius = cleanText(payload.radius) === "nationwide" ? "nationwide" : String(Math.min(500, Math.max(5, Number(payload.radius) || 25)));
    let activities = memberRows.flatMap((row) => publicMemberActivities(row, cleanEmail(row.email) === email));
    let groups = memberRows.flatMap(publicMemberGroups);
    let lessons = memberRows.flatMap(publicMemberLessons);
    if (requestedZip && requestedRadius !== "nationwide") {
      const radiusMiles = Number(requestedRadius);
      const allZips = [requestedZip, ...profiles.map((item) => item.zip), ...activities.map((item) => item.zip), ...groups.map((item) => item.zip), ...lessons.map((item) => item.zip)];
      const coordinates = await coordinatesForZips(allZips);
      const origin = coordinates.get(requestedZip);
      if (!origin) return json({ ok: false, error: "We could not locate that U.S. ZIP code" }, 400, corsHeaders);
      profiles = addDistanceAndFilter(profiles, origin, coordinates, radiusMiles)
        .filter((item) => item.milesAway <= Number(item.searchRadius || 25));
      activities = addDistanceAndFilter(activities, origin, coordinates, radiusMiles);
      groups = addDistanceAndFilter(groups, origin, coordinates, radiusMiles);
      lessons = addDistanceAndFilter(lessons, origin, coordinates, radiusMiles);
    }
    activities = activities
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
      .slice(0, 60);
    groups = groups
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
      .slice(0, 60);
    return json({ ok: true, profiles, activities, groups, lessons, zip: requestedZip, radius: requestedRadius }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
  } catch (error) {
    console.error("Club Society member directory failed", error);
    return json({ ok: false, error: "Server error while loading members" }, 500, corsHeaders);
  }
}

function publicMemberProfile(row) {
  const appState = safeJsonParse(row.app_state_json, {});
  const savedProfiles = Array.isArray(appState.profiles) ? appState.profiles : [];
  const saved = savedProfiles.find((profile) => cleanEmail(profile?.email) === cleanEmail(row.email)) || savedProfiles[0] || {};
  const discoverable = saved.discoverable === true;
  const dateProfileActive = saved.dateProfileActive === true;
  if (!discoverable && !dateProfileActive) return null;
  const photo = String(saved.photoDataUrl || "");
  return {
    id: String(saved.id || `member-${row.id}`),
    firstName: cleanText(saved.firstName || row.first_name),
    lastName: lastInitial(saved.lastName || row.last_name),
    username: cleanText(saved.username).replace(/^@+/, "").slice(0, 32),
    useUsername: saved.useUsername === true,
    email: cleanEmail(row.email),
    gender: cleanText(saved.gender || row.gender),
    age: cleanText(saved.age || row.age),
    city: cleanText(saved.city || row.city),
    state: cleanText(saved.state || row.state),
    zip: cleanText(saved.zip || row.zip),
    preferredSport: cleanText(saved.preferredSport || row.sport || "both"),
    interests: (Array.isArray(saved.interests) ? saved.interests : []).map(cleanText).filter(Boolean).slice(0, 12),
    searchRadius: String(Math.min(250, Math.max(5, Number(saved.searchRadius) || 25))),
    pickleballLevel: cleanText(saved.pickleballLevel),
    handicap: cleanText(saved.handicap),
    bio: cleanText(saved.bio),
    photoDataUrl: photo.startsWith("data:image/") && photo.length <= 250000 ? photo : "",
    socialPlay: saved.socialPlay === true,
    allowMessages: saved.allowMessages !== false,
    discoverable,
    dateProfileActive,
    dateGender: cleanText(saved.dateGender || saved.gender || row.gender),
    dateLookingFor: datingPreference(saved.dateLookingFor, saved.dateGender || saved.gender || row.gender),
    dateSports: cleanText(saved.dateSports || saved.preferredSport || row.sport || "both"),
    dateAge: cleanText(saved.dateAge || saved.age || row.age),
    dateAgeMin: cleanText(saved.dateAgeMin || "18"),
    dateAgeMax: cleanText(saved.dateAgeMax || "99"),
    dateMiles: cleanText(saved.dateMiles || "25"),
    dateBio: cleanText(saved.dateBio),
    dateIdea: cleanText(saved.dateIdea),
    updatedAt: cleanText(saved.updatedAt || row.updated_at),
  };
}

function publicMemberActivities(row, ownerSelf = false) {
  const appState = safeJsonParse(row.app_state_json, {});
  const savedProfiles = Array.isArray(appState.profiles) ? appState.profiles : [];
  const saved = savedProfiles.find((profile) => cleanEmail(profile?.email) === cleanEmail(row.email)) || savedProfiles[0] || {};
  const username = cleanText(saved.username).replace(/^@+/, "").slice(0, 32);
  const ownerName = saved.useUsername === true && username ? `@${username}` : `${cleanText(row.first_name)} ${lastInitial(row.last_name)}`.trim() || "Club member";
  const fallbackZip = cleanText(row.zip);
  const cleanActivity = (item, sport, type) => {
    if (!item || typeof item !== "object") return null;
    const image = String(item.imageDataUrl || "");
    return {
      id: cleanText(item.id || `${type}-${row.id}-${item.createdAt || "activity"}`),
      type,
      sport,
      title: cleanText(item.title || item.course || item.name),
      day: cleanText(item.day || item.date),
      time: cleanText(item.time),
      location: cleanText(item.location || item.course || item.venue),
      zip: cleanText(item.zip || fallbackZip),
      note: cleanText(item.note),
      spots: cleanText(item.spots || item.playersNeeded),
      ownerName,
      ownerEmail: cleanEmail(row.email),
      ownerSelf,
      messageRadius: String(Math.min(250, Math.max(5, Number(saved.searchRadius) || 25))),
      imageDataUrl: image.startsWith("data:image/") && image.length <= 220000 ? image : "",
      createdAt: cleanText(item.createdAt || item.updatedAt),
      editedAt: cleanText(item.editedAt),
      category: type === "event" ? cleanText(item.category) : "",
      charityStatus: type === "event" ? cleanText(item.charityStatus) : "",
      website: type === "event" ? safePublicUrl(item.website) : "",
      contactName: type === "event" ? cleanText(item.contactName) : "",
      contactEmail: type === "event" ? cleanEmail(item.contactEmail) : "",
      contactPhone: type === "event" ? cleanText(item.contactPhone) : "",
      cost: type === "event" ? cleanText(item.cost) : "",
      approvalStatus: type === "event" ? cleanText(item.approvalStatus) : "",
    };
  };
  return [
    ...(Array.isArray(appState.quickGames) ? appState.quickGames.map((item) => cleanActivity(item, "pickleball", "game")) : []),
    ...(Array.isArray(appState.casualMatches) ? appState.casualMatches.map((item) => cleanActivity(item, "pickleball", "match")) : []),
    ...(Array.isArray(appState.golfTeeTimes) ? appState.golfTeeTimes.map((item) => cleanActivity(item, "golf", "round")) : []),
    ...(Array.isArray(appState.memberEvents) ? appState.memberEvents.map((item) => cleanActivity(item, cleanText(item.sport || "both").toLowerCase(), "event")) : []),
  ].filter((item) => item?.id && item.title && /^\d{5}$/.test(item.zip));
}

function publicMemberGroups(row) {
  const appState = safeJsonParse(row.app_state_json, {});
  const savedProfiles = Array.isArray(appState.profiles) ? appState.profiles : [];
  const saved = savedProfiles.find((profile) => cleanEmail(profile?.email) === cleanEmail(row.email)) || savedProfiles[0] || {};
  const username = cleanText(saved.username).replace(/^@+/, "").slice(0, 32);
  const ownerName = saved.useUsername === true && username ? `@${username}` : `${cleanText(row.first_name)} ${lastInitial(row.last_name)}`.trim() || "Club member";
  return (Array.isArray(appState.clubGroups) ? appState.clubGroups : [])
    .filter((group) => group && typeof group === "object" && group.visibility === "public" && group.remoteCopy !== true)
    .filter((group) => !group.ownerEmail || cleanEmail(group.ownerEmail) === cleanEmail(row.email))
    .map((group) => ({
      id: cleanText(group.id || `group-${row.id}-${group.createdAt || "public"}`),
      name: cleanText(group.name),
      description: cleanText(group.description),
      sport: cleanText(group.sport || "Both"),
      visibility: "public",
      zip: cleanText(group.zip || row.zip),
      ownerName,
      ownerEmail: row.email,
      createdAt: cleanText(group.createdAt || row.updated_at),
      editedAt: cleanText(group.editedAt),
      events: (Array.isArray(group.events) ? group.events : []).slice(0, 8).map((event) => ({
        id: cleanText(event.id),
        title: cleanText(event.title),
        date: cleanText(event.date),
        time: cleanText(event.time),
        repeats: cleanText(event.repeats),
      })),
    }))
    .filter((group) => group.id && group.name && /^\d{5}$/.test(group.zip));
}

function publicMemberLessons(row) {
  const appState = safeJsonParse(row.app_state_json, {});
  return (Array.isArray(appState.lessonListings) ? appState.lessonListings : [])
    .filter((listing) => listing && typeof listing === "object" && listing.paymentStatus === "paid")
    .map((listing) => ({
      id: cleanText(listing.id || `lesson-${row.id}-${listing.sport || "sport"}`),
      sport: cleanText(listing.sport).toLowerCase(),
      name: cleanText(listing.name),
      location: cleanText(listing.location),
      zip: cleanText(listing.zip || row.zip),
      radius: cleanText(listing.radius),
      experience: cleanText(listing.experience),
      levels: cleanText(listing.levels),
      price: cleanText(listing.price),
      format: cleanText(listing.format),
      bio: cleanText(listing.bio),
      ownerEmail: row.email,
      paymentStatus: "paid",
      updatedAt: cleanText(listing.updatedAt || row.updated_at),
    }))
    .filter((listing) => listing.id && listing.name && ["golf", "pickleball"].includes(listing.sport) && /^\d{5}$/.test(listing.zip));
}

async function coordinatesForZips(values) {
  const zips = [...new Set(values.map((value) => cleanText(value)).filter((value) => /^\d{5}$/.test(value)))];
  const result = new Map();
  for (let index = 0; index < zips.length; index += 25) {
    const batch = zips.slice(index, index + 25);
    const resolved = await Promise.all(batch.map(async (zip) => [zip, await coordinatesForZip(zip)]));
    resolved.forEach(([zip, coordinates]) => { if (coordinates) result.set(zip, coordinates); });
  }
  return result;
}

async function coordinatesForZip(zip) {
  if (ZIP_COORDINATE_CACHE.has(zip)) return ZIP_COORDINATE_CACHE.get(zip);
  try {
    const response = await fetch(`https://api.zippopotam.us/us/${encodeURIComponent(zip)}`, {
      headers: { "User-Agent": "ClubSociety/1.0 (clubsociety.app)" },
      cf: { cacheEverything: true, cacheTtl: 86400 },
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return null;
    const data = await response.json();
    const place = data?.places?.[0];
    const coordinates = place ? { lat: Number(place.latitude), lon: Number(place.longitude) } : null;
    if (!coordinates || !Number.isFinite(coordinates.lat) || !Number.isFinite(coordinates.lon)) return null;
    if (ZIP_COORDINATE_CACHE.size > 500) ZIP_COORDINATE_CACHE.clear();
    ZIP_COORDINATE_CACHE.set(zip, coordinates);
    return coordinates;
  } catch {
    return null;
  }
}

function addDistanceAndFilter(items, origin, coordinates, radiusMiles) {
  return items.map((item) => {
    const location = coordinates.get(item.zip);
    if (!location) return null;
    const milesAway = haversineMiles(origin.lat, origin.lon, location.lat, location.lon);
    return milesAway <= radiusMiles ? { ...item, milesAway: Number(milesAway.toFixed(1)) } : null;
  }).filter(Boolean);
}

function haversineMiles(aLat, aLon, bLat, bLon) {
  const radians = (value) => value * Math.PI / 180;
  const dLat = radians(bLat - aLat);
  const dLon = radians(bLon - aLon);
  const value = Math.sin(dLat / 2) ** 2 + Math.cos(radians(aLat)) * Math.cos(radians(bLat)) * Math.sin(dLon / 2) ** 2;
  return 3958.8 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

async function ensureMemberTable(db) {
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS club_members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      first_name TEXT,
      last_name TEXT,
      email TEXT NOT NULL UNIQUE,
      phone TEXT,
      gender TEXT,
      age TEXT,
      sport TEXT,
      city TEXT,
      state TEXT,
      zip TEXT,
      password_hash TEXT,
      password_reset_token TEXT,
      password_reset_expires_at TEXT,
      completion_token TEXT NOT NULL UNIQUE,
      sync_token TEXT,
      app_state_json TEXT,
      app_state_updated_at TEXT,
      email_verified_at TEXT,
      profile_completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `).run();
  await ensureColumn(db, "club_members", "password_hash", "TEXT");
  await ensureColumn(db, "club_members", "password_reset_token", "TEXT");
  await ensureColumn(db, "club_members", "password_reset_expires_at", "TEXT");
  await ensureColumn(db, "club_members", "gender", "TEXT");
  await ensureColumn(db, "club_members", "age", "TEXT");
  await ensureColumn(db, "club_members", "email_verified_at", "TEXT");
  await ensureColumn(db, "club_members", "sync_token", "TEXT");
  await ensureColumn(db, "club_members", "app_state_json", "TEXT");
  await ensureColumn(db, "club_members", "app_state_updated_at", "TEXT");
  await db.prepare(`
    CREATE INDEX IF NOT EXISTS idx_club_members_completion_token
    ON club_members (completion_token)
  `).run();
  await db.prepare(`
    CREATE INDEX IF NOT EXISTS idx_club_members_sync_token
    ON club_members (email, sync_token)
  `).run();
}

async function ensureColumn(db, table, column, type) {
  try {
    await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`).run();
  } catch (error) {
    if (!String(error?.message || error).toLowerCase().includes("duplicate column")) throw error;
  }
}

async function insertMember(db, member, token, password, syncToken, appState = {}) {
  const passwordHash = await hashPassword(password);
  const appStateJson = safeAppStateJson(appState);
  return db.prepare(`
    INSERT INTO club_members (
      first_name, last_name, email, phone, gender, age, sport, city, state, zip, password_hash, completion_token, sync_token, app_state_json, app_state_updated_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT(email) DO NOTHING
  `).bind(
    member.firstName,
    member.lastName,
    member.email,
    member.phone,
    member.gender,
    member.age,
    member.sport,
    member.city,
    member.state,
    member.zip,
    passwordHash,
    token,
    syncToken,
    appStateJson
  ).run();
}

async function sendConfirmationEmail(env, member, profileLink) {
  if (!env.BREVO_API_KEY) return { sent: false, warning: "BREVO_API_KEY is not configured" };
  if (!env.BREVO_SENDER_EMAIL) return { sent: false, warning: "BREVO_SENDER_EMAIL is not configured" };

  const body = {
    sender: {
      name: env.BREVO_SENDER_NAME || "Club Society",
      email: env.BREVO_SENDER_EMAIL,
    },
    to: [{ email: member.email, name: fullName(member) }],
    subject: "Complete your Club Society profile",
    params: {
      first_name: member.firstName || "there",
      profile_link: profileLink,
    },
    tags: ["club-society", "profile-confirmation"],
  };

  if (env.BREVO_TEMPLATE_ID) {
    body.templateId = Number(env.BREVO_TEMPLATE_ID);
  } else {
    body.htmlContent = `
      <html>
        <body style="font-family:Arial,sans-serif;color:#0b2231;line-height:1.5;">
          <h2>Welcome to Club Society</h2>
          <p>Hi ${escapeHtml(member.firstName || "there")},</p>
          <p>Complete your profile so local players can connect with you for pickleball, golf, events, and social play.</p>
          <p>
            <a href="${escapeHtml(profileLink)}" style="display:inline-block;background:#f4b52b;color:#0b2231;padding:12px 18px;border-radius:999px;font-weight:bold;text-decoration:none;">
              Complete My Profile
            </a>
          </p>
          <p>If the button does not work, paste this link into your browser:</p>
          <p>${escapeHtml(profileLink)}</p>
        </body>
      </html>
    `;
  }

  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      accept: "application/json",
      "api-key": env.BREVO_API_KEY,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const text = await response.text();
    console.error("Brevo send failed", response.status, text);
    return { sent: false, warning: `Brevo send failed with status ${response.status}` };
  }

  return { sent: true };
}

async function sendPasswordResetEmail(env, member, resetLink) {
  if (!env.BREVO_API_KEY || !env.BREVO_SENDER_EMAIL) return { sent: false };

  const body = {
    sender: {
      name: env.BREVO_SENDER_NAME || "Club Society",
      email: env.BREVO_SENDER_EMAIL,
    },
    to: [{ email: member.email, name: fullName(member) }],
    subject: "Reset your Club Society password",
    htmlContent: `
      <html>
        <body style="font-family:Arial,sans-serif;color:#0b2231;line-height:1.5;">
          <h2>Reset your Club Society password</h2>
          <p>Hi ${escapeHtml(member.firstName || "there")},</p>
          <p>Use the button below to return to Club Society and create a new password for your account.</p>
          <p>
            <a href="${escapeHtml(resetLink)}" style="display:inline-block;background:#f4b52b;color:#0b2231;padding:12px 18px;border-radius:999px;font-weight:bold;text-decoration:none;">
              Create New Password
            </a>
          </p>
          <p>If the button does not work, paste this link into your browser:</p>
          <p>${escapeHtml(resetLink)}</p>
        </body>
      </html>
    `,
    tags: ["club-society", "password-reset"],
  };

  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      accept: "application/json",
      "api-key": env.BREVO_API_KEY,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const text = await response.text();
    console.error("Brevo password reset failed", response.status, text);
    return { sent: false };
  }

  return { sent: true };
}

function validateSignup(payload) {
  if (!payload || typeof payload !== "object") return "Invalid JSON body";
  if (!payload.email) return "Missing required field: email";
  if (!isValidEmail(payload.email)) return "Invalid email";
  if (!payload.password || String(payload.password).length < 8) return "Password must be at least 8 characters";
  return "";
}

function validatePasswordResetRequest(payload) {
  if (!payload || typeof payload !== "object") return "Invalid JSON body";
  if (!payload.email) return "Missing required field: email";
  if (!isValidEmail(payload.email)) return "Invalid email";
  return "";
}

function validatePasswordReset(payload) {
  if (!payload || typeof payload !== "object") return "Invalid JSON body";
  if (!payload.token) return "Missing password reset token";
  if (!payload.password || String(payload.password).length < 8) return "Password must be at least 8 characters";
  return "";
}

function validateAppStateSave(payload) {
  if (!payload || typeof payload !== "object") return "Invalid JSON body";
  if (!payload.email) return "Missing required field: email";
  if (!isValidEmail(payload.email)) return "Invalid email";
  if (!payload.syncToken) return "Missing cloud sync token";
  if (!payload.appState || typeof payload.appState !== "object") return "Missing app state";
  if (JSON.stringify(payload.appState).length > 1500000) return "App state is too large to sync";
  return "";
}

function validateDirectoryRequest(payload) {
  if (!payload || typeof payload !== "object") return "Invalid JSON body";
  if (!payload.email || !isValidEmail(payload.email)) return "Invalid email";
  if (!payload.syncToken) return "Missing cloud sync token";
  return "";
}

function validateSignin(payload) {
  if (!payload || typeof payload !== "object") return "Invalid JSON body";
  if (!payload.email) return "Missing required field: email";
  if (!isValidEmail(payload.email)) return "Invalid email";
  if (!payload.password) return "Missing required field: password";
  return "";
}

function normalizeMember(payload) {
  return {
    firstName: cleanText(payload.firstName || payload.first_name),
    lastName: cleanText(payload.lastName || payload.last_name),
    email: cleanEmail(payload.email),
    phone: cleanText(payload.phone),
    gender: cleanText(payload.gender),
    age: cleanText(payload.age),
    sport: cleanText(payload.sport || "both"),
    city: cleanText(payload.city || "Watkinsville"),
    state: cleanText(payload.state || "GA"),
    zip: cleanText(payload.zip || "30677"),
  };
}

function sanitizeAppState(value) {
  const allowedKeys = new Set([
    "profiles",
    "societyFavorites",
    "societyFriends",
    "societyFriendRequests",
    "societyBlockedMembers",
    "lessonListings",
    "clubGroups",
    "casualMatches",
    "quickGames",
    "memberEvents",
    "memberPostDeletions",
    "posts",
    "golfTeeTimes",
    "golfGroups",
    "golfMessages",
    "golfMatchIndex",
    "societyFriendFilter",
    "quickGameFilter",
    "casualMatchFilter",
    "memberEventFilter",
    "courtFilter",
    "memberHostDrafts",
    "memberHostArchives",
    "savedAt",
    "schemaVersion",
  ]);
  const clean = {};
  Object.entries(value || {}).forEach(([key, entry]) => {
    if (!allowedKeys.has(key)) return;
    clean[key] = entry;
  });
  return JSON.parse(JSON.stringify(clean));
}

function safeAppStateJson(value) {
  try {
    const jsonText = JSON.stringify(sanitizeAppState(value));
    if (jsonText.length > 500000) return "{}";
    return jsonText;
  } catch {
    return "{}";
  }
}

function memberOwnedState(state, email) {
  const result = { ...state };
  if (Array.isArray(result.profiles)) {
    result.profiles = result.profiles.filter((profile) => cleanEmail(profile?.email) === email).slice(0, 1);
  }
  for (const key of [...memberPostCollections, "lessonListings"]) {
    if (!Array.isArray(result[key])) continue;
    const joinedGroups = key === "clubGroups" ? result[key].filter((group) => group?.remoteCopy === true) : [];
    result[key] = [
      ...ownedContent(result[key], email).map((item) => ({ ...item, ownerEmail: email })),
      ...joinedGroups,
    ];
  }
  result.memberPostDeletions = mergeMemberPostState({}, { memberPostDeletions: state.memberPostDeletions }, email).memberPostDeletions;
  return result;
}

function safeJsonParse(value, fallback) {
  try {
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function makeProfileLink(request, env, token) {
  const base = env.CLUB_SOCIETY_PROFILE_URL || new URL(request.url).origin;
  const url = new URL(base);
  url.searchParams.set("completeProfile", token);
  return url.toString();
}

function makePasswordResetLink(request, env, token, email) {
  const base = env.CLUB_SOCIETY_PROFILE_URL || new URL(request.url).origin;
  const url = new URL(base);
  url.searchParams.set("resetPassword", token);
  url.searchParams.set("email", email);
  return url.toString();
}

async function makeToken(email) {
  const bytes = new TextEncoder().encode(`${email}:${Date.now()}:${crypto.randomUUID()}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const derived = await sha256Bytes(`${toBase64(salt)}:${password}`);
  return `sha256$${toBase64(salt)}$${toBase64(derived)}`;
}

async function verifyPassword(password, stored) {
  const parts = String(stored || "").split("$");
  const method = parts[0];
  if (method === "sha256") {
    const [, saltText, hashText] = parts;
    if (!saltText || !hashText) return false;
    const derived = await sha256Bytes(`${saltText}:${password}`);
    return timingSafeEqual(toBase64(derived), hashText);
  }

  const [, iterationText, saltText, hashText] = parts;
  if (method !== "pbkdf2" || !iterationText || !saltText || !hashText) return false;
  const salt = fromBase64(saltText);
  const iterations = Number(iterationText);
  const derived = await derivePasswordBits(password, salt, iterations);
  return timingSafeEqual(toBase64(derived), hashText);
}

async function sha256Bytes(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(value)));
  return new Uint8Array(digest);
}

async function derivePasswordBits(password, salt, iterations) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(String(password)),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    256
  );
  return new Uint8Array(bits);
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let index = 0; index < a.length; index += 1) {
    mismatch |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return mismatch === 0;
}

function toBase64(bytes) {
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary);
}

function fromBase64(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function fullName(member) {
  return `${member.firstName || ""} ${member.lastName || ""}`.trim() || member.email;
}

function cleanText(value) {
  return String(value || "").trim().slice(0, 1000);
}

function safePublicUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return ["http:", "https:"].includes(url.protocol) ? url.toString() : "";
  } catch {
    return "";
  }
}

function lastInitial(value) {
  const lastName = cleanText(value);
  return lastName ? `${lastName[0].toUpperCase()}.` : "";
}

function datingPreference(value, gender = "") {
  const preference = cleanText(value).toLowerCase();
  if (preference === "women" || preference === "men") return preference;
  return ["woman", "women", "female"].includes(cleanText(gender).toLowerCase()) ? "men" : "women";
}

function cleanEmail(value) {
  return String(value || "").trim().toLowerCase().slice(0, 320);
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || "").trim());
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function json(body, status, headers) {
  return Response.json(body, { status, headers });
}
