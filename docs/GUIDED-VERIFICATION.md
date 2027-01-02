# Verify a llama.cpp build change

[En español](#en-español) · [Sharing options](#choose-what-to-share)

**Did the new build consistently change the wait for the first token?** This guide checks a 4K prompt on your own computer. Allow time for four Quick runs, three pauses and switching builds. For a single before-and-after comparison or another engine, use [Repeat this test](BENCHMARKS.md#repeat-this-test).

## Start in Benchmarks

1. Save a **Speed suite → Quick** result with a local llama.cpp chat model. Choose **off** or **on** for thinking. Use at least 4,646 tokens of context per request. A saved result from an earlier version works if it contains the same supported recipe. Imported results and hosted endpoints cannot start this test.
2. Choose **Verify a build change**. Pick that result and a minimum pause of 1 to 600 seconds. The default is 180 seconds. The saved result supplies the recipe. Only the four new runs count.
3. Keep the same machine, model file, quantization, context per slot, slots, backend, GPU offload, cache, sampler and thinking state. Check any unknowns yourself. A matching model name cannot prove the weights are identical. Keep the power source and background load steady.
4. Load each build yourself, choose **Refresh setup** if needed, check the detected version and confirm before running. If several instances match, choose one explicitly. The server must report its build, slots and context. Anvil checks again before starting a run.

| Step | What to load | What to do |
|---|---|---|
| A1 | Original build | Confirm the starting conditions and run Quick. |
| B1 | New build | Wait for the timer, switch versions and run the same test. |
| B2 | New build | Let the machine settle and run the new build again. |
| A2 | Original build | Restore the first build and finish the second pair. |

A pause starts when a run finishes successfully. The guide never starts the next step on its own. To reproduce a cold-server test, stop and restart the server yourself with the same procedure each time, including between B1 and B2. The timer alone does not clear a cache or prove the system is idle.

Close the panel and choose **Resume verification** to return. Completed steps stay on this computer. An interrupted attempt does not advance the sequence. If a result is missing, start a new verification. Clearing the sequence removes the local link and observations. The saved benchmark results remain in history.

## Read the result

Each run targets five measured 4K requests after warmup. The guide compares the median time to first token for **B against A** in each pair, even when B ran first. Lower is faster. It uses the [existing timing checks](BENCHMARKS.md#repeat-this-test), including a noise threshold of twice the larger coefficient of variation in the pair. This is a practical screening rule, not a statistical confidence interval.

- **B was faster** or **B was slower** means both orders showed that direction outside the noise band.
- **Within noise** covers repeated differences too small to distinguish, including equal readings.
- **Inconclusive** means the orders disagreed or a guard failed. Check the setup and individual warnings. Keep all attempts. A different thinking state or a change in slots cannot establish a build effect.

The verdict applies to the 4K wait only. Review short chat, writing speed, actual input and output lengths and individual warnings in history. A power or GPU reading is a sample before a run. Missing readings appear as **?**. Optionally check other programs to include CPU load in cores and a count of heavy tasks. This setting is off when you open the guide. Program names and process IDs stay out of the sequence and report.

## Choose what to share

| I want to… | Use | Who can see it |
|---|---|---|
| Discuss all four runs | **Verification report → Copy or save verification report**. Review the Markdown and copy it into a GitHub discussion, issue or chat, or save the file. | Copy and save are local. The report includes standard build identifiers, settings, timings and aggregate conditions. It omits model and hardware names, paths, addresses, labels, prompts, raw warnings and result IDs. |
| Send an image or link | **Make a card**. Check the machine and model shown. Copy the image or link. | Anyone with the link can read its contents. A short link uploads a public card until you delete it. Deleting it cannot recall copies. |
| Use another tool | **Export** in saved results. Use **As llmbench files** for the llmbench format. JSON and Markdown exports are local, detailed files. | Review files before sending them. They can include labels, device details and model names. Anvil's regular JSON export is distinct from the llmbench import format. |
| Publish one eligible run | In an official build, enable sharing in **Settings**. Choose **Share** on one result to review its public model name and payload. | The configured [Community server](COMMUNITY.md) receives the submission. **Withdraw** requests removal from the list. A four-run verification is never published by this action. |

If a submission fails, check your connection and retry from the saved row. A locally built app without submission support can still copy reports and long card links. To help someone reproduce a report, add a public model identifier and hardware family only if safe. Never paste credentials, private file paths or logs.

## En español

**¿La nueva versión de llama.cpp cambió la espera hasta el primer token?** Guarda una prueba local **Quick** con el razonamiento activado o desactivado. En **Benchmarks → Verificar un cambio de versión**, elige esa prueba como plantilla. La guía mide cuatro ejecuciones nuevas. Por defecto espera al menos tres minutos entre ellas.

1. Carga la versión original (A1). Revisa el modelo, el contexto por slot, la cuantización, los slots y el razonamiento. Mantén los mismos ajustes y una carga similar durante toda la prueba.
2. Cambia a la versión nueva (B1). Actualiza la configuración y confirma cada paso. Repite la versión nueva (B2) y vuelve a la original (A2). Tú decides cuándo iniciar cada ejecución.
3. Compara la mediana de la espera con una entrada de 4K. Menos tiempo es mejor. La guía siempre compara B con A. Si cambia el sentido del resultado o hay diferencias en los ajustes, considera la prueba inconclusa. Un cambio dentro del ruido no basta para recomendar otra versión.
4. Abre **Informe de verificación → Copiar o guardar el informe de verificación**. Revisa el Markdown en inglés antes de enviarlo. Incluye tiempos, ajustes y datos de carga y alimentación. El símbolo **?** indica que falta una medición. Copiar o guardar no publica nada. Las tarjetas y la lista de Comunidad tienen opciones de privacidad distintas.
