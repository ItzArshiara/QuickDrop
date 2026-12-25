import "jsr:@supabase/functions-js/edge-runtime.d.ts";

Deno.serve(() => new Response(
  JSON.stringify({ error: "This endpoint is retired. Open the official QuickDrop website instead." }),
  { status: 410, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }
));
