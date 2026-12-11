const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", ...headers }
});

function cors(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = (env.ALLOWED_ORIGIN || "https://lau5rr.github.io").split(",").map(x => x.trim());
  if (!allowed.includes(origin)) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "content-type,x-telegram-init-data",
    "access-control-max-age": "86400",
    "vary": "Origin"
  };
}

function hex(buffer) {
  return [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, "0")).join("");
}

async function hmac(keyBytes, message) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}

async function verifyTelegram(initData, botToken) {
  if (!initData || !botToken) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  const authDate = Number(params.get("auth_date"));
  if (!hash || !Number.isFinite(authDate) || Math.abs(Date.now() / 1000 - authDate) > 86400) return null;
  params.delete("hash");
  const check = [...params.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => k + "=" + v).join("\n");
  const secret = await hmac(new TextEncoder().encode("WebAppData"), botToken);
  const expected = hex(await hmac(secret, check));
  if (expected.length !== hash.length) return null;
  let diff = 0;
  for (let i = 0; i < hash.length; i++) diff |= expected.charCodeAt(i) ^ hash.charCodeAt(i);
  if (diff !== 0) return null;
  try {
    const user = JSON.parse(params.get("user") || "null");
    return user && Number.isSafeInteger(user.id) ? user : null;
  } catch { return null; }
}

async function authorized(request, env) {
  const initData = request.headers.get("X-Telegram-Init-Data") || "";
  return verifyTelegram(initData, env.BOT_TOKEN);
}

async function readJson(request, maxBytes = 220000) {
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > maxBytes) throw new Error("payload_too_large");
  return JSON.parse(raw);
}

async function telegramSubscribed(userId, env) {
  if (!env.BOT_TOKEN || !env.CHANNEL_ID) throw new Error("telegram_not_configured");
  const response = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/getChatMember", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: env.CHANNEL_ID, user_id: userId })
  });
  if (!response.ok) throw new Error("telegram_api_error");
  const result = await response.json();
  if (!result.ok || !result.result) throw new Error("telegram_api_error");
  const member = result.result;
  return ["creator", "administrator", "member"].includes(member.status) ||
    (member.status === "restricted" && member.is_member === true);
}

export default {
  async fetch(request, env) {
    const headers = cors(request, env);
    const origin = request.headers.get("Origin");
    if (origin && !headers["access-control-allow-origin"]) {
      return json({ error: "origin_not_allowed" }, 403);
    }
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    const url = new URL(request.url);
    try {
      if (url.pathname === "/api/health" && request.method === "GET") {
        return json({ ok: true, service: "last-smith-api" }, 200, headers);
      }

      if (url.pathname === "/api/save" && request.method === "GET") {
        const user = await authorized(request, env);
        if (!user) return json({ error: "unauthorized" }, 401, headers);
        const row = await env.DB.prepare("SELECT save_json, updated_at FROM player_saves WHERE user_id = ?")
          .bind(String(user.id)).first();
        return json({ save: row ? JSON.parse(row.save_json) : null, updatedAt: row?.updated_at || null }, 200, headers);
      }

      if (url.pathname === "/api/save" && request.method === "POST") {
        const user = await authorized(request, env);
        if (!user) return json({ error: "unauthorized" }, 401, headers);
        const body = await readJson(request);
        if (!body || !body.save || typeof body.save !== "object" || Array.isArray(body.save)) {
          return json({ error: "invalid_save" }, 400, headers);
        }
        const save = JSON.stringify(body.save);
        if (save.length > 200000) return json({ error: "save_too_large" }, 413, headers);
        const clientUpdatedAt = Number(body.save.lastSave);
        if (!Number.isFinite(clientUpdatedAt) || clientUpdatedAt <= 0) {
          return json({ error: "invalid_save_timestamp" }, 400, headers);
        }
        const result = await env.DB.prepare(
          "INSERT INTO player_saves (user_id, save_json, updated_at) VALUES (?, ?, ?) " +
          "ON CONFLICT(user_id) DO UPDATE SET save_json=excluded.save_json, updated_at=excluded.updated_at " +
          "WHERE excluded.updated_at >= player_saves.updated_at"
        ).bind(String(user.id), save, Math.floor(clientUpdatedAt)).run();
        const saved = Number(result?.meta?.changes || 0) > 0;
        return json({ ok: true, saved, reason: saved ? null : "newer_save_exists" }, 200, headers);
      }

      if (url.pathname === "/api/leaderboard" && request.method === "GET") {
        const rows = await env.DB.prepare(
          "SELECT user_id, display_name, level, xp, arena_wave, updated_at FROM leaderboard " +
          "ORDER BY level DESC, xp DESC, arena_wave DESC, updated_at DESC LIMIT 50"
        ).all();
        return json({ players: rows.results || [] }, 200, headers);
      }

      if (url.pathname === "/api/leaderboard" && request.method === "POST") {
        const user = await authorized(request, env);
        if (!user) return json({ error: "unauthorized" }, 401, headers);
        const body = await readJson(request, 12000);
        const level = Math.max(1, Math.min(10000, Math.floor(Number(body.level) || 1)));
        const xp = Math.max(0, Math.min(1e12, Math.floor(Number(body.xp) || 0)));
        const arenaWave = Math.max(0, Math.min(100000, Math.floor(Number(body.arenaWave) || 0)));
        const displayName = [user.first_name, user.last_name].filter(Boolean).join(" ").slice(0, 64) ||
          (user.username ? "@" + user.username : "Кузнец");
        await env.DB.prepare(
          "INSERT INTO leaderboard (user_id, display_name, level, xp, arena_wave, updated_at) VALUES (?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT(user_id) DO UPDATE SET display_name=excluded.display_name, level=MAX(leaderboard.level, excluded.level), " +
          "xp=CASE WHEN excluded.level >= leaderboard.level THEN MAX(leaderboard.xp, excluded.xp) ELSE leaderboard.xp END, " +
          "arena_wave=MAX(leaderboard.arena_wave, excluded.arena_wave), updated_at=excluded.updated_at"
        ).bind(String(user.id), displayName, level, xp, arenaWave, Date.now()).run();
        return json({ ok: true }, 200, headers);
      }

      if (url.pathname === "/api/subscribe/claim" && request.method === "POST") {
        const user = await authorized(request, env);
        if (!user) return json({ error: "unauthorized" }, 401, headers);
        const subscribed = await telegramSubscribed(user.id, env);
        if (!subscribed) return json({ subscribed: false }, 200, headers);
        const key = "subscribe:" + String(user.id);
        const existing = await env.DB.prepare("SELECT user_id FROM reward_claims WHERE claim_key = ?").bind(key).first();
        if (existing) return json({ subscribed: true, claimed: true }, 200, headers);
        const inserted = await env.DB.prepare(
          "INSERT OR IGNORE INTO reward_claims (claim_key, user_id, claimed_at) VALUES (?, ?, ?)"
        ).bind(key, String(user.id), Date.now()).run();
        const newlyClaimed = Number(inserted?.meta?.changes || 0) > 0;
        return json({
          subscribed: true,
          claimed: !newlyClaimed,
          rewardEgg: newlyClaimed ? (env.SUBSCRIBE_REWARD_EGG || "legend") : null
        }, 200, headers);
      }

      return json({ error: "not_found" }, 404, headers);
    } catch (error) {
      const known = ["payload_too_large", "telegram_not_configured", "telegram_api_error"];
      const message = known.includes(error?.message) ? error.message : "internal_error";
      return json({ error: message }, message === "telegram_not_configured" ? 503 : 500, headers);
    }
  }
};
