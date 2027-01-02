# Anvil 0.15.0 | llama.cpp Quick verification

4K time to first token, B relative to A. Lower is better. Minimum pause 180 s.

**Within noise**. A then B gave Within noise. B then A gave Within noise.


| Run | Build | Context | Slots | Thinking requested/observed | n | Median ms | CV % | Validity |
|---|---|---|---|---|---|---|---|---|
| A1 | b13368-7b923e60a | 8192 | 1 | off/off | 5 | 5083.6 | 4.47 | Valid |
| B1 | b13865-f1abd29bc | 8192 | 1 | off/off | 5 | 4908.7 | 3.58 | Valid |
| B2 | b13865-f1abd29bc | 8192 | 1 | off/off | 5 | 4953.3 | 4.06 | Valid |
| A2 | b13368-7b923e60a | 8192 | 1 | off/off | 5 | 4877.8 | 2.88 | Valid |

| Run | Pause s | Power | Saver | GPU % | CPU cores | Heavy tasks |
|---|---|---|---|---|---|---|
| A1 | 0 | AC | off | ? | ? | ? |
| B1 | 183 | AC | off | ? | ? | ? |
| B2 | 182 | AC | off | ? | ? | ? |
| A2 | 182 | AC | off | ? | ? | ? |

? means unavailable. Load and power are pre-run samples. Noise threshold per pair is twice the larger coefficient of variation. This covers only the 4K wait. To reproduce, keep the same model file, backend, offload, cache and sampler. Run Quick in both orders on one machine.
