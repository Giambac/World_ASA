/**
 * BeliefBase — rappresenta l'insieme delle credenze dell'agente sul mondo.
 *
 * Nel modello BDI (Rao & Georgeff, 1995) le belief sono la componente
 * *informativa*: ciò che l'agente "crede" essere vero del mondo in un
 * dato istante, derivato dai percetti. Le belief non sono la verità
 * oggettiva del mondo — possono essere obsolete o errate (fog of war,
 * latenza di rete, lockstep deterministico non ancora replicato). Il
 * resto dell'architettura BDI (Desire/Intention/Plan) prende decisioni
 * *esclusivamente* a partire da questa base: chi la interroga deve
 * dunque pensarla come una "vista del mondo", non come uno stato
 * autoritativo di gioco.
 *
 * Responsabilità (coerenti con la fase 3 del brief):
 *   - Mantenere lo stato dell'agente (`self`) e dei giocatori visti
 *     (`players`), la mappa compatta (`map`), gli oggetti in movimento
 *     (`inFlight`) e il tick corrente.
 *   - Aggiornarsi tramite `update(percepts)`: i percepti arrivano da
 *     `GameClient` passando per `Agent`, che li normalizza. BeliefBase
 *     non decide nulla, è *data-only*.
 *   - Esporre belief *derivate* (es. `isUnderAttack`, `frontlineTiles`,
 *     `threatLevel`) come funzioni pure dello stato: sono ricalcolate
 *     con lazy-caching invalidato ad ogni `update()`. Il caching evita
 *     di pagare ogni tick il costo di scansioni sulla mappa quando
 *     più moduli (deliberation, logging) chiedono la stessa belief.
 *   - Permettere estensioni via `addDerived(name, fn)`: un plan o un
 *     desire può registrare belief ausiliarie senza modificare la classe.
 *
 * Principio di design: nessuna stringa specifica di OpenFront vive qui.
 * Le categorie "boats" e "missiles" arrivano già pronte dentro `percepts`:
 * è l'`Agent` (in `src/domain/`) a classificare i `UnitUpdate` grezzi del
 * protocollo. Così la BeliefBase resta riusabile in un altro dominio.
 *
 * Riferimenti:
 *   - Rao & Georgeff (1995), §2.1 "Belief", §3 "The Abstract Interpreter".
 *   - Wooldridge (2009), cap. 4.4 "The Belief/Desire/Intention Model".
 *   - Bratman (1987), cap. 2: intention come commitment alimentato dalle belief.
 */

/**
 * Schema del percetto consumato da `update(percepts)`.
 * Tutti i campi sono opzionali: la BeliefBase è tollerante agli update
 * parziali (utile col protocollo lockstep, dove molti dati vanno ricostruiti).
 *
 * @typedef {Object} PlayerPercept
 * @property {string} id
 * @property {number} [troops]
 * @property {number} [gold]
 * @property {number} [territoryTiles]
 * @property {number} [cities]
 * @property {number} [ports]
 * @property {number} [samSites]
 * @property {number} [missileSilos]
 * @property {string[]} [alliances]
 * @property {boolean} [isAlive]
 * @property {boolean} [isTraitor]
 * @property {string[]} [embargoes]
 * @property {Array<{targetID:string, troops?:number}>} [outgoingAttacks]
 * @property {Array<{attackerID:string, troops?:number}>} [incomingAttacks]
 *
 * @typedef {Object} MapUpdate
 * @property {number} tile               — indice lineare in [0, width*height)
 * @property {string|null} [owner]       — playerID oppure null = neutro
 * @property {number} [terrain]          — byte terrain (0..255)
 *
 * @typedef {Object} BoatPercept
 * @property {string} [owner]            — playerID del proprietario
 * @property {string} [targetPlayerID]   — playerID del bersaglio, se noto
 * @property {number} [dst]              — tile di destinazione
 * @property {number} [troops]
 * @property {boolean} [retreating]
 *
 * @typedef {Object} MissilePercept
 * @property {string} [owner]
 * @property {string} [targetPlayerID]
 * @property {number} [dst]
 * @property {string} [kind]             — es. "AtomBomb", "HydrogenBomb", "MIRV"…
 *
 * @typedef {Object} Percepts
 * @property {number} [tick]
 * @property {string} [myPlayerID]
 * @property {PlayerPercept} [self]
 * @property {PlayerPercept[]} [players]
 * @property {MapUpdate[]} [mapUpdates]
 * @property {{boats?:BoatPercept[], missiles?:MissilePercept[]}} [inFlight]
 * @property {Array<object>} [events]
 */

/** Indice riservato a "terreno neutro / senza proprietario" nella mappa. */
const NEUTRAL_OWNER_INDEX = 0;

export class BeliefBase {
  /**
   * @param {{mapWidth?:number, mapHeight?:number}} [opts]
   */
  constructor({ mapWidth = 0, mapHeight = 0 } = {}) {
    if (!Number.isFinite(mapWidth) || mapWidth < 0) {
      throw new RangeError("mapWidth deve essere un intero ≥ 0");
    }
    if (!Number.isFinite(mapHeight) || mapHeight < 0) {
      throw new RangeError("mapHeight deve essere un intero ≥ 0");
    }

    /** Turno corrente. Monotono crescente. */
    this.tick = 0;

    /** Vista dell'agente su sé stesso (è anche in `players`). */
    this.self = emptyPlayer(null);

    /** @type {Map<string, object>} tutti i giocatori percepiti. */
    this.players = new Map();

    /**
     * Mappa compatta. `owners[i]` è un indice nell'array `#idxToId`: 0 =
     * neutro, 1..n = playerID. L'uso di Uint16Array limita il memoria
     * footprint (2 byte per tile) e supporta fino a 65 534 giocatori
     * distinti osservati — molto oltre quanto OpenFront permette in una
     * partita (≤ 125 slot, cfr. `maxPlayers` nel lobby config).
     */
    this.map = {
      width: mapWidth,
      height: mapHeight,
      owners: new Uint16Array(mapWidth * mapHeight),
      terrain: new Uint8Array(mapWidth * mapHeight),
    };

    /** Oggetti in volo/navigazione che l'agente considera rilevanti. */
    this.inFlight = { boats: [], missiles: [] };

    /** Eventi discreti dell'ultimo update (alleanze rotte, eliminazioni...). */
    this.lastEvents = [];

    // ---------------- Stato privato ----------------

    /** Indice di compressione playerID → uint16 usato in `map.owners`. */
    this.#idxToId = [null]; // indice 0 riservato al neutro
    this.#idToIdx = new Map();

    /** @type {Map<string, Function>} belief derivate registrate. */
    this.#derived = new Map();

    /** Cache invalidata a ogni update. */
    this.#cache = new Map();

    this.#registerDefaultDerived();
  }

  // -------------------------------------------------------------------
  // API principale
  // -------------------------------------------------------------------

  /**
   * Applica un percetto alla belief base. Gli update sono *shallow-merge*:
   * i campi presenti sovrascrivono, quelli assenti restano come prima.
   * La cache delle derivate viene invalidata in coda all'update.
   *
   * @param {Percepts} percepts
   */
  update(percepts) {
    if (!percepts || typeof percepts !== "object") return;

    if (Number.isFinite(percepts.tick)) this.tick = percepts.tick;

    if (typeof percepts.myPlayerID === "string" && !this.self.id) {
      this.self.id = percepts.myPlayerID;
    }

    if (Array.isArray(percepts.players)) {
      for (const p of percepts.players) this.#mergePlayer(p);
    }

    if (percepts.self) {
      this.#mergePlayer(percepts.self);
      if (!this.self.id && percepts.self.id) this.self.id = percepts.self.id;
    }

    // Sync `self` dalla mappa `players` (se self.id è noto). Questo fa sì
    // che, indipendentemente da come è arrivato l'aggiornamento (come
    // `self` o come entry in `players[]`), la vista di `self` sia sempre
    // coerente con la vista in `players`.
    if (this.self.id && this.players.has(this.self.id)) {
      Object.assign(this.self, this.players.get(this.self.id));
    }

    if (Array.isArray(percepts.mapUpdates)) {
      for (const mu of percepts.mapUpdates) this.#applyMapUpdate(mu);
    }

    if (percepts.inFlight && typeof percepts.inFlight === "object") {
      if (Array.isArray(percepts.inFlight.boats)) {
        this.inFlight.boats = percepts.inFlight.boats.map((b) => ({ ...b }));
      }
      if (Array.isArray(percepts.inFlight.missiles)) {
        this.inFlight.missiles = percepts.inFlight.missiles.map((m) => ({ ...m }));
      }
    }

    this.lastEvents = Array.isArray(percepts.events)
      ? percepts.events.map((e) => ({ ...e }))
      : [];

    this.#cache.clear();
  }

  /**
   * Accesso diretto a un campo della base o a una belief derivata.
   * Le chiavi `self|players|map|inFlight|tick|lastEvents` restituiscono
   * lo stato crudo (riferimenti live, non modificare). Tutte le altre
   * chiavi sono cercate fra le belief derivate registrate — in quel caso
   * `get(name)` equivale a `derive(name)`.
   *
   * @param {string} key
   */
  get(key) {
    switch (key) {
      case "self":
        return this.self;
      case "players":
        return this.players;
      case "map":
        return this.map;
      case "inFlight":
        return this.inFlight;
      case "tick":
        return this.tick;
      case "lastEvents":
        return this.lastEvents;
      default:
        if (this.#derived.has(key)) return this.derive(key);
        return undefined;
    }
  }

  /**
   * Esegue un predicato su uno snapshot consistente della belief. Pensato
   * per domande ad-hoc dalla deliberation o dai test.
   * @template T
   * @param {(snap:object)=>T} predicate
   * @returns {T}
   */
  query(predicate) {
    if (typeof predicate !== "function") {
      throw new TypeError("query(predicate) richiede una funzione");
    }
    return predicate(this.snapshot());
  }

  /**
   * Registra una belief derivata (funzione pura della base).
   * Se `fn.length <= 1` la belief è *parameter-less* e viene cachata
   * finché l'update successivo non invalida la cache. Se `fn.length > 1`
   * la belief è parametrica (es. `threatLevel(playerId)`) e non viene
   * cachata: sta al chiamante evitare di ricomputarla inutilmente.
   *
   * @param {string} name
   * @param {(B:BeliefBase, ...args:any[])=>any} fn
   */
  addDerived(name, fn) {
    if (typeof name !== "string" || !name) {
      throw new TypeError("addDerived: `name` deve essere una stringa non vuota");
    }
    if (typeof fn !== "function") {
      throw new TypeError("addDerived: `fn` deve essere una funzione");
    }
    this.#derived.set(name, fn);
    this.#cache.delete(name);
  }

  /**
   * Calcola o recupera dalla cache una belief derivata.
   * @param {string} name
   * @param  {...any} args
   */
  derive(name, ...args) {
    const fn = this.#derived.get(name);
    if (!fn) throw new Error(`derived belief non registrata: ${name}`);
    const isZeroArg = args.length === 0 && fn.length <= 1;
    if (isZeroArg) {
      const cached = this.#cache.get(name);
      if (cached && cached.tick === this.tick) return cached.value;
      const value = fn(this);
      this.#cache.set(name, { tick: this.tick, value });
      return value;
    }
    return fn(this, ...args);
  }

  /**
   * Snapshot deep-copy (esclusi i TypedArray della mappa, troppo grandi
   * per il logging). Usato da `ExplainLogger` e dai test.
   */
  snapshot() {
    const players = {};
    for (const [id, p] of this.players) players[id] = { ...p };
    return {
      tick: this.tick,
      self: { ...this.self },
      players,
      map: {
        width: this.map.width,
        height: this.map.height,
        ownedTiles: this.#countOwnedTiles(),
      },
      inFlight: {
        boats: this.inFlight.boats.map((b) => ({ ...b })),
        missiles: this.inFlight.missiles.map((m) => ({ ...m })),
      },
      lastEvents: this.lastEvents.map((e) => ({ ...e })),
    };
  }

  /**
   * Dato un tile ritorna il playerID proprietario, oppure null se neutro o
   * fuori mappa.
   * @param {number} tile
   */
  ownerOf(tile) {
    if (!Number.isInteger(tile) || tile < 0) return null;
    if (tile >= this.map.owners.length) return null;
    const idx = this.map.owners[tile];
    return idx === NEUTRAL_OWNER_INDEX ? null : this.#idxToId[idx] ?? null;
  }

  /**
   * Indici lineari dei 4 vicini cardinali, nel range valido della mappa.
   * @param {number} tile
   * @returns {number[]}
   */
  neighborsOf(tile) {
    const { width, height } = this.map;
    if (!width || !height) return [];
    const x = tile % width;
    const y = Math.floor(tile / width);
    const out = [];
    if (x > 0) out.push(tile - 1);
    if (x < width - 1) out.push(tile + 1);
    if (y > 0) out.push(tile - width);
    if (y < height - 1) out.push(tile + width);
    return out;
  }

  // -------------------------------------------------------------------
  // Dettagli implementativi
  // -------------------------------------------------------------------

  #idxToId;
  #idToIdx;
  #derived;
  #cache;

  #mergePlayer(p) {
    if (!p || typeof p.id !== "string") return;
    const existing = this.players.get(p.id) ?? emptyPlayer(p.id);
    // Shallow merge: manteniamo i valori precedenti se il percept non li ridà.
    for (const [k, v] of Object.entries(p)) {
      if (v !== undefined) existing[k] = v;
    }
    this.players.set(p.id, existing);
  }

  #applyMapUpdate(mu) {
    if (!mu || !Number.isInteger(mu.tile)) return;
    if (mu.tile < 0 || mu.tile >= this.map.owners.length) return;
    const idx =
      mu.owner == null ? NEUTRAL_OWNER_INDEX : this.#ensureOwnerIndex(mu.owner);
    this.map.owners[mu.tile] = idx;
    if (Number.isInteger(mu.terrain) && mu.terrain >= 0 && mu.terrain <= 255) {
      this.map.terrain[mu.tile] = mu.terrain;
    }
  }

  #ensureOwnerIndex(playerID) {
    let idx = this.#idToIdx.get(playerID);
    if (idx === undefined) {
      idx = this.#idxToId.length;
      this.#idxToId.push(playerID);
      this.#idToIdx.set(playerID, idx);
    }
    return idx;
  }

  #countOwnedTiles() {
    const counts = {};
    const { owners } = this.map;
    for (let i = 0; i < owners.length; i++) {
      const idx = owners[i];
      if (idx === NEUTRAL_OWNER_INDEX) continue;
      const id = this.#idxToId[idx];
      if (!id) continue;
      counts[id] = (counts[id] ?? 0) + 1;
    }
    return counts;
  }

  #registerDefaultDerived() {
    // isUnderAttack: un boat ostile sta puntando a territorio nostro?
    this.addDerived("isUnderAttack", (B) => {
      const myId = B.self.id;
      if (!myId) return false;
      for (const b of B.inFlight.boats) {
        if (b.owner && b.owner === myId) continue;
        if (b.retreating) continue;
        if (b.targetPlayerID && b.targetPlayerID === myId) return true;
        if (Number.isInteger(b.dst) && B.ownerOf(b.dst) === myId) return true;
      }
      return false;
    });

    // frontlineTiles: tile nostre che hanno almeno un vicino appartenente
    // a un altro giocatore. Sono la "pelle" del nostro territorio e il
    // luogo naturale dove concentrare truppe in caso di `Survive`.
    this.addDerived("frontlineTiles", (B) => {
      const myId = B.self.id;
      const out = [];
      if (!myId) return out;
      const { owners } = B.map;
      for (let i = 0; i < owners.length; i++) {
        if (B.ownerOf(i) !== myId) continue;
        const neigh = B.neighborsOf(i);
        for (const n of neigh) {
          const o = B.ownerOf(n);
          if (o && o !== myId) {
            out.push(i);
            break;
          }
        }
      }
      return out;
    });

    // strongestNeighbor: fra i giocatori che confinano col nostro
    // territorio, quello con più truppe. Null se nessun confine.
    this.addDerived("strongestNeighbor", (B) => {
      const myId = B.self.id;
      if (!myId) return null;
      const neighbors = new Set();
      const { owners } = B.map;
      for (let i = 0; i < owners.length; i++) {
        if (B.ownerOf(i) !== myId) continue;
        for (const n of B.neighborsOf(i)) {
          const o = B.ownerOf(n);
          if (o && o !== myId) neighbors.add(o);
        }
      }
      let best = null;
      let bestTroops = -Infinity;
      for (const id of neighbors) {
        const p = B.players.get(id);
        const t = p?.troops ?? 0;
        if (t > bestTroops) {
          bestTroops = t;
          best = id;
        }
      }
      return best;
    });

    // threatLevel(playerId): 0..1. Composizione di tre segnali:
    //   - ratio delle loro truppe sul totale nostro+loro (dominio primario);
    //   - bonus +0.2 se confinano direttamente con noi (vicinanza = pressione);
    //   - bonus +0.3 se hanno un `outgoingAttack` che ci bersaglia.
    // Il risultato è clampato a [0, 1]. Tutte le costanti sono scelte per
    // permettere che una sola condizione "forte" non saturi da sola la
    // soglia di `Survive` (0.7 nel brief) — serve una combinazione.
    this.addDerived("threatLevel", (B, playerId) => {
      if (typeof playerId !== "string") return 0;
      if (playerId === B.self.id) return 0;
      const p = B.players.get(playerId);
      if (!p || p.isAlive === false) return 0;
      const mine = Math.max(0, B.self.troops ?? 0);
      const theirs = Math.max(0, p.troops ?? 0);
      if (mine + theirs === 0) return 0;
      const ratio = theirs / (mine + theirs);

      let adj = 0;
      const myId = B.self.id;
      if (myId) {
        // Riusiamo la cache di `frontlineTiles`.
        const frontline = B.derive("frontlineTiles");
        for (const tile of frontline) {
          for (const n of B.neighborsOf(tile)) {
            if (B.ownerOf(n) === playerId) {
              adj = 0.2;
              break;
            }
          }
          if (adj > 0) break;
        }
      }

      let incoming = 0;
      const atks = Array.isArray(p.outgoingAttacks) ? p.outgoingAttacks : [];
      if (atks.some((a) => a?.targetID === B.self.id)) incoming = 0.3;

      return Math.min(1, ratio + adj + incoming);
    });

    // economicRatio: oro per tile posseduto. Proxy semplice e robusto
    // per capire se abbiamo "overstretched" il nostro territorio.
    this.addDerived("economicRatio", (B) => {
      const tiles = Math.max(1, B.self.territoryTiles ?? 0);
      return (B.self.gold ?? 0) / tiles;
    });
  }
}

/**
 * Costruttore di un "player vuoto": centralizza i default in modo che tutti
 * i campi previsti dal brief siano sempre definiti (evita `undefined` sparso).
 * @param {string|null} id
 */
function emptyPlayer(id) {
  return {
    id,
    troops: 0,
    gold: 0,
    territoryTiles: 0,
    cities: 0,
    ports: 0,
    samSites: 0,
    missileSilos: 0,
    alliances: [],
    embargoes: [],
    outgoingAttacks: [],
    incomingAttacks: [],
    isAlive: true,
    isTraitor: false,
  };
}
