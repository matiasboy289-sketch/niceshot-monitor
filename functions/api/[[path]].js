// Cloudflare Pages Function: same-origin API passthrough.
// Environment variable in Pages: NICESV_API_ORIGIN = https://niceshot-api.matiasboy289.workers.dev
// Uses a fixed allowlisted origin to avoid an open proxy.
const FALLBACK_ORIGIN = "https://niceshot-api.matiasboy289.workers.dev";
const NEW_STEAM = {cherryadmin3:"76561198854582534",ice:"Ice403978",rain:"Ra1nnx",founder2:"76561199036217593",vip1:"_desvergonzadaintergalactica",vip3:"eeniemeenieminymo",vip5:"SameNumberSameHood",vip2:"Chinitaa_14",cherryadmin:"76561199140737268",sharedvip:"76561199802141611",cherryadmin2:"76561199833351824"};
function cleanAvatar(value){
  try{
    const u=new URL(String(value||"").trim().replace(/<!\[CDATA\[|\]\]>/g,"").trim().replace(/&amp;/g,"&"));
    if(u.protocol==="http:")u.protocol="https:";
    return u.protocol==="https:" && /(^|\.)(steamstatic\.com|steamusercontent\.com|steamcommunity\.com|akamaihd\.net|steamcontent\.com|steamstatic\.net)$/.test(u.hostname)?u.href:null;
  }catch{return null;}
}
async function newSteamProfile(id, context) {
  const url="https://steamcommunity.com/"+(/^\d+$/.test(id)?"profiles/":"id/")+encodeURIComponent(id)+"/";
  const cache=caches.default;
  const key=new Request(new URL("/api/steam-cache-v6/"+id,context.request.url));
  const cached=await cache.match(key);if(cached)return cached;
  let name=null,avatar=null;
  const options={headers:{"User-Agent":"NiceSV-Monitor/1.1"},signal:AbortSignal.timeout(7500)};
  const results=await Promise.allSettled([fetch(url+"?xml=1",options).then(r=>r.ok?r.text():""),fetch(url,{...options,signal:AbortSignal.timeout(7500)}).then(r=>r.ok?r.text():"")]);
  const xml=results[0].value||"",html=results[1].value||"";
  const read=tag=>{const m=xml.match(new RegExp("<"+tag+"(?:\\s[^>]*)?>([\\s\\S]*?)</"+tag+">","i"));return m?m[1].trim().replace(/<!\[CDATA\[|\]\]>/g,"").trim():null};
  name=read("steamID");
  avatar=cleanAvatar(read("avatarFull"))||cleanAvatar(read("avatarMedium"))||cleanAvatar(read("avatarIcon"));
  const meta={};
  for(const m of html.matchAll(/<meta\b[^>]*>/gi)){
    const attrs={};for(const a of m[0].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))attrs[a[1].toLowerCase()]=a[2]??a[3];
    if(attrs.property||attrs.name)meta[attrs.property||attrs.name]=attrs.content;
  }
  name=name||meta["og:title"]?.replace(/^Steam Community\s*::\s*/i,"");
  avatar=avatar||cleanAvatar(meta["og:image"])||cleanAvatar(meta["twitter:image"]);
  if(!avatar){
    const match=html.match(/https?:\/\/(?:avatars\.[\w.-]+|cdn\.[\w.-]+)\/(?:steamcommunity\/public\/images\/avatars\/[a-f0-9]{2}\/)?[a-f0-9]{40}(?:_full|_medium)?\.jpg/i);
    avatar=cleanAvatar(match?.[0]);
  }
  name=name?.replace(/<!\[CDATA\[|\]\]>/g,"").trim()||null;
  const response=new Response(JSON.stringify({name,avatar,profile_url:url,revision:"steam-v6"}),{headers:{"Content-Type":"application/json","Cache-Control":"public, max-age="+(name&&avatar?300:30)}});
  context.waitUntil(cache.put(key,response.clone()).catch(()=>{}));return response;
}
export async function onRequest(context) {
  const origin = context.env.NICESV_API_ORIGIN || FALLBACK_ORIGIN;
  if (origin !== FALLBACK_ORIGIN) return new Response("API origin not allowed", { status: 500 });
  const from = new URL(context.request.url);
  // NICE SV uses the same A2S backend as CherryClubs; retain plugin fallback.
  if (from.pathname === "/api/status" && context.request.method === "GET") {
    const read = async (url) => {
      try {
        const response = await fetch(url, {signal: AbortSignal.timeout(25000)});
        if (!response.ok) return null;
        return await response.json();
      } catch { return null; }
    };
    const [a2s, plugin] = await Promise.all([
      read("https://niceshot-monitor.onrender.com/api/status"),
      read(origin + "/api/status")
    ]);
    const data = a2s?.online ? {...(plugin?.online ? plugin : {}), ...a2s, source:"A2S"} :
      plugin?.online ? plugin : {...(a2s || plugin || {}), online:false, address:"38.7.197.74:25579", error:"Sin respuesta A2S ni del plugin; no confirma que el servidor esté apagado."};
    return new Response(JSON.stringify(data), {headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
  }
  if (from.pathname === "/api/status/cherryclubs" && context.request.method === "GET") {
    try {
      const response = await fetch("https://niceshot-monitor.onrender.com/api/status/cherryclubs", { signal: AbortSignal.timeout(25000) });
      return new Response(response.body, {status: response.status, headers: {"Content-Type":"application/json","Cache-Control":"no-store"}});
    } catch {
      return new Response(JSON.stringify({online:false,address:"38.7.197.74:27078",error:"Monitor CherryClubs temporalmente no disponible"}), {status:503,headers:{"Content-Type":"application/json"}});
    }
  }
  if(context.request.method==="GET" && from.pathname.startsWith("/api/steam-avatar/")){
    const key=from.pathname.split("/").pop();
    if(Object.hasOwn(NEW_STEAM,key)&&["vip2","cherryadmin","sharedvip","cherryadmin2","cherryadmin3"].includes(key)){const r=await newSteamProfile(NEW_STEAM[key],context);const p=await r.json();if(p.avatar)return Response.redirect(p.avatar,302);if(["vip2","cherryadmin","sharedvip","cherryadmin2","cherryadmin3"].includes(key))return new Response(null,{status:404});}
  }
  if(context.request.method==="GET" && from.pathname==="/api/steam-profile"){
    const key=from.searchParams.get("user");
    if(Object.hasOwn(NEW_STEAM,key)&&["vip2","cherryadmin","sharedvip","cherryadmin2","cherryadmin3"].includes(key)){
      const r=await newSteamProfile(NEW_STEAM[key],context);const p=await r.clone().json();
      if(p.avatar||["vip2","cherryadmin","sharedvip","cherryadmin2","cherryadmin3"].includes(key))return r;
    }
  }
  const target = new URL(from.pathname + from.search, origin);
  const request = new Request(target.toString(), context.request);
  const response = await fetch(request);
  return response;
}
