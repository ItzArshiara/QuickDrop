import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
const EXPECTED_HASH = "e630864141c8b64d7938b7d6820587176d6919f044480f424dc72c66333275a3";
async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
Deno.serve(async (req: Request) => {
  const supplied = req.headers.get("x-quickdrop-cleanup") || "";
  if (!supplied || await sha256(supplied) !== EXPECTED_HASH) return new Response("Unauthorized", { status: 401 });
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return Response.json({ error: "Missing server credentials" }, { status: 500 });
  const admin = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
  const now = new Date().toISOString();
  const [expiredResult, trashResult] = await Promise.all([
    admin.from("items").select("id,file_path").not("expires_at", "is", null).lte("expires_at", now).limit(500),
    admin.from("items").select("id,file_path").not("purge_at", "is", null).lte("purge_at", now).limit(500)
  ]);
  if (expiredResult.error) return Response.json({ error: expiredResult.error.message }, { status: 500 });
  if (trashResult.error) return Response.json({ error: trashResult.error.message }, { status: 500 });
  const unique = new Map<string, { id: string; file_path: string | null }>();
  for (const row of [...(expiredResult.data ?? []), ...(trashResult.data ?? [])]) unique.set(row.id, row);
  const expired = [...unique.values()];
  if (expired.length) {
    const paths = expired.filter((x) => x.file_path).map((x) => x.file_path!);
    if (paths.length) {
      const { error: storageError } = await admin.storage.from("quickdrop-files").remove(paths);
      if (storageError) return Response.json({ error: storageError.message }, { status: 500 });
    }
    const { error: deleteError } = await admin.from("items").delete().in("id", expired.map((x) => x.id));
    if (deleteError) return Response.json({ error: deleteError.message }, { status: 500 });
  }
  const retentionCutoff = new Date(Date.now() - 30 * 86400000).toISOString();
  const [approvalsCleanup, sharesCleanup, activityCleanup] = await Promise.all([
    admin.from("quickdrop_email_approvals").delete().lt("created_at", new Date(Date.now() - 86400000).toISOString()),
    admin.from("quickdrop_shares").delete().or("expires_at.lt." + retentionCutoff + ",revoked_at.lt." + retentionCutoff),
    admin.from("quickdrop_activity").delete().lt("created_at", new Date(Date.now() - 180 * 86400000).toISOString())
  ]);
  const cleanupError = approvalsCleanup.error || sharesCleanup.error || activityCleanup.error;
  if (cleanupError) return Response.json({ error: cleanupError.message, deleted: expired.length }, { status: 500 });
  return Response.json({ deleted: expired.length });
});
