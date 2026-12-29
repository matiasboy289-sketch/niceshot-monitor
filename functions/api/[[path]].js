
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
  port = 25580,
  listTimeout = 0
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
      }, listTimeout || 10000);
    });

    await Promise.race([
      socket.opened,
      timeout
    ]);

    await Promise.race([writer.write(
      new TextEncoder().encode(
        "GET " + path +
        " HTTP/1.1\r\n" +
        "Host: " + host + "\r\n" +
        "Connection: close\r\n\r\n"
      )
    ), timeout]);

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

    if (!listTimeout) clearTimeout(timer);

    let remaining = length;
    let first = bytes.slice(end + 4);

    if (first.length > remaining) {
      throw Error("Invalid response length");
    }

    const body = new ReadableStream({
      async pull(controller) {
        try {
          if (remaining === 0) {
            clearTimeout(timer);
            controller.close();
            await socket.close();
            return;
          }

          let value;

          if (first.length > 0) {
            value = first;
            first = new Uint8Array(0);
          } else {
            const r = await (listTimeout ? Promise.race([reader.read(), timeout]) : reader.read());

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
            clearTimeout(timer);
            controller.close();
            await socket.close();
          }
        } catch (e) {
          clearTimeout(timer);
          controller.error(e);
          await socket.close().catch(() => {});
        }
      },

      cancel() {
        clearTimeout(timer);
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
          const config = DEMO_SERVERS[server];
          const cacheKey = new Request(new URL("/api/demo-archive-cache-v1/" + server, context.request.url));
          let reason = "connection";
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const r = await demoOrigin("/list", config.host, config.port, 6500);
              if (r.status !== 200 || r.length > 1000000) {
                await r.body.cancel();
                throw Error("List unavailable");
              }
              const list = await new Response(r.body).json();
              if (!Array.isArray(list)) throw Error("Invalid list");
              const demos = list.flatMap(d => {
                if (!d || typeof d.name !== "string") return [];
                const m = demoName.exec(d.name);
                if (!m) return [];
                return [{
                  server, name: d.name,
                  date: m[1] + "-" + m[2] + "-" + m[3],
                  time: m[4] + ":" + m[5],
                  map: m[6], size: d.size, modified: d.modified
                }];
              });
              // Save only a confirmed successful listing; never cache a failed response.
              try {
                context.waitUntil(caches.default.put(cacheKey, new Response(JSON.stringify(demos), {
                  headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=86400" }
                })).catch(() => {}));
              } catch {}
              return { server, online: true, demos };
            } catch (error) {
              const message = String(error?.message || error);
              reason = /timeout/i.test(message) ? "timeout" :
                /incomplete header|truncated/i.test(message) ? "incomplete_response" :
                /invalid|unexpected|JSON|List unavailable/i.test(message) ? "invalid_response" :
                "connection";
              if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 350));
            }
          }
          // Keep the last valid catalog visible if the archive is temporarily unreachable.
          // Its availability is still marked offline, and downloads require the origin.
          let demos = [];
          try {
            const cached = await caches.default.match(cacheKey);
            if (cached) {
              const previous = await cached.json();
              if (Array.isArray(previous)) demos = previous;
            }
          } catch {}
          return { server, online: false, demos, reason };
        })
      );

      const demos = results
        .flatMap(r => r.demos)
        .sort((a, b) =>
          b.name.localeCompare(a.name)
        );

      return json({
        demos,
        errors: Object.fromEntries(results.filter(r => !r.online).map(r => [r.server, r.reason])),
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

// Verified public addresses only. The monitor must not query arbitrary hosts.
const STATUS_SERVERS = {
  nice: { port: 25579, path: "/api/status", configuredSlots: 30 },
  cherry: { port: 27078, path: "/api/status/cherryclubs", configuredSlots: 30 },
  green: { host: "151.242.242.68", port: 19587, path: "/api/status/green", configuredSlots: 30 },
  yellow: { host: "38.7.222.78", port: 27833, path: "/api/status/yellow", configuredSlots: 30 },
  purple: { host: "104.234.7.144", port: 27062, path: "/api/status/purple", configuredSlots: 30 }
};
const STATUS_HOST = "38.7.197.74";

async function readStatusJSON(url, timeout) {
  try {
    const r = await fetch(url, {signal: AbortSignal.timeout(timeout), headers: {Accept: "application/json"}});
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

// The public catalogue is a backup (its scanner may be a few minutes behind).
// Cache each fixed-address lookup to avoid unnecessary third-party requests.
async function catalogueStatus(context, cfg) {
  const host = cfg.host || STATUS_HOST;
  const address = host + ":" + cfg.port;
  const url = "https://api.moddingcommunity.com/api/app/v1/servers/lookup?host=" + host + "&port=" + cfg.port;
  let cached;
  try { cached = await caches.default.match(url); } catch {}
  if (cached) {
    try { return await cached.json(); } catch {}
  }
  const body = await readStatusJSON(url, 5500);
  const item = body?.data?.servers?.find?.(x => x?.app?.url === "l4d2" &&
    x?.server?.host === host && x.server.port === cfg.port);
  const s = item?.server;
  if (!s || s.online !== true || !Number.isInteger(s.curUsers) ||
      !Number.isInteger(s.maxUsers) || s.maxUsers < 1 || s.curUsers < 0 ||
      s.curUsers > s.maxUsers || typeof s.map !== "string" || !s.map) return null;
  const data = {
    online: true, address, name: String(item.name || ""), map: s.map,
    game: "Left 4 Dead 2", players: s.curUsers, human_players: s.curUsers,
    max_players: s.maxUsers, bots: Number.isInteger(s.bots) ? s.bots : 0,
    player_list: [], player_list_available: false, source: "Modding Community",
    monitor_delayed: true
  };
  try {
    context.waitUntil(caches.default.put(url, new Response(JSON.stringify(data), {
      headers: {"Content-Type":"application/json","Cache-Control":"public, max-age=90"}
    })).catch(() => {}));
  } catch {}
  return data;
}

// Cherry's public scanner provides a timestamped roster as well as status.
// Its players endpoint may contain past sessions, so only accept names seen
// on the exact latest server scan, and only when the full count matches.
async function cherryRosterStatus(context, cfg) {
  if (cfg.port !== 27078) return null;
  const base = "https://api.gamemonitoring.net/servers/20695814";
  const cacheKey = new Request("https://niceshot-monitor.pages.dev/api/status/cherryclubs?roster-cache=v1");
  try {
    const cached = await caches.default.match(cacheKey);
    if (cached) {
      const d = await cached.json();
      if (Date.now() - d.observed_at <= 600000) return d;
    }
  } catch {}
  const [status, roster] = await Promise.all([
    readStatusJSON(base + "?v=1.0.0", 5000),
    readStatusJSON(base + "/players?v=1.0.0&limit=50", 5000)
  ]);
  const s = status?.response;
  const observed = Number(s?.last_update) * 1000;
  const age = Date.now() - observed;
  if (s?.id !== 20695814 || s.connect !== STATUS_HOST + ":27078" ||
      s.game !== 550 || s.status !== true || !Number.isFinite(observed) ||
      age < -10000 || age > 600000 || Number(s.last_online) !== Number(s.last_update) ||
      !Number.isInteger(s.numplayers) || !Number.isInteger(s.maxplayers) ||
      s.numplayers < 0 || s.maxplayers < 1 || s.numplayers > s.maxplayers ||
      typeof s.map !== "string" || !s.map) return null;
  const bots = Number.isInteger(s.bots) && s.bots >= 0 ? s.bots : 0;
  const humans = Math.max(0, s.numplayers - bots);
  const entries = roster?.response?.items;
  const names = Array.isArray(entries) ? entries.filter(p =>
    Number(p?.last_online) === Number(s.last_online) &&
    typeof p.name === "string" && p.name.trim()
  ).map(p => ({name:p.name.slice(0,128), score:0, seconds:null})) : [];
  const complete = s.players_complete === true && Array.isArray(entries) &&
    names.length === humans;
  const data = {
    online:true,address:STATUS_HOST + ":27078",name:String(s.name || "Cherry Clubs"),
    map:s.map,game:"Left 4 Dead 2",players:s.numplayers,human_players:humans,
    max_players:s.maxplayers,bots,player_list:complete ? names : [],
    player_list_available:complete,source:"GAMEMONITORING",monitor_delayed:true,
    observed_at:observed,source_url:"https://gamemonitoring.net/left-4-dead-2/servers/20695814"
  };
  try {
    context.waitUntil(caches.default.put(cacheKey, new Response(JSON.stringify(data), {
      headers:{"Content-Type":"application/json","Cache-Control":"public, max-age=60"}
    })).catch(() => {}));
  } catch {}
  return data;
}

function validStatus(data, address) {
  return data?.online === true && data.address === address &&
    Number.isInteger(data.players) && data.players >= 0 &&
    Number.isInteger(data.max_players) && data.max_players > 0 &&
    typeof data.map === "string" && data.map.length > 0;
}

async function statusResponse(context, origin, cfg) {
  const address = (cfg.host || STATUS_HOST) + ":" + cfg.port;
  const [a2s, rawPlugin, catalogue, rosterBackup] = await Promise.all([
    readStatusJSON("https://niceshot-monitor.onrender.com" + cfg.path, 8500),
    readStatusJSON(origin + cfg.path, 5500),
    catalogueStatus(context, cfg),
    cfg.port === 27078 ? cherryRosterStatus(context, cfg) : Promise.resolve(null)
  ]);
  const plugin = validStatus(rawPlugin, address) &&
    Number.isFinite(rawPlugin.received_at) &&
    Date.now() - rawPlugin.received_at <= 180000 &&
    Date.now() - rawPlugin.received_at >= -10000 &&
    !(cfg.port === 25579 && /cherry/i.test(rawPlugin.name || "")) &&
    !(cfg.port === 27078 && /competitivo\s+nice/i.test(rawPlugin.name || ""))
    ? rawPlugin : null;
  const direct = validStatus(a2s, address) ? a2s : null;
  let data;
  if (direct && !direct.monitor_delayed) {
    data = {...direct, source:"A2S"};
    if (plugin?.map === direct.map && plugin.match_info) {
      data.match_info = plugin.match_info;
      if (plugin.active_mode) data.active_mode = plugin.active_mode;
    }
  } else if (plugin) {
    // SourceMod's MaxClients is not the same as public L4DToolZ capacity.
    // Preserve the reported engine value and use the externally measured capacity
    // when available, otherwise the administrator's configured 30 public slots.
    data = {...plugin, source:"SourceMod", reported_max_players:plugin.max_players,
      max_players:catalogue?.max_players ?? cfg.configuredSlots};
  } else if (rosterBackup?.player_list_available || (!catalogue && rosterBackup)) {
    data = rosterBackup;
  } else if (catalogue) {
    data = catalogue;
  } else if (direct) {
    data = {...direct, source:"A2S"};
  } else {
    data = {online:false,address,error:"Sin respuesta reciente de las fuentes de monitoreo; no confirma que el servidor esté apagado."};
  }
  if (data.online) {
    if (!Number.isInteger(data.human_players)) {
      data.human_players = Math.max(0, data.players - (Number.isInteger(data.bots) ? data.bots : 0));
    }
    // Only attach a timestamp-verified fallback roster when the direct count and map agree.
    if (!data.player_list_available && rosterBackup?.player_list_available &&
        data.map === rosterBackup.map && data.human_players === rosterBackup.human_players) {
      data.player_list = rosterBackup.player_list;
      data.player_list_available = true;
      data.roster_source_url = rosterBackup.source_url;
    }
    data.configured_slots = cfg.configuredSlots;
  }
  return new Response(JSON.stringify(data), {headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
}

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

  // Matchmaking was retired. Do not proxy old authentication or queue routes.
  if (from.pathname === "/api/matchmaking" || from.pathname.startsWith("/api/matchmaking/")) {
    return new Response(JSON.stringify({error:"Matchmaking deshabilitado"}), {
      status:410, headers:{"content-type":"application/json","cache-control":"no-store"}
    });
  }

  // DEMOS NICE + CHERRY

  if (
    from.pathname === "/api/demos" ||
    from.pathname === "/api/demos/download"
  ) {
    return demoAPI(context, from);
  }

  // Public status: independent identities, live sources first, cached backup.
  if (context.request.method === "GET" && from.pathname === "/api/status") {
    return statusResponse(context, origin, STATUS_SERVERS.nice);
  }
  if (context.request.method === "GET" && from.pathname === "/api/status/cherryclubs") {
    return statusResponse(context, origin, STATUS_SERVERS.cherry);
  }
  if (context.request.method === "GET" && from.pathname === "/api/status/green") {
    return statusResponse(context, origin, STATUS_SERVERS.green);
  }
  if (context.request.method === "GET" && from.pathname === "/api/status/yellow") {
    return statusResponse(context, origin, STATUS_SERVERS.yellow);
  }
  if (context.request.method === "GET" && from.pathname === "/api/status/purple") {
    return statusResponse(context, origin, STATUS_SERVERS.purple);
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
