# Anvil 0.15.0 | llama.cpp Quick verification

4K time to first token, B relative to A. Lower is better. Minimum pause 180 s.

**Inconclusive**. A then B gave Inconclusive. B then A gave Inconclusive.

- A run was incomplete, invalid or noisy.

| Run | Build | Context | Slots | Thinking requested/observed | n | Median ms | CV % | Validity |
|---|---|---|---|---|---|---|---|---|
| A1 | b13368-7b923e60a | 8192 | 1 | off/off | 5 | 6833.5 | 12.92 | Noisy |
| B1 | b13865-f1abd29bc | 8192 | 1 | off/off | 5 | 5270.2 | 5.29 | Valid |
| B2 | b13865-f1abd29bc | 8192 | 1 | off/off | 5 | 9079.2 | 3.34 | Noisy |
| A2 | b13368-7b923e60a | 8192 | 1 | off/off | 5 | 6934.9 | 1.31 | Valid |

| Run | Pause s | Power | Saver | GPU % | CPU cores | Heavy tasks |
|---|---|---|---|---|---|---|
| A1 | 0 | AC | off | ? | ? | ? |
| B1 | 183 | AC | off | ? | ? | ? |
| B2 | 182 | AC | off | ? | ? | ? |
| A2 | 183 | AC | off | ? | ? | ? |

? means unavailable. Load and power are pre-run samples. Noise threshold per pair is twice the larger coefficient of variation. This covers only the 4K wait. To reproduce, keep the same model file, backend, offload, cache and sampler. Run Quick in both orders on one machine.
