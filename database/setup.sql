-- 100 Pushup Challenge: database setup.
-- Paste this whole file into the Supabase SQL Editor and press Run.
-- It finishes by showing the invite code of the first challenge. Running it again is safe and keeps all data.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create schema if not exists private;
revoke all on schema private from public;

-- ---------- Tables (all private: the app can only use the functions below) ----------
create table if not exists private.challenge (
  id int primary key default 1 check (id = 1),
  start_date date not null,
  end_date date not null,
  goal int not null,
  invite_code text not null
);
create table if not exists private.players (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  pin_hash text not null,  -- the hashed password (early players chose a 6-digit PIN)
  tz text not null,
  is_organizer boolean not null default false,
  failed int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists private.sessions (
  token_hash text primary key,
  player_id uuid not null references private.players on delete cascade,
  created_at timestamptz not null default now()
);
create table if not exists private.sets (
  id uuid primary key,
  player_id uuid not null references private.players on delete cascade,
  day date not null,
  reps int not null check (reps > 0),
  created_at timestamptz not null default clock_timestamp()
);
-- Optional money pot. The app only tracks who is in; it never handles money.
alter table private.players add column if not exists in_pot boolean not null default false;
alter table private.players add column if not exists paid boolean not null default false;
alter table private.challenge add column if not exists stake int not null default 100;
-- Many challenges can run side by side. Each player belongs to one.
alter table private.challenge drop constraint if exists challenge_id_check;
create sequence if not exists private.challenge_ids start 2 owned by private.challenge.id;
alter table private.challenge alter column id set default nextval('private.challenge_ids');
alter table private.challenge add column if not exists created_at timestamptz not null default now();
create unique index if not exists challenge_code on private.challenge (invite_code);
alter table private.players add column if not exists challenge_id int not null default 1 references private.challenge on delete cascade;
alter table private.players alter column challenge_id drop default;
drop index if exists private.players_name;
drop index if exists private.one_organizer;
create unique index if not exists players_name_each on private.players (challenge_id, lower(name));
create unique index if not exists organizer_each on private.players (challenge_id) where is_organizer;
-- Rest days: a few per month. A rest day counts as a completed day, like doing 100.
alter table private.challenge add column if not exists rest_days int not null default 3;
create table if not exists private.rests (
  player_id uuid not null references private.players on delete cascade,
  day date not null,
  created_at timestamptz not null default now(),
  primary key (player_id, day)
);
alter table private.rests enable row level security;
create index if not exists sets_player_day on private.sets (player_id, day);
alter table private.challenge enable row level security;
alter table private.players   enable row level security;
alter table private.sessions  enable row level security;
alter table private.sets      enable row level security;

-- Invite code: 8 characters, without look-alikes such as 0/O and 1/I.
create or replace function private.new_code() returns text
language sql volatile as $$
  select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', get_byte(b, i) % 32 + 1, 1), '')
  from (select extensions.gen_random_bytes(8) as b) r, generate_series(0, 7) i
$$;

insert into private.challenge (id, start_date, end_date, goal, invite_code)
values (1, '2027-01-01', '2027-01-31', 100, private.new_code())
on conflict (id) do nothing;

-- ---------- Internal helpers ----------
create or replace function private.clock() returns timestamptz
language sql stable as $$ select now() $$;

create or replace function private.hash_token(p_token text) returns text
language sql immutable as $$ select encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex') $$;

create or replace function private.err(p_code text, p_message text) returns json
language sql immutable as $$ select json_build_object('error', p_code, 'message', p_message) $$;

create or replace function private.whoami(p_token text) returns private.players
language sql stable as $$
  select p.* from private.players p join private.sessions s on s.player_id = p.id
  where s.token_hash = private.hash_token(p_token)
$$;

create or replace function private.today_for(p_tz text) returns date
language sql stable as $$ select (private.clock() at time zone p_tz)::date $$;

create or replace function private.new_session(p_player uuid) returns text
language plpgsql as $$
declare v_token text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  insert into private.sessions (token_hash, player_id) values (private.hash_token(v_token), p_player);
  return v_token;
end $$;

-- Everything the home screen shows. Push-ups past the daily goal are private:
-- other players' numbers stop at the goal, and only 'my_extra' counts your own extras.
-- Extras decide the ranking only once the last player's final day is over.
create or replace function private.board(p_me private.players) returns json
language sql stable as $$
  with c as (select start_date, end_date, goal, invite_code, stake, rest_days from private.challenge where id = p_me.challenge_id),
  p as (select pl.*, private.today_for(pl.tz) as today from private.players pl where pl.challenge_id = p_me.challenge_id),
  f as (select coalesce(min(p.today) > (select end_date from c), false) as final from p),
  d as (select s.player_id, s.day, sum(s.reps)::int as total from private.sets s join p on p.id = s.player_id group by 1, 2),
  -- every challenge day that has begun for each player
  cal as (
    select p.id, g::date as day, g::date < p.today as closed, coalesce(d.total, 0) as total,
      r.day is not null and coalesce(d.total, 0) < c.goal as rested
    from p cross join c
    cross join lateral generate_series(c.start_date, least(p.today, c.end_date), interval '1 day') g
    left join d on d.player_id = p.id and d.day = g::date
    left join private.rests r on r.player_id = p.id and r.day = g::date
  ),
  lost as (select id, max(day) as day from cal cross join c where closed and total < c.goal and not rested group by id),
  stat as (
    select cal.id,
      count(*) filter (where total >= c.goal or rested)::int as done,
      count(*) filter (where closed and total < c.goal and not rested)::int as missed,
      coalesce(json_agg(cal.day order by cal.day) filter (where rested), '[]'::json) as rests,
      count(*) filter (where (total >= c.goal or rested) and (lost.day is null or cal.day > lost.day))::int as streak,
      sum(least(total, c.goal))::int as total,
      sum(greatest(total - c.goal, 0))::int as extra,
      json_object_agg(cal.day, least(total, c.goal)) as days
    from cal cross join c left join lost on lost.id = cal.id group by cal.id
  ),
  place as (
    select p.id, rank() over (order by coalesce(stat.done, 0) desc,
      case when f.final then coalesce(stat.extra, 0) else 0 end desc)::int as rank,
      rank() over (partition by p.in_pot order by coalesce(stat.done, 0) desc,
      case when f.final then coalesce(stat.extra, 0) else 0 end desc)::int as pot_rank
    from p cross join f left join stat on stat.id = p.id
  ),
  today_sets as (
    select s.id, s.player_id, s.reps, s.created_at,
      sum(s.reps) over (partition by s.player_id order by s.created_at, s.id) - s.reps as before
    from private.sets s join p on p.id = s.player_id and s.day = p.today
  )
  select json_build_object(
    'me', p_me.id,
    'today', private.today_for(p_me.tz),
    'final', (select final from f),
    'my_extra', coalesce((select extra from stat where id = p_me.id), 0),
    'seconds_left', extract(epoch from
       ((private.today_for(p_me.tz) + 1)::timestamp at time zone p_me.tz) - private.clock())::int,
    'challenge', (select json_build_object('start', start_date, 'end', end_date, 'goal', goal, 'stake', stake, 'rest_days', rest_days,
       'pot_open', private.today_for(p_me.tz) < start_date,
       'invite_code', invite_code) from c),
    'players', (select json_agg(json_build_object(
       'id', p.id, 'name', p.name, 'tz', case when p.id = p_me.id then p.tz end, 'organizer', p.is_organizer, 'today', p.today,
       'sets', coalesce((select json_agg(json_build_object('id', s.id, 'reps',
                  case when p.id = p_me.id then s.reps else least(s.reps, c.goal - s.before) end)
                  order by s.created_at, s.id)
                from today_sets s where s.player_id = p.id and (p.id = p_me.id or s.before < c.goal)), '[]'::json),
       'rank', place.rank, 'pot', p.in_pot, 'paid', p.in_pot and p.paid, 'pot_rank', case when p.in_pot then place.pot_rank end,
       'done', coalesce(stat.done, 0), 'missed', coalesce(stat.missed, 0), 'rests', coalesce(stat.rests, '[]'::json),
       'streak', coalesce(stat.streak, 0), 'total', coalesce(stat.total, 0),
       'days', coalesce(stat.days, '{}'::json)) order by p.created_at)
     from p cross join c join place on place.id = p.id left join stat on stat.id = p.id)
  )
$$;

-- ---------- Functions the app calls ----------
create or replace function private.add_player(p_challenge private.challenge, p_name text, p_pin text, p_tz text, p_pot boolean) returns json
language plpgsql as $$
declare v_name text := regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g'); v_me private.players;
begin
  if length(v_name) not between 1 and 20 then
    return private.err('name', 'Pick a name with 1 to 20 characters.'); end if;
  if char_length(coalesce(p_pin, '')) < 6 or octet_length(p_pin) > 72 then
    return private.err('pin', 'Use a password with at least 6 characters.'); end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = p_tz) then
    return private.err('tz', 'Your phone''s time zone wasn''t recognized.'); end if;
  if exists (select 1 from private.players where challenge_id = p_challenge.id and lower(name) = lower(v_name)) then
    return json_build_object('error', 'taken', 'message', 'That name is already taken. Pick a different username or add an initial.',
      'suggestions', (select coalesce(json_agg(s.name), '[]'::json) from (
        select x.name from unnest(array[v_name || ' 2', 'Iron ' || v_name, v_name || ' 100', 'Coach ' || v_name]) with ordinality x(name, n)
        where char_length(x.name) <= 20 and not exists (select 1 from private.players
          where challenge_id = p_challenge.id and lower(name) = lower(x.name)) order by x.n limit 3) s)); end if;
  if (select count(*) from private.players where challenge_id = p_challenge.id) >= 50 then
    return private.err('full', 'This challenge is full.'); end if;
  if p_pot and private.today_for(p_tz) >= p_challenge.start_date then
    return private.err('pot', 'The money pot closed when the challenge started. Untick it to join.'); end if;
  insert into private.players (challenge_id, name, pin_hash, tz, in_pot, is_organizer)
  values (p_challenge.id, v_name, extensions.crypt(p_pin, extensions.gen_salt('bf', 10)), p_tz, coalesce(p_pot, false),
          not exists (select 1 from private.players where challenge_id = p_challenge.id and is_organizer))
  returning * into v_me;
  return json_build_object('token', private.new_session(v_me.id), 'board', private.board(v_me));
end $$;

drop function if exists public.join_challenge(text, text, text, text);
create or replace function public.join_challenge(p_code text, p_name text, p_pin text, p_tz text, p_pot boolean default false) returns json
language plpgsql security definer set search_path = '' as $$
declare v_challenge private.challenge;
begin
  select * into v_challenge from private.challenge
   where invite_code = upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g')) for update;  -- one join at a time
  if not found then
    return private.err('code', 'That invite code isn''t right. Check it with your organizer.'); end if;
  return private.add_player(v_challenge, p_name, p_pin, p_tz, p_pot);
end $$;

-- Start a new challenge for a whole calendar month. Whoever starts it is its organizer.
create or replace function public.create_challenge(p_month date, p_name text, p_pin text, p_tz text, p_pot boolean default false) returns json
language plpgsql security definer set search_path = '' as $$
declare v_challenge private.challenge; v_start date := date_trunc('month', p_month)::date; v_today date; v_result json;
begin
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = p_tz) then
    return private.err('tz', 'Your phone''s time zone wasn''t recognized.'); end if;
  v_today := private.today_for(p_tz);
  if v_start is null or v_start < v_today or v_start > v_today + 370 then
    return private.err('month', 'Pick a month that hasn''t started yet.'); end if;
  -- Anyone can start a challenge, so keep a lid on floods of fake ones.
  if (select count(*) from private.challenge where created_at > now() - interval '1 day') >= 30
     or (select count(*) from private.challenge) >= 1000 then
    return private.err('busy', 'Too many new challenges right now. Try again tomorrow.'); end if;
  insert into private.challenge (start_date, end_date, goal, invite_code)
  values (v_start, (v_start + interval '1 month - 1 day')::date, 100, private.new_code())
  returning * into v_challenge;
  v_result := private.add_player(v_challenge, p_name, p_pin, p_tz, p_pot);
  if v_result->>'error' is not null then delete from private.challenge where id = v_challenge.id; end if;
  return v_result;
end $$;

-- The code is only needed when the same name exists in more than one challenge.
drop function if exists public.sign_in(text, text);
create or replace function public.sign_in(p_name text, p_pin text, p_code text default null) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players; v_ids uuid[]; v_code text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
begin
  select array_agg(p.id) into v_ids from private.players p join private.challenge c on c.id = p.challenge_id
   where lower(p.name) = lower(regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g'))
     and (v_code = '' or c.invite_code = v_code);
  if v_ids is null then return private.err('login', 'That username and password don''t match.'); end if;
  if cardinality(v_ids) > 1 then
    return private.err('which', 'That name is used in more than one challenge. Add your invite code.'); end if;
  select * into v_me from private.players where id = v_ids[1] for update;
  if v_me.locked_until > private.clock() then
    return private.err('locked', 'Too many wrong tries. Wait 15 minutes, or ask your organizer to reset your password.');
  end if;
  if v_me.pin_hash <> extensions.crypt(coalesce(p_pin, ''), v_me.pin_hash) then
    update private.players set
      failed = case when failed >= 4 then 0 else failed + 1 end,
      locked_until = case when failed >= 4 then private.clock() + interval '15 minutes' end
    where id = v_me.id;
    return private.err('login', 'That username and password don''t match.');
  end if;
  update private.players set failed = 0, locked_until = null where id = v_me.id;
  return json_build_object('token', private.new_session(v_me.id), 'board', private.board(v_me));
end $$;

create or replace function public.sign_out(p_token text) returns json
language sql security definer set search_path = '' as $$
  delete from private.sessions where token_hash = private.hash_token(p_token);
  select json_build_object('ok', true);
$$;

create or replace function public.get_board(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  return private.board(v_me);
end $$;

-- The app makes up p_id, so a retry after a dropped connection can't count twice.
create or replace function public.log_set(p_token text, p_id uuid, p_reps int) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token); v_day date;
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if p_id is null or p_reps is null or p_reps not between 1 and 500 then
    return private.err('reps', 'Enter a number from 1 to 500.'); end if;
  v_day := private.today_for(v_me.tz);
  if v_day > (select end_date from private.challenge where id = v_me.challenge_id) then
    return private.err('over', 'The challenge has finished.'); end if;
  insert into private.sets (id, player_id, day, reps) values (p_id, v_me.id, v_day, p_reps)
  on conflict (id) do nothing;
  -- Reaching the goal after all gives the rest day back.
  if (select sum(reps) from private.sets where player_id = v_me.id and day = v_day)
     >= (select goal from private.challenge where id = v_me.challenge_id) then
    delete from private.rests where player_id = v_me.id and day = v_day; end if;
  return private.board(v_me);
end $$;

create or replace function public.undo_set(p_token text, p_id uuid) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  delete from private.sets where id = p_id and player_id = v_me.id and day = private.today_for(v_me.tz)
    and day <= (select end_date from private.challenge where id = v_me.challenge_id);
  return private.board(v_me);
end $$;

-- Join the money pot, until midnight when the challenge starts. Joining is final.
create or replace function public.set_pot(p_token text, p_in boolean) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if not coalesce(p_in, false) then
    return private.err('pot', 'Joining the pot is final. Only the organizer can take you out.'); end if;
  if private.today_for(v_me.tz) >= (select start_date from private.challenge where id = v_me.challenge_id) then
    return private.err('pot', 'The money pot closed when the challenge started.'); end if;
  update private.players set in_pot = true where id = v_me.id;
  return private.board(v_me);
end $$;

-- Take or cancel a rest day. Only for today, and only during the challenge.
create or replace function public.set_rest(p_token text, p_on boolean) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token); v_ch private.challenge; v_day date;
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  perform 1 from private.players where id = v_me.id for update;  -- two phones can't both take the last one
  select * into v_ch from private.challenge where id = v_me.challenge_id;
  v_day := private.today_for(v_me.tz);
  if v_day not between v_ch.start_date and v_ch.end_date then
    return private.err('rest', 'You can only take a rest day during the challenge.'); end if;
  if not coalesce(p_on, false) then
    delete from private.rests where player_id = v_me.id and day = v_day;
  elsif not exists (select 1 from private.rests where player_id = v_me.id and day = v_day) then
    if (select coalesce(sum(reps), 0) from private.sets where player_id = v_me.id and day = v_day) >= v_ch.goal then
      return private.err('rest', 'You''ve already done your 100 today.'); end if;
    if (select count(*) from private.rests where player_id = v_me.id) >= v_ch.rest_days then
      return private.err('rest', 'You''ve used all your rest days this month.'); end if;
    insert into private.rests (player_id, day) values (v_me.id, v_day);
  end if;
  return private.board(v_me);
end $$;

-- ---------- Organizer only ----------
create or replace function public.organizer_set_day(p_token text, p_player uuid, p_day date, p_total int) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token); v_tz text;
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if not v_me.is_organizer then return private.err('organizer', 'Only the organizer can do that.'); end if;
  select tz into v_tz from private.players where id = p_player and challenge_id = v_me.challenge_id;
  if v_tz is null then return private.err('player', 'That player is no longer in the challenge.'); end if;
  if p_total is null or p_total not between 0 and 5000 then
    return private.err('reps', 'Enter a total from 0 to 5000.'); end if;
  if p_day is null or p_day > private.today_for(v_tz)
     or not exists (select 1 from private.challenge where id = v_me.challenge_id and p_day between start_date and end_date) then
    return private.err('day', 'Pick a challenge day that has already started.'); end if;
  delete from private.sets where player_id = p_player and day = p_day;
  if p_total > 0 then
    insert into private.sets (id, player_id, day, reps) values (gen_random_uuid(), p_player, p_day, p_total);
  end if;
  if p_total >= (select goal from private.challenge where id = v_me.challenge_id) then
    delete from private.rests where player_id = p_player and day = p_day; end if;
  return private.board(v_me);
end $$;

create or replace function public.organizer_reset_pin(p_token text, p_player uuid, p_pin text) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if not v_me.is_organizer then return private.err('organizer', 'Only the organizer can do that.'); end if;
  if char_length(coalesce(p_pin, '')) < 6 or octet_length(p_pin) > 72 then
    return private.err('pin', 'Use a password with at least 6 characters.'); end if;
  update private.players set pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf', 10)),
    failed = 0, locked_until = null where id = p_player and challenge_id = v_me.challenge_id;
  if not found then return private.err('player', 'That player is no longer in the challenge.'); end if;
  if p_player <> v_me.id then delete from private.sessions where player_id = p_player; end if;
  return private.board(v_me);
end $$;

create or replace function public.organizer_remove_player(p_token text, p_player uuid) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if not v_me.is_organizer then return private.err('organizer', 'Only the organizer can do that.'); end if;
  if p_player = v_me.id then return private.err('player', 'You can''t remove yourself.'); end if;
  delete from private.players where id = p_player and challenge_id = v_me.challenge_id;
  return private.board(v_me);
end $$;

create or replace function public.organizer_update_player(p_token text, p_player uuid, p_name text default null, p_paid boolean default null) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token); v_name text := regexp_replace(trim(p_name), '\s+', ' ', 'g');
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if not v_me.is_organizer then return private.err('organizer', 'Only the organizer can do that.'); end if;
  perform 1 from private.challenge where id = v_me.challenge_id for update;
  if v_name is not null then
    if length(v_name) not between 1 and 20 then
      return private.err('name', 'Pick a name with 1 to 20 characters.'); end if;
    if exists (select 1 from private.players where challenge_id = v_me.challenge_id and lower(name) = lower(v_name) and id <> p_player) then
      return private.err('used', 'Someone in this challenge already has that name.'); end if;
  end if;
  update private.players set name = coalesce(v_name, name), paid = coalesce(p_paid, paid)
   where id = p_player and challenge_id = v_me.challenge_id;
  if not found then return private.err('player', 'That player is no longer in the challenge.'); end if;
  return private.board(private.whoami(p_token));
end $$;

create or replace function public.organizer_hand_over(p_token text, p_player uuid) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if not v_me.is_organizer then return private.err('organizer', 'Only the organizer can do that.'); end if;
  if p_player = v_me.id or not exists (select 1 from private.players where id = p_player and challenge_id = v_me.challenge_id) then
    return private.err('player', 'That player is no longer in the challenge.'); end if;
  update private.players set is_organizer = false where id = v_me.id;
  update private.players set is_organizer = true where id = p_player;
  return private.board(private.whoami(p_token));
end $$;

-- The only way out of the pot. The organizer can't use it on themselves.
create or replace function public.organizer_remove_from_pot(p_token text, p_player uuid) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if not v_me.is_organizer then return private.err('organizer', 'Only the organizer can do that.'); end if;
  if p_player = v_me.id then
    return private.err('pot', 'Joining the pot is final for the organizer too.'); end if;
  update private.players set in_pot = false, paid = false where id = p_player and challenge_id = v_me.challenge_id;
  if not found then return private.err('player', 'That player is no longer in the challenge.'); end if;
  return private.board(v_me);
end $$;

-- A new code stops the old one from working. Players who already joined are not affected.
create or replace function public.organizer_new_code(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if not v_me.is_organizer then return private.err('organizer', 'Only the organizer can do that.'); end if;
  update private.challenge set invite_code = private.new_code() where id = v_me.challenge_id;
  return private.board(v_me);
end $$;

revoke all on all functions in schema private from public;
do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('join_challenge','create_challenge','sign_in','sign_out','get_board','log_set',
      'undo_set','set_pot','set_rest','organizer_set_day','organizer_reset_pin','organizer_remove_player',
      'organizer_update_player','organizer_hand_over','organizer_new_code','organizer_remove_from_pot')
  loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to anon', f);
  end loop;
end $$;
notify pgrst, 'reload schema';

select invite_code as "Your invite code" from private.challenge where id = 1;
