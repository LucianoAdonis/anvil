// The glossary in Spanish, by entry id (glossary.ts has the English, the other names and the links).
// i18n.test.tsx fails when an entry is missing or has a different number of paragraphs.
import type { GlossaryWords } from "./i18n";

export const ES_GLOSSARY: Record<string, GlossaryWords> = {
  engine: {
    term: "Motor",
    short: "El programa que carga un archivo de modelo en la memoria y responde solicitudes por HTTP. llama.cpp, LM Studio, Ollama y KoboldCpp son motores.",
    body: [
      "Un archivo de modelo no hace nada por sí solo. Un motor lo lleva a la memoria, lo ejecuta en tu GPU o CPU y ofrece una API con la que hablan las apps de chat y las herramientas.",
      "Otras apps lo llaman runtime (LM Studio), backend (LocalAI), servidor de inferencia (vLLM, SGLang) o loader (text-generation-webui); es lo mismo. La mayoría de los motores habla la API de OpenAI, así que una misma app puede usar cualquiera.",
      "Los motores se diferencian en la velocidad, en los ajustes que ofrecen y en cómo guardan los modelos. Anvil instala e inicia algunos por su cuenta (desde su fuente oficial, con perfiles) y se conecta a los demás cuando están en marcha.",
    ],
    example: "llama.cpp se configura por completo con opciones de línea de comandos. LM Studio agrega una app fácil de usar sobre el mismo núcleo. Con Ollama basta un comando para descargar y ejecutar.",
  },
  model: {
    term: "Modelo",
    short: "El archivo con la red ya entrenada. Su tamaño en parámetros (por ejemplo, 8B) determina qué tan capaz puede ser y cuánta memoria necesita.",
    body: [
      "Un modelo es un archivo grande lleno de números (pesos). El motor lo ejecuta; el modelo determina lo que sabe y qué tan bien razona.",
      "El nombre suele incluir la familia, el tamaño y la variante: Qwen3.6-35B-A3B-Instruct es de la familia Qwen 3.6, con 35 mil millones de parámetros, 3 mil millones activos por token y entrenado para seguir instrucciones.",
    ],
  },
  parameters: {
    term: "Parámetros (B)",
    short: "Cuántos números tiene el modelo, en miles de millones. Más parámetros suele significar más capaz, más lento y con más memoria.",
    body: [
      "8B significa 8 mil millones de parámetros. Con la precisión completa de 16 bits cada uno ocupa 2 bytes, así que un modelo de 8B pesa unos 16 GB. Cuantizado a unos 4,5 bits pesa unos 5 GB.",
      "Para estimar rápido el tamaño del archivo: los parámetros en miles de millones por los bits por peso, dividido en 8, da los gigabytes.",
    ],
    example: "8B en Q4_K_M: 8 x 4,8 / 8 = unos 4,8 GB.",
  },
  gguf: {
    term: "GGUF",
    short: "El formato de modelo en un solo archivo que leen llama.cpp, LM Studio y Ollama. Contiene los pesos y los ajustes que el modelo necesita.",
    body: [
      "Un archivo GGUF lleva los pesos, el tokenizador, la plantilla de chat y datos como el largo de contexto con que se entrenó. Anvil lee ese encabezado para estimar la memoria antes de cargar nada.",
      "Los modelos grandes a veces vienen en partes (-00001-of-00003.gguf). Mantén todas las partes en una misma carpeta. Los modelos con visión traen un archivo mmproj adicional.",
    ],
  },
  quantization: {
    term: "Cuantización",
    short: "Guardar los pesos con menos bits para que el modelo sea más pequeño y rápido. Q4_K_M es un equilibrio habitual; Q8_0 es casi igual al original.",
    body: [
      "El número después de la Q es, más o menos, los bits por peso. Menos bits es más pequeño y rápido, pero un poco menos preciso. Las variantes K e I (Q4_K_M, IQ4_XS) eligen mejor qué partes conservan más precisión.",
      "Reglas prácticas: Q8_0 casi no pierde nada; Q5 y Q4_K_M pierden poco para chatear; por debajo de Q4 la calidad baja más rápido, sobre todo en modelos pequeños. Un modelo más grande en Q4 suele ser mejor que uno más pequeño en Q8.",
      "Las cuantizaciones UD o dinámicas (de Unsloth y otros) mantienen más precisión en las capas sensibles con el mismo tamaño.",
    ],
    example: "Un modelo de 35B: unos 70 GB en 16 bits, 37 GB en Q8_0 y 21 GB en Q4_K_M.",
  },
  context: {
    term: "Largo de contexto",
    short: "Cuántos tokens puede ver el modelo a la vez: tus mensajes, sus respuestas, los archivos y lo que devuelven las herramientas. Más contexto necesita más memoria.",
    body: [
      "Todo lo que hay en una conversación cuenta para el contexto. Cuando se llena, el motor descarta o rechaza la parte más antigua, y algunos lo hacen sin avisar.",
      "El modelo tiene un máximo de entrenamiento (está en su GGUF), pero el motor solo reserva lo que pides. La memoria de la caché KV crece con el contexto que elijas, así que pedir 128K en una GPU pequeña puede sacar parte del modelo de la VRAM.",
      "En Anvil el contexto es por slot. Con 4 slots en paralelo de 32K cada uno, el motor reserva 128K en total.",
    ],
    example: "Los agentes de programación piden de 32K a 64K. Para un chat simple bastan 8K.",
  },
  "kv-cache": {
    term: "Caché KV",
    short: "Memoria que el motor guarda por cada token del contexto para no calcularlo otra vez. Crece con el largo del contexto y con los slots.",
    body: [
      "Por cada token del contexto, el modelo guarda claves y valores en cada capa. Eso es la caché KV, y está junto a los pesos, normalmente en la VRAM.",
      "Su tamaño depende del diseño del modelo: los que usan atención agrupada o híbrida necesitan mucho menos por token. La estimación de Anvil lee esos números del GGUF.",
    ],
  },
  "kv-cache-quant": {
    term: "Tipo de caché KV",
    short: "Guarda la caché KV con menos precisión. q8_0 ocupa la mitad de memoria con una pérdida difícil de medir; q4_0 ahorra más, pero puede empeorar las respuestas con contextos largos.",
    body: [
      "f16 es lo predeterminado. q8_0 es un ahorro seguro para la mayoría de los modelos. q4_0 es el último recurso cuando necesitas un contexto largo en una GPU pequeña.",
      "En la mayoría de sus versiones, llama.cpp necesita flash attention para cuantizar la parte V de la caché.",
    ],
  },
  vram: {
    term: "VRAM y RAM",
    short: "La VRAM es la memoria de la tarjeta gráfica y es rápida. La RAM es la memoria principal del computador y es mucho más lenta para ejecutar un modelo.",
    body: [
      "Un modelo va más rápido cuando los pesos y la caché KV caben por completo en la VRAM. Si no caben, parte del modelo queda en la RAM y la CPU o el bus PCIe hacen todo más lento, a menudo entre 3 y 10 veces.",
      "En Windows, la GPU puede tomar RAM prestada sin avisar («memoria de GPU compartida»). No hay ningún error, simplemente se vuelve lento. Por eso Anvil avisa cuando la VRAM está casi llena durante un benchmark.",
      "Deja entre 1 y 2 GB de VRAM libres para el escritorio y las otras apps.",
    ],
  },
  "unified-memory": {
    term: "Memoria unificada",
    short: "En Apple Silicon y algunos notebooks, la CPU y la GPU comparten la misma memoria. De forma predeterminada, macOS deja que la GPU use cerca del 75%.",
    body: [
      "Un Mac con 64 GB normalmente puede darle unos 48 GB al modelo. Anvil usa esa parte para estimar qué cabe.",
    ],
  },
  offload: {
    term: "Capas en la GPU (offload)",
    short: "Cuántas capas del modelo van a la GPU. max las pone todas ahí; un número menor deja el resto en la RAM, que es más lenta.",
    body: [
      "Los modelos son pilas de capas. Con offload completo, todas corren en la GPU. Si el modelo es demasiado grande, puedes poner algunas capas en la GPU y el resto en la CPU. Funciona, pero cada capa que queda fuera baja la velocidad.",
      "Con los modelos de mezcla de expertos conviene más dejar los pesos de los expertos en la RAM y todo lo demás en la GPU (llama.cpp --n-cpu-moe o -ot). Agrégalo como argumento directo en un perfil de Anvil.",
    ],
    example: "max: todas las capas en la GPU. off: solo CPU. 30: las primeras 30 capas en la GPU.",
  },
  moe: {
    term: "MoE y parámetros activos",
    short: "Un modelo de mezcla de expertos solo usa algunas de sus partes por token. 35B-A3B tiene 35B de parámetros en total, pero va casi tan rápido como un modelo de 3B.",
    body: [
      "La velocidad depende de los parámetros activos (el número con la A). La memoria depende del total: todos los expertos tienen que estar cargados en alguna parte.",
      "Por eso los modelos MoE son buenos para equipos con mucha RAM y una GPU modesta: pon los expertos en la RAM y el resto en la GPU, y siguen siendo útiles.",
    ],
    example: "Qwen3.6-35B-A3B en Q4 necesita unos 21 GB, pero escribe tan rápido como un modelo de 3B.",
  },
  tokens: {
    term: "Token",
    short: "La unidad que los modelos leen y escriben: una palabra, parte de una palabra o un símbolo. En inglés, un token equivale a unas 0,75 palabras.",
    body: ["El largo del contexto, la velocidad y los límites de las API se cuentan en tokens. El código y los textos que no están en inglés suelen ocupar más tokens por palabra."],
  },
  "tokens-per-second": {
    term: "Tokens por segundo",
    short: "Qué tan rápido escribe el modelo. Unos 10 tok/s se leen con comodidad; los agentes de programación se sienten bien por encima de 40.",
    body: [
      "Anvil informa por separado la velocidad de decode (escribir) y la de prefill (leer), porque dependen de cosas distintas. La velocidad agregada suma todas las solicitudes en paralelo.",
    ],
  },
  "gpu-power": {
    term: "Potencia y energía de la GPU",
    short: "Los watts (W) miden cuánta potencia consume la GPU. Los watt-hora (Wh) estiman cuánta energía usó durante el tiempo medido.",
    body: [
      "Anvil toma lecturas de una GPU NVIDIA compatible durante el benchmark. Los otros programas que usan esa GPU influyen en las lecturas. No se incluyen la CPU, la pantalla ni los demás componentes.",
      "El consumo promedio considera el tiempo entre lecturas. Las lecturas que faltan y los intervalos largos se omiten. El máximo registrado puede no captar picos breves. Compara la energía solo entre trabajos similares y tiempos similares.",
    ],
    example: "Una GPU que promedia 120 W durante 30 segundos usa cerca de 1 Wh.",
  },
  "prefill-decode": {
    term: "Prefill y decode",
    short: "Prefill es cuando el modelo lee tu prompt, muchos tokens a la vez. Decode es cuando escribe la respuesta, un token a la vez.",
    body: [
      "El prefill depende de la capacidad de cálculo de la GPU y es rápido (cientos o miles de tokens por segundo). El decode depende del ancho de banda de la memoria y es mucho más lento.",
      "Con prompts largos (archivos grandes, resultados de herramientas de un agente) el prefill importa mucho. En un chat corto, lo que cuenta es el decode.",
    ],
  },
  ttft: {
    term: "Tiempo hasta el primer token",
    short: "Cuánto esperas hasta que aparece la primera palabra. Es sobre todo el tiempo de prefill, más la espera en la cola.",
    body: ["Aumenta con un prompt largo o con un modelo que razona mucho antes de responder."],
  },
  thinking: {
    term: "Razonamiento (thinking)",
    short: "Algunos modelos escriben un razonamiento oculto antes de la respuesta. Puede mejorar las respuestas difíciles, pero cuesta tiempo y tokens.",
    body: [
      "Los modelos que razonan (Qwen3, DeepSeek R1, gpt-oss y otros) pueden gastar cientos o miles de tokens antes de responder. Para tareas cotidianas, muchas veces es tiempo perdido.",
      "Anvil lo apaga de forma predeterminada, registra su estado en cada benchmark y revisa las respuestas para ver qué hizo realmente el motor. Los resultados con distinto estado de razonamiento nunca se comparan como una carrera de velocidad.",
    ],
    example: "En el PC con RTX 5090 de quien creó Anvil, un trabajo real de extracción de 20 páginas fue 4,2 veces más rápido sin razonamiento, con una precisión similar (2026-11-28, n=1 trabajo en cada modo).",
  },
  parallel: {
    term: "Slots en paralelo",
    short: "Cuántas solicitudes atiende el motor al mismo tiempo. Más slots ayudan a los agentes y a varias personas a la vez, y se reparten el contexto.",
    body: [
      "Cada slot recibe su propia parte del contexto. El rendimiento total suele subir con más slots, mientras que cada solicitud va un poco más lenta.",
      "La prueba en paralelo de Anvil (1, 2, 4, 8) mide cuánto se gana en tu equipo.",
    ],
  },
  speculative: {
    term: "Decodificación especulativa y MTP",
    short: "Un truco para escribir más rápido: adivinar varios tokens a bajo costo y dejar que el modelo grande los revise en un paso. El resultado es el mismo, a menudo entre 1,5 y 3 veces más rápido.",
    body: [
      "La decodificación especulativa clásica usa un modelo borrador pequeño de la misma familia. La predicción de varios tokens (MTP) usa partes adicionales dentro del propio modelo, así que no hace falta un segundo modelo.",
      "Ayuda más con textos predecibles, como el código. Agrega las opciones del motor (llama.cpp --model-draft o sus opciones de MTP) como argumentos directos en un perfil.",
    ],
  },
  "flash-attention": {
    term: "Flash attention",
    short: "Una forma más rápida y liviana de calcular la atención. Hoy suele venir activada; en llama.cpp hace falta para cuantizar la caché KV.",
    body: ["Déjala en el valor del motor, salvo que un modelo funcione mal con ella."],
  },
  temperature: {
    term: "Temperatura",
    short: "Qué tan al azar son las respuestas. Con 0 siempre es la misma; cerca de 0,7 varían. La ficha del modelo suele recomendar un valor.",
    body: ["Los benchmarks de Anvil usan temperatura 0 para que se puedan repetir."],
  },
  embeddings: {
    term: "Embeddings",
    short: "Un modelo que convierte texto en una lista de números, de modo que los textos parecidos quedan cerca. Se usa para búsquedas y RAG, no para chatear.",
    body: ["Los modelos de embeddings son pequeños y rápidos. En Descubrir están entre los modelos especializados."],
  },
  mmproj: {
    term: "Proyector de visión (mmproj)",
    short: "El archivo adicional que permite que un modelo vea imágenes. Va junto al GGUF y tiene que corresponder al modelo.",
    body: ["Descarga el mmproj del mismo repositorio que el modelo y mantén los dos juntos."],
  },
  "chat-template": {
    term: "Plantilla de chat",
    short: "Cómo se convierte una conversación en el texto exacto con el que se entrenó el modelo. Una plantilla equivocada da respuestas raras o cortadas.",
    body: ["Los archivos GGUF actuales traen su plantilla. Anvil inicia llama.cpp con --jinja para usarla, lo que además permite que funcionen las llamadas a herramientas."],
  },
  "openai-api": {
    term: "API compatible con OpenAI",
    short: "La forma común en que las apps hablan con los motores. Apunta una app a http://127.0.0.1:<port>/v1 y funcionará con cualquier motor que la hable.",
    body: ["Nada sale de tu PC: la dirección es tu propio equipo. La página Integraciones escribe los ajustes para las herramientas más comunes."],
  },
  port: {
    term: "Puerto",
    short: "El número en la dirección del motor. Dos motores no pueden usar el mismo. LM Studio usa 1234, Ollama 11434 y llama-server 9931 de forma predeterminada (8080 en versiones anteriores a octubre de 2026).",
    body: ["Anvil revisa los puertos habituales para encontrar motores en marcha, y puedes agregar más en Ajustes."],
  },
  profile: {
    term: "Perfil",
    short: "La configuración guardada de un motor: modelo, contexto, slots, capas en la GPU, caché KV, razonamiento y argumentos directos. Cada uno es un archivo TOML.",
    body: [
      "Los perfiles están en la carpeta profiles de Anvil como TOML simple. Edítalos en la app o en un editor de texto; el editor de perfiles muestra la línea de comandos exacta que se ejecuta.",
      "Los benchmarks registran el perfil con que se hicieron, así que un resultado siempre dice cómo se midió.",
    ],
  },
  "raw-args": {
    term: "Argumentos directos y entorno",
    short: "Cualquier opción del motor para la que Anvil no tiene un campo; va al final y se pasa tal como la escribes. Las variables de entorno van al proceso del motor.",
    body: [
      "Usa argumentos directos para las opciones de llama.cpp que no están en el formulario, como --alias o --override-kv. Pon entre comillas los valores con espacios.",
      "Usa variables de entorno con los motores que las leen; por ejemplo, OLLAMA_NUM_PARALLEL, o CUDA_VISIBLE_DEVICES para elegir una GPU.",
      "La vista previa muestra el comando exacto. Avisa cuando un argumento directo repite una opción que Anvil ya pone y, en llama.cpp, cuando la versión instalada no conoce una opción o le cambió el nombre.",
    ],
  },
  benchmark: {
    term: "Benchmark",
    short: "Un conjunto fijo de prompts que se mide siempre igual, para poder comparar resultados entre motores, ajustes y equipos.",
    body: [
      "Quick toma cerca de un minuto; standard y deep incluyen prompts más largos y más solicitudes en paralelo. Cada resultado registra un resumen del hardware, el estado de razonamiento y un veredicto de validez.",
      "Antes, cierra los juegos y otras apps que usen mucho la GPU: la revisión previa muestra lo que podría alterar los números.",
    ],
  },
  fit: {
    term: "Estimación de si cabe",
    short: "Descubrir estima si un modelo cabe según el tamaño de cada archivo. Un modelo aparece en Fits my PC si alguna de sus variantes podría caber, aunque sea más lenta con ayuda de la CPU.",
    body: ["La biblioteca también puede usar el encabezado del archivo descargado para estimar la memoria con un contexto y un tamaño de caché concretos. El uso real depende del motor, de tus ajustes y de las otras apps abiertas."],
  },
  "hard-link": {
    term: "Enlace duro",
    short: "Un segundo nombre para el mismo archivo en el mismo disco. Anvil lo usa para mostrarle un modelo a LM Studio sin copiar gigabytes.",
    body: ["Si eliminas un nombre, el otro sigue funcionando. Los enlaces duros solo funcionan dentro de un mismo disco; entre discos distintos, Anvil pregunta antes de copiar."],
  },
  portable: {
    term: "Modo portable",
    short: "Guarda todos los archivos de Anvil en una sola carpeta que tú eliges: define ANVIL_HOME o pon un archivo portable.flag vacío junto al programa.",
    body: [
      "Con portable.flag junto al ejecutable, Anvil guarda todo en una carpeta AnvilData a su lado. Si ANVIL_HOME está definida, tiene prioridad.",
      "Las carpetas propias de los motores (LM Studio, Ollama) se quedan donde esas apps las tienen.",
    ],
  },
  "speed-feel": {
    term: "Cómo se siente cada tok/s",
    short: "Con menos de 10 tok/s escribe más lento de lo que lees; por encima de unos 20, un chat normal se siente inmediato. Con prompts largos, la velocidad de prefill determina la espera hasta la primera palabra.",
    body: [
      "Una persona lee entre 200 y 350 palabras por minuto, unos 4 a 8 tokens por segundo. Por debajo de eso, esperas al modelo; entre 10 y 20 va a tu ritmo; por encima de 20 el chat se siente inmediato; por encima de 40 el código y las respuestas largas llegan en segundos, que es lo que necesitan los agentes de programación.",
      "El largo importa tanto como la velocidad. A 20 tok/s, una respuesta de 300 tokens toma 15 segundos, una de 1.000 tokens 50 segundos y un archivo de código de 4.000 tokens más de 3 minutos. A 80 tok/s, ese mismo archivo toma menos de un minuto.",
      "El prefill (leer el prompt) determina cuánto esperas antes de ver algo. A 500 tok/s, un prompt de 4K toma 8 segundos y uno de 64K más de 2 minutos; a 5.000 tok/s ambos son rápidos. Los prompts largos se leen más lento que los cortos, y el decode baja a medida que se llena el contexto.",
      "La página Simulador de velocidad tiene una versión interactiva con controles, y cada resultado de benchmark lleva a ella con sus propios números.",
    ],
    example: "Chat cómodo: 20 tok/s o más. Un agente de programación que lee archivos completos: 40 tok/s o más al escribir y 1.000 tok/s o más al leer.",
  },
};
