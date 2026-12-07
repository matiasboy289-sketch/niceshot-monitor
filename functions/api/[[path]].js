// Cloudflare Pages Function: same-origin API passthrough.
// Environment variable in Pages: NICESV_API_ORIGIN = https://niceshot-api.matiasboy289.workers.dev
// Uses a fixed allowlisted origin to avoid an open proxy.
const FALLBACK_ORIGIN = "https://niceshot-api.matiasboy289.workers.dev";
const NEW_STEAM = {vip2:"Chinitaa_14",cherryadmin:"76561199140737268",sharedvip:"76561199802141611",cherryadmin2:"76561199833351824"};
function cleanAvatar(value){
  try{
    const u=new URL(String(value||"").trim().replace(/&amp;/g,"&"));
    if(u.protocol==="http:")u.protocol="https:";
    return u.protocol==="https:" && /(^|\.)(steamstatic\.com|steamusercontent\.com|steamcommunity\.com|akamaihd\.net)$/.test(u.hostname)?u.href:null;
  }catch{return null;}
}
async function newSteamProfile(id, context) {
  const url = "https://steamcommunity.com/" + (/^\d+$/.test(id)?"profiles/":"id/") + encodeURIComponent(id) + "/";
  const cache = caches.default;
  const key = new Request(new URL("/api/steam-cache-v3/" + id, context.request.url));
  const cached = await cache.match(key);
  if (cached) return cached;
  let name = null, avatar = null;
  try {
    const r = await fetch(url+"?xml=1",{signal:AbortSignal.timeout(8000)});
    if(r.ok){
      const xml=await r.text();
      const read=tag=>{const m=xml.match(new RegExp("<"+tag+">([\\s\\S]*?)</"+tag+">","i"));return m?m[1].trim().replace(/^<!\\[CDATA\\[|\\]\\]>$/g,"").trim():null};
      name=read("steamID");avatar=read("avatarFull");
      avatar=cleanAvatar(avatar)||cleanAvatar(read("avatarMedium"))||cleanAvatar(read("avatarIcon"));
    }
  } catch {}
  if(!name||!avatar)try{
    const r=await fetch(url,{signal:AbortSignal.timeout(7000)});
    if(r.ok){const h=await r.text();name=name||h.match(/<meta\\s+[^>]*property=["']og:title["'][^>]*content=["']([^"']+)/i)?.[1]?.replace(/^Steam Community\\s*::\\s*/i,"");avatar=avatar||h.match(/<meta\\s+[^>]*property=["']og:image["'][^>]*content=["']([^"']+)/i)?.[1];}
  }catch{}
  avatar=cleanAvatar(avatar);
  const response=new Response(JSON.stringify({name,avatar,profile_url:url}),{headers:{"Content-Type":"application/json","Cache-Control":"public, max-age="+(name&&avatar?300:30)}});
  context.waitUntil(cache.put(key,response.clone()).catch(()=>{}));
  return response;
}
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
  if(context.request.method==="GET" && from.pathname==="/api/steam-avatar/vip2"){
    const r=await newSteamProfile(NEW_STEAM.vip2,context);const p=await r.json();return p.avatar?Response.redirect(p.avatar,302):new Response(null,{status:404});
  }
  if(context.request.method==="GET" && from.pathname==="/api/steam-profile"){
    const key=from.searchParams.get("user");
    if(Object.hasOwn(NEW_STEAM,key))return newSteamProfile(NEW_STEAM[key],context);
  }
  const target = new URL(from.pathname + from.search, origin);
  const request = new Request(target.toString(), context.request);
  const response = await fetch(request);
  return response;
}
