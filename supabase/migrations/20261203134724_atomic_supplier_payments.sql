begin;

create table public.supplier_payment_operations (
  id uuid primary key,
  actor_id uuid not null,
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  result jsonb
);

revoke all on public.supplier_payment_operations from public, anon, authenticated, service_role;
grant select, insert, update on public.supplier_payment_operations to service_role;
alter table public.supplier_payment_operations enable row level security;

create function public.save_supplier_payment_operation(
  p_id uuid, p_actor uuid, p_fingerprint text, p_kind text, p_input jsonb
) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  receipt public.supplier_payment_operations%rowtype;
  previous public.bookings%rowtype;
  booked public.bookings%rowtype;
  candidate public.bookings%rowtype;
  price public.experience_channel_prices%rowtype;
  payload jsonb := p_input->'booking';
  expected jsonb := p_input->'expected';
  supplier bigint := (p_input->>'supplier_id')::bigint;
  unit bigint := (p_input->>'business_unit_id')::bigint;
  booking_id bigint := (p_input->>'booking_id')::bigint;
  paid numeric;
  old_paid numeric := 0;
  delta numeric;
  cost numeric;
  remaining numeric;
  amount numeric := (p_input->>'amount')::numeric;
  pay_date date := (p_input->>'payment_date')::date;
  method text := nullif(btrim(p_input->>'payment_method'), '');
  note text := nullif(p_input->>'notes', '');
  label text;
  ids bigint[];
  locked_ids bigint[];
  units bigint[];
  settled bigint[] := '{}';
  failures jsonb := '[]';
  failure text;
  outcome jsonb;
  columns text;
  values_sql text;
  explicit_payment boolean;
  scope_changed boolean;
  movement_id public.supplier_payments.id%type;
  movements jsonb := '[]';
  verified_paid numeric;
  allowed_columns constant text[] := array[
    'business_unit_id','channel_id','booking_source','experience_id','supplier_id',
    'booking_reference','booking_created_at','customer_name','customer_phone','customer_email',
    'experience_name','booking_date','booking_time','adults','children','infants',
    'non_paying_adults','total_people','pax','total_amount','agreed_unit_price',
    'price_tier_snapshot','total_to_you_source','your_unit_price','public_unit_price',
    'supplier_unit_cost','total_to_you','total_customer','total_supplier_cost','margin_total',
    'customer_payment_status','supplier_payment_status','supplier_amount_paid','notes','is_cancelled'
  ];
begin
  if p_id is null or p_actor is null or p_fingerprint is null or p_kind is null
    or p_kind not in ('create', 'update', 'payment', 'bulk')
    or jsonb_typeof(p_input) is distinct from 'object' or pay_date is null or method is null then
    raise exception using errcode = '22023', message = 'invalid_payment_operation';
  end if;

  insert into public.supplier_payment_operations(id, actor_id, fingerprint)
    values (p_id, p_actor, p_fingerprint) on conflict (id) do nothing;
  if not found then
    select * into strict receipt from public.supplier_payment_operations where id = p_id;
    if receipt.actor_id <> p_actor or receipt.fingerprint <> p_fingerprint then
      raise exception using errcode = '22023', message = 'payment_operation_conflict';
    end if;
    return receipt.result - 'movements';
  end if;

  if p_kind in ('create', 'update') then
    if jsonb_typeof(payload) is distinct from 'object'
      or exists (select 1 from jsonb_object_keys(payload) as k where not (k = any(allowed_columns)))
      or (p_kind = 'update' and payload ? 'is_cancelled') then
      raise exception using errcode = '22023', message = 'invalid_booking_fields';
    end if;
    candidate := jsonb_populate_record(null::public.bookings, payload);
    -- Use the server-resolved experience and check its current accounting scope.
    perform 1 from public.experiences e where e.id = candidate.experience_id
      and e.business_unit_id = candidate.business_unit_id
      and e.supplier_id is not distinct from candidate.supplier_id for share;
    if not found then
      raise exception using errcode = '22023', message = 'booking_scope_changed';
    end if;
    perform 1 from public.suppliers s
      where s.id in (candidate.supplier_id, (expected->>'supplier_id')::bigint)
      order by s.id for no key update;
    explicit_payment := payload ?| array['supplier_amount_paid', 'supplier_payment_status'];
    if p_kind = 'update' then
      select * into previous from public.bookings where id = booking_id for update;
      if not found or jsonb_typeof(expected) is distinct from 'object' or not (
        expected ?& array['supplier_id','business_unit_id','total_supplier_cost',
          'supplier_amount_paid','supplier_payment_status','is_cancelled']
      ) or not (
        to_jsonb(previous) @> expected
      ) then
        raise exception using errcode = '22023', message = 'booking_changed';
      end if;
      candidate := jsonb_populate_record(previous, payload);
      scope_changed := previous.business_unit_id is distinct from candidate.business_unit_id
        or previous.supplier_id is distinct from candidate.supplier_id;
      old_paid := greatest(coalesce(previous.supplier_amount_paid, 0), 0);
      if previous.supplier_payment_status = 'paid' and old_paid = 0
        and (explicit_payment or scope_changed or
          candidate.total_supplier_cost is distinct from previous.total_supplier_cost) then
        raise exception using errcode = '22023', message = 'legacy_payment_requires_review';
      end if;
      if (old_paid > 0 and scope_changed and not explicit_payment)
        or (old_paid > 0 and previous.supplier_id = candidate.supplier_id
          and previous.business_unit_id is distinct from candidate.business_unit_id) then
        raise exception using errcode = '22023', message = 'payment_scope_requires_review';
      end if;
    end if;

    cost := greatest(coalesce(candidate.total_supplier_cost, 0), 0);
    paid := coalesce(candidate.supplier_amount_paid, 0);
    if explicit_payment and candidate.supplier_payment_status = 'paid'
      and ((p_kind = 'create' and paid = 0) or not (payload ? 'supplier_amount_paid')) then
      paid := cost;
    end if;
    if (explicit_payment and paid < 0) or paid::text in ('NaN','Infinity','-Infinity') or paid <> round(paid, 2) then
      raise exception using errcode = '22023', message = 'invalid_payment_amount';
    end if;
    if explicit_payment then
      payload := payload || jsonb_build_object('supplier_amount_paid', paid,
        'supplier_payment_status', case when paid = 0 then 'pending'
          when paid >= cost then 'paid' else 'partial' end);
    elsif p_kind = 'update' and old_paid > 0 and
      candidate.total_supplier_cost is distinct from previous.total_supplier_cost then
      payload := payload || jsonb_build_object('supplier_payment_status',
        case when paid >= cost then 'paid' else 'partial' end);
    end if;
    if candidate.is_cancelled then
      -- A cancelled booking has no new supplier movement, as in the manual flow.
      old_paid := 0;
      paid := 0;
    end if;
    if (paid > 0 and (candidate.business_unit_id is null or candidate.supplier_id is null))
      or (explicit_payment and old_paid > 0 and
        (previous.business_unit_id is null or previous.supplier_id is null)) then
      raise exception using errcode = '22023', message = 'invalid_payment_scope';
    end if;

    if explicit_payment and old_paid > 0 and (scope_changed or paid < old_paid) then
      -- Only movements linked to this booking by a committed operation count as evidence.
      select coalesce(sum(p.amount), 0) into verified_paid
      from public.supplier_payment_operations op
      cross join lateral jsonb_array_elements(op.result->'movements') as m
      join public.supplier_payments p on p.id = (jsonb_populate_record(null::public.supplier_payments, m)).id
      where m->>'booking_id' = previous.id::text and p.supplier_id = previous.supplier_id
        and p.business_unit_id = previous.business_unit_id;
      if verified_paid <> old_paid then
        raise exception using errcode = '22023', message = 'legacy_payment_requires_review';
      end if;
    end if;

    if p_input->'price' is not null and p_input->'price' <> 'null'::jsonb then
      price := jsonb_populate_record(null::public.experience_channel_prices, p_input->'price');
      if price.experience_id is distinct from candidate.experience_id
        or price.channel_id is distinct from candidate.channel_id or coalesce(price.your_unit_price, 0) <= 0 then
        raise exception using errcode = '22023', message = 'invalid_booking_price';
      end if;
      insert into public.experience_channel_prices (
        experience_id, channel_id, your_unit_price, your_child_unit_price,
        public_unit_price, public_child_unit_price, supplier_child_unit_cost
      ) values (price.experience_id, price.channel_id, price.your_unit_price, price.your_child_unit_price,
        price.public_unit_price, price.public_child_unit_price, price.supplier_child_unit_cost);
    end if;

    -- Identifiers come only from the fixed allowlist; values are bound and typed.
    select string_agg(format('%I', k), ', ' order by k), string_agg(format('r.%I', k), ', ' order by k)
      into columns, values_sql from jsonb_object_keys(payload) as k;
    if p_kind = 'create' then
      execute format('insert into public.bookings (%s) select %s from jsonb_populate_record(null::public.bookings, $1) r returning *',
        columns, values_sql) into booked using payload;
    else
      execute format('update public.bookings set (%s) = (select %s from jsonb_populate_record(null::public.bookings, $1) r) where id = $2 returning *',
        columns, values_sql) into booked using payload, booking_id;
    end if;

    if booked.business_unit_id is distinct from candidate.business_unit_id
      or booked.supplier_id is distinct from candidate.supplier_id then
      raise exception using errcode = '22023', message = 'booking_scope_changed';
    end if;
    label := concat('prenotazione #', booked.id,
      ' - ' || nullif(booked.booking_reference, ''), ' - ' || nullif(booked.customer_name, ''));

    if explicit_payment then
      if scope_changed and old_paid > 0 then
        insert into public.supplier_payments(supplier_id, business_unit_id, amount, payment_date, payment_method, notes)
          values (previous.supplier_id, previous.business_unit_id, -old_paid, pay_date, method,
            'Storno per cambio fornitore da Modifica Prenotazione - ' || label)
          returning id into movement_id;
        movements := movements || jsonb_build_array(jsonb_build_object('booking_id', booked.id, 'id', movement_id));
        old_paid := 0;
      end if;
      delta := paid - old_paid;
      if delta <> 0 then
        insert into public.supplier_payments(supplier_id, business_unit_id, amount, payment_date, payment_method, notes)
          values (booked.supplier_id, booked.business_unit_id, delta, pay_date, method,
            (case when p_kind = 'create' then 'Registrazione pagamento da Nuova Prenotazione'
               when scope_changed then 'Registrazione pagamento per cambio fornitore da Modifica Prenotazione'
               when delta < 0 then 'Storno pagamento da Modifica Prenotazione'
               else 'Registrazione pagamento da Modifica Prenotazione' end) || ' - ' || label)
          returning id into movement_id;
        movements := movements || jsonb_build_array(jsonb_build_object('booking_id', booked.id, 'id', movement_id));
      end if;
    end if;
    outcome := jsonb_build_object('id', booked.id, 'booking_reference', booked.booking_reference);
  else
    perform 1 from public.suppliers where id = supplier for no key update;
    if not found then
      raise exception using errcode = '22023', message = 'invalid_payment_scope';
    end if;
    if p_kind = 'bulk' then
      if jsonb_typeof(p_input->'selected') is distinct from 'object' then
        raise exception using errcode = '22023', message = 'invalid_payment_selection';
      end if;
      select array_agg(k::bigint order by k::bigint) into ids from jsonb_object_keys(p_input->'selected') k;
      if cardinality(coalesce(ids, '{}')) not between 1 and 1000 then
        raise exception using errcode = '22023', message = 'invalid_payment_selection';
      end if;
    elsif amount is null or amount <= 0 or amount::text in ('NaN','Infinity','-Infinity') or amount <> round(amount, 2) then
      raise exception using errcode = '22023', message = 'invalid_payment_amount';
    end if;

    -- Imports can insert while the supplier is locked. Allocate only to rows
    -- actually selected and locked by this operation.
    select array_agg(locked.id) into locked_ids from (
      select b.id from public.bookings b where b.supplier_id = supplier
        and (p_kind = 'payment' or b.id = any(ids)) order by b.id for update
    ) locked;
    if p_kind = 'payment' then
      select array_agg(distinct b.business_unit_id) into units from public.bookings b
       where b.id = any(locked_ids) and b.business_unit_id is not null and b.is_cancelled is not true
         and (unit is null or b.business_unit_id = unit)
         and b.total_supplier_cost > case
           when b.supplier_payment_status = 'paid' and coalesce(b.supplier_amount_paid, 0) <= 0 then b.total_supplier_cost
           else greatest(coalesce(b.supplier_amount_paid, 0), 0) end
         and not exists (select 1 from public.business_unit_internal_suppliers i
           where i.business_unit_id = b.business_unit_id and i.supplier_id = supplier);
      if coalesce(cardinality(units), 0) <> 1 then
        raise exception using errcode = '22023', message = 'select_payable_business_unit';
      end if;
      unit := units[1];
      remaining := amount;
    end if;

    for booked in select b.* from public.bookings b where b.id = any(locked_ids)
      and (p_kind = 'bulk' or b.business_unit_id = unit)
      order by b.booking_date asc nulls last, b.id
    loop
      cost := greatest(coalesce(booked.total_supplier_cost, 0), 0);
      paid := greatest(coalesce(booked.supplier_amount_paid, 0), 0);
      if booked.supplier_payment_status = 'paid' and paid = 0 then paid := cost; end if;
      failure := case
        when booked.is_cancelled then 'Prenotazione annullata.'
        when booked.business_unit_id is null or exists (select 1 from public.business_unit_internal_suppliers i
          where i.business_unit_id = booked.business_unit_id and i.supplier_id = supplier) then 'Movimento non saldabile.'
        when p_kind = 'bulk' and (booked.booking_date is null or booked.booking_date > (now() at time zone 'UTC')::date)
          then 'Prenotazione futura.'
        when paid >= cost then 'Pagamento già registrato.'
      end;
      if failure is not null then
        if p_kind = 'bulk' then
          failures := failures || jsonb_build_array(jsonb_build_object('id', booked.id, 'reason', failure));
        end if;
        continue;
      end if;
      delta := round(cost - paid, 2);
      if p_kind = 'bulk' then
        if (p_input->'selected'->>booked.id::text)::numeric is distinct from delta then
          raise exception using errcode = '22023', message = 'payment_residual_changed';
        end if;
        insert into public.supplier_payments(supplier_id, business_unit_id, amount, payment_date, payment_method, notes)
          values (supplier, booked.business_unit_id, delta, pay_date, method,
            coalesce(note, 'Pagamento massivo prenotazione #' || booked.id))
          returning id into movement_id;
          movements := movements || jsonb_build_array(jsonb_build_object('booking_id', booked.id, 'id', movement_id));
        settled := array_append(settled, booked.id);
      else
        exit when remaining = 0;
        delta := least(delta, remaining);
        remaining := remaining - delta;
      end if;
      update public.bookings set supplier_amount_paid = paid + delta,
        supplier_payment_status = case when paid + delta >= cost then 'paid' else 'partial' end
        where id = booked.id;
    end loop;

    if p_kind = 'payment' then
      if remaining <> 0 then
        raise exception using errcode = '22023', message = 'payment_exceeds_residual';
      end if;
      insert into public.supplier_payments(supplier_id, business_unit_id, amount, payment_date, payment_method, notes)
        values (supplier, unit, amount, pay_date, method, note);
      outcome := jsonb_build_object('saved', true);
    else
      for booking_id in select i from unnest(ids) i where not exists (
        select 1 where i = any(locked_ids)
      ) loop
        failures := failures || jsonb_build_array(jsonb_build_object('id', booking_id,
          'reason', 'Movimento non trovato o non appartenente al fornitore.'));
      end loop;
      outcome := jsonb_build_object('paid', settled, 'failures', failures);
    end if;
  end if;

  update public.supplier_payment_operations
    set result = outcome || jsonb_build_object('movements', movements) where id = p_id;
  return outcome;
end;
$$;

revoke all on function public.save_supplier_payment_operation(uuid, uuid, text, text, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.save_supplier_payment_operation(uuid, uuid, text, text, jsonb) to service_role;

commit;
