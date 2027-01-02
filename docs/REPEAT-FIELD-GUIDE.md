# Did an engine update change your wait?

[Español](#en-español) · [Download Anvil](https://github.com/LucianoAdonis/anvil/releases/latest) · [Check a Windows download](../CODE_SIGNING_POLICY.md#verify-a-windows-download)

Try this when you already run a local model and plan to change the **llama.cpp build**. You can keep the result private. Windows installers are currently unsigned. Follow your device's security policy.

## One machine, one change

1. **Before updating**, open **Benchmarks → Speed suite → Quick** with your model running. Confirm the engine build, public model ID, quantization, context, parallel slots and thinking (off by default). Select llama.cpp as the engine. Quick requires at least 4,646 tokens of context per request. If your model and memory allow, use 8,192 per slot for both runs. With multiple slots, check the context available to each one. Save the baseline.
2. **Change only the engine build.** Keep the same computer, Anvil version, exact weights, backend, GPU offload, context, sampler, KV cache, flash attention, cache policy, parallel slots and thinking. Keep power and background load similar. Check the model locally, since two files can share a name.
3. **Open the original result → Repeat this test.** Check the reported setup and choose **Run repeat**. In **What changed**, compare the median wait for the first token (TTFT) and writing speed (decode) separately for short chat and the 4K prompt. Quick targets five measurements for each scenario on each side.
4. **Decide whether to keep the change.** Report slower, unchanged and inconclusive runs too. Keep all warnings. A cache hit, a cut prompt, an early stop or too few samples can explain an apparent win. Mark unknowns explicitly. If requested or observed thinking differs, slots differ, or a key setting is unverified, treat the pair as inconclusive. If practical, return to the original build for a third run and keep all attempts.

**Fictional example.** You compare two llama.cpp builds on the same computer with the same model. You request thinking off and verify it stayed off in both runs. The second build looks slightly faster, but the measurements overlap and one run warns about background load. You also used one parallel slot on the first build and two on the second. The result is **inconclusive** because the build and slot count both changed. Rerun both with one slot, thinking off and similar background load. Keep every other setting fixed so only the build changes.

[Measurement details](BENCHMARKS.md#reading-the-numbers-honestly) · [Repeat from the terminal](REPEAT-CLI.md) · [Report an Anvil problem](https://github.com/LucianoAdonis/anvil/issues/new?template=bug_report.yml)

## Share a result if you want to

Publish in your own words where you normally write, or use the [benchmark submission form](https://github.com/LucianoAdonis/local-llm-benchmarks/issues/new?template=benchmark-submission.yml). One public link is enough. You retain control of the conclusion. Mention any relationship to the project. The form is for review. A data pull request has a separate [llmbench protocol](https://github.com/LucianoAdonis/local-llm-benchmarks/blob/main/CONTRIBUTING.md).

With both llama.cpp builds available, use [guided verification](GUIDED-VERIFICATION.md) in v0.15.0. [See both four-run sequences](https://anvil.neorgon.org/blog/anvil-0-15-0/) or [download the worksheet](https://anvil.neorgon.org/blog/anvil-0-15-0/comparison.md) with the [v0.15.0 DOI](https://doi.org/10.5281/zenodo.25888338).

In Anvil v0.13.0 or later, copy the citation in **Settings → About → Cite this version of Anvil**. Check that it matches the version used for both runs. For v0.14.0, [download the two-run worksheet](https://anvil.neorgon.org/blog/anvil-0-14-0/comparison.md) with the [version DOI](https://doi.org/10.5281/zenodo.25865040). For other versions use their own DOI when available. For earlier builds, link the [GitHub release](https://github.com/LucianoAdonis/anvil/releases) you tested.

Fill in hardware and versions once. Put one pair per scenario in **Metrics**. Label timings as client or engine measurements. Give TTFT its own name and units. If the form requests TTFC or another measure you did not capture, write “not measured.” Use **Evidence** for the steps, settings and any safe public source link.

```text
Software citation or release link =
Anvil version / OS / CPU / RAM / GPU / VRAM or unified memory =
Public model ID / source revision / quant / backend / offload =
Only change = llama.cpp build A ____ to build B ____
Context per request / KV cache / flash attention / sampler / prompt cache policy =
Thinking requested and observed A ____ / B ____    Parallel slots A ____ / B ____
Scenario = chat or prefill-4k     Timing source = ____     Units = ms and tokens/s
A | samples __ | actual input/output tokens __ | median TTFT __ | prefill __ | decode __ | spread __
B | samples __ | actual input/output tokens __ | median TTFT __ | prefill __ | decode __ | spread __
Warnings / unknowns / wall time if measured / additional attempts =
How to reproduce / what I kept or reverted and why =
```

**Privacy check** Copy only the fields above. Remove local paths, usernames, device names, server addresses, ports, credentials, prompts, conversations and private model names. Avoid raw exports, unredacted logs and full-screen screenshots. Skip public posting if the details identify a private setup. [Privacy guide](PRIVACY-AND-SAFETY.md)

## En español

**¿Cambió la espera después de actualizar llama.cpp?** Puedes probarlo en tu propio equipo sin publicar nada. Los instaladores de Windows aún no tienen firma de código. Respeta la política de seguridad de tu equipo.

1. Antes de actualizar, abre **Benchmarks → Prueba de velocidad → Quick** con el modelo en ejecución. Elige llama.cpp como motor. Quick requiere al menos 4.646 tokens de contexto por solicitud. Si el modelo y la memoria lo permiten, usa 8.192 por slot en ambas pruebas. Si tienes varios slots, comprueba el contexto disponible en cada uno. Guarda el resultado inicial.
2. Cambia solo la versión de llama.cpp. Mantén el mismo equipo, versión de Anvil, archivo del modelo, cuantización, contexto, configuración de GPU, caché, muestreo, cupos en paralelo y razonamiento. El razonamiento viene desactivado por defecto.
3. Abre el resultado inicial y elige **Repetir esta prueba → Ejecutar la repetición**. En **Qué cambió**, compara la mediana de la espera hasta el primer token (ms) y la velocidad de generación (tokens/s) por separado para el chat corto y la entrada de 4K.
4. Si cambian los cupos o el razonamiento solicitado u observado, o faltan datos clave, marca el resultado como inconcluso. Incluye las advertencias aunque no haya mejora.

Si tienes ambas versiones de llama.cpp, usa la [verificación guiada](GUIDED-VERIFICATION.md#en-español) en la v0.15.0. [Consulta las dos series de cuatro pruebas](https://anvil.neorgon.org/es/blog/anvil-0-15-0/) o [descarga la plantilla](https://anvil.neorgon.org/es/blog/anvil-0-15-0/comparison.md) con el [DOI de la v0.15.0](https://doi.org/10.5281/zenodo.25888338).

Desde Anvil v0.13.0, copia la cita en **Ajustes → Acerca de → Cita esta versión de Anvil**. Comprueba que corresponda a las dos pruebas. Para la v0.14.0, [descarga la plantilla para las dos pruebas](https://anvil.neorgon.org/es/blog/anvil-0-14-0/comparison.md) con el [DOI de esa versión](https://doi.org/10.5281/zenodo.25865040). Para otras versiones, usa su propio DOI si está disponible.

Si quieres, usa la [plantilla de arriba](#share-a-result-if-you-want-to) y el [formulario de resultados](https://github.com/LucianoAdonis/local-llm-benchmarks/issues/new?template=benchmark-submission.yml) o publica en tu propio espacio. Incluye las dos versiones, el equipo, los ajustes, los tokens reales, las repeticiones, la dispersión y tu decisión. Indica qué datos no mediste. Omite rutas, nombres privados, direcciones, puertos, claves y conversaciones. Evita adjuntar registros o archivos originales. Si Anvil falló, [cuéntanos en qué paso](https://github.com/LucianoAdonis/anvil/issues/new?template=bug_report.yml).
