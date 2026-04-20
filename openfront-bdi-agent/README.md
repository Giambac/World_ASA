# Agente BDI per OpenFront.io

Progetto universitario: agente autonomo **Belief-Desire-Intention** per il
gioco real-time multiplayer [OpenFront.io](https://openfront.io), realizzato
in JavaScript/Node.js (≥ 20) con zero dipendenze oltre a `ws`. L'architettura
segue fedelmente il modello di Rao & Georgeff (1995) e la teoria della
razionalità pratica di Bratman (1987).

## Indice

1. [Panoramica](#1-panoramica)
2. [Ciclo BDI in 20 righe di pseudocodice](#2-ciclo-bdi-in-20-righe-di-pseudocodice)
3. [Struttura del repository](#3-struttura-del-repository)
4. [Installazione](#4-installazione)
5. [Esecuzione live (`run.js`)](#5-esecuzione-live-runjs)
6. [Benchmark offline (`scripts/bench.js`)](#6-benchmark-offline-scriptsbenchjs)
7. [Risultati del benchmark](#7-risultati-del-benchmark)
8. [Tuning dei pesi di utilità](#8-tuning-dei-pesi-di-utilità)
9. [Explain log](#9-explain-log)
10. [Test](#10-test)
11. [Riferimenti](#11-riferimenti)

---

## 1. Panoramica

L'agente osserva lo stato della partita (turn-event dal server), aggiorna
la propria **BeliefBase**, genera i **Desire** applicabili (sopravvivere,
espandersi, costruire economia/marina, eliminare un rivale, …), **filtra**
via deliberation una intention coerente con la commitment strategy scelta,
seleziona un **Plan** in stile AgentSpeak (Rao 1996) e ne esegue *un passo*
per tick. Ogni ciclo produce un record JSONL nel file
`logs/run-<timestamp>.jsonl` con il campo `why` in italiano che spiega la
decisione: l'agente è pienamente **auditabile in sede d'esame**.

**Commitment strategies supportate** (Rao & Georgeff 1995, §3):

| Strategia        | Comportamento                                                                                     |
|------------------|---------------------------------------------------------------------------------------------------|
| `blind`          | Mantiene l'intention finché non termina; non riconsidera anche se diventa irrealistica.           |
| `single-minded`  | **Default**. Droppa l'intention solo se diventa impossibile (context del plan cade).              |
| `open-minded`    | Riconsidera a ogni tick; può cambiare intention se un altro desire domina.                        |

## 2. Ciclo BDI in 20 righe di pseudocodice

```text
B  := B0                              # belief iniziali
I  := ∅                               # intention stack vuota
while alive:                          # event loop: ogni turn-event = 1 tick
    p  := next_percept()              # dal GameClient (turn event)
    B  := brf(B, p)                   # belief revision function
    reviseCommitment(I, B)            # drop succ./imposs. per strategia
    if reconsider(B, I):              # meta-decisione (Bratman 1987, cap. 5)
        D := options(B)               # genera i desire attivi
        D' := filterByUtility(D, B)   # ordina per utilità ∈ [0,1]
        π := selectPlan(D'[0], B)     # AgentSpeak-style (trigger + context)
        if π: I.push({desire: D'[0], plan: π})
    if I.empty():                     # stall protection
        I.push(IDLE)                  # consuma il tick senza agire
    step := I.top().plan.next()       # un passo del generator
    if step.done: I.pop()             # plan concluso
    else: dispatch(step.value)        # traduce action → Intent proto
    log.cycle({B, D, I, action, why}) # record esplicativo (JSONL)
```

Corrispondenza con il codice: `src/bdi/Agent.js` → metodo `onTurn()`.

## 3. Struttura del repository

```
openfront-bdi-agent/
├── run.js                       # entry CLI (Fase 8)
├── PROTOCOL.md                  # reverse-engineering del WS (Fase 1)
├── scripts/
│   ├── probe.js                 # discovery lobby pubbliche
│   └── bench.js                 # benchmark offline (Fase 8)
├── src/
│   ├── bdi/                     # ciclo BDI puro (Fasi 2-3-6)
│   │   ├── Agent.js
│   │   ├── BeliefBase.js
│   │   ├── DesireLibrary.js
│   │   ├── IntentionStack.js
│   │   ├── PlanLibrary.js
│   │   └── Deliberation.js
│   ├── domain/                  # dominio OpenFront (Fasi 4-5)
│   │   ├── actions/
│   │   └── desires/
│   ├── reasoning/
│   │   └── weights.js           # costanti di tuning (Fase 8)
│   ├── logging/
│   │   └── ExplainLogger.js     # audit trail JSONL (Fase 7)
│   └── transport/
│       └── GameClient.js        # WS lockstep (Fase 1)
├── test/                        # node:test, 127 casi
└── logs/                        # run-*.jsonl (gitignored)
```

## 4. Installazione

```bash
npm install
```

Requisiti: **Node ≥ 20** (uso di `node:test`, `randomUUID`, top-level ES
modules). Nessuna dipendenza oltre a `ws`.

## 5. Esecuzione live (`run.js`)

L'entry `run.js` avvia *un* agente contro una partita pubblica di OpenFront.

```bash
# 1. scopri gameID di una lobby in corso
npm run probe:lobbies

# 2. lancia l'agente con quel gameID
node run.js --gameID <id-restituito-dalla-probe> --nick BDIBot
```

### Flag disponibili

| Flag                     | Default          | Significato                                                   |
|--------------------------|------------------|---------------------------------------------------------------|
| `--nick <name>`          | `BDIBot`         | Nickname mostrato in lobby                                    |
| `--map <name>`           | `World`          | Nome della mappa di lobby                                     |
| `--commitment <strat>`   | `single-minded`  | `blind` \| `single-minded` \| `open-minded`                   |
| `--log-level <level>`    | `info`           | `info` \| `warn` \| `debug` — filtra i meta-record            |
| `--host <hostname>`      | `openfront.io`   | Host del server WS                                            |
| `--gameID <id>`          | *(richiesto)*    | ID partita pubblica (vedi `npm run probe:lobbies`)            |
| `--workers <n>`          | `16`             | Numero worker WS del server                                   |
| `--insecure`             | `false`          | Usa `ws://` invece di `wss://` (server locale)                |
| `--dry-run`              | `false`          | Stampa la configurazione e termina senza collegarsi           |
| `-h`, `--help`           |                  | Mostra l'help                                                 |

### Limitazione nota — Cloudflare Turnstile

Il server pubblico richiede un `turnstileToken` emesso da Cloudflare e
catturabile solo da un **browser reale**. Dall'ambiente Node non è
possibile rigenerarlo. Le strade praticabili sono:

1. **Server self-hosted** (consigliato per esame): clone di OpenFront in
   locale, in cui Turnstile è disattivato. Usare `--insecure --host localhost`.
2. **Token catturato da browser**: loggarsi su openfront.io, intercettare
   il valore di `turnstileToken` dal DevTools Network e passarlo in `GameClient`
   (oggi richiede modifica manuale del file di entry).

Per questo motivo il brief Fase 8 è soddisfatto **anche** tramite il
benchmark offline (§6), che esercita lo stesso ciclo BDI dell'agente live.

## 6. Benchmark offline (`scripts/bench.js`)

`bench.js` mette l'agente contro bot scriptati *greedy-expand* in un mondo
astratto deterministico (PRNG Mulberry32 seedabile). Lo scopo è duplice:

- **Valutazione didattica**: osservare il comportamento del ciclo BDI su
  molte partite senza dipendere dal server pubblico.
- **Tuning A/B controllato**: modificando `src/reasoning/weights.js` e
  rilanciando con lo **stesso `--seed`** si ottengono confronti deterministici.

```bash
# 20 partite, seed=1, commitment single-minded, report su test/bench-report.md
node scripts/bench.js

# override: 50 partite, seed diverso, commitment open-minded
node scripts/bench.js --games 50 --seed 42 --commitment open-minded

# report in altra destinazione
node scripts/bench.js --out /tmp/my-report.md
```

### Flag disponibili

| Flag                  | Default                   | Significato                                 |
|-----------------------|---------------------------|---------------------------------------------|
| `--games <n>`         | `20`                      | Numero di partite                           |
| `--seed <n>`          | `1`                       | Seed PRNG iniziale (riproducibilità)        |
| `--commitment <s>`    | `single-minded`           | Commitment strategy                         |
| `--max-ticks <n>`     | `600`                     | Durata massima di una partita (tick logici) |
| `--out <path>`        | `test/bench-report.md`    | Destinazione del report Markdown            |

## 7. Risultati del benchmark

Il report completo è in [`test/bench-report.md`](test/bench-report.md)
(generato su 20 partite, seed=1, commitment single-minded, pesi di default).

| Metrica                        | Valore       |
|--------------------------------|--------------|
| Win rate                       | **0.0%** (0/20) |
| Survival rate                  | 5.0% (1/20)  |
| Territorio medio finale        | 1.3 tile     |
| Sopravvivenza media            | 158.0 tick   |
| Truppe finali medie            | 3612         |
| Città finali medie             | 1.00         |

**Lettura didattica del risultato**: con i pesi *di default* l'agente
perde tutte le partite contro bot greedy in un mondo senza geometria.
Il punto non è "batterli" ma verificare che:

- il ciclo BDI gira correttamente a 100 ms/tick (nessun overflow, nessun
  deadlock);
- la commitment strategy `single-minded` si comporta come prescritto da
  Rao & Georgeff (1995, §3);
- il log esplicativo cattura 2320 record interpretabili.

Il benchmark espone una **gap di tuning reale**: `Expand` è troppo
conservativo rispetto a bot greedy nel mondo astratto. Il §8 documenta
come chiudere questa gap in un'iterazione A/B riproducibile.

## 8. Tuning dei pesi di utilità

Il brief Fase 8 impone un vincolo preciso: **il tuning dell'agente deve
avvenire modificando un solo file**, senza toccare la logica dei desire.
Quel file è [`src/reasoning/weights.js`](src/reasoning/weights.js).

### Cosa c'è dentro

`weights.js` esporta un oggetto `Weights` frozen che raccoglie tutte le
costanti di tuning: pesi delle componenti in `weightedSum`, soglie di
attivazione, parametri delle sigmoide, costi stimati. Ogni desire legge
il suo blocco (`Weights.survive`, `Weights.expand`, …) e **non contiene
costanti magiche in-line**.

### Workflow A/B consigliato

1. **Baseline**. Rilanciare il benchmark con i pesi correnti e il seed
   che userai nel confronto:

   ```bash
   node scripts/bench.js --games 20 --seed 1 --out test/bench-baseline.md
   ```

2. **Ipotesi**. Identificare il desire sotto/sopra-pesato dal log esplicativo
   (`logs/run-*.jsonl` o il bench-report). Esempio concreto: il baseline
   mostra che l'agente non attacca mai → `Expand` non supera mai la soglia.
   Ipotesi: `Weights.expand.weakNeighborRatio` è troppo alto (richiede
   vicini troppo deboli).

3. **Variante**. Modificare **solo i valori** in `src/reasoning/weights.js`
   (non la struttura — aggiungere chiavi significherebbe modificare anche
   i desire, violando il vincolo). Esempio:

   ```js
   // src/reasoning/weights.js
   expand: Object.freeze({
     availabilityCap: 30,
     weakNeighborRatio: 0.7,  // era 0.5 → agente più aggressivo
   }),
   survive: Object.freeze({
     criticalThreat: 0.6,     // era 0.7 → si ritira prima
     // ... resto invariato
   }),
   ```

4. **Re-run deterministico**. Stesso seed, stessa durata, altra destinazione:

   ```bash
   node scripts/bench.js --games 20 --seed 1 --out test/bench-variant.md
   ```

5. **Delta**. Confrontare i due report. Cosa è migliorato (win rate,
   territorio medio, sopravvivenza)? Cosa è peggiorato? Se il delta è
   nella direzione attesa, consolidare; altrimenti ripartire dal punto 2.

### Tuning senza mutare `weights.js` (esperimenti)

Per esperimenti transitori che non vuoi committare, usa `withWeights()`:

```js
import { Weights, withWeights } from "./src/reasoning/weights.js";

const aggressive = withWeights({
  expand:         { weakNeighborRatio: 0.8 },
  betrayAlliance: { reputationPenalty: 0.1 },
});
// `aggressive` è un nuovo bundle frozen; `Weights` è intatto.
```

### Vincoli da rispettare

- **Mantenere `[0, 1]`** per i pesi delle componenti in `weightedSum`:
  valori molto sbilanciati (99 vs 1) rendono le decisioni binarie e poco
  interpretabili nel log esplicativo.
- **Ordinamento dei costi stimati**: `nukeCostEstimate > portCostEstimate >
  cityCostEstimate`. Invertirli rende inattivi i desire "grandi" e fa
  partire il nucleare per pochi spiccioli.
- **Nessuna mutazione diretta di `Weights`**: è `Object.freeze`ato
  apposta. Per variazioni in codice, usa `withWeights()`.

Questa separazione *policy* (pesi) vs *mechanism* (combinazione dei
segnali) è coerente con Wooldridge (2009, §4.6.4).

## 9. Explain log

A ogni tick l'agente scrive un record JSONL con schema:

```json
{
  "tick": 142,
  "beliefsSalient": { "tick": 142, "territory": 17, "troops": 860, ... },
  "desires":        [ { "name": "Expand",   "utility": 0.64 }, ... ],
  "chosenIntention": { "desire": "Expand", "plan": "ExpandByAttack" },
  "action":          { "type": "attack", "target": 3, "troops": 120 },
  "why": "Adottata Expand (u=0.64): vicino debole 3 con ratio 0.42."
}
```

Il file è `logs/run-<timestamp>.jsonl`. Per analisi veloce:

```bash
# ultime 5 decisioni non-idle
grep -v '"Idle"' logs/run-*.jsonl | tail -n 5 | jq .

# distribuzione dei desire scelti
jq -r '.chosenIntention.desire' logs/run-*.jsonl | sort | uniq -c
```

Il campo `why` è sempre in italiano e copre 4 casistiche (Idle, Adopted,
Maintained, Done) — vedi `src/logging/ExplainLogger.js`.

### TODO (bonus esame)

- [ ] `scripts/replay-log.html` — viewer standalone che legge un file
  `.jsonl` di un run e renderizza una *reasoning timeline* cliccabile
  (tick → desire scores → chosen intention → why). Opzionale secondo il
  brief Fase 7, utile in sede di discussion per mostrare la spiegabilità
  visivamente. Non incluso in questa prima iterazione.

## 10. Test

```bash
npm test
```

127 casi `node:test` coprono BeliefBase, DesireLibrary, PlanLibrary,
IntentionStack, Deliberation, Agent end-to-end, GameClient (con server WS
di test), ExplainLogger, e smoke-test sui desire di dominio.

## 11. Riferimenti

- **Rao, A. S., & Georgeff, M. P. (1995).** *BDI Agents: From Theory to
  Practice*. ICMAS'95. [Architettura del ciclo, commitment strategies.]
- **Rao, A. S. (1996).** *AgentSpeak(L): BDI Agents Speak Out in a Logical
  Computable Language*. MAAMAW'96. [Struttura dei plan: trigger + context + body.]
- **Bratman, M. E. (1987).** *Intention, Plans, and Practical Reason*.
  Harvard University Press. [Reconsidera­tion, stabilità delle intention.]
- **Wooldridge, M. (2009).** *An Introduction to MultiAgent Systems* (2nd ed.).
  Wiley. [Hybrid agents, policy vs mechanism, valutazione empirica.]

---

_Progetto realizzato come esercitazione del corso di Autonomous Software
Agents. Codice in English, documentazione e commenti in italiano come da
brief._
