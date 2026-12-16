import { connect } from "cloudflare:sockets";
const demoName=/^auto-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})-([a-zA-Z0-9_-]+)\.dem$/;
async function demoOrigin(path,host="38.7.197.74",port=25580){
 const socket=connect({hostname:host,port});const reader=socket.readable.getReader();const writer=socket.writable.getWriter();let timer;
 try{
 const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{socket.close().catch(()=>{});reject(Error("Origin timeout"));},10000)});
 await Promise.race([socket.opened,timeout]);
 await writer.write(new TextEncoder().encode("GET "+path+" HTTP/1.1\r\nHost: "+host+"\r\nConnection: close\r\n\r\n"));writer.releaseLock();
 let bytes=new Uint8Array(0),end=-1;
 while(end<0){const {value,done}=await Promise.race([reader.read(),timeout]);if(done)throw Error("Incomplete header");const next=new Uint8Array(bytes.length+value.length);next.set(bytes);next.set(value,bytes.length);bytes=next;for(let i=0;i+3<bytes.length;i++)if(bytes[i]===13&&bytes[i+1]===10&&bytes[i+2]===13&&bytes[i+3]===10){end=i;break;}if(end<0&&bytes.length>8192)throw Error("Header too large");}
 clearTimeout(timer);const header=new TextDecoder().decode(bytes.slice(0,end));const status=Number(header.match(/^HTTP\/1\.[01] (\d{3})/)?.[1]);const length=Number(header.match(/\r\nContent-Length: (\d+)/i)?.[1]);if(!Number.isSafeInteger(length)||length<0||length>500000000||!status)throw Error("Invalid origin response");let remaining=length,first=bytes.slice(end+4);
 const body=new ReadableStream({async pull(controller){try{if(remaining===0){controller.close();await socket.close();return;}let value;if(first){value=first;first=null;}else{const r=await reader.read();if(r.done)throw Error("Truncated demo");value=r.value;}if(value.length>remaining)throw Error("Invalid length");remaining-=value.length;if(value.length)controller.enqueue(value);if(remaining===0){controller.close();await socket.close();}}catch(e){controller.error(e);await socket.close().catch(()=>{});}},cancel(){return socket.close();}});
 return {status,length,body};
 }catch(e){clearTimeout(timer);await socket.close().catch(()=>{});throw e;}
}
async function demoAPI(context,from){
 const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
 if(context.request.method!=="GET")return json({error:"Method not allowed"},405);
 try{
 if(from.pathname==="/api/demos"){const r=await demoOrigin("/list");if(r.status!==200||r.length>1000000){await r.body.cancel();throw Error("List unavailable");}const list=await new Response(r.body).json();if(!Array.isArray(list))throw Error("Invalid list");const demos=list.flatMap(d=>{const m=demoName.exec(d.name);return m?[{server:"nice",name:d.name,date:m[1]+"-"+m[2]+"-"+m[3],time:m[4]+":"+m[5],map:m[6],size:d.size,modified:d.modified}]:[];}).sort((a,b)=>b.name.localeCompare(a.name));return json({demos,servers:{nice:"online",cherry:"pending"}});}
 if(from.pathname==="/api/demos/download"){const name=from.searchParams.get("name");if(from.searchParams.get("server")!=="nice"||!demoName.test(name||""))return json({error:"Invalid demo"},400);const r=await demoOrigin("/download/"+name);if(r.status!==200){await r.body.cancel();return json({error:"Demo unavailable"},404);}return new Response(r.body,{headers:{"Content-Type":"application/octet-stream","Content-Disposition":'attachment; filename="'+name+'"',"Content-Length":String(r.length),"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});}
 return json({error:"Not found"},404);
 }catch{return json({error:"Demo origin unavailable"},502);}
}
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
  if(from.pathname==="/api/demos"||from.pathname==="/api/demos/download")return demoAPI(context,from);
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
