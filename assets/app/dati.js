// Letture dal database (solo richieste, niente schermo): servono sia all'app sia ai test con un database finto.
export const MAX_RIGHE = 1000; // tetto di una lettura di PostgREST: oltre, si legge a pagine
export const MAX_PAROLE = 2000;

const COLONNE_RIGHE = "id, selected, is_scratched, quantity, prodotto, retailer_id, category_id, prezzo, formato, marca, created_at, owner";

export async function fetchStores(client, owner) {
  const { data, error } = await client.from("retailers").select("id, name, owner, is_default")
    .eq("owner", owner).order("is_default", { ascending: false }).order("name", { ascending: true });
  if (error) throw error;
  return data || [];
}

export async function fetchCategories(client, owner) {
  const { data, error } = await client.from("categories").select("id, name, icon, owner")
    .eq("owner", owner).order("name", { ascending: true });
  if (error) throw error;
  return data || [];
}

export async function fetchVocabulary(client, owner) {
  const { data, error } = await client.from("product_vocabulary").select("word")
    .eq("owner", owner).order("word", { ascending: true }).limit(MAX_PAROLE);
  if (error) throw error;
  return data || [];
}

// Legge a pagine da MAX_RIGHE: oltre il tetto nessun prodotto sparisce in silenzio.
// Restituisce { righe, pagine }; con pagine > 1 il listino ha superato il tetto di una sola lettura.
export async function fetchRows(client, owner) {
  const righe = [];
  let pagine = 0;
  for (;;) {
    const { data, error } = await client.from("listino_prezzi_raw").select(COLONNE_RIGHE)
      .eq("owner", owner).order("created_at", { ascending: false }).order("id", { ascending: false })
      .range(righe.length, righe.length + MAX_RIGHE - 1);
    if (error) throw error;
    pagine += 1;
    righe.push(...(data || []));
    if ((data || []).length < MAX_RIGHE) return { righe, pagine };
  }
}

// Quattro letture insieme (prima erano in fila). Stores, categorie e righe servono per mostrare il
// listino: se una manca la funzione fallisce e l'app ripiega sul listino salvato. Il vocabolario serve
// solo ai suggerimenti: se manca, il listino si vede lo stesso e `vocabularyError` lo segnala.
export async function fetchListinoData(client, owner) {
  const [stores, categories, vocabulary, rows] = await Promise.allSettled([
    fetchStores(client, owner), fetchCategories(client, owner), fetchVocabulary(client, owner), fetchRows(client, owner)
  ]);
  for (const essenziale of [stores, categories, rows]) {
    if (essenziale.status === "rejected") throw essenziale.reason;
  }
  return {
    stores: stores.value,
    categories: categories.value,
    vocabulary: vocabulary.status === "fulfilled" ? vocabulary.value : [],
    vocabularyError: vocabulary.status === "rejected" ? vocabulary.reason : null,
    rows: rows.value.righe,
    pages: rows.value.pagine
  };
}

// I nomi degli owner: sono pochi (una riga per Store), ma il database non sa dare "i valori diversi",
// quindi si leggono tutte le righe dei due elenchi. Per questo l'app lo fa solo quando serve.
export async function fetchOwnerNames(client) {
  const [stores, rows] = await Promise.all([
    client.from("retailers").select("owner").not("owner", "is", null).limit(MAX_RIGHE),
    client.from("listino_prezzi_raw").select("owner").not("owner", "is", null).limit(MAX_RIGHE)
  ]);
  if (stores.error) throw stores.error;
  if (rows.error) throw rows.error;
  return [...(stores.data || []), ...(rows.data || [])].map((row) => row.owner);
}
