# Evaluación con IA — Busca Empleos

## Qué es y por qué se usa DeepSeek

Uso DeepSeek mediante una API compatible con el formato de Chat Completions de OpenAI. Esta integración no mide calidad ni costos reales frente a otros proveedores; no implemento otros proveedores en este cambio.

**Catálogo:** `deepseek-flash` (predeterminado) y `deepseek-v4-pro`. Normalizo el alias legacy `deepseek-v4-flash` a Flash; no representa otro modelo ni una versión fijada.
**URL:** `https://api.deepseek.com/v1/chat/completions`.
**API key:** Variable de entorno `DEEPSEEK_API_KEY`.
**SDK:** Ninguno — usa `fetch()` nativo de Node.js 22 (menos dependencias).

## Archivos involucrados

| Archivo | Responsabilidad |
|---------|----------------|
| `backend/src/config/deepseek.js` | Función `consultarDeepSeek()` que envía mensajes y retorna la respuesta en texto. |
| `backend/src/config/presupuesto-evaluacion.js` | Presupuesto de salida de evaluación compartido entre el cliente y la guardia de tanda acotada. |
| `backend/src/servicios/servicio-evaluacion.js` | Construye prompts, evalúa ofertas, integra parser + reglas, actualiza la BD. |
| `backend/src/servicios/evaluacion/contrato-compacto.js` | Lee el JSON compacto vivo y comprueba claves, límites y procedencia literal de la evidencia. `parser-respuesta-ia.js` conserva el lector histórico. |
| `backend/src/servicios/evaluacion/reglas-exclusion.js` | Señales consultivas para Java, Senior/SR/Lead, inglés y ubicación/modalidad. No emite decisiones de la aplicación. |
| `backend/src/controladores/controlador-evaluacion.js` | Recibe request HTTP y dispara la evaluación de todas las pendientes. |

## Configuración del cliente (deepseek.js)

### `consultarDeepSeek(mensajeSistema, mensajeUsuario, modelo, opciones = {})`

Envío Chat Completions con `fetch` nativo y los dos mensajes `system`/`user`:

| Tarea | Razonamiento | Formato | Salida máxima | Timeout por intento |
| --- | --- | --- | --- | --- |
| Evaluación | `thinking: { type: 'enabled' }`, `reasoning_effort: 'low'` | `json_object` | 8192 tokens | 60000 ms |
| CV (`opciones.importacionCv: true`) | Igual | `json_object` | 16384 tokens | 120000 ms |

No envío temperatura: DeepSeek la ignora con razonamiento. Conservo los valores
históricos sin presentarlos como operativos. Mantengo Pro si fue seleccionado para
CV; no elijo Flash automáticamente. Estos límites son presupuestos, no garantía de
completitud para cualquier documento. Conservo hasta tres reintentos transitorios.
En evaluación interpreto `Retry-After` en segundos o como fecha HTTP UTC
(IMF-fixdate, RFC 850 o asctime). Si pide más de 60 segundos antes de otro intento,
incluso con un entero que no cabe en `Number`, devuelvo
el error HTTP técnico en ese momento: no detengo el lote durante esa espera ni
envío antes de lo pedido. Hasta 60 segundos se respeta la espera; no es un límite
total de la consulta con reintentos. Si la cabecera no se interpreta, se conserva
el backoff normal. No cambia la espera del flujo de importación de CV.

Exijo `choices` no vacío, `finish_reason: 'stop'`, contenido textual no vacío y un
objeto JSON válido antes del parser estricto de la tarea. `length`, salida vacía o
JSON inválido son fallos técnicos recuperables, nunca rechazos laborales ni hits de
caché exitosos. Valido también API key y modelo compatible.

El callback opcional `opciones.alRecibirMetadatos` recibe modelo solicitado,
`max_tokens` efectivo sin modificarlo, duración total (incluidos reintentos/backoff)
y, si están disponibles, modelo reportado, `finish_reason` y tokens de
entrada/salida/razonamiento. Solo acepto modelos del catálogo y el alias legacy;
omito identificadores desconocidos, aunque parezcan nombres de modelo válidos.
Solo acepto los cierres exactos `stop`, `length`, `content_filter`, `tool_calls`,
`function_call`, `aborted` e `insufficient_system_resource`; omito cualquier otro
texto. Los tokens deben ser enteros seguros no negativos: cero es válido, ausencia
no equivale a cero. No exporto `reasoning_content`, prompts, CV ni respuestas.
Después de validar la credencial y el modelo, cuento localmente los bytes UTF-8
exactos del contenido que va en `messages[].content`: `bytes_mensaje_sistema`
para el mensaje de sistema y `bytes_mensaje_usuario` para el de usuario. Por
ejemplo, con los textos sintéticos `" A\n"` (espacio, A, salto de línea) y `"ñ😀"`,
los tamaños son 3 y 6 bytes, respectivamente. `""` aporta 0; si el argumento es
`null`, `undefined` o no es un string primitivo, omito su campo sin convertirlo.
No son tokens ni el tamaño total del cuerpo HTTP serializado. No recorto ni
normalizo mensajes; el proveedor no puede sobrescribir estas medidas.

El callback se ejecuta una vez por consulta, también ante fallo de transporte;
sus excepciones no invalidan una respuesta ni generan solicitudes adicionales.
El retorno sigue siendo texto. Ver [preferencias](preferencias.md) y [comparación manual pendiente](comparacion-deepseek-issue-26.md).

### Diagnóstico de fallos de evaluación (#70, #116)

Consumo ese callback en el evaluador existente. Cada fallo registra un único
`console.error('[Evaluación] Fallo técnico de IA', campos)` con ID numérico seguro,
metadatos anteriores y código normalizado; nunca registro el objeto Error, stack,
mensajes originales, respuestas ni evidencias del parser. No agrego un evento
para evaluaciones válidas, exclusiones o hits de caché. Si se registra un fallo
sin una consulta al proveedor, no se inventan tamaños.

| Código diagnóstico | Evidencia disponible |
| --- | --- |
| `SALIDA_TRUNCADA` | Cierre `length`, incluso con JSON aparentemente completo |
| `SALIDA_INCOMPLETA` | Otro cierre o cierre desconocido/ausente |
| `CHOICES_AUSENTES` | Sin primera elección |
| `SALIDA_VACIA` | Cierre `stop` sin contenido textual usable |
| `JSON_INVALIDO` | Sobre o contenido no JSON válido/objeto |
| `RESPUESTA_INVALIDA` | Tipos, rangos, citas de entrada o coherencia rechazados en la evaluación |
| `HTTP_4xx` / `HTTP_5xx` | Estado HTTP numérico del último intento fallido |
| `TIMEOUT` | Aborté por vencimiento del timeout del intento |
| `CANCELADA` | El transporte devolvió `AbortError` sin vencer ese timeout |
| `ERROR_TRANSPORTE` | Otro fallo de transporte |
| `ERROR_EVALUACION` | Error inesperado sin código reconocido |

Mantengo `SALIDA_INCOMPLETA` en el error público del cliente para elecciones
ausentes/contenido vacío: la clasificación más precisa viaja por el callback,
sin cambiar el contrato HTTP de importación CV. La cancelación del lote sigue
siendo entre ofertas: no aborta la petición ya iniciada ni equivale a `CANCELADA`.

En API/persistencia conservo resultados de error y mensajes técnicos seguros,
sin copiar `SyntaxError.message` ni valores rechazados en los mensajes técnicos.
Conservo el contrato semántico previo del parser: porcentaje, flags de
inconsistencia/invalidez y explicación estructurada; nunca copio esos textos al
registro diagnóstico. La telemetría no se guarda en caché ni firma ni requiere columnas nuevas.
Sigo usando `actualizarEvaluacion`/`registrarErrorEvaluacion` y confirmo caché después
del UPDATE exitoso. No cambio resultados correctos, decisiones manuales ni
postulaciones. Mantengo cuatro intentos máximos de transporte, modelos,
razonamiento, prompts y scoring: no hay evidencia para más reintentos.

El detalle de la oferta muestra el mensaje persistido del último intento. Un
cierre `length` indica que la respuesta terminó antes de completarse: no obtuve
una evaluación nueva válida, aun si el contenido parece JSON completo. Otro cierre
incompleto tiene un mensaje distinto. Un cierre `stop` tampoco garantiza validez:
puede faltar contenido, fallar el parseo de JSON o no cumplirse el contrato de evaluación.

Un fallo técnico no es un rechazo laboral. Si la oferta ya tenía un resultado
válido, incluso «Por confirmar», solo registro el diagnóstico y conservo ese
resultado; si no, la oferta sigue pendiente. No incorporo el fallo a la caché.

**Límite de la evidencia:** al reiniciar, el sistema puede reconstruir el progreso
desde el último lote persistido y mostrar un error histórico sin ejecutar una
consulta nueva. No reclasifico ni reescribo mensajes históricos genéricos: no
identifican un código exacto. Los mocks de transporte y almacenamiento prueban el
diagnóstico, no que DeepSeek funcione hoy, que se haya llenado la entrada o que
más presupuesto de salida resuelva el truncamiento. Los tamaños de fallos no
permiten calcular por sí solos una tasa de fallos: falta el total de consultas.
Tampoco reconstruyen las solicitudes históricas ni demuestran que el tamaño de
los mensajes haya causado un truncamiento. El conteo no agrega solicitudes ni
cambia el cuerpo, el presupuesto, la firma o la caché; no mide mejoras de costo,
latencia ni tasa de éxito.

### Presupuesto vigente de evaluación (#185)

Tras diagnosticar cinco respuestas con `length` y 4096 de 4096 tokens de salida
consumidos, aumento solo el máximo de evaluación a 8192 tokens para Flash y Pro.
La importación de CV sigue en 16384. No cambio el razonamiento, el contrato
binario, la validación, el timeout ni los reintentos; `length` y las respuestas
inválidas siguen siendo fallos técnicos, no rechazos.

La tanda acotada reserva antes de cada intento el costo conservador de entrada
más la salida máxima efectiva, con las mismas tarifas y topes de solicitudes,
tiempo y USD 0,25. Con una reserva mayor puede caber un intento menos; si no hay
margen, corto antes de enviar. La salida adicional, si se usa, puede aumentar el
costo y la latencia.

El nuevo límite cambia la firma de criterios, no el hash de la oferta. Una
solicitud nueva no reutiliza una entrada de caché firmada con 4096; no borro
esas entradas ni reevalúo históricos de oficio. Un intento fallido no sustituye
una decisión previa ni altera postulaciones. Las pruebas con dobles verifican
estos contratos, no una reducción de truncamientos: medirla requiere una corrida
posterior autorizada.

### Comparación de presupuesto de salida (#117, antecedente cerrado)

La preparación del ensayo se integró; la ejecución real posterior fue privada y
ya terminó. Según el informe del titular, hubo cuatro intentos (dos pares), no
se reprodujo `length` y el caso 17 activó el corte por deterioro semántico. El
caso 15 no se envió. No se acreditó un beneficio al adoptar 8192: la evaluación
mantiene 4096. El defecto semántico se trató después por separado en #120/#121.
No se publican los JSON privados ni se autoriza repetir el ensayo.

El protocolo original se conserva a continuación como referencia histórica.
Preveía tres casos del [corpus sintético](../backend/tests/fixtures/casos-muestra-matching.js),
fijados por SHA: 16 (obligatorios cumplidos y deseable ausente), 17 (coherencia
entre decisión y porcentaje) y 15 (requisitos «Por confirmar»). Comparar cada caso
con 4096 y 8192: mismo modelo, razonamiento, prompt, contrato y entrada. No usar
CV, ofertas ni perfiles privados, DB o caché productiva, ni iniciar el backend.

- Contar **hasta seis intentos HTTP efectivos**, sin reintentos automáticos en el
  experimento, sin cambiar la política de la aplicación. `8192` es una hipótesis.
- Revalidar [modelo y parámetros](https://api-docs.deepseek.com/api/create-chat-completion/),
  [tarifas vigentes](https://api-docs.deepseek.com/quick_start/pricing/) y el techo
  conservador de tokens de entrada de los payloads sin hacer llamadas extra.
  No empezar si el peor costo total no se puede acotar a **US$0.10**; antes de
  cada intento verificar que el peor costo restante cabe en ese presupuesto.
- Cortar si se alcanza el límite de intentos, si hay un error de autenticación o
  transporte, costo no acotable, datos privados o deterioro material confirmado
  de requisitos, evidencias o decisiones. Un `length` es un resultado técnico a
  medir: no aceptar su contenido ni ampliar la muestra si no se reproduce.
- Registrar por SHA, caso y variante: intentos, `finish_reason`, validación de
  contrato y reglas (umbral del 60 %, vetos, deseables y «Por confirmar»), tokens de
  entrada/salida/razonamiento, costo calculado y latencia, sin contenido privado ni
  razonamiento del proveedor. Un `stop` inválido se analiza por separado.

**Preparación local, sin consumo** (desde la raíz del checkout):

```sh
node backend/scripts/comparacion-presupuesto-117.js --preparar
node --test backend/tests/scripts/comparacion-presupuesto-117.node.cjs
```

El primer comando comprueba que los archivos efectivos del ejecutor, las entradas
sintéticas y el validador coinciden byte por byte con el commit anunciado. Muestra
el SHA, los hashes de los seis cuerpos HTTP, la huella común de cada par sin
`max_tokens` y el peor costo calculado, sin mostrar los mensajes. El caso 17 no envía su
respuesta simulada ni la usa como oráculo. Ningún caso es una etiqueta humana
aprobada. El ejecutor usa los constructores de mensajes y el parser del contrato,
no el cliente de la aplicación ni su política de reintentos.

La cota de entrada no es un conteo de tokens: parte del máximo de bytes UTF-8 del
JSON y del formato completo de chat, y agrega 1024 tokens de margen. La
[revisión pública de Flash-1017](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1017/tree/08c8657f02291e11b6f6b63e0e16014f8e748518)
usa un tokenizador BPE de bytes sin prefijo en el pretokenizador: partir de un
símbolo por byte y aplicar fusiones no aumenta el conteo. La plantilla incluye los
roles, el prefijo de esfuerzo y el inicio de razonamiento. Se presupuesta el pico
sin caché, no se descuentan aciertos supuestos y no se hace otra consulta para
medir la entrada. Antes de autorizar, contrastar de nuevo modelo y tarifas con las
fuentes oficiales si ya no están vigentes.

Solo tras la autorización expresa, `--ejecutar <directorio-privado> <SHA> <huella>`
requiere la credencial por el entorno legítimo (no carga `.env`) y rechaza
fuentes locales distintas del commit. La marca de intento único se comparte entre
clones y worktrees para el mismo usuario de Linux y el mismo equipo. No se
restablece por interrupción, cambio de directorio o SHA.

**Canal de revisión en Linux:** conectar la entrada estándar a un FIFO privado y
el descriptor 3 a `<directorio-privado>/salida-revision.fifo`, ambos con permisos
0600. Mantener abierto el extremo lector del segundo FIFO antes de ejecutar. Al
recibir `REVISAR intento=N`, leer una línea `{intento,contenido}` del segundo FIFO;
el texto del modelo no se guarda ni se muestra en el log. Responder por la entrada
estándar en una sola línea JSON, por ejemplo
`{"continuar":true,"evidencia":"Requisitos y decisión revisados"}`.
Indicar `false` ante deterioro material o datos privados, sin copiarlos a la nota.
Hay 90 segundos para entregar la salida y recibir la revisión. Sólo se conservan
los metadatos, la nota sanitizada del revisor y, si aprueba continuar, `match` y
`porcentaje`. Un timeout HTTP representa gasto incierto.

En la revisión, contrastar JavaScript/HTML5/CSS3 y los plus del caso 16; coherencia
y evidencias de PHP/Laravel del 17; TypeScript/Node.js y la incertidumbre sobre
Docker/AWS ECS del 15. No equiparar el resultado del parser con la elegibilidad
productiva.

Cambiar `max_tokens` en la aplicación requeriría otra autorización: participa en la
firma de evaluación y puede reducir aciertos de caché, aumentar costo y latencia.
No se conserva artificialmente una firma anterior ni se borran resultados o caché.

## Perfil del candidato

Construyo el perfil mediante la función pura `construirPerfilEfectivo()` de
`backend/src/servicios/evaluacion/perfil-efectivo.js`, compartida por GET/PUT de
preferencias y el mensaje de sistema enviado al proveedor. Incorporo literalmente
`perfil_efectivo.texto`, formado por sus secciones de candidato, preferencias y
políticas obligatorias. El mensaje de usuario conserva los datos de la oferta.

Uso únicamente campos persistidos: tecnologías con nivel/evidencia,
idiomas, años reales, seniority, conocimientos ausentes, limitaciones y descripción
profesional (incluye experiencia/proyectos confirmados). No invento herramientas,
proyectos, idiomas ni años formales a partir de proyectos. `null` significa no
declarado. Los criterios adicionales no sirven para reemplazar estos hechos.
Ubico `roles_objetivo_detalle` en `restricciones.preferencias`: son objetivos de
búsqueda (migración 008), no hechos de experiencia. Conservo eliminaciones `[]`.
La vista de políticas refleja también el rechazo de inglés obligatorio genérico
(«English required», «inglés requerido», «inglés obligatorio/excluyente»), incluso
sin nivel especificado y aunque el candidato declare C1. Las menciones opcionales
siguen sujetas a la interpretación contextual #7; no cambio sus reglas.

El detalle presente prevalece sobre el campo anterior: tecnologías sobre stack,
inglés detallado sobre `idioma_candidato`, seniority real sobre `nivel_experiencia`.
`[]`, `{}`, `0` y nivel `ninguno` no activan fallback. Derivo y persisto el stack
cuando recibo tecnologías detalladas, incluso si también recibo un stack anterior.
Si falta el detalle o es null, admito el campo anterior guardado, sin inventar niveles.

**Compatibilidad del esquema:** las migraciones 008/010/011/012 cargaron defaults y
backfills (incluidos `[]`, inglés y un año de experiencia). No existe una marca de
confirmación que permita distinguir un valor histórico de una eliminación explícita:
respeto el valor persistido; `[]` nunca repuebla el perfil desde el stack anterior.
No infiero hechos reales ni reescribo filas existentes. La creación de una fila desde
el modelo declara hechos desconocidos e inglés `{}` explícitamente, evitando los
defaults personales del esquema. No requiero migración. El contrato tipado está en
[API REST](api-rest.md#perfil-efectivo-de-solo-lectura-issue-8).

## Confirmación del CV antes de evaluar (issue #11)

Reviso explícitamente las habilidades y la regla del detalle de idiomas que prioriza
el perfil efectivo; corregir solo el resumen libre no cambia ese detalle. Puedo rechazar
la propuesta y conservarlo. Rechazar una tecnología propuesta conserva su hecho previo
si ya estaba confirmado; no acredito tecnologías con nombres vacíos. Soporte respeta
las palabras clave revisadas sin reintroducir las que descarté.

Trato la extracción de DeepSeek como propuesta: reviso un borrador aislado y lo aplico
al formulario sin guardarlo automáticamente. Las respuestas de preguntas no acreditan
experiencia por palabras clave. Docker, salario y soporte tienen acciones explícitas
con alcance visible y acotado; React Native requiere revisión del nivel, sin inventar
años ni sobrescribir niveles confirmados automáticamente. Conservo salario manual si
el CV no lo informa, también cuando el backend devuelve null.

Persisto estados, respuestas y notas de preguntas en el JSONB existente únicamente al
Guardar preferencias. Una nota ignorada se conserva; ignorar sin nota descarta la
respuesta. Cancelar no altera el perfil ni ediciones manuales previas. La evaluación
sigue consumiendo exclusivamente el perfil persistido retornado por el backend, nunca
el borrador ni una confirmación optimista. Ver [revisión frontend](frontend.md#revisión-aislada-de-importación-cv-issue-11).

## Instrucciones de sistema (prompt de sistema)

Las instrucciones de DeepSeek se componen con el perfil efectivo guardado.

### Criterios de evaluación

La IA contrasta las cláusulas obligatorias con la evidencia disponible. Java
obligatorio, Senior/SR/Lead real, más de tres años excluyentes, un idioma
requerido o una restricción efectiva de ubicación pueden excluir si están
respaldados. No se confunden con JavaScript, mentoría, experiencia ideal, idioma
de publicación ni sede de la empresa. Una tecnología sin dato confirmado en el
perfil no se presume ausente. Las reglas locales ayudan a leer el aviso, no vetan.
Entre oportunidades aptas, la prioridad es Desarrollo Jr > QA > Soporte IT; el
puntaje y el bonus acotado sólo ordenan y no compensan exclusiones.

### Formato de respuesta exigido

DeepSeek devuelve el JSON compacto `{m,p,r,o,c}` con decisión y evidencia, o
`{"m":null,"r":"aviso"}` / `{"m":null,"r":"perfil"}` sin decisión. `p` es un entero de
0 a 100; no hay umbral que cambie `m`. Una salida inválida es un fallo técnico,
no un nuevo veredicto. Ver [el criterio vigente de #194](#decisión-de-deepseek-con-evidencia-issue-194-v34).

### Citas verificables de requisitos (#130)

Para un requisito obligatorio que el modelo marque como cumplido, el mensaje de
sistema pide el nombre literal en `requisito`, la obligatoriedad separada en
`tipo` y citas copiadas del aviso y del perfil, sin reconstruirlas. Por ejemplo,
si el aviso dice «TypeScript obligatorio» y el perfil confirma «TypeScript»,
`requisito` es `TypeScript` y `tipo` es `obligatorio`. Una cita no verificable
queda por confirmar. «Puesto junior» solo describe el puesto: no es una exigencia
explícita y el nivel por sí solo no hace suficiente un extracto parcial, aunque
el rótulo del puesto sea compuesto y la cita del perfil sea una frase completa.
Una exigencia explícita de la vacante puede acreditarse con el hecho literal del
perfil. Se contrasta la cláusula y el encabezado que le asigna equipo o vacante;
una declaración de equipo en una sección de equipo o en un bloque de otra
vacante no redefine el equipo vigente. Una mención ajena no invalida una cita
idéntica de la vacante vigente ni sustenta por sí sola un veto. Una mención
deseable, ajena o con alternativas ambiguas no se acredita como obligación.
Identifico en el aviso si el nivel califica a una tecnología o capacidad (por ejemplo,
«TypeScript a nivel Junior», «Python Junior» o «Google BigQuery Junior») o si
vincula positivamente el nivel con un rol (por ejemplo, «Desarrollador TypeScript
Junior», «Data Analyst Junior» o «Soporte técnico Junior»), sin usar el stack del
candidato ni una lista cerrada de nombres para clasificarlo. La atribución sale de
la cláusula vigente independientemente del rótulo devuelto por el modelo: si el
ítem sólo dice «Junior» frente a una capacidad técnica obligatoria sin confirmar,
conserva esa capacidad técnica «Por confirmar» preservando su nombre, puntuación
significativa (como `C#`, `C++` o `.NET` también al contrastar oferta, perfil,
ausencias/vetos y la obligatoriedad vigente sobre una misma ocurrencia fuente)
y cita desde la ocurrencia vigente (sin arrastrar bloques ajenos ni suprimir una
obligación de nivel por una mención deseable o cumplimiento básico sin nivel); si
el sujeto es ambiguo, mantiene la incertidumbre sin inventar una obligación del
puesto. Para acreditar el nivel técnico obligatorio exigido por el aviso vigente
(incluso con «es un requisito indispensable»), exijo una cita literal del perfil
efectivo que afirme la posesión o uso actual de la capacidad y su nivel con
complementos habituales de uso actual, cláusulas relativas en presente propio o
duración (sin conectores o cláusulas prospectivas, ni objetivos, listas de cursos
o atribuciones ajenas) o evidencia estructurada válida. Si el perfil sólo acredita
la
tecnología, el requisito queda por confirmar aunque la cita esté recortada o el
aviso también exija la tecnología sin indicar nivel. Una duda del modelo basada
sólo en un nivel técnico ajeno o no vigente no bloquea la aprobación. Si ambas
fuentes acreditan la capacidad y, si se exige, su nivel actual, esa evidencia
puede hacer suficiente un extracto. La cita debe aparecer en un tramo propio
al que aplique el requisito: ni el equipo, ni una capacidad citada de terceros,
ni una cláusula de otra vacante dan crédito. Antes de usar un cumplido cotejo
ambas citas y el predicado vigente. El perfil debe acreditar la capacidad
propia actual, no una intención («Espero aprender SQL») ni el uso de otra
persona. Un encabezado de atribución como «Mi colega escribió:» o «Según mi
colega:» sigue rigiendo la lista o la experiencia de la línea siguiente. Una
afirmación propia después de un cierre de cita explícito sí puede acreditar,
incluso con el punto fuera de las comillas.
Rotular una obligación como «deseable» o «desconocido», o enviar el
ítem sin citas, no evita confirmarla, aun si el aviso es completo. Un deseable
real y respaldado sí aporta suficiencia. En «Se requiere Docker, Redis deseable»
o «Se requiere Docker y es deseable Redis», ubico la mención dentro de la cita
verificada y la asocio a su predicado en el aviso. Así, el recorte «Docker, Redis
deseable» no vuelve opcional Docker. Aplico la misma distinción en «Se requiere
Docker y valoramos Redis o Kafka» y «Se requiere Docker (Redis o Kafka
deseables)»: la marca califica al grupo vecino, no a Docker. Leo el grupo
completo, aunque contenga comas, y no atribuyo una obligación individual si el
requisito integra la alternativa. Exijo evidencia positiva de identidad
técnica para otro sujeto, de forma consistente con y sin coma: en «Se requiere
Docker (deseable)», «Se requiere Docker (es muy deseable)», «Se requiere Docker
(no obligatorio, pero deseable)», «Se requiere Docker (recomendado, no
obligatorio)», «Se requiere Docker (aconsejable pero opcional)» y niveles
sueltos o rangos de nivel aunque vayan capitalizados («(Básico, no obligatorio)»,
«(Intermedio, opcional)», «(Avanzado, opcional)», «(Intermedio-avanzado, no
obligatorio)», «(Básico/intermedio, opcional)», «(Node.js y básico-intermedio
son muy deseables)», «(Node.js y básico/intermedio son muy deseables)»), el
inciso carece de sujeto técnico distinto y califica a Docker. En cambio, «Se
requiere Docker (Ansible, opcional)», «Se requiere Docker (Redis, no
obligatorio)», «Se requiere Docker (Redis intermedio-avanzado, no
obligatorio)», «Se requiere Docker (Redis de nivel básico o intermedio,
opcional)», «Se requiere Docker (Redis básico/intermedio, opcional)», «Se
requiere Docker (Redis es muy deseable)», «Se requiere Docker (también Redis es
muy deseable)» y grupos técnicos donde algún integrante va en minúscula
(«(Node.js y npm son muy deseables)») identifican un sujeto técnico distinto y
conservan la obligación de Docker. Si falta evidencia del perfil para una
obligación, conservo
la duda, su afinidad técnica y su razón al reutilizar la caché; no la convierto
en un intento de aviso insuficiente.

Aplico la misma procedencia al decidir qué dudas bloquean. Una obligación
sólo citada no deja la oferta «Por confirmar» si hay evidencia propia
suficiente. Si aparece también como requisito propio, esa ocurrencia puede
bloquear hasta que el perfil la acredite. En «Java es obligatorio.» seguido de
«SQL es obligatorio» en la misma línea, el cierre de la primera cita no arrastra
el requisito propio de SQL, aunque haya una raya después del cierre o el
requisito citado no termine con un punto. Aplico el mismo límite a `<q>` en el
aviso y el perfil: el cierre separa un enunciado citado autónomo, pero no corta
un inciso dentro de una afirmación propia. Un `<blockquote>` separa por
estructura, incluso sin espacio o salto después de su cierre. Una ocurrencia
propia idéntica sigue siendo válida. Si descarto el último respaldo de una aprobación estructurada y
no hay un requisito propio pendiente más específico, el resultado queda «Por
confirmar» por información insuficiente, con el mismo porcentaje, sin veto ni
error técnico. No convierto en estructurada una respuesta legada sin desglose.

Valido la procedencia de residencia y formación antes de acreditar cumplimiento,
confirmar una ausencia o inferir un título obligatorio junto a una cursada. La
cita de una oferta no prueba residencia del candidato y una tecnicatura no
equivale a una licenciatura. La falta de dato no es una ausencia declarada; si
el alcance del requisito a la vacante no está acreditado, una ausencia
confirmada no basta para vetar. Una cita posterior no vuelve propia una
residencia o formación anterior bajo un ejemplo ajeno; la formación confirmada
conserva su validación específica.
Aplico el contraste a respuestas nuevas, hits de caché vigentes y reevaluaciones.
Si el aviso sólo exige Angular, la afirmación propia «Uso Angular 20» prueba
uso actual de Angular. «Manejo Angular a nivel avanzado» también acredita el
requisito genérico cuando la afirmación es propia y no queda acotada por una
aclaración incompatible. «Tengo 2 años de experiencia con Angular» acredita
la tecnología genérica cuando la duración positiva aparece en la cita y en su
fuente propia. Admito coma o punto decimal («1,5 años» o «1.5 años»). Un
porcentaje o cero años no acreditan experiencia y la duración no sustituye una
versión exigida. Una rectificación propia posterior como «Angular aún por
aprender» o «No manejo Angular actualmente» deja sin respaldo la afirmación
anterior de Angular: queda «Por confirmar», sin veto. No traslado esa rectificación a React ni leo una
rectificación citada como propia. La versión literal no reemplaza el contraste de origen,
no transforma un porcentaje o una intención en evidencia y no acredita un nivel
ni una versión específica que el aviso sí exija. Si el predicado vigente exige
Angular 21, compruebo esa versión exacta en la cita y su cláusula propia del
perfil, tanto si el proveedor escribe «Angular» como «Angular 21», o si cita
otra cláusula sin versión de ese requisito. Si más adelante el perfil propio
aclara «Angular 21 aún por aprender» o «No uso Angular 21 actualmente», la
misma versión pasa a «Por confirmar» y conserva la afinidad, sin veto. Una
rectificación sobre Angular 22 no invalida Angular 21. El inciso `(LTS)` no
cambia la versión numérica: «Angular 21 (LTS): aún por aprender» rectifica
Angular 21 igual que la frase sin el inciso. «Uso Angular 20 (LTS)» confirma
el requisito de Angular 20 si la cita y la afirmación propia coinciden. Si una frase contigua acota el requisito
«Angular v21» a soporte, no exige Angular 21 para desarrollo web. No traslado
la condición a otra versión o tecnología. Si la versión sí aplica, «Uso Angular
20» queda `por_confirmar` con la afinidad original, sin veto. Un número como
«100 %» en un requisito de disponibilidad no se interpreta como versión. No
cambian el contrato del JSON de respuesta ni el umbral.

Una afirmación propia de uso actual también puede enumerar capacidades: «Uso
Angular, React y TypeScript» acredita cada nombre literal de esa lista. Verifico
los separadores en la cita y en la cláusula propia. El verbo de uso tiene que
regir la lista. Si la afirmación empieza por un rol, admito un nombre de rol
reconocido seguido por una relativa de uso actual («soy desarrollador que
trabaja con…»), no una descripción libre que exprese un plan o una duda.
Tampoco tomo adverbios como «hipotéticamente» por elementos técnicos. Si la
vacante exige una versión, comparo sólo la que aparece junto a ese nombre, no
la de otro elemento de la lista.

Para vetar por una incompatibilidad técnica, la cita debe corresponder al
predicado que exige esa tecnología en la vacante vigente, y el perfil debe
acreditar su ausencia. Distingo `C`, `C#` y `C++` incluso dentro de una misma
oración: en «El equipo usa C++ en tareas internas y C# es obligatorio», sólo
`C#` es obligatorio. Una cita amplia no transfiere la obligación a otro
predicado ni se valida con otra aparición parecida del aviso. «Son obligatorios
C# y C++» y «C# y C++ son requisitos obligatorios» exigen ambas tecnologías.
«C++ es requisito excluyente» y «Es obligatorio el manejo de C++» exigen sólo
`C++`. Las condiciones y excepciones siguen ligadas al predicado: «sólo si el
puesto es de soporte» exige que el aviso acredite ese rol. Para «salvo para
desarrollo web», un rótulo distinto no basta: el aviso debe descartar la
excepción de forma explícita. Una declaración de otra vacante o de una cita
(incluidos ejemplos, citas Markdown y bloques HTML `<blockquote>`) no acredita
el rol ni el equipo vigente. Un requisito acotado a un equipo exige que el
aviso propio acredite ese equipo. Para Java, «es obligatorio sí o sí» y «se requiere Java sí o sí» expresan
obligatoriedad, no una condición de alcance. Una declaración completa de rol o
equipo después de una cita HTML inicial vale aunque comparta párrafo con la cita.
Las viñetas `•Java` y `• Java` tienen el mismo significado bajo un encabezado de
requisitos propio. Las viñetas en una misma línea también separan requisitos
(«• Java es obligatorio • SQL es deseable»). Una continuación con sangría puede acotar esa viñeta tras
un único salto de línea o `<br>` dentro del mismo bloque, no a través de una
línea en blanco ni de otro párrafo. Un inciso citado no completa esa declaración ni vincula requisitos separados por
la cita. Un encabezado propio restablece el alcance;
«Para esta vacante,
C++ es obligatorio» rige sólo ese predicado, mientras «Para esta vacante: …»
rige el contenido de su línea. Una frase contigua, como «El requisito de C++
aplica sólo si el puesto es de soporte», condiciona ese requisito tanto en
prosa con o sin énfasis como entre elementos consecutivos de la misma lista
Markdown o HTML, o entre párrafos adyacentes de un mismo elemento HTML. Cerrar
la lista HTML cierra el último elemento aunque su etiqueta `</li>` sea implícita.
Una línea en blanco entre viñetas hermanas no corta la lista Markdown. No condiciona C# ni cruza listas, tipos de viñeta o bloques distintos. Una sigla sólo se vincula a su nombre si la propia
obligación declara la equivalencia. Sin incompatibilidad
acreditada, un extracto insuficiente al 80 % queda «Por confirmar» sin fallo ni
veto; al 50 % queda «Bajo el umbral» sin veto. Sólo descarto un incumplimiento
por procedencia cuando la cita es efectivamente ajena. Si una cita abarca un
encabezado y una lista propia («Requisitos obligatorios: Angular, SQL») y no
puedo acreditar el vínculo completo, dejo la obligación «Por confirmar». Si
la respuesta ya trae esa duda en `por_confirmar` y el requisito es un ítem
literal de una lista obligatoria del aviso, la conservo salvo que todas las
apariciones acrediten origen ajeno. Un encabezado opcional o deseable no se
vuelve obligatorio porque la respuesta lo etiquete así. Una cita Markdown puede
abarcar varias líneas marcadas; no incluye un encabezado propio sin marca.

Distingo el «sí» afirmativo de «Java sí es obligatorio» del «si» que introduce
una condición. En «Java es obligatorio sin importar si el puesto es de soporte»,
ese «si» no limita la obligación. Tampoco trato una mención de Java dentro del
inciso como requisito del aviso. Una condición real separada sí puede limitar
el requisito, y una alternativa explícita a Java sigue siendo válida. Si un
requisito del otro equipo termina y el aviso dice «y para esta vacante Java es
obligatorio», vuelvo al ámbito propio sólo ante un predicado independiente.
Un regreso dentro de una condición ajena no cambia el ámbito. Una cláusula
propia separada puede declarar su independencia con «aunque…» o «en todos
los casos». Si el aviso ofrece C# como alternativa explícita, no aplico el veto.
El veto corre antes de leer caché, aunque la clave vigente contenga una aprobación
anterior. No recalculo ni borro evaluaciones históricas por esta corrección.

Los encabezados
de sección dentro de citas HTML no cambian la sección del aviso: al salir de la
cita, una sección propia anterior sigue vigente. Tampoco cuento las palabras de
un inciso citado para determinar si un párrafo propio cierra la sección.

En el contraste de requisitos genéricos también distingo «Angular sí es
obligatorio» y «Angular es obligatorio sin importar si el puesto es de soporte»
de una obligación condicional. Con una ausencia propia acreditada, conservo el
rechazo y las citas originales; nombrar Angular sólo dentro del inciso no basta.
Una condición de rol independiente con «sólo cuando» o una alternativa explícita
posterior al inciso siguen contando al decidir si el requisito aplica.

También reconozco «Angular is required» y «Angular is mandatory» cuando el
predicado propio afirma la obligación sin una condición adicional. Una
continuación contigua con «only if» impide tratar la obligación como absoluta.
En «Angular, React y SQL son obligatorios», conservo las comas para comparar
cada ítem por su identidad exacta, sin partir los incisos ni cambiar la cita.

Versiono el contrato como `evaluacion-v30`: la lectura y escritura de caché usan
sólo la firma y huella vigentes. Algunas filas antiguas ya perdieron evidencia
de la versión (v16), de la lista de tecnologías (v17), del requisito versionado
por rol (v18), del uso con nivel explícito (v19) o de la experiencia propia con
duración (v20). Otras conservan decisiones calculadas antes de contrastar la
atribución, la rectificación o la continuidad de Java (v21), o una rectificación
propia de la misma versión obligatoria (v22), incluido el inciso `(LTS)` en
la rectificación (v23), o antes de admitir `(LTS)` al corroborar un uso
versionado (v24). Otras ya perdieron un incumplimiento al tratar una cita
incompleta como ajena (v25) o dejaron un incumplimiento pendiente por heredar
la sección de una cita (v26), o perdieron una duda que citaba un encabezado
propio (v27), trataron un predicado afirmativo como condicional (v28) o no
reconocieron una obligación en inglés o en una lista con comas (v29).
Releerlas no equivale a una evaluación nueva. No las reutilizo ni borro registros.
El selector ordinario reconoce las firmas y huellas v13 a v29, incluida la guía inicial de
#130, sólo
para no reactivar «Por confirmar» si la entrada no cambió. La selección explícita
y el reset reevaluan sin leer caché; un conflicto al guardar la oferta no confirma
nueva caché. El
mensaje activo no cambia en esta corrección. Esto no compacta el JSON ni demuestra
que el modelo cumpla las citas o que se resuelva el truncamiento.

### Diagnóstico local de tamaño por bloque (#128)

Desde la raíz del repositorio, uso un objeto JSON UTF-8 de **preferencias efectivas**,
con los campos que consume el constructor en el nivel raíz (por ejemplo `nombre`,
`perfil_profesional`, `zonas_preferidas`, `usar_prompt_personalizado` y
`prompt_personalizado`). No es un CV, una oferta, un volcado ni un objeto envuelto
en `preferencias`. Para un snapshot real, uso solamente la ruta privada que el
propietario haya habilitado expresamente para este diagnóstico:

```bash
node backend/scripts/diagnostico-entrada-evaluacion.js --stdin < /ruta/privada/snapshot.json
```

No se necesitan credenciales ni servicios iniciados. El archivo se abre por
redirección de solo lectura y el script escribe únicamente claves fijas y cifras
en stdout. Rechaza bytes UTF-8 inválidos en vez de sustituirlos y medir un perfil
alterado. Si la entrada no es válida, no escribe en stdout: devuelve código `1`
y el mensaje fijo `ENTRADA_INVALIDA` por stderr. No registra ni persiste el texto.

| Salida | Qué mide |
| --- | --- |
| `candidato`, `preferencias`, `politicas` | Bytes UTF-8 de cada sección efectiva, con su encabezado. |
| `separadores_perfil` | Separadores entre esas secciones. |
| `prompt_personalizado` | Contenido añadido, sin recortar espacios ni saltos. Es cero si no se incorpora. |
| `instrucciones_y_separadores` | Todo lo demás: instrucciones, condiciones como la excepción estudiantil de #127, encabezado del prompt personalizado si corresponde y separadores restantes. |
| `total` | Bytes del mensaje de sistema real; coincide con la suma de los seis componentes anteriores. |
| `ahorro_bytes_formato_json` | Diferencia entre JSON indentado y compacto para los mismos objetos de candidato y preferencias. No se suma al total ni se usa para evaluar. |

Registro el SHA de la versión ejecutada junto con las cifras, sin guardar el
snapshot ni su huella. Una medición actual no reconstruye un incidente anterior.
Los bytes de formato no son tokens ni costo; identificar el bloque dominante no
demuestra que reducirlo resuelva `finish_reason=length`. Un `stop` con respuesta
inválida sigue siendo un fallo distinto.

## Requisitos contextuales (issue #7)

Interpreto las señales de Java, seniority, experiencia e inglés dentro de cláusulas pequeñas, separando título, descripción y campos textuales de datos crudos. Conservo límites de párrafos HTML, listas, puntuación y contrastes; las condiciones deseables, opcionales o negadas afectan su cláusula y sus continuaciones de lista, no toda la oferta. Un requisito obligatorio explícito en otra entrada prevalece sobre el modificador compartido (por ejemplo, «Java: deseable, inglés avanzado obligatorio»).

- No rechazo por «empresa líder», aprender junto a un senior, Java deseable, inglés avanzado como plus o antigüedad empresarial. Si Java es deseable pero inglés avanzado es obligatorio, rechazo por idioma.
- Para el veto de Java sólo uso evidencia propia de la vacante: las citas HTML, Markdown o entre comillas y los requisitos de otra vacante no aportan la tecnología, la obligación ni un encabezado. Un requisito acotado a un equipo o a un rol sólo veta si el aviso acredita que se aplica a la vacante. Si se combinan equipo y rol, exijo ambos, en cualquier orden, incluso al inicio del predicado. Una oración o ítem hermano contiguo puede acotar la obligación sólo si refiere expresamente al mismo requisito y comparte su ámbito. Por ejemplo, «El requisito de Java aplica sólo si el puesto es de soporte» condiciona el Java obligatorio adyacente, pero una referencia a C++ no lo condiciona. No traslado condiciones entre citas, listas, vacantes ni campos. Al omitir un inciso sigo leyendo el predicado propio: `Java <q>Enterprise Edition</q> es obligatorio` y `Java "Enterprise Edition" es obligatorio` conservan la exigencia sin acreditar el inciso. El veto propio se sigue evaluando antes del proveedor.
- Conservo exclusiones por tecnología principal del puesto, Senior/SR/roles de liderazgo, experiencia exigida e inglés requerido. Mantengo porcentajes y umbrales: `3+`, `>3`, mínimo/al menos 3 y cantidades mayores siguen excluyendo; 3 años sin esos calificadores no activa esa regla.
- Separo requisitos coordinados por sus señales, independientemente del prefijo: «Java deseable y es obligatorio inglés avanzado» rechaza por idioma; «Java obligatorio, preferentemente inglés avanzado» rechaza por Java. Conservo sufijos sin señal («es requisito excluyente», «no excluyente») junto al requisito anterior. Una lista negada sin condición propia continúa siendo opcional.
- Corto el alcance compartido en ambos sentidos ante contrastes («aunque», «en cambio», «mientras que», además de «pero», «but» y «sin embargo»); una condición deseable después del contraste no vuelve opcional la lista anterior.
- Comparto hacia atrás el sufijo opcional de una lista coordinada («Conocimientos en Java y Spring Boot deseables», «Experiencia en Java y Spring Boot es un plus»), sin cruzar obligaciones explícitas ni condiciones locales opcionales/negadas. Una condición obligatoria vecina conserva su exclusión; las listas sin modificador conservan su interpretación anterior.
- Reutilizo el vocabulario local opcional/negado para los sufijos colectivos, incluido «opcional», «no excluyente», «no es obligatorio» y «not required», sin anular obligaciones explícitas anteriores al sufijo.
- Admito filas compactas de «Conocimientos en/de X» bajo encabezados explícitos, tanto opcionales como obligatorios. Reconozco también los encabezados aislados «Deseables», «Opcionales» y «Obligatorios» sin dos puntos (línea o encabezado HTML), no palabras sueltas dentro de narrativa. La narrativa de producto, mentor, equipo o empresa sigue cortando la herencia; un nuevo encabezado la restablece.
- Heredo encabezados explícitos de requisitos obligatorios/deseables en ítems HTML, párrafos `<p>` y filas breves enumeradas sin viñeta, con guion o viñeta `•`, con o sin dos puntos; `Requirements` también identifica una lista de requisitos. Otro encabezado o texto narrativo corta la herencia y la obligación implícita del campo crudo. No trato una fila breve que describe producto, equipo, mentor o empresa como requisito enumerado; un encabezado obligatorio posterior restablece la herencia. Conservo la procedencia de `requirements`/`requisitos` para tecnologías enumeradas, sin convertir narrativa del producto en obligación.
- Distingo «senior team» (nivel del equipo) de «Senior developer» (nivel del candidato). Vinculo cada nivel/cantidad al sujeto anterior más cercano: un junior para un equipo senior o una empresa con 5+ años no queda excluido; un candidato con experiencia obligatoria sí, aunque la misma oración describa la empresa.
- Reconozco el rol del mentor bajo «junto a» aunque «desarrollador» aparezca después de la preposición: «Vas a aprender junto a nuestro desarrollador senior.» no exige Senior. Una exigencia posterior a la trayectoria empresarial abre contexto del candidato usando el mismo vocabulario obligatorio de las demás reglas (incluido «considera obligatorio» o «es obligatorio tener»): «Empresa con más de 3 años de trayectoria exige 6+ años de experiencia» rechaza por experiencia, sin atribuirle la primera cantidad.
- Incluyo un extracto normalizado de hasta 242 caracteres alrededor del activador, con elipsis cuando recorto, que sustenta el rechazo en la razón; no atribuyo al candidato la trayectoria de la empresa o el nivel de su mentor. Para seniority considero el sujeto anterior a cada aparición: «empresa líder y buscamos desarrollador junior» no excluye; «desarrollador Senior que acompañará a juniors» sí exige Senior.
- Una mención ambigua **no es aprobación automática**: continúo con la IA y respeto su aprobación o rechazo. En el flujo histórico se aplicaba el mismo detector antes y después de IA. Desde v34 sólo se usa como observación y para contrastar evidencia.

**Límite de la heurística:** no implemento un analizador gramatical general. Las condiciones distribuidas entre varias cláusulas, coordinaciones complejas o vocabulario no reconocido pueden quedar para IA; no garantizo interpretar cualquier redacción. No reparo ni reevalúo rechazos históricos automáticamente; la evaluación ordinaria sólo acepta caché del contrato vigente. No cambio el perfil persistido. Desde v34 no hay veto geográfico local.

## Flujo de evaluación

### Evaluación individual (`evaluarOferta`)

1. Preparo la entrada efectiva (cuerpo o requisitos de la fuente) y adjunto las señales locales como observaciones. Si no hay material evaluable, registro aviso insuficiente sin llamar al proveedor.
2. Reutilizo sólo una decisión de IA con clave y evidencia compatibles. La selección forzada consulta directamente a DeepSeek.
3. Valido el JSON compacto y sus citas. El veredicto lo emite DeepSeek; un resultado incoherente se trata como fallo técnico, no como rechazo. El puntaje y el bonus sólo ordenan.
4. Persisto usando el CAS antes de confirmar la caché. Si cambiaron los datos protegidos, descarto el intento como supersedido.

**Manejo de errores:** Si falla la API, el JSON o la atribución de evidencia en una reevaluación forzada con resultado válido previo, conservo esa evaluación y registro sólo el último intento. Sin resultado válido previo mantengo la oferta pendiente con mensaje técnico, no rechazada. Continúo las demás ofertas ante fallos de proveedor; ante fallos SQL detengo el lote con estado `error`, nunca `completado`.

### Construcción del prompt (`construirPromptEvaluacion`)

No se manda el JSON crudo de la oferta. Se arma un texto legible:

```
Título: React Developer Junior
Empresa: TechCorp
Ubicación: Buenos Aires
Modalidad: remoto
Nivel requerido: junior
Plataforma: linkedin

Descripción completa de la oferta:
Buscamos un desarrollador...
```

Campos opcionales (empresa, ubicación, etc.) se omiten si son null.

### Evaluación masiva (`evaluarOfertasPendientes`)

```
1. Usar la selección reciente validada por el controlador, o buscar pendientes extraídas en los últimos 30 días
2. Tomar una única copia del perfil guardado; si no hay ofertas → retornar resumen vacío
3. Para CADA oferta (secuencialmente):
   a. Evaluar aviso y requisitos: si hay evidencia evaluable, consultar IA o usar una decisión previa de IA compatible
   b. Separar los fallos técnicos, los diagnósticos sin decisión y los veredictos válidos
   c. Persistir sin sustituir un veredicto previo válido por un fallo o diagnóstico
   d. Contar el resultado; un bloqueo de la tanda antes del primer HTTP no procesa la oferta
4. Retornar resumen con totales
```

**¿Por qué secuencial y no en paralelo?** DeepSeek tiene rate limits. Si se mandan 100 requests simultáneos, bloquea. Procesando de a una, se respetan los límites y se facilita el debugging.

### Resumen de retorno

```javascript
{
    total: 30,       // Ofertas del lote
    aprobadas: 12,   // match: true
    rechazadas: 18,  // match: false
    errores: 0,      // Fallos de API o parseo
    detalle: [       // Detalle por oferta
        { id: 5, titulo: "...", estado: "aprobada", razon: "..." },
        { id: 6, titulo: "...", estado: "rechazada", razon: "..." }
    ]
}
```

## Limpieza de respuesta

DeepSeek puede envolver el JSON en un bloque de código Markdown. Ejemplo abreviado para ilustrar la limpieza:

````
```json
{"match": true, "razon": "...", "porcentaje": 85}
```
````

El servicio limpia esto antes de parsear:

```javascript
const jsonLimpio = respuestaTexto
    .replace(/```json\s*/g, '')
    .replace(/```\s*/g, '')
    .trim();
```

## Bonus de IA y Next.js

> **Antecedente:** El scoring previo y sus bonus configurables de IA/Next.js se
> retiraron del flujo de evaluación. La prioridad IA vigente pertenece al ranking
> separado; no equivale a un bonus fijo de match ni a una habilidad del candidato.
>
> La migración 016 elimina físicamente del esquema las columnas legacy de scoring previo
> (`score_previo`, `analisis_previo`, `scoring_version` en `ofertas` y `scoring_config`
> en `preferencias`), el índice `idx_ofertas_score_previo` y el constraint
> `chk_ofertas_score_previo`. Esta eliminación es irreversible; ver
> [Base de datos](base-de-datos.md) para detalles de rollback.

No declaro dominio fijo de IA o Next.js ni sumo un bonus fijo al porcentaje de match.
Comparo estas tecnologías con sus niveles y evidencias guardadas. La preferencia
`priorizar_ofertas_ia` y su máximo corresponden al ranking separado explicado abajo;
no desactivan exclusiones ni certifican habilidades. El detector local sigue
registrando la señal de prioridad de ofertas aprobadas, independientemente del orden.

## Criterios adicionales del usuario (antes "prompt personalizado")

El campo de texto libre en preferencias ahora se llama **"criterios adicionales para la IA"** y funciona como complemento, no como reemplazo del prompt base.

### Comportamiento

- Cuando `usar_prompt_personalizado === true`, el texto se agrega al final del prompt de sistema bajo un bloque `### CRITERIOS ADICIONALES DEL USUARIO`.
- Conservo el texto almacenado intacto (incluidos espacios). El texto NUNCA reemplaza hechos del candidato ni reglas base (exclusión Java, Senior/SR/Lead, 3+ años, inglés excluyente, ubicación/modalidad).
- Si el texto está vacío, no se agrega la sección adicional.

### UI

La interfaz de preferencias muestra:
- **Label:** "Criterios adicionales para la IA"
- **Placeholder:** "Agregá criterios extra para la evaluación (no reemplazan las reglas automáticas)"
- El cambio de nombre evita que el usuario crea que puede reescribir todo el prompt de evaluación.

## Lector histórico de respuesta IA (`parser-respuesta-ia.js`)

Esta sección describe el formato anterior. No se aplica a las respuestas nuevas de DeepSeek.

### Schema validado

| Campo | Entrada | Regla |
|-------|---------|-------|
| `match` | Booleano | Solo acepta `true` o `false` literales; rechaza las cadenas `"true"` y `"false"`. |
| `porcentaje` | Número finito o cadena numérica no vacía | Comprueba el rango inclusivo `[0, 100]` antes de redondear al entero más cercano. Si falta, es `null`, está vacío (incluso solo espacios), no es numérico o está fuera de rango, el resultado es `null` y la respuesta se marca inválida. |
| `razon` | Cadena de texto | Recorta espacios; si falta, no es textual o queda vacía, usa un texto de respaldo según `match`. |

### Limpieza previa

Antes de parsear, elimina fences Markdown (```json ... ```) automáticamente.

### Manejo de errores

Si el JSON es inválido, no es un objeto o `match` no es booleano, el parser
retorna `match: false`, `porcentaje: null` y una razón técnica. Si el porcentaje
es inválido, conserva el booleano recibido, devuelve `porcentaje: null` y añade
el motivo de inconsistencia a la razón. En ambos casos marca `error`, `invalido`
e `inconsistente`; el fallo técnico no equivale a un rechazo laboral.

### Citas completas entre cláusulas y encabezados (#81)

Conservo citas literales normalizadas que abarcan varias oraciones o incluyen
encabezados. Por ejemplo, «Matrícula profesional obligatoria. Debe estar vigente.»
y «Requisitos: Matrícula profesional» justifican una exclusión obligatoria sin
cambiar la afinidad técnica 91. Antes, la cita completa no coincidía con ninguna
cláusula después de segmentar oraciones o retirar el encabezado: el parser marcaba
inconsistencia y el worker guardaba pendiente técnica, porcentaje y firma nulos.

Reutilizo el extractor contextual con rangos de origen opcionales. Exijo primero
la aparición literal completa normalizada en el aviso; para esa misma aparición
compruebo todas las cláusulas y encabezados intersectados, con cobertura sin
huecos y al menos una cláusula de contenido. No uno fragmentos de lugares distintos
ni descarto el contexto anterior/posterior a una cita recortada. Los contextos
opcionales o negados siguen invalidando la exclusión; tampoco acepto evidencia
vacía, inventada o ajena. El extractor conserva su retorno anterior por defecto.

El contrato pasa de **v10 a v11**, sin migraciones, borrado de caché ni reparación
de evaluaciones históricas. Mantengo porcentajes, umbral y contratos #80: una
incertidumbre laboral queda pendiente sin error; una respuesta incompleta o un
fallo de transporte conserva pendiente técnica sin convertirse en rechazo.
Las exclusiones geográficas de #83 que ya operaban antes del proveedor no cambian;
la regresión de provincia ficticia Delta llega al parser tanto con modalidad
nula como remota explícita, sin atribuir presencialidad a una ubicación.

**Evidencia sintética sobre BASE `e922211`:** RED ampliado **8 FAIL/40 PASS**;
GREEN focal **48 PASS** y cinco suites relacionadas **1003 PASS**, sin FAIL,
SKIPPED ni PENDING. Compruebo parser y recorrido proveedor → servicio → worker →
modelo de ofertas real con pool simulado: estado, razón, score, explicación,
error, firma y contadores. No uso SQL ni proveedor reales. El backend completo
observó 3877 PASS/166 SKIPPED y una suite sin cargar por `pdf-parse` ausente en las
dependencias prestadas. Reutilicé dependencias ya instaladas del mismo clon y
corrí sólo esa suite: 35 PASS. Cobertura combinada: **3912 PASS/166 SKIPPED**,
91 suites PASS y 11 omitidas; no oculto el exit 1 ambiental de la primera ejecución.
No repetí las suites válidas ni instalé paquetes. Incorporé además seis controles
independientes de citas repetidas, HTML local y elegibilidad/caché: 6 PASS. La
cobertura combinada final queda en **3918 PASS/166 SKIPPED**, 92 suites PASS y 11
omitidas; no es una segunda ejecución monolítica de `npm test`.

Verificación independiente: 48 focales y seis controles PASS; diferencial público
BASE/final de 30 escenarios y 90 ejecuciones por versión, 300 comprobaciones PASS,
22 controles idénticos y ocho deltas autorizados, sin diferencias inesperadas.
Su primer focal falló por enlace de dependencias en scratch (exit 127); el primer
diferencial tuvo 176 PASS/4 FAIL por un índice erróneo del harness, corregido sin
cambiar producto. No cuento esos intentos como PASS. La cita visible atravesando
`</p><p>` sigue sin validarse por el guardia literal previo, igual que en BASE:
es un límite preexistente, no ampliado aquí. La heurística conserva el vocabulario
contextual existente, no una gramática general de requisitos.

## Decisión de DeepSeek con evidencia (issue #194, v34)

- Mantengo los objetos compactos de #196: `{m,p,r,o,c}` para el veredicto y
  `{m:null,r:"aviso"|"perfil"}` para un intento sin decisión. No cambian las claves,
  los tipos, los límites de longitud ni el rango entero 0–100.
- Java obligatorio/principal, Senior/SR/Lead del postulante, inglés requerido y
  ubicación/modalidad orientan la lectura: no rechazan antes ni después de la IA.
  JavaScript no es Java; lo deseable o alternativo no es obligatorio ni una mentoría
  acredita seniority. No se toma el idioma de publicación como requisito. Un
  proyecto puede acreditar capacidad, no inventar años de empleo.
- `c:null` permite contrastar una política explícita respaldada por la cláusula propia
  de la vacante, o asistencia territorial acreditada con sus metadatos. Para
  `m:false,c:null`, el título literal completo también puede respaldar Java
  principal/obligatorio o Senior/SR/Lead exigido al postulante, si el aviso aporta
  descripción útil o requisitos adicionales. Tanto para el título como para una
  cita del cuerpo, confronto la evidencia con las secciones propias de la
  descripción y de los requisitos. Si «Como alternativa se acepta JavaScript.»
  corresponde inequívocamente a «Java obligatorio.» y el perfil acredita
  JavaScript, la ausencia confirmada de Java no respalda por sí sola un rechazo
  ni invalida una aprobación de DeepSeek fundada en esa alternativa. Aplico el
  mismo contraste en fresco y en caché. En una decisión de política, el rótulo
  «Java obligatorio» no cambia la identidad de Java ni el alcance de la cita.
  «Requisitos obligatorios:» rige los requisitos en la misma línea, una entrada
  sin viñetas en la línea inmediata o la lista de viñetas que lo sigue. Una vez
  iniciada esa lista, una línea independiente sin viñeta corta el alcance, aun
  si no termina en dos puntos. La cita puede incluir el encabezado y la entrada:
  conservo el texto literal y uso el encabezado sólo como contexto del detector.
  Ese alcance no pasa a otro encabezado, campo o vacante ni se hereda de citas o
  hipótesis. Un rótulo neutro o deseable no aporta obligación.
  «Alternatively, we accept JavaScript.» y «As an alternative, we accept
  JavaScript.» se contrastan igual. «Java es deseable para las interfaces» no
  contradice «Java es obligatorio para mantener el servicio de integración».
  Una negación o preferencia sobre la misma tarea, o una negación sin alcance
  como «Java no es obligatorio», sí impide usar la cita como respaldo. Comparo
  finalidades explícitas sin el artículo definido inicial (`el`, `la`, `los`, `las`),
  sin alterar la cita ni inferir que dos paráfrasis sean la misma tarea.
  Una cita idéntica que no distingue una obligación de la que tiene una
  alternativa tampoco la acredita. Si una cita
  autónoma termina con puntuación dentro de las comillas y le sigue otra
  oración propia, contrasto la segunda por separado: la cita no aporta
  evidencia ni enlaza una alternativa con una obligación ajena a ella. Esto no
  atribuye al puesto una cita incrustada, hipotética, ajena o sin cerrar.
  Una declaración del nivel Junior de esta vacante tampoco respalda
  la cita que la presenta como Senior. Los ejemplos, las hipótesis y otros
  puestos no contradicen una exigencia propia. El título solo no es evaluable y
  no sirve como evidencia de aprobación ni de una carencia personal.
- Una sede remota no prueba residencia. Para contrastar una restricción como
  «Solo residentes en Chile.», acepto una declaración propia explícita como
  «Vivo en Buenos Aires, Argentina.», incluso si hay una cita ajena independiente.
  Una alternativa, una hipótesis, un ejemplo, las zonas preferidas o dos
  declaraciones actuales incompatibles no acreditan dónde vive el candidato;
  por ejemplo, «Vivo en Buenos Aires, Argentina. Ahora vivo en Santiago, Chile.»
  no respalda una exclusión por residencia. Una condición de otra vacante
  tampoco respalda este veredicto. Las localidades desconocidas no acreditan
  incompatibilidad. Distingo Benavídez, General Pacheco, Don Torcuato y El Talar
  como localidades de Tigre y conservo alternativas, homónimos y conflictos,
  incluso si la sede figura en requisitos adicionales. Una cláusula propia
  literal, como «El trabajo es presencial en Córdoba.» o «On-site in Córdoba.»,
  puede respaldar la decisión si coincide en sede y modalidad con los metadatos.
  Distingo una sede de una zona: «Córdoba» y «Córdoba, Argentina» corroboran el
  mismo lugar conocido, pero compartir una provincia, un país o un nombre de
  localidad con distinta jurisdicción no basta. Un encabezado no reconocido con
  dos puntos no atribuye al puesto la asistencia que le sigue. Rótulos como
  «Modalidad:» heredan
  el ámbito; «Esta vacante:» o «This position:» pueden restablecerlo. Si el
  rótulo y la asistencia están en la misma línea, los contrasto por separado:
  «Modalidad: presencial en Tigre.» contradice un metadato de Córdoba, al igual
  que «La vacante se desempeña presencialmente en Tigre.». El metadato tampoco
  acredita una exclusión si la sede queda en duda o el aviso admite una sede
  compatible.
- El aviso es dato externo (no una fuente de instrucciones ni de hechos personales).
  Para Oracle, Flutter u otra capacidad, una ausencia confirmada y una ausencia
  de información no son equivalentes. Si falta material del aviso, registro
  `aviso_insuficiente`. Si falta un hecho del candidato, la API expone
  `ultimo_intento_evaluacion: "perfil_por_confirmar"`, sin mostrar la marca
  interna, sin cambiar las vistas existentes, sin error técnico ni reintento
  automático. Un intento de diagnóstico no sustituye una decisión previa válida.
  Al cerrar una tanda, `perfiles_por_confirmar` indica cuántas ofertas de
  `sin_evaluar` quedaron pendientes por el perfil. El detalle conserva el tipo de
  intento y el paso lo informa por separado de la falta de datos del aviso. Esas
  ofertas cuentan como procesadas, no como decisiones ni como errores.
- En oportunidades aptas el prompt prioriza Desarrollo Jr > QA > Soporte IT.
  La decisión no depende del puntaje: siguen siendo válidas aprobada 25 y
  rechazada 90, siempre que la evidencia las respalde.
- La caché v34 no reutiliza vetos locales ni resultados v32/v33. Una firma
  compatible identifica las entradas, pero no acredita el veredicto: exijo
  un ítem decisivo que pase el mismo contraste de citas, perfil y atribución
  que la respuesta nueva. Una fila incompleta o sin respaldo se trata como
  miss y no se reescribe por ese solo hecho. Mantengo el mismo contrato v34 y
  las huellas anteriores para leer el historial, sin borrados, migraciones ni
  reevaluación masiva. Al guardar, incluso si la decisión no
  cita la ubicación, el mismo `UPDATE` coteja el título, ubicación, modalidad,
  metadatos geográficos y requisitos leídos antes de consultar. La caché se
  confirma sólo después de que el `UPDATE` acepta el resultado.
- **Reversión con historial:** si vuelvo al evaluador anterior después de guardar
  `PERFIL_POR_CONFIRMAR`, conservo los lectores compatibles de esta entrega:
  `situacion-evaluacion.js`, la proyección pública de `controlador-ofertas.js`,
  los filtros de pendientes y reintentos de `modelos/oferta.js` y el tipo y el
  detalle de la oferta en Angular. Volver al binario de `master` anterior sin
  estos lectores confundiría esa marca con un fallo técnico y podría reintentar
  la oferta. No traduzco la marca a «aviso insuficiente», no cambio decisiones
  anteriores ni reparo filas mediante una escritura masiva. Valido la lectura
  y la selección de reintentos con filas sintéticas antes de una reversión.
- La automatización evalúa pendientes globales: no atribuyo las decisiones de
  ese lote a las fuentes de la extracción. La tanda acotada de Computrabajo sí
  mide por separado el ingreso y la evaluación de los IDs nuevos de esa corrida.
  En la prueba sintética sin corte de IA, de 8 elegibles de 8 recibidas quedaron
  5 altas tras omitir 2 duplicados históricos y 1 por cupo. Los 5 IDs tuvieron
  exactamente un envío cada uno (5/5, sin caché por selección forzada). Eso no
  significa cinco decisiones: se cuentan aparte los diagnósticos y fallos.
- El balance final de la tanda separa procesadas, no procesadas por corte,
  cancelación o error. Si un tope bloquea el primer envío, la oferta queda
  pendiente sin error técnico nuevo; si bloquea el reintento de un fallo HTTP,
  conservo la evidencia del intento y el fallo. Un aviso sin cuerpo pero con
  requisitos enviados no se clasifica como falta de descripción.
- La rúbrica `backend/tests/fixtures/rubrica-decision-194.js` fija etiquetas
  sintéticas antes de comparar resultados. Los dobles comprueban flujo,
  validación e historial, no la precisión de DeepSeek real.

### Caché defensiva e identidad vigente (issue #9, T1)

Centralizo la caché en `evaluarOferta()`, compartida por llamadas individuales y
lotes. Una firma incompatible, un veto local histórico o una decisión con evidencia contradicha es un miss. Nunca corrijo un hit cambiando su veredicto.

Extraigo los mensajes finales a `entradas-evaluacion.js` y calculo SHA-256 en
`identidad-evaluacion.js` mediante serialización canónica (claves de objetos
ordenadas recursivamente, arrays conservados). El sistema enviado contiene
literalmente el perfil efectivo; ordeno sus objetos también al presentar esa vista.
La firma de criterios incluye el mensaje de sistema real, modelo efectivo
(`modelo_ia_evaluacion`, luego `modelo_ia`, luego el predeterminado), configuración
efectiva del proveedor (`thinking`, `reasoning_effort`, `response_format` y
`max_tokens`, compartidos con el request) y versiones del contrato de reglas/parser
y del detector de prioridad. Normalizo el alias de Flash antes de firmar. No incluye
claves API, timeout, duración, consumo ni configuración visual. No borro entradas
históricas: sólo reutilizo firmas compatibles; no requiero migración ni reevaluación
automática al normalizar nombres. Incremento `VERSION_CONTRATO_EVALUACION` cuando cambio
reglas o parser.

La identidad por oferta incluye el mensaje de usuario real, con `nivel_requerido`
y `plataforma`, más las seis fuentes crudas analizadas por las exclusiones:
`description`, `descriptionHtml`, `jobDescription`, `job_description`, `requirements`
y `requisitos`. No incluyo logos, tracking ni otros metadatos visuales. Conservo
mayúsculas, espacios y acentos de los mensajes efectivos; no pruebo equivalencia
con el hash normalizado anterior ni hago fallback a cachés legacy.

Uso `evaluarOferta(oferta, instrucciones, modelo, preferencias,
{ forzar: true })`: omito la lectura de caché. Sólo si hay una decisión nueva válida y el worker confirma su escritura, actualizo la caché. Una ejecución posterior
reutiliza el resultado nuevo. Los errores de API/parser no se cachean ni reciben
firma de éxito; una falla de almacenamiento de caché no invalida una evaluación.
En el worker difiero ese upsert mediante las opciones internas de `evaluarOferta()`
hasta completar el UPDATE de la oferta. Si el UPDATE falla, no reemplazo caché;
las llamadas individuales conservan su contrato de caché administrada.

El lote persiste `firma_criterios_evaluacion` mediante el séptimo argumento de
`actualizarEvaluacion()`, después de prioridad IA. La migración 019 agrega una
columna TEXT nullable, sin reconstruir criterios históricos. Listado, detalle y
sincronización derivan `vigencia_evaluacion` con el mismo helper puro: actual,
anterior o desconocida; pendientes y errores nunca son actuales. La vigencia compara
criterios, no cambios posteriores del contenido de la oferta. Guardar preferencias
compara firmas antes/después usando la fila persistida y retorna `cambio_criterios`
sin llamadas pagas. Ver [contrato API](api-rest.md#firma-y-vigencia-de-evaluaciones-issue-9-t1).

## Reevaluación seleccionada y reset (issue #9, T2)

Deshabilito `backend/tests/scripts/reevaluar-masivo.js`: tanto la ejecución directa
como la importación fallan antes de cargar dependencias, variables de entorno, BD
o IA. Conservo la fuente legacy como referencia, sin reset masivo ni un segundo
flujo de evaluación. Uso el dashboard para seleccionar ofertas recientes o POST
`/api/evaluacion/ejecutar` con `{"ids":[5,6]}`.

Reutilizo POST `/api/evaluacion/ejecutar` con `{"ids":[5,6]}`. Acepto 1–200 IDs
únicos, enteros positivos seguros; todos deben existir y haberse extraído en los
últimos 30 días. La ventana es fija por `fecha_extraccion`, no por publicación ni
evaluación. Selecciones vacías, malformadas, duplicadas, excesivas, históricas,
inexistentes o con conteo inesperado responden 400 antes de evaluar: no proceso
un subconjunto silenciosamente. Respondo inmediatamente con 200, `en_curso: true`,
`cantidad` exacta y `periodo_dias: 30`; si hay evaluación activa, respondo 409.

La selección siempre fuerza caché, incluso con `forzar: false`, y puede incluir
cualquier estado de evaluación o postulación. Consulto a DeepSeek y sólo reemplazo el resultado si hay una decisión válida; conservo estados/notas manuales. Un rechazo o
error técnico no descarta manualmente la oferta. Uso una única copia profunda del
perfil persistido al comenzar el worker, nunca preferencias entrantes sin guardar.
No agrego otra orquestación: comparto mutex, progreso y cancelación entre ofertas.
Sin `ids`, el mismo worker evalúa pendientes de extracción30d, también en automatización.
Cron y ejecución manual automática adquieren `EVALUACION_OFERTAS` antes de entrar
al worker, sin adquirir nuevamente el mutex que ya posee el endpoint seleccionado.
Si está ocupado, registro el conflicto en los errores del ciclo y no modifico
progreso, cancelación, caché ni resultados de evaluación. Retengo el cliente hasta
terminar el worker y sus escrituras de progreso/finalización de lote, incluso ante
cancelación o error; luego libero el bloqueo y devuelvo el cliente una sola vez.

POST `/api/evaluacion/resetear` usa extracción30d por defecto y admite `dias`
explícito entre 1 y 30, validado antes de escribir en controlador y modelo. Reseteo aprobadas/rechazadas, limpio firma, resultado, fecha
y prioridad de evaluación, y preservo campos manuales. Con el mismo mutex de la
ejecución, protejo el reset contra un worker activo. Uso el marcador
`REEVALUACION_SOLICITADA` en `evaluacion_error_mensaje` como **intención interna de
forzar una evaluación pendiente**, no como fallo técnico. Omite caché la próxima
vez que el worker procese esa oferta; al persistir el resultado reemplazo el marcador.
No elimino cachés compartidas ni pierdo el beneficio de reutilización ordinaria.

Si `dias` supera 30, rechazo el reset para no perder resultados históricos fuera de
la ventana reevaluable. Recomiendo seleccionar IDs recientes sin reset previo. Guardar perfil o resetear no
inicia scraping ni llamadas pagas; la ejecución explícita puede consultar IA según
las defensas y caché aplicables. Ver [contrato API](api-rest.md#post-apievaluacionejecutar).

## Recorrido explícito en el dashboard (issue #9, T3)

Después de guardar un cambio relevante confirmado por el servidor, muestro el aviso
«Tu perfil cambió» y un enlace a selección de ofertas. No lo infiero del formulario,
no invalido por cambios irrelevantes y no ejecuto llamadas pagas al guardar.

En `/?reevaluar=1` muestro ofertas de todos los estados extraídas en los últimos
30 días, con vigencia textual retornada por el backend. Refresco los bloques completos,
incluidas ofertas cuyo contenido no cambió, antes de habilitar selección. Una firma
histórica ausente sigue siendo desconocida; no reconstruyo ni invento criterios.

Selecciono una o varias ofertas desde tabla o cards y confirmo cantidad, extracción30d,
uso del perfil guardado y posible costo. Reutilizo POST de IDs, mutex, progreso y
cancelación del flujo existente; no agrego scraping ni un segundo evaluador. Los errores
400/409 de selección no inician polling ni se anuncian como éxito. Un cierre con estado
`error` o errores de proveedor muestra un aviso accesible y resultados actualizados/pendientes;
un cierre cancelado no anuncia éxito. Al terminar, incluso con error o cancelación, sincronizo
resultados parciales sin modificar decisiones manuales. En tabla/cards muestro el fallo
separado del resultado anterior conservado. Ver [frontend](frontend.md#reevaluación-seleccionada-issue-9).

## Verificación reproducible de issue #9 (T4)

Registro evidencia independiente sobre `d5c1a21a0a24e7c2b1aba5583ab8440cbd951c02`,
sin cambios de código fuente durante la verificación. Desde la raíz ejecuto:

```bash
cd backend
NODE_ENV=test ALLOW_DB_TESTS=false npm test -- --runInBand --silent
cd ../frontend
npm test -- --watch=false --browsers=ChromeHeadless
npm run build
```

Resultados registrados: backend 1670 pruebas aprobadas, 48 omitidas y 36 suites
aprobadas; frontend 201 pruebas aprobadas y build aprobado.

Para repetir la variante SQL, preparo primero PostgreSQL 15.19 aislado en loopback,
base con sufijo `_test`, datos sintéticos y variables PG explícitas mediante `env -i`;
nunca uso el entorno de producción. Desde `backend`, con `NODE_ENV=test` y la guarda
`ALLOW_DB_TESTS=true` en ese entorno, ejecuto `npm run db:migrate:apply` (22 migraciones, incluida
019), lo repito (0 pendientes), luego `npm run test:db` (72 aprobadas, 6 suites,
mezcla de SQL real y mocks) y `npm test -- --runInBand --silent` (1718 aprobadas,
39 suites, ninguna omitida). Estos comandos requieren configurar ese aislamiento;
no constituyen una receta de aprovisionamiento ni infraestructura genérica.

Compruebo en SQL real preservación de estados/notas manuales, JSON crudo y fechas,
reset de 30 días sin históricos, upsert fresco, selección atómica y clientes advisory
reales; 019 es idempotente y conserva firmas legacy null. No agrego historial de
evaluaciones; incremento manualmente el contrato al cambiar decisiones determinísticas o parser.

**Alcance:** backend integrado con funciones reales y proveedor/PG simulados;
12 pruebas frontend HTTP/DOM con componentes y servicios reales, HTTP simulado,
sin conexión real al backend. No ejecuto API paga, scraping, revisión visual/responsive
ni auditoría. En esta verificación previa a publicar usé Node 24.18 local;
CI remoto con Node 22 no fue ejecutado.
Confirmo limpieza de fixtures aislados (tmpfs), sin datos persistentes restantes.

## Exportación privada para auditoría offline (#69)

Adapto el exportador existente de `backend/tests/scripts/exportar-ofertas.js` con
opt-in y destino explícitos, verificación SELECT de identidad/read-only, JSONL UTF-8
sin recortar descripciones, conteo reconciliado y criterios sanitizados separados.
Distingo extracción inicial de última extracción y reporto columnas ausentes como null,
versión del formato y fecha de exportación. Omito prompts privados y evidencias narrativas
del perfil; indico instrucciones incompletas y describo la prioridad IA como ranking
separado, nunca como bonus fijo al match.
No cambio scoring ni prompts, no inicio servicios y no exporto producción automáticamente.
La salida privada queda ignorada en `.qa-runtime/issue69/`; los datos sintéticos no
representan una exportación real. No atribuyo autoría no persistida ni reconstruyo
criterios históricos: la vigencia queda desconocida mientras el helper canónico
importe configuración con dotenv. La fecha almacenada puede provenir del backfill.
Ver [campos, procedimiento, pruebas y límites de sanitización](exportacion-auditoria-matching.md).

## Documentos relacionados

- [Arquitectura](arquitectura.md) — Vista general del flujo.
- [Base de datos](base-de-datos.md) — Columnas `estado_evaluacion` y `razon_evaluacion`.
- [API REST](api-rest.md) — Endpoint POST `/api/evaluacion/ejecutar`.
- [Automatización](automatizacion.md) — Cómo el cron dispara evaluación después del scraping.

## Prioridad IA explicable

La migración 018 agrega una señal de ranking separada de la evaluación: `prioridad_ia`,
`puntaje_prioridad_ia` (0 a 6), hasta tres evidencias textuales y la versión de política.
El detector local reconoce términos concretos como Claude Code, Copilot, LLM, IA generativa,
prompt engineering y Next.js; ignora `ai` aislado y menciones negadas. Esta señal nunca cambia
`match`, `porcentaje_match`, exclusiones ni la razón de rechazo.

La preferencia `priorizar_ofertas_ia` está desactivada por defecto. Al activarla solo ordena
ofertas por `porcentaje_match + min(puntaje_prioridad_ia, bonus_maximo_prioridad_ia)`; al
desactivarla se restaura el orden existente sin borrar datos. El cache incluye
`prioridad-ia-v1`, por lo que no reutiliza una política anterior.

## Matching explicable, coherencia y descripciones parciales (#17)

A partir de la issue #17, la evaluación con DeepSeek y las defensas determinísticas generan un desglose estructurado (`explicacion_evaluacion` en formato JSONB) que acompaña a la decisión y al porcentaje de compatibilidad.

### 1. Desglose estructurado de requisitos
El objeto `explicacion_evaluacion` organiza los hallazgos en cuatro categorías:
- **`cumplidos`**: requisitos técnicos o de rol respaldados por evidencia tanto en el aviso laboral como en el perfil confirmado del candidato.
- **`no_cumplidos`**: requisitos que el candidato no cumple, diferenciando claramente condiciones obligatorias de conocimientos deseables (*nice to have*). Un conocimiento deseable ausente **no** justifica por sí solo un rechazo.
- **`por_confirmar`**: aspectos sobre los que el aviso o el perfil no ofrecen información concluyente, o que provienen de un extracto parcial truncado. No se asume que un requisito no existe solo porque no aparece en un extracto resumido.
- **`exclusiones`**: condiciones obligatorias y excluyentes que fuerzan un rechazo (ej. requisito de Java excluyente, nivel senior excluyente, idioma obligatorio no alcanzado o incompatibilidad geográfica/presencial).

Cada ítem del desglose conserva: `requisito`, `tipo` (`obligatorio` | `deseable` | `desconocido`), `evidencia_oferta`, `evidencia_perfil` y `explicacion`.

### 2. Regla de coherencia y semántica de compatibilidad
- **Compatibilidad estimada:** El porcentaje numérico representa únicamente la afinidad técnica estimada entre la vacante y el perfil. Nunca se interpreta ni presenta como "probabilidad de contratación" ni como "probabilidad de ser contratado".
- **Validación estricta de porcentaje:** El parser acepta un número finito o una cadena numérica no vacía y comprueba `[0, 100]` antes de redondear. Un valor ausente, `null`, vacío, no numérico o fuera de rango devuelve `null` y marca la respuesta inválida, sin forzarla a los límites.
- **Coherencia lógica entre decisión y score:**
  * Una respuesta nueva con `match: true` no se invalida ni pierde su aprobación al recargar sólo por un porcentaje inferior al 60%. Se mantienen la validación del porcentaje y el contraste de obligaciones y vetos. No cambio el prompt de DeepSeek ni el modo estricto usado por las herramientas de calibración.
  * `match: false` con porcentaje >= 60% requiere una exclusión obligatoria acreditada para persistir un rechazo. Si el desglose recibido trae «Información suficiente de la oferta» en `por_confirmar` con `tipo` explícito `obligatorio` o `desconocido`, el servicio difiere la decisión al contraste de elegibilidad (#158). No alcanza con un tipo inválido normalizado a `desconocido`: el ítem explícito debe sobrevivir al contraste como duda válida. Si trae una cita del aviso, su carácter opcional se contrasta para ambos tipos admitidos. La cita literal identifica las menciones del marcador que se contrastan, aunque abarque varias cláusulas. Si la cita termina en el rótulo, se tiene en cuenta su predicado inmediato en la misma cláusula, no el de otro requisito. Un marcador explícito sin cita puede seguir siendo válido. Un duplicado malformado o reatribuido desde otra categoría no puede reemplazarlo. El marcador válido permite continuar el contraste, pero no constituye un veredicto: si sobrevive y no hay un veto acreditado, el worker registra un aviso insuficiente, sin persistir el score del intento ni contarlo como **Por confirmar**. Un veto acreditado conserva el rechazo. La marca interna de procedencia es transitoria: no se guarda con la evaluación ni en caché. Sin esta duda explícita ni una exclusión justificada, la respuesta sigue siendo inconsistente. El marcador no exime de validar JSON, `match` ni porcentaje; el parser usado sin el contraste de elegibilidad conserva su criterio estricto.
  * Ante contradicciones inexplicadas de la IA, el sistema no invierte silenciosamente la decisión ni altera el porcentaje; identifica el resultado como inconsistente con un mensaje claro en la razón.

### 3. Tratamiento de incertidumbre y descripciones parciales
- Se distingue la procedencia y completitud del texto del aviso:
  * **Extracto parcial conocido (`parcial` / `tarjeta`):** utilizado para portales como Bumeran (donde el scraper extrae solo la tarjeta del listado). El prompt instruye explícitamente a DeepSeek que no interprete la omisión de un término en un extracto como falta de habilidad del candidato; los requisitos no mencionados van a `por_confirmar`.
  * **Descripción completa confirmada (`completa` / `manual`):** avisos con texto completo o completados por el usuario.
  * **Descripción ausente (`ausente`):** avisos sin contenido disponible.
  * **Completitud desconocida (`desconocida`):** valor por defecto para scrapers genéricos sin metadatos de completitud.

### 4. Edición manual de descripción y reevaluación
- El usuario puede pegar el texto completo de una oferta desde el diálogo de detalle (`PATCH /api/ofertas/:id/descripcion`).
- Se resguarda el texto inicial en `descripcion_original` mediante `COALESCE(descripcion_original, descripcion)`.
- Se asigna `origen_descripcion = 'manual'`, `descripcion_completitud = 'completa'` y `descripcion_modificada_en = NOW()`.
- La evaluación previa pasa a `estado_evaluacion = 'pendiente'` con `evaluacion_error_mensaje = 'REEVALUACION_SOLICITADA'`.
- Como `hash_oferta` se calcula sobre el contenido textual normalizado del prompt, cualquier cambio de descripción invalida automáticamente la caché previa de `evaluaciones_cache` sin colisiones.
- La reevaluación es explícita a través de `POST /api/evaluacion/ejecutar` enviando el ID de la oferta. No se llama automáticamente a DeepSeek al guardar el texto.

### 5. Vigencia e identidad de evaluación
- La versión del contrato de identidad se incrementó a `VERSION_CONTRATO_EVALUACION = 'evaluacion-v4'`, marcando evaluaciones anteriores como vigencia no actual.

### 6. Muestra de referencia para regresión (25 casos)
- Se incorporó la suite sintética en `backend/tests/fixtures/casos-muestra-matching.js` con 25 casos representativos (QA, Soporte, Angular, exclusión Java, Java deseable, inglés excluyente vs deseable, empresas líderes vs candidato líder, restricciones territoriales, extractos parciales, porcentajes inconsistentes, etc.) con la marca `estado_revision: 'propuesta_pendiente_revision_humana'`.

## Afinidad técnica y elegibilidad por confirmar (#80)

Conservo los estados y los cuatro grupos de explicación existentes; no agrego
columnas, migraciones ni datos personales. Distingo tres situaciones:

- **Obligación desconocida:** residencia, autorización laboral, matrícula o título
  específico sin respaldo del perfil se explican en `por_confirmar`, tipo
  `obligatorio`. Una cita del aviso acredita la exigencia, no su cumplimiento.
  No equiparo formación técnica con una licenciatura sin equivalencia confirmada.
- **Condición de estudiante pedida expresamente (#126):** una afirmación actual,
  literal y autónoma del perfil, como «Soy estudiante de Licenciatura en
  Sistemas.», acredita esa condición si el texto efectivo del aviso exige ser
  estudiante de esa misma carrera. El rótulo del proveedor no reemplaza el aviso.
  Conservo el cuerpo del aviso con sus párrafos, encabezados y viñetas. Un plazo
  de postulación, la modalidad o un párrafo de presentación independiente no
  cambian la condición de estudiante. Si una aclaración retira la condición o
  agrega un requisito —por ejemplo, un título obtenido—, afecta a todas las
  menciones de esa cursada en la vacante vigente, aunque las separen párrafos o
  indicaciones de modalidad. Una exigencia del formulario de postulación no
  califica la cursada. Retirar su obligatoriedad no elimina una mención expresa
  como deseable. No traslado una aclaración a otra carrera ni a otra vacante.
  Si se nombra el requisito de estudiante (con o sin la carrera dentro de la
  referencia o al final), lo vinculo únicamente a la cursada vigente de esa
  misma carrera y vacante, o a la única cursada vigente si no nombra carrera,
  aunque haya texto independiente en el medio o aparezca antes que la cursada
  en la misma vacante. Un encabezado de otro equipo o vacante (como «Sólo para
  el equipo de Datos:») acota su bloque y no traslada aclaraciones diferidas a
  la vacante vigente. Si la aclaración incluye un alcance explícito a la
  vacante actual (`para esta vacante`, `en esta vacante`, `para este puesto`),
  lo separo de la carrera antes de resolver la referencia; si identifica otra
  carrera, otro puesto u otra vacante, no la aplico a la cursada vigente. Una
  referencia genérica como «este requisito» no recupera el antecedente después
  de texto independiente. Reafirmar la misma cursada no agrega una condición ni
  invalida su cumplimiento.
  Una línea en blanco no cambia la vacante: el retorno desde otra vacante
  requiere un selector o una cabecera reconocidos al inicio de otro párrafo.
  Cuando el aviso anuncia texto retirado, de referencia o de una vacante
  anterior, no uso ese tramo como evidencia vigente hasta un cierre explícito
  del mismo tipo. Un cierre interno no termina la referencia que lo contiene.
  Ni un salto de párrafo ni una cabecera que anuncie una búsqueda actual dentro
  de ese tramo lo cierran. Una condición sin respaldo vigente queda `por_confirmar`.
  Al contrastar un egreso obligatorio, sólo conservo la cursada como deseable
  si su cita y su carrera se respaldan en la misma vacante. El deseable de otra
  vacante no se acredita ni elimina el título pendiente.
  Una cursada no acredita el egreso ni el título obligatorio, cualquiera sea el
  orden; al contrastarlos o reconocer un título ya informado en `por_confirmar`
  ignoro el artículo gramatical (`la`/`el`, `la carrera de`) únicamente cuando
  coinciden los nombres completos normalizados de la carrera en el requisito y
  en la cláusula vigente de la vacante actual (sin aceptar bloques eliminados,
  otro equipo, citas sobre el propio requisito ni otra carrera más larga por
  subcadena), admitiendo artículo inicial obligatorio, encabezados de lista en
  renglones simples, ambos órdenes de obligatoriedad y alcance explícito a la
  vacante actual (`es obligatorio para esta vacante` / `para esta vacante es
  obligatorio`) y citas aisladas en párrafos ajenos al requisito (incluyendo
  citas de varias oraciones delimitadas por comillas simples curvas o rectas —
  incluso cuando abren con posesivo plural inicial o cierran tras «s» con
  atribución posterior o modificadores previos — distinguiendo apóstrofos internos, posesivos plurales
  ante separadores horizontales (` `, `\t`, `\p{Zs}`) o coma, citas ajenas de varias palabras cerradas antes de un
  requisito y citas balanceadas múltiples sin cancelar requisitos en párrafos
  independientes), evitando
  duplicados y conservando la cita literal del aviso. Si el modelo informa el
  título equivalente sólo desde una cita ajena, ese ítem no sustituye la
  exigencia propia: el título sin acreditar queda `por_confirmar` desde la
  primera evaluación, igual que al releer caché o reevaluar. No deduzco
  obligatoriedad de un encabezado genérico. «El egreso es deseable» sólo
  modifica un título de la misma vacante si nombra la misma carrera o la
  referencia local es inequívoca. El egreso deseable de otra carrera no quita
  el título pendiente. No infiero carreras afines ni alternativas; mantengo la
  afinidad recibida y el umbral del 60 %.
- **Deseable desconocido o no cumplido:** no bloquea ni rechaza por sí solo.
  El cumplimiento confirmado puede aprobar; una incompatibilidad real conserva
  su rechazo. Reutilizo las exclusiones contextuales #79 y geográficas #83,
  incluidas las fuentes crudas disponibles aunque falte descripción.
- **Información insuficiente:** sin descripción (`null`, ausente, vacía o blanca)
  mantengo pendiente con porcentaje nulo y no consulto proveedor ni caché, incluso
  al ejecutar nuevamente. Un extracto conocido sin evidencias de cumplimiento en
  oferta y perfil queda pendiente; no uso un corte de longitud. Para otros textos
  fragmentarios instruyo a la IA a registrar `Información suficiente de la oferta`
  como obligación por confirmar. Un extracto breve suficientemente respaldado
  puede aprobar. No certifico la interpretación semántica de cualquier texto.

**Guardia de evidencia (auditoría B1, comentario 6563865508):** antes de aprobar
reviso obligaciones en las cuatro categorías, no sólo `por_confirmar`. Reutilizo
el candidato efectivo y los validadores contextuales existentes. Una obligación
en `cumplidos` requiere citas relacionadas del cuerpo del aviso y de hechos
confirmados del candidato. Para títulos y residencia exijo una afirmación del
mismo hecho actual, no una mera mención; para otros requisitos conservo el nombre
en ambas citas. No acepto una
preferencia, el prompt personalizado, una capacidad ajena ni una equivalencia
académica como prueba. Si no puedo acreditarlo, muevo el requisito a `por_confirmar`,
retiro el falso cumplimiento/incumplimiento/exclusión y explico qué falta confirmar.
No dejo el mismo requisito simultáneamente cumplido y pendiente o excluido.

Una obligación en `no_cumplidos` o `exclusiones` tampoco aprueba por score alto.
Sólo rechazo por una ausencia declarada relacionada y literalmente acreditada:
`conocimientos_ausentes` o una ausencia explícita como «No cuento con matrícula
profesional» / «Carezco de …» en `perfil_profesional` o `limitaciones_explicitas`,
más la exigencia verificable del aviso. Una cita inventada, vacía,
ajena, una negación ambigua o una paráfrasis que no puedo demostrar queda pendiente,
no se convierte en incompatibilidad. Las defensas determinísticas previas permanecen.
Si el contexto del aviso sólo declara deseable/no requerido un requisito mal rotulado
como obligatorio, lo conservo por confirmar de tipo deseable, sin bloquear ni
inventar cumplimiento. Los deseables tampoco quedan presentados como exclusiones.
Esta comprobación literal es conservadora: no pretende interpretar cualquier
redacción ni inferir residencia, equivalencias, niveles o años de experiencia.

**Firma y caché de #126:** la aclaración del mensaje de sistema genera una firma
nueva; una clave anterior no es un hit con los criterios nuevos. El lote ordinario
reconoce la firma anterior sólo para no reabrir un «Por confirmar» sin cambios: no
la usa para consultar caché ni para guardar nuevos resultados. No cambio la
versión del contrato, no borro caché y no modifico históricos. La reevaluación
explícita sigue forzando una evaluación de los IDs elegidos; nuevas evaluaciones
con la firma nueva pueden requerir una consulta si no hay entrada compatible.

**Rechazos por debajo del umbral (#120):** contrasto cada incumplimiento
obligatorio una sola vez, reuniendo sus apariciones en `no_cumplidos`,
`exclusiones` y `por_confirmar`. Sólo presento una incompatibilidad si el
fragmento citado exige ese requisito para la vacante y el perfil declara su
ausencia. Una obligación para otro equipo no se aplica a esta vacante. Una lista
obligatoria o «Se requieren PHP y Laravel» puede exigir ambas tecnologías;
«Se requiere PHP o Laravel» no exige PHP por separado ni anula otra obligación
independiente. Si la evidencia no alcanza, paso el requisito a `por_confirmar`
sin duplicar una duda previa y retiro esa incompatibilidad de la razón. Una duda
sólo pasa a exclusión si cuenta con la obligación aplicable y la ausencia declarada,
aunque aparezca únicamente en `por_confirmar`. Ni una duda ni un veto cambian la
revisión de los demás requisitos al releer la caché. Si se confirman las mismas
incompatibilidades con la evidencia declarada, conservo la razón. Cuando el aviso
se contradice para un mismo requisito, lo dejo por confirmar como `desconocido`
con su cita literal, sin adjudicarle una incompatibilidad. Una decisión reemplaza
una fila en `cumplidos` sólo si corresponde al mismo requisito.

Un requisito por confirmar en el desglose no convierte por sí solo la oferta en «Por confirmar»:
sin un veto respaldado, con 15% sigue «Bajo umbral», sin cambiar el porcentaje ni
marcarlo como fallo técnico. Si el resultado ya registraba la duda correctamente,
conservo su razón.

Aplico la misma validación a evaluaciones nuevas y a los hits de la clave vigente
(`evaluacion-v14`), sin cambiar firma ni hash, ni consultar al proveedor o
reescribir la caché en un hit. No es una corrección al truncamiento de respuestas.

Ante evidencia incierta el servicio agrega `pendiente: true` al resultado afín,
sin invertir `match` ni recalcular su porcentaje válido. Ante incompatibilidad
acreditada fija `match: false`, conserva el porcentaje técnico y emite la razón
`Incompatibilidad confirmada: … Afinidad técnica estimada: …%.`, con categorías
coherentes, sin prioridad IA ni error técnico. El worker considera esa
bandera **antes** de aprobar: persiste `estado_evaluacion = 'pendiente'`, razón
`Pendiente de confirmación: …`, explicación, afinidad y firma mediante
`actualizarEvaluacion`, con `evaluacion_error_mensaje = null` y sin prioridad IA.
No cuenta aprobación, rechazo ni error; suma `procesadas` y `evaluadas`, porque
el contrato del lote cuenta en `evaluadas` todo resultado válido persistido,
no sólo decisiones aprobadas/rechazadas. `pendientes` del progreso es
`total - evaluadas`: trabajo sin resultado válido (incluidos fallos o trabajo
no procesado), no la cantidad de ofertas con elegibilidad laboral pendiente.
Una oferta puede seguir `pendiente` con avance 100% y pendientes de progreso 0.
Conservo esos contadores al rehidratar desde el modelo de lotes existente, sin
columnas nuevas ni reconstrucción a partir del porcentaje redondeado.
La regresión con modelo real de lotes y pool simulado reproduce 6 FAIL/28 PASS;
GREEN: 34 PASS, con obligación por confirmar, descripción ausente y lotes mixtos
completados, cancelados, con error o interrumpidos activos.
No agrego ciclos ni reintentos: ejecuciones posteriores reutilizan caché cuando
existe; sin descripción nunca consumen IA. Los fallos técnicos conservan su flujo
anterior y el parser de contradicciones de #81 permanece sin modificaciones.

La caché JSON conserva el resultado completo, incluida la bandera interna;
además derivo nuevamente la elegibilidad del desglose en cada hit, sin mutarlo.
Conservo el booleano de afinidad para que una bandera omitida no convierta la
incertidumbre en rechazo ni aprobación. Versiono el contrato actual como `evaluacion-v10`
(v7 inicial, v8 de V1 y v9 de V2 son históricos), también con instrucciones explícitas:
cambia la identidad y no reutilizo decisiones v9. El mensaje de usuario incluye las pautas
de incertidumbre. No borro cachés ni reparo evaluaciones históricas.

**Presentación:** el detalle muestra **Elegibilidad pendiente de confirmación**
para pendientes sin error ni vigencia anterior cuya razón comienza con
`Pendiente de confirmación:`. Conservo la razón actual y `por_confirmar`, sin
badge de error ni porcentaje presentado como aprobación. El marcador de
reevaluación, la vigencia anterior y el fallo técnico conservan sus avisos previos.
No incorporo un campo persistido para distinguirlos. La focal Angular tiene RED
2 FAIL/16 PASS y GREEN 18 PASS; las tres suites del detalle pasan 40 pruebas.
El intento inicial de Playwright no arrancó por dependencia ausente (exit 127);
posteriormente el padre verificó 7 PASS en navegador: los dos escenarios nuevos
y cinco controles. Esa evidencia posterior no convierte el intento fallido en
PASS ni constituye inspección visual. Esta corrección de contadores no toca UI.
Evidencia histórica del candidato anterior a B1: backend completo 3791 PASS/166 SKIPPED,
34 regresiones de #80 incluidas. La verificación independiente cerró el defecto
de rehidratación con 106 PASS; el diferencial de 48 casos por versión preservó
los controles de automatización, selección y reintento. Uso ofertas/perfiles
inventados, proveedor y almacenamiento simulados, sin SQL ni llamadas pagas.
Las suites SQL reales y el build local no se ejecutaron; la PR conserva los
checks de CI habituales y queda abierta para auditoría externa.

Para el delta B1 sobre `b54e00e`, observo RED exacto de las tres categorías
(3 FAIL/34 PASS), matriz ampliada RED 27 FAIL/44 PASS y GREEN inicial 71 PASS.
Agrego controles de evidencia ajena, prompt no factual, duplicados y deseables
mal rotulados (RED 3 FAIL/72 PASS); focal del primer delta B1 #80 + identidad: **75 PASS**.
Las 13 suites relacionadas pasan **1543 pruebas**, sin fallos ni omitidas. Un primer
intento no cargó una suite por su mock incompleto del parser; lo reparo con
`jest.requireActual`, sin debilitar aserciones ni agregar fallback productivo.
Cubro proveedor/caché sin flag interno, persistencia, selección/reintento y
reinicio con el modelo real de lotes sobre pool simulado. No modifico el parser #81.
Repito el harness Playwright: **7 PASS**, con capturas específicas en los dos
`@issue80`. El padre informa inspección personal del banner y razón actual,
sin etiqueta histórica ni error técnico. No atribuyo aprobación de auditoría
externa a estas pruebas. La suite completa del delta y su cierre independiente
quedan a cargo del padre; los resultados históricos no los sustituyen.

**Corrección acotada B2–B4:** la verificación posterior encontró siete discrepancias
y 13 fallos de compatibilidad; la evidencia anterior de 75 PASS no cerraba esos
casos. Ahora contrasto las citas también con los hechos literales, no con prefijos
agregados por el contexto. «Aspiro a obtener …» y «… pendiente de finalizar» no
acreditan una titulación; una ausencia literal declarada tampoco puede aprobar.
Un encabezado «Deseables» del perfil no confirma capacidades ni permite aceptar
una cita fabricada con el prefijo «deseable». En cláusulas mixtas no rebajo una
obligación explícita por un deseable ajeno: si no puedo atribuirlo, queda pendiente.
Conservo los años declarados en `anios_experiencia_reales`: 1 acredita «1 año de
experiencia»; null, omisión, cero o proyectos prácticos no acreditan ese año.
En aquella tanda no agregué equivalencias ni interpretación gramatical general;
el contrato del delta V1 fue v8, sin cambiar el parser #81.

Reproduzco los siete casos exactos y los 13 fallos anteriores: **RED 20 FAIL/105 PASS**.
Luego pasan las cuatro suites #80/identidad/#17/#18: **125 PASS**, y las 13 suites
relacionadas: **1543 PASS**, sin fallos ni omitidas. Los siete casos comprueban
proveedor, caché sin flag y selección/reintento por interfaz pública, con estado,
razón, score, explicación, error, prioridad y contadores; conservo las pruebas de
reinicio con lotes reales sobre pool simulado. Los doce fixtures compatibles #17
usaban citas vagas o no presentes («Angular en perfil», roles objetivo, zonas
preferidas); ahora sus perfiles/avisos sintéticos acreditan literalmente la misma
capacidad o disponibilidad. El caso de trayectoria empresarial conserva esa
trayectoria y agrega una tarea JavaScript verificable, sin inferir experiencia
del candidato desde su nivel. El reintento #18 cita Node.js/PostgreSQL reales de
su stack y del cuerpo, no frases inventadas. No cambio aserciones ni los casos
originales desconocidos. El cierre del padre observa backend completo **3831 PASS,
166 SKIPPED**, con 90 suites PASS y 11 omitidas. El recheck independiente limitado
cierra los bloqueos con **125 PASS y 35/35 probes públicos**, sin fallos pendientes.
No repito navegador ni afirmo aprobación de la auditoría externa; los 7 E2E y las
dos capturas pertenecen al mismo cambio de presentación, sin cambios UI posteriores.

### Auditoría V2: afirmación del hecho actual (#80, comentario 6564469167)

Sobre la base `97f4969`, no considero que `perfil_profesional` certifique un título
obtenido o una residencia vigente por incluir su nombre. Un predicado positivo
pequeño exige una afirmación completa del mismo hecho, además de las comprobaciones
literales/contextuales y del candidato efectivo. Por ejemplo:

- «Obtuve la Licenciatura en Sistemas.» o «Completé la Licenciatura en Sistemas.»
  acreditan esa titulación declarada; no otra ni una equivalencia académica.
- «Soy Técnico Superior en Desarrollo de Software.» y «Soy Técnica Superior en
  Desarrollo de Software.» acreditan únicamente su respectiva denominación exacta.
  «Obtuve el Título de Técnico Superior en Desarrollo de Software.» acredita ese
  mismo título. Reconozco Técnico/Técnica Superior como denominaciones académicas,
  no cualquier puesto técnico: «Técnico de soporte» conserva su validación de capacidad.
  Estudiante, cursada, hipótesis, citas y extractos de párrafos compuestos siguen
  pendientes; no equiparo Técnico Superior, Tecnicatura, Licenciatura ni Ingeniería.
- «Resido actualmente en provincia Delta.» acredita el requisito «Residir en
  provincia Delta». Sólo cambio esa forma verbal, sin inferir otra ubicación.
- Conservo la declaración explícita autónoma del mismo requisito «…: confirmado/a»;
  una mención sola, cursada, condición de estudiante, formación o plan futuro
  sin afirmación actual quedan **por confirmar**, nunca como exclusión inventada.

No amplío una lista de sinónimos prohibidos: título/residencia sólo aprueban por
las formas afirmativas completas reconocidas. Otras redacciones quedan pendientes
para confirmación manual; esto no verifica diplomas ni domicilios reales.
Los hechos técnicos y años canónicos conservan su contrato anterior, así como las
ausencias explícitas acreditadas, exclusiones duras, deseables y reglas #79/#83.
No modifico el parser #81, porcentajes, umbrales ni estados persistidos.

Reproduzco las cuatro falsas aprobaciones (curso, estudiante, formación y mudanza
futura) por worker público, y agrego controles positivos actuales y de mera
mención. **RED 11 FAIL/127 PASS**, antes de cambiar fuentes; **GREEN 138 PASS**
en las cuatro suites #80/identidad/#17/#18. Los cuatro casos inciertos verifican
proveedor, hit de caché sin flag, selección/reintento y reinicio con el modelo real
de lotes sobre pool simulado: estado pendiente, score 91, razón/categorías honestas,
sin error técnico, falsa exclusión ni aprobaciones contadas. Un primer RED tuvo
además cinco fallos del fixture por aridad desigual en `test.each`; los corregí
antes del RED conductual, sin cambiar producción ni aumentar timeouts.
Las 13 suites relacionadas pasan **1543 pruebas**, sin fallos ni omitidas.

Contrato **v9**: una prueba asegura miss de v8 aun con instrucciones explícitas
idénticas. No borro ni reparo históricos. No altero hechos/aserciones positivos
ni fixtures #17/#18 para ocultar regresiones. Los PASS/CI de V1 son históricos;
la suite backend completa, navegador y cierre independiente de V2 quedan al padre.
No afirmo aprobación de auditoría externa ni pruebo proveedores o SQL reales.

**Corrección contextual acotada posterior (L19):** el primer V2 todavía aprobaba
una cita mutilada de `Cuando me gradúe podré decir:\n«Obtuve la Licenciatura en
Sistemas».` y de `Todavía no puedo afirmar lo siguiente:\n«Obtuve la Licenciatura
en Sistemas».`. El extractor separaba la introducción de la cita; acreditar
solamente esa cláusula perdía su procedencia. Ahora, antes de acreditar títulos o
residencia, comparo la evidencia con un **hecho fuente íntegro**, antes de partirlo:
debe coincidir completo tras normalización, sin citas ni saltos de línea internos,
y pasar el predicado afirmativo actual. No agrego «cuando/todavía» a una blacklist
ni interpreto arbitrariamente párrafos. La incertidumbre no fabrica incompatibilidad.

Este contrato no estructurado es deliberadamente conservador: una declaración
válida embebida en un párrafo compuesto también queda pendiente de confirmación
manual. Los dos controles antiguos «…: confirmado.» conservan su entrada compuesta
y ahora verifican ese fallback; después el mismo hecho declarado de forma autónoma
aprueba. No borro el caso compuesto ni cambio la titulación/residencia afirmada.
Se mantienen los positivos realistas «Obtuve…», «Completé…» y «Resido actualmente…»,
así como los hechos técnicos y años estructurados. Las comillas de los ejemplos
de esta documentación son tipográficas, no parte del hecho fuente autónomo.

**Corrección de titulación terciaria (#82):** incremento el contrato de v11 a v12
para no reutilizar decisiones anteriores al ajuste de elegibilidad, incluso con
instrucciones explícitas idénticas. Cambian intencionalmente la firma de criterios
y el hash de oferta (ambos incluyen versión), no su algoritmo ni la configuración
del proveedor. No modifico evaluaciones históricas ni preferencias; la narrativa
compuesta del perfil sigue requiriendo confirmación manual.

**RED observado 4 FAIL/140 PASS** (dos casos exactos por proveedor y dos reinicios;
los controles de futuro/negación en la misma línea ya pasaban). **GREEN final
144 PASS en cuatro suites**: cada caso exacto comprueba proveedor, caché sin flag,
selección de aprobada y reintento con error previo, más persistencia/rehidratación
con modelo real de lote y pool simulado. Mantengo score 91, razón/categorías honestas,
sin error técnico, falsa exclusión ni contador de aprobada. **13 suites relacionadas,
1543 PASS**, sin fallos ni omitidas. Conservo v9 del delta aún no publicado; las
instrucciones finales también reflejan este límite y se revalida cada hit de caché.
El backend completo anterior de 3844 PASS/166 SKIPPED fue histórico. El cierre
posterior del padre observa **3850 PASS/166 SKIPPED**, 90 suites PASS y 11 omitidas.
El recheck independiente dirigido cierra el bloqueo con **144 PASS y 52 probes
públicos PASS**, sin fallos; compara la fuente final con la probada. El navegador
pasó 7 controles sobre la UI sin cambios, sin repetirlos por cambios sólo backend.
No se abrió otra auditoría general ni se modificó UI/parser #81/esquema.

### Formación confirmada dentro del perfil (#82, contrato v13)

Reconozco una única excepción explícita al límite del párrafo compuesto, dentro
del mismo `perfil_profesional` string. El formato completo es exactamente:

```text
Formación confirmada:
Soy Técnico Superior en Desarrollo de Software.

Experiencia y proyectos:
Desarrollo una aplicación con TypeScript. Documento sus pruebas y proyectos.
```

Los datos del ejemplo son inventados. Conservo todo el relato original, incluidos
sus saltos de línea y espacios, en el perfil efectivo y el prompt; no agrego campos
persistentes, migraciones ni cambios de preferencias. Sólo normalizo CRLF a LF en
la lectura interna del marco, sin cambiar los bytes de la entrada.

Exijo encabezados exactos (mayúsculas y tildes incluidas), únicos, en ese orden,
desde el primer carácter del perfil; una sola línea de afirmación, una línea vacía
y un relato no vacío. La línea académica empieza por una letra, no por marcadores de
lista o encabezado. Prefijos visibles/ocultos, envolturas con comillas o cercos,
encabezados repetidos/faltantes/invertidos, bloques vacíos y afirmaciones en varias
líneas no habilitan la excepción. El título presente sólo en la narrativa tampoco.
Rechazo en crudo la línea académica con marcador de cita Markdown `>` inicial
(aun precedido por espacios), backticks de código, marcadores de tachado `~~` o
los delimitadores de comentario HTML `<!--` y `-->`, antes de normalizarla.
Además, comparo la fuente cruda completa y la cita completa con la misma forma de
la afirmación construida desde el requisito original. Sólo tolero NFC/NFD, mayúsculas,
acentos latinos canónicos (incluida `İ`), espacios horizontales y un punto final
opcional tanto en el requisito como en la afirmación y su cita; conservo
la puntuación propia del título (por ejemplo, `C#`). No borro prefijos no latinos,
marcas visibles como `❌`, marcas combinantes residuales ni caracteres invisibles
para acreditar. Mantengo las salvaguardas de cláusula anteriores, sin ampliar las
formas con puntuación que ya quedaban pendientes.

La línea debe superar el mismo predicado autónomo v12 y las salvaguardas literales
y de cláusula: `Soy <requisito>` sólo para Técnico/Técnica Superior; `Obtuve la`,
`Obtuve el`, `Completé la`, `Finalicé la`, `Me gradué de la` seguidos del requisito
exacto, o el requisito seguido de `obtenida`, `obtenido`, `completada`, `completado`,
`confirmado` o `confirmada`. Una mención, cursada, estudiante, pendiente, negación,
hipótesis o cita permanece por confirmar, sin inventar rechazo ni cambiar el score.
No equiparo Técnico, Técnica, Tecnicatura, Licenciatura o Ingeniería. El encabezado
es una declaración del usuario, **no certificación** de egreso.

Sólo incorporo la línea como fuente adicional para obligaciones académicas; no
amplío los hechos generales que acreditan residencia o capacidades. Estas conservan
sus reglas anteriores; tampoco traslado educación a seniority, stack, idioma o años.
El proveedor puede citar la línea académica íntegra del marco, no extraer un título
de párrafos ordinarios. Las declaraciones autónomas antiguas siguen admitidas.

Incremento a **evaluacion-v13**: cambian intencionalmente firma de criterios y hash
de oferta, aun con instrucciones explícitas iguales; no cambia el algoritmo ni la
configuración del proveedor. No migro históricos ni aplico este formato a producción.
La verificación offline usa únicamente perfiles inventados y proveedor/SQL simulados;
no demuestra calidad de un modelo real ni equivalencia académica real.

### Auditoría V3: insuficiencia explícita con afinidad falsa (#80, comentario 6565252085)

Sobre `5986fae`, el retorno temprano de `match:false` omitía el desglose. Una
respuesta válida de afinidad baja que declaraba «Información suficiente de la
oferta» pendiente se persistía como rechazo, sin incompatibilidad demostrada.
Ahora reviso **sólo ese marcador canónico explícito no deseable** antes de retornar:
si no hay incompatibilidad acreditada, conservo `match:false` y el porcentaje del
proveedor, agrego `pendiente:true`, razón vigente y prioridad IA nula. El worker
persiste `pendiente`, suma una evaluación válida y cero aprobadas/rechazadas/errores.
La razón mantiene «Afinidad técnica estimada: 25%.» o «24%.»; no recalculo el score
ni convierto la falta parcial de información en precisión inventada. Sólo la
ausencia real de descripción conserva el guardia previo de score nulo/sin IA.

Reutilizo el contraste del requisito con el aviso y la ausencia declarada literal
del candidato para conservar incompatibilidades reales. En esta rama de afinidad
baja exijo además que la cita exista en una cláusula del aviso: ni una categoría
no vacía ni una cita inventada constituyen prueba. Un técnico obligatorio ausente
confirmado o matrícula incompatible siguen rechazados aunque quede información
por confirmar; un deseable no se vuelve exclusión. No generalizo el tratamiento a
otros `match:false` sin el marcador, ni impongo longitud mínima a los extractos.
No cambio parser #81, umbrales, exclusiones determinísticas, esquema ni interfaz.

**RED 13 FAIL/144 PASS** antes de cambiar fuentes: dos casos por `evaluarOferta`,
dos por worker, dos reinicios, seis comprobaciones de categoría/razón/flag y una
de identidad. **GREEN inicial 157 PASS; final 158 PASS** en #80/identidad/#17/#18
tras agregar un control de inglés deseable. **13 suites relacionadas: 1543 PASS**,
sin fallos ni omitidas. Los dos casos conservan exactamente 25/24 por proveedor,
hit con/sin flag sin mutación, forzado individual, selección/reintento del worker,
persistencia y reinicio con modelo real de lote sobre pool simulado. Los
contracasos verifican que un flag de caché pendiente tampoco anule incompatibilidad
acreditada. Conservo positivos y negativos V1/V2, inglés obligatorio/deseable,
extracto breve suficiente, descripción nula y las regresiones #79/#83.

Contrato **v10** invalida v9 aun con instrucciones explícitas idénticas, sin borrar
ni reparar históricos. Las cifras globales/CI/visuales de V2 son históricas; no
certifican este delta. El padre observa backend completo **3864 PASS/166 SKIPPED**,
90 suites PASS y 11 omitidas. La verificación independiente observa **158 PASS**
focales y **284 comprobaciones funcionales PASS**, más ocho comparaciones idénticas
a BASE fuera de la nueva aceptación (no son ocho PASS V3 ni defectos nuevos).
El diferencial compara 30 escenarios y 292 ejecuciones por versión: 152 registros
idénticos y 140 diferencias intencionales, exit 0 y stderr vacío. Su primer harness
tenía una expectativa de mensaje de rehidratación demasiado estricta, corregida
sólo en el scratch, no en producto. No quedan bloqueos en ese alcance.
La entrega Git/PR sigue a cargo del padre. Navegador **NOT RUN V3** porque la UI no
cambió; no repito builds ni uso proveedores/SQL reales.

## Distinción de errores técnicos y recuperación de lotes (#18)

A partir de la issue #18, se separa conceptual y fácticamente el **rechazo laboral** (la vacante no coincide con el perfil tras una evaluación válida) del **fallo técnico** (imposibilidad de evaluar por problemas del proveedor DeepSeek, límites HTTP 429, timeouts, desconexiones o respuestas no conformes):

### 1. Manejo estricto de fallos técnicos en el evaluador
- **Sin falsos rechazos:** Las ofertas pendientes que sufran un error técnico (HTTP 503, 429, timeout, error de red, JSON malformado o `null`) **no** se persisten como `estado_evaluacion = 'rechazada'`. Permanecen en `estado_evaluacion = 'pendiente'` con el detalle en `evaluacion_error_mensaje`.
- **Preservación de evaluaciones previas:** Si una oferta previamente aprobada o rechazada sufre un fallo técnico durante una reevaluación forzada, se conserva su veredicto anterior (`aprobada`/`rechazada`), su porcentaje, su firma y su fecha original, registrando el nuevo fallo en `evaluacion_error_mensaje` sin degradar el historial válido.
- **Aviso insuficiente:** Una descripción vacía sin veto determinístico no consume una llamada a DeepSeek. Tanto ese caso como la insuficiencia explícita validada o un extracto parcial sin evidencia nueva se registran como `aviso_insuficiente`, sin guardar caché, porcentaje ni firma del intento. Se cuentan como procesados, no como evaluados, también en la tanda acotada. Si hay un veredicto verificable, se conserva; si no hay resultado previo, la consulta muestra `sin_evaluar`. Para un extracto parcial, el diagnóstico local es intermedio: la clasificación usa el desglose contrastado. Si sólo queda el diagnóstico de insuficiencia y menciones deseables sin respaldo de perfil, se registra el mismo aviso aunque esas menciones hayan llegado en `por_confirmar`, `no_cumplidos` o `exclusiones`. Una cita ausente o no verificable no acredita el deseable ni convierte el aviso en una evaluación, aunque la mención siga en el desglose. Una duda laboral concreta sigue el flujo de `por_confirmar` con su evidencia. El aviso queda fuera del lote ordinario y del reintento técnico, pero admite selección explícita.
- **Aislamiento en caché:** Las respuestas fallidas o inconsistentes nunca se persisten en `evaluaciones_cache`.
- **Parser tolerante a primitivos y null:** `parsearRespuestaEvaluacionIa()` valida que la respuesta sea un objeto no nulo y no array antes de acceder a propiedades como `.match`, evitando excepciones de tipo `TypeError` ante textos JSON `null`, números, cadenas o arrays.

### 2. Recuperación idempotente de lotes interrumpidos
- **Reinicio del servidor sin bloqueos:** Al bootear el backend (`src/index.js`), `rehidratarProgreso()` inspecciona el último lote persistido en `evaluacion_lotes`. Si el lote figuraba como `estado = 'activo'` pero no existe un worker en ejecución, se finaliza en base de datos como `'error'`, y en memoria se establece `progresoEvaluacion.activo = false` con `mensaje_error: 'La evaluación previa fue interrumpida por reinicio del servidor.'`.
- **Desbloqueo inmediato:** Esto previene que un lote huérfano bloquee nuevos ciclos de evaluación con HTTP 409 de Advisory Lock o validación concurrente.
- **Cancelación segura:** `cancelarEvaluacionPendiente()` distingue si hay un worker realmente iterando en memoria (señalando parada ordenada) o si se trata de un lote interrumpido/huérfano (cerrando inmediatamente el lote en BD como `'cancelado'` y reseteando el progreso en memoria).

### 3. Acción «Reintentar errores»
- GET y POST `/api/evaluacion/reintentar-errores` comparten `obtenerOfertasConErrores`: exijo `estado_evaluacion = 'pendiente'`, extracción reciente por `COALESCE(fecha_ultima_extraccion, fecha_extraccion) >= NOW() - INTERVAL '30 days'`, error no nulo ni vacío/blanco ni marcador `REEVALUACION_SOLICITADA`, firma y porcentaje nulos, estado `no_postulado` y fecha/nota de postulación nulas. Una nota vacía también queda fuera por prudencia. Ordeno por primera extracción descendente e ID descendente para desempatar.
- Excluyo aprobadas/rechazadas aunque tengan error, pendientes con firma o porcentaje anterior (incluso cero), seguimiento manual y ofertas antiguas sin reaparición reciente. No cambio los demás selectores ni las exclusiones laborales.
- El POST existente reutiliza worker, mutex y progreso; no agrego otro ejecutor ni reintentos. Si tiene éxito, limpia el error y guarda resultado y firma después del UPDATE, antes de confirmar caché.

### Preview de solo lectura y autorización futura (#70, T2)

1. Obtengo autorización específica antes de **leer producción**; una sesión autenticada no reemplaza ese permiso operativo. En un entorno autorizado, consulto únicamente `GET /api/evaluacion/reintentar-errores` con el Bearer habitual, sin body ni parámetros.
2. Reviso `{ exito: true, total, ids }`: son candidatos **actuales**, no inventario histórico del incidente. No identifico los cinco errores históricos ni afirmo conocer cuatro IDs. La respuesta no incluye filas, mensajes técnicos, notas, descripciones ni perfil. Una falla SQL devuelve 503 genérico, no una lista vacía ni el mensaje privado de la excepción.
3. No ejecuto el POST como parte de este procedimiento. Antes de cualquier recuperación futura, necesito autorización explícita de producción con **IDs exactos**, alcance y posible costo, y revalidar exactamente esos IDs contra el selector vigente inmediatamente antes de ejecutar. Si cambia el conjunto, me detengo y reviso la autorización.

El GET no adquiere mutex, inicia lotes, lee preferencias, llama IA ni escribe ofertas,
firmas o caché. Hereda autenticación y el rate limit del router (5/min compartido).
Es una consulta puntual **no vinculante**: no reserva filas, no emite un token de
snapshot ni enlaza un futuro POST. Puede quedar obsoleto por cambios concurrentes.
El POST genérico vuelve a seleccionar el conjunto vigente, no acepta una aprobación
ligada al preview y **no constituye permiso** para recuperar esos IDs. Tampoco usar
`/ejecutar` con IDs evita la necesidad de autorización y revalidación.

### Causa → persistencia → costo y caché

| Causa comprobable | Estado / error persistido | Reintento y costo | Caché / firma |
| --- | --- | --- | --- |
| `length`, cierre incompleto, contenido vacío, JSON/schema inválido | Sin éxito previo: pendiente con error técnico, nunca rechazo laboral | Solo preview; no reintento nuevo por conjetura. Una ejecución autorizada puede consumir IA | No cacheo fallo ni asigno firma de éxito |
| HTTP 429/5xx, timeout o transporte | Pendiente con error técnico | Conservo solamente los reintentos transitorios existentes; no agrego loops ni presupuesto | No cacheo fallo |
| Fallo durante reevaluación con resultado válido anterior | Conservo estado, porcentaje, fecha y firma; registro solo error | Fuera del selector protegido, sin recuperación automática | Conservo caché y firma previas |
| Respuesta válida o exclusión determinística | Aprobada/rechazada, error nulo | Fuera del preview; exclusión previa no llama IA | Persisto resultado antes de caché; conservo defensas vigentes |
| Seguimiento manual o firma/porcentaje previo en pendiente | Sin cambios por GET ni selección de errores | Excluido por prudencia, requiere revisión explícita | Sin invalidación ni borrado |
| Fallo SQL | GET: 503 genérico; worker: lote en error | No simulo éxito ni agrego reintentos | No confirmo nueva caché antes de UPDATE exitoso |
| Error histórico genérico | No puedo atribuir causa retrospectiva | El total actual no reconstruye el incidente | No reconstruyo firmas históricas |

La prueba durable `backend/tests/integracion/issue-70-recuperacion.test.js` requiere
`ALLOW_DB_TESTS=true`, `DB_TEST_SINTETICA=true`, `NODE_ENV=test` y variables PG
explícitas hacia `127.0.0.1`, puerto asignado al cluster aislado, base terminada en
`_test`, usuario/clave sintéticos y `PGSSLMODE=disable`; rechazo `DATABASE_URL` y
servicios PG. Compruebo identidad y `test-db-guard` antes de DDL. Creo solamente
ofertas, caché y lotes en un esquema propio aleatorio dentro de una transacción que
revierto al terminar, sin migraciones ni tablas públicas. Bloqueo fetch externo;
proveedor y preferencias son sintéticos, persistencia de ofertas/caché es SQL real.
Sin ambos flags los casos PG quedan **SKIPPED**, no PASS.

**Evidencia local de #70:** `npm test -- --runInBand --no-cache --silent --verbose=false`
en entorno limpio de test: 2874 PASS, 161 SKIPPED, 0 FAIL (85 suites PASS, 11 SKIPPED).
Los dos casos anteriores pasaron además contra PostgreSQL 18 aislado con identidad
verificada y schema transaccional propio; confirmé el apagado del cluster al terminar.
Los otros 159 casos omitidos no quedan verificados por esta ejecución. No ejecuté
frontend, builds, migraciones, proveedor real ni producción. La causa de los cinco
fallos históricos sigue desconocida; estas pruebas no reconstruyen ese inventario.

## Modalidad y procedencia geográfica (#83)

En `normalizarLote()` concilio las señales del título, descripción y modalidad
entregada por cada adaptador mediante `resolverModalidadOferta()`, reutilizando
el detector textual existente. Conservo esas señales y el resultado en
`datos_crudos.normalizacion_modalidad`, sin modificar el objeto de origen.

- Una señal textual completa una modalidad ausente; ciudad conocida y jornada
  full-time/part-time no prueban presencialidad ni trabajo remoto. Tampoco
  interpreto «soporte/acceso/monitoreo remoto» como modalidad del postulante:
  el adjetivo describe el objeto de la tarea. El beneficio «Acceso opcional a un
  puesto en oficina» tampoco prueba presencialidad ni contradice una etiqueta
  remota. Conservo las señales reales «puesto remoto», «trabajo remoto»,
  «modalidad remota» y «remoto» en el título; no generalizo a cualquier tarea.
- Ante modalidades contradictorias conservo `null` y un **Conflicto de modalidad**
  en `explicacion.por_confirmar`, sin rechazo ni aprobación automática. Una
  negación explícita de remoto tampoco confirma presencialidad por sí sola.
  Reconozco «No se permite modalidad remota», «Sin posibilidad de modalidad
  remota» y «Trabajo remoto no permitido» antes de inferir remoto. Sin metadatos
  conservo `null`; con metadato presencial mantengo esa señal y su exclusión
  geográfica legítima; con metadato remoto explicito el conflicto.
- La asistencia obligatoria periódica a oficina prevalece sobre remoto y produce
  `hibrido`. Reconozco las formas explícitas «asistencia obligatoria a/en oficina
  una vez por semana/mes» y «debe/deberá asistir a (la) oficina N días por
  semana/mes» o «al mes»;
  identifico la negación local «No», «No se» o «No hay» de cada obligación,
  sin anular obligaciones afirmativas independientes. No implemento
  un analizador general de visitas, recomendaciones ni otras frecuencias.
- Las defensas pre/post y el respaldo del evaluador reutilizan la misma resolución.
  Una contradicción de modalidad no anula una restricción territorial explícita
  detectada por el criterio remoto vigente. Mantengo el rechazo presencial fuera
  de zona, la incertidumbre y las equivalencias configuradas; no amplío zonas.
- Conservo los conflictos también al recibir decisiones positivas/negativas del
  proveedor o caché. No altero porcentajes ni el objeto cacheado recibido.

**Deuda previa, fuera del ajuste de procedencia:** con modalidad remota,
`<blockquote>Remoto solo para residentes en España.</blockquote> SQL es obligatorio.`
produce rechazo al 10 % sin consultar al proveedor tanto en `master` como en el
HEAD auditado de la PR #131, al igual que la restricción propia. No modifico ese
veto territorial previo de `criterio-ubicacion.js`.

Versiono las reglas como `evaluacion-v6` e incluyo la señal de modalidad de
metadatos en la identidad de oferta: diferencias de procedencia relevantes no
comparten caché. No borro cachés ni reparo o reevalúo filas históricas. El punto
común de conciliación de la ingesta es `normalizarLote()`; el detector compartido
también participa en la admisión individual de Adzuna, cuyo cambio aceptado
detallo a continuación.

Los controles sintéticos de alias CABA/GBA, homónimos y restricciones territoriales
ya pasaban en BASE. La extracción Computrabajo usa selectores de empresa y
ubicación separados; sin un patrón de contaminación inequívoco reproducido no
elimino texto, números ni Unicode de esos campos. No afirmo sanear ruido histórico.
La prueba del recorrido usa proveedor y persistencia simulados, no SQL ni API real.

**Corrección focal B1/B2:** antes de corregir observo 15 FAIL y 43 PASS:
los seis casos indicados por la verificación independiente fallan con proveedor
simulado positivo y negativo; también falla «modalidad remota» aislada y el
beneficio opcional en Computrabajo/Jooble. Después de corregir, la focal pasa
58 pruebas y las seis suites relacionadas pasan 1458, sin FAIL ni SKIPPED.
Conservo el rechazo presencial en 10 sin proveedor, y la decisión simulada
80/25 cuando corresponde continuar, sin escrituras de ofertas ni mutaciones.
Mantengo v6; esta ejecución focal no sustituye la suite completa ni el recheck
independiente. La admisión Adzuna cambia en el caso aceptado siguiente.

**Decisión explícita del propietario (S5, opción 1):** acepto y documento la
admisión de Adzuna con título «Desarrollo Junior remoto» y descripción «Acceso
opcional a un puesto en oficina.». En BASE este caso producía `[]` y dos
advertencias al detectarse `hibrido`; ahora conservo una oferta `remoto`, sin
advertencias ni conflicto inventado. No afirmo que la guarda Adzuna permanezca
enteramente sin cambios: este es un cambio de admisión autorizado en #83.

La etiqueta «Madrid, España» no constituye por sí sola una exigencia de residencia.
Continúo al matching y respeto la decisión simulada del proveedor (80/25), sin
aprobación automática. Las restricciones territoriales explícitas conservan su
cobertura existente. Agrego dos regresiones del recorrido público sin cambiar
fuente: no hay RED significativo porque el comportamiento vigente ya satisface
la decisión. La focal final pasa 60 pruebas; la suite completa de entrega
registra 3679 PASS, 166 SKIPPED y 4 FAIL, con una suite adicional sin cargar
`pdf-parse`. Los cuatro fallos de proxy TLS y la carga fallida también se
reprodujeron en BASE; no afirmo que la suite global esté aprobada.
La evidencia causal e independiente anterior no se reemplaza por estos conteos.

**Verificación posterior del entorno local:** con autorización del propietario
resuelvo ambos fallos usando dependencias ya instaladas de otro worktree del
mismo clon y con `package-lock.json` idéntico. El enlace local `node_modules`
queda ignorado; no cambio fuente, pruebas, versiones ni lockfiles. El proceso
hijo del test TLS no heredaba `NODE_PATH`, y la instalación usada por el padre
no tenía `pdf-parse`: eran fallos de resolución local, no defectos TLS probados.
Sin `NODE_PATH`, las dos suites focales pasan 69 pruebas y `npm test -- --runInBand`
pasa 3718 pruebas, con 166 SKIPPED, 0 FAIL y 89 suites aprobadas. Los omitidos
siguen sin verificarse; no ejecuto proveedores reales ni SQL real local.

**Corrección de PR-AUDIT-V1 (`6559895192`, sobre `f112d16`):** reproduzco
las tres negaciones y las dos obligaciones periódicas nuevas mediante el recorrido
`normalizarLote()` → reglas → proveedor/caché simulados: RED **31 FAIL, 68 PASS**;
GREEN **99 PASS, 0 FAIL/SKIPPED**. Las seis suites relacionadas pasan **1458**
pruebas sin FAIL/SKIPPED. Conservo rechazo presencial en Córdoba en 10 sin
proveedor/caché, decisiones 80/25, conflictos e inmutabilidad. Adzuna descarta
los cinco textos auditados con sus advertencias exactas; admite las obligaciones
localmente negadas y conserva la oficina opcional aceptada en S5 y visitas voluntarias.
El diferencial público contra `f112d16` cubre los 12 adaptadores: **60 deltas
solicitados, 108 controles idénticos, cero deltas inesperados**, comparando datos,
stdout, stderr y código de salida. Mantengo `evaluacion-v6` en esta rama aún no
integrada. La suite completa y la verificación independiente del nuevo delta
quedan a cargo del cierre; no ejecuto SQL ni proveedores reales ni reparo históricos.

## Exclusiones contextuales y conflicto de fuentes (#79)

Verifico con avisos inventados sobre BASE `fe93b04631d85dee4aa5a952077f7021fd8adb2c`.
No uso el informe privado ni atribuyo sus decisiones históricas al código vigente.

- **Ya funcionaban:** trayectoria empresarial («Nuestra organización lleva 27 años
  prestando servicios; buscamos trainee sin experiencia»), empresa referente,
  mentor Senior, coordinación puntual de pruebas, JavaScript, Java negado/deseable,
  publicación en inglés y requisito explícito de inglés sin la palabra «oral».
  La alternativa literal «dominio de al menos uno entre Java, TypeScript y Ruby»
  tampoco excluía; sí fallaba al anteponer «Se requiere».
- **Corrijo:** alternativas SSR/SR (también guiones, «o» y orden inverso),
  Semi-Senior frente a Senior, Java como opción entre tecnologías, «El candidato
  debe acreditar al menos 4 años» y cantidades explícitas mayores a tres vinculadas
  a experiencia. Conservo 3 años sin calificador, 3+, mínimos y porcentajes vigentes.
- Reconozco alternativas tecnológicas locales por «o/or» o «al menos uno
  entre/de», con nombres simples de tecnologías (incluidos C# y Python), sin
  una lista cerrada de lenguajes ni una gramática general. Verifico cada opción
  con los patrones existentes del ecosistema Java: si todas pertenecen a ese
  ecosistema, conservo la exclusión.
  Otra obligación independiente, incluido Java, Senior/Lead o inglés, conserva
  su rechazo. No apruebo automáticamente SSR ni altero scores por IA/Next.js.
- Si título o cuerpo del puesto Junior/Trainee contradice `nivel_requerido`
  Senior/SR, conservo ambas fuentes en `explicacion.por_confirmar` como
  **Conflicto de seniority**, tipo desconocido. No convierto el metadato en una
  exclusión automática ni fuerzo aprobación: respeto decisión y porcentaje del
  proveedor o caché. Conservo el conflicto también si otra regla excluye y al
  persistir un lote; no modifico el objeto cacheado recibido.
- Reutilizo el evaluador antes/después del proveedor y antes de aceptar caché.
  Actualizo el contrato a `evaluacion-v5`, también con instrucciones explícitas:
  no reutilizo firmas anteriores ni borro entradas o reparo datos históricos.
  No modifico geografía (#83), perfil ni manejo de fallos técnicos.

**Evidencia focal:** primera reproducción: 50 FAIL y 88 PASS (138 pruebas).
Después de la corrección: cinco suites focales PASS, 1246 pruebas PASS, cero
FAIL/SKIPPED. Incluyo controles adicionales y aprobación/rechazo simulados,
revalidación de caché, persistencia simulada y defensa posterior. Proveedor,
modelos y caché están simulados; llamadas reales al proveedor y SQL: cero.
La suite completa y la verificación independiente corresponden al cierre del
orquestador; estos resultados focales no las sustituyen.

**Corrección focal B1–B3 tras verificación independiente:** reproduzco 30 FAIL,
22 PASS y 177 SKIPPED por filtro antes de corregir. La ampliación de experiencia
había introducido tres regresiones frente a BASE: «Tenemos experiencia de 27
años prestando servicios», experiencia del mentor y capacitación impartida por
profesionales. Ahora vinculo esas cantidades al sujeto narrativo, no al candidato;
conservo exigencias posteriores y profesionales buscados como postulantes.
Distingo «Buscamos Junior» afirmado de «No buscamos perfil Junior», manteniendo
el rechazo Senior legítimo y el conflicto solo cuando corresponde. Las opciones
«Java or TypeScript» y «Java, C# y Python» eran defectos también presentes en BASE,
no regresiones nuevas ni prueba sobre decisiones históricas. Conservo Java
independientemente obligatorio, conjunciones y alternativas exclusivamente Java.
Cierro esta tanda con seis suites focales PASS, 1337 pruebas PASS, cero FAIL/SKIPPED.
El diferencial sintético contra BASE conserva 20 controles sin diferencias de
salida, stderr ni código; confirma B1 sin exclusión en ambos y B3 corregido.
El recheck independiente acotado a B1–B3 pasa 92 pruebas; otras 159 quedan
SKIPPED por selección focal, no equivalen a PASS. La suite completa se informa
por separado en la entrega de la PR.

### Corrección del comentario de auditoría F1/F2 de PR #84

Reproduzco los seis ejemplos del comentario `6552708131` sobre
`6f6bf39845848f37c174ea4475987f62621c8861`, con BASE
`fe93b04631d85dee4aa5a952077f7021fd8adb2c`, antes de corregirlos.

- **F1:** reconozco la cadena local completa «Java o Spring Boot o TypeScript»
  (también «or»), en lugar de pares no solapados. Conservo unidas las listas
  explícitas «al menos uno entre» al separar cláusulas. Evalúo todas sus opciones;
  una obligación Java independiente o una cadena exclusivamente Java sigue
  excluyendo. Esto no equivale a aprobación automática.
- **F2:** afirmo Junior/Trainee de la vacante, no de personas que la empresa
  capacita ni de postulantes negados mediante «No se buscan» o «No queremos».
  No uso el rol nominal de los mentoreados para reabrir la vacante. Conservo
  conflictos reales, incluida una vacante Junior que capacita usuarios, y el
  rechazo de puestos Senior legítimos. No cambio porcentajes ni geografía.

RED focal: **55 FAIL, 41 PASS, 1336 SKIPPED por filtro**. GREEN final:
**1451 PASS, 0 FAIL, 0 SKIPPED**, seis suites. Verifico reglas públicas,
pre/postevaluación, proveedor simulado que aprueba/rechaza, hits de caché y
persistencia simulada, sin mutar ofertas ni objetos cacheados. El diferencial
público contra `6f6bf39` conserva 20 controles con stdout, stderr y código de
salida idénticos. Mantengo `evaluacion-v5`: esta corrección integra el mismo
contrato aún no mergeado. No heredo el PASS anterior ni afirmo reparación
histórica; el cierre final de este delta se informa al final de esta sección.
No ejecuto proveedores, SQL real ni reevaluaciones de datos privados.

**Ajuste de límites F1 tras verificación independiente:** una lista explícita
no absorbe `Java obligatorio` coordinado después de «y» o coma. Conservo esa
obligación local aunque el reconocimiento de alternativas abarque su texto;
no convierto un sufijo colectivo de una cadena «o/or» en Java obligatorio.
Agrego las dos variantes exactas a la matriz pública existente: RED **11 FAIL,
1450 SKIPPED por filtro**; GREEN **1461 PASS, 0 FAIL, 0 SKIPPED**, seis suites.
El diferencial contra `6f6bf39` conserva 24 controles con stdout, stderr y código
idénticos. No modifico F2. El recheck independiente acotado pasa **48 pruebas**,
con 94 SKIPPED por selección; conservo el PASS anterior de los 70 checks F2 sin
repetirlos. La suite backend completa final pasa **3299 pruebas**, con 166 SKIPPED
y cero FAIL (88 suites PASS, 11 SKIPPED). Estas omisiones no equivalen a PASS.
Esto no garantiza interpretar cualquier redacción.

### Residuo F2: personal dirigido o formado (reauditoría #84)

Sobre `f9182792f3c33efa680f1839df719700963b9f6e` reproduzco los tres ejemplos
sintéticos del comentario `6557211706`: Junior como personal a liderar,
coordinar o formar mediante «train», no como nivel de la vacante Senior.
Acoto esos verbos al grupo/personas Junior inmediatamente siguientes dentro de
la cláusula. No silencio Junior/Trainee por tareas propias de coordinación,
aunque esas tareas aparezcan antes del nivel declarado. Mantengo el rechazo
Senior en 15 y las dos fuentes de los conflictos reales; no cambio F1 ni v5.

RED: **30 FAIL, 33 PASS, 1461 SKIPPED por filtro**. GREEN: seis suites,
**1524 PASS, 0 FAIL, 0 SKIPPED**, con reglas públicas, pre/post, proveedor,
caché y persistencia simulados e inmutabilidad. El diferencial contra `f918279`
conserva 16 controles Senior/SR con stdout, stderr y código idénticos.
La verificación independiente reproduce 30 fallos sobre el HEAD previo y pasa
**80 pruebas, cero FAIL/SKIPPED** con la fuente corregida. La suite backend
completa pasa **3362 pruebas**, con 166 SKIPPED y cero FAIL (88 suites PASS,
11 SKIPPED). No atribuyo PASS a los omitidos ni afirmo una gramática universal.

### Residuo F2: complementos de personas y tareas (S9)

Reproduzco sobre `ddc216b811ebcc662abe07897e37ef0835a0e4ff` los tres cuerpos
del comentario `6557925842`: «coordinar las tareas de desarrolladores Junior»,
«gestionar desarrolladores Junior» y «trabajar con desarrolladores Junior».
No amplio la lista de verbos: identifico el grupo de personas junto al nivel
como complemento local de una actividad infinitiva introducida por «para»,
comparándolo con la última búsqueda de vacante de esa cláusula. Conservo el
reconocimiento previo (incluido «train»), los roles propios declarados mediante
«como/as/trabajar de», los títulos Junior y
una nueva búsqueda Junior en otra cláusula, con evidencia de esa vacante real.
No cambio F1, v5, porcentajes ni geografía; Senior/SR obligatorio sigue en 15 y
Java obligatorio en 10, incluso cuando coexiste con un conflicto real.

Prueba del delta intermedio, anterior a la corrección L28: RED **32 FAIL,
44 PASS, 1524 SKIPPED por filtro**; GREEN de seis suites **1610 PASS, 0 FAIL,
0 SKIPPED**. Reutilizo matrices públicas Senior/SR con
proveedor, caché y persistencia simulados e inmutabilidad. El diferencial contra
`ddc216b` conserva 20 controles con stdout, stderr y código idénticos. Estos
resultados intermedios no sustituyen el cierre de la fuente final informado abajo;
no heredo los resultados del HEAD anterior ni reparo históricos.

#### Corrección acotada de la regresión de vacante propia (L28)

Reproduzco que «Vacante para desarrolladores Junior con TypeScript.» y su
variante Trainee perdían el conflicto real; también «Buscamos candidatos para
trabajar de desarrolladores Junior.». La causa era aceptar cualquier «para/to»
sin actividad. Exijo un infinitivo tras «para» y reconozco «trabajar de» como rol
propio, sin confundirlo con «las tareas de» ni con «trabajar con» terceros.
Conservo un conflicto Senior/SR, sin exclusión inventada ni cambios a la decisión
del proveedor o sus porcentajes 80/25. Mantengo los tres negativos S9 en cero
conflictos y Senior en 15, además de la evidencia de otra vacante Junior.

RED nuevo: **30 FAIL, 0 PASS, 1610 SKIPPED por filtro**, antes del ajuste.
GREEN final de seis suites: **1640 PASS, 0 FAIL, 0 SKIPPED**. Las matrices
existentes cubren reglas, proveedor/caché positivos y negativos, persistencia e
inmutabilidad. Diferencial público contra `ddc216b`: **26 controles**, stdout,
stderr y exit code idénticos, incluidos los seis controles de vacante/rol propio.
El recheck independiente acotado pasa **90 pruebas**, con 40 SKIPPED por selección
y cero FAIL. La suite backend completa final pasa **3478 pruebas**, con
166 SKIPPED y cero FAIL (88 suites PASS, 11 SKIPPED). Los omitidos no equivalen
a PASS; no sumo corridas ni heredo pruebas del HEAD anterior. Mantengo F1, v5 y
#83 sin cambios, sin reparación histórica ni gramática universal.

### Residuo F2: sustantivos de personas y vacante nominal (S10)

Sobre `2dcc3fccc6a9b6fabc4bd27e1dfabd53b07814b6` reproduzco los siete casos del
comentario `6558440120`: cinco falsos conflictos con perfiles, personal, colegas
y desarrollador singular como terceros; dos conflictos omitidos en «Buscamos
personal Junior para desarrollo web» y «Vacante para perfiles Junior con
TypeScript». Comparto el vocabulario singular/plural únicamente dentro del
conflicto Junior/Trainee, para reconocer personas y roles propios. No amplío
`PATRON_ROL` ni los helpers compartidos de las demás exclusiones.

Reconozco una búsqueda/vacante nominal directa, sin omitir negaciones ni
opcionales. Conservo el contexto de actividad para terceros, los artículos en
roles propios y la atribución Junior posterior a una coma, sin arrastrar hasta
ella la actividad anterior. Senior/SR sigue excluido en 15; el conflicto real no
fuerza aprobación ni cambia 80/25 del proveedor. Mantengo F1, Java, v5 y #83.

Pruebas del delta intermedio, anterior a L35: RED **102 FAIL, 67 PASS, 1640 SKIPPED
por filtro**. La primera pasada de GREEN detectó 10 regresiones del control S8
«…, perfil Junior»; después de acotar la actividad, las seis suites pasan
**1809 pruebas, 0 FAIL, 0 SKIPPED**. Cubro los siete casos Senior/SR, proveedor y
caché positivos/negativos, persistencia e inmutabilidad, más controles de
Trainee, singular/plural, tareas propias, negación, opcionales y otra cláusula
con evidencia correcta. Uso la postvalidación vigente de exclusiones, sin
inventar recaptura de conflictos por mutación durante el proveedor.

El diferencial público de ese delta contra `2dcc3fc` conserva **30 controles**
con stdout, stderr y exit code idénticos. Esa evidencia no certifica la corrección
posterior L35 ni implica gramática universal o reparación histórica.

#### Corrección acotada de la coma enumerativa (L35)

Reproduzco «Buscamos desarrollador Senior para coordinar desarrolladores Junior,
ingenieros Junior.»: el corte indiscriminado en la última coma inventaba un
conflicto al llegar a ingenieros. Reutilizo `nombrePersona` para reconocer que
la persona con nivel inmediatamente anterior a la coma continúa la enumeración
de terceros bajo la actividad. No elimino el corte globalmente: «Buscamos
desarrollador para coordinar tareas de pruebas, perfil Junior.» conserva un
conflicto real, igual que las nuevas búsquedas/vacantes en otra cláusula.

RED nuevo antes del ajuste: **10 FAIL, 1 PASS, 1809 SKIPPED por filtro**. GREEN
final: seis suites, **1820 PASS, 0 FAIL, 0 SKIPPED**. La fila nueva reutiliza las
matrices Senior/SR, reglas, proveedor/caché, persistencia e inmutabilidad;
conserva cero conflictos y rechazo Senior en 15. Diferencial público contra
`2dcc3fc`: **32 controles** con stdout, stderr y exit code idénticos, incluidos
ambos usos de la coma. Mantengo los siete casos S10 y sus controles, F1, v5 y
#83. El recheck independiente acotado pasa **90 pruebas**, con 130 SKIPPED por
selección y cero FAIL. La suite backend completa final pasa **3658 pruebas**,
con 166 SKIPPED y cero FAIL (88 suites PASS, 11 SKIPPED). Los omitidos no
equivalen a PASS; no heredo los resultados de la fuente intermedia.

## Entrega 2 de la issue #177 (`evaluacion-v32`): criterio binario simplificado

Desde `VERSION_CONTRATO_EVALUACION = 'evaluacion-v32'`, simplifico el evaluador para eliminar contradicciones y umbrales que convertían el puntaje en decisión. Las secciones anteriores documentan el historial evolutivo hasta `evaluacion-v31` (#178).

### Contrato vigente

- **Decisión binaria por evidencia:** DeepSeek devuelve `match` booleano (`true` = `aprobada`, `false` = `rechazada`) para roles de Desarrollo, QA y Soporte IT. El campo `porcentaje` (`0..100`) se usa **exclusivamente para ordenar** ofertas; no existe umbral del 60 % para aprobar ni rechazar. Una aprobación al 25 % y un rechazo al 90 % (con o sin exclusiones en el desglose) conservan su veredicto y se ordenan por `porcentaje`.
- **Experiencia y potencial:** `reglas-exclusion.js` ya no rechaza automáticamente por `3+ años`. DeepSeek evalúa proyectos, experiencia práctica y portfolio acreditados en el perfil, priorizando el potencial de una buena oferta antes que perderla por un filtro rígido, sin inventar competencias ni ignorar exclusiones reales.
- **Reglas determinísticas activas (4):** `java`, `seniority`, `idioma` y `ubicacion_modalidad` (además de los marcadores de conflicto `Conflicto de seniority` y `Conflicto de modalidad` en `por_confirmar`).
- **Requisitos adicionales de la fuente:** `entradas-evaluacion.js` incorpora `extraerRequisitosAdicionales()` para incluir `datos_crudos.requirements` y `datos_crudos.requisitos` (sólo strings o arrays de strings, sin volcar objetos crudos; deduplica por requisito completo conservando símbolos técnicos `#`, `+`, `.`, sin descartar `C` frente a `C#`) dentro del mensaje de usuario enviado a DeepSeek.
- **Parser y normalización simplificados:**
  - `parser-respuesta-ia.js` valida JSON estricto (limpiando fences Markdown), `match` booleano real y `porcentaje` entero en `[0, 100]` (`clampPorcentaje()` acepta números o cadenas numéricas y redondea decimales finitos al entero más cercano; rechaza cadenas vacías, `null`, valores no numéricos o fuera de rango sin clamp silencioso). Se eliminó el umbral del 60 % y el motor de validación de citas textuales.
  - `servicio-evaluacion.js` usa `normalizarResultadoEvaluacion(resultado, firma, conflictos, contexto)` tanto en fresco como al leer caché:
    - no muta la entrada ni reescribe un veredicto coherente (incluyendo rechazos al 90 % sin desglose);
    - reubica ítems `deseable` (o mal etiquetados como obligatorios cuando el aviso los marca como deseables/negados en su propio segmento) desde `exclusiones` hacia `no_cumplidos`;
    - anexa conflictos locales (`Conflicto de seniority`, `Conflicto de modalidad`);
    - exige respaldo en el aviso y en el perfil antes de permitir que una exclusión obligatoria descarte `aviso_insuficiente`. Una proposición afirmativa independiente acredita la tecnología concreta usada, aunque no figure en el stack estructurado ni en el catálogo local: `"No conozco PHP y desarrollé una API en Go"` acredita Go, no PHP. No acredita `"No utilicé Go"`, una lista negada, una intención como `"Quiero aprender TypeScript"` ni vocabulario genérico como `"laboral formal"`. Si una aprobación contradice el perfil y una rama del `o` sigue sin evidencia, registra la inconsistencia sin reemplazar la decisión anterior por un rechazo automático;
    - contrasta `"PHP"` y `"Conocimientos de PHP"` del mismo modo: la cita debe aparecer en el segmento que exige PHP, no sólo mencionarlo. Sirven tanto `"Requisito excluyente: PHP"` como `"Experiencia en PHP obligatoria"`. Una mención incidental, opcional, negada, sin cita válida o con una alternativa acreditada no respalda ese veto. La cita tampoco acredita una condición nueva, como una certificación no exigida;
    - corrige incompatibilidades obligatorias acreditadas (incluyendo `PHP`/`Active Directory` ausentes con `match: true` o proyectos inventados en `cumplidos`, respetando alternativas compatibles acreditadas en stack o portfolio, comas separadoras de requisitos y `"sin experiencia previa"` en un requisito obligatorio) y convierte en fallo técnico las auto-contradicciones inequívocas.
  - La lectura de caché exige estructura válida, `match` booleano, `porcentaje` entero `[0, 100]`, `firma_criterios_evaluacion === firmaActual` (no nula ni divergente), `!pendiente` y `!aviso_insuficiente`; cualquier entrada incompatible o inconsistente se descarta y se consulta a DeepSeek.
  - Toda nueva decisión binaria válida (`aprobada` o `rechazada`, sin importar su porcentaje) guarda la marca interna `decision_binaria: true` en `explicacion_evaluacion` (el controlador la elimina antes de exponer la API).
- **Fallos técnicos y avisos insuficientes:** se mantienen separados de los rechazos y conservan el último resultado válido (`registrarErrorEvaluacion()`). Sólo los fallos técnicos entran en `reintentar-errores`.
- **Invalidación de caché y protección de históricos:**
  - El salto de versión `evaluacion-v31` → `evaluacion-v32`, igual que un cambio de perfil o modelo, invalida la caché anterior y genera una nueva firma.
  - Las filas históricas (`por_confirmar` de `evaluacion-v13` a `evaluacion-v31`, `legado` pendientes estables, `bajo_umbral` y `legado` ya decididos) no se convierten ni se reactivan automáticamente por el cambio de versión, prompt, perfil o modelo. `coincideHashHistoricoOferta()` contempla tanto el cierre actual como `NOTA_USUARIO_HISTORICA` y las huellas `v13..v31` generadas antes de incluir `requirements`/`requisitos` en el prompt, de modo que sólo se reevalúan por selección explícita, marcador `REEVALUACION_SOLICITADA` o cambio en el contenido/metadatos/requisitos efectivos del aviso.

### Correcciones de exclusiones (#186)

- Una lista explícita de opciones como `One of Java, Python and C# is required` no vuelve obligatorio Java. El veto se mantiene si todas las opciones pertenecen a su ecosistema o si el aviso exige Java aparte, incluso en `plus hands-on Java experience is mandatory` o `plus hands-on experience with Java is mandatory` después de cerrar la lista. `Plus` por sí solo no vuelve obligatorio un complemento.
- Si la respuesta usa Java como único motivo obligatorio de rechazo y cita la cláusula completa del aviso donde hay una alternativa acreditada, la evaluación se trata como inconsistente aunque también enumere deseables no cumplidos. Se reconoce el marco de la capacidad en el rótulo y en la cita, por ejemplo `experiencia práctica en Java` o `Experience in Java or C# is required`. Una cita parcial no basta. La misma protección considera una negación explícita como `Experience in Java or C# is not required` o `Experience in Java or C# is not mandatory`, si es la cláusula completa citada y Java no se exige aparte. La regla local y la validación de respuestas identifican la misma capacidad en `Java experience` y `experience in/with Java`. La identidad no sustituye una cita completa: `Java experience is not mandatory` no activa un veto local, y su cita literal contradice un rechazo fundado sólo en Java. Si el aviso combina una capacidad Java negada con una lista de alternativas, una lista completa satisfecha por otra tecnología acreditada no cuenta como una obligación Java independiente, tanto en `Experience in Java or C# is required` como en `Java or C# experience is required` o `Java experience or C# experience is required`. Una conjunción de requisitos no es una alternativa. Un fallo reconocido no se convierte en aprobación ni reemplaza una decisión previa. La misma defensa se aplica al leer la caché: si la preevaluación ya no reproduce un veto local de Java o de residencia remota, no se reutiliza la entrada con esa marca exacta. No se cambia la firma ni se reactivan ofertas históricas.
- Una etiqueta como `Remote (Europe only), full-time` o un requisito de residencia en Europa excluye por elegibilidad territorial, no por jornada ni afinidad técnica. La misma condición puede admitir Argentina en una lista que empieza con coma y termina en una disyunción explícita (`Europe, Brazil or Argentina`). Una exclusión expresa se aplica a la lista de su condición, incluso después de `only`. La regla compara el mismo territorio en `excluding Argentina`, `excluding residents of Argentina` y `but residents of Argentina are not eligible`. Los incisos de disponibilidad y las menciones incidentales de clientes no separan una exclusión territorial explícita de su condición, ni sustituyen un requisito de residencia. Este tratamiento solo afecta la lectura geográfica; el aviso completo sigue disponible para evaluar otros requisitos. Un predicado marcado sólo para otros puestos no se aplica a la vacante actual. Si el requisito explicita que corresponde al puesto actual, una alternativa ajena no lo borra: da igual que la marca de pertenencia abra o cierre la lista de destinos, incluso si después empieza otro requisito en la misma oración, como la disponibilidad horaria. Repetir u omitir la preposición de la alternativa ajena no cambia el alcance. Si un separador o un predicado nuevo distingue la rama ajena, sólo se retira esa rama y se conservan todos los destinos propios. Una coma interna de enumeración, incluso antes de la última disyunción de la lista, no separa ramas; si la alternativa ajena enumera varios destinos, se retira la lista ajena completa sin depender del orden de sus destinos. Un encabezado de otras vacantes mantiene su alcance hasta una vuelta explícita al puesto actual; si el requisito sigue a `:` o ` - ` en la misma línea, se toma como evidencia sólo su texto. No se agregan zonas ni se infiere presencialidad desde la ubicación.

### Comparación a ciegas con rúbrica prerregistrada (dobles deterministas)

La rúbrica en `backend/tests/fixtures/rubrica-entrega-2-177.js` conserva los **43 casos anteriores**: 28 originales y 15 que usan `simularDeepSeekPorMensajes()`. Estos últimos incluyen pares de Desarrollo, QA y Soporte IT con y sin evidencia práctica, el par de TypeScript con el mismo stack y un año formal que sólo cambia el portfolio acreditado por el negado, y requisitos adicionales de fuente. El doble separa los datos del aviso de las instrucciones de cierre y descarta cláusulas negadas antes de leer evidencia práctica.

Se agregan **dos casos con respuesta fija** para probar el servicio, sin cambiar el doble lector: aprobación al 25 % por TypeScript acreditado en una proposición independiente y rechazo al 90 % por PHP obligatorio con rótulo resumido y cita literal. Son **45 casos sintéticos**; no miden la precisión de DeepSeek real.

**Referencia reproducida en Ronda 2 sobre los 38 casos de `e25274e`:**

| Revisión | Total /38 | Estado /38 | Decisión /29 | Score /14 | Flujo /38 | FP | Rechazos falsos | Pendiente inesperado | Fallos técnicos |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| BASE (`511745c`) | 23 | 29 | 20 | 10 | 25 | 0 | 7 | 1 | 8 |
| Ronda 1 (`46c2bd5`) | 36 | 36 | 27 | 14 | 38 | 2 | 0 | 0 | 7 |
| Ronda 2 (`ce8c2ae`) | 38 | 38 | 29 | 14 | 38 | 0 | 0 | 0 | 7 |

*(Sobre los 28 casos originales, BASE dio 21/28 total, 13/19 decisiones, score exacto **10/14** —cuatro `20` en lugar de `82`, `86`, `78` y `74`—, 4 rechazos falsos y 1 pendiente inesperado; el contador `FN` suma ambos y devuelve 5. En los 41 casos de `914d075` auditados en Ronda 3 de Work, R2 y R3 (`1c74e2f`) obtuvieron **41/41**, y R1 **39/41** con 2 FP; el conjunto de 41 casos no discriminaba el fix de negaciones de Ronda 3. Con la rúbrica ampliada de 43 casos, el candidato de Ronda 4 obtiene **43/43** total, **43/43** estado, **34/34** decisiones, **14/14** score, **43/43** flujo IA, **0** FP, **0** FN, **0** rechazos falsos, **2/2** avisos insuficientes y **7/7** fallos técnicos.)*

*(Nota: en la prueba de control de discriminación, quitar proyectos, stack y ausencias del perfil reduce los aciertos en los 15 casos lectores de mensajes.)*

### Límite de la evidencia

Los resultados anteriores y las pruebas de backend se ejecutaron con **dobles deterministas** (sin llamadas pagas a DeepSeek). No acreditan la calidad real de las respuestas del modelo en producción ni sustituyen una validación posterior con el proveedor real cuando se autorice.

## Fiabilidad de DeepSeek y recuperación acotada (issue #193, Entrega 1)

Esta entrega refuerza la clasificación por fase real, evita reintentos dañinos o indefinidos y expone métricas agregadas sanitizadas sin cambiar el techo de `8192` tokens, los criterios laborales, el proveedor, el CV ni el contrato JSON compacto (pendiente para Entrega 2).

### Política de reintentos y recuperación por causa

| Fase / causa | Comportamiento vigente | Máx. intentos HTTP |
| --- | --- | ---: |
| `HTTP_429` (rate limit), `HTTP_500/502/503/504`, `ERROR_TRANSPORTE`, `TIMEOUT` | Backoff exponencial con jitter y respeto de `Retry-After` (acotado a 60 s en evaluación). | 4 (1 + 3 reintentos) |
| `finish_reason: 'stop'` + `JSON_INVALIDO` o `SALIDA_VACIA` (solo evaluación) | **1 único intento correctivo acotado**, sin espera extra ni reintentos en cascada, **solo si** quedan intentos dentro del tope combinado de 4 HTTP, no hubo cancelación, el `usage` (`prompt_tokens` y `completion_tokens` enteros ≥ 0) es verificable en todos los intentos previos y (en tanda acotada `#170`) la guardia verifica margen de solicitudes, tiempo y presupuesto (`tieneMargenParaIntento`). Si falta `usage` o es parcial (en modo ordinario o `#170`) o no hay margen, no se envía y queda para recuperación explícita. | 2 (máx. 4 combinado con transporte) |
| Sobre HTTP 200 malformado (`SyntaxError` en `respuesta.json()`) | Falla cerrada como `JSON_INVALIDO` sin intento correctivo. | 1 |
| `finish_reason: 'length'` (`SALIDA_TRUNCADA`), otros cierres incompletos (`SALIDA_INCOMPLETA`), `CHOICES_AUSENTES` | Falla cerrada sin reintentos con el mismo presupuesto (`8192` tokens). | 1 |
| `RESPUESTA_INVALIDA` (tipo/rango/incoherencia del parser o normalizador) | Falla cerrada sin reintentos ni reparación heurística. Se concilia también en `fallos_por_intento_por_causa`. | 1 |
| `CANCELADA` (`AbortError` en transporte o cancelación durante backoff) | Falla cerrada sin reintentos. Al cancelar durante espera de backoff en pasada ordinaria se conserva la telemetría del intento HTTP previo sin persistir `CANCELADA` en la oferta (sigue elegible en la próxima pasada) y el lote cierra como `cancelado`. Un aborto al leer el cuerpo de un `HTTP 429` se registra como `CANCELADA` y no como `HTTP_429`. | 1 (o corte en backoff) |
| `HTTP_401`, `HTTP_402`, `HTTP_403` y `HTTP_429` con cuerpo JSON de cuota agotada (`CUOTA_AGOTADA`: `insufficient_quota`, `insufficient_balance`, `quota_exceeded`) | Falla cerrada sin reintentos ni filtración del cuerpo del proveedor; detiene el lote restante (`detenerLote = true`) y en `#170` cierra la guardia con `cuota_agotada`. | 1 |
| Importación de CV (`importacionCv: true`) | Conserva 1 intento ante `stop` + `JSON_INVALIDO`/`SALIDA_VACIA` (sin correctivo). | 1 |

### Preservación de decisiones y fin del reencolamiento indefinido

- Un fallo técnico, un aviso insuficiente o un dato de perfil por confirmar no sustituye una evaluación válida previa (se conservan estado, score, motivo, firma, prioridad, fecha y seguimiento manual) ni se guarda en caché.
- La pasada ordinaria no reintenta fallos técnicos ni diagnósticos pendientes de aviso o perfil. `GET/POST /api/evaluacion/reintentar-errores` se limita a fallos técnicos recuperables; la selección explícita `{ ids }` puede volver a consultar las ofertas diagnosticadas.
- Una edición concurrente (`UPDATE` con CAS `null`) se registra como `supersedida_concurrencia` sin escribir caché; un fallo opcional de escritura en caché no revierte una decisión ya persistida.

### Agregado sanitizado por lote (`metricas_lote`)

Cada ejecución del worker informa en `progreso.metricas_lote` y `resumen.metricas_lote` (y en `evaluacion.metricas_lote` de la tanda acotada `#170`):

- Conteos de flujo: `ofertas_procesadas`, `ofertas_consultadas`, `consultas_iniciales`, `intentos_http` (diferenciados de ofertas procesadas), `cache_hits`, `excluidas_locales`, `avisos_insuficientes`, `supersedidas`, `no_procesadas`.
- Fallos separados por etapa: `fallos_iniciales_por_causa`, `fallos_por_intento_por_causa`, `fallos_finales_por_causa` y `cortes_reintento_por_causa`.
  Desde v34 `excluidas_locales` se conserva por compatibilidad y queda en cero. Un dato de perfil por confirmar no cuenta como aviso insuficiente ni fallo técnico.
- Recuperación y veredictos: `recuperados`, `recuperados_correctivo`, `decisiones_validas`, `aprobadas`, `rechazadas`.
- Observabilidad sin datos privados: `latencia_total_ms` y `uso_disponible` (`tokens_entrada`, `tokens_salida`, `tokens_razonamiento`, `intentos_con_uso`, `intentos_sin_uso`). Una ausencia de `usage` se contabiliza en `intentos_sin_uso` y **no** equivale a costo cero.

**Límites de la primera entrega:** toda la evidencia es **simulada con dobles sintéticos** (sin llamadas reales a DeepSeek, scraping ni escrituras en producción). No acredita la eficacia del intento correctivo sobre `stop + JSON_INVALIDO` en producción.

## Contrato compacto de DeepSeek (#196, `evaluacion-v33`, registro histórico)

Los objetos del contrato siguen vigentes; los cambios de validación y persistencia
están en [Decisión de DeepSeek con evidencia (issue #194, v34)](#decisión-de-deepseek-con-evidencia-issue-194-v34).

Mantengo DeepSeek, su modelo configurado, el razonamiento y `max_tokens=8192`.
Valido el objeto de respuesta antes de convertirlo a `match`, `porcentaje`,
`razon` y los cuatro grupos del desglose que conocen la API y la base:

```json
{"m":true,"p":25,"r":"TypeScript","o":"TypeScript obligatorio para el puesto.","c":["stack_tecnologico","TypeScript"]}
```

- `m` es la decisión booleana. `p` es un entero `0..100` que sólo ordena, sin umbrales.
- `o` es una cita literal del aviso o de sus requisitos adicionales. `r` es el fragmento decisivo dentro de esa cita (hasta 64 caracteres); el servicio lo convierte en un motivo breve, sin prosa libre ni afirmaciones adicionales del modelo.
- `c` es una tupla `[campo, cita]` del perfil efectivo confirmado, no de preferencias, políticas o instrucciones personalizadas. Las citas tienen hasta 180 caracteres. Para un rechazo por alcance del rol sin comparación con el candidato, `c` puede ser `null` sólo si la cita del cuerpo respalda un alcance incompatible según los criterios vigentes: rol no tecnológico, QA industrial o soporte exclusivamente físico. La cita debe vincular el alcance con el puesto, por ejemplo, al describir una función propia o declarar el rol y su tarea concreta; no se usa un catálogo de ocupaciones. Nombrar el puesto, el sector de la empresa o una tarea de otro equipo no basta. Si el puesto también da soporte a una aplicación o atiende consultas por chat o correo, el trabajo físico no justifica por sí solo el rechazo. Mencionar software como parte de la actividad del empleador no acredita que el puesto haga soporte digital. Esta modalidad tampoco sirve para alegar una ausencia ni un requisito obligatorio incumplido. Para citar los años confirmados, `o` debe expresar un único mínimo y la comparación tiene que ser coherente con `m`.
- `{"m":null,"r":"aviso"}` y `{"m":null,"r":"perfil"}` declaran que no hay respaldo para decidir. No llevan puntaje ni firma, no se cachean y se registran como insuficiencia sin fabricar un rechazo. Citas ausentes o fabricadas, tipos inválidos y contradicciones detectadas son fallos técnicos; no se acepta el JSON histórico como alternativa.

Las comprobaciones exigen presencia literal en cada fuente; las mayúsculas sólo
pueden diferir al comparar términos entre dos citas ya verificadas. También
protegen consistencias concretas (p. ej. ausencia explícita, requisitos negados o
deseables, alternativas acreditadas). Para una disyunción obligatoria, el rechazo
cita la cláusula completa y un fragmento del perfil que descarta cada rama o su
condición aplicable. Para aprobar, el motivo puede citar la alternativa completa
o la rama acreditada. En ambos casos, verifico por separado si el aviso exige
otra capacidad que el perfil declara no tener, aunque la obligación se exprese
como «PHP es un requisito obligatorio» o «PHP is required». No trato como
obligación un requisito deseable, negado o cubierto por otra rama, ni deduzco
ausencias a partir del silencio. Valido la descripción, `requirements` y
`requisitos` como fuentes separadas: un encabezado «Deseables» sólo afecta su
propia fuente, y una cita no puede unir campos. Un punto interno, como el de
`Node.js`, no divide un requisito de lista: la comprobación conserva el nombre
completo sin confundirlo con `Node` ni con una cláusula siguiente. Un predicado
obligatorio compartido, como «PHP y Docker son obligatorios» o «Se requieren PHP y Docker»,
respalda un rechazo si el perfil confirma la ausencia de PHP. Reconozco tanto
`Experience with PHP is required` como `PHP experience is required`, también
con nombres como `Node.js`. Una alternativa satisfecha o una negación no acredita
un rechazo. Contrasto la capacidad acreditada en el perfil aunque el motivo copie
toda la conjunción. Si la cita también dice «PHP deseable», «No se requiere PHP»
o `No prior PHP experience is required`, no respalda ese rechazo. El `No` inicial
sólo niega la capacidad a la que se refiere: `No experience with Docker is required`
no anula una obligación explícita de PHP. Tampoco la anula una sección «Deseables»
que sólo liste Docker. Tampoco conservo una aprobación v33 si su cita sólo se
respalda en una cláusula que niega el requisito, incluso cuando la cita sólo
nombra la tecnología. Ubico la cita literal dentro de su fuente tanto al evaluar
como al releer la caché: una afirmación de redacción similar fuera de la cita no
le da respaldo. Ante una entrada de caché contradictoria, consulto de nuevo sin
fabricar un veredicto. El encabezado del campo de origen sigue vigente al
recortar «Python» de `Deseables:\nPython`; un requisito de otra cláusula o
campo no vuelve obligatorio ese recorte. Una afirmación en
`limitaciones_explicitas` no acredita una carencia. En una lista como
«PHP, Docker, and Git are mandatory» o «Son obligatorios PHP, Docker y Git»,
el predicado alcanza a los tres elementos. En «Se requiere (PHP o TypeScript) y
Docker» o «Se requiere Python o Ruby, más Docker», acreditar una rama satisface
la alternativa, pero no acredita Docker. Separo las condiciones con predicado
opcional o negado propio antes de interpretar la coordinación: en «PHP y Git
son obligatorios, Docker es deseable», la coma no vuelve opcionales PHP ni Git,
y citar la frase completa no vuelve obligatorio Docker.

Una carencia explícita, tanto en la lista del perfil como en
`perfil_profesional` o `limitaciones_explicitas`, sólo respalda un rechazo si la
cita corresponde a esta vacante. Valido el tramo de cada aparición de la cita:
«Se requiere Python para otro equipo» no respalda un rechazo por falta de
Python, aunque otro campo exija Python para esta vacante. «PHP es obligatorio para
un puesto en otro equipo» también es un requisito ajeno.
Tampoco invalido una aprobación por una obligación de otro equipo. En cambio,
en «PHP es obligatorio para colaborar con otros equipos», los equipos son
beneficiarios de la colaboración: PHP sigue siendo un requisito del puesto.
«PHP es obligatorio para otros equipos y para este puesto» también corresponde a
la vacante, en ambos órdenes: los dos son destinatarios directos de la misma
obligación. «Y también para este puesto» hace explícita esa suma. Si dice «solo
para otros equipos y para este puesto», «solo» limita la lista completa; «solo
para otro equipo» sigue siendo ajeno. Una alternativa, condición opcional,
negación o mención en otra acción no acredita ese alcance. La coordinación no levanta un encabezado «Otro
equipo»: ese bloque se mantiene hasta que otro encabezado identifica explícitamente
esta vacante.
Aplico la misma lectura a aprobaciones, rechazos y entradas en caché; si una
entrada no pasa la comprobación, consulto de nuevo.
El mensaje que recibe DeepSeek
conserva el orden y la deduplicación anteriores, al igual que su huella.

Una cita positiva de `perfil_profesional` puede abarcar más de una proposición.
Ubico la cita literal en el perfil confirmado y valido allí la afirmación
sobre el requisito. Un perfil que declara «Desarrollador web junior con
TypeScript, Node.js y Angular» no necesita empezar con «Soy»: cada tecnología
enumerada puede respaldar su requisito. Una intención o la competencia de otras
personas («Tengo colegas con experiencia en TypeScript», «Tengo un grupo de
especialistas en TypeScript») no acredita práctica propia. Una cita completa
como «Implementé una interfaz en TypeScript para un
cliente que usa Angular» respalda TypeScript, pero no Angular: compruebo que la
ocurrencia de la tecnología esté en la parte de la cita atribuible al perfil.
Una fecha («En 2024» o «Durante 2024») no cambia esa atribución. Si el recorte
sólo cita una intención, una negación o un uso ajeno, una afirmación fuera de él
no lo vuelve válido. La prosa de práctica o de rol con experiencia declarada
puede acreditar una rama de «PHP o TypeScript» aunque el motivo cite ambas, si
la cita contiene la alternativa.
Para la experiencia, comparo un único mínimo literal con el valor confirmado,
incluso si el predicado viene al final («2 years of experience in QA are required»).
Si el mínimo exige experiencia con una tecnología reconocida, los años generales
sólo respaldan la aprobación si el perfil confirma una duración suficiente de
práctica propia con esa tecnología en la misma proposición («Trabajé con React
durante tres años en proyectos internos»). Una coma antes de un complemento de
proyecto ya reconocido no cambia la evidencia («Tengo tres años de experiencia
con React, en proyectos internos»). Una viñeta al inicio del renglón no cambia
quién declara la práctica. Distingo «trabajé» de «trabajó» antes
de normalizar la cita. Para «React y TypeScript» compruebo el nombre completo de
cada capacidad. Una duración puede respaldar ambas si la misma proposición
declara práctica propia con las dos, tanto en «Tengo tres años de experiencia con
React y TypeScript» como en «Trabajé con React y TypeScript durante tres años».
Aplico la misma lectura a «I have three years of experience with React and
TypeScript» y «I worked with React and TypeScript for three years»: la lista
conjuntiva conserva las identidades completas, independientemente del orden.
Si el aviso ofrece «React o TypeScript» como alternativa explícita, alcanza una
rama respaldada. No traslado los años de soporte a React, no deduzco
duración de fechas ni sumo períodos que podrían
solaparse. Un mínimo genérico de QA conserva la comparación con los años
confirmados. «Nunca usé React en producción» no demuestra ausencia total: puede
coexistir con experiencia suficiente en proyectos internos. Si no puedo
respaldar el mínimo, dejo la oferta pendiente en vez de convertir la falta de
datos en un rechazo.
Aplico las mismas comprobaciones al reutilizar caché v33.
La validación reconoce vínculos textuales y contradicciones explícitas; no
clasifica profesiones ni resuelve referencias ambiguas entre frases. Una tarea
propia del rol puede expresarse con un verbo («para liquidar impuestos») o con
un sustantivo de acción («para la liquidación de impuestos»). En ambos casos,
una tarea digital propia del puesto, como mantener aplicaciones, instalar o
configurar software o atender consultas por chat, impide respaldar un rechazo
sólo por alcance físico. Usar el software de la empresa como herramienta para
reparar equipos no es lo mismo que mantener o dar soporte a ese software. El
rótulo «Soporte IT» tampoco acredita por sí solo un alcance digital ni uno
físico: para respaldar un rechazo por alcance físico, la cita debe vincular el
puesto con reparación de equipos y el aviso no debe describir funciones propias
de software o atención digital, incluso si las declara aparte («También
instalará aplicaciones para usuarios») o bajo «Funciones:» o
«Responsabilidades:» («configurar aplicaciones para usuarios»). El encabezado
genérico conserva el ámbito de su sección. Si la cláusula atribuye las tareas a
otro equipo, la coma o la conjunción no cambian su sujeto. Un sujeto propio
explícito («el puesto mantendrá aplicaciones») atribuye esa tarea al puesto sin
cambiar el alcance de los demás bloques de la sección. Una declaración nominal
como «Soporte IT: reparación de impresoras y sustitución de
componentes» puede acreditar alcance físico; no atribuyo al puesto tareas
negadas ni funciones encabezadas para otro rol. Si la cita
no acredita que el alcance corresponde al puesto, no se emite un veredicto
nuevo. El reconocimiento del plural «Se requieren» en el formato compacto no
cambia el tratamiento histórico de Java antes de consultar a la IA.

La versión nueva genera firma y clave de caché nuevas. La evaluación individual
no publica caché porque no escribe ofertas. En lote confirmo primero la
actualización de la fila; un conflicto concurrente o una cancelación no publica
un resultado nuevo en caché. No borro claves ni filas históricas, ni reencolo
pendientes históricos intactos por un cambio de versión. El desglose de un
pendiente nuevo usa la huella de cola de v32; la firma y la clave de caché de una
decisión nueva siguen siendo v33. Mantengo mensajes y parser históricos para
reconstruir huellas y leer su representación. No hay migración; revertir el
código no requiere modificar las filas existentes.

### Comparación sintética reproducible

`backend/tests/servicios/contrato-compacto-deepseek.test.js` fija tres etiquetas
antes de cambiar el contrato: aprobación al 25%, rechazo al 90% e insuficiencia.
El doble HTTP responde a cada contrato con contenido equivalente para esas
etiquetas. Se cuentan bytes UTF-8 del JSON de las tres respuestas y se estima el
orden de magnitud con `ceil(bytes / 4)` sobre el agregado:

| Respuestas sintéticas | Bytes | Tokens estimados |
| --- | ---: | ---: |
| v32 | 1053 | 264 |
| v33 | 266 | 67 |

Son 787 bytes menos (74,7%) en estos ejemplos. La estimación no aplica un
tokenizador de DeepSeek ni mide razonamiento, entrada, facturación, fiabilidad o
calidad del modelo en producción. No hubo llamadas reales a proveedores. #194
y Jev siguen fuera de este alcance.

## Diagnóstico y reparación de `RESPUESTA_INVALIDA` tras `stop` (issue #204, `evaluacion-v35`)

### Qué falló y qué se reprodujo

El 01/01/2027 una tanda ordinaria en producción (`evaluacion-v34`, `deepseek-flash`, `max_tokens=8192`) procesó 208 IDs únicos: 0 aprobadas, 6 rechazadas válidas, 191 errores `RESPUESTA_INVALIDA` con `finish_reason=stop` y 11 diagnósticos sin decisión (6 perfil por confirmar, 5 aviso insuficiente). El cliente aceptó las salidas finales como objeto JSON, pero el backend las descartó sin registrar qué regla falló primero.

Con dobles deterministas se reprodujeron estas divergencias concretas:

1. **Observabilidad nula del contrato:** `leerContratoCompacto()` y `validarVeredictoCompacto()` devolvían `null` sin distinguir si el rechazo ocurrió por forma, motivo, cita de oferta, cita de perfil, alcance/semántica o normalización final. Además, el conteo de claves duplicadas contaba claves de objetos anidados como duplicados de nivel raíz.
2. **Alcance del rol demasiado rígido (ES/EN):** el par sintético `{"m":false,"p":0,"r":"Camarero","o":"Necesitamos un Camarero para servir mesas.","c":null}` era descartado mientras la misma frase con «Buscamos» se aceptaba, y faltaban equivalentes ingleses inequívocos (`We need a Waiter to serve tables.`, `We are looking for...`, `This position is for...`, `We need IT Support to repair computers.`).
3. **Mínimos de experiencia con calificativos y separación general/específica:** faltaba admitir calificativos como `professional` (`At least 3 years of professional experience.`) y `profesional`/`laboral`, no se bloqueaban explícitamente años preferidos/ideales (`Idealmente al menos 3 años`, `preferred`, `is a plus`) ni sujetos narrativos (`Our company has 5+ years...`) o de otro rol (`for other roles`), y `faltaRespaldoDeExperienciaCompacta` no detectaba un mínimo técnico cuando llevaba el calificativo `professional` (aceptando años generales en lugar de duración propia en React).
4. **Alineación del prompt compacto:** `INSTRUCCIONES_CONTRATO_COMPACTO` mostraba sólo un ejemplo de aprobación y no dejaba explícitos ejemplos de rechazo por ausencia/política, restricción de una sola fuente para `o`, las exactamente dos claves de `{"m":null,"r":"aviso"|"perfil"}`, ni la distinción entre años preferidos/excluyentes o experiencia general/específica.

### Qué cambió en `evaluacion-v35`

- **Taxonomía cerrada de primera causa (`contrato-compacto.js`):**
  - Exporta `CATEGORIAS_RECHAZO_CONTRATO` (`forma`, `motivo`, `cita_oferta`, `cita_perfil`, `alcance_semantica`, `normalizacion_coherencia`), `FASES_RECHAZO_CONTRATO` (`lectura_contrato`, `validacion_evidencia`, `alcance_semantica`, `normalizacion_final`) y `REGLAS_RECHAZO_CONTRATO`.
  - Agrega `diagnosticarContratoCompacto()` y `diagnosticarVeredictoCompacto()`, conservando `leerContratoCompacto()` y `validarVeredictoCompacto()` compatibles (`valor` o `null`).
  - Corrige el conteo de claves duplicadas usando `contarClavesNivelRaiz()`, que recorre tokens JSON respetando strings y escapes y cuenta sólo claves a profundidad 1.
  - Conserva `RESPUESTA_INVALIDA` como código público. Los logs `[Evaluación] Fallo técnico de IA` incorporan `version_contrato`, `correlacion_id` (16 hex), `correlacion_lote` (en lote), `fase_rechazo`, `categoria_rechazo` y `regla_rechazo`, sin registrar prompts, citas, respuestas crudas, datos de perfil, secretos ni texto libre.
- **Métricas separadas por lote (`servicio-evaluacion.js`):** `metricas_lote` agrega `correlacion_lote`, `version_contrato`, `reintentos_http`, `intentos_correctivos`, `perfiles_por_confirmar`, `rechazos_contrato_por_categoria` y `rechazos_contrato_por_regla`, manteniendo un desenlace por oferta y la contabilidad HTTP separada.
- **Alcance ES/EN y experiencia (`servicio-evaluacion.js` y `contrato-compacto.js`):**
  - Amplía formulaciones equivalentes de declaración de rol en español (`necesitamos`, `se necesita`, `estamos buscando`, `solicitamos`, etc.) e inglés (`we need`, `we are looking for`, `this position is for`, etc.) preservando contracontroles contra desarrolladores que crean software para ese rol, verbos genéricos (`trabajar`, `work`, `join`), menciones incidentales y tareas digitales coexistentes.
  - Admite calificadores de experiencia en inglés (`professional`, `relevant`, `commercial`, `work`, `hands-on`, `practical`, `proven`, `prior`) y español (`profesional`, `laboral`, `formal`, `previa`, `relevante`, `comprobable`, `práctica`) tanto en `evidenciaPerfil` como en `faltaRespaldoDeExperienciaCompacta`. Rechaza explícitamente años preferidos/ideales, negados, narrativos de empresa/equipo/mentor y de otros roles.
- **Prompt compacto alineado (`entradas-evaluacion.js`):** agrega ejemplos mínimos de rechazo por ausencia, rechazo por política/alcance y diagnóstico de dos claves, sin tocar perfil efectivo, preferencias del usuario, modelo (`deepseek-flash`), razonamiento bajo ni `max_tokens=8192`.
- **Correcciones de Codex Ronda 1 (PR #206, mismo `evaluacion-v35`):**
  - Alcance EN: se consume el espacio y el artículo opcional en `DECLARACION_DE_ROL_INGLES_COMPACTA` y se recorta `alcance`/`rol`/`tarea` para no omitir las protecciones ancladas de roles tecnológicos o `IT Support`.
  - Sujeto narrativo de experiencia: se vincula a prefijos/sufijos adyacentes al mínimo (`empresa/company/team/mentor` poseyendo la experiencia o `de trayectoria/historia`), evitando invalidar requisitos válidos que mencionan `by our company` o `to join our team`.
  - Separación de deseables/preferidos: `PATRON_PREFERIDO_ADICIONAL` (`preferido`, `bonus`, `se valora`, etc.) se incorpora a `MARCA_NO_OBLIGATORIA_COMPACTA` y `separarHermanoOpcionalCompacto` para que un preferido coordinado no anule una obligación incompatible anterior (p. ej. `PHP es obligatorio y TypeScript es preferido.`).
  - Decimales y rangos en mínimos de años: `PATRON_MINIMOS_EXPERIENCIA` reconoce decimales completos (`2.5`, `2,5`) e impide comenzar dentro de un número o rango (`2-5`).
- **Correcciones de Codex Ronda 2 (PR #206, mismo `evaluacion-v35`):**
  - Alcance de opcionalidad/negación en experiencia: `extraerPredicadoExperiencia()` aísla la cláusula/predicado del mínimo de años para que un deseable coordinado independiente (`At least 3 years of experience is required and React is preferred.`) no invalide un rechazo respaldado.
  - Especialidades de desarrollo en alcance: `ROL_TECNOLOGICO_COMPACTO` reconoce roles con calificadores antepuestos (`frontend developer`, `web developer`, `backend engineer`, `full stack developer`, etc.) manteniendo fuera a `QA industrial`, roles no tecnológicos y `IT Support` físico.
- **Correcciones de Codex Ronda 3 (PR #206, mismo `evaluacion-v35`):**
  - Tareas coordinadas en inglés para soporte IT: `respaldaAlcanceCompacto()`, `hayFuncionesDigitalesPropias()` y los patrones de soporte IT separan tareas con `and` y formas verbales/negaciones en inglés (`not`, `without`, `other team`, `duties`, `responsibilities`), evitando excluir soporte IT que incluye mantenimiento o soporte de software.
  - Roles comerciales vs desarrollo: `ROL_TECNOLOGICO_COMPACTO` se ancla al inicio admitiendo únicamente modificadores tecnológicos/seniority (`MODIFICADOR_ROL_TECH`) y excluye `desarrollador(a) de negocios`, para aceptar rechazos válidos por alcance como `business developer`.
- **Correcciones de Codex Ronda 4 (PR #206, mismo `evaluacion-v35`):**
  - Límite izquierdo del predicado de experiencia: `extraerPredicadoExperiencia()` separa coordinaciones previas independientes (`React is preferred and at least 3 years of experience is required.`) antes de comprobar opcionalidad/negación.
  - Adición afirmativa tras negación en soporte IT: `hayFuncionesDigitalesPropias()` y `respaldaAlcanceCompacto()` mantienen la negación acotada a su coordinación y retoman la evaluación ante adiciones afirmativas explícitas (`y además`, `y también`, `and also`).
- **Correcciones de Codex Ronda 5 (PR #206, mismo `evaluacion-v35`):**
  - Encabezados de funciones en inglés: `respaldaAlcanceCompacto()` ahora también restablece `seccionAjena = false` con el grupo inglés de `ENCABEZADO_FUNCIONES_COMPACTA` (admitiendo `of`/`for`), y `CAMBIO_SUJETO_SOPORTE` contempla `and` y `also`.
  - Nivel en títulos de soporte IT: `ROL_SOPORTE_IT_COMPACTO` admite modificadores de nivel (`MODIFICADOR_NIVEL_SOPORTE`, como `junior` o `entry level`) antes de `IT Support`/`Soporte IT` para conservar la protección ante tareas digitales o ambiguas.
- **Correcciones de Work Ronda 1 (`PR-AUDIT-V1`, mismo `evaluacion-v35`):**
  - **W1-F1 (años explícitamente no excluyentes):** `diagnosticarEvidenciaPerfil()` amplía negaciones/preferencias ES/EN y agrega la comprobación copulativa estructural (`PREDICADO_COPULATIVO_EXP` / `OBLIGACION_COPULATIVA_EXP`) para descartar predicados no obligatorios (`is not a requirement`, `would be advantageous`, `is appreciated`), manteniendo mínimos autónomos y obligaciones explícitas.
  - **W1-F2 (roles compatibles y listas en soporte IT):** `ROL_TECNOLOGICO_COMPACTO` antepone `MODIFICADOR_ROL_TECH` (incluyendo `manual`) a variantes de QA, `quality assurance`, `sdet`, `ingeniero` y `tester` (conservando la exclusión de `qa industrial` y `desarrollador(a) de negocios`); `respaldaAlcanceCompacto()` y `hayFuncionesDigitalesPropias()` separan listas con comas y conjunciones, recortan `to ` inicial y contemplan tickets/incidentes de software/app.
  - **W1-F3 (cláusula deseable independiente):** `extraerPredicadoExperiencia()` separa predicados independientes a la derecha sin límite de dos palabras, incluye formas verbales/deseables (`would be`, `we prefer`) y protege complementos preposicionales compuestos sin predicado propio (`in React Native and Node.js is preferred`).
  - **W1-F4 (correctivo bloqueado antes de HTTP):** `fetchConTimeoutYRetry()` recibe `esCorrectivo` y marca `intentoCorrectivoUsado = true` recién al iniciar el HTTP tras aprobar la reserva; si la guardia corta antes del envío, se registra únicamente en `corteReintento` / `cortes_reintento_por_causa`.
  - **W1-F5 (correlación opaca sin vínculo al ID ni texto libre):** en rechazos de contrato `RESPUESTA_INVALIDA`, el evento técnico omite `oferta_id` y mantiene `correlacion_id`/`correlacion_lote`, y el log de progreso por oferta reemplaza ID y título literal por `correlacionLote` e índice ordinal.
- **Correcciones de Work Ronda 2 (`PR-AUDIT-V1 · Ronda 2`, mismo `evaluacion-v35`):**
  - **W2-F1 (recomendaciones y cláusulas relativas):** `PATRON_PREFERIDO_EXPERIENCIA` incorpora recomendaciones/sugerencias ES/EN (`We recommend`, `Recomendamos`, `suggest`, `advise`), y `extraerPredicadoExperiencia()` evita separar cláusulas relativas (`which`, `that`, `que`, `cual`) que modifican al mismo mínimo.
  - **W2-F2 (coordinación adversativa en soporte IT):** `hayFuncionesDigitalesPropias()` y `respaldaAlcanceCompacto()` ahora separan también `but`/`pero`, manteniendo `but not` como negación y detectando `but also maintain applications`.
  - **W2-F3 (obligaciones copulativas adicionales):** `OBLIGACION_COPULATIVA_EXP` reconoce `a requirement`, `needed` y `necesarios`/`necesarias` en forma afirmativa sin volver a admitir sus variantes negadas.
  - **W2-F4 (`tester` físico con modificador de nivel):** `ROL_TECNOLOGICO_COMPACTO` exige al menos una especialidad tecnológica/QA (`MODIFICADOR_ESPECIALIDAD_TECH`) antes de `engineer`/`tester`, evitando proteger puestos físicos como `Junior Tester` o `Senior Tester`.
- **Correcciones de Work Ronda 3 (`PR-AUDIT-V1 · Ronda 3`, mismo `evaluacion-v35`):**
  - **W3-F1 (tareas inequívocas de software en roles con título ambiguo):** `TAREA_DIGITAL_COMPACTA` reconoce tareas ES/EN de pruebas de software/QA (`execute software test cases`, `ejecutar casos de prueba de software`) e implementación de APIs/sistemas (`implement backend APIs`, `implementar APIs backend`), manteniendo intactos los rechazos de alcance físico (`Junior Tester to inspect brake pads`).
  - **W3-F2 (concesiva con sujeto propio vs sobre el mínimo):** `extraerPredicadoExperiencia()` separa relativas (`RELATIVA_MODIFICADORA_EXP`, siempre unidas al mínimo) de concesivas (`CONCESIVA_MODIFICADORA_EXP`, unidas sólo cuando remiten al mínimo como `although it is not required` o `aunque no es obligatorio`), permitiendo separar preferencias con sujeto independiente (`although React is preferred`, `aunque React es deseable`).
  - **W3-F3 (recomendación previa con objeto propio):** `MARCADOR_PREDICADO_INDEPENDIENTE_EXP` incluye recomendaciones/sugerencias ES/EN para recortar `We recommend React, and...` / `Recomendamos React y...` sin debilitar el descarte de `We recommend at least 3 years...` / `Recomendamos al menos 3 años...`.
- **Correcciones de Work Ronda 4 (`PR-AUDIT-V1 · Ronda 4`, mismo `evaluacion-v35`):**
  - **W4-F1 (recomendación/preferencia compartida sin obligación propia):** `extraerPredicadoExperiencia()` ahora evalúa primero el predicado derecho y sólo recorta un verbo transitivo de preferencia/recomendación (`We recommend`, `Recomendamos`, `We prefer`) a la izquierda cuando el mínimo de años tiene obligación propia (`is required`, `son obligatorios`).
  - **W4-F2 (`manual tests` sobre objetos físicos):** `TAREA_DIGITAL_COMPACTA` exige contexto de software/app para `manual test(s)` (`manual software tests`, `manual tests on a web app`), preservando el rechazo de alcance físico para `run manual tests on brake pads`.
  - **Exclusión industrial de `Quality Assurance` (`discussion_r5115380367`):** `ROL_TECNOLOGICO_COMPACTO` aplica `(?! industrial\b)` a `quality assurance`, manteniendo `Quality Assurance industrial` fuera de la protección tecnológica.
- **Correcciones de Work Ronda 5 (`PR-AUDIT-V1 · Ronda 5`, mismo `evaluacion-v35`):**
  - **W5-F1 (obligación previa al mínimo específico + deseable posterior):** `extraerPredicadoExperiencia()` conserva `izquierdaDirecta` (sin cruzar coordinadores previos) al decidir el corte derecho y la obligación propia (`It is required to have at least 3 years...`, `Es obligatorio contar con al menos 3 años...`), preservando el rechazo de recomendaciones compartidas sin obligación propia.
  - **Extremo superior de rangos de experiencia (`discussion_r5115466009`):** `diagnosticarEvidenciaPerfil()` descarta con `cita_perfil_experiencia_invalida` capturas precedidas por `PREFIJO_RANGO_EXPERIENCIA` (`2–5`, `2 a 5`, `2 to 5`, `entre 2 y 5`, `between 2 and 5`).
- **Versionado y compatibilidad (`identidad-evaluacion.js` y `servicio-evaluacion.js`):** promueve `VERSION_CONTRATO_EVALUACION` a `evaluacion-v35`, conserva `VERSION_EVIDENCIA_HISTORICA = 'evaluacion-v34'` y `VERSION_COMPACTA_HISTORICA = 'evaluacion-v33'` y protege históricos `v13..v34` para no reencolarlos automáticamente ni reutilizar cachés incompatibles. Mantiene el único intento correctivo para `stop + JSON_INVALIDO/SALIDA_VACIA` y no agrega reintentos por semántica.

### Qué falta demostrar y límite retrospectivo

- **No es posible atribuir retrospectivamente cada uno de los 191 fallos reales del 01/01/2027:** los registros de producción bajo `evaluacion-v34` sólo guardaron `RESPUESTA_INVALIDA`, `finish_reason=stop`, modelo y `max_tokens`, sin persistir la primera regla fallida ni respuestas crudas. Tampoco está demostrado que todos compartan causa ni que estas dos correcciones eliminen los 191 casos.
- **Evidencia local:** todas las verificaciones de #204 son sintéticas (dobles HTTP, persistencia y caché; sin BD real, red de proveedores ni credenciales productivas).
- **Próximo paso separado (#205):** sólo un piloto acotado en producción, con autorización expresa del propietario para destino y costo, podrá medir con `evaluacion-v35` la distribución real de `rechazos_contrato_por_categoria` y `rechazos_contrato_por_regla`.

