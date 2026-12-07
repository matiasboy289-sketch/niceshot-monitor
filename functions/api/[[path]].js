// Cloudflare Pages Function: same-origin API passthrough.
// Environment variable in Pages: NICESV_API_ORIGIN = https://niceshot-api.matiasboy289.workers.dev
// Uses a fixed allowlisted origin to avoid an open proxy.
const FALLBACK_ORIGIN = "https://niceshot-api.matiasboy289.workers.dev";
export async function onRequest(context) {
  const origin = context.env.NICESV_API_ORIGIN || FALLBACK_ORIGIN;
  if (origin !== FALLBACK_ORIGIN) return new Response("API origin not allowed", { status: 500 });
  const from = new URL(context.request.url);
  if (from.pathname === "/api/status/cherryclubs" && context.request.method === "GET") {
    try {
      const response = await fetch("https://niceshot-monitor.onrender.com/api/status/cherryclubs", { signal: AbortSignal.timeout(25000) });
      return new Response(response.body, {status: response.status, headers: {"Content-Type":"application/json","Cache-Control":"no-store"}});
    } catch {
      return new Response(JSON.stringify({online:false,address:"38.7.197.74:27078",error:"Monitor CherryClubs temporalmente no disponible"}), {status:503,headers:{"Content-Type":"application/json"}});
    }
  }
  const target = new URL(from.pathname + from.search, origin);
  const request = new Request(target.toString(), context.request);
  const response = await fetch(request);
  return response;
}
