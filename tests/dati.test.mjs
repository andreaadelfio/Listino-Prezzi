// Letture del database con un client finto: contano le richieste e verificano che partano insieme
import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchListinoData, fetchRows, MAX_RIGHE } from "../assets/app/dati.js";

function clientFinto({ righe = 3, guasto = null } = {}) {
  const log = { richieste: [], inCorso: 0, massimoInsieme: 0 };
  const client = {
    from(tabella) {
      let intervallo = null;
      const q = { select: () => q, eq: () => q, order: () => q, not: () => q, limit: () => q,
        range: (da, a) => { intervallo = [da, a]; return q; },
        then(ok, ko) {
          log.richieste.push(tabella);
          log.inCorso += 1;
          log.massimoInsieme = Math.max(log.massimoInsieme, log.inCorso);
          return new Promise((r) => setTimeout(r, 5)).then(() => {
            log.inCorso -= 1;
            if (tabella === guasto) return { data: null, error: new Error("rete") };
            if (tabella === "listino_prezzi_raw") {
              const tutte = Array.from({ length: righe }, (_, i) => ({ id: i }));
              return { data: intervallo ? tutte.slice(intervallo[0], intervallo[1] + 1) : tutte, error: null };
            }
            return { data: [{ id: 1, word: "latte" }], error: null };
          }).then(ok, ko);
        } };
      return q;
    }
  };
  return { client, log };
}

test("all'avvio e dopo un salvataggio: 4 richieste, tutte insieme", async () => {
  const { client, log } = clientFinto();
  const dati = await fetchListinoData(client, "Andrea");
  assert.equal(log.richieste.length, 4);
  assert.equal(log.massimoInsieme, 4); // prima: 1 alla volta
  assert.equal(dati.rows.length, 3);
});

test("se il vocabolario manca il listino si vede lo stesso", async () => {
  const { client } = clientFinto({ guasto: "product_vocabulary" });
  const dati = await fetchListinoData(client, "Andrea");
  assert.equal(dati.rows.length, 3);
  assert.deepEqual(dati.vocabulary, []);
  assert.ok(dati.vocabularyError);
});

test("se le righe mancano la lettura fallisce (l'app ripiega sul listino salvato)", async () => {
  const { client } = clientFinto({ guasto: "listino_prezzi_raw" });
  await assert.rejects(fetchListinoData(client, "Andrea"), /rete/);
});

test("oltre il tetto di una lettura le righe si leggono a pagine, nessuna sparisce", async () => {
  const { client, log } = clientFinto({ righe: MAX_RIGHE + 5 });
  const { righe, pagine } = await fetchRows(client, "Andrea");
  assert.equal(righe.length, MAX_RIGHE + 5);
  assert.equal(pagine, 2);
  assert.equal(log.richieste.length, 2);
});

test("esattamente al tetto: una pagina in piu' vuota, nessuna riga persa", async () => {
  const { client } = clientFinto({ righe: MAX_RIGHE });
  const { righe, pagine } = await fetchRows(client, "Andrea");
  assert.equal(righe.length, MAX_RIGHE);
  assert.equal(pagine, 2);
});
