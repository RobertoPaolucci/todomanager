
-- Security hardening for exposed business-unit tables and six dependent views.
-- Preserve privileged backend access; public client roles receive no direct access.
ALTER TABLE public.business_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_unit_internal_suppliers ENABLE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES ON TABLE
  public.business_units,
  public.business_unit_internal_suppliers
FROM PUBLIC, anon, authenticated;

GRANT ALL PRIVILEGES ON TABLE
  public.business_units,
  public.business_unit_internal_suppliers
TO service_role;

-- Enforce invoker permissions and row policies on every exposed business-unit view.
ALTER VIEW public.v_internal_supplier_rules SET (security_invoker = true);
ALTER VIEW public.v_booking_supplier_flags SET (security_invoker = true);
ALTER VIEW public.v_fmdq_bookings SET (security_invoker = true);
ALTER VIEW public.v_fmdq_supplier_payments SET (security_invoker = true);
ALTER VIEW public.v_todointheworld_bookings SET (security_invoker = true);
ALTER VIEW public.v_todointheworld_supplier_payments SET (security_invoker = true);

REVOKE ALL PRIVILEGES ON TABLE
  public.v_internal_supplier_rules,
  public.v_booking_supplier_flags,
  public.v_fmdq_bookings,
  public.v_fmdq_supplier_payments,
  public.v_todointheworld_bookings,
  public.v_todointheworld_supplier_payments
FROM PUBLIC, anon, authenticated;

GRANT ALL PRIVILEGES ON TABLE
  public.v_internal_supplier_rules,
  public.v_booking_supplier_flags,
  public.v_fmdq_bookings,
  public.v_fmdq_supplier_payments,
  public.v_todointheworld_bookings,
  public.v_todointheworld_supplier_payments
TO service_role;
