// Il service worker con cache, rete e eventi finti
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

function avvia({ rete }) {
  const gestori = {};
  const archivio = new Map();
  const cache = {
    match: async (richiesta) => archivio.get(richiesta.url),
    put: async (richiesta, risposta) => { archivio.set(richiesta.url, risposta); },
    addAll: async (richieste) => { for (const r of richieste) archivio.set(new URL(r.url).href, await rete(r)); }
  };
  const chiamateRete = [];
  const contesto = {
    URL, Promise,
    // nel browser gli indirizzi relativi si risolvono rispetto al sito
    Request: class extends Request { constructor(u, o) { super(typeof u === "string" ? new URL(u, "https://sito.test/").href : u, o); } },
    self: { addEventListener: (nome, f) => { gestori[nome] = f; }, location: new URL("https://sito.test/"), registration: { scope: "https://sito.test/" }, skipWaiting() {}, clients: { claim() {} } },
    caches: { open: async () => cache, keys: async () => [], delete: async () => true },
    fetch: async (r) => { chiamateRete.push(r); return rete(r); }
  };
  vm.runInNewContext(readFileSync(new URL("../service-worker.js", import.meta.url), "utf8"), contesto);
  const richiedi = async (percorso) => {
    const attese = [];
    let risposta;
    gestori.fetch({ request: new Request("https://sito.test" + percorso), waitUntil: (p) => attese.push(p), respondWith: (p) => { risposta = p; } });
    const r = await risposta;
    await Promise.all(attese);
    return r;
  };
  return { gestori, archivio, chiamateRete, richiedi, installa: () => { const a = []; gestori.install({ waitUntil: (p) => a.push(p) }); return Promise.all(a); } };
}

const risposta = (testo) => ({ ok: true, text: async () => testo, clone() { return this; } });

test("con la copia salvata risponde subito e aggiorna dopo; senza rete l'app parte lo stesso", async () => {
  let versione = "vecchio";
  let giu = false;
  const sw = avvia({ rete: async () => { if (giu) throw new TypeError("offline"); return risposta(versione); } });
  await sw.installa();
  versione = "nuovo";
  assert.equal(await (await sw.richiedi("/assets/app.js")).text(), "vecchio"); // subito la copia
  assert.equal(await (await sw.richiedi("/assets/app.js")).text(), "nuovo");   // la volta dopo, la nuova
  giu = true;
  assert.equal(await (await sw.richiedi("/assets/vendor/supabase-2.118.0.js")).text(), "vecchio"); // libreria del database senza rete
  assert.equal(await (await sw.richiedi("/index.html")).text(), "vecchio");
});

test("un file non ancora salvato arriva dalla rete", async () => {
  const sw = avvia({ rete: async () => risposta("da rete") });
  assert.equal(await (await sw.richiedi("/assets/app/dati.js")).text(), "da rete");
});

test("la libreria del database e il modulo delle letture sono nella cache dell'installazione", async () => {
  const sw = avvia({ rete: async () => risposta("x") });
  await sw.installa();
  assert.ok([...sw.archivio.keys()].some((k) => k.endsWith("/assets/vendor/supabase-2.118.0.js")));
  assert.ok([...sw.archivio.keys()].some((k) => k.endsWith("/assets/app/dati.js")));
});

test("index.html usa la copia della libreria, non il sito esterno", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.ok(!/<script[^>]+cdn\.jsdelivr/.test(html));
  assert.ok(/<script src="\.\/assets\/vendor\/supabase-2\.118\.0\.js">/.test(html));
});
