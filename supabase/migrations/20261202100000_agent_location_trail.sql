-- Agent tracking, Android app v1.7 (2026-12-02): keep every position (also the ones a phone saved while it had no signal),
-- so the staff Routes page can draw the agent's real path for the day; and the phone's battery, battery saver and the reason
-- for the last gap in tracking. Additive only. Written by app/api/agent/location/route.ts (service role); RLS on, no policies.

create table if not exists public.agent_location_points (
  id bigint generated always as identity primary key,
  agent_id text not null references public.agents(agent_id) on delete cascade,
  recorded_at timestamptz not null,           -- when the phone took the position
  latitude double precision not null,
  longitude double precision not null,
  accuracy real,
  speed real,
  buffered boolean not null default false,    -- true = saved on the phone while offline, sent later
  received_at timestamptz not null default now()
);
create index if not exists agent_location_points_agent_time on public.agent_location_points (agent_id, recorded_at);
alter table public.agent_location_points enable row level security;

alter table public.agents
  add column if not exists device_battery smallint,
  add column if not exists device_power_save boolean,
  add column if not exists device_status_at timestamptz,
  add column if not exists app_version text,
  add column if not exists last_gap_reason text,
  add column if not exists last_gap_from timestamptz,
  add column if not exists last_gap_to timestamptz;
