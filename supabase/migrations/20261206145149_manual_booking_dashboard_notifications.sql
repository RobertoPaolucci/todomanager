begin;
set local lock_timeout = '5s';

create table public.manual_booking_dashboard_notifications (
  booking_id bigint primary key,
  created_by uuid not null,
  created_at timestamptz not null default now()
);
alter table public.manual_booking_dashboard_notifications enable row level security;
revoke all on public.manual_booking_dashboard_notifications from public, anon, authenticated, service_role;
grant select, insert on public.manual_booking_dashboard_notifications to service_role;

create function public.create_manual_booking_dashboard_notification(
  booking_id_to_notify bigint, actor_id uuid
) returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  if actor_id is null then raise exception 'Authenticated actor required'; end if;
  insert into public.manual_booking_dashboard_notifications (booking_id, created_by)
  select b.id, actor_id from public.bookings b where b.id = booking_id_to_notify
  on conflict (booking_id) do nothing;
  return found or exists (
    select 1 from public.manual_booking_dashboard_notifications n
    join public.bookings b on b.id = n.booking_id
    where n.booking_id = booking_id_to_notify
  );
end;
$$;

create view public.manual_booking_dashboard_notification_versions with (security_invoker=true) as
select n.booking_id as id, snapshot.value as dashboard_event_snapshot,
  'v1:' || md5(snapshot.value::text) as dashboard_event_version
from public.manual_booking_dashboard_notifications n
cross join lateral (
  select jsonb_build_object('kind', 'manual_booking_created', 'booking_id', n.booking_id) as value
) snapshot;

-- The current booking determines the business unit and remains the source of access.
create view public.manual_booking_dashboard_alerts with (security_invoker=true) as
select b.id, b.business_unit_id, b.customer_name, b.experience_name,
  'Nuova prenotazione manuale'::text as notes, b.booking_date,
  b.total_people, b.booking_source, b.is_cancelled, v.dashboard_event_version,
  exists (
    select 1 from public.booking_cancellation_dashboard_acknowledgements a
    where a.booking_id=b.id and a.event_version=v.dashboard_event_version
  ) as dashboard_acknowledged,
  true as dashboard_manual, b.booking_time::text as booking_time, b.booking_reference::text as booking_reference
from public.manual_booking_dashboard_notification_versions v
join public.bookings b on b.id=v.id;

create function public.acknowledge_manual_booking_dashboard_notification(
  alert_id bigint, expected_version text, actor_id uuid
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare matched_id bigint;
begin
  if actor_id is null then raise exception 'Authenticated actor required'; end if;
  insert into public.booking_cancellation_dashboard_acknowledgements
    (booking_id, event_version, event_snapshot, acknowledged_by)
  select v.id, v.dashboard_event_version, v.dashboard_event_snapshot, actor_id
  from public.manual_booking_dashboard_notification_versions v
  join public.bookings b on b.id = v.id
  where v.id=alert_id and v.dashboard_event_version=expected_version
  on conflict (booking_id, event_version) do nothing
  returning booking_id into matched_id;
  return matched_id is not null or exists (
    select 1 from public.manual_booking_dashboard_alerts v
    where v.id=alert_id and v.dashboard_event_version=expected_version and v.dashboard_acknowledged
  );
end;
$$;

revoke all on public.manual_booking_dashboard_notification_versions, public.manual_booking_dashboard_alerts
  from public, anon, authenticated, service_role;
grant select on public.manual_booking_dashboard_notification_versions, public.manual_booking_dashboard_alerts to service_role;
revoke all on function public.create_manual_booking_dashboard_notification(bigint,uuid),
  public.acknowledge_manual_booking_dashboard_notification(bigint,text,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.create_manual_booking_dashboard_notification(bigint,uuid),
  public.acknowledge_manual_booking_dashboard_notification(bigint,text,uuid) to service_role;

notify pgrst, 'reload schema';
commit;
