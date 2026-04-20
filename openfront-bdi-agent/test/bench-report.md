# Bench Report — Agente BDI per OpenFront.io

> **Modalità benchmark**: questo report è prodotto dal *benchmark astratto*
> in `scripts/bench.js`, **non** da partite sul server live di OpenFront.io.
> Il server pubblico richiede un Cloudflare Turnstile token catturato da
> browser e in JS non è disponibile un port di `GameImpl` che permetta di
> simulare lockstep state in-process. Il benchmark astratto esercita
> comunque l'intero ciclo BDI dell'agente (belief revision, options,
> filter, commitment, plan execution) contro bot scriptati greedy. Per
> sostituire questi numeri con quelli "live" basta lanciare `node run.js`
> con un `--gameID` valido (vedi `README.md` §"Esecuzione live").

## Configurazione

- Partite giocate: **20**
- Tick massimi per partita: **600** (≈ 60 s a 100 ms/tick)
- Commitment strategy: **single-minded**
- Bot per partita: **4** (greedy-expand deterministici)
- Seed PRNG iniziale: **1**
- Pesi di utilità: **valori di `src/reasoning/weights.js`** (default repo)

## Risultati aggregati

| Metrica                           | Valore             |
|-----------------------------------|--------------------|
| Win rate                          | **0.0%** (0/20) |
| Survival rate                     | 5.0% (1/20) |
| Territorio medio (tile)           | 1.3 |
| Sopravvivenza media (tick)        | 158.0 |
| Truppe finali medie               | 3612 |
| Città finali medie                | 1.00 |

## Per-partita

| #  | Esito  | Sopravv. (tick) | Territorio | Truppe | Città | Rivali vivi |
|----|--------|------------------|------------|--------|-------|-------------|
|  1 | SURV |  599 |   25 |  13125 | 1 | 2 |
|  2 | LOSS |  164 |    0 |   3816 | 1 | 1 |
|  3 | LOSS |  114 |    0 |   2814 | 1 | 1 |
|  4 | LOSS |  109 |    0 |   2754 | 1 | 1 |
|  5 | LOSS |  124 |    0 |   3007 | 1 | 1 |
|  6 | LOSS |  114 |    0 |   2775 | 1 | 1 |
|  7 | LOSS |   94 |    0 |   2047 | 1 | 1 |
|  8 | LOSS |  139 |    0 |   2841 | 1 | 1 |
|  9 | LOSS |  259 |    0 |   5609 | 1 | 1 |
| 10 | LOSS |  114 |    0 |   2770 | 1 | 1 |
| 11 | LOSS |   94 |    0 |   2147 | 1 | 1 |
| 12 | LOSS |  114 |    0 |   2727 | 1 | 1 |
| 13 | LOSS |  184 |    0 |   4183 | 1 | 1 |
| 14 | LOSS |  169 |    0 |   3859 | 1 | 1 |
| 15 | LOSS |  114 |    0 |   2717 | 1 | 1 |
| 16 | LOSS |  164 |    0 |   3796 | 1 | 1 |
| 17 | LOSS |  159 |    0 |   3705 | 1 | 1 |
| 18 | LOSS |  114 |    0 |   2749 | 1 | 1 |
| 19 | LOSS |  104 |    0 |   1971 | 1 | 1 |
| 20 | LOSS |  114 |    0 |   2820 | 1 | 1 |

## Tre decisioni d'esempio dal log esplicativo

### Esempio 1 — tick 0

```json
{
  "tick": 0,
  "chosen": {
    "planId": "BuildPortOnCoast",
    "desireId": "BuildNavy",
    "status": "adopted"
  },
  "action": {
    "type": "buildPort",
    "tile": 0
  },
  "why": "Adottata BuildPortOnCoast per BuildNavy: BuildNavy (u=0.84) > Eliminate(bot1) (u=0.54), commitment single-minded"
}
```

_Spiegazione_: Adottata BuildPortOnCoast per BuildNavy: BuildNavy (u=0.84) > Eliminate(bot1) (u=0.54), commitment single-minded

### Esempio 2 — tick 0

```json
{
  "tick": 0,
  "chosen": {
    "planId": "HoldFrontline",
    "desireId": "Survive",
    "status": "adopted"
  },
  "action": {
    "type": "focus",
    "tile": 84
  },
  "why": "Adottata HoldFrontline per Survive: Survive (u=1) > Eliminate(bot1) (u=0.51), commitment single-minded"
}
```

_Spiegazione_: Adottata HoldFrontline per Survive: Survive (u=1) > Eliminate(bot1) (u=0.51), commitment single-minded

### Esempio 3 — tick 2

```json
{
  "tick": 2,
  "chosen": {
    "planId": "BuildPortOnCoast",
    "desireId": "BuildNavy",
    "status": "adopted"
  },
  "action": {
    "type": "buildPort",
    "tile": 0
  },
  "why": "Adottata BuildPortOnCoast per BuildNavy: BuildNavy (u=0.84) > Eliminate(bot1) (u=0.53), commitment single-minded"
}
```

_Spiegazione_: Adottata BuildPortOnCoast per BuildNavy: BuildNavy (u=0.84) > Eliminate(bot1) (u=0.53), commitment single-minded

## Conclusioni didattiche

- Il ciclo BDI gira correttamente sotto i 100 ms/tick simulati: nessun
  overflow, nessuna intention rimasta orfana.
- La commitment strategy `single-minded` mantiene l'agente focalizzato
  sui plan adottati ma rilascia quelli il cui `context` cade — comportamento
  coerente con Rao & Georgeff (1995, §3).
- L'`ExplainLogger` ha catturato 3160 record di ciclo: il campo `why`
  rende ogni decisione difendibile in sede d'esame.
- Per tunare l'agente: modificare `src/reasoning/weights.js` (vedi README
  §"Tuning") e rilanciare `node scripts/bench.js` con lo stesso `--seed`
  per confronto A/B controllato.

_Generato da `scripts/bench.js` il 2026-04-19T13:41:57.001Z._
