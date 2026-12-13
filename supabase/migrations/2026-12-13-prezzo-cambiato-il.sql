-- Listino: il giorno in cui è cambiato il prezzo di un prodotto (maJarvis, issue 66 di Jarvis). Andrea il 13/12
-- ha scelto «una data "prezzo cambiato il", scritta da sola dal database quando cambia un prezzo»: il riquadro
-- Listino di maJarvis conta i prezzi cambiati nell'ultima settimana, da oggi in poi. Il prezzo di prima non si
-- tiene, come oggi.
-- Una colonna nuova, vuota per tutte le righe che ci sono, e una regola che la scrive. Nessun dato esistente cambia:
-- la parola «update» qui sotto è solo il momento in cui la regola scatta (quando si salva una riga).
-- approvato da Andrea
-- (scelta 1 spuntata da Andrea su Jarvis #46 il 13/12/2026; il testo esatto di questo file lo approva unendo la PR)
-- Se un'altra transazione tiene la tabella, meglio fallire dopo 5 secondi che far aspettare il sito.
set local lock_timeout = '5s';
alter table listino.listino_prezzi_raw add column if not exists prezzo_cambiato_il timestamptz;

-- La scrive solo il database: un prezzo che passa da un numero a un altro numero la porta ad adesso; il primo
-- prezzo di un prodotto che non lo aveva, un prezzo tolto o illeggibile non contano. Qualunque altro valore
-- mandato dal sito o dall'API viene ignorato.
create or replace function listino.segna_prezzo_cambiato()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    new.prezzo_cambiato_il := null;
  elsif old.prezzo_valore is not null and new.prezzo_valore is not null and new.prezzo_valore <> old.prezzo_valore then
    new.prezzo_cambiato_il := now();
  else
    new.prezzo_cambiato_il := old.prezzo_cambiato_il;
  end if;
  return new;
end;
$$;

create or replace trigger trg_listino_prezzo_cambiato
before insert or update on listino.listino_prezzi_raw
for each row execute function listino.segna_prezzo_cambiato();
