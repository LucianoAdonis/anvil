# ¿Cambió la espera con 4K al actualizar llama.cpp?

[Verificación guiada en Anvil v0.15.0](https://anvil.neorgon.org/es/blog/anvil-0-15-0/) · [DOI de esta versión](https://doi.org/10.5281/zenodo.25888338)

Usa el DOI de la versión que mediste. Revisa esta plantilla antes de compartirla. Omite nombres personales, rutas, direcciones, prompts, registros y credenciales.

## Antes de empezar

- Versión de Anvil, sistema operativo, CPU, GPU y memoria
- Nombre público del modelo si se puede compartir, revisión del archivo y cuantización
- Versión original de llama.cpp (A) y nueva (B), con los identificadores de commit si están disponibles
- Backend, descarga de capas a la GPU, contexto por cupo, cupos en paralelo, caché KV, flash attention, muestreo y uso de caché
- Razonamiento solicitado, fuente de alimentación, carga habitual en segundo plano, pausa mínima y reinicios del servidor
- ¿Qué diferencia te importaría?

## Cuatro ejecuciones nuevas de Quick

Elige Benchmarks → Verificar un cambio de versión. El resultado guardado solo aporta la configuración. Carga el mismo archivo en cada paso. Anota la espera hasta el primer token (TTFT) con 4K en milisegundos. Cuanto menor, mejor. CV es el coeficiente de variación. Escribe ? si desconoces un dato.

| Paso | Versión | Cupos | Razonamiento solicitado / observado | Pausa (s) | Validez | Muestras | Mediana TTFT (ms) | CV (%) |
|---|---|---|---|---|---|---|---|---|
| A1 | | | | 0 | | | | |
| B1 | | | | | | | | |
| B2 | | | | | | | | |
| A2 | | | | | | | | |

## Decisión

- Resultado de B respecto de A en el primer par y al invertir el orden
- Veredicto de la guía, advertencias y cambios en la configuración
- ¿Qué conservarías o investigarías?

Si cambia el razonamiento o el número de cupos, el resultado es inconcluso. Guarda cada informe, incluso si hubo ruido. Usa otra plantilla para repetir la serie. Evalúa la velocidad de escritura por separado.
