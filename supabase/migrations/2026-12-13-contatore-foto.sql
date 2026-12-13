-- Contatore delle foto lette da Gemini (tetto giornaliero della funzione extract-price-label).
-- Solo inserimenti: una riga per foto. La funzione conta quelle di oggi (giorno italiano) e,
-- se sotto il tetto, ne aggiunge una; restituisce 0 se la foto e' prenotata, altrimenti i secondi
-- fino a mezzanotte. Ci arriva solo la funzione (service_role): anon e authenticated no.
create table if not exists listino.foto_lette (
  id bigint generated always as identity primary key,
  letta_il timestamptz not null default now()
);
alter table listino.foto_lette enable row level security;
revoke all on listino.foto_lette from anon, authenticated;
grant all on listino.foto_lette to service_role;

create or replace function listino.prenota_foto(tetto int)
returns int
language plpgsql
security definer
set search_path = listino, pg_temp
as $$
declare
  inizio timestamptz := date_trunc('day', now() at time zone 'Europe/Rome') at time zone 'Europe/Rome';
  gia int;
begin
  perform pg_advisory_xact_lock(hashtext('listino.prenota_foto'));
  select count(*) into gia from listino.foto_lette where letta_il >= inizio;
  if gia >= tetto then
    return greatest(1, ceil(extract(epoch from (inizio + interval '1 day' - now())))::int);
  end if;
  insert into listino.foto_lette default values;
  return 0;
end;
$$;
revoke all on function listino.prenota_foto(int) from public, anon, authenticated;
grant execute on function listino.prenota_foto(int) to service_role;
