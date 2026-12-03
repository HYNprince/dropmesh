-- Apply only in the dedicated DropMesh Supabase project. No public bucket.
begin;
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('dropmesh-private','dropmesh-private',false,26214500,array['application/octet-stream'])
on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;
create table if not exists public.dropmesh_gallery_reservations(alias text primary key check(alias ~ '^[a-f0-9]{64}$'),created_at timestamptz not null default now());
alter table public.dropmesh_gallery_reservations enable row level security;
revoke all on public.dropmesh_gallery_reservations from anon,authenticated;
grant select,insert on public.dropmesh_gallery_reservations to service_role;
create or replace function public.dropmesh_reserve_gallery(p_alias text) returns boolean language plpgsql security invoker set search_path='' as $$
begin
 if p_alias is null or p_alias !~ '^[a-f0-9]{64}$' then return false; end if;
 perform pg_catalog.pg_advisory_xact_lock(83732901);
 if (select count(*) from public.dropmesh_gallery_reservations)>=50 then return false; end if;
 if exists(select 1 from public.dropmesh_gallery_reservations where alias=p_alias) then return false; end if;
 insert into public.dropmesh_gallery_reservations(alias) values(p_alias);
 return true;
end $$;
revoke all on function public.dropmesh_reserve_gallery(text) from public,anon,authenticated;
grant execute on function public.dropmesh_reserve_gallery(text) to service_role;
drop policy if exists "dropmesh gallery read own" on storage.objects;
drop policy if exists "dropmesh gallery insert own" on storage.objects;
drop policy if exists "dropmesh gallery delete own" on storage.objects;
create policy "dropmesh gallery read own" on storage.objects for select to authenticated using (bucket_id='dropmesh-private' and (storage.foldername(name))[1]=(select auth.uid())::text and (select auth.jwt()->'app_metadata'->>'dropmesh_gallery')='true');
create policy "dropmesh gallery insert own" on storage.objects for insert to authenticated with check (bucket_id='dropmesh-private' and (storage.foldername(name))[1]=(select auth.uid())::text and (select auth.jwt()->'app_metadata'->>'dropmesh_gallery')='true' and array_length(storage.foldername(name),1)=1);
create policy "dropmesh gallery delete own" on storage.objects for delete to authenticated using (bucket_id='dropmesh-private' and (storage.foldername(name))[1]=(select auth.uid())::text and (select auth.jwt()->'app_metadata'->>'dropmesh_gallery')='true');
commit;
