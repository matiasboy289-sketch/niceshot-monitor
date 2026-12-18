
import { connect } from "cloudflare:sockets";

const demoName =
  /^auto-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})-([a-zA-Z0-9_-]+)\.dem$/;

// ======================================================
// CONFIGURACION DE SERVIDORES
// ======================================================

const DEMO_SERVERS = {
  nice: {
    host: "38.7.197.74",
    port: 25580
  },
  cherry: {
    host: "38.7.197.74",
    port: 27079
  }
};

const FALLBACK_ORIGIN =
  "https://niceshot-api.matiasboy289.workers.dev";

const NEW_STEAM = {
  cherryadmin3: "76561198854582534",
  ice: "Ice403978",
  rain: "Ra1nnx",
  founder2: "76561199036217593",
  vip1: "_desvergonzadaintergalactica",
  vip3: "eeniemeenieminymo",
  vip5: "SameNumberSameHood",
  vip2: "Chinitaa_14",
  cherryadmin: "76561199140737268",
  sharedvip: "76561199802141611",
  cherryadmin2: "76561199833351824"
};

const CHERRY_STEAM_KEYS = [
  "vip2",
  "cherryadmin",
  "sharedvip",
  "cherryadmin2",
  "cherryadmin3"
];

// ======================================================
// CONEXION AL SERVIDOR DE DEMOS
// ======================================================

async function demoOrigin(
  path,
  host = "38.7.197.74",
  port = 25580
) {
  const socket = connect({
    hostname: host,
    port
  });

  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();

  let timer;

  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        socket.close().catch(() => {});
        reject(Error("Origin timeout"));
      }, 10000);
    });

    await Promise.race([
      socket.opened,
      timeout
    ]);

    await writer.write(
      new TextEncoder().encode(
        "GET " + path +
        " HTTP/1.1\r\n" +
        "Host: " + host + "\r\n" +
        "Connection: close\r\n\r\n"
      )
    );

    writer.releaseLock();

    let bytes = new Uint8Array(0);
    let end = -1;

    while (end < 0) {
      const { value, done } = await Promise.race([
        reader.read(),
        timeout
      ]);

      if (done) {
        throw Error("Incomplete header");
      }

      const next = new Uint8Array(
        bytes.length + value.length
      );

      next.set(bytes);
      next.set(value, bytes.length);
      bytes = next;

      for (let i = 0; i + 3 < bytes.length; i++) {
        if (
          bytes[i] === 13 &&
          bytes[i + 1] === 10 &&
          bytes[i + 2] === 13 &&
          bytes[i + 3] === 10
        ) {
          end = i;
          break;
        }
      }

      if (end < 0 && bytes.length > 8192) {
        throw Error("Header too large");
      }
    }

    const header = new TextDecoder().decode(
      bytes.slice(0, end)
    );

    const status = Number(
      header.match(/^HTTP\/1\.[01] (\d{3})/)?.[1]
    );

    const length = Number(
      header.match(/\r\nContent-Length: (\d+)/i)?.[1]
    );

    if (
      !Number.isSafeInteger(length) ||
      length < 0 ||
      length > 500000000 ||
      !status
    ) {
      throw Error("Invalid origin response");
    }

    clearTimeout(timer);

    let remaining = length;
    let first = bytes.slice(end + 4);

    if (first.length > remaining) {
      throw Error("Invalid response length");
    }

    const body = new ReadableStream({
      async pull(controller) {
        try {
          if (remaining === 0) {
            controller.close();
            await socket.close();
            return;
          }

          let value;

          if (first.length > 0) {
            value = first;
            first = new Uint8Array(0);
          } else {
            const r = await reader.read();

            if (r.done) {
              throw Error("Truncated demo");
            }

            value = r.value;
          }

          if (value.length > remaining) {
            throw Error("Invalid length");
          }

          remaining -= value.length;

          if (value.length) {
            controller.enqueue(value);
          }

          if (remaining === 0) {
            controller.close();
            await socket.close();
          }
        } catch (e) {
          controller.error(e);
          await socket.close().catch(() => {});
        }
      },

      cancel() {
        return socket.close();
      }
    });

    return {
      status,
      length,
      body
    };

  } catch (e) {
    clearTimeout(timer);
    await socket.close().catch(() => {});
    throw e;
  }
}

// ======================================================
// API DE DEMOS NICE SV + CHERRY CLUBS
// ======================================================

async function demoAPI(context, from) {
  const json = (data, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store"
      }
    });

  if (context.request.method !== "GET") {
    return json({
      error: "Method not allowed"
    }, 405);
  }

  try {

    // LISTAR DEMOS

    if (from.pathname === "/api/demos") {

      const servers = ["nice", "cherry"];

      const results = await Promise.all(
        servers.map(async server => {
          try {
            const config = DEMO_SERVERS[server];

            const r = await demoOrigin(
              "/list",
              config.host,
              config.port
            );

            if (
              r.status !== 200 ||
              r.length > 1000000
            ) {
              await r.body.cancel();
              throw Error("List unavailable");
            }

            const list = await new Response(
              r.body
            ).json();

            if (!Array.isArray(list)) {
              throw Error("Invalid list");
            }

            const demos = list.flatMap(d => {
              if (
                !d ||
                typeof d.name !== "string"
              ) {
                return [];
              }

              const m = demoName.exec(d.name);

              if (!m) {
                return [];
              }

              return [{
                server,
                name: d.name,
                date:
                  m[1] + "-" +
                  m[2] + "-" +
                  m[3],
                time:
                  m[4] + ":" +
                  m[5],
                map: m[6],
                size: d.size,
                modified: d.modified
              }];
            });

            return {
              server,
              online: true,
              demos
            };

          } catch {
            return {
              server,
              online: false,
              demos: []
            };
          }
        })
      );

      const demos = results
        .flatMap(r => r.demos)
        .sort((a, b) =>
          b.name.localeCompare(a.name)
        );

      return json({
        demos,
        servers: {
          nice: results.find(
            r => r.server === "nice"
          ).online ? "online" : "offline",

          cherry: results.find(
            r => r.server === "cherry"
          ).online ? "online" : "offline"
        }
      });
    }

    // DESCARGAR DEMOS

    if (
      from.pathname === "/api/demos/download"
    ) {
      const name = from.searchParams.get("name");
      const server = from.searchParams.get("server");

      if (
        !name ||
        !Object.hasOwn(DEMO_SERVERS, server) ||
        !demoName.test(name)
      ) {
        return json({
          error: "Invalid demo"
        }, 400);
      }

      const config = DEMO_SERVERS[server];

      const r = await demoOrigin(
        "/download/" + name,
        config.host,
        config.port
      );

      if (r.status !== 200) {
        await r.body.cancel();

        return json({
          error: "Demo unavailable"
        }, 404);
      }

      return new Response(r.body, {
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Disposition":
            'attachment; filename="' + name + '"',
          "Content-Length": String(r.length),
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff"
        }
      });
    }

    return json({
      error: "Not found"
    }, 404);

  } catch {
    return json({
      error: "Demo origin unavailable"
    }, 502);
  }
}

// ======================================================
// LIMPIAR AVATARES STEAM
// ======================================================

function cleanAvatar(value) {
  try {
    const u = new URL(
      String(value || "")
        .trim()
        .replace(/<!\[CDATA\[|\]\]>/g, "")
        .trim()
        .replace(/&amp;/g, "&")
    );

    if (u.protocol === "http:") {
      u.protocol = "https:";
    }

    return (
      u.protocol === "https:" &&
      /(^|\.)(steamstatic\.com|steamusercontent\.com|steamcommunity\.com|akamaihd\.net|steamcontent\.com|steamstatic\.net)$/.test(
        u.hostname
      )
    ) ? u.href : null;

  } catch {
    return null;
  }
}

// ======================================================
// STEAM PROFILE
// ======================================================

async function newSteamProfile(id, context) {
  const url =
    "https://steamcommunity.com/" +
    (/^\d+$/.test(id) ? "profiles/" : "id/") +
    encodeURIComponent(id) + "/";

  const cache = caches.default;

  const key = new Request(
    new URL(
      "/api/steam-cache-v6/" + id,
      context.request.url
    )
  );

  const cached = await cache.match(key);

  if (cached) {
    return cached;
  }

  let name = null;
  let avatar = null;

  const options = {
    headers: {
      "User-Agent": "NiceSV-Monitor/1.1"
    },
    signal: AbortSignal.timeout(7500)
  };

  const results = await Promise.allSettled([
    fetch(url + "?xml=1", options)
      .then(r => r.ok ? r.text() : ""),

    fetch(url, {
      ...options,
      signal: AbortSignal.timeout(7500)
    }).then(r => r.ok ? r.text() : "")
  ]);

  const xml =
    results[0].status === "fulfilled"
      ? results[0].value
      : "";

  const html =
    results[1].status === "fulfilled"
      ? results[1].value
      : "";

  const read = tag => {
    const m = xml.match(
      new RegExp(
        "<" + tag +
        "(?:\\s[^>]*)?>([\\s\\S]*?)</" +
        tag + ">",
        "i"
      )
    );

    return m
      ? m[1]
          .trim()
          .replace(/<!\[CDATA\[|\]\]>/g, "")
          .trim()
      : null;
  };

  name = read("steamID");

  avatar =
    cleanAvatar(read("avatarFull")) ||
    cleanAvatar(read("avatarMedium")) ||
    cleanAvatar(read("avatarIcon"));

  const meta = {};

  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = {};

    for (
      const a of m[0].matchAll(
        /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
      )
    ) {
      attrs[a[1].toLowerCase()] = a[2] ?? a[3];
    }

    if (attrs.property || attrs.name) {
      meta[attrs.property || attrs.name] =
        attrs.content;
    }
  }

  name =
    name ||
    meta["og:title"]?.replace(
      /^Steam Community\s*::\s*/i,
      ""
    );

  avatar =
    avatar ||
    cleanAvatar(meta["og:image"]) ||
    cleanAvatar(meta["twitter:image"]);

  if (!avatar) {
    const match = html.match(
      /https?:\/\/(?:avatars\.[\w.-]+|cdn\.[\w.-]+)\/(?:steamcommunity\/public\/images\/avatars\/[a-f0-9]{2}\/)?[a-f0-9]{40}(?:_full|_medium)?\.jpg/i
    );

    avatar = cleanAvatar(match?.[0]);
  }

  name =
    name
      ?.replace(/<!\[CDATA\[|\]\]>/g, "")
      .trim() || null;

  const response = new Response(
    JSON.stringify({
      name,
      avatar,
      profile_url: url,
      revision: "steam-v6"
    }),
    {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control":
          "public, max-age=" +
          (name && avatar ? 300 : 30)
      }
    }
  );

  context.waitUntil(
    cache.put(key, response.clone()).catch(() => {})
  );

  return response;
}

// ======================================================
// CLOUDFLARE PAGES FUNCTION
// ======================================================

export async function onRequest(context) {
  const origin =
    context.env.NICESV_API_ORIGIN ||
    FALLBACK_ORIGIN;

  if (origin !== FALLBACK_ORIGIN) {
    return new Response(
      "API origin not allowed",
      { status: 500 }
    );
  }

  const from = new URL(
    context.request.url
  );

  // MATCHMAKING — same-origin proxy; only dedicated Steam cookies are forwarded.
  if (from.pathname.startsWith("/api/matchmaking/")) {
    const action = from.pathname.slice("/api/matchmaking/".length);
    const method = context.request.method;
    const allowed = method === "GET" ? ["login","callback","status"] :
      method === "POST" ? ["join","leave","accept","logout"] : [];
    if (!allowed.includes(action)) return new Response("Not found", {status:404});
    if (method === "POST" && context.request.headers.get("origin") !== "https://niceshot-monitor.pages.dev")
      return new Response(JSON.stringify({error:"Origen inválido"}), {status:403,headers:{"content-type":"application/json","cache-control":"no-store"}});
    const cookies = (context.request.headers.get("cookie") || "").split(";")
      .map(s => s.trim()).filter(s => /^(nsmm_session|nsmm_state)=[A-Za-z0-9_.-]{1,1024}$/.test(s)).join("; ");
    try {
      const target=new URL("https://xxlwdydzjwxxsvczgzos.supabase.co/functions/v1/nicesv-matchmaking/"+action+from.search);
      const reqHeaders={"cookie":cookies,"x-nicesv-mm-cookie":cookies,"origin":context.request.headers.get("origin")||""};
      // Ordinary status and queue operations use the established endpoints.
      if(action!=="login"&&action!=="callback"){
        const r=await fetch(target.href,{method,redirect:"manual",headers:reqHeaders,signal:AbortSignal.timeout(22000)});
        const h=new Headers({"content-type":"application/json","cache-control":"private, no-store","x-content-type-options":"nosniff"});
        if(action==="logout")h.set("set-cookie","nsmm_session=; Path=/api/matchmaking; Max-Age=0; Secure; HttpOnly; SameSite=Lax");
        return new Response(r.body,{status:r.status,headers:h});
      }
      target.searchParams.set("mm_transport","1");
      const response=await fetch(target.href,{method,redirect:"manual",headers:reqHeaders,signal:AbortSignal.timeout(22000)});
      let envelope;
      if(response.status===303){
        envelope={status:303,location:response.headers.get("location"),set_cookie:response.headers.get("set-cookie")||response.headers.get("x-nicesv-mm-set-cookie")};
      }else{
        if(!response.ok)throw Error("upstream");
        envelope=await response.json();
      }
      const headers=new Headers({"cache-control":"private, no-store","x-content-type-options":"nosniff"});
      const status=Number(envelope.status);
      if(![200,303,400,401,403,404,405,409,413,429,500,503].includes(status))throw Error("status");
      if(status===303){
        const dest=new URL(envelope.location);
        const valid=action==="login" ? dest.origin==="https://steamcommunity.com"&&dest.pathname==="/openid/login" :
          action==="callback"&&dest.origin==="https://niceshot-monitor.pages.dev"&&dest.pathname==="/matchmaking";
        if(!valid)throw Error("redirect");
        headers.set("location",dest.href);
      }
      const signedCookie=typeof envelope.set_cookie==="string"?envelope.set_cookie:"";
      const match=/^(nsmm_state|nsmm_session)=([A-Za-z0-9_.-]{0,1024}); Path=\/api\/matchmaking; Max-Age=(\d+); Secure; HttpOnly; SameSite=Lax$/.exec(signedCookie);
      if(match&&((action==="login"&&match[1]==="nsmm_state")||
        (["callback","logout"].includes(action)&&match[1]==="nsmm_session"))){
        const age=Math.min(Number(match[3]),match[1]==="nsmm_state"?600:21600);
        headers.set("set-cookie",match[1]+"="+match[2]+"; Path=/api/matchmaking; Max-Age="+age+"; Secure; HttpOnly; SameSite=Lax");
      }
      if(status===303){
        if(action==="login"&&!headers.has("set-cookie"))throw Error("no state cookie");
        return new Response(null,{status,headers});
      }
      headers.set("content-type","application/json");
      return new Response(JSON.stringify(envelope.data??{error:"Respuesta no disponible"}),{status,headers});
    } catch {
      return new Response(JSON.stringify({error:"Sala temporalmente no disponible"}),{status:503,headers:{"content-type":"application/json","cache-control":"no-store"}});
    }
  }

  // DEMOS NICE + CHERRY

  if (
    from.pathname === "/api/demos" ||
    from.pathname === "/api/demos/download"
  ) {
    return demoAPI(context, from);
  }

  // STATUS NICE SV

  if (
    from.pathname === "/api/status" &&
    context.request.method === "GET"
  ) {
    const read = async url => {
      try {
        const response = await fetch(url, {
          signal: AbortSignal.timeout(25000)
        });

        if (!response.ok) {
          return null;
        }

        return await response.json();

      } catch {
        return null;
      }
    };

    const [a2s, plugin] = await Promise.all([
      read(
        "https://niceshot-monitor.onrender.com/api/status"
      ),

      read(
        origin + "/api/status"
      )
    ]);

    const data = a2s?.online
      ? {
          ...(plugin?.online ? plugin : {}),
          ...a2s,
          ...((!plugin?.online || plugin.map !== a2s.map) ? {match_info: undefined} : {}),
          source: "A2S"
        }
      : plugin?.online
        ? plugin
        : {
            ...(a2s || plugin || {}),
            online: false,
            address: "38.7.197.74:25579",
            error:
              "Sin respuesta A2S ni del plugin; no confirma que el servidor esté apagado."
          };

    return new Response(
      JSON.stringify(data),
      {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store"
        }
      }
    );
  }

  // STATUS CHERRY CLUBS — A2S remains the primary source, plugin is optional.
  if (from.pathname === "/api/status/cherryclubs" && context.request.method === "GET") {
    const read = async target => {
      try {
        const response = await fetch(target, {signal: AbortSignal.timeout(25000)});
        return response.ok ? await response.json() : null;
      } catch { return null; }
    };
    const [a2s, plugin] = await Promise.all([
      read("https://niceshot-monitor.onrender.com/api/status/cherryclubs"),
      read(origin + "/api/status/cherryclubs")
    ]);
    const data = a2s?.online
      ? {...(plugin?.online && plugin.address === "38.7.197.74:27078" ? plugin : {}), ...a2s,
        ...((!plugin?.online || plugin.map !== a2s.map || plugin.address !== "38.7.197.74:27078") ? {match_info: undefined} : {}), source:"A2S"}
      : plugin?.online && plugin.address === "38.7.197.74:27078" ? plugin
      : {...(a2s || {}), online:false, address:"38.7.197.74:27078",
        error:"Sin respuesta A2S ni del plugin; no confirma que el servidor esté apagado."};
    return new Response(JSON.stringify(data), {headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
  }

  // STEAM AVATAR REDIRECT

  if (
    context.request.method === "GET" &&
    from.pathname.startsWith("/api/steam-avatar/")
  ) {
    const key = from.pathname.split("/").pop();

    if (
      Object.hasOwn(NEW_STEAM, key) &&
      CHERRY_STEAM_KEYS.includes(key)
    ) {
      const r = await newSteamProfile(
        NEW_STEAM[key],
        context
      );

      const p = await r.json();

      if (p.avatar) {
        return Response.redirect(
          p.avatar,
          302
        );
      }

      return new Response(null, {
        status: 404
      });
    }
  }

  // STEAM PROFILE API

  if (
    context.request.method === "GET" &&
    from.pathname === "/api/steam-profile"
  ) {
    const key = from.searchParams.get("user");

    if (
      Object.hasOwn(NEW_STEAM, key) &&
      CHERRY_STEAM_KEYS.includes(key)
    ) {
      const r = await newSteamProfile(
        NEW_STEAM[key],
        context
      );

      const p = await r.clone().json();

      if (
        p.avatar ||
        CHERRY_STEAM_KEYS.includes(key)
      ) {
        return r;
      }
    }
  }

  // API PASSTHROUGH

  const target = new URL(
    from.pathname + from.search,
    origin
  );

  const request = new Request(
    target.toString(),
    context.request
  );

  const response = await fetch(request);

  return response;
}
