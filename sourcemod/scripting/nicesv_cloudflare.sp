/**
 * NICE SV | SourceMod SteamWorks HTTP reporter
 * Compile with SourceMod 1.12 + SteamWorks.inc, and install SteamWorks extension.
 * A single polling timer sends server status to Cloudflare, not client data.
 * The token must be supplied in cfg/sourcemod/nicesv_cloudflare.cfg, never GitHub.
 */
#pragma semicolon 1
#pragma newdecls required

#include <sourcemod>
#include <sdktools>
#include <SteamWorks>

// Optional Left4DHooks natives; the monitor still works when absent.
native bool L4D_HasMapStarted();
native int L4D2Direct_GetVSCampaignScore(int teamNumber);

public APLRes AskPluginLoad2(Handle myself, bool late, char[] error, int errMax)
{
    MarkNativeAsOptional("L4D_HasMapStarted");
    MarkNativeAsOptional("L4D2Direct_GetVSCampaignScore");
    return APLRes_Success;
}

public Plugin myinfo =
{
    name = "NICE SV | Cloudflare Server Monitor",
    author = "NICE SV",
    description = "Reports L4D2 status to the NICE SV Cloudflare Worker",
    version = "1.4.0",
    url = "https://github.com/matiasboy289-sketch/niceshot-monitor"
};

ConVar g_cEnable;
ConVar g_cURL;
ConVar g_cToken;
ConVar g_cInterval;
ConVar g_cServer;
ConVar g_cMode;
Handle g_hTimer = null;
Handle g_hRequest = null;
float g_fSent = 0.0;

public void OnPluginStart()
{
    g_cServer = CreateConVar("nicesv_cf_server", "nice", "Status identity: nice or cherry", FCVAR_PROTECTED);
    g_cMode = CreateConVar("nicesv_cf_mode", "", "Optional explicit mode label when the active config name does not identify it", FCVAR_NOTIFY);
    g_cEnable = CreateConVar("nicesv_cf_enable", "0", "Enable Cloudflare monitor reporting", FCVAR_NOTIFY, true, 0.0, true, 1.0);
    g_cURL = CreateConVar("nicesv_cf_url", "https://niceshot-api.matiasboy289.workers.dev/api/status/ingest", "Cloudflare Worker status ingest endpoint", FCVAR_PROTECTED);
    g_cToken = CreateConVar("nicesv_cf_token", "", "Shared secret; configure locally, never commit", FCVAR_PROTECTED);
    g_cInterval = CreateConVar("nicesv_cf_interval", "20.0", "Reporting interval (seconds)", FCVAR_NOTIFY, true, 10.0, true, 90.0);
    RegAdminCmd("sm_nicesv_cf_test", CommandTest, ADMFLAG_ROOT);
    AutoExecConfig(true, "nicesv_cloudflare");
    g_cEnable.AddChangeHook(OnCvarChange);
    g_cInterval.AddChangeHook(OnCvarChange);
    g_hTimer = CreateTimer(g_cInterval.FloatValue, TimerReport, _, TIMER_REPEAT);
}

public void OnConfigsExecuted()
{
    SendReport();
}

public Action CommandTest(int client, int args)
{
    ReplyToCommand(client, "[NICE SV] Enabled: %d; pending: %d. See server logs for HTTP result.", g_cEnable.BoolValue, g_hRequest != null);
    SendReport();
    return Plugin_Handled;
}

public void OnPluginEnd()
{
    delete g_hRequest;
}

public void OnCvarChange(ConVar cvar, const char[] oldValue, const char[] newValue)
{
    if (g_hTimer != null)
    {
        delete g_hTimer;
        g_hTimer = null;
    }
    float interval = g_cInterval.FloatValue;
    g_hTimer = CreateTimer(interval, TimerReport, _, TIMER_REPEAT);
    if (g_cEnable.BoolValue) RequestFrame(FrameReport);
}

public void FrameReport(any data)
{
    SendReport();
}

public Action TimerReport(Handle timer)
{
    SendReport();
    return Plugin_Continue;
}

void JsonEscape(const char[] input, char[] output, int maxlen)
{
    int idx = 0;
    for (int i = 0; input[i] != '\0' && idx < maxlen - 7; i++)
    {
        int c = input[i];
        switch (c)
        {
            case '"', '\\':
            {
                output[idx++] = '\\';
                output[idx++] = c;
            }
            case '\n':
            {
                output[idx++] = '\\';
                output[idx++] = 'n';
            }
            case '\r':
            {
                output[idx++] = '\\';
                output[idx++] = 'r';
            }
            case '\t':
            {
                output[idx++] = '\\';
                output[idx++] = 't';
            }
            default:
            {
                if (c >= 0 && c < 32) continue;
                output[idx++] = c;
            }
        }
    }
    output[idx] = '\0';
}

void SendReport()
{
    if (!g_cEnable.BoolValue) return;
    if (g_hRequest != null)
    {
        if (GetEngineTime() - g_fSent < 45.0) return;
        LogError("[NICE SV] HTTP callback timeout; releasing request and retrying");
        delete g_hRequest;
        g_hRequest = null;
    }

    char token[256], url[256];
    g_cToken.GetString(token, sizeof(token));
    g_cURL.GetString(url, sizeof(url));
    if (!token[0] || StrContains(url, "https://", false) != 0)
    {
        LogError("[NICE SV] Configure nicesv_cf_token and an HTTPS URL first");
        return;
    }

    char hostname[128], escapedName[256], map[128], escapedMap[256], game[64];
    FindConVar("hostname").GetString(hostname, sizeof(hostname));
    JsonEscape(hostname, escapedName, sizeof(escapedName));
    GetCurrentMap(map, sizeof(map));
    JsonEscape(map, escapedMap, sizeof(escapedMap));
    strcopy(game, sizeof(game), "Left 4 Dead 2");

    char server[16], gameMode[64], escapedMode[128], matchName[80], escapedMatch[160], modeOverride[80], escapedOverride[160];
    g_cServer.GetString(server, sizeof(server));
    if (!StrEqual(server, "nice") && !StrEqual(server, "cherry"))
    {
        LogError("[NICE SV] nicesv_cf_server must be nice or cherry");
        return;
    }
    ConVar modeCvar = FindConVar("mp_gamemode");
    if (modeCvar != null) modeCvar.GetString(gameMode, sizeof(gameMode));
    JsonEscape(gameMode, escapedMode, sizeof(escapedMode));
    ConVar matchCvar = FindConVar("confogl_match_name");
    if (matchCvar != null) matchCvar.GetString(matchName, sizeof(matchName));
    g_cMode.GetString(modeOverride, sizeof(modeOverride));
    if (modeOverride[0]) strcopy(matchName, sizeof(matchName), modeOverride);
    JsonEscape(matchName, escapedMatch, sizeof(escapedMatch));
    JsonEscape(modeOverride, escapedOverride, sizeof(escapedOverride));
    int survivors = 0, infected = 0, spectators = 0;
    for (int i = 1; i <= MaxClients; i++)
    {
        if (!IsClientInGame(i) || IsFakeClient(i)) continue;
        switch (GetClientTeam(i))
        {
            case 1: spectators++;
            case 2: survivors++;
            case 3: infected++;
        }
    }
    char tvFields[256];
    tvFields[0] = '\0';
    ConVar tv = FindConVar("tv_enable");
    ConVar autoRecord = FindConVar("tv_autorecord");
    if (tv != null) FormatEx(tvFields, sizeof(tvFields), ",\"tv_enabled\":%s", tv.BoolValue ? "true" : "false");
    if (autoRecord != null)
    {
        char extra[48];
        FormatEx(extra, sizeof(extra), ",\"tv_autorecord\":%s", autoRecord.BoolValue ? "true" : "false");
        StrCat(tvFields, sizeof(tvFields), extra);
    }
    if (tv != null && tv.BoolValue)
    {
        AppendSourceTV(tvFields, sizeof(tvFields));
    }
    if ((StrEqual(gameMode, "versus") || StrEqual(gameMode, "realismversus"))
        && GetFeatureStatus(FeatureType_Native, "L4D_HasMapStarted") == FeatureStatus_Available
        && GetFeatureStatus(FeatureType_Native, "L4D2Direct_GetVSCampaignScore") == FeatureStatus_Available
        && L4D_HasMapStarted())
    {
        int a = L4D2Direct_GetVSCampaignScore(0);
        int b = L4D2Direct_GetVSCampaignScore(1);
        if (a >= 0 && b >= 0)
        {
            char extra[80];
            FormatEx(extra, sizeof(extra), ",\"score_a\":%d,\"score_b\":%d", a, b);
            StrCat(tvFields, sizeof(tvFields), extra);
        }
    }
    char body[16384];
    FormatEx(body, sizeof(body),
        "{\"name\":\"%s\",\"map\":\"%s\",\"game\":\"%s\",\"players\":0,\"max_players\":%d,\"bots\":0,\"player_list\":[",
        escapedName, escapedMap, game, MaxClients);

    int count = 0, bots = 0, visible = 0;
    for (int i = 1; i <= MaxClients; i++)
    {
        if (!IsClientInGame(i)) continue;
        visible++;
        if (IsFakeClient(i)) bots++;
        else
        {
            char name[128], escaped[256], addition[512];
            GetClientName(i, name, sizeof(name));
            JsonEscape(name, escaped, sizeof(escaped));
            int secs = RoundToFloor(GetClientTime(i));
            FormatEx(addition, sizeof(addition), "%s{\"name\":\"%s\",\"score\":0,\"seconds\":%d}",
                (count > 0 ? "," : ""), escaped, secs);
            if (strlen(body) + strlen(addition) + 1000 >= sizeof(body))
                break;
            StrCat(body, sizeof(body), addition);
            count++;
        }
    }
    char details[1000];
    FormatEx(details, sizeof(details), "],\"server\":\"%s\",\"match_info\":{\"game_mode\":\"%s\",\"config\":\"%s\",\"mode\":\"%s\",\"survivors\":%d,\"infected\":%d,\"spectators\":%d%s}}",
        server, escapedMode, escapedMatch, escapedOverride, survivors, infected, spectators, tvFields);
    StrCat(body, sizeof(body), details);
    // Replace the placeholder fields without rebuilding the player list.
    char prefix[512], replacement[512];
    FormatEx(prefix, sizeof(prefix),
        "\"players\":0,\"max_players\":%d,\"bots\":0", MaxClients);
    FormatEx(replacement, sizeof(replacement),
        "\"players\":%d,\"max_players\":%d,\"bots\":%d", visible, MaxClients, bots);
    ReplaceString(body, sizeof(body), prefix, replacement);

    Handle req = SteamWorks_CreateHTTPRequest(k_EHTTPMethodPOST, url);
    if (req == null)
    {
        LogError("[NICE SV] Unable to create SteamWorks request");
        return;
    }
    SteamWorks_SetHTTPRequestNetworkActivityTimeout(req, 15);
    if (!SteamWorks_SetHTTPRequestHeaderValue(req, "X-NiceSV-Token", token)
        || !SteamWorks_SetHTTPRequestRawPostBody(req, "application/json", body, strlen(body))
        || !SteamWorks_SetHTTPCallbacks(req, OnHTTPComplete)
        || !SteamWorks_SendHTTPRequest(req))
    {
        LogError("[NICE SV] Unable to send SteamWorks request");
        delete req;
        return;
    }
    g_hRequest = req;
    g_fSent = GetEngineTime();
    LogMessage("[NICE SV] Cloudflare POST queued");
}

public void OnHTTPComplete(Handle request, bool failure, bool requestSuccessful, EHTTPStatusCode statusCode, any data)
{
    if (request != g_hRequest) return;
    g_hRequest = null;
    if (failure || !requestSuccessful || view_as<int>(statusCode) < 200 || view_as<int>(statusCode) >= 300)
    {
        LogError("[NICE SV] Cloudflare report failed (status %d)", view_as<int>(statusCode));
    }
    else
    {
        LogMessage("[NICE SV] Cloudflare report accepted (HTTP %d)", view_as<int>(statusCode));
    }
    delete request;
}

/** Read actual SourceTV status, not estimates based on tv_autorecord. */
void AppendSourceTV(char[] fields, int maxlen)
{
    char status[4096], extra[96];
    ServerCommandEx(status, sizeof(status), "tv_status");
    if (StrContains(status, "SourceTV Status", false) == -1) return;
    int total = StrContains(status, "Total Slots", false);
    if (total >= 0)
    {
        int spec = StrContains(status[total], "Spectators ", false);
        if (spec >= 0)
        {
            int pos = total + spec + 11;
            if (status[pos] >= '0' && status[pos] <= '9')
            {
                FormatEx(extra, sizeof(extra), ",\"tv_spectators\":%d", StringToInt(status[pos]));
                StrCat(fields, maxlen, extra);
            }
        }
    }
    int rec = StrContains(status, "Recording to ", false);
    if (rec < 0)
    {
        // Only report false if the console explicitly confirms recording is stopped.
        if (StrContains(status, "Not recording", false) != -1)
            StrCat(fields, maxlen, ",\"tv_recording\":false");
        return;
    }
    StrCat(fields, maxlen, ",\"tv_recording\":true");
    int length = StrContains(status[rec], "length ", false);
    if (length < 0) return;
    int pos = rec + length + 7;
    char duration[24], parts[3][12];
    int n = 0;
    while (status[pos] != '\0' && n < sizeof(duration)-1)
    {
        int c = status[pos++];
        if ((c < '0' || c > '9') && c != ':') break;
        duration[n++] = c;
    }
    duration[n] = '\0';
    int count = ExplodeString(duration, ":", parts, sizeof(parts), sizeof(parts[]));
    int seconds = -1;
    if (count == 2 && parts[0][0] && parts[1][0])
        seconds = StringToInt(parts[0])*60 + StringToInt(parts[1]);
    else if (count == 3 && parts[0][0] && parts[1][0] && parts[2][0])
        seconds = StringToInt(parts[0])*3600 + StringToInt(parts[1])*60 + StringToInt(parts[2]);
    if (seconds >= 0 && seconds <= 9999999)
    {
        FormatEx(extra, sizeof(extra), ",\"recording_seconds\":%d", seconds);
        StrCat(fields, maxlen, extra);
    }
}
