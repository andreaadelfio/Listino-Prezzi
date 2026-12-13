// Legge con Gemini la foto di un'etichetta di prezzo o di uno scontrino (lo capisce Gemini).
//   etichetta: {tipo: "etichetta", product, price, marca, formato, storeName, categoryName}: il sito riempie il form
//   scontrino: {tipo: "scontrino", storeName, righe: [{testo, prodotto, esistente, price, marca, formato, categoryName}]}:
//              il sito mostra una finestrella da confermare. Il salvataggio resta sempre manuale.
//
// Richiesta: POST multipart con "image" (la foto) e, facoltativi, "categorie", "store" e "prodotti"
// (JSON con i nomi gia' presenti nel listino, cosi' Gemini sceglie fra quelli invece di inventarne).
//
// Secret: GEMINI_API_KEY (lo stesso di MyBody, che sta nello stesso progetto Supabase).

declare const Deno: { serve: (h: (r: Request) => Promise<Response>) => void; env: { get: (k: string) => string | undefined } };

// Prima il Flash piu' recente: abbina meglio le righe abbreviate dello scontrino ai prodotti (con
// Flash-Lite "SALVASLIP" diventava "Salviette umide"); poi altri modelli di riserva, ognuno con
// capacita' sua (quando uno e' sovraccarico, 503, gli altri spesso no). Nomi fissi: vanno
// aggiornati quando Google li ritira (elenco: https://aistudio.google.com/docs/models).
const MODELLI = ["gemini-flash-latest", "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];
// Uno scontrino lungo richiede piu' lettura: al massimo 25 secondi a modello e 55 in tutto, il sito ne aspetta 60
const TEMPO_GEMINI = 25 * 1000;
const TEMPO_TOTALE = 55 * 1000;

// Peso massimo della foto: il sito ne manda al massimo ~1,5 MB, oltre i 3 MB non e' una sua richiesta
const MAX_FOTO_BYTES = 3 * 1024 * 1024;
// Foto lette al giorno (giorno italiano), tutte insieme: oltre, Gemini non viene chiamato
const MAX_FOTO_AL_GIORNO = 200;
// Origini da cui il sito e' servito. Vuoto = chiunque (come prima). Un'origine sbagliata bloccherebbe
// l'app: va riempita (es. ["https://utente.github.io"]) solo con l'indirizzo vero, vedi il rapporto.
const ORIGINI_AMMESSE: string[] = [];

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};

const CAMPI_PREZZO = {
  quantita: { type: "number", description: "peso, volume o numero di pezzi solo se e' scritto (es. 500 per '500ml', 400 per 'G400', 500 per '250GX2', 0.532 per '0,532 kg' della roba pesata); 0 se non e' scritto, senza indovinare" },
  unita: { type: "string", enum: ["g", "kg", "ml", "cl", "l", "pz", "nessuna"], description: "l'unita' della quantita ('nessuna' se non c'e')" },
  prezzo_unitario: { type: "number", description: "il prezzo al kg o al litro se e' stampato (es. 3.96 per '1 L = 3.96', 1.79 per '0,532 kg x 1,79 €/kg'); 0 se non c'e'" }
};

const MARCA = { type: "string", description: "la marca solo se e' scritta (es. 'Granarolo', 'Barilla'), con maiuscole normali anche se stampata tutta maiuscola; vuoto se non c'e', senza indovinare" };

const SCHEMA_RISPOSTA = {
  type: "object",
  properties: {
    tipo: { type: "string", enum: ["etichetta", "scontrino"], description: "etichetta di prezzo (scaffale o prodotto) o scontrino della spesa" },
    righe: {
      type: "array",
      description: "solo per lo scontrino: un elemento per ogni prodotto comprato. Niente sconti, cauzione, totali, sacchetti, pagamento o righe che non sono prodotti",
      items: {
        type: "object",
        properties: {
          testo: { type: "string", description: "la riga com'e' scritta sullo scontrino, tutta: nome, quantita' e prezzo (es. 'POMODORINI FF G400 2 X 1,39 2,78'); per la roba pesata anche la riga del peso (es. 'ZUCCHINE BIO 0,532 kg x 2,49 EUR/kg 1,32')" },
          prodotto: { type: "string", description: "il nome esatto di uno dei prodotti dati solo se e' lo stesso articolo (stesso tipo e, se il nome la dice, stessa marca); altrimenti un nome breve in italiano, al massimo 4 parole, che dica cos'e' (es. 'Filetti di sgombro'), mai il nome di una categoria" },
          esistente: { type: "boolean", description: "true solo se prodotto e' uno dei nomi dati; nel dubbio false" },
          marca: MARCA,
          a_peso: { type: "boolean", description: "true se si confronta al kg: frutta, verdura, carne, pesce, formaggi e altro venduto sfuso o in confezioni di peso variabile" },
          prezzo: { type: "number", description: "prezzo di un pezzo in euro, senza sconti (per '2 x 1,29' e' 1.29); per la roba pesata il totale della riga" },
          ...CAMPI_PREZZO,
          categoria: { type: "string", description: "una delle categorie date, quella piu' adatta; vuoto se nessuna va bene" }
        },
        required: ["testo", "prodotto", "esistente", "marca", "a_peso", "prezzo", "quantita", "unita", "prezzo_unitario", "categoria"]
      }
    },
    prodotto: { type: "string", description: "nome breve del prodotto in italiano, al massimo 4 parole (traduci se l'etichetta e' in un'altra lingua), come in una lista della spesa: cosa e', piu' la marca solo se conta; niente elenchi di gusti, peso o descrizioni (es. 'Yogurt greco Pam', 'Succo ananas mango'); vuoto se non si legge" },
    marca: MARCA,
    prezzo: { type: "number", description: "solo etichetta: il prezzo grande della confezione in euro, senza cauzione o vuoto a rendere (Statiegeld, Pfand); 0 se non si legge" },
    ...CAMPI_PREZZO,
    store: { type: "string", description: "il negozio, se si capisce (per lo scontrino dall'intestazione o dalla ragione sociale); preferisci uno dei nomi dati, altrimenti solo il nome dell'insegna (es. 'Coop' per 'COOP ALLEANZA 3.0 SOC. COOP.'), senza citta' o forma societaria. Vuoto se non si capisce" },
    categoria: { type: "string", description: "una delle categorie date, quella piu' adatta al prodotto; vuoto se nessuna va bene" }
  },
  required: ["tipo", "righe", "prodotto", "marca", "prezzo", "quantita", "unita", "prezzo_unitario", "store", "categoria"]
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders }
  });
}

function base64(byte: Uint8Array) {
  let testo = "";
  for (let i = 0; i < byte.length; i += 0x8000) testo += String.fromCharCode(...byte.subarray(i, i + 0x8000));
  return btoa(testo);
}

// Il prezzo come nel listino: al kg o al litro se si conosce peso o volume (quello stampato, se
// c'e', altrimenti calcolato), "4,99€/36pz" per le confezioni a pezzi, altrimenti quello della confezione
const IN_KG_O_L: Record<string, [number, string]> = { g: [1000, "kg"], kg: [1, "kg"], ml: [1000, "l"], cl: [100, "l"], l: [1, "l"] };
const euro = (valore: number) => valore.toFixed(2).replace(".", ",");

export function prezzoDaListino(prezzo: number, quantita: number, unita: string, prezzoUnitario: number) {
  const misura = IN_KG_O_L[unita];
  if (misura && prezzoUnitario > 0) return `${euro(prezzoUnitario)}€/${misura[1]}`;
  if (misura && prezzo > 0 && quantita > 0) return `${euro(prezzo * misura[0] / quantita)}€/${misura[1]}`;
  if (prezzo > 0 && unita === "pz" && quantita > 1) return `${euro(prezzo)}€/${quantita}pz`;
  return prezzo > 0 ? `${euro(prezzo)}€` : "";
}

// Il formato della confezione per la colonna formato ("500 g", "0,75 l", "20 pz"): la quantita' letta,
// vuoto se non c'e' o se e' un pezzo solo
export function formatoDaLettura(quantita: number, unita: string) {
  if (!(quantita > 0) || !(unita in IN_KG_O_L || unita === "pz") || (unita === "pz" && quantita < 2)) return "";
  return `${String(quantita).replace(".", ",")} ${unita}`;
}

const prezzoDi = (letto: Record<string, unknown>) => prezzoDaListino(Number(letto.prezzo) || 0,
  Number(letto.quantita) || 0, String(letto.unita || ""), Number(letto.prezzo_unitario) || 0);

// La risposta per il sito, a partire da quello che ha letto Gemini
export function rispostaDaLettura(letto: Record<string, any>) {
  const storeName = String(letto.store || "").trim();
  if (letto.tipo === "scontrino") {
    const righe = (Array.isArray(letto.righe) ? letto.righe : []).map((riga: Record<string, unknown>) => {
      const price = prezzoDi(riga);
      // Venduto a peso ma senza prezzo al kg: il totale della riga non dice quanto costa. Gemini
      // non sempre lo riconosce (ZUCCHINE BIO 2,18 con a_peso false), quindi vale anche la categoria
      const aPeso = Boolean(riga.a_peso) || /frutta|verdura|carne|pesce/i.test(String(riga.categoria || ""));
      const incompleto = aPeso && !/€\/kg$/.test(price);
      return {
        testo: String(riga.testo || "").trim(),
        prodotto: String(riga.prodotto || "").trim(),
        esistente: Boolean(riga.esistente),
        price: incompleto ? "" : price,
        incompleto,
        marca: String(riga.marca || "").trim(),
        // Per la roba pesata (a_peso, o "0,532 kg x 2,49 EUR/kg") la quantita' e' quanto si e' comprato,
        // non il formato di una confezione; la vaschetta di pomodorini da 400 g invece lo e'
        formato: riga.a_peso || Number(riga.prezzo_unitario) > 0 ? "" : formatoDaLettura(Number(riga.quantita) || 0, String(riga.unita || "")),
        categoryName: String(riga.categoria || "").trim()
      };
    });
    return { tipo: "scontrino", storeName, righe };
  }
  return {
    tipo: "etichetta",
    product: String(letto.prodotto || "").trim(),
    price: prezzoDi(letto),
    marca: String(letto.marca || "").trim(),
    formato: formatoDaLettura(Number(letto.quantita) || 0, String(letto.unita || "")),
    storeName,
    categoryName: String(letto.categoria || "").trim()
  };
}

function nomi(valore: FormDataEntryValue | null) {
  try {
    const lista = JSON.parse(String(valore || "[]"));
    return Array.isArray(lista) ? lista.map(String).filter(Boolean).slice(0, 1000) : [];
  } catch {
    return [];
  }
}

// Prenota una foto sul contatore del giorno (listino.prenota_foto): 0 = prenotata, altrimenti i secondi
// da aspettare. Se il database non risponde la foto passa (meglio spendere una foto che bloccare l'app).
export async function prenotaFoto(): Promise<number> {
  const url = Deno.env.get("SUPABASE_URL");
  const chiave = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !chiave) return 0;
  try {
    const risposta = await fetch(`${url}/rest/v1/rpc/prenota_foto`, {
      method: "POST",
      headers: { apikey: chiave, Authorization: `Bearer ${chiave}`, "Content-Type": "application/json", "Content-Profile": "listino" },
      body: JSON.stringify({ tetto: MAX_FOTO_AL_GIORNO }),
      signal: AbortSignal.timeout(5000)
    });
    const secondi = await risposta.json();
    if (risposta.ok && Number.isInteger(secondi)) return secondi;
    console.error(JSON.stringify({ contatore: "non disponibile", stato: risposta.status }));
  } catch {
    console.error(JSON.stringify({ contatore: "non raggiungibile" }));
  }
  return 0;
}

// Il primo modello che risponde; quota finita, modello ritirato, sovraccarico o lentezza: il prossimo,
// subito (Andrea sta aspettando: un altro modello risponde prima di una riprova sullo stesso)
const MOTIVI: Record<number, string> = { 404: "non disponibile", 429: "quota finita", 500: "sovraccarico", 503: "sovraccarico", 504: "sovraccarico" };

async function chiediAGemini(richiesta: string) {
  const errori: string[] = [];
  const fine = Date.now() + TEMPO_TOTALE;
  for (const modello of MODELLI) {
    const tempo = Math.min(TEMPO_GEMINI, fine - Date.now());
    if (tempo < 3000) break;
    let gemini: Response;
    const inizio = Date.now();
    try {
      gemini = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modello}:generateContent`, {
        method: "POST",
        headers: { "x-goog-api-key": Deno.env.get("GEMINI_API_KEY") || "", "Content-Type": "application/json" },
        body: richiesta,
        signal: AbortSignal.timeout(tempo)
      });
    } catch (errore) {
      errori.push(`${modello}: ${(errore as Error).name === "TimeoutError" ? "troppo lento" : "rete"}`);
      continue;
    }
    const risposta = await gemini.json().catch(() => ({}));
    if (gemini.ok) {
      // Solo numeri: niente foto e niente nomi di prodotti
      const t = risposta?.usageMetadata || {};
      console.log(JSON.stringify({ modello, secondi: Number(((Date.now() - inizio) / 1000).toFixed(1)),
        token_ingresso: t.promptTokenCount, token_uscita: t.candidatesTokenCount, token_ragionamento: t.thoughtsTokenCount, token_totali: t.totalTokenCount }));
      return risposta;
    }
    errori.push(`${modello}: ${MOTIVI[gemini.status] || `${gemini.status} ${(risposta?.error?.message || "").slice(0, 200)}`}`);
    if (!MOTIVI[gemini.status]) break;
  }
  const tuttiOccupati = errori.length && errori.every((errore) => /sovraccarico|troppo lento/.test(errore));
  throw new Error(tuttiOccupati
    ? `Gemini e' sovraccarico in questo momento, riprova tra qualche minuto (${errori.join("; ")}).`
    : `Gemini non disponibile (${errori.join("; ")}).`);
}

Deno.serve(async (request) => {
  const origine = request.headers.get("origin") || "";
  if (ORIGINI_AMMESSE.length) {
    // Un'origine non ammessa non riceve l'intestazione CORS: il browser blocca la risposta
    corsHeaders["Access-Control-Allow-Origin"] = ORIGINI_AMMESSE.includes(origine) ? origine : ORIGINI_AMMESSE[0];
    corsHeaders["Vary"] = "Origin";
    if (origine && !ORIGINI_AMMESSE.includes(origine)) return jsonResponse({ error: "Richiesta non ammessa da questo indirizzo." }, 403);
  }
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return jsonResponse({ error: "Metodo non supportato." }, 405);
  }
  if (!Deno.env.get("GEMINI_API_KEY")) {
    return jsonResponse({ error: "Configurazione mancante: GEMINI_API_KEY non trovata nei secret Supabase." }, 500);
  }

  // Si rifiuta prima di leggere il corpo; 64 KB in piu' per i campi di testo
  if (Number(request.headers.get("content-length")) > MAX_FOTO_BYTES + 64 * 1024) {
    return jsonResponse({ error: "La foto e' troppo pesante da leggere. Scattane una piu' leggera e riprova." }, 413);
  }

  try {
    const formData = await request.formData();
    const image = formData.get("image");
    if (!(image instanceof File)) {
      return jsonResponse({ error: "Immagine mancante." }, 400);
    }
    if (!String(image.type || "").startsWith("image/")) {
      return jsonResponse({ error: "Formato immagine non supportato." }, 400);
    }
    if (image.size > MAX_FOTO_BYTES) {
      return jsonResponse({ error: "La foto e' troppo pesante da leggere. Scattane una piu' leggera e riprova." }, 413);
    }
    const attesa = await prenotaFoto();
    if (attesa > 0) {
      const ore = Math.ceil(attesa / 3600);
      return new Response(JSON.stringify({ error: `Per oggi le foto sono finite. Riprova fra circa ${ore} ${ore === 1 ? "ora" : "ore"}, oppure scrivi il prodotto a mano.`, riprova_tra_secondi: attesa }), {
        status: 429, headers: { "Content-Type": "application/json", "Retry-After": String(attesa), ...corsHeaders }
      });
    }

    const categorie = nomi(formData.get("categorie"));
    const store = nomi(formData.get("store"));
    const prodotti = nomi(formData.get("prodotti"));
    const istruzioni = [
      "E' la foto di un'etichetta di prezzo (scaffale o prodotto) o di uno scontrino della spesa. Leggi i dati per un listino prezzi personale.",
      "Etichetta: compila prodotto, marca, prezzo, quantita, unita, prezzo_unitario; righe vuoto. Scontrino: compila righe e store; gli altri campi vuoti o 0.",
      "Scontrino: abbina una riga a un prodotto dato solo se e' lo stesso articolo, altrimenti e' nuovo; per un prodotto nuovo usa un nome che dica cos'e', mai il nome di una categoria; peso o volume solo se e' scritto sulla riga, senza indovinare.",
      categorie.length ? `Categorie possibili: ${categorie.join(", ")}.` : "",
      store.length ? `Negozi gia' nel listino: ${store.join(", ")}.` : "",
      prodotti.length ? `Prodotti gia' nel listino: ${prodotti.join(", ")}.` : ""
    ].filter(Boolean).join("\n");

    const risposta = await chiediAGemini(JSON.stringify({
      contents: [{ parts: [
        { inline_data: { mime_type: image.type, data: base64(new Uint8Array(await image.arrayBuffer())) } },
        { text: istruzioni }
      ] }],
      generationConfig: { responseMimeType: "application/json", responseSchema: SCHEMA_RISPOSTA, temperature: 0 }
    }));
    return jsonResponse(rispostaDaLettura(JSON.parse(risposta.candidates?.[0]?.content?.parts?.[0]?.text || "{}")));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Errore inatteso durante l'analisi.";
    return jsonResponse({ error: message }, 502);
  }
});
