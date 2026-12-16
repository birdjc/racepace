# Measurements behind the models

Used by `scripts/factor-curves.mjs`.

| File | Source | Notes |
|---|---|---|
| `minetti_2002_running.csv` | Minetti et al. 2002, J Appl Physiol 93, Table 2 (running cost, mean ± SD) | Transcribed from the table. n is trials, from 10 runners. |
| `pugh_1971_running.csv` | Pugh 1971, J Physiol 213, Fig. 3 (one runner, 65 kg) | Digitized from the figure, so values are approximate. Regressions on the points match Pugh's published lines (slopes 0.0688 vs 0.0678 and 0.1255 vs 0.1262). The app's wind model is not fitted to these. |
| `heat_races.csv` | Mantzios et al. 2022 open data, via `reference/heat-adjusted-pace-main` | Made by `scripts/heat-evidence.R`: temperature/humidity effect plus residual, averaged over each marathon's finishing places. The model is fitted to these. |

Flat running cost (Black et al. 2018) is read from `reference/gap-app-main/black_data_all.csv`.
