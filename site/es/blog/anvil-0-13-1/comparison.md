# ¿Me quedaría con esta actualización de llama.cpp?

[Anvil v0.13.1](https://doi.org/10.5281/zenodo.25843091) · [Cómo hacer la prueba](https://anvil.neorgon.com/es/blog/anvil-0-13-1/)

Usa esta cita solo si hiciste ambas pruebas con la v0.13.1. Si usaste otra versión, cambia el enlace. Puedes guardar este archivo en tu equipo o compartir una copia revisada. Elimina nombres privados, rutas, identificadores del equipo, direcciones, conversaciones, capturas, registros y credenciales.

## Antes de hacer cambios

- ¿Qué me importa más y qué diferencia alcanzaría a notar?
- Sistema operativo, CPU, RAM, GPU y VRAM o memoria unificada
- Identificador público del modelo, revisión de origen y cuantización
- Motor de cómputo, carga en GPU, contexto por solicitud, caché KV, flash attention, muestreo y política de caché de entradas
- Prueba, fuente de los tiempos (cliente o motor) y carga inusual del equipo

## Un solo cambio

| Ajuste | A · Antes | B · Después |
| --- | --- | --- |
| Versión de llama.cpp | | |
| Cupos en paralelo | | |
| Razonamiento solicitado (desactivado por defecto) | | |
| Razonamiento observado | | |

Usa el mismo equipo, el mismo archivo del modelo y los mismos ajustes. Si cambian los cupos o el razonamiento, o desconoces un ajuste clave, marca la comparación como inconclusa. Escribe «desconocido» o «sin medir» cuando corresponda.

## Mediciones

Usa las medianas. TTFT es la espera hasta el primer token. Separa los dos escenarios.

| Escenario | Versión | Muestras | Tokens de entrada / salida | TTFT (ms) | Procesamiento de entrada (tokens/s) | Generación (tokens/s) | Dispersión |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Chat breve | A | | | | | | |
| Chat breve | B | | | | | | |
| Entrada de 4K | A | | | | | | |
| Entrada de 4K | B | | | | | | |

Si la diferencia parece grande, repite A con los ajustes originales. Anota el orden de las pruebas y la pausa entre ellas. Si A también cambia mucho, considera el resultado inconcluso hasta que puedas explicar el motivo.

- Advertencias, datos desconocidos, tiempo total si lo mediste e intentos adicionales
- Pasos para que otra persona pueda repetir la prueba
- Decisión (conservé la actualización, volví a la anterior, no hubo un cambio claro o la prueba fue inconclusa) y motivos
- Relación con el proyecto, si la tienes

Puedes [publicar la comparación en GitHub](https://github.com/LucianoAdonis/local-llm-benchmarks/issues/new?template=benchmark-submission.yml). Pega la tabla en Metrics y el método y la decisión en Evidence. Identifica el TTFT con su nombre. Si no mediste el TTFC, indica «sin medir».
