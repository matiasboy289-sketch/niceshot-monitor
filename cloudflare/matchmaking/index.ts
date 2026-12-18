const SITE = 'https://niceshot-monitor.pages.dev';
const PREFIX = '/api/matchmaking';
const STEAM = 'https://steamcommunity.com/openid/login';
const NS = 'http://specs.openid.net/auth/2.0';
const SECRET = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const DB = Deno.env.get('SUPABASE_URL') || '';
const enc = new TextEncoder();
const key = crypto.subtle.importKey('raw',enc.encode('nicesv-mm-v1:'+SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), x=>x.toString(16).padStart(2,'0')).join('');
const ttl = () => Math.floor(Date.now()/1000);
const cookie = (name:string,value:string,age:number) => name+'='+value+'; Path='+PREFIX+'; Max-Age='+age+'; Secure; HttpOnly; SameSite=Lax';
function readCookie(req:Request,name:string) {
 const cookies = req.headers.get('x-nicesv-mm-cookie') || req.headers.get('cookie') || '';
 return cookies.split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='))?.slice(name.length+1)||'';
}
async function sign(payload: Record<string,unknown>) {
 const data = btoa(JSON.stringify(payload)).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
 return data+'.'+hex(await crypto.subtle.sign('HMAC',await key,enc.encode(data)));
}
async function verify(raw:string,kind:string) {
 try {
  if(raw.length>1024) return null;
  const [data,signature,...rest]=raw.split('.');
  if(rest.length||!data||!signature||!/^[a-f0-9]{64}$/.test(signature))return null;
  const bytes=Uint8Array.from(signature.match(/../g)!,x=>parseInt(x,16));
  if(!await crypto.subtle.verify('HMAC',await key,bytes,enc.encode(data)))return null;
  const p=JSON.parse(atob(data.replace(/-/g,'+').replace(/_/g,'/')));
  if(p.kind!==kind||!Number.isInteger(p.exp)||p.exp<ttl())return null;
  return p;
 }catch{return null}
}
const json=(data:unknown,status=200)=> new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'}});
const redirect=(url:string,c?:string)=>new Response(null,{status:303,headers:{location:url,'cache-control':'no-store',...(c?{'set-cookie':c}:{})}});
async function rpc(name:string,body:Record<string,unknown>) {
 const r=await fetch(DB+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey:SECRET,Authorization:'Bearer '+SECRET,'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
 if(!r.ok)throw Error('database failure');
 return await r.json();
}
async function handle(req:Request){
 try {
  if(!SECRET||!DB)return json({error:'Servicio temporalmente no disponible'},503);
  const url=new URL(req.url);
  const action=url.pathname.split('/').filter(Boolean).pop();
  const sess=await verify(readCookie(req,'nsmm_session'),'session');
  const user=sess&&typeof sess.id==='string'&&/^\d{17}$/.test(sess.id)?sess.id:null;
  if(req.method==='GET'&&action==='login'){
   const state=crypto.randomUUID(),returnTo=SITE+PREFIX+'/callback?state='+state;
   const params=new URLSearchParams({'openid.ns':NS,'openid.mode':'checkid_setup','openid.return_to':returnTo,'openid.realm':SITE+'/','openid.identity':NS+'/identifier_select','openid.claimed_id':NS+'/identifier_select'});
   return redirect(STEAM+'?'+params,cookie('nsmm_state',await sign({kind:'state',state,exp:ttl()+600}),600));
  }
  if(req.method==='GET'&&action==='callback'){
   const fail=(reason:string)=>{ console.warn('matchmaking login rejected: '+reason); return redirect(SITE+'/matchmaking?login=error&reason='+reason); };
   const st=await verify(readCookie(req,'nsmm_state'),'state');
   if(!st)return fail(readCookie(req,'nsmm_state')?'state_invalid':'state_missing');
   if(url.searchParams.get('state')!==st.state)return fail('state_mismatch');
   const p=url.searchParams;
   const expected=SITE+PREFIX+'/callback?state='+st.state;
   const claimed=p.get('openid.claimed_id')||'';
   const id=/^https?:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/.exec(claimed)?.[1];
   const nonce=p.get('openid.response_nonce')||'';
   const stamp=Date.parse(nonce.slice(0,20));
   const fields=(p.get('openid.signed')||'').split(',');
   if(p.get('openid.mode')!=='id_res')return fail('steam_cancelled');
   if(p.get('openid.ns')!==NS||p.get('openid.op_endpoint')!==STEAM)return fail('provider_invalid');
   if(!id||p.get('openid.identity')!==claimed)return fail('identity_invalid');
   if(p.get('openid.return_to')!==expected)return fail('return_invalid');
   if(!Number.isFinite(stamp)||Math.abs(Date.now()-stamp)>300000)return fail('nonce_expired');
   if(!['op_endpoint','claimed_id','identity','return_to','response_nonce','assoc_handle'].every(x=>fields.includes(x))||!p.get('openid.sig'))return fail('signature_fields');
   const check=new URLSearchParams();
   for(const [k,v] of p){if(k.startsWith('openid.')){if(check.has(k))return fail('duplicate_field');check.set(k,v)}}
   check.set('openid.mode','check_authentication');
   const result=await fetch(STEAM,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:check,signal:AbortSignal.timeout(12000),redirect:'error'});
   const verification=await result.text();
   if(!result.ok)return fail('steam_http');
   if(!/^is_valid:\s*true\s*$/mi.test(verification))return fail('steam_verification');
   if(!await rpc('nicesv_mm_nonce',{p_nonce:nonce}))return fail('nonce_reused');
   return redirect(SITE+'/matchmaking?login=ok',cookie('nsmm_session',await sign({kind:'session',id,exp:ttl()+21600}),21600));
  }
  if(req.method==='GET'&&action==='status'){
   const status=await rpc('nicesv_mm_action',{p_user:user,p_action:'status'});
   return json({...status, login_pending:!!await verify(readCookie(req,'nsmm_state'),'state')});
  }
  if(req.method==='POST'&&['join','leave','accept','logout'].includes(action||'')){
   if(req.headers.get('origin')!==SITE)return json({error:'Origen inválido'},403);
   if(!user)return json({error:'Inicia sesión con Steam'},401);
   if(action==='logout'){
    await rpc('nicesv_mm_action',{p_user:user,p_action:'leave'});
    return new Response(JSON.stringify({ok:true}),{headers:{'content-type':'application/json','cache-control':'no-store','set-cookie':cookie('nsmm_session','',0)}});
   }
   return json(await rpc('nicesv_mm_action',{p_user:user,p_action:action}));
  }
  return json({error:'Ruta no disponible'},404);
 } catch (err) {console.warn('matchmaking request failed: '+(err instanceof Error?err.name:'unknown'));return json({error:'Servicio temporalmente no disponible'},503)}
}

// Retired by NICE SV: preserve implementation for a possible later relaunch.
const MATCHMAKING_ENABLED = false;
Deno.serve(async req=>{
 if(!MATCHMAKING_ENABLED)return json({error:'Matchmaking deshabilitado'},410);
 const url=new URL(req.url);
 if(url.searchParams.get('mm_transport')==='1'){
  url.searchParams.delete('mm_transport');
  const internal=new Request(url.toString(),{method:req.method,headers:req.headers});
  const response=await handle(internal);
  const data=response.headers.get('content-type')?.includes('application/json')?await response.json():null;
  return json({status:response.status,location:response.headers.get('location'),set_cookie:response.headers.get('set-cookie'),data});
 }
 if(url.pathname.split('/').filter(Boolean).pop()!=='transport') return handle(req);
 if(!['GET','POST'].includes(req.method))return json({error:'Método no permitido'},405);
 try {
  // A server-to-server envelope avoids an intermediary dropping Cookie/Set-Cookie.
  // Tokens never enter the Pages frontend JSON or a redirect URL.
  const raw=req.method==='POST'?await req.text():'';
  if(raw.length>16384)return json({error:'Solicitud demasiado grande'},413);
  const p=req.method==='POST'?JSON.parse(raw):{action:url.searchParams.get('action'),query:url.searchParams.get('query'),cookies:req.headers.get('x-nicesv-mm-cookie')||'',origin:''};
  if(req.method==='GET'&&!['login','callback','status'].includes(p.action))return json({error:'Método no permitido'},405);
  const allowed=['login','callback','status','join','leave','accept','logout'];
  if(!allowed.includes(p.action))return json({error:'Ruta no disponible'},404);
  const method=['login','callback','status'].includes(p.action)?'GET':'POST';
  const search=typeof p.query==='string'&&p.query.startsWith('?')&&p.query.length<8192?p.query:'';
  const cookies=typeof p.cookies==='string'?p.cookies.split(';').map((x:string)=>x.trim()).filter((x:string)=>/^(nsmm_session|nsmm_state)=[A-Za-z0-9_.-]{1,1024}$/.test(x)).join('; '):'';
  const synthetic=new Request('https://internal.invalid/matchmaking/'+p.action+search,{method,headers:{cookie:cookies,origin:typeof p.origin==='string'?p.origin:''}});
  const response=await handle(synthetic);
  const data=response.headers.get('content-type')?.includes('application/json')?await response.json():null;
  return json({status:response.status,location:response.headers.get('location'),set_cookie:response.headers.get('set-cookie'),data});
 } catch {return json({error:'Transporte no disponible'},503)}
});