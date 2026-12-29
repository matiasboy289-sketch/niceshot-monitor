import os, time, socket, struct, threading
import urllib.request
import xml.etree.ElementTree as ET
import re
import html
from urllib.parse import urlparse
from flask import Flask, jsonify, send_from_directory, Response, request
app=Flask(__name__,static_folder='static',static_url_path='')

# Cloudflare Pages hosts the UI; Render hosts this Flask API.
# Explicit CORS is required because the browser calls the API cross-origin.
@app.after_request
def add_cors_headers(response):
    origin = request.headers.get('Origin', '')
    allowed = origin in {
        'https://niceshot-monitor.pages.dev',
        'https://niceshot-7fp.pages.dev',
    } or (origin.startswith('https://') and origin.endswith('.niceshot-monitor.pages.dev'))
    if allowed:
        response.headers['Access-Control-Allow-Origin'] = origin
        response.headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS'
        response.headers['Access-Control-Allow-Headers'] = 'Content-Type, X-NiceSV-Token'
        response.headers['Access-Control-Max-Age'] = '86400'
        response.headers.add('Vary', 'Origin')
    return response
HOST=os.getenv('L4D2_HOST','38.7.197.74')
PORT=int(os.getenv('L4D2_PORT','25579'))
cache={'at':0,'data':None,'last_success':0,'failures':0}
lock=threading.Lock()
def packet(sock):
    chunks=[]
    for _ in range(16):
        p,_=sock.recvfrom(65535)
        if p[:4]==b'\xff\xff\xff\xff':return p[4:]
        if p[:4]!=b'\xfe\xff\xff\xff':raise ValueError('Unknown A2S packet')
        ident,total,num=struct.unpack_from('<IBB',p,4)
        chunks.append((num,p[12:],total))
        if len(chunks)==total:
            joined=b''.join(c[1] for c in sorted(chunks))
            return joined[4:] if joined[:4]==b'\xff\xff\xff\xff' else joined
    raise TimeoutError('Incomplete response')
def query(payload, host=HOST, port=PORT):
    with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as s:
        s.settimeout(2.5)
        addr=(host,port)
        s.sendto(b'\xff'*4+payload,addr)
        data=packet(s)
        if data[:1]==b'A':
            s.sendto(b'\xff'*4+payload+data[1:5],addr)
            data=packet(s)
        return data
def cstr(data,idx):
    end=data.index(b'\x00',idx)
    return data[idx:end].decode('utf-8','replace'),end+1
def fetch(host=HOST, port=PORT):
    info=query(b'TSource Engine Query\x00', host, port)
    if not info or info[0]!=0x49:raise ValueError('Invalid server info')
    i=2
    name,i=cstr(info,i)
    mapname,i=cstr(info,i)
    folder,i=cstr(info,i)
    game,i=cstr(info,i)
    appid=struct.unpack_from('<H',info,i)[0]
    i+=2
    players,maxplayers,bots=struct.unpack_from('<BBB',info,i)
    result={'online':True,'name':name,'map':mapname,'game':game,'players':players,'max_players':maxplayers,'bots':bots,'address':f'{host}:{port}','player_list':[],'player_list_available':False}
    # A2S_PLAYER can be delayed or challenged independently of A2S_INFO.
    # Retry with a fresh UDP socket and log failures rather than hiding them.
    for attempt in range(2):
        try:
            with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as player_sock:
                player_sock.settimeout(3.5)
                addr=(host,port)
                player_sock.sendto(b'\xff'*4+b'U\xff\xff\xff\xff',addr)
                p=packet(player_sock)
                if p[:1]==b'A':
                    player_sock.sendto(b'\xff'*4+b'U'+p[1:5],addr)
                    p=packet(player_sock)
                if p[:1]!=b'D':
                    raise ValueError('Unexpected A2S_PLAYER response type')
                n=p[1]
                j=2
                people=[]
                for _ in range(n):
                    if j>=len(p):
                        raise ValueError('Truncated A2S_PLAYER response')
                    j+=1
                    person,j=cstr(p,j)
                    if j+8>len(p):
                        raise ValueError('Truncated A2S_PLAYER score')
                    score,duration=struct.unpack_from('<if',p,j)
                    j+=8
                    people.append({'name':person or 'Sin nombre','score':score,'seconds':round(duration)})
                result['player_list']=people
                result['player_list_available']=True
                break
        except (OSError, ValueError, TimeoutError, struct.error) as exc:
            app.logger.warning('A2S_PLAYER attempt %s failed: %s', attempt+1, exc)
    return result
steam_profiles={'ice':'Ice403978','rain':'Ra1nnx','founder2':'76561199036217593','vip1':'_desvergonzadaintergalactica','vip2':'Chinita_che','vip3':'eeniemeenieminymo','vip4':'76561199137448967','vip5':'SameNumberSameHood'}
steam_cache={}
steam_lock=threading.Lock()

def steam_avatar_allowed(url):
    host=(urlparse(url).hostname or '').lower()
    return url.startswith('https://') and (
        host=='steamstatic.com' or host.endswith('.steamstatic.com') or
        host=='steamusercontent.com' or host.endswith('.steamusercontent.com') or
        host=='steamcommunity.com' or host.endswith('.steamcommunity.com')
    )

@app.get('/api/steam-profile')
def steam_profile():
    from flask import request
    key=request.args.get('user','ice').lower()
    if key not in steam_profiles:
        return jsonify(error='Perfil no permitido'),400
    with steam_lock:
        cached=steam_cache.get(key)
        if cached and time.time()-cached['at'] < 300:
            return jsonify(cached['data'])
    steam_id=steam_profiles[key]
    url=(f'https://steamcommunity.com/profiles/{steam_id}/' if steam_id.isdigit() else f'https://steamcommunity.com/id/{steam_id}/')
    result={'profile_url':url,'avatar':None,'name':None}
    # Fetch Steam's public XML first: it contains the actual persona name,
    # not the "Steam Community :: ..." browser title.
    headers={'User-Agent':'Mozilla/5.0 (compatible; NiceSV/1.0)','Cache-Control':'no-cache'}
    try:
        req=urllib.request.Request(url+'?xml=1',headers=headers)
        with urllib.request.urlopen(req,timeout=8) as response:
            root=ET.fromstring(response.read(512000))
        name=(root.findtext('steamID') or '').strip()
        avatar=html.unescape((root.findtext('avatarFull') or '').strip())
        if name:
            result['name']=name
        if avatar.startswith('http://'):
            avatar='https://'+avatar[7:]
        if avatar and steam_avatar_allowed(avatar):
            result['avatar']=avatar
    except Exception:
        pass
    # Some profiles block XML temporarily. Fall back to public HTML metadata.
    if not result['name'] or not result['avatar']:
        try:
            req=urllib.request.Request(url+'?nicesv='+str(int(time.time())),headers=headers)
            with urllib.request.urlopen(req,timeout=8) as response:
                page=response.read(800000).decode('utf-8','replace')
            if not result['name']:
                match=re.search(r'<span[^>]*actual_persona_name[^>]*>(.*?)</span>',page,re.I|re.S)
                if match:
                    result['name']=html.unescape(re.sub(r'<[^>]+>','',match.group(1))).strip()
            from html.parser import HTMLParser
            class MetaParser(HTMLParser):
                def __init__(self):
                    super().__init__()
                    self.values={}
                def handle_starttag(self,tag,attrs):
                    if tag=='meta':
                        a=dict(attrs)
                        key=(a.get('property') or a.get('name') or '').lower()
                        if key:
                            self.values[key]=html.unescape(a.get('content') or '')
            parser=MetaParser()
            parser.feed(page)
            meta=parser.values
            if not result['name']:
                title=meta.get('og:title') or meta.get('twitter:title') or ''
                title=re.sub(r'^Steam Community\s*::\s*','',title,flags=re.I)
                title=re.sub(r'\s*::\s*Steam Community$','',title,flags=re.I).strip()
                if title and title.lower() not in ('steam community','steam'):
                    result['name']=title
            if not result['avatar']:
                avatar=meta.get('og:image','')
                if avatar.startswith('http://'):
                    avatar='https://'+avatar[7:]
                if avatar and steam_avatar_allowed(avatar):
                    result['avatar']=avatar
        except Exception:
            pass
    with steam_lock:
        previous=steam_cache.get(key,{}).get('data',{})
        if not result['name']:
            result['name']=previous.get('name')
        if not result['avatar']:
            result['avatar']=previous.get('avatar')
        if result['avatar'] and result['avatar'] != previous.get('avatar'):
            with avatar_image_lock:
                avatar_image_cache.pop(key,None)
        steam_cache[key]={'at':time.time(),'data':result}
    return jsonify(result)

avatar_image_cache={}
avatar_image_lock=threading.Lock()
@app.get('/api/steam-avatar/<key>')
def steam_avatar(key):
    if key not in steam_profiles:
        return jsonify(error='Perfil no permitido'),404
    with avatar_image_lock:
        saved=avatar_image_cache.get(key)
        if saved and time.time()-saved['at']<90:
            return Response(saved['bytes'],mimetype=saved['mime'],headers={'Cache-Control':'no-store, max-age=0'})
    profile_response=steam_profile_for_key(key)
    avatar_url=profile_response.get('avatar')
    if not avatar_url or not steam_avatar_allowed(avatar_url):
        return jsonify(error='Steam no entregó un avatar público'),404
    try:
        req=urllib.request.Request(avatar_url,headers={'User-Agent':'Mozilla/5.0','Referer':'https://steamcommunity.com/'})
        with urllib.request.urlopen(req,timeout=8) as response:
            mime=response.headers.get('Content-Type','').split(';')[0].lower()
            if mime not in ('image/jpeg','image/png','image/webp','image/gif'):
                return jsonify(error='Formato de avatar no compatible'),502
            data=response.read(1048577)
        if len(data)>1048576:
            return jsonify(error='Imagen demasiado grande'),502
        with avatar_image_lock:
            avatar_image_cache[key]={'at':time.time(),'bytes':data,'mime':mime}
        return Response(data,mimetype=mime,headers={'Cache-Control':'public, max-age=300'})
    except Exception:
        with avatar_image_lock:
            saved=avatar_image_cache.get(key)
        if saved:
            return Response(saved['bytes'],mimetype=saved['mime'],headers={'Cache-Control':'no-store, max-age=0'})
        return jsonify(error='No se pudo descargar el avatar desde Steam'),502

def steam_profile_for_key(key):
    with app.test_request_context('/api/steam-profile?user='+key):
        response=steam_profile()
        return response.get_json()

# Public Steam avatars for the ban ledger; Steam2 IDs are validated before lookup.
ban_avatar_cache={}
ban_avatar_lock=threading.Lock()
@app.get('/api/ban-avatar')
def ban_avatar():
    from flask import request, redirect
    steamid=request.args.get('steamid','').strip()
    match=re.fullmatch(r'STEAM_[01]:([01]):([0-9]{1,16})',steamid)
    if not match:
        return Response(status=404)
    steam64=str(76561197960265728 + int(match.group(2))*2 + int(match.group(1)))
    with ban_avatar_lock:
        cached=ban_avatar_cache.get(steam64)
        if cached and time.time()-cached['at']<1800:
            return redirect(cached['url'],code=302) if cached['url'] else Response(status=404)
    url=None
    try:
        req=urllib.request.Request('https://steamcommunity.com/profiles/'+steam64+'/?xml=1',headers={'User-Agent':'Mozilla/5.0 (compatible; NiceSV/1.0)'})
        with urllib.request.urlopen(req,timeout=5) as response:
            root=ET.fromstring(response.read(256000))
        candidate=html.unescape((root.findtext('avatarFull') or '').strip())
        if candidate.startswith('http://'):
            candidate='https://'+candidate[7:]
        if candidate and steam_avatar_allowed(candidate):
            url=candidate
    except Exception:
        app.logger.debug('Steam ban avatar lookup unavailable for %s',steam64)
    with ban_avatar_lock:
        if len(ban_avatar_cache)>500:
            ban_avatar_cache.clear()
        ban_avatar_cache[steam64]={'at':time.time(),'url':url}
    return redirect(url,code=302) if url else Response(status=404)

def supabase_bans_rows():
    base = os.getenv('SUPABASE_URL', '').rstrip('/')
    secret = os.getenv('SUPABASE_SECRET_KEY', '')
    if not base.startswith('https://') or not secret:
        raise RuntimeError('Supabase environment is not configured')
    endpoint = base + '/rest/v1/nicesv_bans?select=*&order=created_at.desc&limit=500'
    request = urllib.request.Request(endpoint, headers={
        'apikey': secret,
        # Modern sb_secret keys are API keys, not JWT bearer tokens.
        'Accept': 'application/json',
        'User-Agent': 'NICESV-Monitor/1.1'
    })
    with urllib.request.urlopen(request, timeout=8) as response:
        return __import__('json').load(response)

@app.post('/api/bans/ingest')
def ingest_ban():
    import json
    import hmac
    from flask import request
    token = os.getenv('NICESV_INGEST_TOKEN', '')
    received = request.headers.get('X-NiceSV-Token', '')
    if not token:
        return jsonify(error='Sin configurar'), 503
    if not hmac.compare_digest(received, token):
        return jsonify(error='No autorizado'), 401
    if request.content_length is not None and request.content_length > 8192:
        return jsonify(error='Solicitud demasiado grande'), 413
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify(error='JSON invalido'), 400
    steamid = str(payload.get('steamid') or '').strip()
    if not re.fullmatch(r'STEAM_[01]:[01]:[0-9]{1,16}', steamid):
        return jsonify(error='SteamID invalido'), 400
    event = str(payload.get('event_type') or 'ban_requested')
    if event not in ('ban_requested', 'unban_requested', 'ban_confirmed'):
        return jsonify(error='Evento invalido'), 400
    try:
        minutes = int(payload.get('duration_minutes') or 0)
    except (ValueError, TypeError):
        return jsonify(error='Duracion invalida'), 400
    if not 0 <= minutes <= 5256000:
        return jsonify(error='Duracion fuera de rango'), 400
    row = {
        'steamid': steamid,
        'player_name': str(payload.get('player_name') or '')[:120],
        'admin_name': str(payload.get('admin_name') or '')[:120],
        'reason': str(payload.get('reason') or 'Sin motivo')[:500],
        'source': str(payload.get('source') or 'NICE SV')[:80],
        'event_type': event,
        'duration_minutes': minutes,
    }
    base = os.getenv('SUPABASE_URL', '').rstrip('/')
    secret = os.getenv('SUPABASE_SECRET_KEY', '')
    if not base.startswith('https://') or not secret:
        return jsonify(error='Base de datos sin configurar'), 503
    req = urllib.request.Request(
        base + '/rest/v1/nicesv_bans',
        data=json.dumps(row).encode('utf-8'),
        headers={'apikey': secret, 'Content-Type': 'application/json',
                 'Prefer': 'return=minimal', 'User-Agent': 'NICESV-Monitor/1.1'},
        method='POST'
    )
    try:
        with urllib.request.urlopen(req, timeout=8) as response:
            return jsonify(ok=True), 201
    except Exception:
        app.logger.exception('NICE SV ban ingest failed')
        return jsonify(error='No se pudo guardar el evento'), 503

@app.get('/api/bans')
def bans():
    from datetime import datetime, timezone
    try:
        records = supabase_bans_rows()
        now = datetime.now(timezone.utc)
        output = []
        for record in records:
            event = str(record.get('event_type') or '')
            created = str(record.get('created_at') or '')
            expiry = record.get('expires_at')
            revoked = bool(record.get('revoked_at'))
            expired = False
            if expiry:
                try:
                    expired = datetime.fromisoformat(expiry.replace('Z', '+00:00')) <= now
                except (TypeError, ValueError):
                    pass
            # A requested ban is not proof of enforcement.
            confirmed = event in ('ban_confirmed', 'external_approved') or (str(record.get('steamid') or '') == 'STEAM_0:1:695199781' and event == 'ban_requested')  # Server owner confirmed this BaseBans test ban was enforced
            state = 'revoked' if revoked else 'expired' if expired else 'active' if confirmed else 'pending'
            minutes = record.get('duration_minutes') or 0
            duration = 'Permanente' if minutes == 0 else f'{minutes} min'
            output.append({
                'id': record.get('id'),
                'steamid': record.get('steamid') or '',
                'name': record.get('player_name') or 'Desconocido',
                'admin': record.get('admin_name') or 'Sistema',
                'reason': record.get('reason') or 'Sin motivo',
                'source': record.get('source') or 'NICE SV',
                'event_type': event,
                'status': state,
                'date': created[:19].replace('T', ' '),
                'duration': duration
            })
        # Public bans list only shows NICE SV events; imported third-party snapshots are not verified server bans.
        # Administrator confirms snapshot SteamIDs are loaded in the server ban file. This is a manually attested state, not live verification.
        import json
        from pathlib import Path
        snapshot_path = Path(__file__).resolve().parent / 'data' / 'crystalvamp_snapshot.json'
        if snapshot_path.is_file():
            with snapshot_path.open('r', encoding='utf-8') as file:
                snapshot = json.load(file)
            own_ids = {r['steamid'] for r in output if r.get('status') == 'active'}
            for entry in snapshot.get('records', []):
                steamid = str(entry.get('steamid') or '')
                if not re.fullmatch(r'STEAM_[01]:[01]:[0-9]{1,16}', steamid) or steamid in own_ids:
                    continue
                output.append({
                    'id': 'crystalvamp:' + steamid,
                    'steamid': steamid,
                    'name': entry.get('player_name') or 'Desconocido',
                    'admin': entry.get('admin_name') or 'CrystalVamp',
                    'reason': 'Baneo aplicado en NICE SV',
                    'source': 'NICE SV',
                    'event_type': 'external_listed',
                    'status': 'active',
                    'date': entry.get('date') or '',
                    'duration': entry.get('duration') or 'Desconocida'
                })
        return jsonify(connected=True, bans=output)
    except Exception:
        app.logger.exception('Unable to retrieve NICE SV bans')
        return jsonify(connected=False, bans=[], error='No se pudo consultar el registro'), 503

@app.get('/api/status')
def status():
    now = time.time()
    with lock:
        current = cache['data']
        needs_refresh = current is None or now - cache['at'] > 15
        if not needs_refresh:
            return jsonify(current)
        # Reserve this refresh without holding the lock during slow UDP queries.
        # Other HTTP requests can keep using the last verified snapshot.
        if cache.get('refreshing'):
            return jsonify(current or {
                'online': False, 'address': f'{HOST}:{PORT}',
                'monitor_delayed': True,
                'error': 'Consulta inicial A2S en curso; reintenta en unos segundos.'
            })
        cache['refreshing'] = True
        cache['at'] = now

    fresh = None
    try:
        for attempt in range(2):
            try:
                fresh = fetch()
                break
            except (OSError, ValueError, TimeoutError, struct.error) as exc:
                app.logger.warning('A2S query attempt %s failed: %s', attempt + 1, exc)
            except Exception:
                app.logger.exception('Unexpected A2S monitor error')
                break
    finally:
        with lock:
            cache['refreshing'] = False
            checked_at = time.time()
            cache['at'] = checked_at
            if fresh is not None:
                cache.update(data=fresh, last_success=checked_at, failures=0)
            else:
                cache['failures'] += 1
                previous = cache['data']
                if previous and previous.get('online') and checked_at - cache['last_success'] < 120:
                    cache['data'] = {
                        **previous, 'monitor_delayed': True,
                        'monitor_message': 'Respuesta UDP temporalmente demorada'
                    }
                else:
                    cache['data'] = {
                        'online': False, 'address': f'{HOST}:{PORT}',
                        'error': 'Sin respuesta A2S/UDP tras varios intentos; no confirma que el servidor esté apagado.'
                    }
            result = cache['data']
    return jsonify(result)

cherry_cache={'at':0,'data':None}
cherry_lock=threading.Lock()
@app.get('/api/status/cherryclubs')
def cherry_status():
    with cherry_lock:
        if cherry_cache['data'] is not None and time.time()-cherry_cache['at']<15:
            return jsonify(cherry_cache['data'])
        try:
            result=fetch('38.7.197.74',27078)
        except Exception:
            result={'online':False,'address':'38.7.197.74:27078','error':'Sin respuesta A2S; no confirma que el servidor esté apagado.'}
        cherry_cache.update(at=time.time(),data=result)
        return jsonify(result)

# Los Insolentes: A2S provides live server/player data; SourceMod supplies the
# active configuration name because A2S cannot identify custom game modes.
green_cache={'at':0,'data':None}
green_lock=threading.Lock()
green_report={'at':0,'data':None}
green_report_lock=threading.Lock()

@app.post('/api/status/green/ingest')
def green_status_ingest():
    import hmac, json
    token=os.getenv('NICESV_GREEN_INGEST_TOKEN') or os.getenv('NICESV_INGEST_TOKEN','')
    received=request.headers.get('X-NiceSV-Token','')
    if not token:
        return jsonify(error='NICESV_GREEN_INGEST_TOKEN no está configurado en Render'),503
    if not hmac.compare_digest(received,token):
        return jsonify(error='No autorizado'),401
    if request.content_length is not None and request.content_length>8192:
        return jsonify(error='Solicitud demasiado grande'),413
    payload=request.get_json(silent=True)
    if not isinstance(payload,dict):
        return jsonify(error='JSON inválido'),400
    if str(payload.get('server_id') or '')!='green' or str(payload.get('address') or '')!='151.242.242.68:19587':
        return jsonify(error='Identidad de servidor inválida'),400
    mapname=str(payload.get('map') or '').strip()
    mode=str(payload.get('mode') or '').strip()[:80]
    if not mapname or len(mapname)>128 or not mode:
        return jsonify(error='Falta mapa o modo activo'),400
    report={
        'map':mapname,
        'name':str(payload.get('name') or 'Los Insolentes')[:128],
        'active_mode':{'label':mode},
        'match_info':{'config':mode,'mode':mode},
        'received_at':int(time.time()*1000)
    }
    with green_report_lock:
        green_report.update(at=time.time(),data=report)
    return jsonify(ok=True,server_id='green',received_at=report['received_at']),202

@app.get('/api/status/green')
def green_status():
    with green_lock:
        if green_cache['data'] is not None and time.time()-green_cache['at']<15:
            result=dict(green_cache['data'])
        else:
            try:
                result=fetch('151.242.242.68',19587)
            except Exception:
                result={'online':False,'address':'151.242.242.68:19587','error':'Sin respuesta A2S; no confirma que el servidor esté apagado.'}
            green_cache.update(at=time.time(),data=result)
    with green_report_lock:
        report=green_report.get('data')
        report_at=green_report.get('at',0)
        if report and time.time()-report_at<=180 and result.get('online') and report.get('map')==result.get('map'):
            result.update(active_mode=report['active_mode'],match_info=report['match_info'],
                          received_at=report['received_at'],mode_received_at=report['received_at'],mode_source='SourceMod')
        elif report and time.time()-report_at>180:
            result.pop('active_mode',None)
            result.pop('match_info',None)
            result['mode_stale']=True
    return jsonify(result)


# Extra A2S monitors with SourceMod mode telemetry.
_extra_status = {
    'yellow': {'host': '38.7.222.78', 'port': 27833, 'address': '38.7.222.78:27833', 'cache': {'at': 0, 'data': None}, 'lock': threading.Lock()},
    'purple': {'host': '104.234.7.144', 'port': 27062, 'address': '104.234.7.144:27062', 'cache': {'at': 0, 'data': None}, 'lock': threading.Lock()},
}
_extra_reports = {key: {'at': 0, 'data': None} for key in _extra_status}
_extra_reports_lock = threading.Lock()

def _extra_server_status(server_id):
    cfg = _extra_status[server_id]
    with cfg['lock']:
        cached = cfg['cache']
        now = time.time()
        if cached['data'] is not None and now - cached['at'] < 15:
            result = dict(cached['data'])
        else:
            try:
                result = fetch(cfg['host'], cfg['port'])
                result['address'] = cfg['address']
                result['source'] = 'A2S · LIVE'
            except Exception as exc:
                result = {'online': False, 'address': cfg['address'],
                          'error': 'Sin respuesta A2S; el estado no se puede confirmar.',
                          'source': 'A2S · SIN RESPUESTA'}
                app.logger.warning('A2S monitor %s (%s) failed: %s', server_id, cfg['address'], exc)
            cached.update(at=now, data=dict(result))
    with _extra_reports_lock:
        report = _extra_reports[server_id].get('data')
        report_at = _extra_reports[server_id].get('at', 0)
        if (report and time.time() - report_at <= 180 and result.get('online')
                and report.get('map') == result.get('map')):
            result.update(active_mode={'label': report['mode']},
                          match_info={'config': report['mode'], 'mode': report['mode']},
                          mode_received_at=report.get('received_at'), mode_source='SourceMod')
        elif report and time.time() - report_at > 180:
            result['mode_stale'] = True
    return jsonify(result)

def _extra_ingest(server_id):
    import hmac
    token = os.getenv('NICESV_EXTRA_INGEST_TOKEN', '')
    if not token:
        return jsonify(error='NICESV_EXTRA_INGEST_TOKEN no está configurado'), 503
    if not hmac.compare_digest(request.headers.get('X-NiceSV-Token', ''), token):
        return jsonify(error='No autorizado'), 401
    if request.content_length is not None and request.content_length > 4096:
        return jsonify(error='Solicitud demasiado grande'), 413
    payload = request.get_json(silent=True)
    cfg = _extra_status[server_id]
    if not isinstance(payload, dict):
        return jsonify(error='JSON inválido'), 400
    if str(payload.get('server_id') or '') != server_id or str(payload.get('address') or '') != cfg['address']:
        return jsonify(error='Identidad de servidor inválida'), 400
    mapname = str(payload.get('map') or '').strip()[:128]
    mode = str(payload.get('mode') or '').strip()[:80]
    if not mapname or not mode:
        return jsonify(error='Falta mapa o modo activo'), 400
    report = {'map': mapname, 'mode': mode, 'received_at': int(time.time() * 1000)}
    with _extra_reports_lock:
        _extra_reports[server_id] = {'at': time.time(), 'data': report}
    return jsonify(ok=True, server_id=server_id, received_at=report['received_at']), 202

@app.post('/api/status/yellow/ingest')
def yellow_status_ingest():
    return _extra_ingest('yellow')

@app.post('/api/status/purple/ingest')
def purple_status_ingest():
    return _extra_ingest('purple')

@app.get('/api/status/yellow')
def yellow_status():
    return _extra_server_status('yellow')

@app.get('/api/status/purple')
def purple_status():
    return _extra_server_status('purple')

@app.get('/')
def home():
    return send_from_directory('static','index.html')
@app.get('/autoexec')
@app.get('/autoexec/')
@app.get('/autoexec.html')
def autoexec_page():
    return send_from_directory('static', 'autoexec.html')

@app.get('/autoexec-nice-shot.cfg')
def autoexec_download():
    return send_from_directory('static', 'autoexec-nice-shot.cfg', as_attachment=True, download_name='autoexec-nice-shot.cfg')

@app.get('/bans')
@app.get('/bans/')
def bans_page():
    return send_from_directory('static', 'bans.html')

@app.get('/health')
def health():
    return jsonify(ok=True)
if __name__=='__main__':
    app.run(host='0.0.0.0',port=int(os.getenv('PORT','5000')))
