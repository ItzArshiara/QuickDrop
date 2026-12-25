import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const PROJECT_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const OWNER_EMAIL_SHA256 = "736ca225aca6e21c3fb829e7aa7b61505f4e95427bcc601d9974775526567e03";
const BUCKET = "quickdrop-files";
const MAX_FILE_SIZE = 100 * 1024 * 1024;

const cors = {
  "Access-Control-Allow-Origin": "https://itzarshiara.github.io",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-qd-device-id, x-qd-device-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
function fail(message: string, status = 400) { return json({ error: message }, status); }
function b64url(bytes: Uint8Array) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function fromB64url(value: string) {
  const b64 = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4);
  const bin = atob(b64);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
async function sha256(value: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
function validUuid(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
}
function expiry(hours: unknown) {
  const n = Number(hours);
  if (n === 0) return null;
  if (n !== 1 && n !== 24) throw new Error("Invalid expiry option");
  return new Date(Date.now() + n * 60 * 60 * 1000).toISOString();
}
function safeName(name: unknown) {
  const value = String(name ?? "file").replace(/[\\/:*?"<>|]/g, "_").replace(/[\u0000-\u001f]/g, "").trim();
  return (value || "file").slice(0, 180);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return fail("Method not allowed", 405);
  if (!PROJECT_URL || !SERVICE_KEY) return fail("Server is not configured", 500);

  const origin = req.headers.get("origin") ?? "";
  if (origin && origin !== "https://itzarshiara.github.io" && origin !== "http://localhost:5173") return fail("Origin not allowed", 403);

  const authHeader = req.headers.get("authorization") ?? "";
  const jwt = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!jwt) return fail("Sign in is required", 401);

  const admin = createClient(PROJECT_URL, SERVICE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data: userData, error: authError } = await admin.auth.getUser(jwt);
  const user = userData?.user;
  if (authError || !user?.id || !user.email) return fail("Your sign-in session is invalid. Sign in again.", 401);
  if (await sha256(user.email.trim().toLowerCase()) !== OWNER_EMAIL_SHA256) return fail("This account is not allowed to use QuickDrop.", 403);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return fail("Invalid request body"); }
  const action = String(body.action ?? "");
  const deviceId = req.headers.get("x-qd-device-id") ?? "";
  const deviceToken = req.headers.get("x-qd-device-token") ?? "";

  if (action === "device/register") {
    if (!validUuid(body.device_id) || body.device_id !== deviceId) return fail("Invalid device identity");
    const token = String(body.device_token ?? deviceToken);
    const jwk = body.public_jwk as JsonWebKey | undefined;
    if (token.length < 48 || token.length > 128 || token !== deviceToken) return fail("Invalid device token");
    if (!jwk || jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.x !== "string" || typeof jwk.y !== "string") return fail("Invalid device key");
    const { data: existing } = await admin.from("quickdrop_devices").select("id,status,token_hash").eq("id", deviceId).eq("user_id", user.id).maybeSingle();
    if (existing) {
      if (existing.token_hash !== await sha256(token)) return fail("This device registration no longer matches.", 403);
      return json({ status: existing.status });
    }
    const { count, error: countError } = await admin.from("quickdrop_devices").select("id", { count: "exact", head: true }).eq("user_id", user.id).eq("status", "approved");
    if (countError) return fail("Could not check trusted devices.", 500);
    const first = (count ?? 0) === 0;
    const nonce = crypto.randomUUID() + crypto.randomUUID();
    const { error: insertError } = await admin.from("quickdrop_devices").insert({
      id: deviceId, user_id: user.id, label: String(body.label ?? "My device").slice(0, 80),
      platform: String(body.platform ?? "unknown").slice(0, 40), public_jwk: jwk,
      token_hash: await sha256(token), status: first ? "approved" : "pending",
      is_primary: first, approved_at: first ? new Date().toISOString() : null,
      approval_nonce: first ? null : nonce, nonce_expires_at: first ? null : new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      last_seen_at: new Date().toISOString()
    });
    if (insertError) return fail("Could not register this device. Try again.", 500);
    return json({ status: first ? "approved" : "pending", primary: first });
  }

  if (!validUuid(deviceId) || deviceToken.length < 48) return fail("This device is not registered.", 403);
  const { data: current, error: deviceError } = await admin.from("quickdrop_devices").select("*").eq("id", deviceId).eq("user_id", user.id).maybeSingle();
  if (deviceError || !current || current.token_hash !== await sha256(deviceToken)) return fail("This device is not recognized. Request access again.", 403);

  if (action === "device/status") {
    if (current.status === "approved") await admin.from("quickdrop_devices").update({ last_seen_at: new Date().toISOString() }).eq("id", deviceId);
    return json({ status: current.status, primary: current.is_primary });
  }
  if (current.status !== "approved") return fail(current.status === "pending" ? "Waiting for approval on your trusted device." : "This device has been denied or revoked.", 403);

  const targetId = String(body.target_id ?? "");
  if (action === "devices/list") {
    await admin.from("quickdrop_devices").update({ last_seen_at: new Date().toISOString() }).eq("id", deviceId);
    const { data, error } = await admin.from("quickdrop_devices").select("id,label,platform,status,is_primary,created_at,approved_at,last_seen_at,approval_nonce,nonce_expires_at").eq("user_id", user.id).neq("status", "revoked").order("created_at", { ascending: false });
    if (error) return fail("Could not load devices.", 500);
    return json({ devices: data ?? [], current_device_id: deviceId });
  }
  if (action === "devices/approve") {
    if (!current.is_primary) return fail("Only the primary device can approve new devices.", 403);
    if (!validUuid(targetId)) return fail("Invalid device request");
    const { data: target } = await admin.from("quickdrop_devices").select("*").eq("id", targetId).eq("user_id", user.id).maybeSingle();
    if (!target || target.status !== "pending" || !target.approval_nonce || target.approval_nonce !== body.nonce) return fail("This request is no longer available.", 409);
    if (!target.nonce_expires_at || new Date(target.nonce_expires_at).getTime() < Date.now()) return fail("This request has expired.", 410);
    let valid = false;
    try {
      const key = await crypto.subtle.importKey("jwk", current.public_jwk as JsonWebKey, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
      const message = new TextEncoder().encode("approve|" + targetId + "|" + String(body.nonce));
      valid = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, fromB64url(String(body.signature ?? "")), message);
    } catch { valid = false; }
    if (!valid) return fail("Device approval proof did not match.", 403);
    const { error } = await admin.from("quickdrop_devices").update({ status: "approved", approved_at: new Date().toISOString(), approval_nonce: null, nonce_expires_at: null }).eq("id", targetId).eq("user_id", user.id).eq("status", "pending");
    if (error) return fail("Could not approve this device.", 500);
    return json({ approved: true });
  }
  if (action === "devices/deny") {
    if (!current.is_primary) return fail("Only the primary device can deny requests.", 403);
    if (!validUuid(targetId)) return fail("Invalid device request");
    const { error } = await admin.from("quickdrop_devices").update({ status: "revoked", approval_nonce: null, nonce_expires_at: null }).eq("id", targetId).eq("user_id", user.id).eq("status", "pending");
    if (error) return fail("Could not deny this request.", 500);
    return json({ denied: true });
  }
  if (action === "devices/revoke") {
    if (!current.is_primary) return fail("Only the primary device can revoke devices.", 403);
    if (!validUuid(targetId) || targetId === deviceId) return fail("You cannot remove this active device.");
    const { data: target } = await admin.from("quickdrop_devices").select("id,is_primary,status").eq("id", targetId).eq("user_id", user.id).maybeSingle();
    if (!target || target.status !== "approved" || target.is_primary) return fail("The primary device cannot be removed here.", 403);
    const { error } = await admin.from("quickdrop_devices").update({ status: "revoked", token_hash: "revoked", approval_nonce: null, nonce_expires_at: null }).eq("id", targetId);
    if (error) return fail("Could not remove this device.", 500);
    return json({ revoked: true });
  }

  if (action === "items/list") {
    const { data, error } = await admin.from("items").select("id,kind,text_content,file_path,file_name,mime_type,file_size,created_at,expires_at").eq("user_id", user.id).order("created_at", { ascending: false }).limit(100);
    if (error) return fail("Could not load transfers.", 500);
    return json({ items: data ?? [] });
  }
  if (action === "items/add-text") {
    const text = String(body.text ?? "");
    if (!text.trim() || text.length > 200000) return fail("Text is empty or too large.");
    let expiresAt: string | null;
    try { expiresAt = expiry(body.expiry_hours); } catch { return fail("Invalid expiry option."); }
    const { data, error } = await admin.from("items").insert({ user_id: user.id, kind: "text", text_content: text, expires_at: expiresAt }).select("id").single();
    if (error) return fail("Could not save this text.", 500);
    return json({ id: data.id });
  }
  if (action === "items/upload-ticket") {
    const size = Number(body.file_size ?? 0);
    if (!Number.isFinite(size) || size <= 0 || size > MAX_FILE_SIZE) return fail("File size must be between 1 byte and 100 MB.");
    let expiresAt: string | null;
    try { expiresAt = expiry(body.expiry_hours); } catch { return fail("Invalid expiry option."); }
    const fileName = safeName(body.file_name);
    const path = user.id + "/" + crypto.randomUUID() + "/" + fileName;
    const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(path, { upsert: false });
    if (error || !data?.token) return fail("Could not prepare the upload.", 500);
    return json({ path, token: data.token, file_name: fileName, file_size: size, mime_type: String(body.mime_type ?? "application/octet-stream").slice(0, 120), expires_at: expiresAt });
  }
  if (action === "items/register-file") {
    const path = String(body.path ?? "");
    if (!path.startsWith(user.id + "/")) return fail("Invalid file path.", 403);
    const size = Number(body.file_size ?? 0);
    if (!Number.isFinite(size) || size <= 0 || size > MAX_FILE_SIZE) return fail("Invalid file size.");
    const { error } = await admin.from("items").insert({
      user_id: user.id, kind: "file", file_path: path, file_name: safeName(body.file_name),
      mime_type: String(body.mime_type ?? "application/octet-stream").slice(0, 120), file_size: size,
      expires_at: body.expires_at === null ? null : new Date(String(body.expires_at)).toISOString()
    });
    if (error) {
      await admin.storage.from(BUCKET).remove([path]);
      return fail("Could not save the file information.", 500);
    }
    return json({ saved: true });
  }
  if (action === "items/download-ticket") {
    if (!validUuid(targetId)) return fail("Invalid item");
    const { data: item } = await admin.from("items").select("file_path,file_name").eq("id", targetId).eq("user_id", user.id).maybeSingle();
    if (!item?.file_path) return fail("File not found.", 404);
    const { data, error } = await admin.storage.from(BUCKET).createSignedUrl(item.file_path, 60, { download: item.file_name || true });
    if (error || !data?.signedUrl) return fail("Could not prepare the download.", 500);
    return json({ url: data.signedUrl });
  }
  if (action === "items/delete") {
    if (!validUuid(targetId)) return fail("Invalid item");
    const { data: item } = await admin.from("items").select("id,file_path").eq("id", targetId).eq("user_id", user.id).maybeSingle();
    if (!item) return fail("Item not found.", 404);
    if (item.file_path) {
      const { error: storageError } = await admin.storage.from(BUCKET).remove([item.file_path]);
      if (storageError) return fail("Could not delete the file.", 500);
    }
    const { error } = await admin.from("items").delete().eq("id", targetId).eq("user_id", user.id);
    if (error) return fail("Could not delete the item.", 500);
    return json({ deleted: true });
  }

  return fail("Unknown action.", 404);
});