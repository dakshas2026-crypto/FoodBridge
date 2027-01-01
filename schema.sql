-- FoodBridge database schema. Run in Supabase SQL Editor.
create extension if not exists pgcrypto;

create type public.user_role as enum ('donor','ngo','volunteer','admin');
create type public.donation_status as enum ('available','reserved','completed','cancelled','expired');
create type public.request_status as enum ('pending','approved','rejected','cancelled');
create type public.delivery_status as enum ('awaiting_volunteer','accepted','picked_up','delivered','cancelled');

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  email text not null default '',
  phone text not null default '',
  role public.user_role not null default 'donor',
  address text not null default '',
  city text not null default '',
  organization_name text not null default '',
  profile_image text,
  is_verified boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.donations (
  id uuid primary key default gen_random_uuid(),
  donor_id uuid not null references public.profiles(id),
  food_name text not null check (char_length(food_name) between 2 and 100),
  category text not null,
  description text not null default '',
  image_url text not null default '',
  quantity numeric(10,2) not null check (quantity > 0),
  quantity_unit text not null default 'meals',
  servings integer not null check (servings > 0),
  food_type text not null,
  prepared_at timestamptz not null,
  safe_until timestamptz not null,
  pickup_address text not null,
  city text not null,
  allergen_info text not null default '',
  storage_info text not null default '',
  status public.donation_status not null default 'available',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (safe_until > prepared_at)
);

create table public.food_requests (
  id uuid primary key default gen_random_uuid(),
  donation_id uuid not null references public.donations(id) on delete cascade,
  ngo_id uuid not null references public.profiles(id),
  requested_quantity numeric(10,2) not null check (requested_quantity > 0),
  note text not null default '',
  status public.request_status not null default 'pending',
  created_at timestamptz not null default now(),
  unique(donation_id, ngo_id)
);

create table public.deliveries (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique references public.food_requests(id) on delete cascade,
  donation_id uuid not null references public.donations(id) on delete cascade,
  volunteer_id uuid references public.profiles(id),
  status public.delivery_status not null default 'awaiting_volunteer',
  picked_up_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  title text not null,
  message text not null,
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.reviews (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id),
  donation_id uuid not null references public.donations(id),
  rating integer not null check (rating between 1 and 5),
  review text not null default '',
  created_at timestamptz not null default now(),
  unique(user_id, donation_id)
);

create table public.contact_messages (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text not null,
  message text not null,
  created_at timestamptz not null default now()
);

create index donations_status_expiry_idx on public.donations(status, safe_until);
create index donations_city_idx on public.donations(city);
create index donations_donor_idx on public.donations(donor_id);
create index requests_ngo_idx on public.food_requests(ngo_id);
create index deliveries_volunteer_idx on public.deliveries(volunteer_id);

-- Create a profile whenever a user signs up. Role is restricted to known enum values.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare chosen_role public.user_role;
begin
  begin chosen_role := (new.raw_user_meta_data->>'role')::public.user_role;
  exception when others then chosen_role := 'donor';
  end;
  insert into public.profiles(id, full_name, email, phone, role, city, organization_name)
  values(new.id, coalesce(new.raw_user_meta_data->>'full_name',''), coalesce(new.email,''),
    coalesce(new.raw_user_meta_data->>'phone',''), chosen_role,
    coalesce(new.raw_user_meta_data->>'city',''), coalesce(new.raw_user_meta_data->>'organization_name',''));
  return new;
end; $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
for each row execute procedure public.handle_new_user();

-- Helper avoids recursive profile policy evaluation.
create or replace function public.current_user_role()
returns public.user_role language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid()
$$;

alter table public.profiles enable row level security;
alter table public.donations enable row level security;
alter table public.food_requests enable row level security;
alter table public.deliveries enable row level security;
alter table public.notifications enable row level security;
alter table public.reviews enable row level security;
alter table public.contact_messages enable row level security;

create policy "profiles visible to owner and admin" on public.profiles for select
using (id = auth.uid() or public.current_user_role() = 'admin');
create policy "users update own profile" on public.profiles for update
using (id = auth.uid() or public.current_user_role() = 'admin')
with check (id = auth.uid() or public.current_user_role() = 'admin');

create policy "available donations are public" on public.donations for select
using (status = 'available' and safe_until > now() or donor_id = auth.uid() or public.current_user_role() = 'admin');
create policy "donors create donations" on public.donations for insert
with check (donor_id = auth.uid() and public.current_user_role() in ('donor','admin'));
create policy "donors update own donations" on public.donations for update
using (donor_id = auth.uid() or public.current_user_role() = 'admin')
with check (donor_id = auth.uid() or public.current_user_role() = 'admin');

create policy "NGOs see own requests and donors see requests for own listings" on public.food_requests for select
using (ngo_id = auth.uid() or public.current_user_role() = 'admin' or exists(select 1 from public.donations d where d.id = donation_id and d.donor_id = auth.uid()));
create policy "NGOs create requests" on public.food_requests for insert
with check (ngo_id = auth.uid() and public.current_user_role() = 'ngo');
create policy "donors/admin update requests" on public.food_requests for update
using (public.current_user_role() = 'admin' or exists(select 1 from public.donations d where d.id = donation_id and d.donor_id = auth.uid()))
with check (public.current_user_role() = 'admin' or exists(select 1 from public.donations d where d.id = donation_id and d.donor_id = auth.uid()));

create policy "delivery parties can view" on public.deliveries for select
using (public.current_user_role() = 'admin' or volunteer_id = auth.uid()
  or exists(select 1 from public.food_requests r where r.id = request_id and r.ngo_id = auth.uid())
  or exists(select 1 from public.donations d where d.id = donation_id and d.donor_id = auth.uid()));
create policy "donor approval creates delivery" on public.deliveries for insert
with check (public.current_user_role() = 'admin' or exists(select 1 from public.donations d where d.id = donation_id and d.donor_id = auth.uid()));
create policy "volunteer or admin updates delivery" on public.deliveries for update
using (volunteer_id = auth.uid() or volunteer_id is null or public.current_user_role() = 'admin')
with check (volunteer_id = auth.uid() or public.current_user_role() = 'admin');

create policy "users view own notifications" on public.notifications for select using (user_id = auth.uid() or public.current_user_role() = 'admin');
create policy "users update own notifications" on public.notifications for update using (user_id = auth.uid());
create policy "reviews are public to signed-in users" on public.reviews for select using (auth.uid() is not null);
create policy "users create own reviews" on public.reviews for insert with check (user_id = auth.uid());
create policy "contact messages insertable" on public.contact_messages for insert with check (true);

-- Storage bucket (create bucket via Dashboard if this statement is not permitted).
insert into storage.buckets (id, name, public) values ('food-images','food-images',true)
on conflict (id) do nothing;
create policy "public can view food images" on storage.objects for select using (bucket_id = 'food-images');
create policy "signed-in users upload food images" on storage.objects for insert to authenticated
with check (bucket_id = 'food-images');
create policy "uploader can update own food images" on storage.objects for update to authenticated
using (bucket_id = 'food-images' and owner = auth.uid())
with check (bucket_id = 'food-images' and owner = auth.uid());
