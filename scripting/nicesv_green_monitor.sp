#pragma semicolon 1
#pragma newdecls required

#include <sourcemod>
#include <SteamWorks>

#define PLUGIN_VERSION "1.0.0"
#define GREEN_ADDRESS "151.242.242.68:19587"

public Plugin myinfo =
{
    name = "Los Insolentes | Mode Monitor",
    author = "NICE SV",
    description = "Reports Los Insolentes live status and active L4D2 mode to the NICE monitor.",
    version = PLUGIN_VERSION,
    url = "https://niceshot-monitor.pages.dev/"
};

ConVar g_Enable;
ConVar g_Url;
ConVar g_Token;
ConVar g_Mode;
ConVar g_Interval;
Handle g_Timer = null;

public void OnPluginStart()
{
    CreateConVar("nicesv_green_version", PLUGIN_VERSION, "Los Insolentes monitor version", FCVAR_NOTIFY|FCVAR_DONTRECORD);
    g_Enable = CreateConVar("nicesv_green_enable", "1", "Enable Los Insolentes mode reporting", FCVAR_NOTIFY, true, 0.0, true, 1.0);
    g_Url = CreateConVar("nicesv_green_url", "https://niceshot-monitor.pages.dev/api/status/green/ingest", "Los Insolentes monitor ingest URL");
    g_Token = CreateConVar("nicesv_green_token", "", "Private token matching NICESV_GREEN_INGEST_TOKEN on Render");
    g_Mode = CreateConVar("nicesv_mode", "", "Optional exact mode label; set this in each custom mode CFG for guaranteed identification");
    g_Interval = CreateConVar("nicesv_green_interval", "30", "Report interval in seconds", FCVAR_NOTIFY, true, 15.0, true, 180.0);

    AutoExecConfig(true, "nicesv_green_monitor");
    HookConVarChange(g_Enable, OnSettingsChanged);
    HookConVarChange(g_Interval, OnSettingsChanged);
}

public void OnConfigsExecuted()
{
    RestartTimer();
}

public void OnMapStart()
{
    RestartTimer();
}

public void OnMapEnd()
{
    if (g_Timer != null)
    {
        KillTimer(g_Timer);
        g_Timer = null;
    }
}

public void OnSettingsChanged(ConVar convar, const char[] oldValue, const char[] newValue)
{
    RestartTimer();
}

void RestartTimer()
{
    if (g_Timer != null)
    {
        KillTimer(g_Timer);
        g_Timer = null;
    }

    if (g_Enable == null || !g_Enable.BoolValue)
        return;

    g_Timer = CreateTimer(g_Interval.FloatValue, Timer_Report, _, TIMER_REPEAT|TIMER_FLAG_NO_MAPCHANGE);
    CreateTimer(3.0, Timer_ReportOnce, _, TIMER_FLAG_NO_MAPCHANGE);
}

public Action Timer_ReportOnce(Handle timer)
{
    if (g_Enable != null && g_Enable.BoolValue)
        SendReport();
    return Plugin_Stop;
}

public Action Timer_Report(Handle timer)
{
    if (g_Enable == null || !g_Enable.BoolValue)
        return Plugin_Stop;

    SendReport();
    return Plugin_Continue;
}

void SendReport()
{
    char token[256], url[512], map[128], mode[96], hostname[192];
    g_Token.GetString(token, sizeof(token));
    g_Url.GetString(url, sizeof(url));

    if (token[0] == '\0' || url[0] == '\0')
        return;

    GetCurrentMap(map, sizeof(map));
    DetectMode(mode, sizeof(mode));
    if (mode[0] == '\0')
        strcopy(mode, sizeof(mode), "Modo sin identificar");

    ConVar hostCvar = FindConVar("hostname");
    if (hostCvar != null)
        hostCvar.GetString(hostname, sizeof(hostname));
    else
        strcopy(hostname, sizeof(hostname), "Los Insolentes");

    int humans = 0;
    int bots = 0;
    for (int client = 1; client <= MaxClients; client++)
    {
        if (!IsClientInGame(client))
            continue;
        if (IsFakeClient(client))
            bots++;
        else
            humans++;
    }

    char safeMap[256], safeMode[192], safeName[384], body[1200];
    JsonEscape(map, safeMap, sizeof(safeMap));
    JsonEscape(mode, safeMode, sizeof(safeMode));
    JsonEscape(hostname, safeName, sizeof(safeName));

    Format(body, sizeof(body),
        "{\"server_id\":\"green\",\"address\":\"%s\",\"name\":\"%s\",\"map\":\"%s\",\"mode\":\"%s\",\"players\":%d,\"bots\":%d,\"max_players\":%d}",
        GREEN_ADDRESS, safeName, safeMap, safeMode, humans + bots, bots, MaxClients);

    Handle request = SteamWorks_CreateHTTPRequest(k_EHTTPMethodPOST, url);
    if (request == null)
        return;

    SteamWorks_SetHTTPRequestHeaderValue(request, "Content-Type", "application/json");
    SteamWorks_SetHTTPRequestHeaderValue(request, "X-NiceSV-Token", token);
    SteamWorks_SetHTTPRequestRawPostBody(request, "application/json", body, strlen(body));
    SteamWorks_SetHTTPCallbacks(request, OnReportComplete);

    if (!SteamWorks_SendHTTPRequest(request))
        delete request;
}

public int OnReportComplete(Handle request, bool failure, bool requestSuccessful, EHTTPStatusCode statusCode, any data)
{
    if (request != null)
        delete request;
    if (failure || !requestSuccessful || statusCode < k_EHTTPStatusCode200OK || statusCode >= k_EHTTPStatusCode300MultipleChoices)
        LogError("[Los Insolentes Monitor] Report failed (HTTP %d). Check URL, token and Render endpoint.", statusCode);
    return 0;
}

void DetectMode(char[] output, int maxlen)
{
    // An explicit mode label in the loaded CFG always wins.
    g_Mode.GetString(output, maxlen);
    TrimString(output);
    if (output[0] != '\0')
        return;

    // Read common competitive-config identifiers when present.
    static const char[] identifiers[][] =
    {
        "confogl_version",
        "confogl_config",
        "confogl_mode",
        "sm_confogl_config",
        "l4d2_mode",
        "zonemod_version",
        "zcs_version"
    };

    char value[128], normalized[128];
    for (int i = 0; i < sizeof(identifiers); i++)
    {
        ConVar cv = FindConVar(identifiers[i]);
        if (cv == null)
            continue;

        cv.GetString(value, sizeof(value));
        TrimString(value);
        if (value[0] == '\0' || StrEqual(value, "0") || StrEqual(value, "none", false))
            continue;

        strcopy(normalized, sizeof(normalized), value);
        ReplaceString(normalized, sizeof(normalized), "_", " ");
        ReplaceString(normalized, sizeof(normalized), "-", " ");
        strcopy(output, maxlen, normalized);
        return;
    }

    // Detect recognizable mode markers exposed by some custom plugins/configs.
    static const char[] markers[][] =
    {
        "tankrun", "tank_run", "vanillat2", "vanilla_t2", "vanillamax",
        "vanilla_max", "supervanilla", "super_vanilla", "zonemod",
        "promod", "nextmod", "gauntlet", "multicoop", "multislots"
    };
    static const char[] labels[][] =
    {
        "Tank Run", "Tank Run", "VanillaT2", "VanillaT2", "VanillaMax",
        "VanillaMax", "SuperVanilla", "SuperVanilla", "ZoneMod",
        "ProMod", "NextMod", "Gauntlet", "MultiCOOP", "MultiCOOP"
    };

    for (int i = 0; i < sizeof(markers); i++)
    {
        ConVar cv = FindConVar(markers[i]);
        if (cv != null && cv.BoolValue)
        {
            strcopy(output, maxlen, labels[i]);
            return;
        }
    }

    ConVar gameMode = FindConVar("mp_gamemode");
    if (gameMode != null)
    {
        gameMode.GetString(value, sizeof(value));
        TrimString(value);
        if (value[0] != '\0')
        {
            if (StrEqual(value, "coop", false) || StrEqual(value, "campaign", false))
                strcopy(output, maxlen, "Cooperativo (modo personalizado no identificado)");
            else if (StrEqual(value, "versus", false))
                strcopy(output, maxlen, "Versus clásico");
            else
                strcopy(output, maxlen, value);
        }
    }
}

void JsonEscape(const char[] input, char[] output, int maxlen)
{
    int pos = 0;
    for (int i = 0; input[i] != '\0' && pos < maxlen - 2; i++)
    {
        if (input[i] == '"' || input[i] == '\\')
            output[pos++] = '\\';
        if (input[i] == '\n' || input[i] == '\r')
            output[pos++] = ' ';
        else
            output[pos++] = input[i];
    }
    output[pos] = '\0';
}
