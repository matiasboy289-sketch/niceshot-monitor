create schema nicesv_matchmaking;
revoke all on schema nicesv_matchmaking from public, anon, authenticated;
grant usage on schema nicesv_matchmaking to service_role;
create table nicesv_matchmaking.lobby (
 id integer primary key check(id=1), phase text not null check(phase in ('queue','confirm','matched')), deadline timestamptz, round_id uuid
);
insert into nicesv_matchmaking.lobby values(1,'queue',null,null);
create table nicesv_matchmaking.members (
 steam_id text primary key check(steam_id ~ '^[0-9]{17}$'), joined_at timestamptz not null default now(),
 seen_at timestamptz not null default now(), accepted boolean not null default false,
 team text check(team in ('A','B'))
);
create table nicesv_matchmaking.nonces (nonce text primary key, created_at timestamptz not null default now());
alter table nicesv_matchmaking.lobby enable row level security;
alter table nicesv_matchmaking.members enable row level security;
alter table nicesv_matchmaking.nonces enable row level security;
revoke all on all tables in schema nicesv_matchmaking from public, anon, authenticated;
grant select,insert,update,delete on all tables in schema nicesv_matchmaking to service_role;
create function public.nicesv_mm_nonce(p_nonce text) returns boolean language plpgsql security invoker set search_path='' as $$
begin
 delete from nicesv_matchmaking.nonces where created_at < now()-interval '15 minutes';
 insert into nicesv_matchmaking.nonces(nonce) values(p_nonce) on conflict do nothing;
 return found;
end; $$;
revoke all on function public.nicesv_mm_nonce(text) from public,anon,authenticated;
grant execute on function public.nicesv_mm_nonce(text) to service_role;
create function public.nicesv_mm_action(p_user text,p_action text) returns jsonb language plpgsql security invoker set search_path='' as $$
declare l nicesv_matchmaking.lobby%rowtype; n integer; a integer; m nicesv_matchmaking.members%rowtype; msg text := '';
begin
 if p_action not in ('status','join','leave','accept') or (p_action<>'status' and (p_user is null or p_user !~ '^[0-9]{17}$')) then raise exception 'invalid action'; end if;
 select * into l from nicesv_matchmaking.lobby where id=1 for update;
 if l.phase='matched' and l.deadline<=now() then
  delete from nicesv_matchmaking.members;
  update nicesv_matchmaking.lobby set phase='queue',deadline=null,round_id=null where id=1 returning * into l;
 elsif l.phase='confirm' and l.deadline<=now() then
  delete from nicesv_matchmaking.members where not accepted;
  update nicesv_matchmaking.members set accepted=false,team=null;
  update nicesv_matchmaking.lobby set phase='queue',deadline=null,round_id=null where id=1 returning * into l;
 end if;
 if l.phase<>'matched' then
  delete from nicesv_matchmaking.members where seen_at<now()-interval '90 seconds';
  if l.phase='confirm' and (select count(*) from nicesv_matchmaking.members)<8 then
   update nicesv_matchmaking.members set accepted=false,team=null;
   update nicesv_matchmaking.lobby set phase='queue',deadline=null,round_id=null where id=1 returning * into l;
  end if;
 end if;
 if p_user is not null then
  update nicesv_matchmaking.members set seen_at=now() where steam_id=p_user;
 end if;
 if p_action='join' then
  if l.phase='queue' and (select count(*) from nicesv_matchmaking.members)<8 then
   insert into nicesv_matchmaking.members(steam_id) values(p_user) on conflict(steam_id) do update set seen_at=now();
  else msg:='La sala ya está completa o confirmando.'; end if;
 elsif p_action='leave' then
  if l.phase<>'matched' then
   delete from nicesv_matchmaking.members where steam_id=p_user;
   if found and l.phase='confirm' then
    update nicesv_matchmaking.members set accepted=false,team=null;
    update nicesv_matchmaking.lobby set phase='queue',deadline=null,round_id=null where id=1 returning * into l;
   end if;
  else msg:='La sala ya está formada; se liberará al terminar el plazo.'; end if;
 elsif p_action='accept' then
  if l.phase='confirm' then
   update nicesv_matchmaking.members set accepted=true where steam_id=p_user;
   if not found then msg:='No perteneces a esta sala.'; end if;
  else msg:='No hay confirmación activa.'; end if;
 end if;
 select count(*),count(*) filter(where accepted) into n,a from nicesv_matchmaking.members;
 if l.phase='queue' and n=8 then
  update nicesv_matchmaking.lobby set phase='confirm',deadline=now()+interval '45 seconds',round_id=gen_random_uuid() where id=1 returning * into l;
 elsif l.phase='confirm' and n=8 and a=8 then
  with ranks as (select steam_id,row_number() over(order by random()) as rn from nicesv_matchmaking.members)
  update nicesv_matchmaking.members x set team=case when ranks.rn<=4 then 'A' else 'B' end from ranks where ranks.steam_id=x.steam_id;
  update nicesv_matchmaking.lobby set phase='matched',deadline=now()+interval '5 minutes' where id=1 returning * into l;
 end if;
 select * into m from nicesv_matchmaking.members where steam_id=p_user;
 return jsonb_build_object('phase',l.phase,'count',n,'accepted',a,'deadline',l.deadline,'round_id',case when m.steam_id is not null then l.round_id else null end,
 'joined',m.steam_id is not null,'confirmed',coalesce(m.accepted,false),'team',m.team,'message',msg,'logged_in',p_user is not null);
end; $$;
revoke all on function public.nicesv_mm_action(text,text) from public,anon,authenticated;
grant execute on function public.nicesv_mm_action(text,text) to service_role;