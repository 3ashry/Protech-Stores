-- Rule (Dec 2026): confirmed orders go to the preparation center automatically
-- only when Bosta rates the customer Medium or High. The WhatsApp confirm and the
-- dashboard phone-confirm apply it at confirmation time. This trigger covers the
-- other order of events: the customer confirmed first (order held), and the
-- Medium/High rating arrives later from the Bosta check -> send it to prep now.
create or replace function public.orders_bosta_auto_prep()
returns trigger language plpgsql as $$
begin
  if (new.bosta_ranking->>'level') in ('medium','high')
     and coalesce(old.bosta_ranking->>'level','') not in ('medium','high')
     and new.customer_confirmed is true
     and new.status = 'Processing'
     and new.sent_to_picker_at is null
     and new.picker_prepared_at is null
     and new.cancel_stage is null then
    new.sent_to_picker_at := now();
    -- the confirmed_at_prep trigger only fires when the UPDATE itself sets
    -- sent_to_picker_at, so stamp it here too
    if new.confirmed_at_prep is null then new.confirmed_at_prep := true; end if;
  end if;
  return new;
end $$;

drop trigger if exists orders_bosta_auto_prep on public.orders;
create trigger orders_bosta_auto_prep
before update of bosta_ranking on public.orders
for each row execute function public.orders_bosta_auto_prep();
