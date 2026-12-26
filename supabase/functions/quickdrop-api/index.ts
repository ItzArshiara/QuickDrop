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
function safeFolderPath(value: unknown) {
  const parts = String(value ?? "").split("/").map((part) => part.trim()).filter(Boolean);
  if (parts.length > 8 || parts.some((part) => part === "." || part === ".." || part.length > 80)) throw new Error("Invalid folder path");
  return parts.join("/");
}
async function logActivity(admin: ReturnType<typeof createClient>, userId: string, deviceId: string, action: string, itemId: string | null = null, metadata: Record<string, unknown> = {}) {
  await admin.from("quickdrop_activity").insert({ user_id: userId, device_id: deviceId || null, action, item_id: itemId, metadata });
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

  if (action === "device/email-approval/confirm") {
    if (!validUuid(body.approval_id)) return fail("Invalid email approval request.");
    const token = String(body.token ?? "");
    if (token.length < 32 || token.length > 160) return fail("Invalid approval token.", 403);
    const { data: challenge } = await admin.from("quickdrop_email_approvals").select("id,device_id,token_hash,expires_at,used_at").eq("id", body.approval_id).eq("user_id", user.id).maybeSingle();
    if (!challenge || challenge.used_at || challenge.token_hash !== await sha256(token)) return fail("This approval link is invalid or already used.", 403);
    if (new Date(challenge.expires_at).getTime() < Date.now()) return fail("This approval link has expired. Request a new one.", 410);
    const { data: approved, error: approvalError } = await admin.from("quickdrop_devices").update({ status: "approved", approved_at: new Date().toISOString(), approval_nonce: null, nonce_expires_at: null }).eq("id", challenge.device_id).eq("user_id", user.id).eq("status", "pending").select("id").maybeSingle();
    if (approvalError || !approved) return fail("This device is no longer waiting for approval.", 409);
    await admin.from("quickdrop_email_approvals").update({ used_at: new Date().toISOString() }).eq("id", challenge.id).is("used_at", null);
    await logActivity(admin, user.id, challenge.device_id, "device_approved_by_email", null, {});
    return json({ approved: true, device_id: challenge.device_id });
  }

  if (action === "device/register") {
    if (!validUuid(body.device_id) || body.device_id !== deviceId) return fail("Invalid device identity");
    const token = String(body.device_token ?? deviceToken);
    const jwk = body.public_jwk as JsonWebKey | undefined;
    if (token.length < 48 || token.length > 128 || token !== deviceToken) return fail("Invalid device token");
    if (!jwk || jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.x !== "string" || typeof jwk.y !== "string") return fail("Invalid device key");
    const { data: existing } = await admin.from("quickdrop_devices").select("id,status,token_hash").eq("id", deviceId).eq("user_id", user.id).maybeSingle();
    if (existing) {
      if (existing.token_hash !== await sha256(token)) return fail("This device registration no longer matches.", 403);
      return json({ status: existing.status, primary: !!(await admin.from("quickdrop_devices").select("is_primary").eq("id", deviceId).eq("user_id", user.id).maybeSingle()).data?.is_primary });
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
    await logActivity(admin, user.id, deviceId, first ? "device_registered" : "device_requested", null, { label: String(body.label ?? "My device").slice(0, 80) });
    return json({ status: first ? "approved" : "pending", primary: first });
  }

  if (!validUuid(deviceId) || deviceToken.length < 48) return fail("This device is not registered.", 403);
  const { data: current, error: deviceError } = await admin.from("quickdrop_devices").select("*").eq("id", deviceId).eq("user_id", user.id).maybeSingle();
  if (deviceError || !current || current.token_hash !== await sha256(deviceToken)) return fail("This device is not recognized. Request access again.", 403);

  if (action === "device/status") {
    if (current.status === "approved") await admin.from("quickdrop_devices").update({ last_seen_at: new Date().toISOString() }).eq("id", deviceId);
    return json({ status: current.status, primary: current.is_primary });
  }
  if (action === "device/qr/approve") {
    if (current.status !== "approved") return fail("Only an already trusted device can approve another device.", 403);
    if (!validUuid(body.approval_id)) return fail("Invalid pairing request.");
    const token = String(body.token ?? "");
    if (token.length < 32 || token.length > 160) return fail("Invalid pairing token.", 403);
    const { data: challenge } = await admin.from("quickdrop_email_approvals").select("id,device_id,token_hash,expires_at,used_at").eq("id", body.approval_id).eq("user_id", user.id).maybeSingle();
    if (!challenge || challenge.used_at || challenge.token_hash !== await sha256(token)) return fail("This QR code is invalid or already used.", 403);
    if (new Date(challenge.expires_at).getTime() < Date.now()) return fail("This QR code has expired. Refresh the waiting device.", 410);
    const { data: approved, error: approvalError } = await admin.from("quickdrop_devices").update({ status: "approved", approved_at: new Date().toISOString(), approval_nonce: null, nonce_expires_at: null }).eq("id", challenge.device_id).eq("user_id", user.id).eq("status", "pending").select("id").maybeSingle();
    if (approvalError || !approved) return fail("This device is no longer waiting for approval.", 409);
    await admin.from("quickdrop_email_approvals").update({ used_at: new Date().toISOString() }).eq("id", challenge.id).is("used_at", null);
    await logActivity(admin, user.id, deviceId, "device_approved_by_qr", null, { target_device_id: challenge.device_id });
    return json({ approved: true, device_id: challenge.device_id });
  }

  if (action === "device/qr/request" || action === "device/email-approval/request") {
    if (current.status !== "pending") return fail("Only a pending device needs approval.", 409);
    const tokenBytes = crypto.getRandomValues(new Uint8Array(48));
    const token = b64url(tokenBytes);
    const ttl = action === "device/qr/request" ? 5 : 15;
    const { data, error } = await admin.from("quickdrop_email_approvals").insert({
      user_id: user.id, device_id: deviceId, token_hash: await sha256(token),
      expires_at: new Date(Date.now() + ttl * 60 * 1000).toISOString()
    }).select("id").single();
    if (error || !data?.id) return fail("Could not prepare the approval request.", 500);
    await logActivity(admin, user.id, deviceId, action === "device/qr/request" ? "device_qr_approval_requested" : "device_approval_email_requested", null, {});
    return json({ approval_id: data.id, token, expires_in: ttl * 60 });
  }

  if (current.status !== "approved") return fail(current.status === "pending" ? "Waiting for email approval." : "This device has been denied or revoked.", 403);

  const targetId = String(body.target_id ?? "");
  if (action === "devices/list") {
    await admin.from("quickdrop_devices").update({ last_seen_at: new Date().toISOString() }).eq("id", deviceId);
    const { data, error } = await admin.from("quickdrop_devices").select("id,label,platform,status,is_primary,created_at,approved_at,last_seen_at").eq("user_id", user.id).order("created_at", { ascending: false });
    if (error) return fail("Could not load devices.", 500);
    return json({ devices: data ?? [], current_device_id: deviceId });
  }
  if (action === "devices/approve") {
    return fail("Device approvals are now sent to your owner's email address.", 410);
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
    return fail("Device approvals are now handled through email.", 410);
    if (!current.is_primary) return fail("Only the primary device can deny requests.", 403);
    if (!validUuid(targetId)) return fail("Invalid device request");
    const { error } = await admin.from("quickdrop_devices").update({ status: "revoked", approval_nonce: null, nonce_expires_at: null }).eq("id", targetId).eq("user_id", user.id).eq("status", "pending");
    if (error) return fail("Could not deny this request.", 500);
    return json({ denied: true });
  }
  if (action === "devices/revoke") {
    if (!validUuid(targetId) || targetId === deviceId) return fail("برای لغو دسترسی این دستگاه، از دستگاه دیگری استفاده کن.");
    const { data: target } = await admin.from("quickdrop_devices").select("id,status").eq("id", targetId).eq("user_id", user.id).maybeSingle();
    if (!target || target.status !== "approved") return fail("This device is not currently trusted.", 404);
    const { error } = await admin.from("quickdrop_devices").update({ status: "revoked", token_hash: "revoked", approval_nonce: null, nonce_expires_at: null }).eq("id", targetId);
    if (error) return fail("Could not revoke this device.", 500);
    await logActivity(admin, user.id, deviceId, "device_revoked", null, { target_device_id: targetId });
    return json({ revoked: true });
  }
  if (action === "devices/rename") {
    const label = String(body.label ?? "").trim().slice(0, 80);
    if (!label) return fail("Device name cannot be empty.");
    const { error } = await admin.from("quickdrop_devices").update({ label }).eq("id", deviceId).eq("user_id", user.id).eq("status", "approved");
    if (error) return fail("Could not rename this device.", 500);
    await logActivity(admin, user.id, deviceId, "device_renamed", null, { label });
    return json({ renamed: true });
  }

  if (action === "items/list") {
    let query = admin.from("items").select("id,kind,text_content,file_path,file_name,mime_type,file_size,folder_path,content_hash,created_at,expires_at,deleted_at").eq("user_id", user.id).is("deleted_at", null);
    if (typeof body.folder_path === "string" && body.folder_path) query = query.eq("folder_path", safeFolderPath(body.folder_path));
    const { data, error } = await query.order("created_at", { ascending: false }).limit(500);
    if (error) return fail("Could not load transfers.", 500);
    return json({ items: data ?? [] });
  }
  if (action === "items/move") {
    if (!validUuid(targetId)) return fail("Invalid item.");
    let folderPath = "";
    try { folderPath = safeFolderPath(body.folder_path); } catch { return fail("Invalid folder."); }
    const { data, error } = await admin.from("items").update({ folder_path: folderPath }).eq("id", targetId).eq("user_id", user.id).is("deleted_at", null).select("id").maybeSingle();
    if (error || !data) return fail("Could not move this item.", 404);
    await logActivity(admin, user.id, deviceId, "item_moved", targetId, { folder_path: folderPath });
    return json({ moved: true });
  }
  if (action === "items/list-trash") {
    const { data, error } = await admin.from("items").select("id,kind,text_content,file_path,file_name,mime_type,file_size,folder_path,created_at,expires_at,deleted_at,purge_at").eq("user_id", user.id).not("deleted_at", "is", null).order("deleted_at", { ascending: false }).limit(200);
    if (error) return fail("Could not load the trash.", 500);
    return json({ items: data ?? [] });
  }
  if (action === "folders/list") {
    const { data, error } = await admin.from("quickdrop_folders").select("id,name,parent_path,path,created_at").eq("user_id", user.id).order("path");
    if (error) return fail("Could not load folders.", 500);
    return json({ folders: data ?? [] });
  }
  if (action === "folders/create") {
    const name = String(body.name ?? "").trim().replace(/[\\/]/g, "").replace(/[\\u0000-\\u001f]/g, "").slice(0, 80);
    let parent = "";
    try { parent = safeFolderPath(body.parent_path); } catch { return fail("Invalid parent folder."); }
    if (!name || name === "." || name === "..") return fail("Choose a valid folder name.");
    const path = parent ? parent + "/" + name : name;
    const { data, error } = await admin.from("quickdrop_folders").insert({ user_id: user.id, name, parent_path: parent, path }).select("id,name,parent_path,path").single();
    if (error) return fail(error.code === "23505" ? "A folder with this name already exists here." : "Could not create folder.", error.code === "23505" ? 409 : 500);
    await logActivity(admin, user.id, deviceId, "folder_created", null, { path });
    return json({ folder: data });
  }
  if (action === "activity/list") {
    const { data, error } = await admin.from("quickdrop_activity").select("id,device_id,action,item_id,metadata,created_at").eq("user_id", user.id).order("created_at", { ascending: false }).limit(150);
    if (error) return fail("Could not load activity history.", 500);
    return json({ activity: data ?? [] });
  }
  if (action === "items/check-duplicate") {
    const hash = String(body.content_hash ?? "");
    if (!/^[a-f0-9]{64}$/i.test(hash)) return fail("Invalid file fingerprint.");
    const { data, error } = await admin.from("items").select("id,file_name,file_size,created_at,folder_path").eq("user_id", user.id).eq("content_hash", hash).is("deleted_at", null).limit(1).maybeSingle();
    if (error) return fail("Could not check for duplicate files.", 500);
    return json({ duplicate: !!data, item: data ?? null });
  }
  if (action === "items/add-text") {
    const text = String(body.text ?? "");
    if (!text.trim() || text.length > 200000) return fail("Text is empty or too large.");
    let expiresAt: string | null;
    try { expiresAt = expiry(body.expiry_hours); } catch { return fail("Invalid expiry option."); }
    let folderPath = "";
    try { folderPath = safeFolderPath(body.folder_path); } catch { return fail("Invalid folder."); }
    const { data, error } = await admin.from("items").insert({ user_id: user.id, kind: "text", text_content: text, folder_path: folderPath, expires_at: expiresAt }).select("id").single();
    if (error) return fail("Could not save this text.", 500);
    await logActivity(admin, user.id, deviceId, "text_sent", data.id, { length: text.length, folder_path: folderPath });
    return json({ id: data.id });
  }
  if (action === "items/upload-ticket") {
    const size = Number(body.file_size ?? 0);
    if (!Number.isFinite(size) || size <= 0 || size > MAX_FILE_SIZE) return fail("File size must be between 1 byte and 100 MB.");
    let expiresAt: string | null;
    try { expiresAt = expiry(body.expiry_hours); } catch { return fail("Invalid expiry option."); }
    const fileName = safeName(body.file_name);
    const resumePath = String(body.resume_path ?? "");
    const safeResume = resumePath.startsWith(user.id + "/") &&
      resumePath.length <= 512 &&
      !resumePath.split("/").some((part) => !part || part === "." || part === "..");
    const path = safeResume ? resumePath : user.id + "/" + crypto.randomUUID() + "/" + fileName;
    const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(path, { upsert: true });
    if (error || !data?.token) return fail("Could not prepare the upload.", 500);
    return json({ path, token: data.token, file_name: fileName, file_size: size, mime_type: String(body.mime_type ?? "application/octet-stream").slice(0, 120), expires_at: expiresAt });
  }
  if (action === "items/register-file") {
    const path = String(body.path ?? "");
    if (!path.startsWith(user.id + "/")) return fail("Invalid file path.", 403);
    const { data: alreadyRegistered } = await admin.from("items").select("id").eq("user_id", user.id).eq("file_path", path).maybeSingle();
    if (alreadyRegistered) return json({ saved: true, idempotent: true });
    const size = Number(body.file_size ?? 0);
    if (!Number.isFinite(size) || size <= 0 || size > MAX_FILE_SIZE) return fail("Invalid file size.");
    let folderPath = "";
    try { folderPath = safeFolderPath(body.folder_path); } catch { return fail("Invalid folder."); }
    const contentHash = String(body.content_hash ?? "");
    if (contentHash && !/^[a-f0-9]{64}$/i.test(contentHash)) return fail("Invalid file fingerprint.");
    const { error } = await admin.from("items").insert({
      user_id: user.id, kind: "file", file_path: path, file_name: safeName(body.file_name),
      mime_type: String(body.mime_type ?? "application/octet-stream").slice(0, 120), file_size: size,
      folder_path: folderPath, content_hash: contentHash || null,
      expires_at: body.expires_at === null ? null : new Date(String(body.expires_at)).toISOString()
    });
    if (error) {
      await admin.storage.from(BUCKET).remove([path]);
      return fail("Could not save the file information.", 500);
    }
    const { data: inserted } = await admin.from("items").select("id").eq("user_id", user.id).eq("file_path", path).maybeSingle();
    if (inserted?.id) await logActivity(admin, user.id, deviceId, "file_uploaded", inserted.id, { file_name: safeName(body.file_name), file_size: size, folder_path: folderPath });
    return json({ saved: true });
  }
  if (action === "items/download-ticket") {
    if (!validUuid(targetId)) return fail("Invalid item");
    const { data: item } = await admin.from("items").select("file_path,file_name,file_size,mime_type").eq("id", targetId).eq("user_id", user.id).maybeSingle();
    if (!item?.file_path) return fail("File not found.", 404);
    const { data, error } = await admin.storage.from(BUCKET).createSignedUrl(item.file_path, 600, { download: item.file_name || true });
    if (error || !data?.signedUrl) return fail("Could not prepare the download.", 500);
    await logActivity(admin, user.id, deviceId, "file_accessed", targetId, { file_name: item.file_name });
    return json({ url: data.signedUrl, file_name: item.file_name, file_size: item.file_size, mime_type: item.mime_type });
  }
  if (action === "items/delete") {
    if (!validUuid(targetId)) return fail("Invalid item");
    const { data: item } = await admin.from("items").select("id,file_path").eq("id", targetId).eq("user_id", user.id).is("deleted_at", null).maybeSingle();
    if (!item) return fail("Item not found.", 404);
    const now = new Date().toISOString();
    const { error } = await admin.from("items").update({ deleted_at: now, purge_at: new Date(Date.now() + 30 * 86400000).toISOString(), expires_at: null }).eq("id", targetId).eq("user_id", user.id);
    if (error) return fail("Could not move the item to trash.", 500);
    await admin.from("quickdrop_shares").update({ revoked_at: now }).eq("item_id", targetId).is("revoked_at", null);
    await logActivity(admin, user.id, deviceId, "item_trashed", targetId, {});
    return json({ deleted: true, moved_to_trash: true });
  }
  if (action === "items/restore") {
    if (!validUuid(targetId)) return fail("Invalid item.");
    const { data, error } = await admin.from("items").update({ deleted_at: null, purge_at: null }).eq("id", targetId).eq("user_id", user.id).not("deleted_at", "is", null).select("id").maybeSingle();
    if (error || !data) return fail("Could not restore this item.", 404);
    await logActivity(admin, user.id, deviceId, "item_restored", targetId, {});
    return json({ restored: true });
  }
  if (action === "items/delete-permanent") {
    if (!validUuid(targetId)) return fail("Invalid item.");
    const { data: item } = await admin.from("items").select("id,file_path").eq("id", targetId).eq("user_id", user.id).not("deleted_at", "is", null).maybeSingle();
    if (!item) return fail("Item not found in trash.", 404);
    if (item.file_path) {
      const { error: storageError } = await admin.storage.from(BUCKET).remove([item.file_path]);
      if (storageError) return fail("Could not permanently delete the file.", 500);
    }
    await admin.from("quickdrop_shares").delete().eq("item_id", targetId);
    const { error } = await admin.from("items").delete().eq("id", targetId).eq("user_id", user.id);
    if (error) return fail("Could not permanently delete the item.", 500);
    await logActivity(admin, user.id, deviceId, "item_deleted_permanently", targetId, {});
    return json({ permanently_deleted: true });
  }
  if (action === "shares/create") {
    if (!validUuid(targetId)) return fail("Invalid item.");
    const { data: item } = await admin.from("items").select("id,deleted_at").eq("id", targetId).eq("user_id", user.id).is("deleted_at", null).maybeSingle();
    if (!item) return fail("Item not found.", 404);
    const hours = Number(body.expiry_hours ?? 24);
    if (![1,24,168].includes(hours)) return fail("Invalid share expiration.");
    const token = b64url(crypto.getRandomValues(new Uint8Array(48)));
    const { data, error } = await admin.from("quickdrop_shares").insert({
      user_id: user.id, item_id: targetId, token_hash: await sha256(token),
      expires_at: new Date(Date.now() + hours * 3600000).toISOString()
    }).select("id,expires_at").single();
    if (error || !data) return fail("Could not create a share link.", 500);
    await logActivity(admin, user.id, deviceId, "share_created", targetId, { share_id: data.id, expires_at: data.expires_at });
    return json({ share_id: data.id, token, expires_at: data.expires_at });
  }
  if (action === "shares/list") {
    const { data, error } = await admin.from("quickdrop_shares").select("id,item_id,expires_at,revoked_at,created_at,access_count,items(file_name,kind)").eq("user_id", user.id).order("created_at", { ascending: false }).limit(100);
    if (error) return fail("Could not load share links.", 500);
    return json({ shares: data ?? [] });
  }
  if (action === "shares/revoke") {
    if (!validUuid(targetId)) return fail("Invalid share.");
    const { error } = await admin.from("quickdrop_shares").update({ revoked_at: new Date().toISOString() }).eq("id", targetId).eq("user_id", user.id).is("revoked_at", null);
    if (error) return fail("Could not revoke this share.", 500);
    return json({ revoked: true });
  }

  return fail("Unknown action.", 404);
});