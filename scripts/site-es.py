#!/usr/bin/env python3
"""Build the Spanish landing page (site/es/index.html) from the English one (site/index.html).

Run it after any change to site/index.html:

    python scripts/site-es.py

Every English string below must still be in site/index.html exactly as written, or the script stops
and names it. That is the guard against the two pages drifting apart: when you change English copy,
change its entry here too (and its Spanish), then run the script again. The Spanish is neutral Latin
American Spanish with "tú", for the readers of L's devschile post. Technical terms that Spanish
speakers use in English (benchmark, tok/s, VRAM, prompt, MCP) stay in English.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "site" / "index.html"
OUT = ROOT / "site" / "es" / "index.html"

# (English, Spanish). Order matters only where one string contains another: longer first.
TEXT: list[tuple[str, str]] = [
    ('Anvil checks GitHub for updates by default and can download an update in the background. Turn checks off in Settings. From v0.13.0 you can also opt out in the welcome guide, and Community waits for you to fetch results unless you chose automatic access.',
     'Por defecto, Anvil busca actualizaciones en GitHub y puede descargarlas en segundo plano. Puedes desactivar las búsquedas en Ajustes. Desde la versión 0.13.0 también puedes hacerlo en la guía de bienvenida. Comunidad espera a que solicites resultados, salvo que hayas elegido el acceso automático.'),
    ('Publishing a benchmark? Include your Anvil version and both engine builds. <a href="https://doi.org/10.5281/zenodo.25901989">Cite v0.15.1 on Zenodo</a> · <a href="https://github.com/LucianoAdonis/anvil/blob/main/CITATION.cff">Citation file</a> · <a href="https://orcid.org/0009-0008-8239-8011">Author ORCID</a> · <a href="https://github.com/LucianoAdonis/anvil/blob/main/docs/REPEAT-FIELD-GUIDE.md">How to report a comparison</a>',
     '¿Publicas un benchmark? Incluye la versión de Anvil y las dos versiones del motor. <a href="https://doi.org/10.5281/zenodo.25901989">Cita la v0.15.1 en Zenodo</a> · <a href="https://github.com/LucianoAdonis/anvil/blob/main/CITATION.cff">Archivo de cita</a> · <a href="https://orcid.org/0009-0008-8239-8011">ORCID del autor</a> · <a href="https://github.com/LucianoAdonis/anvil/blob/main/docs/REPEAT-FIELD-GUIDE.md#en-español">Cómo publicar una comparación</a>'),
    ("New Windows icon and 18 model families", "Nuevo ícono de Windows y 18 familias de modelos"),
    # Editorial feed. scripts/site_feed.py fills the lists at publish time.
    (">From Anvil<", ">Desde Anvil<"),
    (">News and articles<", ">Novedades y artículos<"),
    (">Browse the blog<", ">Ver el blog<"),
    (">Engine listings<", ">Otros motores<"),
    ("Independent projects to explore on GitHub. Anvil hasn't tested these engines.",
     "Proyectos independientes para explorar en GitHub. Anvil aún no ha probado estos motores."),
    (">No current listings.<", ">Por ahora no hay motores destacados.<"),
    # Head
    ('content="Anvil home screen with this machine, running engines and the latest benchmark results"',
     'content="Pantalla de inicio de Anvil con este equipo, los motores en marcha y los últimos resultados de benchmark"'),
    ("<title>Anvil | Test local AI on your Mac or PC</title>",
     "<title>Anvil | Prueba la IA local en tu Mac o PC</title>"),
    ('content="Measure how long a local model takes to start a reply and how fast it writes. Compare settings on the same Mac or PC. Free and open source."',
     'content="Mide cuánto tarda un modelo local en empezar a responder y a qué velocidad escribe. Compara ajustes en el mismo Mac o PC. Gratis y de código abierto."'),
    ('content="Anvil | Test local AI on your Mac or PC"',
     'content="Anvil | Prueba la IA local en tu Mac o PC"'),
    ('content="Run the same test before and after a change to your local AI setup. See which settings to keep."',
     'content="Repite la misma prueba antes y después de un cambio en tu IA local. Decide qué ajustes conservar."'),
    # Structured data (JSON-LD): the Spanish page describes the app in Spanish and points at itself.
    ('"description": "Measure how long a local model takes to start a reply and how fast it writes. Compare settings on the same Mac or PC. Free and open source.",\n        "url": "https://anvil.neorgon.org/",',
     '"description": "Mide cuánto tarda un modelo local en empezar a responder y a qué velocidad escribe. Compara ajustes en el mismo Mac o PC. Gratis y de código abierto.",\n        "url": "https://anvil.neorgon.org/es/",\n        "inLanguage": "es",'),
    # Navigation, first benchmark, pilot and section headings.
    ('a Neorgon app', 'una app de Neorgon'),
    ('aria-label="Sections"', 'aria-label="Secciones"'),
    ('aria-label="Menu"', 'aria-label="Menú"'),
    ('>Overview<', '>Inicio<'),
    ('>First benchmark<', '>Primera prueba<'),
    ('>Benchmark pilot<', '>Prueba piloto<'),
    ('>Downloads<', '>Descargas<'),
    ('>Speed simulator<', '>Simulador (EN)<'),
    ('>News &amp; engines<', '>Noticias y motores<'),
    ('>Privacy<', '>Privacidad<'),
    ('>Documentation<', '>Documentación<'),
    ('href="es/" class="lang" hreflang="es" lang="es"', 'href="../" class="lang" hreflang="en" lang="en"'),
    ('>Español<', '>English<'),
    ('Is your local AI faster now?', '¿Tu IA local es más rápida ahora?'),
    ('Measure how long your model takes to start a reply and how fast it writes, then repeat the test after an update.', 'Mide cuánto tarda tu modelo en responder y a qué velocidad escribe. Repite la prueba después de actualizar.'),
    ('>Download Anvil<', '>Descargar Anvil<'),
    ('Unsigned Windows installer.', 'Instalador de Windows sin firma.'),
    ('How to verify it ↗', 'Cómo verificarlo ↗'),
    ('Run your first benchmark', 'Haz tu primera prueba'),
    ('All downloads ›', 'Todas las descargas ›'),
    ('Start a local model', 'Inicia un modelo local'),
    ('Choose a model in <strong>Models</strong> and select <strong>Run</strong>. Already running one? Skip to step 2.', 'Elige un modelo en <strong>Modelos</strong> y selecciona <strong>Ejecutar</strong>. Si ya tienes uno en marcha, pasa al paso 2.'),
    ('Need a model or engine?', '¿Necesitas un modelo o un motor?'),
    ('Open <strong>Discover</strong> to check model sizes. Choose a model that fits, then review the engine Anvil suggests. You can also set one up in <strong>Engines</strong>.', 'Abre <strong>Descubrir</strong> para ver los tamaños. Elige un modelo que quepa en tu equipo y revisa el motor que sugiere Anvil. También puedes configurarlo en <strong>Motores</strong>.'),
    ('Estimate speed before downloading ›', 'Estima la velocidad antes de descargar (EN) ›'),
    ('Run Quick and save the result', 'Ejecuta Quick y guarda el resultado'),
    ('Open <strong>Benchmarks → Speed suite → Quick</strong>. Select the running engine. Allow at least 4,646 context tokens per request.', 'Abre <strong>Benchmarks → Prueba de velocidad → Quick</strong>. Elige el motor activo. Necesitas al menos 4.646 tokens de contexto por solicitud.'),
    ('Change one thing and repeat', 'Cambia una sola cosa y repite'),
    ('Update the engine, then open the saved result and choose <strong>Repeat this test → Run repeat</strong>.', 'Actualiza el motor, abre el resultado guardado y elige <strong>Repetir esta prueba → Ejecutar la repetición</strong>.'),
    ('What makes a fair comparison?', '¿Cómo hago una comparación justa?'),
    ('Use the same computer, model file, settings and parallel slots. Leave thinking off. If slots or requested or observed thinking differ, treat the result as inconclusive.', 'Usa el mismo equipo, archivo del modelo, configuración y cupos en paralelo. Deja el razonamiento desactivado. Si cambian los cupos o el razonamiento solicitado u observado, el resultado no es concluyente.'),
    ('Full comparison guide ↗', 'Guía de comparación ↗'),
    ('Have both llama.cpp builds? In <strong>Benchmarks → Verify a build change</strong>, run each twice in opposite orders.', '¿Tienes las dos versiones de llama.cpp? En <strong>Benchmarks → Verificar un cambio de versión</strong>, prueba cada una dos veces en orden inverso.'),
    ('Did the update help?', '¿Mejoró con la actualización?'),
    ('4K time to first token', 'espera hasta el primer token con 4K'),
    ('>5.08 s<', '>5,08 s<'),
    ('>4.91 s<', '>4,91 s<'),
    ('>4.95 s<', '>4,95 s<'),
    ('>4.88 s<', '>4,88 s<'),
    ('<strong>Within noise.</strong> The newer build started faster in the first pair and slower in the second. Neither gap stood out from normal variation.', '<strong>Dentro del ruido.</strong> La versión nueva respondió antes en el primer par y después en el segundo. Ambas diferencias quedaron dentro de la variación normal.'),
    ('Explore all eight runs ›', 'Ver las ocho mediciones ›'),
    ('The llama.cpp benchmark pilot', 'Prueba piloto de llama.cpp'),
    ('Compare two builds on your own computer. A slowdown or an inconclusive result helps too.', 'Compara dos versiones en tu equipo. También nos sirve saber si el rendimiento bajó o si el resultado no fue concluyente.'),
    ('Read the pilot guide ›', 'Ver la guía del piloto ›'),
    ('Get the worksheet ↓', 'Descargar la plantilla ↓'),
    ('Join the five-person pilot', 'Participa en el piloto de cinco personas'),
    ('Volunteer by January 28, 2027. The GitHub form is public. Share your platform and progress only. Leave out logs, prompts and file paths.', 'Inscríbete hasta el 28 de enero de 2027. El formulario de GitHub es público. Comparte solo tu plataforma y avance. Omite registros, prompts y rutas de archivos.'),
    ('Volunteer on GitHub ↗', 'Inscribirme en GitHub ↗'),
    ('Enrollment has ended', 'Se cerraron las inscripciones'),
    ('You can still run the comparison privately using the guide and worksheet.', 'Puedes hacer la comparación en privado con la guía y la plantilla.'),
    ('Explore the app', 'Recorre la app'),
    ('More features', 'Más funciones'),
    ('>Supported engines<', '>Motores compatibles<'),
    ('Estimate model speed', 'Estima la velocidad del modelo'),
    ('Multi-agent results', 'Resultados con varios agentes'),
    ('More hardware results', 'Resultados de otros equipos'),
    ('Free and open source · MIT', 'Gratis y de código abierto · MIT'),
    ('Source ↗', 'Código fuente ↗'),
    ('Report a problem ↗', 'Informar de un problema ↗'),
    ('A maintainer answers within seven days.', 'Un responsable responde en un plazo de siete días.'),
    ('>Skip to content<', '>Ir al contenido<'),
    ("Benchmark pilot ›", "Prueba piloto ›"),
    ("Free and open source (MIT). Windows 10 and 11, and macOS 11 or later. Linux is source-only and untested.",
     "Gratis y de código abierto (MIT). Windows 10 y 11, y macOS 11 o posterior. Linux solo está disponible como código fuente y aún no se ha probado."),
    # Reference runs
    ("How many coding agents would you run?", "¿Cuántos agentes de programación usarías a la vez?"),
    ("Four simulated agents wrote the most tokens per second on our RTX 5090. Suppose you also want the 95th percentile of turn times (p95) under 10 seconds. Two agents passed on the first try.",
     "Con cuatro agentes simulados logramos la mayor cantidad de tokens por segundo en nuestra RTX 5090. Supongamos que además quieres que el percentil 95 del tiempo por turno (p95) sea inferior a 10 segundos. Con dos agentes se cumplió la meta en la primera prueba."),
    ("4 slots · 8 turns per agent · thinking requested off and observed off.",
     "4 slots · 8 turnos por agente · razonamiento desactivado tanto en la solicitud como en las respuestas."),
    ("See the setup and try this test", "Ver la configuración y repetir la prueba"),
    ("Did two agents pass again?", "¿Se repitió el resultado con dos agentes?"),
    ("Turn time at p95 in seconds", "Tiempo por turno en segundos (p95)"),
    (">Agents<", ">Agentes<"),
    (">Run 1<", ">Prueba 1<"),
    (">Run 2<", ">Prueba 2<"),
    (">Run 3<", ">Prueba 3<"),
    ("Only one agent stayed under the limit in all three runs. Two missed it on the second run. Try <strong>Benchmarks → Multi-agent</strong> in Anvil to find the limit on your machine.",
     "Solo con un agente se cumplió la meta en las tres pruebas. Con dos se superó el límite en la segunda. Usa <strong>Benchmarks → Multi-agent</strong> en Anvil para encontrar el límite de tu equipo."),
    # Tour
    ("Everything for local models, in one window", "Todo para modelos locales, en una sola ventana"),
    ("Built for people starting out, with every setting still within reach for people who like to tune.",
     "Pensado para quien recién empieza, con cada ajuste a mano para quien disfruta afinar."),
    ('aria-label="Product tour"', 'aria-label="Recorrido por la app"'),
    ('aria-label="Tour screens"', 'aria-label="Pantallas del recorrido"'),
    ('<span class="tab-label">Engines</span>', '<span class="tab-label">Motores</span>'),
    ('<span class="tab-label">Discover</span>', '<span class="tab-label">Descubrir</span>'),
    ('<span class="tab-label">Tools</span>', '<span class="tab-label">Herramientas</span>'),
    ('<span class="tab-label">Community</span>', '<span class="tab-label">Comunidad</span>'),
    ('<span class="tab-label">Dashboard</span>', '<span class="tab-label">Panel</span>'),
    ('aria-label="Previous screen"', 'aria-label="Pantalla anterior"'),
    ('aria-label="Pause the tour"', 'aria-label="Pausar el recorrido"'),
    ('aria-label="Next screen"', 'aria-label="Pantalla siguiente"'),
    ("<h3>Engines and their models, managed for you</h3>", "<h3>Tus motores y sus modelos, administrados sin esfuerzo</h3>"),
    ("Install, update, launch and stop engines from package cards with a live console. Each engine lists the models it can load, and Anvil shows the exact command before it runs anything.",
     "Instala, actualiza, inicia y detén motores desde tarjetas con una consola en vivo. Cada motor lista los modelos que puede cargar, y Anvil muestra el comando exacto antes de ejecutar cualquier cosa."),
    ("<li>Official builds for your GPU, checksums verified</li>", "<li>Versiones oficiales para tu GPU, con checksums verificados</li>"),
    ("<li>One llama.cpp URL for every tool: profiles load on demand in a router</li>", "<li>Una sola URL de llama.cpp para todas tus herramientas: los perfiles se cargan a pedido en un router</li>"),
    ("<li>Profiles for context, parallel slots, GPU layers and KV cache</li>", "<li>Perfiles para contexto, slots en paralelo, capas en GPU y caché KV</li>"),
    ("<li>Never changes an engine's own settings without asking</li>", "<li>Nunca cambia la configuración propia de un motor sin preguntarte</li>"),
    ('alt="Engines page listing installed engines and the models each one can load"', 'alt="Página de motores con los motores instalados y los modelos que puede cargar cada uno"'),
    ("<h3>Find models that fit your PC</h3>", "<h3>Encuentra modelos que caben en tu PC</h3>"),
    ("A curated hub of popular open models with exact download sizes, licenses, recommended settings and how each compares with frontier models on a public intelligence index.",
     "Un catálogo seleccionado de modelos abiertos populares con el tamaño exacto de descarga, la licencia, la configuración recomendada y cómo se compara cada uno con los modelos de frontera en un índice público de inteligencia."),
    ('<li>Memory estimates for each download size</li>', '<li>Estimaciones de memoria para cada tamaño de descarga</li>'),
    ("<li>Sizes checked against Hugging Face, file by file</li>", "<li>Tamaños verificados contra Hugging Face, archivo por archivo</li>"),
    ("<li>Image, speech, OCR and other specialist models too</li>", "<li>También modelos especializados de imagen, voz, OCR y más</li>"),
    ('alt="Discover page comparing local models with frontier models"', 'alt="Página Descubrir comparando modelos locales con modelos de frontera"'),
    ("<h3>Chat that can use tools, with you in charge</h3>", "<h3>Un chat que usa herramientas, contigo al mando</h3>"),
    ("A local chat for the running engine: Markdown with highlighted code, folders, pins, memories and attachments for vision models. Turn on tools and every call shows inline with its arguments and result.",
     "Un chat local para el motor que está corriendo: Markdown con código resaltado, carpetas, fijados, memorias y adjuntos para modelos de visión. Activa las herramientas y cada llamada aparece en línea con sus argumentos y su resultado."),
    ("<li>Read-only local tools run on their own; the rest wait for Allow</li>", "<li>Las herramientas locales de solo lectura corren solas; el resto espera tu Permitir</li>"),
    ("<li>Per-chat context budget with a token estimate</li>", "<li>Presupuesto de contexto por chat con una estimación de tokens</li>"),
    ("<li>Export and import as Markdown or JSON</li>", "<li>Exporta e importa en Markdown o JSON</li>"),
    ('alt="A chat where one tool call ran on its own and a web fetch waits for Allow"', 'alt="Un chat donde una llamada a herramienta corrió sola y una consulta web espera Permitir"'),
    ("<h3>MCP tools, installed and tested</h3>", "<h3>Herramientas MCP, instaladas y probadas</h3>"),
    ("A sourced catalog of 22 MCP servers for web search, browsers, files, git, memory, databases and docs, each with its privacy class and license. Install and test one with the command shown first.",
     "Un catálogo con fuentes de 22 servidores MCP para búsqueda web, navegadores, archivos, git, memoria, bases de datos y documentación, cada uno con su nivel de privacidad y su licencia. Instala y prueba uno viendo antes el comando."),
    ("<li>One tools.json, written as MCP config into LM Studio, Claude Code, OpenCode, Continue, Cline and Zed</li>", "<li>Un solo tools.json, escrito como configuración MCP en LM Studio, Claude Code, OpenCode, Continue, Cline y Zed</li>"),
    ("<li>Reusable skills as plain Markdown files</li>", "<li>Skills reutilizables como archivos Markdown simples</li>"),
    ("<li>User scope only: never global, never elevated</li>", "<li>Solo para tu usuario: nunca global, nunca con permisos de administrador</li>"),
    ('alt="Tools page with the MCP server catalog and prerequisites"', 'alt="Página de herramientas con el catálogo de servidores MCP y sus requisitos"'),
    ("<h3>Benchmarks you can trust</h3>", "<h3>Benchmarks en los que puedes confiar</h3>"),
    ("Measure writing speed, time to first token and parallel requests. Turn the results into a card that shows what your computer can run.",
     "Mide la velocidad de escritura, el tiempo hasta el primer token y las solicitudes en paralelo. Crea una tarjeta que muestre qué puede ejecutar tu equipo."),
    ("<li>Thinking detected from the replies, not trusted from the request</li>", "<li>El thinking se detecta en las respuestas, no se asume por la solicitud</li>"),
    ("<li>Refuses comparisons that would mislead</li>", "<li>Rechaza comparaciones que serían engañosas</li>"),
    ("See power draw and energy estimates on supported NVIDIA GPUs", "Consulta la potencia y la energía estimada en GPU NVIDIA compatibles"),
    ("Flip an example performance card", "Dale la vuelta a una tarjeta de rendimiento de ejemplo"),
    ("<li>Imports and exports llmbench files</li>", "<li>Importa y exporta archivos de llmbench</li>"),
    ('alt="Benchmarks page with the before-you-run check and a new speed run"', 'alt="Página de benchmarks con la revisión previa y una nueva prueba de velocidad"'),
    ("<h3>Compare with machines like yours</h3>", "<h3>Compárate con equipos como el tuyo</h3>"),
    ("Community results, published reports and a reference PC, kept apart so you compare like with like: the same model, run type and thinking state.",
     "Resultados de la comunidad, reportes publicados y un PC de referencia, separados para que compares lo comparable: el mismo modelo, el mismo tipo de prueba y el mismo estado de thinking."),
    ("<li>Sharing is off until you turn it on</li>", "<li>Compartir está desactivado hasta que lo actives</li>"),
    ("<li>Filter by engine, hardware, run and verdict</li>", "<li>Filtra por motor, hardware, prueba y veredicto</li>"),
    ("<li>Quality and multi-agent runs can be shared too</li>", "<li>También se pueden compartir las pruebas de calidad y multiagente</li>"),
    ('alt="Community page with shared results, filters and like-for-like groups"', 'alt="Página de comunidad con resultados compartidos, filtros y grupos comparables"'),
    ("<h3>A dashboard you arrange yourself</h3>", "<h3>Un panel que ordenas a tu gusto</h3>"),
    ("Running engines, GPU memory, system load and your latest results at a glance. Add, remove and reorder panels to keep what matters to you.",
     "Motores corriendo, memoria de la GPU, carga del sistema y tus últimos resultados de un vistazo. Agrega, quita y reordena paneles para quedarte con lo que te importa."),
    ("<li>Live VRAM, RAM and engine status</li>", "<li>VRAM, RAM y estado de los motores en vivo</li>"),
    ("<li>Command palette on Ctrl+K, page jumps on Ctrl+1 to 9</li>", "<li>Paleta de comandos con Ctrl+K, saltos de página con Ctrl+1 a 9</li>"),
    ("<li>Light and dark themes that follow your system</li>", "<li>Temas claro y oscuro que siguen a tu sistema</li>"),
    ('alt="Dashboard in edit mode with panels being added and reordered"', 'alt="Panel en modo edición, agregando y reordenando paneles"'),
    # Features
    ("The details that save you an evening", "Los detalles que te ahorran una tarde"),
    ("<h3>One model folder</h3>", "<h3>Una sola carpeta de modelos</h3>"),
    ("Shared storage with hard links, so a 20 GB model never takes 40 GB. Reads GGUF headers, finds duplicates and shows how much space you can save.",
     "Almacenamiento compartido con enlaces duros, así un modelo de 20 GB nunca ocupa 40 GB. Lee los encabezados GGUF, encuentra duplicados y te muestra cuánto espacio puedes ahorrar."),
    ("<h3>Know your PC</h3>", "<h3>Conoce tu PC</h3>"),
    ("What your hardware can run, how fast each drive is, and where your models should live.",
     "Qué puede correr tu hardware, qué tan rápido es cada disco y dónde conviene guardar tus modelos."),
    ("<h3>Use it from your tools</h3>", "<h3>Úsalo desde tus herramientas</h3>"),
    ("Ready connection configs (endpoint and model) for Claude Code, OpenCode, Continue, Aider, Cline, Zed and Open WebUI.",
     "Configuraciones de conexión listas (endpoint y modelo) para Claude Code, OpenCode, Continue, Aider, Cline, Zed y Open WebUI."),
    ("<h3>Optimizer</h3>", "<h3>Optimizador</h3>"),
    ("Settings for several agents on one model, coding assistants or batch jobs, each labelled measured, estimate or rule of thumb.",
     "Ajustes para varios agentes sobre un mismo modelo, asistentes de código o trabajos por lote, cada uno marcado como medido, estimado o regla práctica."),
    ("<h3>Ask a bigger model</h3>", "<h3>Pregúntale a un modelo más grande</h3>"),
    ("A prompt builder that describes your setup and results, sanitized and ready to paste.",
     "Un generador de prompts que describe tu configuración y tus resultados, sin datos sensibles y listo para pegar."),
    ("<h3>Plain-language help</h3>", "<h3>Ayuda en palabras simples</h3>"),
    ('A skippable first-run guide that reads your hardware and suggests a first model, a glossary of every term, and a "?" next to settings. Quantization, context, KV cache and offload, explained without jargon.',
     'Una guía inicial que puedes saltar, que lee tu hardware y te sugiere un primer modelo, un glosario con cada término y un "?" junto a los ajustes. Cuantización, contexto, caché KV y offload, explicados sin jerga.'),
    ("<h3>For tinkerers</h3>", "<h3>Para quienes disfrutan trastear</h3>"),
    ("Raw engine arguments with a live command preview, environment variables, portable mode and a CLI.",
     "Argumentos directos del motor con vista previa del comando en vivo, variables de entorno, modo portable y una CLI."),
    ("<h3>Updates you control</h3>", "<h3>Actualizaciones bajo tu control</h3>"),
    ("Signed update manifests checked at startup and every six hours. Turn it off in Settings.",
     "Manifiestos de actualización firmados, revisados al iniciar y cada seis horas. Puedes desactivarlo en Ajustes."),
    ("<h3>Keyboard first</h3>", "<h3>Teclado primero</h3>"),
    ("Ctrl+K opens the command palette for pages, actions and glossary terms. Press ? for every shortcut, and Ctrl+1 to 9 to jump between pages.",
     "Ctrl+K abre la paleta de comandos para páginas, acciones y términos del glosario. Presiona ? para ver todos los atajos, y Ctrl+1 a 9 para saltar entre páginas."),
    # Simulator teaser
    ("How fast will it run? Check before you download.", "¿Qué tan rápido correrá? Revísalo antes de descargar."),
    ("Expected tokens per second for popular model sizes on Macs from M1 to M5, PC builds from an RTX 3060 to two RTX 3090s, shared-memory PCs and CPU-only machines, with llama.cpp, LM Studio, Ollama, MLX and vLLM side by side. Measured where someone ran it, with the source linked; labelled estimates everywhere else.",
     "Tokens por segundo esperados para tamaños de modelo populares en Macs de M1 a M5, PCs desde una RTX 3060 hasta dos RTX 3090, PCs con memoria compartida y equipos solo con CPU, con llama.cpp, LM Studio, Ollama, MLX y vLLM lado a lado. Medido donde alguien lo corrió, con la fuente enlazada; en el resto, estimaciones marcadas como tales."),
    ('aria-label="What is in the simulator"', 'aria-label="Qué trae el simulador"'),
    ('</strong>machines</li>', '</strong>equipos</li>'),
    ('</strong>models</li>', '</strong>modelos</li>'),
    ('</strong>engines</li>', '</strong>motores</li>'),
    ('</strong>measured cells</li>', '</strong>celdas medidas</li>'),
    ('href="simulator/">Open the speed simulator</a>', 'href="simulator/">Abrir el simulador de velocidad (en inglés)</a>'),
    ('href="simulator/#feel">What does tok/s feel like?</a>', 'href="simulator/#feel">¿Cómo se siente cada tok/s?</a>'),
    ('Writing speed with llama.cpp<span id="sim-mini-sub">Q4_K_M, one request, short prompt</span>',
     'Velocidad de escritura con llama.cpp<span id="sim-mini-sub">Q4_K_M, una solicitud, prompt corto</span>'),
    ('aria-label="Model size"', 'aria-label="Tamaño del modelo"'),
    ("Open the simulator for the full table of machines and engines.", "Abre el simulador para ver la tabla completa de equipos y motores."),
    ("Approximate: estimates land within about ±30% for decode. Your own benchmark beats any table.",
     "Aproximado: las estimaciones caen dentro de un ±30% para decode. Tu propio benchmark vale más que cualquier tabla."),
    # Machines
    ("How it runs on our own machines", "Cómo corre en nuestros propios equipos"),
    ("Writing speed measured with Anvil on the two computers it is built on: a desktop with a big graphics card and a thin laptop with no fan.",
     "Velocidad de escritura medida con Anvil en los dos computadores donde lo desarrollamos: uno de escritorio con una tarjeta gráfica grande y un notebook delgado sin ventilador."),
    ("<h3>RTX 5090 desktop</h3>", "<h3>PC con RTX 5090</h3>"),
    ("32 GB of VRAM + 128 GB of RAM, Windows", "32 GB de VRAM + 128 GB de RAM, Windows"),
    ("Basalt, part of the model in RAM", "Basalt, con parte del modelo en la RAM"),
    ("24 GB of unified memory, macOS", "24 GB de memoria unificada, macOS"),
    ("Chat writing speed, one request at a time, thinking off. RTX 5090: mean of two standard suite runs, 4-bit models with drafting on. MacBook Air: one quick suite run.",
     "Velocidad de escritura en chat, una solicitud a la vez, sin thinking. RTX 5090: promedio de dos corridas de la suite estándar, modelos de 4 bits con drafting. MacBook Air: una corrida de la suite rápida."),
    ("See every engine on the RTX 5090", "Ver todos los motores en la RTX 5090"),
    # Engines
    ("Works with the engines you already use", "Funciona con los motores que ya usas"),
    ('An engine (also called a runtime, backend or inference server) is the program that runs the model. Anvil installs and starts some itself and connects to the rest. Install, launch and benchmark are <a href="https://github.com/LucianoAdonis/anvil/blob/main/docs/E2E-ENGINES.md">checked end to end on Windows</a> for KoboldCpp, llamafile, llama-swap, Ollama, LocalAI and Jan.',
     'Un motor (también llamado runtime, backend o servidor de inferencia) es el programa que corre el modelo. Anvil instala e inicia algunos por su cuenta y se conecta al resto. La instalación, el inicio y el benchmark están <a href="https://github.com/LucianoAdonis/anvil/blob/main/docs/E2E-ENGINES.md">probados de punta a punta en Windows</a> (en inglés) para KoboldCpp, llamafile, llama-swap, Ollama, LocalAI y Jan.'),
    ('Logos are trademarks of their owners and appear only to identify the software. Anvil is not affiliated with or endorsed by these projects. Sources: <a href="https://github.com/LucianoAdonis/anvil/blob/main/docs/ENGINE-LOGOS.md">engine logo provenance</a>.',
     'Los logos son marcas de sus dueños y aparecen solo para identificar el software. Anvil no está afiliado a estos proyectos ni cuenta con su respaldo. Fuentes: <a href="https://github.com/LucianoAdonis/anvil/blob/main/docs/ENGINE-LOGOS.md">origen de los logos</a>.'),
    # Privacy
    ("How to keep your chats local", "Cómo mantener tus chats en tu equipo"),
    ("Choose a model running on your computer and leave online tools off. Remote engines can receive messages and document excerpts. Online tools can send data to other services. Benchmark sharing is optional.",
     "Elige un modelo que corra en tu equipo y deja desactivadas las herramientas en línea. Los motores remotos pueden recibir mensajes y fragmentos de documentos. Las herramientas en línea pueden enviar datos a otros servicios. Compartir benchmarks es opcional."),
    ('<span class="badge ok">Stored locally</span>', '<span class="badge ok">Datos guardados en tu equipo</span>'),
    ("<li>Prompts, replies, chats and memories</li>", "<li>Prompts, respuestas, chats y memorias</li>"),
    ("<li>Chat attachments and folder paths</li>", "<li>Adjuntos de los chats y rutas de carpetas</li>"),
    ("<li>Profiles and settings</li>", "<li>Perfiles y ajustes</li>"),
    ("<li>Engine API keys, which only the Rust side reads</li>", "<li>Las claves de API de los motores, que solo lee la parte en Rust</li>"),
    ('<span class="badge">Shared only when you press Share</span>', '<span class="badge">Solo se comparte si presionas Compartir</span>'),
    ("<li>Model, engine, suite, context and thinking state</li>", "<li>Modelo, motor, prueba, contexto y estado de thinking</li>"),
    ("<li>Median speeds and, for a quality check, the score</li>", "<li>Velocidades medianas y, en un control de calidad, el puntaje</li>"),
    ("<li>A hardware summary: OS, CPU, GPU, RAM and VRAM</li>", "<li>Un resumen del hardware: sistema operativo, CPU, GPU, RAM y VRAM</li>"),
    ("<li>A random install id, hashed by the server</li>", "<li>Un id de instalación aleatorio, que el servidor guarda como hash</li>"),
    ('Every folder Anvil writes, every network call and how to uninstall: <a href="https://github.com/LucianoAdonis/anvil/blob/main/docs/PRIVACY-AND-SAFETY.md">privacy and safety</a> and <a href="https://github.com/LucianoAdonis/anvil/blob/main/docs/COMMUNITY.md">community results</a>.',
     'Cada carpeta que Anvil escribe, cada conexión de red y cómo desinstalarlo: <a href="https://github.com/LucianoAdonis/anvil/blob/main/docs/PRIVACY-AND-SAFETY.md">privacidad y seguridad</a> y <a href="https://github.com/LucianoAdonis/anvil/blob/main/docs/COMMUNITY.md">resultados de la comunidad</a> (en inglés).'),
    # Download
    ('<h2 id="download-title">Get Anvil</h2>', '<h2 id="download-title">Descarga Anvil</h2>'),
    ('Each button downloads the installer directly. Release notes are <a href="https://github.com/LucianoAdonis/anvil/releases/latest">on GitHub</a>.',
     'Cada botón descarga el instalador directamente. Las notas de la versión están <a href="https://github.com/LucianoAdonis/anvil/releases/latest">en GitHub</a>.'),
    ("Windows 10 or 11, x64. Use the .exe for a per-user install, then open Engines to check for an existing engine.", "Windows 10 u 11, x64. Usa el .exe para instalar Anvil para tu usuario. Abre Motores para ver los motores que ya tienes."),
    (">Installer (.exe)</a>", ">Instalador (.exe)</a>"),
    (">MSI package (per machine, needs admin)</a>", ">Paquete MSI (para todo el equipo, pide administrador)</a>"),
    (">Command-line tool (Apple Silicon and Intel)</a>", ">Herramienta de línea de comandos (Apple Silicon e Intel)</a>"),
    (">Command-line tool</a>", ">Herramienta de línea de comandos</a>"),
    ("Open the .dmg and drag Anvil to Applications. Use GGUF on Intel or Apple Silicon. Apple Silicon also supports MLX.", "Abre el .dmg y arrastra Anvil a Aplicaciones. Usa GGUF en Intel o Apple Silicon. En Apple Silicon también puedes usar MLX."),
    (">Disk image (.dmg)</a>", ">Imagen de disco (.dmg)</a>"),
    ("<h3>Build from source</h3>", "<h3>Compila desde el código</h3>"),
    ("Rust, Node and pnpm. Works on Windows and macOS; Linux compiles in CI but is untested.", "Rust, Node y pnpm. Funciona en Windows y macOS; en Linux compila en CI, pero no está probado."),
    (">Build instructions</a>", ">Instrucciones de compilación</a>"),
    ('The Mac app is signed and notarized. Windows downloads are unsigned. SmartScreen may show a warning. See the <a href="https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md#verify-a-windows-download">Code signing policy</a> to check your download before opening it.',
     'La app para Mac está firmada y notarizada. Las descargas para Windows no están firmadas. SmartScreen puede mostrar una advertencia. Consulta la <a href="https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md#verify-a-windows-download">política de firma de código (Code signing policy)</a> para verificar tu descarga antes de abrirla.'),
    ('Windows builds are code-signed. Free code signing provided by <a href="https://about.signpath.io">SignPath.io</a>, certificate by <a href="https://signpath.org">SignPath Foundation</a>, so the installer shows "SignPath Foundation" as the publisher. Read the <a href="https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md">code signing policy</a>. The macOS app uses Developer ID signing and Apple notarization.',
     'Las versiones para Windows tienen firma de código. Firma de código gratuita de <a href="https://about.signpath.io">SignPath.io</a>, certificado de <a href="https://signpath.org">SignPath Foundation</a>, así que el instalador muestra "SignPath Foundation" como editor. Revisa la <a href="https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md">política de firma de código</a>. La app para macOS se firma con Developer ID y Apple la notariza.'),
    # FAQ
    ('<h2 id="faq-title">Questions</h2>', '<h2 id="faq-title">Preguntas</h2>'),
    ('Something missing? Read the <a href="https://github.com/LucianoAdonis/anvil/tree/main/docs" data-open-docs>documentation</a> or <a href="https://github.com/LucianoAdonis/anvil/issues">ask on GitHub</a>.',
     '¿Falta algo? Lee la <a href="https://github.com/LucianoAdonis/anvil/tree/main/docs" data-open-docs>documentación</a> (en inglés) o <a href="https://github.com/LucianoAdonis/anvil/issues">pregunta en GitHub</a>.'),
    ("<summary>Do I need a powerful PC?</summary>", "<summary>¿Necesito un PC potente?</summary>"),
    ('Start with a small model. Discover estimates memory needs from each file size. Other apps, longer chats and engine settings can change what fits.',
     'Empieza con un modelo pequeño. Discover estima la memoria necesaria según el tamaño de cada archivo. Otras apps, los chats largos y los ajustes del motor pueden cambiar lo que cabe.'),
    ("<summary>Is it free? Is there an account?</summary>", "<summary>¿Es gratis? ¿Hay que crear una cuenta?</summary>"),
    ("Anvil is free and open source under the MIT license. There is no account and no telemetry. The engines and models it downloads have their own licenses, which Anvil shows before you download.",
     "Anvil es gratis y de código abierto bajo la licencia MIT. No hay cuenta ni telemetría. Los motores y modelos que descarga tienen sus propias licencias, y Anvil te las muestra antes de descargar."),
    ("<summary>Does it send my data anywhere?</summary>", "<summary>¿Envía mis datos a alguna parte?</summary>"),
    ("Anvil saves chat history on your computer. Messages go to the engine you select. Remote engines and online tools can send data off your device. Downloads, model lookups, update checks and optional sharing also use the network.",
     "Anvil guarda el historial de chats en tu equipo. Los mensajes se envían al motor que elijas. Los motores remotos y las herramientas en línea pueden enviar datos fuera del equipo. Las descargas, las consultas de modelos, las actualizaciones y el envío opcional de resultados también usan la red."),
    ("<summary>How is this different from LM Studio or Ollama?</summary>", "<summary>¿En qué se diferencia de LM Studio u Ollama?</summary>"),
    ("Those are engines. Anvil sits on top of them: it installs and starts them, keeps one model folder for all of them, and measures them side by side with the same tests. You can keep using the engines you already have.",
     "Esos son motores. Anvil trabaja sobre ellos: los instala y los inicia, mantiene una sola carpeta de modelos para todos y los mide lado a lado con las mismas pruebas. Puedes seguir usando los motores que ya tienes."),
    ("<summary>Can a model run tools on my PC by itself?</summary>", "<summary>¿Un modelo puede usar herramientas en mi PC por su cuenta?</summary>"),
    ("Only read-only tools from local servers, or tools you listed yourself, run without asking. Anything that writes, runs code, browses or goes online waits for you to press Allow, and every call is shown with its result.",
     "Solo corren sin preguntar las herramientas de solo lectura de servidores locales, o las que tú agregaste a la lista. Todo lo que escribe, ejecuta código, navega o se conecta a internet espera a que presiones Permitir, y cada llamada se muestra con su resultado."),
    ('<summary>What is a "quant" or "context length"?</summary>', '<summary>¿Qué es un "quant" o el "largo de contexto"?</summary>'),
    ("A quant is a compressed version of a model: smaller and faster, slightly less precise. Context length is how much text the model can keep in mind at once. Anvil's built-in glossary explains these and other terms in plain words.",
     "Un quant es una versión comprimida de un modelo: más chica y más rápida, un poco menos precisa. El largo de contexto es cuánto texto puede tener en mente el modelo a la vez. El glosario de Anvil explica estos y otros términos en palabras simples."),
    ("<summary>Why does my antivirus or SmartScreen warn about it?</summary>", "<summary>¿Por qué mi antivirus o SmartScreen me advierte?</summary>"),
    ('The current builds are not code-signed yet, so Windows does not recognise the publisher. The source code and the build process are public on GitHub. Signed Windows builds are planned through the SignPath Foundation program (<a href="https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md">code signing policy</a>).',
     'Las versiones actuales todavía no tienen firma de código, así que Windows no reconoce al editor. El código fuente y el proceso de compilación son públicos en GitHub. Las versiones firmadas para Windows vienen a través del programa SignPath Foundation (<a href="https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md">política de firma de código</a>).'),
    ("Windows installers are signed by SignPath Foundation, which checks that they were built from Anvil's public source code on GitHub (<a href=\"https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md\">code signing policy</a>). A new signature can still meet SmartScreen's \"not commonly downloaded\" warning for a few days after a release, until enough people have downloaded it. An antivirus warning on a signed file is worth reporting to us and to the antivirus vendor.",
     "Los instaladores de Windows los firma SignPath Foundation, que verifica que se compilaron desde el código público de Anvil en GitHub (<a href=\"https://github.com/LucianoAdonis/anvil/blob/main/CODE_SIGNING_POLICY.md\">política de firma de código</a>). Una firma nueva igual puede recibir el aviso de SmartScreen de \"no se descarga con frecuencia\" durante algunos días después de una versión, hasta que suficientes personas la hayan descargado. Si tu antivirus advierte sobre un archivo firmado, vale la pena reportarlo a nosotros y al fabricante del antivirus."),
    # Docs dialog (the documents themselves are in English, so the dialog says so)
    ('<h2 id="docs-title">Documentation</h2>', '<h2 id="docs-title">Documentación</h2>'),
    ("Plain-language guides, kept in the repository next to the code.", "Guías en palabras simples, en el repositorio junto al código. Por ahora están en inglés."),
    ('aria-label="Close documentation"', 'aria-label="Cerrar documentación"'),
    ("<h3>Start here</h3>", "<h3>Para empezar</h3>"),
    ("<strong>Getting started</strong><span>Install, first run and the main screens.</span>", "<strong>Primeros pasos</strong><span>Instalación, primer inicio y las pantallas principales.</span>"),
    ("<strong>What Anvil changes on your PC</strong><span>Every folder it writes, every network call, how to uninstall.</span>", "<strong>Qué cambia Anvil en tu PC</strong><span>Cada carpeta que escribe, cada conexión de red, cómo desinstalarlo.</span>"),
    ("<h3>Using Anvil</h3>", "<h3>Usar Anvil</h3>"),
    ("<strong>llama.cpp router</strong><span>One URL for every tool: how profiles load on demand.</span>", "<strong>Router de llama.cpp</strong><span>Una URL para todas tus herramientas: cómo se cargan los perfiles a pedido.</span>"),
    ("<strong>Mac: MLX</strong><span>MLX-LM on Apple Silicon: install, models and the server.</span>", "<strong>Mac: MLX</strong><span>MLX-LM en Apple Silicon: instalación, modelos y el servidor.</span>"),
    ("<strong>Mac: the GPU memory limit</strong><span>Signing, notarization and how much memory the GPU may use.</span>", "<strong>Mac: el límite de memoria de la GPU</strong><span>Firma, notarización y cuánta memoria puede usar la GPU.</span>"),
    ("<strong>Hardware and storage</strong><span>The hardware view, upgrade advice and where to keep models.</span>", "<strong>Hardware y almacenamiento</strong><span>La vista del hardware, consejos de mejora y dónde guardar los modelos.</span>"),
    ("<span>Folders, memories, attachments, shortcuts and where chats are stored.</span>", "<span>Carpetas, memorias, adjuntos, atajos y dónde se guardan los chats.</span>"),
    ("<strong>Tools and MCP</strong><span>The catalog, the tool loop and its safety rules, client configs.</span>", "<strong>Herramientas y MCP</strong><span>El catálogo, el ciclo de herramientas y sus reglas de seguridad, configuraciones de clientes.</span>"),
    ("<strong>Model hub</strong><span>Where every size, license and score comes from.</span>", "<strong>Catálogo de modelos</strong><span>De dónde sale cada tamaño, licencia y puntaje.</span>"),
    ("<strong>Specialized models</strong><span>Image, OCR, speech, embeddings and other single-job models.</span>", "<strong>Modelos especializados</strong><span>Imagen, OCR, voz, embeddings y otros modelos de una sola tarea.</span>"),
    ("<strong>Your build</strong><span>Your hardware tier and what people with similar PCs run.</span>", "<strong>Tu equipo</strong><span>El nivel de tu hardware y qué corren personas con PCs parecidos.</span>"),
    ("<strong>Optimize</strong><span>The settings optimizer and the prompt builder.</span>", "<strong>Optimizar</strong><span>El optimizador de ajustes y el generador de prompts.</span>"),
    ("<h3>Measuring</h3>", "<h3>Medir</h3>"),
    ("<strong>Speed simulator</strong><span>Expected speed by machine and engine: the method, error bars and sources.</span>", "<strong>Simulador de velocidad</strong><span>Velocidad esperada por equipo y motor: el método, los márgenes de error y las fuentes.</span>"),
    ("<span>Run types, observed thinking, GPU sampling and the quality check.</span>", "<span>Tipos de prueba, thinking observado, medición de la GPU y el control de calidad.</span>"),
    ("<strong>Multi-agent test</strong><span>How Anvil simulates several coding agents sharing one engine.</span>", "<strong>Prueba multiagente</strong><span>Cómo Anvil simula varios agentes de código compartiendo un motor.</span>"),
    ("<strong>Community results</strong><span>What sharing sends, and how results are compared.</span>", "<strong>Resultados de la comunidad</strong><span>Qué envía la opción de compartir y cómo se comparan los resultados.</span>"),
    ("<strong>Engines, end to end</strong><span>Each engine installed, launched, benchmarked and stopped on Windows.</span>", "<strong>Motores, de punta a punta</strong><span>Cada motor instalado, iniciado, medido y detenido en Windows.</span>"),
    ("<strong>Engines on a Mac</strong><span>Every start path checked on a MacBook Air M4.</span>", "<strong>Motores en un Mac</strong><span>Cada forma de iniciar un motor, revisada en un MacBook Air M4.</span>"),
    (">15 December 2026</time>", ">15 de diciembre de 2026</time>"),
    ('List reviewed <time id="docs-reviewed"', 'Lista revisada el <time id="docs-reviewed"'),
    ('>All documents on GitHub</a>', '>Todos los documentos en GitHub</a>'),
]

# Paths in the English page that are relative to site/; the Spanish page lives one folder down.
RELATIVE = ("favicon.ico", "favicon.svg", "apple-touch-icon.png", "site.webmanifest", "styles.css", "script.js",
            "family/", "start.css", "fonts/", "screenshots/", "engines/", "machines/", "simulator/", "card/", "download/")


def build(html: str) -> str:
    missing = [en for en, _ in TEXT if en not in html]
    if missing:
        sys.exit("site/index.html no longer contains these strings; update scripts/site-es.py:\n- " + "\n- ".join(missing))
    for en, es in TEXT:
        html = html.replace(en, es)

    # Decimal commas for measured values in the results table. Leave model and version names alone.
    html = re.sub(r"(<td>(?:<strong>)?\d+)\.(\d+(?:</strong>)?</td>)", r"\1,\2", html)

    # One folder down: prefix relative asset and page paths with ../ (absolute URLs and #anchors untouched).
    alt = "|".join(re.escape(p) for p in RELATIVE)
    html = re.sub(r'((?:href|src|srcset)=")(' + alt + r')', r"\1../\2", html)

    # The simulator exists only in English: say so to browsers and screen readers. The visible
    # "(en inglés)" notes are in TEXT. Drop both when it gets a Spanish version.
    html = re.sub(r'(href="\.\./simulator/(?:#[\w-]+)?")', r'\1 hreflang="en"', html)

    html = html.replace('docs/REPEAT-FIELD-GUIDE.md">Guía de comparación', 'docs/REPEAT-FIELD-GUIDE.md#en-español">Guía de comparación')

    # The Spanish page's own identity.
    html = html.replace('<html lang="en" data-windows-signing=', '<html lang="es" data-base="../" data-windows-signing=')
    html = html.replace('<link rel="canonical" href="https://anvil.neorgon.org/" />', '<link rel="canonical" href="https://anvil.neorgon.org/es/" />')
    html = html.replace('<meta property="og:url" content="https://anvil.neorgon.org/" />', '<meta property="og:url" content="https://anvil.neorgon.org/es/" />')
    html = html.replace('<meta property="og:locale" content="en_US" />', '<meta property="og:locale" content="es_419" />')
    banner = "<!-- Generated from site/index.html by scripts/site-es.py. Edit the English page and the script, not this file. -->\n"
    return html.replace("<!doctype html>\n", "<!doctype html>\n" + banner, 1)


def main() -> None:
    html = SRC.read_text(encoding="utf-8")
    out = build(html)
    leftovers = [m for m in ('lang="en" data-windows', 'href="favicon.svg"', 'src="script.js"') if m in out]
    if leftovers:
        sys.exit(f"Spanish page still has English-page paths: {leftovers}")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(out, encoding="utf-8")
    print(f"Wrote {OUT.relative_to(ROOT)} ({len(TEXT)} strings translated)")


if __name__ == "__main__":
    main()
