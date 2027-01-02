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
alter table private.players add column if not exists pot_decided boolean not null default false;  -- has answered the one-time offer
update private.players set pot_decided = true where in_pot and not pot_decided;
alter table private.challenge add column if not exists stake int not null default 100;
-- The organizer decides whether there's a pot, how much and in which currency. Challenges from before that have one.
alter table private.challenge add column if not exists pot_on boolean not null default true;
alter table private.challenge alter column pot_on set default false;
alter table private.challenge add column if not exists currency text not null default 'PLN';
-- Chosen by the organizer. Challenges from before that have none until the organizer adds one.
alter table private.challenge add column if not exists team text;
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

-- Profile photos: see 'Profile photos' below.
create table if not exists private.faces (
  player_id uuid primary key references private.players on delete cascade,
  image bytea not null,
  version text not null
);
alter table private.faces enable row level security;
-- Wrong password tries, counted for each address they come from, so a stranger can't lock a player out.
alter table private.players add column if not exists failed_since timestamptz;
create table if not exists private.login_tries (
  player_id uuid not null references private.players on delete cascade,
  address text not null,
  failed int not null default 1,
  locked_until timestamptz,
  tried_at timestamptz not null,
  primary key (player_id, address)
);
alter table private.login_tries enable row level security;
-- The app sends the same request id when it retries, so a lost answer can't create a second player or challenge.
alter table private.players add column if not exists request_id uuid;
create unique index if not exists players_request on private.players (request_id);
-- Scrambled address of whoever signed up, for the daily limits. Cleared after two days.
alter table private.players add column if not exists made_from text;
alter table private.challenge add column if not exists made_from text;
-- When the organizer sets a player's password: the extras from before stay hidden, even from that account.
alter table private.challenge add column if not exists frozen_at timestamptz;  -- frozen by the owner: players can look, but nothing can change
alter table private.sets add column if not exists by_organizer boolean not null default false;  -- a day the organizer fixed, so it has no real time
alter table private.players add column if not exists strikes int not null default 0;      -- times caught logging faster than possible
alter table private.players add column if not exists strike_at timestamptz;
alter table private.players add column if not exists blocked_at timestamptz;   -- blocked after 3; shown as a cheater until the organizer unblocks them
alter table private.players add column if not exists left_at timestamptz;  -- left the challenge for good; the row stays so the others see it
alter table private.players add column if not exists extras_hidden_at timestamptz;
alter table private.players add column if not exists pin_temp boolean not null default false;

-- Invite code: 8 characters, without look-alikes such as 0/O and 1/I.
create or replace function private.new_code() returns text
language sql volatile as $$
  select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', get_byte(b, i) % 32 + 1, 1), '')
  from (select extensions.gen_random_bytes(8) as b) r, generate_series(0, 7) i
$$;

insert into private.challenge (id, start_date, end_date, goal, invite_code, pot_on)
values (1, '2027-01-02', '2027-01-31', 100, private.new_code(), true)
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
  where s.token_hash = private.hash_token(p_token) and p.left_at is null
$$;

create or replace function private.today_for(p_tz text) returns date
language sql stable as $$ select (private.clock() at time zone p_tz)::date $$;

-- Removes invisible characters and extra spaces from names.
create or replace function private.tidy(p text) returns text
language sql immutable as $$
  select trim(regexp_replace(regexp_replace(p,
    '[\u0001-\u0008\u000e-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufeff\uffa0]', '', 'g'),
    '[\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+', ' ', 'g'))
$$;

-- Scrambled address of the phone that is calling, or null if it isn't known.
create or replace function private.caller() returns text
language plpgsql stable as $$
declare h json := nullif(current_setting('request.headers', true), '')::json; a text;
begin
  a := coalesce(h->>'cf-connecting-ip', trim(split_part(h->>'x-forwarded-for', ',', 1)));
  if coalesce(a, '') = '' then return null; end if;
  if a like '%:%' then a := network(set_masklen(a::inet, 64))::text; end if;  -- one connection has many IPv6 addresses
  return encode(extensions.digest(a || (select secret from private.push_config where id = 1), 'sha256'), 'hex');
exception when others then return null;
end $$;

-- 'ok', 'wrong' or 'locked'. Five wrong tries lock that address out for 15 minutes; 50 from anywhere lock everyone.
create or replace function private.check_pin(p_player uuid, p_pin text) returns text
language plpgsql as $$
declare v private.players; v_from text := coalesce(private.caller(), ''); v_now timestamptz := private.clock(); v_fresh boolean;
begin
  select * into v from private.players where id = p_player for update;
  if v.locked_until > v_now or exists (select 1 from private.login_tries
      where player_id = p_player and address = v_from and locked_until > v_now) then return 'locked'; end if;
  if v.pin_hash = extensions.crypt(coalesce(p_pin, ''), v.pin_hash) then
    delete from private.login_tries where player_id = p_player and address = v_from;
    return 'ok';
  end if;
  insert into private.login_tries as l (player_id, address, tried_at) values (p_player, v_from, v_now)
  on conflict (player_id, address) do update set tried_at = v_now,
    failed = case when l.failed >= 4 then 0 else l.failed + 1 end,
    locked_until = case when l.failed >= 4 then v_now + interval '15 minutes' end;
  v_fresh := v.failed_since is null or v.failed_since < v_now - interval '15 minutes';
  update private.players set failed = case when v_fresh then 1 when failed >= 49 then 0 else failed + 1 end,
    failed_since = case when v_fresh then v_now else failed_since end,
    locked_until = case when not v_fresh and failed >= 49 then v_now + interval '15 minutes' end
  where id = p_player;
  delete from private.login_tries where tried_at < v_now - interval '1 day';
  return 'wrong';
end $$;

-- The day a month's challenge starts: the 1st, except January 2027, which starts on the 2nd.
create or replace function private.first_day(p_month date) returns date
language sql immutable as $$ select date_trunc('month', p_month::timestamp)::date + case when date_trunc('month', p_month::timestamp)::date = '2027-01-01' then 1 else 0 end $$;

-- Frozen by the app's owner on the owner page.
create or replace function private.frozen(p_challenge int) returns boolean
language sql stable as $$ select exists (select 1 from private.challenge where id = p_challenge and frozen_at is not null) $$;

-- Results are final 24 hours after the last player's final day, so the organizer has time to fix mistakes.
create or replace function private.finished(p_challenge int) returns boolean
language sql stable as $$
  select coalesce(bool_and(((c.end_date + 1)::timestamp at time zone p.tz) + interval '24 hours' <= private.clock()), false)
  from private.players p join private.challenge c on c.id = p.challenge_id where c.id = p_challenge and p.left_at is null
$$;

create or replace function private.new_session(p_player uuid) returns text
language plpgsql as $$
declare v_token text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  insert into private.sessions (token_hash, player_id) values (private.hash_token(v_token), p_player);
  delete from private.sessions where token_hash in (
    select token_hash from private.sessions where player_id = p_player order by created_at desc, token_hash offset 10);
  return v_token;
end $$;

-- Everything the home screen shows. Push-ups past the daily goal are private:
-- other players' numbers stop at the goal, and only 'my_extra' counts your own extras.
-- Extras decide the ranking only once the results are final.
create or replace function private.board(p_me private.players) returns json
language sql stable as $$
  with c as (select start_date, end_date, goal, invite_code, stake, rest_days, pot_on, currency, team, frozen_at from private.challenge where id = p_me.challenge_id),
  p as (select pl.*, least(private.today_for(pl.tz), (pl.left_at at time zone pl.tz)::date) as today from private.players pl where pl.challenge_id = p_me.challenge_id),
  f as (select private.finished(p_me.challenge_id) as final),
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
    select p.id, rank() over (order by p.left_at is not null or p.blocked_at is not null, coalesce(stat.done, 0) desc,
      case when f.final then coalesce(stat.extra, 0) else 0 end desc)::int as rank,
      rank() over (partition by p.in_pot order by p.left_at is not null or p.blocked_at is not null, coalesce(stat.done, 0) desc,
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
    'pot_offer', (select c.pot_on and c.frozen_at is null and not p.in_pot and not p.pot_decided and p.today < c.start_date from p cross join c where p.id = p_me.id),
    'my_extra', coalesce((select extra from stat where id = p_me.id), 0) - coalesce((select sum(greatest(h.total - c.goal, 0)) from c,
       (select s.day, sum(s.reps) as total from private.sets s where s.player_id = p_me.id and s.created_at <= p_me.extras_hidden_at group by s.day) h
       where h.day between c.start_date and c.end_date), 0),
    'extras_hidden', p_me.extras_hidden_at is not null,
    'password_reset', p_me.pin_temp,
    'seconds_left', extract(epoch from
       ((private.today_for(p_me.tz) + 1)::timestamp at time zone p_me.tz) - private.clock())::int,
    'challenge', (select json_build_object('start', start_date, 'end', end_date, 'goal', goal, 'stake', stake, 'currency', currency, 'pot_on', pot_on, 'team', team, 'frozen', frozen_at is not null, 'rest_days', rest_days,
       'pot_open', private.today_for(p_me.tz) < start_date,
       'invite_code', invite_code) from c),
    'players', (select json_agg(json_build_object(
       'id', p.id, 'name', p.name, 'face', (select f.version from private.faces f where f.player_id = p.id), 'tz', case when p.id = p_me.id then p.tz end, 'organizer', p.is_organizer, 'left', p.left_at is not null, 'cheater', p.blocked_at is not null, 'today', p.today,
       'sets', coalesce((select json_agg(json_build_object('id', s.id, 'reps',
                  case when p.id = p_me.id and s.created_at > coalesce(p_me.extras_hidden_at, '-infinity') then s.reps else least(s.reps, c.goal - s.before) end)
                  order by s.created_at, s.id)
                from today_sets s where s.player_id = p.id and (s.before < c.goal or p.id = p_me.id and s.created_at > coalesce(p_me.extras_hidden_at, '-infinity'))), '[]'::json),
       'rank', place.rank, 'pot', p.in_pot, 'paid', p.in_pot and p.paid, 'pot_rank', case when p.in_pot and p.left_at is null and p.blocked_at is null then place.pot_rank end,
       'done', coalesce(stat.done, 0), 'missed', coalesce(stat.missed, 0), 'rests', coalesce(stat.rests, '[]'::json),
       'streak', coalesce(stat.streak, 0), 'total', coalesce(stat.total, 0),
       'days', coalesce(stat.days, '{}'::json)) order by p.created_at)
     from p cross join c join place on place.id = p.id left join stat on stat.id = p.id)
  )
$$;

-- ---------- Functions the app calls ----------
-- A sign-up that already went through, but whose answer got lost on the way back. Null if there is none.
create or replace function private.same_request(p_request uuid, p_pin text) returns json
language plpgsql as $$
declare v private.players;
begin
  select * into v from private.players where request_id = p_request;
  if not found then return null; end if;
  if private.check_pin(v.id, p_pin) <> 'ok' then return private.err('login', 'That username and password don''t match.'); end if;
  if v.left_at is not null then return private.err('left', 'You left this challenge, so you can''t come back to it.'); end if;
  return json_build_object('token', private.new_session(v.id), 'board', private.board(v));
end $$;

drop function if exists private.add_player(private.challenge, text, text, text, boolean);
create or replace function private.add_player(p_challenge private.challenge, p_name text, p_pin text, p_tz text, p_pot boolean, p_request uuid) returns json
language plpgsql as $$
declare v_name text := private.tidy(coalesce(p_name, '')); v_me private.players; v_from text := private.caller();
begin
  if length(v_name) not between 1 and 20 then
    return private.err('name', 'Pick a name with 1 to 20 characters.'); end if;
  if char_length(coalesce(p_pin, '')) < 6 or octet_length(p_pin) > 72 then
    return private.err('pin', 'Use a password with at least 6 characters.'); end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = p_tz) then
    return private.err('tz', 'Your phone''s time zone wasn''t recognized.'); end if;
  if exists (select 1 from private.players where challenge_id = p_challenge.id and lower(name) = lower(v_name) and left_at is not null) then
    return private.err('name', 'A player with this name left the challenge, and nobody can come back after leaving. If that wasn''t you, pick another name.'); end if;
  if exists (select 1 from private.players where challenge_id = p_challenge.id and lower(name) = lower(v_name)) then
    return json_build_object('error', 'taken', 'message', 'That name is already taken. Pick a different username or add an initial.',
      'suggestions', (select coalesce(json_agg(s.name), '[]'::json) from (
        select x.name from unnest(array[v_name || ' 2', 'Iron ' || v_name, v_name || ' 100', 'Coach ' || v_name]) with ordinality x(name, n)
        where char_length(x.name) <= 20 and not exists (select 1 from private.players
          where challenge_id = p_challenge.id and lower(name) = lower(x.name)) order by x.n limit 3) s)); end if;
  if (select count(*) from private.players where challenge_id = p_challenge.id and left_at is null) >= 50 then
    return private.err('full', 'This challenge is full.'); end if;
  if (select count(*) from private.players where made_from = v_from and created_at > now() - interval '1 day') >= 60 then
    return private.err('busy', 'Too many new players from this connection today. Try again tomorrow.'); end if;
  update private.players set made_from = null where made_from is not null and created_at < now() - interval '2 days';
  p_pot := p_pot and p_challenge.pot_on;
  if p_pot and private.today_for(p_tz) >= p_challenge.start_date then
    return private.err('pot', 'The money pot closed when the challenge started. Untick it to join.'); end if;
  insert into private.players (challenge_id, name, pin_hash, tz, in_pot, pot_decided, request_id, made_from, is_organizer)
  values (p_challenge.id, v_name, extensions.crypt(p_pin, extensions.gen_salt('bf', 10)), p_tz, coalesce(p_pot, false), coalesce(p_pot, false), p_request, v_from,
          not exists (select 1 from private.players where challenge_id = p_challenge.id and is_organizer))
  returning * into v_me;
  return json_build_object('token', private.new_session(v_me.id), 'board', private.board(v_me));
end $$;

drop function if exists public.join_challenge(text, text, text, text);
drop function if exists public.join_challenge(text, text, text, text, boolean);
create or replace function public.join_challenge(p_code text, p_name text, p_pin text, p_tz text, p_pot boolean default false, p_request uuid default null) returns json
language plpgsql security definer set search_path = '' as $$
declare v_challenge private.challenge; v_before json;
begin
  select * into v_challenge from private.challenge
   where invite_code = upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g')) for update;  -- one join at a time
  if not found then
    return private.err('code', 'That invite code isn''t right. Check it with your organizer.'); end if;
  v_before := private.same_request(p_request, p_pin);
  if v_before is not null then return v_before; end if;
  if v_challenge.frozen_at is not null then return private.err('frozen', 'This team is frozen, so nobody can join right now.'); end if;
  -- Nobody joins once the last day is over for anyone, or the results would open up again.
  if exists (select 1 from pg_catalog.pg_timezone_names where name = p_tz) and private.today_for(p_tz) > v_challenge.end_date
     or exists (select 1 from private.players where challenge_id = v_challenge.id and private.today_for(tz) > v_challenge.end_date) then
    return private.err('over', 'The challenge has finished.'); end if;
  return private.add_player(v_challenge, p_name, p_pin, p_tz, p_pot, p_request);
end $$;

-- Start a new challenge for a whole calendar month. Whoever starts it is its organizer.
drop function if exists public.create_challenge(date, text, text, text, boolean);
drop function if exists public.create_challenge(date, text, text, text, boolean, int, text);
drop function if exists public.create_challenge(date, text, text, text, boolean, int, text, text);
create or replace function public.create_challenge(p_month date, p_name text, p_pin text, p_tz text, p_pot boolean default false,
  p_stake int default null, p_currency text default null, p_team text default null, p_request uuid default null) returns json
language plpgsql security definer set search_path = '' as $$
declare v_challenge private.challenge; v_start date := private.first_day(p_month); v_today date; v_result json;
  v_team text := private.tidy(p_team);  -- null only from phones still on an older version of the app
  v_from text := private.caller();
begin
  v_result := private.same_request(p_request, p_pin);
  if v_result is not null then return v_result; end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = p_tz) then
    return private.err('tz', 'Your phone''s time zone wasn''t recognized.'); end if;
  v_today := private.today_for(p_tz);
  if v_start is null or v_start < v_today or v_start > v_today + 370 then
    return private.err('month', 'Pick a month that hasn''t started yet.'); end if;
  if char_length(v_team) not between 1 and 30 then
    return private.err('team', 'Pick a team name with 1 to 30 characters.'); end if;
  if p_stake not between 1 and 10000 then
    return private.err('stake', 'Enter an amount from 1 to 10,000.'); end if;
  if p_stake is not null and coalesce(p_currency, '') not in ('PLN','EUR','USD','GBP','CHF','CZK','SEK','NOK','DKK','CAD','AUD') then
    return private.err('currency', 'Pick a currency from the list.'); end if;
  if p_stake is not null and v_start <= v_today then
    return private.err('stake', 'The money pot has to be set up before the challenge starts. Pick a later month, or go without a pot.'); end if;
  -- Anyone can start a challenge, so keep a lid on floods of fake ones.
  if (select count(*) from private.challenge where created_at > now() - interval '1 day') >= (case when v_from is null then 30 else 300 end)
     or (select count(*) from private.challenge where made_from = v_from and created_at > now() - interval '1 day') >= 10
     or (select count(*) from private.challenge) >= 5000 then
    return private.err('busy', 'Too many new challenges right now. Try again tomorrow.'); end if;
  insert into private.challenge (start_date, end_date, goal, invite_code, pot_on, stake, currency, team, made_from)
  values (v_start, (date_trunc('month', v_start) + interval '1 month - 1 day')::date, 100, private.new_code(),
    p_stake is not null, coalesce(p_stake, 100), case when p_stake is null then 'PLN' else p_currency end, v_team, v_from)
  returning * into v_challenge;
  v_result := private.add_player(v_challenge, p_name, p_pin, p_tz, p_pot, p_request);
  if v_result->>'error' is not null then delete from private.challenge where id = v_challenge.id; end if;
  return v_result;
end $$;

-- The code is only needed when the same name exists in more than one challenge.
drop function if exists public.sign_in(text, text);
create or replace function public.sign_in(p_name text, p_pin text, p_code text default null) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players; v_ids uuid[]; v_code text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g')); v_check text;
begin
  -- Someone who left only counts if nobody still playing has that name.
  select coalesce(array_agg(p.id) filter (where p.left_at is null), array_agg(p.id)) into v_ids from private.players p join private.challenge c on c.id = p.challenge_id
   where lower(p.name) = lower(private.tidy(coalesce(p_name, '')))
     and (v_code = '' or c.invite_code = v_code);
  if v_ids is null then
    perform extensions.crypt(coalesce(p_pin, ''), extensions.gen_salt('bf', 10));  -- takes as long as checking a real password
    return private.err('login', 'That username and password don''t match.'); end if;
  if cardinality(v_ids) > 1 then
    return private.err('which', 'That name is used in more than one challenge. Add your invite code.'); end if;
  v_check := private.check_pin(v_ids[1], p_pin);
  if v_check = 'locked' then return private.err('locked', 'Too many wrong tries. Wait 15 minutes, or ask your organizer to reset your password.'); end if;
  if v_check <> 'ok' then return private.err('login', 'That username and password don''t match.'); end if;
  select * into v_me from private.players where id = v_ids[1];
  if v_me.left_at is not null then return private.err('left', 'You left this challenge, so you can''t come back to it.'); end if;
  return json_build_object('token', private.new_session(v_me.id), 'board', private.board(v_me));
end $$;

create or replace function public.sign_out(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
begin
  delete from private.push_phones where session_hash = private.hash_token(p_token);
  delete from private.sessions where token_hash = private.hash_token(p_token);
  return json_build_object('ok', true);
end $$;

-- The app makes up p_id, so a retry after a dropped connection can't count twice.
create or replace function public.log_set(p_token text, p_id uuid, p_reps int) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token); v_day date; v_start date; v_gap numeric;
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if private.frozen(v_me.challenge_id) then return private.err('frozen', 'This team is frozen. Nothing can be changed right now.'); end if;
  if p_id is null or p_reps is null or p_reps not between 1 and 100 then
    return private.err('reps', 'Enter a number from 1 to 100.'); end if;
  select * into v_me from private.players where id = v_me.id for update;   -- one set at a time
  if v_me.blocked_at is not null then
    return private.err('blocked', 'You''re blocked for cheating, so you can''t log or change anything.'); end if;
  v_day := private.today_for(v_me.tz);
  if v_day > (select end_date from private.challenge where id = v_me.challenge_id) then
    return private.err('over', 'The challenge has finished.'); end if;
  if (select count(*) from private.sets where player_id = v_me.id and day = v_day) >= 200
     and not exists (select 1 from private.sets where id = p_id) then
    return private.err('reps', 'You can log up to 200 sets a day.'); end if;
  -- Nobody does a push-up in under 0.75 seconds, so a set logged sooner than that after the last one can't be real.
  -- A refused set isn't stored. During the challenge it's a strike (one a minute at most), and the third one blocks the player.
  select extract(epoch from clock_timestamp() - max(created_at)) into v_gap from private.sets where player_id = v_me.id and not by_organizer;
  if v_gap < p_reps * 0.75 and not exists (select 1 from private.sets where id = p_id) then
    select start_date into v_start from private.challenge where id = v_me.challenge_id;
    if v_day >= v_start and coalesce(v_me.strike_at < clock_timestamp() - interval '1 minute', true) then
      update private.players set strikes = strikes + 1, strike_at = clock_timestamp(),
        blocked_at = case when strikes >= 2 then clock_timestamp() end where id = v_me.id returning * into v_me; end if;
    if v_me.blocked_at is not null then return private.err('blocked', 'You''ve been blocked for cheating.'); end if;
    return json_build_object('error', 'cheat', 'message', 'No cheating! If you cheat, you will be banned.',
      'seconds', greatest(1, floor(v_gap))::int, 'strikes', case when v_day >= v_start then v_me.strikes end);
  end if;
  -- At most 100 in 10 minutes, but only once today's goal is done: nobody who logs late should miss their 100.
  if (select coalesce(sum(reps), 0) >= (select goal from private.challenge where id = v_me.challenge_id)
         and coalesce(sum(reps) filter (where created_at > clock_timestamp() - interval '10 minutes' and not by_organizer), 0) + p_reps > 100
        from private.sets where player_id = v_me.id and day = v_day)
     and not exists (select 1 from private.sets where id = p_id) then
    return private.err('wait', 'That''s more than 100 in 10 minutes. Your 100 for today is safe. Add extras a little later.'); end if;
  insert into private.sets (id, player_id, day, reps) values (p_id, v_me.id, v_day, p_reps)
  on conflict (id) do nothing;
  -- Reaching the goal after all gives the rest day back.
  if (select sum(reps) from private.sets where player_id = v_me.id and day = v_day)
     >= (select goal from private.challenge where id = v_me.challenge_id) then
    delete from private.rests where player_id = v_me.id and day = v_day; end if;
  return private.board(v_me);
end $$;

-- When each set was logged, day by day, for anyone in the same challenge. Only the first 100 a day, so extras stay private.
create or replace function public.get_sets(p_token text, p_player uuid) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token); v_p private.players; v_ch private.challenge; v_today date;
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  select * into v_p from private.players where id = p_player and challenge_id = v_me.challenge_id;
  if v_p.id is null then return private.err('player', 'That player is no longer in the challenge.'); end if;
  select * into v_ch from private.challenge where id = v_me.challenge_id;
  v_today := least(private.today_for(v_p.tz), (v_p.left_at at time zone v_p.tz)::date);
  return json_build_object('days', (
    select json_agg(json_build_object('day', g.day,
      'rested', exists (select 1 from private.rests r where r.player_id = v_p.id and r.day = g.day),
      'sets', coalesce((
        select json_agg(json_build_object('reps', least(x.reps, v_ch.goal - x.before), 'by_organizer', x.by_organizer,
          'at', case when not x.by_organizer then to_char(x.created_at at time zone v_p.tz, 'HH24:MI') end) order by x.created_at, x.id)
        from (select s.*, sum(s.reps) over (order by s.created_at, s.id) - s.reps as before
              from private.sets s where s.player_id = v_p.id and s.day = g.day) x
        where x.before < v_ch.goal), '[]'::json)) order by g.day desc)
    -- before the start there is only today's practice
    from (select t::date as day from generate_series(least(v_ch.start_date, v_today), least(v_today, v_ch.end_date), interval '1 day') t
          where t::date >= v_ch.start_date or t::date = v_today) g));
end $$;

create or replace function public.undo_set(p_token text, p_id uuid) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if private.frozen(v_me.challenge_id) then return private.err('frozen', 'This team is frozen. Nothing can be changed right now.'); end if;
  if v_me.blocked_at is not null then
    return private.err('blocked', 'You''re blocked for cheating, so you can''t log or change anything.'); end if;
  delete from private.sets where id = p_id and player_id = v_me.id and day = private.today_for(v_me.tz)
    and day <= (select end_date from private.challenge where id = v_me.challenge_id)
    and created_at > coalesce(v_me.extras_hidden_at, '-infinity');
  if not found then return private.err('undo', 'That set can''t be undone any more.'); end if;
  return private.board(v_me);
end $$;

-- Answer the money pot offer. It comes once, right after signing up, and the answer is final.
create or replace function public.set_pot(p_token text, p_in boolean) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if private.frozen(v_me.challenge_id) then return private.err('frozen', 'This team is frozen. Nothing can be changed right now.'); end if;
  select * into v_me from private.players where id = v_me.id for update;  -- two phones can't both answer
  if v_me.in_pot and not coalesce(p_in, false) then
    return private.err('pot', 'Joining the pot is final. Only the organizer can take you out.'); end if;
  if v_me.pot_decided and coalesce(p_in, false) and not v_me.in_pot then
    return private.err('pot', 'The pot was a one-time offer, and you passed on it.'); end if;
  if v_me.pot_decided then return private.board(v_me); end if;  -- the same answer again, after a dropped connection
  if not (select pot_on from private.challenge where id = v_me.challenge_id) then
    return private.err('pot', 'This challenge has no money pot.'); end if;
  if private.today_for(v_me.tz) >= (select start_date from private.challenge where id = v_me.challenge_id) then
    return private.err('pot', 'The money pot closed when the challenge started.'); end if;
  update private.players set in_pot = coalesce(p_in, false), pot_decided = true where id = v_me.id;
  return private.board(v_me);
end $$;

-- Take or cancel a rest day. Only for today, and only during the challenge.
create or replace function public.set_rest(p_token text, p_on boolean) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token); v_ch private.challenge; v_day date;
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if private.frozen(v_me.challenge_id) then return private.err('frozen', 'This team is frozen. Nothing can be changed right now.'); end if;
  if v_me.blocked_at is not null then
    return private.err('blocked', 'You''re blocked for cheating, so you can''t log or change anything.'); end if;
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
    if (select count(*) from private.rests r where r.player_id = v_me.id and v_ch.goal >
        (select coalesce(sum(s.reps), 0) from private.sets s where s.player_id = r.player_id and s.day = r.day)) >= v_ch.rest_days then
      return private.err('rest', 'You''ve used all your rest days this month.'); end if;
    insert into private.rests (player_id, day) values (v_me.id, v_day);
  end if;
  return private.board(v_me);
end $$;

-- Players can change their own name and password.
create or replace function public.change_name(p_token text, p_name text) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token); v_name text := private.tidy(coalesce(p_name, ''));
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if private.frozen(v_me.challenge_id) then return private.err('frozen', 'This team is frozen. Nothing can be changed right now.'); end if;
  if length(v_name) not between 1 and 20 then
    return private.err('name', 'Pick a name with 1 to 20 characters.'); end if;
  perform 1 from private.challenge where id = v_me.challenge_id for update;  -- one name change at a time
  if exists (select 1 from private.players where challenge_id = v_me.challenge_id and lower(name) = lower(v_name) and id <> v_me.id) then
    return private.err('used', 'Someone in this challenge already has that name.'); end if;
  update private.players set name = v_name where id = v_me.id;
  return private.board(v_me);
end $$;

-- Needs the current password, and wrong tries count towards the same lock as signing in.
create or replace function public.change_password(p_token text, p_old text, p_new text) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token); v_check text;
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if char_length(coalesce(p_new, '')) < 6 or octet_length(p_new) > 72 then
    return private.err('pin', 'Use a password with at least 6 characters.'); end if;
  v_check := private.check_pin(v_me.id, p_old);
  if v_check = 'locked' then return private.err('locked', 'Too many wrong tries. Wait 15 minutes, or ask your organizer to reset your password.'); end if;
  if v_check <> 'ok' then return private.err('old', 'Your current password isn''t right.'); end if;
  update private.players set pin_hash = extensions.crypt(p_new, extensions.gen_salt('bf', 10)), pin_temp = false
   where id = v_me.id;
  delete from private.sessions where player_id = v_me.id and token_hash <> private.hash_token(p_token);
  delete from private.push_phones where player_id = v_me.id and session_hash is distinct from private.hash_token(p_token);
  return private.board(private.whoami(p_token));
end $$;

-- Leaving is final. The name, days and pot entry stay, so the others can see it; everything that signs the player in goes.
create or replace function public.leave_challenge(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token); v_ch private.challenge;
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  select * into v_ch from private.challenge where id = v_me.challenge_id for update;
  if v_ch.frozen_at is not null then return private.err('frozen', 'This team is frozen. Nothing can be changed right now.'); end if;
  if private.today_for(v_me.tz) > v_ch.end_date then return private.err('over', 'The challenge has finished.'); end if;
  if (select is_organizer from private.players where id = v_me.id)
     and exists (select 1 from private.players where challenge_id = v_ch.id and id <> v_me.id and left_at is null) then
    return private.err('organizer', 'Make someone else the organizer before you leave.'); end if;
  update private.players set left_at = private.clock(), is_organizer = false where id = v_me.id;
  delete from private.faces where player_id = v_me.id;
  delete from private.push_phones where player_id = v_me.id;
  delete from private.sessions where player_id = v_me.id;
  return json_build_object('ok', true);
end $$;

-- ---------- Profile photos ----------
-- Small square JPEGs, seen only by players in the same challenge. The home screen data carries
-- just a version, so the app downloads a photo once and again only when it changes.

create or replace function public.set_face(p_token text, p_image text) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token); v_image bytea;
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if private.frozen(v_me.challenge_id) then return private.err('frozen', 'This team is frozen. Nothing can be changed right now.'); end if;
  if p_image is null then
    delete from private.faces where player_id = v_me.id;
    return private.board(v_me);
  end if;
  begin v_image := decode(case when length(p_image) <= 140000 then p_image end, 'base64');
  exception when others then v_image := null; end;
  if v_image is null or substr(v_image, 1, 3) <> '\xffd8ff'::bytea then  -- JPEG only, up to about 100 KB
    return private.err('face', 'That photo couldn''t be saved. Try another one.'); end if;
  insert into private.faces (player_id, image, version) values (v_me.id, v_image, left(md5(v_image), 10))
  on conflict (player_id) do update set image = excluded.image, version = excluded.version;
  return private.board(v_me);
end $$;

create or replace function public.get_faces(p_token text, p_players uuid[]) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  return json_build_object('faces', (select coalesce(json_agg(json_build_object('id', f.player_id, 'version', f.version,
      'image', translate(encode(f.image, 'base64'), E'\n', ''))), '[]'::json)
    from private.faces f join private.players p on p.id = f.player_id
    where p.challenge_id = v_me.challenge_id and p.id = any(p_players)));
end $$;

create or replace function public.organizer_remove_face(p_token text, p_player uuid) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if not v_me.is_organizer then return private.err('organizer', 'Only the organizer can do that.'); end if;
  delete from private.faces f using private.players p
   where f.player_id = p_player and p.id = f.player_id and p.challenge_id = v_me.challenge_id;
  return private.board(v_me);
end $$;

-- ---------- Organizer only ----------
create or replace function public.organizer_set_day(p_token text, p_player uuid, p_day date, p_total int) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token); v_tz text; v_ch private.challenge;
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if private.frozen(v_me.challenge_id) then return private.err('frozen', 'This team is frozen. Nothing can be changed right now.'); end if;
  if not v_me.is_organizer then return private.err('organizer', 'Only the organizer can do that.'); end if;
  if private.finished(v_me.challenge_id) then
    return private.err('final', 'The results are final, so this can''t be changed any more.'); end if;
  select tz into v_tz from private.players where id = p_player and challenge_id = v_me.challenge_id and left_at is null;
  if v_tz is null then return private.err('player', 'That player is no longer in the challenge.'); end if;
  if p_player = v_me.id and v_me.blocked_at is not null then
    return private.err('blocked', 'You''re blocked for cheating, so you can''t log or change anything.'); end if;
  if p_total is null or p_total not between 0 and 5000 then
    return private.err('reps', 'Enter a total from 0 to 5000.'); end if;
  if p_day is null or p_day > private.today_for(v_tz)
     or not exists (select 1 from private.challenge where id = v_me.challenge_id and p_day between start_date and end_date) then
    return private.err('day', 'Pick a challenge day that has already started.'); end if;
  delete from private.sets where player_id = p_player and day = p_day;
  if p_total > 0 then
    insert into private.sets (id, player_id, day, reps, by_organizer) values (gen_random_uuid(), p_player, p_day, p_total, true);
  end if;
  -- A rest day stays on record and counts again if the total drops below the goal, unless the player has used them all since.
  select * into v_ch from private.challenge where id = v_me.challenge_id;
  if p_total < v_ch.goal and (select count(*) from private.rests r where r.player_id = p_player and v_ch.goal >
      (select coalesce(sum(s.reps), 0) from private.sets s where s.player_id = r.player_id and s.day = r.day)) > v_ch.rest_days then
    delete from private.rests where player_id = p_player and day = p_day; end if;
  return private.board(v_me);
end $$;

create or replace function public.organizer_reset_pin(p_token text, p_player uuid, p_pin text) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if not v_me.is_organizer then return private.err('organizer', 'Only the organizer can do that.'); end if;
  if p_player = v_me.id then return private.err('pin', 'Change your own password in your account menu.'); end if;
  if char_length(coalesce(p_pin, '')) < 6 or octet_length(p_pin) > 72 then
    return private.err('pin', 'Use a password with at least 6 characters.'); end if;
  update private.players set pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf', 10)),
    failed = 0, locked_until = null, pin_temp = true, extras_hidden_at = clock_timestamp() where id = p_player and challenge_id = v_me.challenge_id and left_at is null;
  if not found then return private.err('player', 'That player is no longer in the challenge.'); end if;
  delete from private.login_tries where player_id = p_player;
  delete from private.sessions where player_id = p_player;
  delete from private.push_phones where player_id = p_player;
  return private.board(v_me);
end $$;

create or replace function public.organizer_remove_player(p_token text, p_player uuid) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if private.frozen(v_me.challenge_id) then return private.err('frozen', 'This team is frozen. Nothing can be changed right now.'); end if;
  if not v_me.is_organizer then return private.err('organizer', 'Only the organizer can do that.'); end if;
  if private.finished(v_me.challenge_id) then
    return private.err('final', 'The results are final, so this can''t be changed any more.'); end if;
  perform 1 from private.challenge where id = v_me.challenge_id for update;
  if p_player = v_me.id then return private.err('player', 'You can''t remove yourself.'); end if;
  delete from private.players where id = p_player and challenge_id = v_me.challenge_id and not is_organizer;
  return private.board(v_me);
end $$;

create or replace function public.organizer_update_player(p_token text, p_player uuid, p_name text default null, p_paid boolean default null) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token); v_name text := private.tidy(p_name);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if private.frozen(v_me.challenge_id) then return private.err('frozen', 'This team is frozen. Nothing can be changed right now.'); end if;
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
  if private.frozen(v_me.challenge_id) then return private.err('frozen', 'This team is frozen. Nothing can be changed right now.'); end if;
  if not v_me.is_organizer then return private.err('organizer', 'Only the organizer can do that.'); end if;
  perform 1 from private.challenge where id = v_me.challenge_id for update;
  if p_player = v_me.id or not exists (select 1 from private.players where id = p_player and challenge_id = v_me.challenge_id and left_at is null) then
    return private.err('player', 'That player is no longer in the challenge.'); end if;
  update private.players set is_organizer = false where id = v_me.id;
  update private.players set is_organizer = true where id = p_player;
  return private.board(private.whoami(p_token));
end $$;

-- The only way out of the pot. The organizer can't use it on themselves.
-- Turns the money pot off for the whole team, until the first player's challenge starts. It can't be turned back on.
create or replace function public.organizer_close_pot(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if private.frozen(v_me.challenge_id) then return private.err('frozen', 'This team is frozen. Nothing can be changed right now.'); end if;
  if not v_me.is_organizer then return private.err('organizer', 'Only the organizer can do that.'); end if;
  if exists (select 1 from private.players p join private.challenge c on c.id = p.challenge_id
             where c.id = v_me.challenge_id and p.left_at is null and private.today_for(p.tz) >= c.start_date) then
    return private.err('pot', 'The challenge has started, so the money pot can''t be turned off any more.'); end if;
  perform 1 from private.players where challenge_id = v_me.challenge_id order by id for update;   -- nobody joins the pot meanwhile
  update private.challenge set pot_on = false where id = v_me.challenge_id;
  update private.players set in_pot = false, paid = false where challenge_id = v_me.challenge_id;
  return private.board(private.whoami(p_token));
end $$;

-- The organizer can forgive a blocked player, but not themselves.
create or replace function public.organizer_unblock(p_token text, p_player uuid) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if private.frozen(v_me.challenge_id) then return private.err('frozen', 'This team is frozen. Nothing can be changed right now.'); end if;
  if not v_me.is_organizer then return private.err('organizer', 'Only the organizer can do that.'); end if;
  if private.finished(v_me.challenge_id) then
    return private.err('final', 'The results are final, so this can''t be changed any more.'); end if;
  if p_player = v_me.id then return private.err('blocked', 'You can''t unblock yourself.'); end if;
  update private.players set strikes = 0, strike_at = null, blocked_at = null where id = p_player and challenge_id = v_me.challenge_id;
  if not found then return private.err('player', 'That player is no longer in the challenge.'); end if;
  return private.board(v_me);
end $$;

create or replace function public.organizer_remove_from_pot(p_token text, p_player uuid) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if private.frozen(v_me.challenge_id) then return private.err('frozen', 'This team is frozen. Nothing can be changed right now.'); end if;
  if not v_me.is_organizer then return private.err('organizer', 'Only the organizer can do that.'); end if;
  if private.finished(v_me.challenge_id) then
    return private.err('final', 'The results are final, so this can''t be changed any more.'); end if;
  if p_player = v_me.id then
    return private.err('pot', 'Joining the pot is final for the organizer too.'); end if;
  update private.players set in_pot = false, paid = false where id = p_player and challenge_id = v_me.challenge_id;
  if not found then return private.err('player', 'That player is no longer in the challenge.'); end if;
  return private.board(v_me);
end $$;

-- Name the team, or rename it.
create or replace function public.organizer_set_team(p_token text, p_team text) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token); v_team text := private.tidy(coalesce(p_team, ''));
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if private.frozen(v_me.challenge_id) then return private.err('frozen', 'This team is frozen. Nothing can be changed right now.'); end if;
  if not v_me.is_organizer then return private.err('organizer', 'Only the organizer can do that.'); end if;
  if char_length(v_team) not between 1 and 30 then
    return private.err('team', 'Pick a team name with 1 to 30 characters.'); end if;
  update private.challenge set team = v_team where id = v_me.challenge_id;
  return private.board(v_me);
end $$;

-- A new code stops the old one from working. Players who already joined are not affected.
create or replace function public.organizer_new_code(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if private.frozen(v_me.challenge_id) then return private.err('frozen', 'This team is frozen. Nothing can be changed right now.'); end if;
  if not v_me.is_organizer then return private.err('organizer', 'Only the organizer can do that.'); end if;
  update private.challenge set invite_code = private.new_code() where id = v_me.challenge_id;
  return private.board(v_me);
end $$;

-- ---------- Reminders ----------
-- Each phone that turned reminders on has one row. Every 5 minutes the database looks for
-- phones where it's 6 a.m. (everyone) or 8 p.m. (only players who aren't done) and wakes the
-- sender in database/send-reminders, which delivers the notifications. The same phones hear about
-- replies and comments on the Wall (private.wall_due, further down).
create table if not exists private.push_config (
  id int primary key default 1 check (id = 1),
  sender_url text,          -- https://<project>.supabase.co/functions/v1/send-reminders
  secret text not null,     -- only the database and the sender know it
  public_key text,          -- the sender makes this pair the first time it runs
  private_key text
);
create table if not exists private.push_phones (
  endpoint text primary key,
  player_id uuid not null references private.players on delete cascade,
  p256dh text not null,
  auth text not null,
  lang text not null default 'en',
  morning boolean not null default true,
  evening boolean not null default true,
  morning_sent date,
  evening_sent date,
  welcomed boolean not null default false,
  created_at timestamptz not null default now()
);
alter table private.push_phones add column if not exists session_hash text;  -- which sign-in turned it on
alter table private.push_phones add column if not exists replies boolean not null default true;
alter table private.push_phones add column if not exists wall_sent timestamptz not null default now();  -- it heard about everything on the Wall up to here
alter table private.push_phones add column if not exists wall_before timestamptz;                       -- and this is where it was before that, for a retry
create index if not exists push_phones_player on private.push_phones (player_id);
alter table private.push_config enable row level security;
alter table private.push_phones enable row level security;
insert into private.push_config (id, secret) values (1, encode(extensions.gen_random_bytes(32), 'hex')) on conflict (id) do nothing;

-- Everything that should go out right now. Reminders have a two-hour window, so a short outage only delays them.
create or replace function private.reminders_due() returns table (endpoint text, kind text, today date, item json)
language sql stable as $$
  with x as (
    select ph.*, l.at::date as today, l.at::time as clock, c.start_date, c.end_date, c.goal,
      coalesce((select sum(s.reps) from private.sets s where s.player_id = ph.player_id and s.day = l.at::date), 0)::int as total,
      exists (select 1 from private.rests r where r.player_id = ph.player_id and r.day = l.at::date) as resting
    from private.push_phones ph join private.players p on p.id = ph.player_id and p.blocked_at is null
    join private.challenge c on c.id = p.challenge_id and c.frozen_at is null
    cross join lateral (select private.clock() at time zone p.tz as at) l
  ), k as (
    select x.*, case
      when not welcomed and created_at > private.clock() - interval '10 minutes' then 'welcome'
      when today not between start_date and end_date or total >= goal or resting then null
      when morning and clock >= '06:00' and clock < '08:00' and morning_sent is distinct from today then 'morning'
      when evening and clock >= '20:00' and clock < '22:00' and evening_sent is distinct from today then 'evening'
    end as kind from x
  )
  select k.endpoint, k.kind, k.today, json_build_object('endpoint', k.endpoint, 'p256dh', k.p256dh, 'auth', k.auth, 'lang', k.lang,
    'kind', k.kind, 'day', k.today - k.start_date + 1, 'length', k.end_date - k.start_date + 1, 'left', k.goal - k.total)
  from k where k.kind is not null
$$;

create or replace function private.send_reminders() returns void
language plpgsql as $$
declare v private.push_config;
begin
  select * into v from private.push_config where id = 1;
  if v.sender_url is null or not (exists (select 1 from private.reminders_due()) or exists (select 1 from private.wall_due()) or exists (select 1 from private.pin_due())) then return; end if;
  perform net.http_post(url := v.sender_url, body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-reminder-secret', v.secret), timeout_milliseconds := 30000);
end $$;

-- What this phone has turned on, and the public key it needs to turn reminders on.
create or replace function public.get_reminders(p_token text, p_endpoint text default null, p_lang text default null) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token); v private.push_phones;
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  update private.push_phones set lang = case when p_lang = 'pl' then 'pl' else 'en' end, session_hash = private.hash_token(p_token)
   where endpoint = p_endpoint and player_id = v_me.id returning * into v;
  return json_build_object('key', (select public_key from private.push_config where id = 1),
    'morning', coalesce(v.morning, false), 'evening', coalesce(v.evening, false), 'replies', coalesce(v.replies, false));
end $$;

drop function if exists public.set_reminders(text, text, text, text, boolean, boolean, text);
create or replace function public.set_reminders(p_token text, p_endpoint text, p_p256dh text, p_auth text,
  p_morning boolean, p_evening boolean, p_lang text default 'en', p_replies boolean default null) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token); v_now timestamp; v_lang text := case when p_lang = 'pl' then 'pl' else 'en' end;
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if not coalesce(p_morning, false) and not coalesce(p_evening, false) and not coalesce(p_replies, false) then
    delete from private.push_phones where endpoint = p_endpoint and player_id = v_me.id;
    return public.get_reminders(p_token, p_endpoint, p_lang);
  end if;
  -- Only the real notification services of Google, Apple, Mozilla and Microsoft.
  if coalesce(p_endpoint, '') !~ '^https://(fcm\.googleapis\.com|jmt17\.google\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)/[!-~]+$'
     or length(p_endpoint) > 1000 or coalesce(p_p256dh, '') !~ '^[A-Za-z0-9_-]{87}$' or coalesce(p_auth, '') !~ '^[A-Za-z0-9_-]{22}$' then
    return private.err('push', 'This phone couldn''t turn on reminders.'); end if;
  v_now := private.clock() at time zone v_me.tz;
  -- The phone may have belonged to another player who signed out.
  delete from private.push_phones where endpoint = p_endpoint and player_id <> v_me.id;
  insert into private.push_phones as ph (endpoint, player_id, p256dh, auth, lang, morning, evening, replies, morning_sent, evening_sent, created_at)
  values (p_endpoint, v_me.id, p_p256dh, p_auth, v_lang, coalesce(p_morning, false), coalesce(p_evening, false), coalesce(p_replies, true),
    case when v_now::time >= '06:00' then v_now::date end, case when v_now::time >= '20:00' then v_now::date end, private.clock())
  on conflict (endpoint) do update set p256dh = excluded.p256dh, auth = excluded.auth, lang = excluded.lang,
    morning = excluded.morning, evening = excluded.evening, replies = coalesce(p_replies, ph.replies),
    wall_sent = case when p_replies and not ph.replies then clock_timestamp() else ph.wall_sent end,
    -- Turning one on after its time starts tomorrow.
    morning_sent = case when excluded.morning and not ph.morning then coalesce(excluded.morning_sent, ph.morning_sent) else ph.morning_sent end,
    evening_sent = case when excluded.evening and not ph.evening then coalesce(excluded.evening_sent, ph.evening_sent) else ph.evening_sent end;
  delete from private.push_phones where player_id = v_me.id and endpoint in (
    select endpoint from private.push_phones where player_id = v_me.id order by created_at desc, endpoint offset 5);
  begin perform private.send_reminders(); exception when others then null; end;  -- the first one says "Reminders are on"
  return public.get_reminders(p_token, p_endpoint, p_lang);
end $$;

-- Only for the sender. Marks what it hands out, so nobody is reminded twice.
create or replace function public.reminders_take(p_secret text) returns json
language plpgsql security definer set search_path = '' as $$
declare v private.push_config; v_items json; v_wall json; v_pin json;
begin
  select * into v from private.push_config where id = 1 for update;  -- one sender at a time
  if p_secret is distinct from v.secret then return private.err('secret', 'Not allowed.'); end if;
  if v.private_key is null then return json_build_object('needs_keys', true); end if;
  with due as materialized (select * from private.reminders_due()),
  mark as (update private.push_phones ph set
      welcomed = ph.welcomed or due.kind = 'welcome',
      morning_sent = case when due.kind = 'morning' then due.today else ph.morning_sent end,
      evening_sent = case when due.kind = 'evening' then due.today else ph.evening_sent end
    from due where due.endpoint = ph.endpoint returning ph.endpoint)
  select coalesce(json_agg(due.item), '[]'::json) into v_items from due join mark using (endpoint);
  with due as materialized (select * from private.wall_due()),
  mark as (update private.push_phones ph set wall_before = ph.wall_sent, wall_sent = due.upto
    from due where due.endpoint = ph.endpoint returning ph.endpoint)
  select coalesce(json_agg(due.item), '[]'::json) into v_wall from due join mark using (endpoint);
  with due as materialized (select * from private.pin_due()),
  mark as (update private.push_phones ph set pin_before = ph.pin_sent, pin_sent = due.upto
    from due where due.endpoint = ph.endpoint returning ph.endpoint)
  select coalesce(json_agg(due.item), '[]'::json) into v_pin from due join mark using (endpoint);
  return json_build_object('public_key', v.public_key, 'private_key', v.private_key, 'items', (v_items::jsonb || v_wall::jsonb || v_pin::jsonb)::json);
end $$;

create or replace function public.reminders_keys(p_secret text, p_public text, p_private text) returns json
language plpgsql security definer set search_path = '' as $$
begin
  update private.push_config set public_key = p_public, private_key = p_private
   where id = 1 and secret = p_secret and private_key is null;
  return json_build_object('ok', found);
end $$;

-- 'gone' phones turned notifications off or deleted the app. 'retry' ones go out again in 5 minutes.
create or replace function public.reminders_report(p_secret text, p_gone text[], p_retry json) returns json
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from private.push_config where secret = p_secret) then return private.err('secret', 'Not allowed.'); end if;
  delete from private.push_phones where endpoint = any(p_gone);
  update private.push_phones ph set
    welcomed = ph.welcomed and r.kind <> 'welcome',
    morning_sent = case when r.kind = 'morning' then null else ph.morning_sent end,
    evening_sent = case when r.kind = 'evening' then null else ph.evening_sent end
  from json_to_recordset(p_retry) as r(endpoint text, kind text) where r.endpoint = ph.endpoint and r.kind not in ('wall', 'pin');
  update private.push_phones ph set wall_sent = coalesce(ph.wall_before, ph.wall_sent)
  from json_to_recordset(p_retry) as r(endpoint text, kind text) where r.endpoint = ph.endpoint and r.kind = 'wall';
  update private.push_phones ph set pin_sent = coalesce(ph.pin_before, ph.pin_sent)
  from json_to_recordset(p_retry) as r(endpoint text, kind text) where r.endpoint = ph.endpoint and r.kind = 'pin';
  return json_build_object('ok', true);
end $$;

revoke all on function public.reminders_take(text), public.reminders_keys(text, text, text), public.reminders_report(text, text[], json)
  from public, anon, authenticated;
grant execute on function public.reminders_take(text), public.reminders_keys(text, text, text), public.reminders_report(text, text[], json) to service_role;

-- The clock that checks every 5 minutes.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_net with schema extensions;
    create extension if not exists pg_cron;
    perform cron.schedule('reminders', '*/5 * * * *', 'select private.send_reminders()');
  end if;
end $$;

-- ---------- Owner page (owner/) ----------
-- For the app's creator only. Shows how many people each team has: no player names except the organizer's, and no push-ups or extras.
create table if not exists private.owner (
  id int primary key default 1 check (id = 1),
  pin_hash text,
  setup_hash text,             -- one-time setup code, scrambled
  setup_until timestamptz
);
create table if not exists private.owner_sessions (
  token_hash text primary key,
  expires_at timestamptz not null
);
create table if not exists private.owner_tries (
  address text primary key,
  failed int not null default 1,
  locked_until timestamptz,
  tried_at timestamptz not null
);
alter table private.owner enable row level security;
alter table private.owner_sessions enable row level security;
alter table private.owner_tries enable row level security;

-- True if this connection has had 5 wrong tries and has to wait.
create or replace function private.owner_locked() returns boolean
language sql stable as $$
  select exists (select 1 from private.owner_tries where address = coalesce(private.caller(), '') and locked_until > private.clock())
$$;

create or replace function private.owner_wrong() returns void
language sql as $$
  insert into private.owner_tries as o (address, tried_at) values (coalesce(private.caller(), ''), private.clock())
  on conflict (address) do update set tried_at = private.clock(),
    failed = case when o.failed >= 4 then 0 else o.failed + 1 end,
    locked_until = case when o.failed >= 4 then private.clock() + interval '15 minutes' end;
  delete from private.owner_tries where tried_at < private.clock() - interval '1 day';
$$;

create or replace function private.owner_session() returns json
language plpgsql as $$
declare v_token text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  delete from private.owner_sessions where expires_at < private.clock();
  delete from private.owner_tries where address = coalesce(private.caller(), '');
  insert into private.owner_sessions (token_hash, expires_at) values (private.hash_token(v_token), private.clock() + interval '30 days');
  return json_build_object('token', v_token);
end $$;

-- Sets the owner's password. Needs the setup code, which works once.
create or replace function public.owner_setup(p_code text, p_pin text) returns json
language plpgsql security definer set search_path = '' as $$
declare v private.owner;
begin
  if private.owner_locked() then return private.err('locked', 'Too many wrong tries. Wait 15 minutes.'); end if;
  select * into v from private.owner where id = 1 for update;
  if v.setup_hash is null or v.setup_until < private.clock() or v.setup_hash <> private.hash_token(p_code) then
    perform private.owner_wrong();
    return private.err('code', 'This setup link has expired or was already used.');
  end if;
  if char_length(coalesce(p_pin, '')) < 10 or octet_length(p_pin) > 72 then
    return private.err('pin', 'Use a password with at least 10 characters.'); end if;
  update private.owner set pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf', 11)), setup_hash = null, setup_until = null where id = 1;
  delete from private.owner_sessions where token_hash is not null;  -- all of them; Supabase refuses a delete without a where
  return private.owner_session();
end $$;

create or replace function public.owner_sign_in(p_pin text) returns json
language plpgsql security definer set search_path = '' as $$
declare v_hash text;
begin
  if private.owner_locked() then return private.err('locked', 'Too many wrong tries. Wait 15 minutes.'); end if;
  select pin_hash into v_hash from private.owner where id = 1 for update;
  if v_hash is null or v_hash <> extensions.crypt(coalesce(p_pin, ''), v_hash) then
    perform private.owner_wrong();
    return private.err('pin', 'That password isn''t right.');
  end if;
  return private.owner_session();
end $$;

create or replace function public.owner_sign_out(p_owner text) returns json
language plpgsql security definer set search_path = '' as $$
begin
  delete from private.owner_sessions where token_hash = private.hash_token(p_owner);
  return json_build_object('ok', true);
end $$;

create or replace function private.owner_ok(p_owner text) returns boolean
language sql stable as $$ select exists (select 1 from private.owner_sessions where token_hash = private.hash_token(p_owner) and expires_at > private.clock()) $$;

-- Every team with its organizer and number of players. "active" means they logged a set in the last 7 days.
create or replace function public.owner_teams(p_owner text) returns json
language plpgsql security definer set search_path = '' as $$
begin
  if not private.owner_ok(p_owner) then return private.err('owner', 'Please sign in again.'); end if;
  return json_build_object(
    'teams', (select count(*) from private.challenge),
    'players', (select count(*) from private.players where left_at is null),
    'active', (select count(distinct player_id) from private.sets where created_at > now() - interval '7 days'),
    'list', (select coalesce(json_agg(x order by x.start desc, x.players desc, x.id), '[]') from (
      select c.id, c.team, c.start_date as start, c.end_date as "end", c.created_at as created, c.frozen_at is not null as frozen,
        (select p.name from private.players p where p.challenge_id = c.id and p.is_organizer) as organizer,
        (select count(*) from private.players p where p.challenge_id = c.id and p.left_at is null) as players,
        (select count(*) from private.players p where p.challenge_id = c.id and exists (
          select 1 from private.sets s where s.player_id = p.id and s.created_at > now() - interval '7 days')) as active
      from private.challenge c order by c.id desc limit 1000) x));
end $$;

-- A frozen team can still be looked at, but nobody can join, log or change anything, and it gets no reminders.
create or replace function public.owner_freeze_team(p_owner text, p_team int, p_on boolean) returns json
language plpgsql security definer set search_path = '' as $$
begin
  if not private.owner_ok(p_owner) then return private.err('owner', 'Please sign in again.'); end if;
  update private.challenge set frozen_at = case when p_on then coalesce(frozen_at, private.clock()) end where id = p_team;
  if not found then return private.err('gone', 'That team no longer exists.'); end if;
  return public.owner_teams(p_owner);
end $$;

-- Deletes a team with its players and everything of theirs. Needs the number of players the owner saw, in case someone just joined.
create or replace function public.owner_delete_team(p_owner text, p_team int, p_players int) returns json
language plpgsql security definer set search_path = '' as $$
begin
  if not private.owner_ok(p_owner) then return private.err('owner', 'Please sign in again.'); end if;
  perform 1 from private.challenge where id = p_team for update;
  if not found then return private.err('gone', 'That team no longer exists.'); end if;
  if (select count(*) from private.players where challenge_id = p_team and left_at is null) is distinct from p_players then
    return private.err('changed', 'Someone just joined or left this team. Check it and try again.'); end if;
  delete from private.challenge where id = p_team;
  return public.owner_teams(p_owner);
end $$;

-- ---------- The Wall: what the team did, and what people write ----------
-- Results aren't stored. They are worked out from the sets and rest days, so undoing a set takes its post away too.
-- An item is 'p:' and the id of a written post, or 'd:' with the player and the day for a result.
alter table private.players add column if not exists wall_seen_at timestamptz;
create table if not exists private.wall_posts (
  id uuid primary key,
  challenge_id int not null references private.challenge on delete cascade,
  player_id uuid not null references private.players on delete cascade,
  body text not null,
  created_at timestamptz not null default clock_timestamp()
);
create table if not exists private.wall_comments (
  id uuid primary key,
  challenge_id int not null references private.challenge on delete cascade,
  item text not null,
  player_id uuid not null references private.players on delete cascade,
  body text not null,
  created_at timestamptz not null default clock_timestamp()
);
create table if not exists private.wall_reactions (
  challenge_id int not null references private.challenge on delete cascade,
  item text not null,
  player_id uuid not null references private.players on delete cascade,
  kind text not null check (kind in ('clap', 'fire', 'strong', 'laugh')),
  primary key (challenge_id, item, player_id, kind)
);
alter table private.wall_posts enable row level security;
alter table private.wall_comments enable row level security;
alter table private.wall_reactions enable row level security;
create index if not exists wall_posts_team on private.wall_posts (challenge_id, created_at);
create index if not exists wall_posts_player on private.wall_posts (player_id);
create index if not exists wall_comments_team on private.wall_comments (challenge_id, item);
create index if not exists wall_comments_player on private.wall_comments (player_id);
create index if not exists wall_reactions_player on private.wall_reactions (player_id);

alter table private.wall_posts add column if not exists edited_at timestamptz;
alter table private.wall_comments add column if not exists edited_at timestamptz;
alter table private.wall_comments add column if not exists reply_to uuid references private.wall_comments on delete set null;   -- the comment it answers
create index if not exists wall_comments_reply on private.wall_comments (reply_to);

-- The organizer can pin one post to the top of the wall.
alter table private.challenge add column if not exists pinned_post uuid references private.wall_posts on delete set null;
alter table private.challenge add column if not exists pinned_by uuid references private.players on delete set null;
alter table private.challenge add column if not exists pinned_at timestamptz;
alter table private.challenge add column if not exists pin_notify_at timestamptz;     -- when the team was to be told about it, if at all
alter table private.players add column if not exists pin_seen_at timestamptz;         -- has read whatever was pinned up to here
alter table private.push_phones add column if not exists pin_sent timestamptz not null default now();
alter table private.push_phones add column if not exists pin_before timestamptz;

-- Comments and reactions go with the post, or with the player whose result it was.
create or replace function private.wall_clean() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'wall_posts' then
    delete from private.wall_comments where challenge_id = old.challenge_id and item = 'p:' || old.id;
    delete from private.wall_reactions where challenge_id = old.challenge_id and item = 'p:' || old.id;
  else
    delete from private.wall_comments where challenge_id = old.challenge_id and starts_with(item, 'd:' || old.id || ':');
    delete from private.wall_reactions where challenge_id = old.challenge_id and starts_with(item, 'd:' || old.id || ':');
  end if;
  return null;
end $$;
drop trigger if exists wall_post_gone on private.wall_posts;
create trigger wall_post_gone after delete on private.wall_posts for each row execute function private.wall_clean();
drop trigger if exists wall_player_gone on private.players;
create trigger wall_player_gone after delete on private.players for each row execute function private.wall_clean();

-- Everything on a team's wall. Never says how many push-ups somebody did above the goal.
create or replace function private.wall_items(p_challenge int)
returns table (item text, player_id uuid, kind text, body text, at timestamptz, leads boolean, streak int)
language sql stable as $$
  with c as (select * from private.challenge where id = p_challenge),
  p as (select pl.id, least(private.today_for(pl.tz), (pl.left_at at time zone pl.tz)::date, c.end_date) as last
        from private.players pl cross join c where pl.challenge_id = c.id and pl.blocked_at is null),
  run as (
    select s.player_id, s.day, s.reps, s.created_at, s.by_organizer,
      sum(s.reps) over (partition by s.player_id, s.day order by s.created_at, s.id) as total
    from private.sets s join p on p.id = s.player_id cross join c where s.day between c.start_date and p.last),
  full_day as (
    -- the set that reached the goal; a day the organizer filled in counts for streaks but isn't news
    select run.player_id, run.day, 'done' as kind, run.created_at as at, not run.by_organizer as news
    from run cross join c where run.total >= c.goal and run.total - run.reps < c.goal
    union all
    select r.player_id, r.day, 'rest', r.created_at, true
    from private.rests r join p on p.id = r.player_id cross join c
    where r.day between c.start_date and p.last
      and not exists (select 1 from run where run.player_id = r.player_id and run.day = r.day and run.total >= c.goal)),
  grp as (select f.*, f.day - (row_number() over (partition by f.player_id order by f.day))::int as island from full_day f),
  counted as (
    select g.*, (row_number() over (partition by g.player_id, g.island order by g.day))::int as n,
      min(g.at) filter (where g.kind = 'done' and g.news) over (partition by g.day) as earliest
    from grp g)
  select 'd:' || x.player_id || ':' || x.day, x.player_id, x.kind, null::text, x.at,
    x.kind = 'done' and x.at = x.earliest, case when x.n in (7, 14, 21, 30) then x.n end
  from counted x where x.news
  union all
  select 'p:' || w.id, w.player_id, 'post', w.body, w.created_at, false, null
  from private.wall_posts w where w.challenge_id = p_challenge
$$;

-- One item for the app, with its reactions.
create or replace function private.wall_json(p_me private.players, p_item text, p_player uuid, p_kind text, p_body text, p_at timestamptz, p_leads boolean, p_streak int) returns json
language sql stable as $$
  select json_build_object('id', p_item, 'player', p_player, 'name', (select name from private.players where id = p_player),
    'kind', p_kind, 'text', p_body, 'edited', exists (select 1 from private.wall_posts where id = case when p_kind = 'post' then substr(p_item, 3)::uuid end and edited_at is not null), 'at', p_at, 'first', p_leads, 'streak', p_streak,
    'likes', coalesce((select json_object_agg(r.kind, r.n) from (select kind, count(*)::int as n from private.wall_reactions
       where challenge_id = p_me.challenge_id and item = p_item group by kind) r), '{}'::json),
    'mine', coalesce((select json_agg(kind) from private.wall_reactions where challenge_id = p_me.challenge_id and item = p_item and player_id = p_me.id), '[]'::json),
    'comments', (select count(*)::int from private.wall_comments where challenge_id = p_me.challenge_id and item = p_item),
    'fresh', exists (select 1 from private.wall_comments where challenge_id = p_me.challenge_id and item = p_item and player_id <> p_me.id
      and created_at > coalesce(p_me.wall_seen_at, p_me.created_at)))   -- has comments this player hasn't seen
$$;

-- Messages from the others since this player last looked at the wall.
create or replace function private.wall_new(p_me private.players) returns int
language sql stable as $$
  select ((select count(*) from private.wall_posts where challenge_id = p_me.challenge_id and player_id <> p_me.id
            and created_at > coalesce(p_me.wall_seen_at, p_me.created_at))
        + (select count(*) from private.wall_comments where challenge_id = p_me.challenge_id and player_id <> p_me.id
            and created_at > coalesce(p_me.wall_seen_at, p_me.created_at)))::int
$$;

-- What's pinned, for the strip on the Today page. 'fresh' until this player has opened it.
create or replace function private.pin_json(p_me private.players) returns json
language sql stable as $$
  select json_build_object('item', 'p:' || w.id, 'by', (select name from private.players where id = c.pinned_by), 'text', left(regexp_replace(w.body, '\s+', ' ', 'g'), 200),
    'fresh', c.pinned_by is distinct from p_me.id and (p_me.pin_seen_at is null or p_me.pin_seen_at < c.pinned_at))
  from private.challenge c join private.wall_posts w on w.id = c.pinned_post where c.id = p_me.challenge_id
$$;

-- The newest 30, or the 30 before p_before, and the pinned post.
create or replace function public.get_wall(p_token text, p_before timestamptz default null) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token); v_items json; v_more boolean;
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  with w as (select * from private.wall_items(v_me.challenge_id) where p_before is null or at < p_before order by at desc, item limit 31),
  x as (select w.*, row_number() over (order by w.at desc, w.item) as n from w)
  select coalesce(json_agg(private.wall_json(v_me, x.item, x.player_id, x.kind, x.body, x.at, x.leads, x.streak) order by x.n) filter (where x.n <= 30), '[]'::json),
    count(*) > 30 into v_items, v_more from x;
  if p_before is null then update private.players set wall_seen_at = clock_timestamp() where id = v_me.id; end if;
  return json_build_object('items', v_items, 'more', v_more, 'pin', private.pin_json(v_me), 'pinned', (
    select private.wall_json(v_me, 'p:' || w.id, w.player_id, 'post', w.body, w.created_at, false, null)
    from private.challenge c join private.wall_posts w on w.id = c.pinned_post where c.id = v_me.challenge_id));
end $$;

create or replace function public.get_wall_post(p_token text, p_item text) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token); v_item json;
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  select private.wall_json(v_me, x.item, x.player_id, x.kind, x.body, x.at, x.leads, x.streak) into v_item
  from private.wall_items(v_me.challenge_id) x where x.item = p_item;
  if v_item is null then return private.err('gone', 'That post is no longer there.'); end if;
  return json_build_object('item', v_item, 'comments', coalesce((
    select json_agg(json_build_object('id', x.id, 'player', x.player_id, 'name', x.name, 'text', x.body, 'edited', x.edited_at is not null, 'at', x.created_at, 'reply', x.reply) order by x.created_at, x.id)
    from (select w.*, p.name, case when r.id is not null then json_build_object('player', r.player_id, 'name', rp.name, 'text', left(r.body, 200)) end as reply
          from private.wall_comments w join private.players p on p.id = w.player_id
          left join private.wall_comments r on r.id = w.reply_to left join private.players rp on rp.id = r.player_id
          where w.challenge_id = v_me.challenge_id and w.item = p_item order by w.created_at desc limit 200) x), '[]'::json));
end $$;

-- Phones that should hear about the Wall right now: somebody answered this player, or commented on their post or result.
-- The first one goes out straight away. More within 4 minutes wait and go out together. Nothing between 10 p.m. and 6 a.m.
create or replace function private.wall_due() returns table (endpoint text, upto timestamptz, item json)
language sql stable as $$
  with phone as (
    select ph.endpoint, ph.p256dh, ph.auth, ph.lang, ph.player_id, ph.wall_sent, p.challenge_id
    from private.push_phones ph join private.players p on p.id = ph.player_id and p.blocked_at is null
    join private.challenge c on c.id = p.challenge_id and c.frozen_at is null
    where ph.replies and ph.wall_sent < clock_timestamp() - interval '4 minutes'
      and (private.clock() at time zone p.tz)::time >= '06:00' and (private.clock() at time zone p.tz)::time < '22:00'
  ), news as (
    select phone.*, w.id, w.item, w.body, w.created_at, a.name, coalesce(r.player_id = phone.player_id, false) as reply,
      row_number() over (partition by phone.endpoint order by w.created_at desc, w.id) as n, count(*) over (partition by phone.endpoint) as total
    from phone join private.wall_comments w on w.challenge_id = phone.challenge_id and w.player_id <> phone.player_id
      and w.created_at > phone.wall_sent and w.created_at > clock_timestamp() - interval '12 hours'
    join private.players a on a.id = w.player_id
    left join private.wall_comments r on r.id = w.reply_to
    where (r.player_id = phone.player_id or starts_with(w.item, 'd:' || phone.player_id || ':')
        or exists (select 1 from private.wall_posts o where o.player_id = phone.player_id and 'p:' || o.id = w.item))
      -- whoever wrote there since has already seen it
      and not exists (select 1 from private.wall_comments m where m.challenge_id = phone.challenge_id and m.item = w.item
        and m.player_id = phone.player_id and m.created_at > w.created_at)
  )
  select news.endpoint, news.created_at, json_build_object('endpoint', news.endpoint, 'p256dh', news.p256dh, 'auth', news.auth, 'lang', news.lang,
    'kind', 'wall', 'name', news.name, 'reply', news.reply, 'count', news.total, 'item', news.item, 'comment', news.id,
    'text', case when length(news.body) > 140 then left(regexp_replace(news.body, '\s+', ' ', 'g'), 139) || '…' else regexp_replace(news.body, '\s+', ' ', 'g') end)
  from news where news.n = 1
$$;

-- Phones that should hear about a newly pinned post, if the organizer asked for it. Not between 10 p.m. and 6 a.m.
create or replace function private.pin_due() returns table (endpoint text, upto timestamptz, item json)
language sql stable as $$
  select ph.endpoint, c.pin_notify_at, json_build_object('endpoint', ph.endpoint, 'p256dh', ph.p256dh, 'auth', ph.auth, 'lang', ph.lang,
    'kind', 'pin', 'name', a.name, 'item', 'p:' || w.id, 'comment', w.id,
    'text', case when length(w.body) > 140 then left(regexp_replace(w.body, '\s+', ' ', 'g'), 139) || '…' else regexp_replace(w.body, '\s+', ' ', 'g') end)
  from private.challenge c join private.wall_posts w on w.id = c.pinned_post join private.players a on a.id = c.pinned_by
  join private.players p on p.challenge_id = c.id and p.blocked_at is null and p.id <> c.pinned_by
  join private.push_phones ph on ph.player_id = p.id and ph.pin_sent < c.pin_notify_at
  where c.frozen_at is null and c.pin_notify_at > clock_timestamp() - interval '12 hours'
    and (p.pin_seen_at is null or p.pin_seen_at < c.pinned_at)
    and (private.clock() at time zone p.tz)::time >= '06:00' and (private.clock() at time zone p.tz)::time < '22:00'
$$;

-- Tidies a message line by line, with at most one empty line in a row.
create or replace function private.wall_text(p_text text) returns text
language sql immutable as $$
  select btrim(regexp_replace(string_agg(private.tidy(l.line), E'\n' order by l.n), E'\n{3,}', E'\n\n', 'g'), E'\n ')
  from regexp_split_to_table(left(p_text, 2000), E'\r?\n') with ordinality l(line, n)
$$;

-- Writes a post, or a comment when p_item is given, which can answer another comment there (p_reply).
-- The app makes up p_id, so a retry can't post twice.
drop function if exists public.wall_write(text, uuid, text, text);
create or replace function public.wall_write(p_token text, p_id uuid, p_text text, p_item text default null, p_reply uuid default null) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token); v_text text;
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if private.frozen(v_me.challenge_id) then return private.err('frozen', 'This team is frozen. Nothing can be changed right now.'); end if;
  select * into v_me from private.players where id = v_me.id for update;   -- one message at a time
  if v_me.blocked_at is not null then return private.err('blocked', 'You''re blocked for cheating, so you can''t log or change anything.'); end if;
  v_text := private.wall_text(p_text);
  if coalesce(v_text, '') = '' then return private.err('text', 'Write something first.'); end if;
  if length(v_text) > 600 then return private.err('text', 'That''s too long. Keep it under 600 characters.'); end if;
  if p_id is null then return private.err('text', 'Write something first.'); end if;
  if p_item is not null and not exists (select 1 from private.wall_items(v_me.challenge_id) where item = p_item) then
    return private.err('gone', 'That post is no longer there.'); end if;
  if not exists (select 1 from private.wall_posts where id = p_id) and not exists (select 1 from private.wall_comments where id = p_id) then
    if (select count(*) filter (where at > clock_timestamp() - interval '1 minute') >= 6 or count(*) >= 200
        from (select created_at as at from private.wall_posts where player_id = v_me.id and created_at > clock_timestamp() - interval '1 day'
              union all select created_at from private.wall_comments where player_id = v_me.id and created_at > clock_timestamp() - interval '1 day') m) then
      return private.err('wait', 'That''s a lot of messages. Wait a minute and try again.'); end if;
    if p_item is null then insert into private.wall_posts (id, challenge_id, player_id, body) values (p_id, v_me.challenge_id, v_me.id, v_text);
    else
      insert into private.wall_comments (id, challenge_id, item, player_id, body, reply_to) values (p_id, v_me.challenge_id, p_item, v_me.id, v_text,
        (select id from private.wall_comments where id = p_reply and challenge_id = v_me.challenge_id and item = p_item));
      begin perform private.send_reminders(); exception when others then null; end;   -- tells them straight away
    end if;
  end if;
  if p_item is null then return public.get_wall(p_token); end if;
  return public.get_wall_post(p_token, p_item);
end $$;

create or replace function public.wall_react(p_token text, p_item text, p_kind text, p_on boolean) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if private.frozen(v_me.challenge_id) then return private.err('frozen', 'This team is frozen. Nothing can be changed right now.'); end if;
  if v_me.blocked_at is not null then return private.err('blocked', 'You''re blocked for cheating, so you can''t log or change anything.'); end if;
  if p_kind is null or p_kind not in ('clap', 'fire', 'strong', 'laugh')
     or not exists (select 1 from private.wall_items(v_me.challenge_id) where item = p_item) then
    return private.err('gone', 'That post is no longer there.'); end if;
  if coalesce(p_on, false) then
    insert into private.wall_reactions (challenge_id, item, player_id, kind) values (v_me.challenge_id, p_item, v_me.id, p_kind) on conflict do nothing;
  else
    delete from private.wall_reactions where challenge_id = v_me.challenge_id and item = p_item and player_id = v_me.id and kind = p_kind; end if;
  return json_build_object('ok', true);
end $$;

-- People can only change what they wrote themselves. The others see that it was edited.
create or replace function public.wall_edit(p_token text, p_id uuid, p_text text) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token); v_text text := private.wall_text(p_text);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if private.frozen(v_me.challenge_id) then return private.err('frozen', 'This team is frozen. Nothing can be changed right now.'); end if;
  if v_me.blocked_at is not null then return private.err('blocked', 'You''re blocked for cheating, so you can''t log or change anything.'); end if;
  if coalesce(v_text, '') = '' then return private.err('text', 'Write something first.'); end if;
  if length(v_text) > 600 then return private.err('text', 'That''s too long. Keep it under 600 characters.'); end if;
  if not exists (select 1 from private.wall_posts where id = p_id and player_id = v_me.id)
     and not exists (select 1 from private.wall_comments where id = p_id and player_id = v_me.id) then
    return private.err('gone', 'That post is no longer there.'); end if;
  update private.wall_posts set body = v_text, edited_at = clock_timestamp() where id = p_id and player_id = v_me.id and body <> v_text;
  update private.wall_comments set body = v_text, edited_at = clock_timestamp() where id = p_id and player_id = v_me.id and body <> v_text;
  return json_build_object('ok', true);
end $$;

-- People delete what they wrote. The organizer can delete anyone's.
create or replace function public.wall_delete(p_token text, p_id uuid) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if private.frozen(v_me.challenge_id) then return private.err('frozen', 'This team is frozen. Nothing can be changed right now.'); end if;
  delete from private.wall_posts where id = p_id and challenge_id = v_me.challenge_id and (player_id = v_me.id or v_me.is_organizer);
  delete from private.wall_comments where id = p_id and challenge_id = v_me.challenge_id and (player_id = v_me.id or v_me.is_organizer);
  return json_build_object('ok', true);
end $$;

-- One pinned post per team: pinning another one replaces it.
create or replace function public.wall_pin(p_token text, p_id uuid, p_on boolean, p_notify boolean default false) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  if private.frozen(v_me.challenge_id) then return private.err('frozen', 'This team is frozen. Nothing can be changed right now.'); end if;
  if not v_me.is_organizer then return private.err('organizer', 'Only the organizer can do that.'); end if;
  if v_me.blocked_at is not null then return private.err('blocked', 'You''re blocked for cheating, so you can''t log or change anything.'); end if;
  if not coalesce(p_on, false) then
    update private.challenge set pinned_post = null, pinned_by = null, pinned_at = null, pin_notify_at = null where id = v_me.challenge_id and pinned_post = p_id;
    return public.get_wall(p_token);
  end if;
  if not exists (select 1 from private.wall_posts where id = p_id and challenge_id = v_me.challenge_id) then
    return private.err('gone', 'That post is no longer there.'); end if;
  update private.challenge set pinned_post = p_id, pinned_by = v_me.id, pinned_at = clock_timestamp(), pin_notify_at = case when p_notify then clock_timestamp() end
   where id = v_me.challenge_id and pinned_post is distinct from p_id;      -- a retry changes nothing
  if found and p_notify then begin perform private.send_reminders(); exception when others then null; end; end if;
  return public.get_wall(p_token);
end $$;

-- This player has read the pinned post, so the strip on the Today page goes away.
create or replace function public.wall_pin_seen(p_token text, p_item text) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  update private.players p set pin_seen_at = c.pinned_at from private.challenge c
   where p.id = v_me.id and c.id = p.challenge_id and 'p:' || c.pinned_post = p_item;
  return json_build_object('ok', true);
end $$;

-- The same screen as before, plus the number for the Wall tab and the pinned post.
create or replace function public.get_board(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
declare v_me private.players := private.whoami(p_token);
begin
  if v_me.id is null then return private.err('session', 'Please sign in again.'); end if;
  return (left(private.board(v_me)::text, -1) || ', "wall_new" : ' || private.wall_new(v_me) || ', "pin" : ' || coalesce(private.pin_json(v_me)::text, 'null') || '}')::json;
end $$;

revoke all on all functions in schema private from public;
do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('join_challenge','create_challenge','sign_in','sign_out','get_board','log_set',
      'undo_set','set_pot','set_rest','organizer_set_day','organizer_reset_pin','organizer_remove_player',
      'organizer_update_player','organizer_hand_over','organizer_new_code','organizer_remove_from_pot',
      'get_reminders','set_reminders','change_name','change_password','leave_challenge','get_sets','organizer_unblock','organizer_close_pot',
      'set_face','get_faces','organizer_remove_face','organizer_set_team',
      'owner_setup','owner_sign_in','owner_sign_out','owner_teams','owner_freeze_team','owner_delete_team',
      'get_wall','get_wall_post','wall_write','wall_react','wall_delete','wall_edit','wall_pin','wall_pin_seen')
  loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to anon', f);
  end loop;
end $$;
notify pgrst, 'reload schema';

select invite_code as "Your invite code" from private.challenge where id = 1;
