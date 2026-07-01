-- Run once in the Supabase SQL editor for this project.
-- Creates app-specific user/subscription tables that mirror auth.users.

create table if not exists app_users (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  planner_trial_used boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  stripe_customer_id text,
  stripe_subscription_id text,
  status text not null default 'none',   -- active | past_due | canceled | none
  current_period_end timestamptz,
  updated_at timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger as $$
begin
  insert into public.app_users (id, email) values (new.id, new.email);
  insert into public.subscriptions (user_id) values (new.id);
  return new;
end;
$$ language plpgsql security definer;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

alter table app_users enable row level security;
alter table subscriptions enable row level security;

drop policy if exists "own row" on app_users;
create policy "own row" on app_users for select using (auth.uid() = id);

drop policy if exists "own row" on subscriptions;
create policy "own row" on subscriptions for select using (auth.uid() = user_id);
