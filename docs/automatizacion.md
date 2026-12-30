# Automatización — Busca Empleos

## Snapshot de búsquedas y cron (issue #13)

Reservo el ciclo antes de leer preferencias para impedir aceptaciones simultáneas.
Resuelvo la configuración antes de invocar la primera fuente y fijo una única lista
con las fuentes habilitadas por el registro. El ciclo manual acepta los mismos
overrides que un individual, sin guardarlos. Una lectura
fallida devuelve 503 antes del 202 y libera la reserva; términos globales vacíos,
tipos/aliases/límites inválidos devuelven 400 sin invocar ninguna fuente, incluidas
las de filtros fijos. Después de la preparación, conservo extracción/evaluación
asincrónicas, pasos, contadores y errores parciales.

Distingo una consulta incompatible con una fuente habilitada de un error global.
Por ejemplo, `['secretario médico']` es utilizable para LinkedIn, pero no tiene
una categoría compatible en Remotive. Omisión sólo para las fuentes incompatibles:
snapshot con `motivoOmision` y
advertencia, paso `omitida` con `motivo` y cero extraídas, resultado final con
`omisiones: [{ plataforma, motivo }]` separado de errores. El progreso contabiliza
el paso omitido como terminal, no como éxito del proveedor. No sustituyo términos,
no escribo preferencias ni uso falta de credenciales como incompatibilidad.

El 202 y el polling `/api/automatizacion/progreso` incluyen `datos.configuracion`;
el estado final la conserva en `datos.ultimoResultado.configuracion`. Es el snapshot
usado, no una nueva lectura de preferencias al consultar estado. La previsualización
técnica sigue mostrando las preferencias actuales y el motivo de indisponibilidad
de las fuentes deshabilitadas; puede diferir de un ciclo ya ejecutado.

Cada callback cron llama el mismo ciclo y vuelve a leer preferencias actuales,
sin reutilizar términos de una ejecución anterior. En `src/index.js` verifico una sola
vez la decisión persistida del cron e intento conciliar el historial antes de aceptar
HTTP. Sólo marco como interrumpidas las ejecuciones pendientes y acoto el historial
si obtengo `OPERACION_SCRAPING`; hago ambas consultas con el cliente que mantiene
el bloqueo. Si otra instancia lo tiene, no modifico el historial en ese arranque,
pero leo y valido la configuración persistida. Dejo la conciliación pendiente en
memoria y la retomo cuando un ciclo manual o programado adquiere ese mismo bloqueo,
antes de registrar su propia fila. No agrego reintentos periódicos ni otra tarea.
Si la conciliación falla, conservo el pendiente y libero el bloqueo sin registrar
ni iniciar el ciclo, sin publicar un cierre y sin enviar correo. Sin decisión, o
con decisión inactiva, no programo nada; sólo restauro una activación explícita válida,
sin ejecutar búsquedas vencidas. `programarCron` conserva default `0 20 * * 2` y zona
`America/Argentina/Buenos_Aires`. Las pruebas usan node-cron simulado, nunca cron real.

## Qué es y cómo funciona

El servicio de automatización ejecuta un ciclo completo de scraping + evaluación periódicamente usando `node-cron`. Es como una alarma programada: "cada martes a las 20:00 (ART), ejecutá el ciclo completo". Al finalizar, envía un resumen por email si las variables SMTP están configuradas (soft-disable si faltan).

**Librería:** `node-cron` (implementa sintaxis cron de Linux).
**Archivo principal:** `backend/src/servicios/servicio-automatizacion.js`.
**Controlador:** `backend/src/controladores/controlador-automatizacion.js`.

## node-cron vs setInterval

| Aspecto | node-cron | setInterval |
|---------|----------|-------------|
| Sintaxis | Expresiones cron (`0 20 * * 2`) | Milisegundos (`172800000`) |
| Referencia | Horas exactas del reloj | Tiempo relativo desde inicio |
| Ante reinicio | Sigue programado a las horas correctas | Pierde la cuenta, recalcula desde cero |
| Expresividad | "Lunes a viernes a las 8am" | Solo "cada X milisegundos" |

## Sintaxis cron

```
┌───────────── minuto (0-59)
│ ┌───────────── hora (0-23)
│ │ ┌───────────── día del mes (1-31)
│ │ │ ┌───────────── mes (1-12)
│ │ │ │ ┌───────────── día de la semana (0-7, 0 y 7 = domingo)
│ │ │ │ │
* * * * *
```

**Expresión por defecto:** `0 20 * * 2` → "Al minuto 0, hora 20 (8 PM), cualquier día del mes, cualquier mes, martes (día 2)". Timezone: `America/Argentina/Buenos_Aires`.

## Estado del servicio (singleton)

Un único objeto en memoria que mantiene el estado del cron:

```javascript
{
    cronActivo: null,       // Referencia al cron task (o null si no hay)
    expresionCron: null,    // Expresión cron actual (ej: "0 20 * * 2")
    ultimaEjecucion: null,  // ISO string de cuándo se ejecutó por última vez
    ultimoResultado: null   // Objeto con el resultado del último ciclo
}
```

Este estado es consultable desde la API (`GET /api/automatizacion/estado`) y lo usa el frontend para mostrar si el cron está activo.

## Ciclo completo (`ejecutarCicloCompleto`)

Es el "corazón" de la automatización. Se ejecuta cada vez que el cron dispara, o manualmente desde la API.

**Fuentes del ciclo:** La lista preparada a partir de `config/plataformas.js`
determina las filas de configuración y progreso, los pesos, las fuentes que se
procesan y las que aparecen en el resumen. Si una fuente está deshabilitada al
preparar el ciclo, no aparece en esas filas ni se invoca. Si se habilita después,
entra en el siguiente ciclo. Los scrapers se vinculan por ID en `SCRAPERS`.

```
 1. Para cada fuente del ciclo:
    ├─ Consulta incompatible → registrar motivo y omisión sin invocar el scraper
    ├─ Verificar que siga habilitada al despachar → invocar SCRAPERS[id]
    ├─ Conservar el resultado real: error, timeout, parcial, cero ofertas, etc.
    ├─ Filtrar idioma y persistir por fuente con ingreso #19
    └─ Conservar resultados útiles y seguir con la siguiente fuente

 2. Sumar sólo conteos confirmados de ingreso, sin guardar el lote dos veces

 3. Evaluar ofertas pendientes con DeepSeek
    ├─ Éxito → resumen de aprobadas/rechazadas
    └─ Error → loguear

 4. Confirmar el cierre en el historial y liberar el bloqueo de scraping

 5. Publicar el resultado en memoria y, si el cierre se confirmó, enviar el email
    └─ El envío no bloquea el ciclo (soft-disable si SMTP no está configurado)
```

### Finalización con resultados parciales

Si la evaluación falla o se cancela, el ciclo retorna `exito: false` sin descartar
las ofertas guardadas ni los conteos que el evaluador pudo confirmar. Distingo
`estadoEvaluacion: 'cancelada'` de `'error'` sin renombrar el estado global de las
filas. Los pendientes informados por el evaluador no son rechazos laborales.

El scraping informa `estadoScraping` y `fuentes[]`: una mezcla de fuentes correctas
y fallidas es `parcial`. Si una fuente rechaza fuera del manejo habitual, registro
un error interno sin atribuirlo al proveedor ni asegurar en qué etapa falló.
Conservo las filas y conteos confirmados de las otras fuentes, continúo con las
siguientes y no reintento el guardado de la que falló. Sus conteos no confirmados
y los totales afectados quedan en `null`, no en cero. El correo los indica como
«sin confirmar» y no anuncia «Sin errores».

Si un adaptador lanza una excepción antes de entregar su resultado (por ejemplo,
un timeout sin acuse), las consultas, peticiones y ofertas crudas quedan en
`null`. No equivalen a una respuesta confirmada con cero ofertas. Si el adaptador
entrega un lote con `totalCrudos: null`, conservo ese dato: sólo uso el tamaño del
lote como respaldo si no informa el contador. Cuando no se recibe ningún lote,
las ofertas recibidas localmente y las altas de ese intento son cero. Si falla
el ejecutor completo antes de devolver un resultado, el
historial durable conserva `estado: 'error'` y `motivoFinalizacion: 'interrupcion'`.

### Plataformas actuales (definidas en `config/plataformas.js`)

| Plataforma | id | Activa | Scraper |
|---|---|---|---|
| LinkedIn | `linkedin` | Sí | `ejecutarScrapingLinkedin` |
| Computrabajo | `computrabajo` | Sí | `ejecutarScrapingComputrabajo` |
| Indeed | `indeed` | Sí | `ejecutarScrapingIndeed` |
| Bumeran | `bumeran` | Sí | `ejecutarScrapingBumeran` |
| Glassdoor | `glassdoor` | Sí | `ejecutarScrapingGlassdoor` |
| GetOnBrd | `getonbrd` | Condicional: flag y evidencia válida | `ejecutarScrapingGetonbrd` |
| Jooble | `jooble` | No | — (desactivado temporalmente: sin cobertura verificada para Argentina) |
| Remotive | `remotive` | Sí | `ejecutarScrapingRemotive` |
| RemoteOK | `remoteok` | Sí | `ejecutarScrapingRemoteOK` |
| Adzuna | `adzuna` | Sí | `ejecutarScrapingAdzuna` (puede retornar `{deshabilitado:true}`) |
| Google Jobs | `google_jobs` | No | — (no se invoca) |
| InfoJobs | `infojobs` | No | — (no se invoca) |

Para activar/desactivar una plataforma, solo hay que cambiar `activa: true/false` en `config/plataformas.js`. El ciclo se adapta automáticamente sin tocar `servicio-automatizacion.js`.

### Diseño resiliente

- Cada plataforma activa se ejecuta en un `try/catch` independiente dentro de un loop.
- Si una plataforma falla, el ciclo sigue con la siguiente.
- Si no hay fuentes habilitadas, el estado de scraping es `omitida`, sin filas
  de fuentes ni de configuración. Se mantienen los pasos de guardado y evaluación
  global, y el progreso cierra en 100 % si se confirma el historial.
- Adzuna puede retornar `{ deshabilitado: true }` si faltan credenciales → conservo compatibilidad y registro `sin_credenciales`, nunca `sin_resultados`.
- Si una plataforma activa no tiene función en `SCRAPERS`, se reporta error de configuración y se continúa.
- Si la evaluación falla, el scraping ya se guardó.
- Si el email falla, el ciclo se completa igual (soft-disable).
- **Un error parcial nunca tira abajo todo el ciclo.**

### Resultado del ciclo

```javascript
{
    exito: true,
    scraping: {
        // Una clave por cada fuente habilitada al preparar el ciclo.
        linkedin: 20,              // Ofertas extraídas de LinkedIn
        computrabajo: 15,          // Ofertas extraídas de Computrabajo
        indeed: 12,                // Ofertas extraídas de Indeed
        bumeran: 8,                // Ofertas extraídas de Bumeran
        glassdoor: 11,             // Ofertas extraídas de Glassdoor
        remotive: 7,               // Ofertas extraídas de Remotive
        remoteok: 4,               // Ofertas extraídas de RemoteOK
        adzuna: 6,                 // Ofertas extraídas de Adzuna
        totalExtraidas: 83,        // Total extraído
        guardadas: 55,             // Nuevas (sin duplicadas)
        descartadasPorIdioma: 3   // Descartadas por estar en inglés
    },
    evaluacion: {
        total: 25,
        aprobadas: 10,
        rechazadas: 15,
        errores: 0
    },
    fechaEjecucion: "2026-06-16T20:00:00.000Z",  // ISO de inicio del ciclo
    duracionSegundos: 120,                          // Duración en segundos
    errores: []                                     // Mensajes de error de pasos fallidos
}
```

## Funciones del servicio

### `ejecutarCicloCompleto()`

Ejecuta el ciclo completo descrito arriba. Retorna el objeto resumen.

> **Nota:** Cuando el cron dispara el ciclo, `ejecutarCicloCompleto()` se ejecuta con `await` y su resultado se persiste en el estado del servicio. Cuando el POST `/api/automatizacion/ejecutar` lo dispara manualmente, se ejecuta sin `await` (fire-and-forget) para no bloquear la respuesta HTTP, y el frontend debe consultar `GET /api/automatizacion/progreso` para seguir el progreso.

### `cicloEnProgreso()`

Retorna `true` si hay un ciclo de automatización ejecutándose actualmente (para evitar concurrencia). La usan tanto el cron como el endpoint POST `/ejecutar` como guard de solapamiento.

### `obtenerProgreso()`

El frontend usa `GET /api/automatizacion/progreso` para mostrar los pasos de
scraping y guardado con un avance ponderado. En la etapa de IA, la barra y el texto
muestran el avance real del lote: «Evaluación IA · 8 de 40 ofertas procesadas (20 %)». El lote puede
incluir pendientes previas al ciclo. El desglose cuenta los resultados de los
intentos del lote, no las ofertas que muestra el tablero: distingue decisiones,
fallos técnicos, avisos insuficientes e intentos descartados por cambios
concurrentes. Las ofertas sin procesar no incluyen intentos ya contabilizados.
Mientras el ciclo verificado espera el bloqueo o confirma el total, muestra
«Preparando evaluación…» sin porcentaje. Un total confirmado de cero indica que
no hay pendientes. Al terminar, el modal distingue el estado del ciclo del estado
particular de la evaluación (incluida su cancelación).

El `cicloId` del 202 identifica la reserva. El polling sólo usa el snapshot de IA
de ese ciclo, copiado mientras el worker tiene el bloqueo. Queda en memoria hasta
la siguiente reserva y permite recuperar un ciclo activo al recargar contra el
mismo proceso. Si el bloqueo no se adquirió, se perdió la asociación o los
contadores no coinciden con el porcentaje, el avance de IA queda indeterminado.
No se consulta el último lote global ni se fuerza un 100 % al cerrar.

### `programarCron(opciones)`

Es asincrónica: valido expresión y zona, detengo la tarea anterior, persisto la activación y
creo una tarea detenida con `cron.createTask()`. Luego hago `start()` y verifico su estado.
Uso `noOverlap: true`; el callback conserva además la reserva del ciclo existente.
Retorno un controlador con `detener()` asincrónico. Una configuración inválida devuelve 400;
un fallo de persistencia o scheduler devuelve 503 con `errorCron`, sin anunciar activación.
Si falla el scheduler intento persistir inactivo; si también falla esa escritura informo que
no pude confirmar la decisión durable. Las mutaciones y la rehidratación comparten una cola
local serializada, sin scheduler adicional.

### `obtenerEstado()`

Retorna el estado actual para la API y el frontend:

```javascript
{
    activo: true/false,
    expresionCron: "0 20 * * 2" | null,
    ultimaEjecucion: "2026-03-31T12:00:00.000Z" | null,
    ultimoResultado: { ... } | null
}
```

### `detenerCron()`

Detengo y destruyo la tarea antes de persistir `activo: false`, incluso si ya estaba inactiva.
Una escritura fallida responde 503: la tarea local queda detenida, pero no prometo que la
decisión durable se haya actualizado. `errorCron` advierte del riesgo al reiniciar.

## Flujo desde la API

| Endpoint | Función del servicio |
|----------|---------------------|
| `GET /api/automatizacion/estado` | `obtenerEstado()` |
| `POST /api/automatizacion/iniciar` | `programarCron({ expresionCron })` |
| `POST /api/automatizacion/detener` | `detenerCron()` (idempotente; persiste inactivo) |
| `GET /api/automatizacion/historial` | Últimas 20 ejecuciones durables |
| `POST /api/automatizacion/ejecutar` | `ejecutarCicloCompleto()` disparado en background sin `await` (fire-and-forget) |
| `GET /api/automatizacion/progreso` | Consulta el progreso del ciclo activo (pasos, porcentaje, estados) |
| `POST /api/automatizacion/tanda-acotada` | Ejecuta una tanda acotada Computrabajo + IA (#170) con topes duros en servidor (`202`/`409`/`400`/`503`) |
| `GET /api/automatizacion/tanda-acotada` | Consulta progreso y conciliación final de la tanda acotada (sin rate limit) |

### Ejecución asíncrona del POST /ejecutar

El endpoint `POST /api/automatizacion/ejecutar` ya no espera a que el ciclo termine. En su lugar:

1. `prepararCiclo()` reserva el ciclo antes de leer preferencias. Si otro ya
   está reservado, responde `409 Conflict` con la identidad de esa reserva.
2. Si la preparación falla, conserva un snapshot inactivo con error, sin iniciar
   scraping ni anunciar finalización. Si falla la conciliación pendiente del historial,
   responde `503` con `No pude conciliar el historial pendiente; no inicié el ciclo.`
3. Si la preparación termina, responde `202 Accepted` y ejecuta el ciclo en background.

Tras un 409, el cliente sólo retoma el seguimiento si el GET devuelve ese mismo
`cicloId` todavía activo; no sigue un ciclo nuevo en su lugar.

Esto evita timeouts de infraestructura (Railway, proxies) cuando el ciclo total supera los 30 segundos. El frontend debe consultar `GET /api/automatizacion/progreso` mediante polling para saber cuándo termina el ciclo.

### Tanda acotada Computrabajo + IA (#170)

Para medir una tanda real pequeña sobre Argentina sin disparar el ciclo global, Apify, cron ni reprocesar históricos:

1. Desde el panel de control del dashboard autenticado, pulsar **«Tanda Computrabajo (≤5)»** (o invocar `POST /api/automatizacion/tanda-acotada` con `{}` o `{ "termino": "..." }`). Al iniciar, la UI limpia cualquier resumen anterior y, si fallan 5 lecturas consecutivas del polling o se recibe `409`, detiene el bucle, bloquea iniciar otra tanda mientras haya conciliación pendiente y ofrece únicamente reconsulta manual `GET` asociada a esa ejecución (descartando lecturas tardías de ejecuciones anteriores y sin repetir `POST`).
2. El backend congela en modo solo lectura las preferencias y el modelo DeepSeek con tarifa conocida, verifica que `computrabajo` esté activo en el registry, valida `DEEPSEEK_API_KEY` y adquiere los advisory locks (`OPERACION_SCRAPING` + `EVALUACION_OFERTAS`). Si falta algún control o hay otro proceso activo, corta antes de realizar salidas.
3. Ejecuta una extracción acotada en **Computrabajo Argentina** por HTTP directo sin Apify (**1 término** utilizable, **página 1**, hasta **11 peticiones HTTP** (incluido el listado y sus saltos) y **10 detalles**, validando protocolo HTTPS y allowlist `www.computrabajo.com.ar`/`ar.computrabajo.com` tanto en cada destino inicial como en saltos `redirect: 'manual'` descontados del presupuesto). Ante cualquier señal de corte de acceso o cuota del proveedor (`401`/`403`/`429`) en listado o detalle, frena nuevos lotes, concilia lo en curso y cierra antes de guardar ni invocar DeepSeek (`corte_proveedor_*`). Ante errores parciales no bloqueantes (p. ej. `503` en un detalle con ofertas útiles restantes), conserva los resultados útiles pero comunica el cierre como `parcial` (nunca «completada») tanto en el estado/toast como en el resumen accesible. Con extracción válida, inserta **hasta 5 ofertas nuevas** con `INSERT ... WHERE NOT EXISTS ... ON CONFLICT DO NOTHING RETURNING *`, revalidando el plazo antes de `connect()`/`BEGIN`/`INSERT` (descontando esperas) y con `statement_timeout` transaccional en BD (15 s individuales acotados al plazo global de **10 minutos**), sin tocar filas históricas. Ante el primer error, timeout o escritura incierta durante el guardado, corta en modo fail-stop sin completar el cupo de 5, retiene la exclusión hasta confirmar el término de la consulta en BD, reconcilia en el balance final cualquier alta o duplicado confirmado tarde (reservando `pendientesConciliar` sólo para resultados no verificados) y cierra con **0 llamadas a DeepSeek** distinguiendo `timeout_escritura` de `tiempo_agotado`.
4. Con guardado íntegro, registra obligatoriamente el lote (`loteId`) y evalúa **solo los IDs insertados en esa misma corrida** bajo un tope previo de **5 solicitudes HTTP a DeepSeek** (incluidos reintentos; no sigue redirecciones). El máximo combinado es **16 solicitudes HTTP**. La reserva local se controla antes de cada intento y no supera **USD 0,25**; no garantiza el monto facturado por DeepSeek. Si se exige un tope duro de facturación, el piloto queda bloqueado hasta acreditarlo del lado del proveedor. Si el proveedor responde con un modelo distinto (`modelo_divergente`), el resultado se descarta antes de firmar/persistir/cachear, deja la oferta pendiente con error técnico, conserva la reserva y marca el consumo estimado como desconocido (`null`); también corta los envíos ante consumo superior a la reserva, una entrega incierta (incluidos HTTP 500, 502 y 504) o una respuesta exitosa sin uso verificable. Un rechazo temporal explícito HTTP 503 puede reintentarse dentro de los topes; cada intento conserva su reserva. Cancelar la evaluación aborta la solicitud en vuelo y los backoffs, y descarta respuestas tardías; no revierte una escritura ya iniciada.
5. A los **600 segundos** monotónicos se corta el trabajo nuevo. Si una escritura ya está en curso, el panel muestra **«Esperando confirmación de guardado»**, mantiene bloqueadas nuevas tandas y cierra después de conciliar. No es una garantía de cierre a los 600 segundos. Una cancelación aceptada antes del corte conserva su motivo. El resumen advierte si no se confirmó el cierre persistente del lote, tanto si no pudo intentarse dentro del plazo como si la base no devolvió la fila de cierre. Se conservan los resultados ya confirmados.
6. Al finalizar, el panel mantiene diferidos los resultados laborales (aprobadas, rechazadas, por confirmar, IDs y refresco del tablero) y emite un aviso operativo sin decisiones para permitir descargar y etiquetar a ciegas primero. Antes de emitir `POST /api/automatizacion/tanda-acotada`, el navegador reserva el control con un Web Lock del mismo origen y guarda una marca compartida mínima de inicio incierto con un `solicitudId` opaco. Si no puede usar el bloqueo o guardar la marca, no envía el `POST`. Todas las pestañas del mismo origen ocultan el tablero (incluidos conteos y selección), descartan lecturas anteriores e impiden otro inicio. Solo la pestaña que controla esa marca puede conciliar, descargar la captura o revelar; si se cierra o se recarga, otra pestaña puede recuperar el control de la marca pendiente sin repetir `POST`. Si el servidor rechaza la preparación de forma inequívoca (`400`, `401`, `403`, `429`, `409` sin `tandaId` o `503` con `exito: false` y `tandaIniciada: false`), restaura el estado previo y retoma las lecturas interrumpidas; si se pierde la respuesta `202` (corte de red o `5xx` ambiguo) o se recarga/sale y vuelve, concilia por `GET /api/automatizacion/tanda-acotada` exigiendo coincidencia exacta de `solicitudId` sin repetir `POST` ni atribuir una tanda anterior o posterior. Al pulsar **«Revelar resultados y actualizar tablero»**, libera la marca ciega, vuelve a verificar la disponibilidad mediante `GET /api/evaluacion/progreso` si se interrumpió una consulta manual, muestra el balance cerrado completo (recibidas, duplicadas omitidas, altas confirmadas con IDs, detenidas sin intentar, escrituras inciertas pendientes de conciliar, `loteId`, `procesadas/total`, `idsProcesados` vs `idsEvaluados`, aprobadas, rechazadas, por confirmar, errores técnicos, pendientes por corte/cancelación/error, intentos HTTP y costo — mostrando `desconocido` si algún intento no trajo `usage` o tuvo modelo divergente en vez de `USD 0`) y reinicia la sincronización del dashboard en todas las pestañas desde el primer bloque sin reutilizar cursores anteriores al corte. Si se cancela manualmente esa lectura después de revelar, solo **«Reanudar»** conserva el cursor, los bloques y los conteos confirmados en esa pestaña, sin compartirlos con otras. Una actualización independiente (por ejemplo, al entrar a la selección para reevaluar) o una nueva revelación inicia otra lectura desde el primer bloque. Las ofertas que no se llegaron a evaluar quedan pendientes por corte, cancelación o error, separadas de las que sí registran un fallo técnico. Ninguna de esas categorías se contabiliza como rechazo laboral.
7. **Captura ciega temporal para #171:** durante la tanda, la guardia previa al envío conserva en memoria (sólo para esa tanda y sus ≤5 intentos reales, sin logs, sin BD y fuera del polling común) el texto exacto enviado a DeepSeek, su fecha, huella del payload y versión/huella de las instrucciones del sistema, sin headers ni predicciones. Mientras la tanda corre, `GET /api/automatizacion/tanda-acotada/captura-ciega` responde `409 TANDA_EN_CURSO`; una vez cerrada, se descarga a demanda (solo propietario, `Cache-Control: no-store`) o desde el botón **«Descargar captura ciega (.json)»** antes de revelar resultados. El panel valida identidad de tanda, cierre definitivo, rango `1..esperados` de cada intento y correspondencia exacta `intento ↔ oferta` contra el resumen cerrado (bloqueando contradicciones sin crear archivo, distinguiendo comprobante vacío de `0 envíos`, faltantes parciales válidos y `404` por reinicio como `no capturado`, e informando «descarga iniciada» hasta verificar el archivo). Los reintentos HTTP se contabilizan aparte de `cantidadOfertasUnicas`.

## Manejo de errores en el cron

Cuando el cron dispara `ejecutarCicloCompleto()`:
- Si hay un error **esperado** (API caída, etc.), queda atrapado dentro del ciclo (diseño resiliente).
- Si hay un error **fatal** inesperado, se atrapa en el callback del cron con un try/catch que lo loguea sin matar la tarea. El cron sigue programado para la siguiente ejecución.

## Resultado compartido e historial (issue #20)

Uso `servicio-resultados-fuente.js` en individuales, ciclo y cron. Cada fuente informa
`estado`, `estadoScraping`, consultas efectivamente ejecutadas, errores, peticiones
(`null` cuando no se conocen), contadores #16 y #19, y duración. `duracionScrapingMs`
mide extracción; `duracionMs` incluye ingreso. No invento costo ni atribuyo aprobadas IA:
`evaluacion` sigue siendo global y puede incluir pendientes anteriores.
`duplicadas` conserva su semántica legacy (incluye actualizadas/reapariciones); no se
suma a esas categorías. `duplicadasDescartadas` corresponde al filtrado intra-scraping.

Inicio una fila `ejecutando` antes del scraping. Si falla ese registro, no consulto
proveedores y reporto `errorHistorial` en el estado del ciclo y `error` en progreso.
Mientras espero la confirmación del cierre o la liberación del bloqueo, la reserva
local sigue activa: no publico el nuevo resultado terminal ni llego al 100 %.
Si el unlock de PostgreSQL falla, descarto el cliente en vez de devolverlo al pool
para reutilizarlo; no reintento el unlock. PostgreSQL libera ese bloqueo de sesión
cuando se cierra la conexión.

Sólo una actualización terminal confirmada permite publicar 100 % y enviar el
correo; 100 % indica cierre, no éxito de scraping o evaluación. Si no se confirma
la actualización, el progreso queda inactivo con error y sin 100 %, no envío correo
y conservo el resultado de trabajo en memoria con `historial.guardado: false`.
Una fila que aún figura `ejecutando` tiene el cierre pendiente de confirmación; no
prueba que siga habiendo trabajo activo. Al conciliar el historial bajo el bloqueo
marco esas filas `interrumpida`; una actualización tardía no puede sobrescribirlas.

Guardo sólo una lista permitida: estados, contadores, consultas acotadas y códigos
de error; no ofertas, credenciales, snapshots ni mensajes del proveedor. El historial
compacto no conserva resultados intermedios de un ciclo interrumpido ni permite
recuperar por fuente lo ya escrito, reconstruir el detalle global de pendientes
ni asociar el ciclo con un lote específico de IA. No reclasifico filas históricas.
Retengo hasta 20 ejecuciones finalizadas más las que aún figuran en curso; la API
lista las 20 más recientes. Si falla la poda después de confirmar el cierre, registro
un aviso: pueden quedar más filas hasta la siguiente poda, sin invalidar el cierre.

## Notificación por email post-ciclo

Tras confirmar el cierre durable de un ciclo automático o manual y liberar su bloqueo,
el servicio envía un resumen a `EMAIL_NOTIFICACION_DESTINO`. El envío es **no bloqueante**:
si falla, se registra el error sin invalidar el cierre.

### Configuración SMTP

| Variable | Descripción | Obligatoria |
|----------|------------|-------------|
| `SMTP_HOST` | Servidor SMTP (ej: `smtp.gmail.com`) | Sí |
| `SMTP_PORT` | Puerto SMTP (465 para SSL, 587 para STARTTLS) | No (default: 587) |
| `SMTP_USER` | Usuario SMTP | Sí |
| `SMTP_PASS` | Contraseña de aplicación SMTP | Sí |
| `SMTP_FROM` | Email remitente (default: `SMTP_USER`) | No |
| `EMAIL_NOTIFICACION_DESTINO` | Email destino del resumen | Sí |

Si falta alguna variable obligatoria, el servicio se deshabilita silenciosamente (soft-disable): loguea un aviso con las variables faltantes y no crashea la aplicación.

### Contenido del email

El email incluye:
- **Fecha y duración** del ciclo (timezone Argentina).
- **Extracción por plataforma**: cantidad de ofertas traídas por cada plataforma con resultados.
- **Totales**: extraídas, guardadas (nuevas), descartadas por idioma.
- **Evaluación IA**: total evaluadas, aprobadas, rechazadas, errores (si hubo evaluación).
- **Errores**: lista de errores del ciclo (si los hubo).

El email se envía en formato HTML con fallback a texto plano. Los datos dinámicos se escapan para prevenir markup roto.

### Servicio

- **Archivo:** `backend/src/servicios/servicio-notificacion-email.js`
- **Dependencia:** `nodemailer`
- **Funciones:** `obtenerConfigEmail()`, `armarResumenEmail()`, `enviarResumenCiclo()`

## Documentos relacionados

- [Arquitectura](arquitectura.md) — Vista general del flujo del sistema.
- [Scraping](scraping.md) — Pasos 1-12 del ciclo completo.
- [Evaluación IA](evaluacion-ia.md) — Paso 14 del ciclo completo.
- [API REST](api-rest.md) — Endpoints de automatización.
- [Frontend](frontend.md) — Cómo el dashboard controla el cron.

## GetOnBrd con habilitación efectiva

Agrego GetOnBrd al mapa `SCRAPERS`, sin otro recorrido ni segunda invocación. El ciclo manual
y un cron explícitamente activo usan el mismo registry, resolver de preferencias, ingreso
#19/#20 e historial. GetOnBrd sólo entra en el ciclo si `GETONBRD_ENABLED=true`
y la evidencia conservada es válida al preparar la lista. Si deja de estar habilitada
antes del despacho, la guarda conserva la fila del ciclo con
`fuentes[].estado: 'deshabilitada'`, motivo y cero peticiones, sin invocar el scraper.
El paso omitido informa ese mismo motivo de disponibilidad, no una consulta incompatible.
Un parcial conserva ofertas válidas y el checkpoint.

La habilitación de fuente **no crea ni activa cron** ni modifica su configuración persistida.
Para rollback apago `GETONBRD_ENABLED` y reinicio. Conservo historial y ofertas. Ver
[límites, evidencia y estados](scraping.md#getonbrd--api-pública-con-habilitación-controlada).
Las pruebas de orquestación usan HTTP/modelos/evaluación simulados; no activan programaciones
ni consumen DeepSeek real.
