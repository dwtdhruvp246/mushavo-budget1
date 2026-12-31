-- Disposable empty PostgreSQL only. No Supabase project, secrets, remote calls or scheduled jobs.
create schema auth;
create schema storage;
create schema extensions;
create schema cron;
create schema vault;
create schema net;
grant usage on schema public,auth,storage,extensions to anon,authenticated,service_role,supabase_auth_admin;
create table auth.users(
 id uuid primary key, email text unique, raw_user_meta_data jsonb, raw_app_meta_data jsonb,
 encrypted_password text, confirmation_sent_at timestamptz, email_confirmed_at timestamptz,
 deleted_at timestamptz,banned_until timestamptz,last_sign_in_at timestamptz,
 created_at timestamptz default now(),updated_at timestamptz,invited_at timestamptz,
 is_super_admin boolean,is_sso_user boolean default false,is_anonymous boolean default false,
 email_change text, email_change_sent_at timestamptz, recovery_sent_at timestamptz);
create table auth.sessions(id uuid primary key,user_id uuid references auth.users on delete cascade,created_at timestamptz,updated_at timestamptz,not_after timestamptz);
create table auth.mfa_factors(id uuid primary key,user_id uuid references auth.users on delete cascade, factor_type text,status text,created_at timestamptz,updated_at timestamptz);
create table auth.flow_state(id uuid primary key,user_id uuid,provider_type text,authentication_method text,auth_code text,code_challenge text,code_challenge_method text,created_at timestamptz,updated_at timestamptz);
create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claim',true),''),nullif(current_setting('request.jwt.claims',true),''))::jsonb$$;
create function auth.uid() returns uuid language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),auth.jwt()->>'sub')::uuid$$;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text references storage.buckets,name text,owner_id text,metadata jsonb,created_at timestamptz default now(),updated_at timestamptz default now(),unique(bucket_id,name));
alter table storage.objects enable row level security;
grant select,insert,update,delete on storage.objects to authenticated,anon,service_role;
create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name,'/'))[1:array_length(string_to_array(name,'/'),1)-1] $$;
create table cron.job(jobid bigint generated always as identity, jobname text unique,schedule text, command text, active boolean default true);
create function cron.schedule(text,text,text) returns bigint language sql as $$insert into cron.job(jobname,schedule,command) values($1,$2,$3) on conflict(jobname) do update set schedule=$2,command=$3 returning jobid$$;
create table vault.secrets(id uuid primary key default gen_random_uuid(), decrypted_secret text, name text unique);
create view vault.decrypted_secrets as select * from vault.secrets;
create function vault.create_secret(text,text) returns uuid language sql as $$insert into vault.secrets(decrypted_secret,name) values($1,$2) returning id$$;
create table net.http_request_queue(id bigint generated always as identity,method text,url text,headers jsonb,body bytea,timeout_milliseconds integer);
create function net.http_post(url text,body jsonb default '{}'::jsonb,params jsonb default '{}'::jsonb, headers jsonb default '{}'::jsonb,timeout_milliseconds integer default 1000) returns bigint language sql as $$insert into net.http_request_queue(method,url,headers,body,timeout_milliseconds) values('POST',$1,$4,convert_to($2::text,'UTF8'),$5) returning id$$;
alter table auth.users add column phone text, add column confirmation_token text;
grant all on all tables in schema auth to supabase_auth_admin;
