# Hardware page: upgrade advisor and PC view

## Upgrade advisor

`anvil-core/src/advisor.rs` holds explicit rules (plan section 5.6 in local-llm-benchmarks/docs/PLAN.md). Each suggestion carries what Anvil saw, what to do, the expected effect, its evidence (`Measured`, `Estimate`, `Rule of thumb`), a confidence, and the measurement that would confirm it on this machine. Rules are checked against the largest model in the library and engine folders.

| Rule | Fires when | Evidence |
|---|---|---|
| `vram_pressure` | A GPU has 95% or more of its memory in use | Measured: 97% VRAM caution in the 2026-11-25 results |
| `model_offloads` | The largest model plus about 15% for cache does not fit the GPU but fits GPU plus RAM | Measured: 50.4 tok/s fully on the GPU against 15.3 with experts in RAM (docs/RESULTS-exia.md) |
| `model_exceeds_memory` | It does not fit GPU plus RAM; says how many slots are free and the board's maximum | Estimate |
| `unified_gpu_share` | Apple Silicon: it fits memory but not the GPU's share; points at the GPU memory limit card | Estimate |
| `ram_below_rating` | A module runs below its JEDEC rating or its XMP/EXPO speed (read from the part number) | Rule of thumb |
| `single_channel` | One module in a board with two or more slots | Rule of thumb |
| `mixed_modules` | Modules differ in size or part number | Rule of thumb |
| `power_plan` | On battery, Low Power Mode, or a Balanced or Power saver plan on Windows | Rule of thumb |
| `nvidia_driver` | NVIDIA driver below 551.61 (570.65 for RTX 50 series) on Windows, or the Linux equivalents | NVIDIA's CUDA minimum driver table |

Drive advice (which drive holds the library, CPU or chipset lanes) stays in the Storage section (`storage/advice.rs`): a drive changes load time only.

Inputs come from `anvil-core/src/machine.rs`: on Windows one hidden PowerShell call (`Win32_PhysicalMemory`, `Win32_PhysicalMemoryArray`, `Win32_BaseBoard`, `powercfg /getactivescheme`, `Win32_Battery`); on macOS `system_profiler SPMemoryDataType -json` and `pmset`. Linux reports no module details yet.

## PC view

`src/components/hardware/pcParts.ts` lays the detected parts out in a stylised ATX case (board, CPU, one stick per module with empty slots as ghosts, GPUs sized by model, NVMe and SATA drives, PSU), or as a single chip package on a Mac. `PcView3D.tsx` draws them with react-three-fiber (loaded lazily, about 250 KB gzipped), with orbit controls, a hover label and a soft glow on parts the advisor points at. Without WebGL the page shows the same parts as a list.
