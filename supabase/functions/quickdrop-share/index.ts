import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const PROJECT_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const BUCKET = "quickdrop-files";
const cors = {
  "Access-Control-Allow-Origin": "https://itzarshiara.github.io",
  "Access-Control-Allow-Headers": "content-type, apikey",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};
function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);
  const origin = req.headers.get("origin") ?? "";
  if (origin && origin !== "https://itzarshiara.github.io") return json({ error: "Origin not allowed." }, 403);
  if (!PROJECT_URL || !SERVICE_KEY) return json({ error: "Share service is not configured." }, 500);
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, 400); }
  const id = String(body.id ?? "");
  const token = String(body.token ?? "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) || token.length < 32 || token.length > 160) {
    return json({ error: "This share link is invalid." }, 404);
  }
  const admin = createClient(PROJECT_URL, SERVICE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data: share } = await admin.from("quickdrop_shares")
    .select("id,user_id,item_id,token_hash,expires_at,revoked_at,access_count")
    .eq("id", id).maybeSingle();
  if (!share || share.revoked_at || new Date(share.expires_at).getTime() <= Date.now() || share.token_hash !== await sha256(token)) {
    return json({ error: "This link has expired or been revoked." }, 410);
  }
  const { data: item } = await admin.from("items")
    .select("id,kind,text_content,file_path,file_name,mime_type,file_size,deleted_at")
    .eq("id", share.item_id).eq("user_id", share.user_id).maybeSingle();
  if (!item || item.deleted_at) return json({ error: "This item is no longer available." }, 404);
  await admin.from("quickdrop_shares").update({ access_count: Number(share.access_count || 0) + 1 }).eq("id", id);
  await admin.from("quickdrop_activity").insert({ user_id: share.user_id, device_id: null, action: "share_accessed", item_id: item.id, metadata: { share_id: id } });
  if (item.kind === "text") {
    return json({ kind: "text", title: (String(item.text_content || "").split("\n")[0] || "Shared text").slice(0, 100), text: item.text_content, expires_at: share.expires_at });
  }
  const { data: signed, error } = await admin.storage.from(BUCKET).createSignedUrl(item.file_path, 300, { download: item.file_name || true });
  if (error || !signed?.signedUrl) return json({ error: "Could not prepare this file." }, 500);
  return json({ kind: "file", title: item.file_name, mime_type: item.mime_type, file_size: item.file_size, url: signed.signedUrl, expires_at: share.expires_at });
});
