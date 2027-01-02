# Frontend — Busca Empleos

## Índice operativo — issue #213

Sobre la base de la Mesa de revisión (#182), el Dashboard adopta el diseño aprobado **Índice operativo**:

- **Marca común:** `| BUSCO_TRABAJO` con Inter variable peso `780`, desplazamiento óptico de `-3 px` en los fragmentos de texto y el maletín original (`24 × 24 px`, `translateY(-3px)`) a la derecha con filtro SVG `#marca-maletin-refuerzo`, tanto en el lateral de escritorio como en la cabecera compacta (`≤1220 px`).
- **Cabecera `OFERTAS_DISPONIBLES`:** mantiene filete izquierdo de `6 px`, controles `Sincronizado`, **Filtros** (colapsable únicamente con historial completo y **Revisar fallos**) y **Más operaciones** (automatización programada). Divide **Estado de evaluación** (`2.2fr`) y **Operaciones** (`1fr`).
- **Filtros permanentes de evaluación:** los predicados de #180 se muestran siempre visibles en cinco botones (`Todas` a ancho completo sobre `Aprobadas`, `Rechazadas`, `Sin evaluar` y `Con fallo técnico` de igual ancho; 2×2 con contenedor `≤610 px` y 1 columna `≤307 px`). Cada botón usa un único color semántico para icono, texto, cifra y borde sobre fondo neutro, sin estrellas ni hover que pinte. **Total general** permanece separado del ámbito y no se suman contadores solapados.
- **Tres operaciones principales:** **Extraer ofertas** (selector multifuente sin evaluación: 1 fuente reutiliza `/api/scraping/:slug`, 2+ usan `POST /api/automatizacion/ejecutar` con `{ fuentes, incluirEvaluacion: false }`), **Evaluar pendientes** (confirmación global sin selector de fuentes) y **Realizar ciclo completo** (selector multifuente + evaluación global vigente). Abrir diálogos, cambiar selección o cancelar genera cero `POST`. **Tanda Computrabajo** y **Ejecutar todo** dejan de ser acciones principales de la Mesa.
- **Barra unificada, selección y responsive:** la barra `.mesa-seleccion` integra resultados/seleccionadas, acciones de selección filtrada (con avisos de exclusiones de #209) y el botón **Reevaluar** (que pasa a **Nueva revisión** cuando hay selección activa, restableciendo contexto). Desde `991 px` rige la tabla R3 (`48 px`, remanente, `96 px`, `15%`, `90 px`, `142 px`, `clamp(169px,12.25vw,180px)`, `152 px` / `124 px` hasta `1320 px`); entre `769` y `990 px` rige la lista R6; hasta `768 px` inclusive rigen **Fichas R7** (dos columnas iguales en `768 px`, una por debajo de `768 px` y Match debajo del título en `≤359 px`).
- **Estilos acotados:** tokens claros/oscuros de Índice operativo en `frontend/src/estilos-indice-operativo.css`, acotados a `html:has(app-dashboard .dashboard--mesa)` y `.indice-dialogo` para no alterar `/preferencias`, `/cv` ni `/login`. En modo mesa, la atribución de Adzuna permite `min-width: 0; max-width: 100%` para ajustarse a la columna de `96 px`.

## Mesa de revisión — issue #182

Dashboard, Preferencias y Mi CV comparten el mismo lateral, con sus tres destinos
y el cierre de sesión. El cambio de tema permanece en la barra superior y se
conserva al navegar y recargar. En escritorio, la barra identifica la sección
activa. El enlace actual se distingue con fondo sólido `--primary` (negro en
claro, blanco en oscuro) y `aria-current`. El acceso usa la composición
**Pliegue R4** con el panel de acceso de **Cubierta R3**: pantalla borde a
borde sin cabecera ni pie, panel izquierdo negro `#101111` con corte diagonal,
trama horizontal, maletín grande inclinado y `BUSCO_TRABAJO` abajo a la
izquierda; panel derecho con «Acceso privado», botón de tema, «Iniciar sesión»,
Google como acción principal, divisoria de 1 px y demostración contorneada, sin
montar el lateral. Hasta 680 px pasa a una columna con franja superior de marca. **Filtros**,
**Operaciones** y el estado de sincronización están dentro del Dashboard. La
marca de la esquina superior izquierda conserva el logo, el separador y
**BUSCO_TRABAJO** con la tipografía original de `master`. Los bordes
estructurales del lateral y la barra superior miden 2 px. El indicador **Diagnósticos** y sus avisos quedan al pie de la
barra lateral. Abro el detalle sólo bajo demanda para consultar el estado, la
configuración o el historial de búsquedas, o entrar en **Revisar fallos**.

**Quitar aviso** descarta sólo el aviso visible del pie. Si hay otro fallo activo,
se muestra a continuación y el foco vuelve a **Diagnósticos**. No se borra el
historial ni se ejecutan búsquedas o reevaluaciones. El navegador recuerda por
separado el aviso quitado del ciclo y el de una búsqueda individual cuando el
resultado trae un ID de historial guardado, incluso al recargar. Una nueva
ejecución puede mostrar su propio aviso. Los errores de lectura, configuración y
automatización se comprueban nuevamente al recargar.
Los cuatro filtros de evaluación conservan sus iconos semánticos y la selección
también se subraya. Escape cierra los filtros desde su área y devuelve el foco
al botón que los abrió.

Sobre el listado, **Extraer ofertas** abre el selector de fuentes y **Evaluar
pendientes** inicia la evaluación global con los controles del panel original.
No requiere abrir el lateral ni seleccionar ofertas. **Reevaluar** es una acción
separada: exige elegir y confirmar IDs. **Revisar fallos** abre esa selección
con el filtro de últimos intentos fallidos; no inicia un reintento automático.
Hasta 1220 px el mismo lateral se abre con Menú en las tres páginas; hasta 990 px
la consulta muestra la lista en lugar de la tabla. Los dos cortes mantienen una
sola consulta y un solo panel operativo. Si al cerrar el detalle el disparador
sigue montado pero quedó oculto por el corte, el foco vuelve al buscador. La
consulta se conserva al cambiar de superficie y la selección se rehace sobre
la nueva página, igual que antes.

Las operaciones se abren a demanda, sin desmontar su componente. Los avisos
críticos y el progreso siguen visibles. La evaluación muestra el avance en la
página, incluso al cerrar Operaciones. Solicitar la cancelación no confirma
el cierre: hay que esperar el estado final del lote. Si el foco sigue en el
avance cuando desaparece, vuelve a una acción visible y habilitada. Si ya está
en otro control, no se mueve. Durante la extracción
individual, el ciclo completo y la tanda acotada, el diálogo nativo de progreso
conserva el foco y deja el fondo inactivo. Escape no cancela estos procesos.
En la tanda acotada, **Revelar resultados** queda deshabilitado hasta que el
seguimiento confirma que la tanda ya no está en curso.
Al finalizar, el foco vuelve al acceso visible. Si una oferta sale del ámbito al cambiar su
postulación desde la ficha móvil, el foco pasa al botón de detalle de la oferta
vecina o, si no queda otra oferta, al buscador. La selección se limita a la página visible
y la confirmación muestra sólo los IDs elegidos. El rediseño no cambia las reglas
que separan decisión laboral, último intento y compatibilidad.

La dirección C mantiene la barra superior de 64 px, los separadores de 2 px y
el nombre accesible «Mesa de revisión». A 1440 px, `OFERTAS_DISPONIBLES` pasa
de 40 px a Inter 30,24 px con una barra de 6 px en lugar de 8. Las acciones
de cabecera pasan de monoespaciada a Inter: Extraer ofertas con contorno,
Evaluar pendientes en negativo y Operaciones y Filtros en segundo plano.
Los ámbitos sustituyen el recuadro por una línea activa de 3 px. Los cuatro
filtros ocupan una fila de 44 px a 760 px y dos filas de dos a 390 y 320 px.
La tabla y la lista usan cabecera negra con texto blanco en ambos temas.
Las decisiones conservan icono y borde semántico, con texto Inter de 11 px
y 5 px de separación. La tabla pasa de 2 a 8 px de relleno vertical por celda:
la primera oferta de la muestra ocupa 72 px, sin fijar la altura del contenido.
La prueba a 1440 × 900 separa el reflujo con título de 540 px de la composición
normal: comprueba siete filas completas y el acceso a la novena por desplazamiento
en vez de exigir que las nueve entren simultáneamente.
**Ver original** conserva su icono, borde de botón,
enlace accesible y `text-decoration: none`; en tabla de escritorio usa la
presentación compacta de `master` (sólo icono + nombre accesible, ocultando
`.pi-file` de **Detalle** únicamente a `≤1320 px`) y en cards móviles/ficha
muestra el rótulo visible sin subrayado. El maletín queda a la izquierda de
`| BUSCO_TRABAJO` en el lateral, en la barra compacta y en el acceso. Se
reutilizan los favicons y fuentes existentes.

En **Preferencias**, Línea conserva las siete pestañas de PrimeNG en una banda.
Hasta 760 px se distribuyen en tres filas: Perfil, Tecnologías y Roles; Búsqueda
e IA; Importar CV y Evaluaciones. Un subrayado identifica la pestaña activa;
el contorno indica el foco de teclado. Los avisos usan un fondo neutro y las
acciones tienen al menos 44 px de alto. Los menús montados en `body` se
identifican con `preferencias-menu` para no afectar otras vistas.

- **Tecnologías** muestra seis campos y la acción en una fila si la tabla supera
  64 rem. Con menos espacio usa rótulos y tres columnas, dos hasta 760 px y
  una hasta 355 px o si la tabla mide menos de 20 rem. El ancho útil se adapta
  al lateral y los valores largos pueden ocupar varias líneas sin reducir la fuente.
- **Roles** apila nombre y prioridad hasta 760 px. Cada campo tiene su rótulo
  asociado. Al pulsar «Prioridad», el foco pasa al selector de esa fila, cuyo nombre
  accesible incluye el rol o su número si está vacío. La última línea reserva 52 px
  para quitar el rol junto a sus alias.
- **Búsqueda** ajusta las sugerencias largas a varias líneas. Cada chip conserva
  un ícono de 16 px en un área de 44 × 44 px para quitarlo.
- **Importar CV** ajusta las respuestas, notas y acciones de revisión al ancho
  disponible. Guardar el CV base, analizar el borrador, aplicar al formulario y
  guardar preferencias siguen siendo pasos independientes.

Al entrar en Preferencias, los campos desplegables no capturan el foco ni
desplazan el formulario. No se fuerza un reinicio de scroll global. En Mi CV, el aviso de revisión
es plano y los paneles se separan con una regla superior de 2 px. Hasta 768 px
se apilan en una columna. Cada par de flechas conserva dos espacios de 44 px.
Recargar datos guardados usa relleno en edición. En la vista previa sólo
Imprimir / Guardar como PDF lleva relleno; Volver y Recargar usan contorno.
Mi CV protege su propio borrador, distinto de
Preferencias. La impresión es un estado de `/cv`: Inter, plantilla A4 en blanco
y negro, sin navegación, formularios ni avisos de edición. No se agrega una ruta
ni un generador externo de PDF.

Los archivos de Inter (`@fontsource-variable/inter@5.3.2`) y JetBrains Mono
(`@fontsource/jetbrains-mono@5.3.1`, pesos 400/700) se empaquetan desde
`frontend/src/fuentes-mesa/`, con sus licencias OFL-1.1. La interfaz reutiliza
PrimeIcons; no depende de Google Fonts para mostrar texto e iconos.

### Atribución de Adzuna

Cada anuncio de Adzuna lleva la etiqueta visible **Adzuna** en su fila, tarjeta o
ficha. En la mesa, el enlace pasa de 116 × 23 a 116 × 24 px y apunta a
[Adzuna](https://www.adzuna.co.uk), según sus
[condiciones de uso de la API](https://developer.adzuna.com/docs/terms_of_service).
El nombre comparte la tipografía monoespaciada de 11 px de las plataformas.
Una flecha decorativa sustituye la caja visible. El foco cubre todo el enlace,
dentro de su columna de 136 px en la tabla. **Ver original** mantiene un
destino independiente.

### Favicon

El maletín usa el trazado aprobado para Busco Trabajo y no reemplaza la marca
textual de la interfaz. El SVG adapta el trazo a la preferencia de color del
navegador. Los PNG de 16 y 32 px cubren ambos esquemas; el ICO conserva tamaños
de 16, 32 y 48 px para clientes que necesitan ese formato.

Angular copia `frontend/public/` al directorio del build. Las referencias de
`frontend/src/index.html` son relativas a la base de la aplicación y usan
`?v=182` para no reutilizar la entrada del icono anterior en caché. Si cambia el
recurso, actualizar esa versión en todas las referencias. No hay manifiesto PWA.

## Avisos operativos y sincronización móvil — issue #58

Agrupo avisos informativos por fuente dentro del desplegable existente, inicialmente
cerrado. Mantengo por separado los snapshots de configuración y no repito errores
de ejecución entre avisos y estado visible. Conservo eventos diferentes indicando
ciclo, búsqueda individual, ejecución y consulta. Los parciales informan resultados
aprovechables; los fallos bloqueantes permanecen como alertas fuera de los detalles.

Distingo ausencia de ciclos, ejecución en curso y resultado anterior conservado,
sin interpretar un HTTP 202 como finalización. Cuento configuración recibida y
omisiones explícitas del snapshot, sin inferir disponibilidad por habilitación.
Ante un fallo de sincronización muestro causa y reintento; si el listado alternativo
se recupera, explico la vía alternativa como estado informativo y limpio la causa
en la siguiente sincronización exitosa. Mantengo ofertas e historial ante fallos.

Conservo estilos, foco, objetivos táctiles y corrección previa del toast. Verifico
los catorce escenarios sintéticos, los cinco tamaños pedidos y muestras claro/oscuro.
Resultados, capturas ANTES/DESPUÉS y límite sin migraciones para la integración #57:
[Informe de #58](issue-58-avisos-operativos-mobile.md).

## Tabla y tarjetas responsive — issue #51

Conservo PrimeNG, la marca Busco Trabajo y los tokens editoriales existentes.
Compacto las celdas sólo dentro de TablaOfertas: título y empresa siguen legibles,
agrupo evaluación/vigencia y mantengo detección, reaparición y publicación aproximada.
A 1440/1024 px conservo todas las columnas mediante scroll horizontal interno de
PrimeNG cuando hace falta; hasta 768 px reutilizo las tarjetas de 20 ofertas.
Los textos sin espacios se ajustan sin desbordar la página.

Distingo seleccionar de abrir: el checkbox tiene un label táctil de 44 px. La
propia tarjeta sigue abriendo el detalle por clic, Enter o Espacio. En cada fila y
tarjeta, **Ver detalle** abre el modal y **Ver original** abre el aviso en otra
pestaña sin alterar el listado ni el seguimiento. El enlace usa la URL guardada
con sus parámetros y no aparece si falta la URL. Los controles anidados no
activan la tarjeta y mantener presionada una tecla tampoco vuelve a abrirla.
Los selectores siguen agregando su overlay a `body`; Escape del detalle devuelve el
foco a la tarjeta o botón de origen. Mantengo las dos barras contextuales,
confirmación explícita de reevaluación, máximo de 200 recientes y protecciones #21
para filtros, páginas, refrescos, operaciones pendientes y reintentos.

No presento porcentajes inválidos, pendientes ni marcados `REEVALUACION_SOLICITADA`
como resultados actuales. Un rechazo alto no recibe verde de aprobación; los scores
anteriores/desconocidos quedan sin ese énfasis. Ante un error distingo ausencia de
resultado nuevo de resultado anterior conservado (firma o contrato histórico fechado).
El resumen **Error técnico · ver diagnóstico** deja consultar el mensaje completo
sin que una traza extensa domine el listado; prioridad IA y postulación son independientes.

Amplío el harness Angular/HTTP existente con 56 ofertas sintéticas y registro de
cuerpos/IDs, sin Firebase ni proveedores reales. La verificación observada pasó
561 tests Angular (4 omisiones verticales heredadas), 198 E2E y build; los bytes
verificados, comparación equivalente, matriz, intentos fallidos y límites están en
[la evidencia de #51](evidencias/issue-51/README.md). No atribuyo estos resultados
al commit de preparación ni a un futuro commit de entrega.

### Corrección B-01 de la auditoría PR55

Amplío únicamente la columna desktop de postulación de 150 a 180 px para mostrar
«No postulado», «CV enviado», «En proceso» y «Descartada» completos, sin reducir
la fuente ni ocultar columnas. Las 16 mediciones a 1440/1024 px en claro/oscuro
pasan y conservan scroll interno sin overflow global. Este lote tiene Angular
561 PASS/4 SKIPPED y build PASS. Tras conservar un intento con 201 PASS/1 timeout,
Marcos autorizó una reproducción focal (1 PASS) y una suite completa (202 PASS),
sin cambiar timeout/retries/assertions. Revisión independiente focal y MCP: PASS.
Conservo la evidencia anterior y separo [reproducción, métricas y resultados B-01](evidencias/issue-51/B01/README.md),
atribuidos al árbol local derivado de `1e33df8`; el comentario de entrega informa el nuevo SHA y su CI.

## Detalle de oferta compacto — issue #50

Recupero la jerarquía editorial del modal con los tokens y controles existentes:
muestro título, empresa, ubicación, modalidad, estado real de evaluación y una sola
compatibilidad válida al comienzo del contenido desplazable. Mantengo la prioridad IA
separada de la aprobación. La barra fija contiene sólo el rótulo y **VER ORIGINAL**:
los títulos y metadatos largos recorren el mismo scroll interno que el resto del detalle,
sin recortes ni otro panel desplazable, y no empujan el footer fuera del modal.
El enlace abre otra pestaña con `noopener noreferrer` y recibe el foco inicial arriba.
Corrijo el autofocus interno y vuelvo al inicio del contenido sólo durante esa apertura;
si ya usé teclado o puntero, cancelo ese foco programado para no interrumpir la interacción.
Además, si el foco ya llegó a un control de este diálogo antes de vencer el callback
inicial de 100 ms, lo conservo sin reiniciar el scroll. La regresión sintética pausa
el reloj, enfoca **Leer descripción completa**, ejecuta ese callback y comprueba
que Enter abre el plegable, no el enlace original ni otra pestaña, sin POST/PATCH;
Escape conserva el retorno al disparador. Esta prueba verifica el fallo público de
foco, no la intercalación interna exacta de `locator.press` del incidente de CI.

Conservo `focusTrap=false`, `focusOnShow=false` y el overlay del selector en `body`.
Un manejador local de Tab/Shift+Tab consulta los controles renderizados, habilitados y
visibles y envuelve únicamente el primer y último control. No agrega listeners globales
ni interviene mientras el selector está expandido: sus teclas y Escape siguen siendo
nativos. Al cerrar restauro el foco al elemento de apertura. Las pruebas focales incluyen
los límites en ambos sentidos, Escape del selector antes del diálogo y footer/título
largo a 320 px en ambos temas. El GREEN focal pasó 9/9, el E2E completo 172/172 y
la matriz final 90/90. La verificación independiente no encontró bloqueantes técnicos;
los resultados y límites están en [la evidencia de #50](evidencias/issue-50/README.md).

Dejo visibles el motivo principal, los conteos de requisitos y las advertencias
críticas: exclusiones obligatorias incluso con score bajo, evaluación desactualizada,
fallo técnico o reevaluación fallida. No repito el porcentaje ni la advertencia de
vigencia. No presento un error técnico como rechazo ni un score anterior como vigente
para una oferta pendiente. Si falló una reevaluación con firma válida previa, explico
que conservo esa evaluación. **Ver desglose y evidencias del matching** abre un
`details` nativo, inicialmente cerrado, con todos los requisitos, explicaciones y
evidencias de oferta y perfil de #17.

El seguimiento queda accesible sin abrir plegables: estado manual, fecha, nota y
**Guardar seguimiento**, con sus mensajes y errores. No cambio guardado, validación,
rollback, borradores por oferta ni revisiones de respuestas asíncronas. Para la
descripción muestro procedencia y un extracto de hasta 260 caracteres; **Leer
descripción completa** permite consultar el texto íntegro sin un segundo scroll
interno. La edición permanece fuera del plegable y la reevaluación sigue siendo
explícita. Agrupo plataforma, nivel, salario y fechas en **Datos del aviso y fechas**.
Abrir el modal o expandir cualquiera de sus secciones no guarda datos ni llama a IA.

### Reevaluación individual — issue #154

**Reevaluar oferta** prepara la confirmación en el mismo diálogo, sin iniciar una
solicitud. Identifico la oferta y explico que se usará el perfil guardado, que la
IA puede generar cargos y que no se realiza scraping. El botón de confirmación
incluye esa información y el título como descripción accesible. Cancelar devuelve
el foco al botón; cerrar el detalle o cambiar de oferta descarta la decisión.

Al preparar y confirmar verifico el registro vigente del dashboard: ID positivo
seguro, detección dentro de los últimos 30 días y lectura confirmada, sin modo demo,
sincronización, caché como única fuente ni operaciones incompatibles. Espero
también las consultas iniciales de evaluación y ciclo del panel: un estado
desconocido no equivale a inactivo. Si la lectura pierde vigencia o cambian datos
relevantes de la oferta, hace falta confirmar de nuevo. Una edición manual no
acredita una lectura vigente.

Al confirmar vuelvo al listado y delego al `PanelControl` con `{ ids: [id] }`.
El panel distingue el envío, el fallo al iniciar y el progreso después de la
aceptación de la API (`exito && en_curso`). No cambio ni guardo localmente el
resultado anterior al enviar; la evaluación se actualiza con las lecturas
habituales. Un envío pendiente, incluso el de **Evaluar pendientes**, bloquea
otro inicio aunque llegue un estado anterior que indique una interrupción.

Si una solicitud con IDs recibe un conflicto (HTTP 409), **Consultar estado de
evaluación** tiene que confirmar que el proceso está inactivo. No recarga las
ofertas ni activa un seguimiento para la solicitud rechazada.

Si pierdo el cierre de una evaluación en seguimiento por reiterados HTTP 429,
confirmar la inactividad no alcanza: inicio una nueva lectura de ofertas por
la vía habitual del dashboard. Hasta confirmar esa lectura completa (o su vía
alternativa), conservo el listado visible: ni la respuesta de una carga anterior
ni los bloques parciales pueden quitar IDs de la selección. Para conciliar
acumulo las filas HTTP de esa lectura en memoria, sin limpiar, escribir ni leer
el snapshot de sincronización en IndexedDB. Si cancelo o falla sin recuperar
una lista válida, el reintento empieza sin cursor. Sólo guardo en el caché del
dashboard el resultado completo y validado. Esa lectura vuelve a evaluar la
disponibilidad del detalle y conserva en ambas tablas los IDs que siguen
elegibles, pero exige una nueva confirmación. Ninguna consulta vuelve a enviar
un POST ni reinicia el seguimiento.

Si no se pudo leer el estado inicial de evaluación o de ciclo, uso **Consultar
estado de evaluación** o **Consultar estado del ciclo** según corresponda. Cada
consulta manual usa el mismo GET, sin recargar la página ni agregar reintentos
automáticos. Mientras una lectura siga pendiente o fallida, no se puede confirmar
una selección ni una reevaluación individual. Si la consulta inicial recuperada
encuentra un proceso activo, se retoma su seguimiento, sin iniciar uno nuevo.

## Elegibilidad pendiente en el detalle — issue #80

Distingo confirmación laboral de reevaluación y fallo técnico sin agregar estados.
Cuando el estado es `pendiente`, no hay error ni vigencia `anterior` y la razón
empieza con el texto contractual `Pendiente de confirmación:`, muestro
**Elegibilidad pendiente de confirmación**. Presento esa razón sin llamarla
«evaluación anterior» y conservo el desglose **Por confirmar**, también sin
porcentaje o sin descripción. La afinidad pendiente sigue oculta como match
aprobado; no cambio porcentajes, diseño ni acciones.

El marcador `REEVALUACION_SOLICITADA`, la vigencia anterior y los errores técnicos
conservan prioridad y sus avisos previos. Abrir o desplegar evidencias no ejecuta
servicios. La focal Angular reproduce dos fallos de rótulos y pasa luego sus 18
pruebas; las tres suites de detalle pasan 40. El intento inicial del harness
Playwright no arrancó por dependencia ausente (exit 127); posteriormente el padre
verificó 7 PASS en navegador, incluidos los dos escenarios nuevos y cinco controles.
Mantengo ese fallo inicial como evidencia histórica, no como prueba ejecutada.

Para la corrección B1 del comentario 6563865508, el servicio usa contrato v8 y
reubica obligaciones no acreditadas en **Por confirmar**, retirando cumplimientos
y exclusiones falsos antes de persistir; no agrego campos ni modifico componentes.
Repito los dos escenarios `@issue80` y cinco controles: **7 PASS**. Cada escenario
guarda `elegibilidad-confirmacion.png` o `elegibilidad-sin-descripcion.png` mediante
`testInfo.outputPath`, bajo `.codegraph/issue80-audit-visual/` en la ejecución local.
El padre informa que inspeccionó ambas imágenes: banner de elegibilidad y razón
actual visibles, etiqueta pendiente, sin aviso histórico/rechazo/error técnico;
la afinidad aparece sólo en la razón y no como match definitivo. Esa inspección
puntual no sustituye la auditoría externa ni certifica otros tamaños/temas.
El harness aislado muestra nombres de iconos Material por una limitación previa
de su fuente; no cambio tipografía ni diseño para ocultarla.

Los contadores del lote describen procesamiento: `evaluadas` cuenta resultados
válidos persistidos y `pendientes = total - evaluadas` cuenta trabajo sin resultado
válido, no elegibilidad laboral. Una oferta puede permanecer pendiente de
confirmación aunque el lote tenga progreso 100% y pendientes 0; consulto el estado
y desglose de la oferta para esa incertidumbre. El mismo contrato conserva los
contadores al reiniciar, sin nuevos campos persistidos.

## Selección de DeepSeek por tarea — issue #26

En Preferencias conservo selectores independientes **DeepSeek Flash**
(`deepseek-flash`) y **DeepSeek V4 Pro** (`deepseek-v4-pro`) para evaluación e
importación. Al recargar normalizo el alias `deepseek-v4-flash` sin sustituir Pro ni
alterar otras preferencias. Guardar no inicia reevaluación automática.

Oculto los controles de temperatura sin efecto y explico que ambas tareas usan
razonamiento explícito bajo y JSON: el proveedor ignora temperatura en ese modo.
Conservo los valores históricos; no agrego parámetros avanzados. Ver
[preferencias](preferencias.md) y [comparación manual pendiente](comparacion-deepseek-issue-26.md).

## CV imprimible con datos confirmados — issue #24

Abro **Preparar CV imprimible con los datos guardados** desde Preferencias y llego
al generador autenticado `/cv`. Uso una sola plantilla editorial A4 y la impresión
nativa del navegador, sin backend PDF, nuevas dependencias ni llamadas a IA.
Consulto únicamente `GET /api/preferencias/cv-base` y `GET /api/preferencias` mediante
el servicio y el interceptor de autenticación existentes. No tomo datos sin guardar
del formulario ni leo un CV del repositorio. En modo demo no consulto las fuentes
reales ni genero un CV ficticio.

Del `perfil_efectivo.candidato` propongo nombre, resumen y tecnologías con nivel
`basico`, `medio` o `avanzado`, excluyendo las de importancia `penalizable`. No uso
el stack plano como alternativa: podría afirmar conocimientos ausentes. Nunca copio
el texto completo del perfil efectivo, sus políticas, restricciones, roles objetivo,
prompts ni notas privadas al documento. El resumen queda sin incluir hasta que lo
seleccione o edite explícitamente, porque también podría contener instrucciones.
No infiero experiencia, formación ni idiomas: provienen de bloques de la fuente o
de mi entrada manual.

Separo el Markdown por encabezados ATX (`#` a `######`) fuera de cercas de código.
Es una selección de texto, no un parser de experiencia estructurada. Conservo los
fragmentos desconocidos, sin inventar títulos ni resumirlos; el original completo
permanece disponible para comparar. Ningún bloque se incluye automáticamente.
Los formatos no reconocidos, como encabezados subrayados, quedan como texto editable.
Al comparar ambas fuentes advierto posibles discrepancias sin adjudicar cuál es
correcta. Muestro por separado los campos originales del candidato usados como
propuesta, sin exponer sus políticas internas en esa vista.

En el borrador corrijo nombre, contacto, resumen, habilidades y bloques; selecciono,
oculto y reordeno contenido. Para quitar una tecnología borro su nombre del campo
editable; puedo ocultar también la sección completa. Agrego bloques manuales para
experiencia, proyectos, educación o idiomas faltantes. Los cuatro enfoques
**Desarrollo de software**, **QA / Testing**, **Soporte IT** y **Salud / Administración
sanitaria** sólo priorizan bloques por coincidencias de texto: no reescriben cargos,
fechas o hechos, ni cambian qué bloques elegí. Una advertencia de evidencia limitada
recuerda que esas coincidencias no acreditan experiencia. El aviso cuenta sólo bloques
seleccionados, con texto y relacionados con el enfoque; las notas no seleccionadas
no lo ocultan.

Todo vive sólo en memoria: no guardo fuentes, preferencias ni versiones del CV,
no envío postulaciones y no cambio estados de ofertas. Salir con cambios requiere
confirmación mediante `CanDeactivate`; al cerrar o recargar la pestaña uso
`beforeunload`, sujeto a las restricciones del navegador. **Recargar datos guardados**
vuelve a consultar ambos GET y pide confirmar el descarte si edité el borrador.
Comparo generaciones de solicitud y revisiones de edición: una respuesta vieja o
una carga durante la que seguí editando no reemplaza el borrador. Ante error conservo
la versión anterior y permito reintentar; no aplico una sola fuente de una carga fallida.
Durante la recarga deshabilito Imprimir y bloqueo también su método, incluso si sólo
respondió uno de los GET. El éxito vuelve al editor y exige revisar nuevamente los
hechos actualizados; el error conserva la vista previa anterior con aviso, sin imprimir
automáticamente. Cancelar el descarte no consulta fuentes ni invalida la revisión.

Antes de la vista previa confirmo explícitamente que revisé hechos, selección y
cambios manuales y excluí información privada. Toda edición posterior invalida esa
confirmación. **Volver a editar** conserva el borrador; **Imprimir / Guardar como PDF**
es la única acción que llama a `window.print()`. Los campos se interpolan como texto
seguro, sin HTML ejecutable. Sólo convierto enlaces manuales `http(s)` o `mailto`
válidos en vínculos, sin credenciales, espacios ni protocolos ejecutables.

Las reglas globales de impresión se limitan a `body:has(app-cv)` (Chromium actual).
Oculto shell, controles y originales; neutralizo márgenes y posiciones del layout.
La página nombrada `cv` usa A4 con márgenes de 16 mm verticales y 17 mm horizontales,
fondo blanco y cuerpo de 11 pt incluso en tema oscuro. Evito separar encabezados
y bloques breves; los textos largos pueden fragmentarse con control de líneas
huérfanas y viudas, sin altura fija ni recorte. No fuerzo una única página. En el
diálogo puedo desactivar los encabezados y pies agregados por el navegador.

La comprobación con Chromium 155, App y Cv reales y CSS global detectó una primera
página vacía (CV sintético corto: 2 páginas; largo: 6). El ensayo del orquestador con
`page: cv` también en `body:has(app-cv)` produjo un CV corto A4 de una página, con
el nombre en la primera. Aplico esa misma corrección al contexto de impresión del
`body`, sólo cuando contiene `app-cv`, y compruebo la regresión mediante CSSOM.
Revisé visualmente las seis páginas renderizadas de los PDF finales con Chromium 155:
CV corto de **1 página A4** y largo de **5 páginas A4**, con tema oscuro activado.
Ambos conservan fondo blanco, texto legible, enlaces y contenido sin shell ni controles;
no observé superposiciones, página inicial vacía ni títulos recortados. El bloque
extenso se divide entre páginas y los breves permanecen juntos. La comprobación
independiente con `pdfinfo`/`pdftotext` confirma 6/6 páginas con texto, nombre en la
primera, marcadores finales, 34/34 registros largos en orden y coordenadas dentro
de los márgenes (tolerancia de 1 punto). Usé HTML inerte serializado desde App + Cv
reales con HTTP sintético y el CSS global del build final; no una sesión de Firebase
ni datos reales. No probé otros navegadores ni el diálogo interactivo del sistema:
la salida PDF usa el motor de impresión de Chromium mediante Playwright.

`paginas/cv/cv.spec.ts` usa HTTP y datos sintéticos para comprobar selección, edición,
privacidad, enlaces seguros, recargas, preview e impresión explícita. Compruebo el
contrato CSS de impresión y el tema oscuro, pero esas aserciones no sustituyen una
inspección visual de PDF corto y largo. `app.routes.spec.ts` verifica la reutilización
del guard de autenticación y la protección de salida del borrador; las regresiones
de Preferencias, revisión de perfil, editor e importación siguen en sus suites.
Incorporé 17 probes independientes en `paginas/cv/verificacion-independiente.spec.ts`:
autenticación del HTTP, fallos de fuentes, ausencia de escrituras, recargas, selección,
texto hostil y preservación del contenido. La verificación final ejecutó 46 focales,
506 tests Angular aprobados y 4 omitidos, más build y `git diff --check` correctos.
La regresión de Preferencias/servicio/rutas pasó 101 tests antes de la corrección CSS;
el verificador observó 130 incluyendo los 29 focales originales y 96 en la base.
La corrección de una línea tuvo RED 45 aprobados/1 fallo y GREEN 46 aprobados.

### Ajustes tras auditoría de la PR #44

B-01 tiene regresiones de DOM/HTTP que retienen ambos GET y una respuesta parcial:
no se imprime durante la carga, el éxito exige nueva revisión, el error conserva
la previa con aviso y cancelar no consulta ni imprime. P3 cuenta sólo los bloques
seleccionados. El lote correctivo pasó de **4 FAIL/47 PASS** a **51 PASS** focales;
el build fue correcto. La suite local completa quedó **incompleta** (8/515 tests)
por caída de Chromium con errores de escritura del perfil temporal, no se declara
aprobada ni se reintentó. La ejecución completa del SHA publicado corresponde a CI.

Los [PDF sintéticos originales y el montaje de las seis páginas](evidencias/issue-24/README.md)
ahora son accesibles desde el repositorio, con hashes y procedencia exacta. Son los
artefactos de la versión auditada, no una nueva generación del lote correctivo;
el artículo y el CSS imprimibles no cambiaron. No atribuyo al auditor una inspección
visual que no realizó. El comentario de entrega de la PR vincula el nuevo SHA,
resultados reales y CI, sin sustituir la revisión externa.

## Importación de documentos con texto revisable — issue #23

En `/preferencias`, pestaña **Importar CV**, mantengo tres datos independientes:
el documento seleccionado, el borrador temporal de texto y el CV base editable.
Seleccionar `.pdf` o `.md` no ejecuta HTTP ni IA. **Extraer texto sin IA** envía el
archivo completo (hasta 5 MiB) mediante `FormData`, campo `cv`, al endpoint autenticado
`POST /api/preferencias/importar-cv/extraer-texto`. Reutilizo HttpClient y la protección
Firebase existente; no agrego un parser PDF al navegador.

Muestro el texto completo devuelto por `{ exito: true, datos: { texto, formato } }`
en un editor de texto simple, sin convertirlo en HTML. Puedo corregirlo o reemplazarlo
pegando texto, incluso sin archivo. El borrador admite hasta 1048576 bytes UTF-8;
rechazo texto vacío, NUL, codificación inválida o exceso, sin recortarlo. Ante PDF
escaneado, documento dañado, extracción inválida o error de red, conservo el borrador
y permito pegar texto manualmente. Los errores de extracción, texto y análisis tienen
avisos separados; el editor permanece disponible durante las solicitudes y sus fallos.

**Analizar este texto con IA** es una confirmación explícita con posible consumo de
saldo. Envío exclusivamente la cadena actual como `File('cv-revisado.md')`, tipo
`text/markdown`, mediante `analizarCvMarkdown` y el endpoint anterior `/analizar`;
nunca envío el PDF a IA. Preservo BOM y CRLF recibidos mientras no edite. El textarea
nativo representa los saltos CRLF como LF; después de editar envío exactamente el
valor revisado del editor. El backend también puede rechazar el texto por su presupuesto
de prompt: muestro ese error y conservo todo el borrador, sin truncarlo.

Reutilizo propuestas, preguntas, notas, rechazos y confirmaciones de preferencias
protegidas existentes. Muestro **Texto extraído**, **Texto revisado**, **Análisis
completado**, perfil pendiente de revisión y, al aplicar explícitamente, **Perfil
revisado → Cambios aplicados al formulario, sin guardar**. Aplicar no persiste:
todavía debo elegir **Guardar preferencias**. Seleccionar otro archivo, repetir la
extracción o editar el texto con una revisión pendiente requiere confirmar su descarte;
rechazar conserva decisiones y texto. También confirmo antes de reemplazar un borrador
de texto al seleccionar o extraer nuevamente. Cancelar el selector no altera nada;
puedo reseleccionar el mismo archivo. Cancelar la importación descarta únicamente
sus temporales, nunca el CV base ni el formulario.

Incremento la generación de solicitudes al seleccionar, cancelar, editar o iniciar
una operación nueva. Una extracción o análisis tardíos, incluidos sus errores, no
pueden restaurar textos/propuestas anteriores ni terminar el indicador de una solicitud
más nueva. Copiar el texto al CV base es síncrono: ya no existe una lectura tardía
del archivo. **Usar este archivo como mi CV base** copia el texto extraído/corregido
o pegado, no los bytes originales. Confirmo reemplazo de la fuente con cambios sin
guardar y sigo exigiendo **Guardar CV base** por separado.

`issue-23.spec.ts` integra DOM, componente y servicio HTTP reales con documentos y
respuestas sintéticos. Pruebo extracción, corrección, multipart exacto, IA simulada,
revisión, aplicación y guardado explícitos, fallback manual, rechazos y carreras.
Estas pruebas no ejecutan el parser Express, Firebase real, DeepSeek ni PostgreSQL:
no equivalen a un puente continuo contra el backend. No toco endpoints de ofertas,
estados o notas de #22; su regresión permanece en la suite Angular completa.
No implemento OCR, WYSIWYG, historial, almacenamiento documental ni generación #24.

## Seguimiento de postulaciones — issue #22

En `DetalleOferta` edito «Seguimiento de postulación» por separado de la evaluación IA:
veo el estado manual actual, la fecha de envío opcional y una nota de hasta 4000 puntos
Unicode (incluidos 4000 emoji astrales), igual que `char_length` de PostgreSQL UTF8.
Cuento esos puntos en la ayuda y validación; no uso `maxlength` nativo, que cuenta UTF16.
Uso un input nativo `date` con el día `YYYY-MM-DD` sin convertirlo a `Date` ni aplicar zona
horaria. No deduzco fechas históricas; si vacío un campo editado, envío `null` para borrarlo.

Guardo con `PATCH /api/ofertas/:id/seguimiento`, sin cambiar el estado, la descripción
ni la evaluación. Muestro procesamiento y bloqueo otro envío para el mismo ID; confirmo
éxito sólo después del backend. Ante error conservo borrador y diálogo, anuncio el fallo
y permito reintentar. Si edito mientras espero, la respuesta guarda el valor confirmado
pero no pisa el borrador posterior ni anuncia que ese nuevo texto ya está guardado.
Comparo cada campo con la base del editor y envío sólo diferencias; si no cambié nada,
no envío otro PATCH. Omitir conserva el campo confirmado por otro cliente; `null` limpia
sólo el campo elegido. Aplico de la respuesta completa únicamente las claves enviadas,
para que una respuesta tardía no restaure un campo ajeno y antiguo. No resuelvo conflictos
de dos clientes que editan el mismo campo ni incorporo versionado.
Mantengo los borradores pendientes o modificados y sus errores por ID dentro del componente.
Al volver A→B→A durante un guardado recupero el borrador, incluso con otra referencia de A.
Si falla mientras veo B, no muestro allí el error de A: lo anuncio al volver a A y permito
reintentar los campos pendientes sin perder ediciones posteriores. Comparo revisiones de
cada campo capturadas al enviar, no su contenido, para aplicar la confirmación: editar B,
luego C y volver al valor inicial A conserva A aunque el backend confirme B. Actualizo la
base confirmada igualmente; el siguiente guardado envía A. Editar nota no impide confirmar
la fecha intacta, ni viceversa. Libero borradores confirmados e intactos al dejar su oferta
o al terminar una solicitud fuera de pantalla; los demás viven sólo en este componente.
Las acciones rápidas de estado
conservan el comportamiento optimista de #21 y no quedan bloqueadas por editar la nota.

Al entrar muestro **Ofertas**, sin filtro de evaluación. **Mis postulaciones** reúne
`cv_enviado` y `en_proceso`; **Descartadas manualmente**, `descartada`. Esos estados
manuales tienen precedencia: los filtros nunca devuelven un descarte a **Ofertas**.

Dentro del ámbito elegido aplico un solo filtro de evaluación a la vez:

| Acceso | Qué muestra |
| --- | --- |
| Aprobadas | Decisión explícita de aprobación, incluso con un puntaje de 25%. |
| Rechazadas | Decisión explícita de rechazo, incluso con 90%, e históricos ya identificados como `bajo_umbral`. |
| Sin evaluar | Sin decisión válida ni fallo técnico en el último intento; incluye duda histórica, legado y aviso insuficiente sin decisión. |
| Con fallo técnico | Último intento fallido, incluso si la oferta conserva una decisión válida. |

Al elegir otro filtro, reemplazo el anterior. Puedo desactivar el filtro
activo o usar **Limpiar filtro** para volver a la lista general de ese ámbito.
Consultar los filtros no solicita evaluaciones ni cambia datos.

Sólo en **Ofertas → Aprobadas**, el orden inicial en tabla y tarjetas es
**Desarrollo Jr → QA → Soporte IT**, seguido de los demás avisos. Por ejemplo,
«Junior Python Developer», «Junior React Developer» y «Desarrollador Jr con
mentor Senior» son títulos de Desarrollo Jr. La tecnología no cambia el grupo;
«Junior Developer mentored by a Senior Engineer» sigue siendo Junior porque
ni el nivel ni la función del mentor se atribuyen al puesto. Dentro de cada
grupo mantengo el orden habitual por puntaje y, si está habilitado, el bonus acotado.
En la tabla de **Rechazadas** se mantiene el porcentaje descendente inicial (95% antes de 90%),
también para los rechazos históricos. El orden no cambia el veredicto y puedo seguir
ordenando manualmente por puesto o empresa en la tabla.

El **Total general** cuenta una sola vez cada ID de la plataforma elegida, incluidos
los ámbitos manuales. Los contadores de evaluación cuentan los IDs en el ámbito y la
plataforma elegidos, antes del filtro activo y sin sumar categorías: una aprobación
con fallo posterior cuenta en ambos filtros, pero no se duplica en la lista.
El componente de tabla y tarjetas indica los resultados de la vista con su búsqueda.

El buscador usa **contiene** sobre título, empresa y ubicación en escritorio y móvil.
**Incluir descripción** está desactivado al abrir la vista. Si lo activo, también busco
en `descripcion` tal como está guardada, incluso si es sólo un extracto. Una descripción
vacía o nula no agrega coincidencias; no se buscan notas, razones de evaluación, datos
crudos ni la descripción original. El texto guardado se consulta en **Ver detalle**,
no en las filas ni en las tarjetas.

Cambiar esta opción conserva el texto, vuelve a la primera página y descarta la selección
y la confirmación previas. Si ordeno la tabla y el filtro ya se aplicó, no vuelve a
reiniciar la página ni a descartar una selección posterior válida. **Limpiar filtros**
también desactiva la opción. La búsqueda no se guarda ni hace solicitudes y no modifica
los contadores globales.

Al cambiar el filtro de evaluación conservo la búsqueda y reinicio la página, la
selección y la confirmación. No hay filtros secundarios ni subgrupos. No deduzco
una decisión a partir del porcentaje, la razón, la firma ni la falta de desglose. En
**Ver detalle** conservo la información registrada y las evidencias útiles; una
solicitud, un aviso insuficiente o un fallo son diagnósticos del intento, no veredictos.

La prueba sintética `frontend/e2e/issue-180-evaluacion.spec.ts` recorre escritorio y
móvil sin backend ni Firebase: conteos, solapamientos, recarga y selección explícita.

**Revisar fallos**, en el panel, abre **Seleccionar ofertas para reevaluar** con **Sólo
últimas evaluaciones fallidas** activado. Conserva la plataforma, actualiza las ofertas
mediante la lectura habitual y reinicia búsqueda, página, selección y confirmación incluso
al volver a abrirlo. La entrada general conserva el filtro desactivado inicialmente y
**Limpiar filtros** lo desactiva.

El filtro combina plataforma y búsqueda con los últimos intentos fallidos de los últimos
30 días, desde la última detección o, en su ausencia, la primera. Incluye resultados
anteriores conservados y todos los estados de seguimiento. Los fallos antiguos o sin fecha
válida siguen consultables en **Con fallo técnico** dentro de su ámbito, pero no se pueden
seleccionar aquí. No es el mismo conjunto que el del endpoint global, que se limita a
pendientes recientes con error, sin resultado anterior ni seguimiento manual.

Abrir, filtrar, seleccionar, cancelar y volver no escriben ni inician una evaluación.
Sólo la confirmación puede enviar `POST /api/evaluacion/ejecutar` con los IDs elegidos y
permitidos. Si se cancela la sincronización o fallan ambas lecturas, el selector conserva
las ofertas para consultar pero bloquea la reevaluación, también en las ofertas agrupadas,
hasta que termine una lectura completa o alternativa exitosa. Cambiar una postulación no valida los datos de evaluación.
El foco pasa al título del selector al entrar y al botón general al volver.

Cambiarlo vuelve a la primera página, limpia la selección y descarta la confirmación
anterior; para iniciar una reevaluación hay que seleccionar y confirmar de nuevo. Si los
datos se actualizan, la tabla quita de la selección las ofertas que dejan de coincidir.
En móvil, el buscador aplica el texto a las tarjetas y limpia la selección anterior en
el momento del cambio. Cuando la tabla de escritorio termina de sincronizarse en
segundo plano, conserva la nueva selección si esas tarjetas siguen visibles.

La barra separa **Resultados válidos** (`evaluadas/total`) de **Intentos procesados**
(`procesadas/total` y `porcentaje`). Por ejemplo, 3/4 resultados válidos pueden coexistir
con 4/4 intentos procesados (100%). Si una respuesta anterior de la API no incluye
`procesadas`, muestro solo el porcentaje para los intentos, sin inferir un conteo.
El texto accesible de la barra comunica la misma distinción.
El resumen usa los conteos informados de aprobadas y rechazadas, sin añadir el
subconjunto histórico `bajo_umbral` ni publicar `por_confirmar` como clase laboral.
Los errores técnicos no son resultados laborales.
Un lote completado puede dejar ofertas sin evaluar (por ejemplo, por falta de descripción).
**Pendientes del lote** describe ese procesamiento, no la categoría laboral de la oferta:
si un intento falla, su último resultado válido se conserva cuando existe.

Reutilizo la sincronización y persistencia actuales: el backend incluye recientes y
postulaciones históricas válidas. IndexedDB, fallback de memoria y caché local conservan
los campos manuales completos, sin filtrar por antigüedad en Angular. Las versiones
protegen estado, fecha y nota frente a GET/bloques anteriores o iniciados durante un
guardado, tanto al combinar la vista como al persistir el bloque. Una respuesta de
edición de descripción tampoco reemplaza esos campos. Al guardar seguimiento conservo
el ámbito, los filtros de evaluación y plataforma, la búsqueda y la página válida.

Las pruebas focales usan HTTP sintético y componentes reales; verifico interacción DOM,
errores, carreras, categorías, fallback y rehidratación de una histórica desde una nueva
instancia de IndexedDB. No equivalen a un recorrido contra Express/PostgreSQL ni prueban
el scraper: esa evidencia se verifica por separado en backend.

Agrego el recorrido continuo opt-in `issue-22-vertical.spec.ts`, lanzado por Jest con
PostgreSQL real UTF8 y Express local: [comando y guardas](base-datos.md#recorrido-continuo-postgresql--angular-22).
En él no simulo HTTP ni servicios/componentes Angular: edito y guardo por DOM una misma
oferta histórica, verifico día exacto y nota, sincronizo a IndexedDB y vuelvo a leer con
servicio, componente e inyector nuevos. Mantengo rechazo IA independiente de Postuladas,
cambio a `en_proceso` desde el selector real y verifico el upsert real del scraper por
un control exclusivo del harness. También alterno una edición DOM con PATCH de otro
cliente sobre campos distintos y verifico la conservación en PostgreSQL.
La suite habitual lo informa como **SKIPPED**; para
probar el puente hace falta ejecutar el comando opt-in, no sólo la suite de componentes.
No equivale a una navegación de login ni a un scraper externo: únicamente la verificación
del token Firebase es sintética, y la reaparición ingresa directamente al modelo real.

## Filtros, selección y postulación — issue #21

Selecciono únicamente los IDs de la página visible, después de filtrar en PrimeNG;
la cabecera anuncia «Seleccionar ofertas de esta página» y refleja selección completa,
parcial o vacía. En cards uso la página filtrada equivalente. Limpio selección al
cambiar búsqueda, página, orden manual, plataforma, ámbito o filtro de evaluación. En un refresco con el
mismo filtro conservo sólo los IDs que siguen visibles. Ajusto la página mobile si
queda fuera de rango, sin reiniciar una página todavía válida.

Comparto `MessageService` entre dashboard, tabla y detalle. Mantengo el `p-toast`
fuera del diálogo para anunciar el resultado aunque cierre al cambiar postulación.
Conservo el cambio optimista individual y su reversión: confirmo, por ejemplo,
«Postulación actualizada: CV enviado» únicamente después de `exito: true`; ante
`exito: false`, HTTP 500 o error de red informo que el cambio no se guardó.
Los IDs pendientes compartidos impiden editar la misma oferta simultáneamente desde
tabla y detalle; mantengo las versiones que protegen cambios frente a GET tardíos.

En tabla, tarjeta y detalle, abrir o cancelar **Postulación** no guarda ni mueve
el listado al inicio. En movimiento reducido, el overlay de esos selectores se
posiciona sin transición CSS: PrimeNG intenta mostrar la opción activa en el
mismo turno en que lo alinea. Si al guardar la oferta desaparece de la consulta,
el foco pasa a una oferta vecina sin desplazar la página o, si no queda una
vecina en la página actual, a la búsqueda del listado.

Antes del bulk valido IDs positivos enteros, estado destino y pertenencia a la
vista permitida por ámbito, evaluación y plataforma. Bloqueo duplicados y operaciones cruzadas mientras hay
postulaciones pendientes; muestro cantidad seleccionada y procesamiento. Uso el
contrato existente `PATCH /ofertas/bulk/postulacion` con `{ ids, estado_postulacion }`:

- **Confirmación completa:** actualizo esos IDs, anuncio `datos.actualizadas`, limpio
  selección y refresco sin perder filtros ni cambios manuales protegidos.
- **Confirmación parcial (incluido cero):** anuncio la cantidad real sin atribuir éxitos
  por ID. Mantengo procesamiento, bloqueo de duplicados y guardas compartidas hasta
  completar un `GET /ofertas` fresco, separado del caché y la sincronización previa.
  Conservo para reintentar únicamente IDs originalmente enviados que sigan seleccionados
  y visibles, con estado confirmado distinto del destino original del PATCH. No restauro
  selección al cambiar búsqueda, plataforma, ámbito, filtro de evaluación, página u orden mientras espero.
  El destino de esa conciliación no cambia aunque se modifique el selector local.
  Si falla el GET (`exito: false`, HTTP o red), faltan IDs o la respuesta es inválida,
  advierto que no pude confirmar los estados y limpio la selección insegura: necesito
  una nueva selección explícita, sin reintentos automáticos. Las versiones impiden que
  lecturas iniciadas antes o durante la conciliación pisen estados recién confirmados.
- **Fallo:** no anuncio éxito ni altero estados guardados; conservo selección válida
  y muestro un error accesible para volver a intentar.

Distingo «No hay ofertas guardadas», «Esta categoría no tiene ofertas disponibles» y
«No hay ofertas que coincidan con los filtros actuales». «Limpiar filtros» restablece
el texto real del hijo y la plataforma del padre mediante un output. Los avisos de
caché/sincronización se mantienen separados; no presento un fallo de red como búsqueda
vacía. Preservo confirmación explícita, máximo de 200 y bloqueo de reevaluación ocupada.

Las pruebas de `paginas/dashboard/issue-21.spec.ts` integran tabla PrimeNG, diálogo,
toast y servicio HTTP reales con ofertas/respuestas sintéticas; aíslan únicamente el
panel de scraping y la persistencia. Cubren filtro/página → selección → bulk fallido
→ aviso visible → reintento confirmado, concurrencia cruzada, respuesta parcial y
refresco HTTP. No equivalen a pruebas contra PostgreSQL ni proveedores reales.

## Jerarquía del dashboard y pruebas de navegador — issue #48

Conservo **Busco Trabajo** y los tokens de **The Silent Processor**. Muestro primero
los contadores, las acciones de búsqueda, IA y automatización y el estado actual.
En escritorio comparto el espacio de acciones; en tablet y teléfono mantengo el
selector de fuente existente y dejo que los controles se distribuyan sin solaparse.

Uso `details`/`summary` nativos, cerrados al entrar, para **Configuración efectiva de
búsquedas**, **Resultados e historial** y **Detalle de sincronización**. Abrirlos no
consulta ni ejecuta operaciones: los botones de actualización siguen siendo explícitos.
Conservo todos los campos, resultados por fuente e historial de hasta 20 ejecuciones.
Con Tab y Shift+Tab recorro controles; Enter abre o cierra los resúmenes. Escape sigue
cerrando el diálogo de oferta y los selectores de PrimeNG, no un `details` nativo.

Agrupo los avisos técnicos de configuración, disponibilidad, límites y omisiones en
**Avisos de búsquedas**, un `details` cerrado al entrar. Abrirlo o cerrarlo no ejecuta
operaciones ni habilita fuentes. Conservo los motivos de indisponibilidad y la
configuración completa dentro de los diagnósticos.

Fuera de los desplegables mantengo fallas de carga/sincronización, previsualización,
historial, evaluación y cron; el estado del último ciclo y los errores, tiempos de
espera agotados y resultados parciales de fuentes (incluidas sus consultas).
El progreso y la cancelación existentes no dependen de abrir los diagnósticos.

### E2E aislado y reproducible

Desde `frontend`, con dependencias instaladas y Google Chrome disponible:

```bash
npm run test:e2e
```

Playwright levanta automáticamente `ng serve --configuration e2e` en
`http://127.0.0.1:4350`. Para inspección manual uso:

```bash
npx --no-install ng serve --configuration e2e --host 127.0.0.1 --port 4350
```

La entrada **exclusiva de pruebas** `e2e/main.ts` monta Dashboard y PanelControl reales,
con respuestas HTTP y persistencia en memoria. No inicializo Firebase ni simulo un
login productivo; no uso credenciales, cookies ni almacenamiento de sesiones. El
interceptor responde exhaustivamente sin delegar al transporte; rechazo solicitudes
no previstas. Además bloqueo en Playwright cualquier recurso externo al servidor
local. No ejecuto scraping, IA paga, postulaciones ni cron reales.

El target Angular `integracion` de #57 usa una entrada distinta: de `public/` sólo
copia los PNG claro y oscuro de 32 px usados por la marca del shell. Las pruebas comprueban
que ambos cargan y recorren con teclado la navegación y el cierre de sesión.
El recorrido completo Angular → Express → SQL requiere su entorno aislado;
las pruebas sintéticas de interfaz no lo reemplazan.

`?estado=vacio|error|cargando|completado` selecciona escenarios; sin parámetro uso
un ciclo parcial. `?tema=oscuro` activa el tema oscuro. Las pruebas recorren contadores,
ámbito, filtros, detalle de oferta/Escape, divulgación/teclado, actualización de
configuración/historial y operaciones individuales, IA y ciclo completo simulados.
Compruebo que inspeccionar no dispare POST/PATCH ni active automatización.

La matriz sintética usa 1440×900, 1366×768, 1024×768, 768×900, 390×844 y 320×844,
ambos temas, fuentes listas y animaciones desactivadas. Guardo capturas y logs sólo
en `.angular/evidencia-48/` (ignorado), nunca datos productivos en el repositorio.
`EVIDENCIA48=antes npx --no-install playwright test --grep '@evidencia'` etiqueta una
captura del código que esté ejecutándose: **no reconstruye la revisión anterior**.
Sin esa variable las capturas se llaman `despues-<ancho>-<tema>.png`. El bloqueo de
red usa las fuentes locales/fallback disponibles; no acredita la carga de tipografías
externas ni sustituye la auditoría autenticada y el build productivo.

Permito que el token `OFERTAS_DISPONIBLES` salte de línea si la fuente de respaldo
no cabe, sin cambiar su tipografía ni tamaño. La regresión `@fallback320` usa una
fuente de sistema más ancha a 320 px, verifica página y fragmentos de texto dentro
de sus límites en ambos temas con detalles cerrados/abiertos, y conserva el título
de escritorio a 40 px en una línea. No recorto contenido ni relajo el ancho estricto.

Las comparativas compactas [desktop claro](evidencia/issue-48/desktop-claro.png),
[desktop oscuro](evidencia/issue-48/desktop-oscuro.png),
[móvil claro](evidencia/issue-48/mobile-claro.png) y
[móvil oscuro](evidencia/issue-48/mobile-oscuro.png) muestran el histórico demo
(con su shell) y el mismo fixture antes/después. No representan datos de una cuenta.
CI ejecuta los 14 E2E y publica las 12 capturas completas AFTER y resultados en el
artefacto `dashboard-ui-<run_id>`, disponible durante 14 días.

## Resultados por fuente e historial — issue #20

Mantengo el panel existente y agrego detalles HTML desplegables para la última búsqueda
individual (`datos.fuente`), el último ciclo (`datos.ultimoResultado.fuentes`) y hasta
20 ejecuciones recientes (`GET /api/automatizacion/historial`). Conservo resultados
individuales incluso cuando HTTP devuelve 502/504. Muestro el estado efectivo, errores
HTTP, consultas ejecutadas, motivo y duración del backend; una fuente parcial no se
anuncia como completada. El registry habilitado permite intentar, no garantiza que
el proveedor esté disponible. GetOnBrd depende de la previsualización efectiva del backend;
Google Jobs permanece deshabilitado por costo/baja utilidad e InfoJobs conserva su
deshabilitación. No reactivo estas dos fuentes.

Distingo nuevas, actualizadas, reapariciones y duplicadas intra-ejecución
(`duplicadasDescartadas`). `duplicadas` es el contador legacy de existentes, no sumable:
puede incluir actualizadas/reapariciones. Un valor ausente o `null` aparece como
«No medido», nunca cero. Por consulta muestro exclusivamente consulta efectiva,
estado, peticiones, brutas y errores; la persistencia se informa solamente por fuente.
No calculo costos ni atribuyo aprobadas globales de IA a una búsqueda/fuente nueva.
El historial sanitizado puede omitir nombres y mensajes; resuelvo nombres desde el
registry existente y conservo los tipos/códigos de error informados.

Cargo historial al abrir y después de terminar individual/ciclo, nunca por tick del
polling (la ruta hereda 5 consultas/minuto). El botón «Actualizar historial» sirve para
refrescar o reintentar; durante la carga no duplico solicitudes. Un fallo conserva la
lista previa y muestra un error propio, separado del resultado del scraping y de un
fallo de actualización del dashboard. El cron muestra expresión y zona retornadas;
ante HTTP503 aplico `datos.activo`/`errorCron` en lugar de invertir el switch por suposición.
Si no recibo estado, lo vuelvo a consultar sin afirmar éxito.

Las pruebas A/B/C con `HttpTestingController` integran panel, servicios y dashboard:
A conserva una oferta con fuente parcial y segunda consulta HTTP503; B presenta timeout
de la primera fuente y éxito de la siguiente, historial y oferta válida; C remonta la
vista, recupera historial e inactividad y comprueba ausencia de POST. Estas pruebas
consumen respuestas sintéticas con forma backend: **no ejecutan Express, cancelación
de proveedores, PostgreSQL ni un reinicio del proceso backend**. Esa evidencia corresponde
a la verificación backend separada, no a estas pruebas Angular. No uso cron real ni
credenciales reales, y no presento capturas como evidencia.

## GetOnBrd con habilitación efectiva — issue #5

Reutilizo el panel desktop, el selector mobile y `app-resultado-fuente`. Sólo ofrezco
GetOnBrd cuando `GET /api/scraping/previsualizacion` devuelve `habilitada: true` y
`ejecutable: true`. Mientras cargo, si falta la fuente o si falla la consulta, deniego
su selección y muestro el motivo disponible. Actualizar invalida el permiso anterior;
consulto nuevamente antes de ejecutar para respetar una deshabilitación posterior.

La acción individual envía `POST /api/scraping/getonbrd` con `{}`: el backend resuelve
las preferencias guardadas, sin filtros inventados ni overrides del navegador. Muestro
el overlay de carga y bloqueo acciones concurrentes. Al terminar uso `datos.fuente`:
completada, sin resultados, parcial, error, timeout, cancelada o deshabilitada. Una
parcial HTTP200 conserva métricas, errores y resultados; no la anuncio como éxito
completo. HTTP502/504 conserva el detalle común recibido. Muestro tipo y código HTTP
(incluido 429), `run_id` y checkpoint cuando existen, sin reintentos automáticos.
Una deshabilitación no emite éxito ni se presenta como una búsqueda vacía exitosa.

No modifico los filtros del dashboard: GetOnBrd sigue disponible para filtrar ofertas
históricas aunque esté deshabilitado. El ciclo utiliza el endpoint y los resultados
por fuente existentes, sin disparar una segunda extracción individual. La evaluación
continúa por el mecanismo normal; habilitar la fuente no inicia IA ni activa cron.
La activación y el rollback se describen en [Deploy](deploy.md#getonbrd-activación-controlada-y-rollback).

## Búsquedas efectivas y actualización — issue #13

Consulto `GET /api/scraping/previsualizacion` al montar el panel, al pedir actualizar
la configuración y nuevamente antes de una extracción individual o ciclo. Muestro
el DTO del backend: términos (hasta cinco y cantidad restante), origen, ubicación,
ventana, `maxResultados`, filtros, `consultasEfectivas`, `equivalenciasAplicadas` y
advertencias. En la pestaña Búsqueda de `/preferencias`, incorporo el control toggle
para `filtrar_nivel_linkedin` (por defecto `true`), permitiendo omitir el filtro de
nivel `f_E=1,2` en LinkedIn sin alterar el seniority real del candidato. No deduzco
capacidades por fuente ni envío overrides. Una advertencia de umbral no estricto se
muestra literalmente; `null` indica ausencia del parámetro configurable. Conservo
fuentes deshabilitadas como informativas. GetOnBrd sólo es seleccionable con `habilitada`
y `ejecutable` verdaderos en la previsualización. Si falla el preview,
comunico el problema sin iniciar extracción ni simular filtros aplicados. En demo no consulto HTTP.

Distingo configuración guardada actual, última búsqueda individual
(`datos.configuracion`) y snapshot del ciclo aceptado/progreso/último resultado.
Actualizar el preview no reemplaza el snapshot ejecutado. La disponibilidad sólo
representa lo informado por el backend, no certifica conectividad del proveedor.
Para un individual bloqueo una fuente no disponible; en el ciclo no bloqueo las
compatibles por otra fuente incompatible. El snapshot indica `Omitida` cuando
incluye `motivoOmision`; el overlay muestra el paso `omitida` y su motivo sin
ícono de éxito. Al finalizar, las omisiones producen aviso `Ciclo con omisiones`
(warn), no `Ciclo completo`; los errores conservan prioridad y también informo
omisiones si existen. El cierre parcial emite igualmente `accionCompletada` para
refrescar las ofertas de las fuentes ejecutadas, sin defaults ni overrides.

La finalización del panel reutiliza `accionCompletada → cargarDatos`. Si ya estoy
sincronizando o refrescando por polling, agrupo los eventos en una única recarga
posterior desde un snapshot fresco. Mantengo un solo escritor, incluido el fallback
legacy, y cancelo requests/recargas pendientes al destruir el dashboard. Preservo
filtro visual, referencias locales y postulaciones optimistas mediante versiones:
un cambio confirmado durante GET tampoco puede ser sobrescrito por su respuesta
vieja. Los checkboxes conservan IDs presentes en la vista; descarto IDs removidos y
renuevo la confirmación. Filtrar o paginar conserva las limpiezas explícitas previas.
Si fallan sincronización y fallback, retengo los datos anteriores y aviso que no
están confirmados como actualizados, sin certificar éxito por finalizar una acción.

Las pruebas Angular usan componentes y servicios reales con HTTP sintético:
guardado de preferencias, botones individuales/ciclo, eventos y ofertas/conteos
visibles. Esas pruebas aisladas no constituyen un E2E con Express/PostgreSQL ni ejecutan proveedores reales.

### Puente vertical opt-in

Ejecuto `cd backend && npm run test:vertical` para unir ChromeHeadless y
`HttpClient` real con Express (`app.js`, sin `index.js`) en `127.0.0.1:43193`.
El harness espera el evento de escucha, verifica un nonce antes de usar la API y
lanza únicamente `busquedas-vertical.spec.ts` mediante Karma. Un puerto ocupado
falla sin terminar procesos ajenos; el `finally` espera al hijo/ciclo y cierra el servidor.
La suite habitual informa tres pruebas Angular **SKIPPED** y una Jest **SKIPPED**;
no interpreta ausencia del puente como éxito. El comando opt-in exige los flujos
individual, ciclo y ciclo parcial QA completados.

Compruebo PUT de preferencias, botones reales individuales/ciclo, snapshot ejecutado
distinto del preview tras otro PUT, fuente simulada, persistencia, evento de finalización,
DOM/conteos y conservación de filtro/postulación anterior. Uso el servicio IndexedDB
real y leo sus ofertas desde una instancia nueva; el fallback de memoria no alcanza.
El ciclo cruza aceptación 202, polling y evaluación real con respuesta externa de
DeepSeek sintética. El flujo adicional guarda `['QA']`, exige 202 y omisiones
explícitas sin llamadas a Indeed/Bumeran/Adzuna (con Jooble inactiva), y comprueba oferta evaluada,
evento final y conteos visibles. Restauro `environment.urlApi` después de cada prueba.
Los límites del adaptador SQL y proveedores simulados están en [Scraping](scraping.md#evidencia-vertical-sin-proveedores-reales).

## Organización de Preferencias — issue #49

Conservo las siete pestañas inmediatamente después del encabezado y los avisos importantes.
En **Perfil** muestro un resumen del perfil confirmado; **Ver todos los datos del perfil
confirmado** despliega su información completa, sin mezclarla con cambios sin guardar.
En **Importar CV**, **Consultar y editar CV base** abre el editor persistido. Los estados de
carga, cambios pendientes, guardado y errores siguen visibles aunque cierre el desplegable
o cambie de pestaña. Ambos desplegables funcionan con teclado; abrirlos no llama a IA.
Mantengo el estilo The Silent Processor, tablas con scroll local y controles táctiles.

La [evidencia visual y de pruebas](evidencias/issue-49/README.md) compara capturas reales
históricas/antes/después. Los E2E reutilizan el runner existente con `/preferencias` en un
harness sintético sin Firebase ni APIs productivas; `/` conserva Dashboard.

## CV base editable — issue #12

En `/preferencias`, pestaña **Importar CV**, despliego **Consultar y editar CV base** para
usar el editor Markdown, independiente del perfil confirmado y del borrador de revisión.
No leo ningún `cv.md` del repositorio.

- **Guardar CV base**: envío la cadena exacta a `PUT /api/preferencias/cv-base`
  como `text/markdown; charset=utf-8`, sin JSON. Consulto la fuente con `GET` al abrir.
  Distingo fuente ausente (`null`) de fuente guardada vacía (`''`). Muestro
  `Sin cambios`, `Cambios pendientes`, `Guardando`, `Guardado correctamente` o
  `Error al guardar`; la fecha proviene únicamente de una respuesta exitosa de la BD.
  Ante fallas conservo el texto local y permito reintentar. No modifico preferencias,
  borradores, evaluaciones ni cachés al guardar la fuente.
- **Usar este archivo como mi CV base**: desde #23 copio explícitamente el borrador
  temporal ya extraído/corregido o pegado, no vuelvo a leer el archivo. No guardo y
  confirmo antes de reemplazar cambios pendientes. Valido UTF-8, hasta 1 MiB inclusive
  (1048576 bytes) y ausencia de NUL; preservo exactamente la cadena revisada.
- **Analizar texto del editor con IA**: envío una copia exacta como `File('cv-base.md')`
  de tipo `text/markdown` por el servicio existente `analizarCvMarkdown`. Uso el
  endpoint y la configuración de importación existentes, sin llamadas automáticas.
  El texto puede estar sin guardar. El análisis tiene costo y solo genera una
  propuesta revisable; no guarda la fuente ni confirma preferencias.
- **Aplicar al formulario** y **Guardar preferencias** siguen siendo pasos separados.
  Conservo correcciones, preguntas y notas al guardar/importar la fuente; pido
  confirmación antes de descartar una revisión para seleccionar o analizar otra.
  La reevaluación continúa siendo explícita después de un cambio de criterios
  confirmado por el guardado de preferencias.

Deshabilito el editor hasta cargar la fuente y mientras guardo o leo un archivo.
Durante el guardado también pauso acciones de archivo/análisis; una respuesta
 tardía no sobrescribe ediciones programáticas locales. `CanDeactivate` y
`beforeunload` advierten al salir con cambios pendientes o guardado en curso.
El navegador decide la redacción del aviso al cerrar/recargar la pestaña.
No agrego dependencias, editor enriquecido ni persistencia del CV en el navegador;
conservo el interceptor de autenticación existente.

## Stack

| Tecnología | Versión | Uso |
|-----------|---------|-----|
| Angular | 20.3 | Framework principal |
| PrimeNG | 20.4 | Librería de componentes UI |
| Tema Aura | @primeng/themes | Tema visual de PrimeNG |
| PrimeIcons | 7.0 | Iconos |
| RxJS | 7.8 | Observables para HTTP |
| TypeScript | 5.9.2 | Tipado estático |

## Configuración del entorno

Archivo: `frontend/src/environments/environment.ts`

```typescript
export const environment = {
    produccion: false,
    urlApi: 'http://localhost:3000/api'
};
```

Todos los servicios usan `environment.urlApi` como base para las peticiones HTTP.

Además, el dashboard guarda la última carga exitosa en `localStorage` bajo la clave
`busca-empleos.dashboard.cache`. Esto permite rehidratar la vista cuando el usuario
reabre localhost pero el backend todavía no respondió o está caído.

## Configuración de la app

Archivo: `frontend/src/app/app.config.ts`

Providers configurados:
- `provideRouter(routes)` — Routing con lazy loading.
- `provideHttpClient()` — HttpClient para peticiones al backend.
- `provideAnimationsAsync()` — Animaciones asíncronas (requeridas por PrimeNG).
- `providePrimeNG({ theme: { preset: Aura, options: { darkModeSelector: 'none' } } })` — PrimeNG con tema Aura, sin dark mode.

## Routing

Archivo: `frontend/src/app/app.routes.ts`

| Path | Componente | Carga |
|------|-----------|-------|
| `''` | `Dashboard` | Lazy load (`loadComponent`) |
| `'**'` | — | Redirect a `''` |

Solo hay una ruta. El Dashboard es la página principal y única.

## Modelos (interfaces TypeScript)

Archivo: `frontend/src/app/modelos/oferta.model.ts`

### `Oferta`

Mapea 1:1 con las columnas de la tabla `ofertas` de PostgreSQL:

```typescript
type PlataformaId =
    | 'linkedin' | 'computrabajo' | 'indeed' | 'bumeran' | 'glassdoor'
    | 'getonbrd' | 'jooble' | 'google_jobs' | 'remotive' | 'remoteok'
    | 'infojobs' | 'adzuna';

interface Oferta {
    id: number;
    titulo: string;
    empresa: string | null;
    ubicacion: string | null;
    modalidad: string | null;
    descripcion: string | null;
    url: string;
    plataforma: PlataformaId;
    nivel_requerido: string | null;
    salario_min: string | null;
    salario_max: string | null;
    moneda: string | null;
    estado_evaluacion: 'pendiente' | 'aprobada' | 'rechazada';
    razon_evaluacion: string | null;
    fecha_postulacion?: string | null; // Día YYYY-MM-DD; ausente en cachés anteriores.
    nota_postulacion?: string | null;
    fecha_publicacion: string | null;
    fecha_extraccion: string;
    fecha_ultima_extraccion?: string | null;
    identidad_canonica?: string | null;
    datos_crudos: Record<string, unknown> | null;
}
```

### `Estadisticas`

```typescript
interface Estadisticas {
    total: number;
    pendientes: number;
    aprobadas: number;
    rechazadas: number;
}
```

### Registry de plataformas

Archivo: `frontend/src/app/config/plataformas.ts`

Fuente de verdad del frontend para ids, slugs, labels y estado de plataformas. Duplicación controlada del backend (`backend/src/config/plataformas.js`), sincronizada mediante tests de contrato.

**Reglas:**

- El `id` (snake_case) se usa como valor interno en filtros, preferencias, DTOs y BD. Ejemplo: `google_jobs`.
- El `slugHttp` (kebab-case) se usa solo en URLs de la API (`/api/scraping/:slug`). Ejemplo: `google-jobs`.
- Para la mayoría de las plataformas, `id` y `slugHttp` coinciden. Google Jobs es la excepción.
- Google Jobs e InfoJobs permanecen fuera de los selectores activos. GetOnBrd conserva un valor estático restrictivo: el selector de scraping lo incorpora sólo cuando la previsualización confirma disponibilidad efectiva. No infiero disponibilidad desde el bundle ni cambio las opciones históricas de preferencias.
- Los filtros de ofertas incluyen todas las plataformas (activas e inactivas) para permitir filtrar datos históricos.

**Funciones principales:**

| Función | Uso |
|---------|-----|
| `obtenerPlataformasActivas()` | Lista de plataformas activas con `{id, slugHttp, label}` |
| `esPlataformaActiva(idOSlug)` | Verifica si una plataforma está activa (acepta id o slug) |
| `normalizarIdPlataforma(idOSlug)` | Convierte slug HTTP a id interno (`google-jobs` → `google_jobs`) |
| `obtenerOpcionesFiltroPlataforma()` | Opciones para dropdown de filtro de ofertas (con "Todas") |
| `obtenerOpcionesScrapingPlataforma()` | Opciones para selector de scraping (solo activas, sin "Todas") |
| `obtenerOpcionesPreferenciaPlataforma()` | Opciones para preferencias (solo activas) |

**Estado de plataformas:**

| Plataforma | id | slugHttp | activa | motivo |
|------------|-----|----------|--------|--------|
| LinkedIn | `linkedin` | `linkedin` | ✅ | — |
| Computrabajo | `computrabajo` | `computrabajo` | ✅ | — |
| Indeed | `indeed` | `indeed` | ✅ | — |
| Bumeran | `bumeran` | `bumeran` | ✅ | — |
| Glassdoor | `glassdoor` | `glassdoor` | ✅ | — |
| GetOnBrd | `getonbrd` | `getonbrd` | Dinámica | Previsualización: habilitación explícita, evidencia válida y consulta ejecutable |
| Jooble | `jooble` | `jooble` | ❌ | Desactivado temporalmente: sin cobertura verificada para Argentina |
| Google Jobs | `google_jobs` | `google-jobs` | ❌ | Desactivado por costo y baja utilidad |
| Remotive | `remotive` | `remotive` | ✅ | — |
| RemoteOK | `remoteok` | `remoteok` | ✅ | — |
| InfoJobs | `infojobs` | `infojobs` | ❌ | Portal developers suspendido |
| Adzuna | `adzuna` | `adzuna` | ✅ | — |

Archivo: `frontend/src/app/modelos/respuesta-api.model.ts`

### `RespuestaApi<T>`

Wrapper genérico que refleja el formato estándar del backend:

```typescript
interface RespuestaApi<T> {
    exito: boolean;
    datos: T;
    total?: number;
    error?: string;
}
```

### Interfaces de respuesta específicas

| Interface | Campos principales | Usado en |
|-----------|-------------------|----------|
| `RespuestaScraping` | `mensaje, plataforma, ofertas_nuevas, ofertas_duplicadas, total_extraidas` | ScrapingService |
| `RespuestaEvaluacion` | `mensaje, total_evaluadas, aprobadas, rechazadas, errores` | EvaluacionService |
| `EstadoAutomatizacion` | `activo, expresionCron, ultimaEjecucion, ultimoResultado` | AutomatizacionService |
| `RespuestaAutomatizacion` | `mensaje, datos?: EstadoAutomatizacion` | AutomatizacionService |

## Servicios Angular

Todos usan `inject(HttpClient)` y `providedIn: 'root'` (singleton). Cada servicio tiene una URL base derivada de `environment.urlApi`.

### OfertasService

Archivo: `frontend/src/app/servicios/ofertas.service.ts`

| Método | HTTP | Ruta | Retorna |
|--------|------|------|---------|
| `obtenerOfertas(filtros?)` | GET | `/ofertas` | `Observable<RespuestaApi<Oferta[]>>` |
| `actualizarSeguimiento(id, cambios)` | PATCH | `/ofertas/:id/seguimiento` | `Observable<RespuestaApi<Oferta>>` |
| `obtenerEstadisticas()` | GET | `/ofertas/estadisticas` | `Observable<RespuestaApi<Estadisticas>>` |
| `obtenerOfertaPorId(id)` | GET | `/ofertas/:id` | `Observable<RespuestaApi<Oferta>>` |

`cambios` admite sólo `fecha_postulacion?: string | null` y `nota_postulacion?: string | null`.
Omitir conserva el campo; `null` lo limpia. El editor envía ambos campos explícitamente.

Filtros opcionales vía `HttpParams`: `estado` y `plataforma`.

> Nota: el `Dashboard` ya no usa `obtenerEstadisticas()`. Las cards superiores se derivan
> del mismo array de ofertas que alimenta las tabs para evitar desfasajes entre resumen y detalle.

### ScrapingService

Archivo: `frontend/src/app/servicios/scraping.service.ts`

| Método | HTTP | Ruta | Retorna |
|--------|------|------|---------|
| `scrapearLinkedin()` | POST | `/scraping/linkedin` | `Observable<RespuestaApi<RespuestaScraping>>` |
| `scrapearComputrabajo()` | POST | `/scraping/computrabajo` | `Observable<RespuestaApi<RespuestaScraping>>` |

### EvaluacionService

Archivo: `frontend/src/app/servicios/evaluacion.service.ts`

| Método | HTTP | Ruta | Retorna |
|--------|------|------|---------|
| `ejecutarEvaluacion(ids?)` | POST | `/evaluacion/ejecutar` | `Observable<InicioEvaluacion>` (inicio asincrónico, sin wrapper `datos`) |

### AutomatizacionService

Archivo: `frontend/src/app/servicios/automatizacion.service.ts`

| Método | HTTP | Ruta | Retorna |
|--------|------|------|---------|
| `obtenerEstado()` | GET | `/automatizacion/estado` | `Observable<RespuestaApi<EstadoAutomatizacion>>` |
| `iniciarCron(expresionCron?)` | POST | `/automatizacion/iniciar` | `Observable<RespuestaApi<EstadoAutomatizacion>>` |
| `detenerCron()` | POST | `/automatizacion/detener` | `Observable<RespuestaApi<EstadoAutomatizacion>>` |
| `ejecutarCiclo()` | POST | `/automatizacion/ejecutar` | `Observable<RespuestaApi<Record<string, unknown>>>` (responde 202 si acepta, 409 si ya hay ciclo activo) |
| `obtenerProgreso()` | GET | `/automatizacion/progreso` | `Observable<RespuestaApi<{ enProgreso: boolean, pasoActual: number, pasosTotales: number, ... }>>` |

### PersistenciaDashboardService

Archivo: `frontend/src/app/servicios/persistencia-dashboard.service.ts`

Responsabilidad: guardar y recuperar la última carga exitosa del dashboard para
mostrar búsquedas previas aunque el backend no pueda responder en ese momento.

| Método | Uso |
|--------|-----|
| `guardarCache(cache)` | Persiste ofertas + fecha de guardado en `localStorage` (las estadísticas se recalculan desde las ofertas) |
| `leerCache()` | Rehidrata el dashboard con la última carga válida |

Para la sincronización por cursor, el servicio conserva bloques confirmados por ID usando
IndexedDB nativo. Si IndexedDB no existe, falla la transacción o se agota la cuota, usa un
`Map` en memoria y muestra el fallback. El dashboard informa progreso, permite cancelar y
reanuda desde los bloques confirmados sin duplicarlos. Para cada snapshot mantiene en memoria
un estado operativo con `en_progreso`, `cancelada`, `completada` o `fallida`, más `fecha_corte`,
`max_id`, `total_inicial`, IDs únicos recibidos y duplicados. La cancelación desuscribe la petición
HTTP del bloque activo, lo aborta y conserva el cursor confirmado y esos conteos; no ejecuta el
listado histórico `GET /api/ofertas` como fallback. Solo pasa a `completada` cuando los únicos
igualan el total inicial. El bloque accesible del dashboard anuncia esos valores y nunca comunica
éxito para `cancelada`.

El badge `PRIORIDAD_IA` y sus evidencias se muestran como texto seguro en tabla y detalle. Solo
se aplica su bonus de orden cuando la API devuelve `priorizar_ofertas_ia: true`; ante fallo de
esa lectura conserva el orden habitual.

## Componentes

### Patrón container-presentational

El frontend sigue el patrón container-presentational:
- **Container** (`Dashboard`): Inyecta servicios, maneja estado reactivo con signals, pasa datos a los hijos.
- **Presentational** (`PanelControl`, `TablaOfertas`, `DetalleOferta`): Reciben datos por `input()`, emiten eventos por `output()`. Sin lógica de negocio ni inyección de servicios HTTP.

Excepción: `PanelControl` inyecta servicios directamente porque tiene interacción compleja (scraping, evaluación, toggle cron).

### Dashboard (container)

Archivo: `frontend/src/app/paginas/dashboard/`

| Característica | Detalle |
|---------------|---------|
| Selector | `app-dashboard` |
| Tipo | Container (orquestador) |
| Servicios | `OfertasService` |
| Servicios | `OfertasService`, `PersistenciaDashboardService` |
| Estado reactivo | `ofertas`, `cargando`, `ofertaSeleccionada`, `dialogoVisible`, `mensajeEstado`, `datosDesdeCache` (todos signals) |

**Comportamiento:**
- `ngOnInit()` → rehidrata cache local y luego intenta sincronizar con la API.
- `cargarDatos()`: carga solo ofertas; las estadísticas se recalculan con `computed()`.
- El total general aplica plataforma; los contadores de evaluación aplican además el ámbito manual.
- Si la API responde bien, actualiza los signals y refresca el cache local.
- Si la API falla, conserva o restaura la última carga exitosa y muestra un mensaje visible para evitar el falso "no hay registros".
- `onProgresoEvaluacion()`: refresca ofertas en segundo plano durante el polling de evaluación, sin prender el spinner principal.
- `mostrarDetalle(oferta)`: setea la oferta seleccionada y abre el diálogo.
- `onAccionCompletada()`: recarga datos cuando el panel de control ejecuta una acción.

**Accesibilidad y responsive:**
- `<section>` con `role="main"` y `aria-label` para landmark detectable por lectores de pantalla.
- Mensaje de estado con `role="status"` y `aria-live="polite"` para anunciar cambios de carga al lector.
- Stats con `role="list"` / `role="listitem"` y `aria-labelledby` que vincula cada valor a su etiqueta.
- Filtro de plataforma con `role="search"`, `aria-label`, y `ariaLabelledBy` en el `p-select`.
- Tabs con `aria-label` descriptivo.
- Focus-visible con `outline: 2px solid var(--primary)` en tabs y controles interactivos.
- Touch targets ≥ 44px de alto en tabs (`min-height: 44px`).
- Mobile (≤768px): stats en grid 2 columnas, título más chico, filtro apilado verticalmente, tabs con scroll horizontal.
- Tablet (769–1024px): stats con `flex-wrap`, título reducido, tabs con padding compacto.

### PanelControl (presentational con lógica)

Archivo: `frontend/src/app/componentes/panel-control/`

| Característica | Detalle |
|---------------|---------|
| Selector | `app-panel-control` |
| Imports PrimeNG | ButtonModule, ToastModule, ToggleSwitchModule |
| Servicios | ScrapingService, EvaluacionService, AutomatizacionService, MessageService |
| Outputs | `accionCompletada: void`, `evaluacionEnProgreso: void` |

**Estado interno (signals):**
- `scrapeandoLinkedin`, `scrapeandoComputrabajo`, `evaluando`, `reintentandoErrores` — control de spinners.
- `cronActivo`, `ultimaEjecucion` — estado del cron.
- `automatizacionActiva`, `progresoAutomatizacion` — estado del ciclo de automatización.

**Comportamiento:**
- `ngOnInit()` → `consultarEstadoCron()`: consulta el estado del cron al montar. También consulta `GET /api/automatizacion/progreso` para rehidratar el estado si hay un ciclo activo y `rehidratarEvaluacion()` para detectar lotes en curso o interrumpidos por reinicio (mostrando el aviso correspondiente sin bloquear la interfaz).
- `toggleCron(activar)`: inicia o detiene el cron según el switch.
- `scrapearLinkedin()` / `scrapearComputrabajo()`: ejecutan scraping con feedback toast.
- `ejecutarEvaluacion()`: ejecuta evaluación con feedback toast.
- `revisarFallos()`: emite `revisionFallosSolicitada` para abrir el selector filtrado, sin llamar a evaluación ni iniciar polling.
- `ejecutarAutomatizacion()`: envía `POST /api/automatizacion/ejecutar`. Si recibe `202`, inicia polling a `GET /api/automatizacion/progreso` y NO cierra el overlay de progreso hasta que el ciclo termine realmente. Si recibe `409`, rehidrata el progreso del ciclo existente en lugar de mostrar error fatal.
- Durante el polling de evaluación, emite `evaluacionEnProgreso` en cada tick para que el `Dashboard` refresque contadores sin esperar al final.
- Durante el polling de automatización, emite `accionCompletada` cuando el ciclo finaliza para que el Dashboard recargue datos.
- Al recibir el ciclo inactivo con 100%, reviso `pasos[].estado`: si algún paso está en `error`, muestro «Ciclo con errores» y aviso que conservo resultados parciales, sin toast de éxito. Cierro el overlay y recargo los datos también en ese caso; el porcentaje indica finalización, no éxito.
- Al completar cualquier otra acción, emite `accionCompletada` para que el Dashboard recargue datos.

**Accesibilidad y responsive:**
- Overlays de carga con `role="dialog"`, `aria-modal="true"`, `aria-live="assertive"` / `aria-live="polite"` para anuncios al lector de pantalla.
- Botones con `aria-label` descriptivo y `aria-hidden="true"` en iconos decorativos.
- Barra de progreso de evaluación con `role="progressbar"`, `aria-valuenow`, `aria-valuemin`, `aria-valuemax`.
- Toggle de automatización con `aria-label` y `aria-live="polite"` en el texto de estado.
- Touch targets ≥ 44×44px en todos los botones (`min-height`, `min-width`).
- Focus-visible con outline de 2px y `--focus-ring-color` en botones y controles.
- Tablet (769–1024px): fila secundaria (Evaluación + Automatización) apilada verticalmente, separador horizontal; botones con padding reducido.
- Mobile (≤640px): labels de grupo a ancho completo arriba del grupo de acciones; fila secundaria vertical; overlay responsivo con `width: calc(100% - 32px)`.

### TablaOfertas (presentational)

Archivo: `frontend/src/app/componentes/tabla-ofertas/`

| Característica | Detalle |
|---------------|---------|
| Selector | `app-tabla-ofertas` |
| Imports PrimeNG | TableModule, TagModule, ButtonModule, SelectModule, InputTextModule |
| Inputs | `ofertas: Oferta[]`, `cargando: boolean` |
| Outputs | `ofertaSeleccionada: Oferta` |

**Funcionalidades:**
- Tabla PrimeNG con filtros por estado y plataforma (dropdowns).
- Tags de colores: aprobada (success/verde), rechazada (danger/rojo), pendiente (warn/amarillo).
- Iconos por plataforma: LinkedIn (`pi-linkedin`), Computrabajo (`pi-globe`).
- Botón **Ver detalle** por fila y tarjeta que emite `ofertaSeleccionada`.
- Enlace **Ver original** por fila y tarjeta, con foco visible y título de la oferta en su nombre accesible. Abre en otra pestaña con `noopener noreferrer`, sin cancelar la navegación del enlace ni abrir el modal.
- Vista cards en mobile (≤768px) con paginación propia y filtro por texto.
- **Paginación de 20 elementos por página**: desktop muestra `[rows]="20"` en la p-table; mobile usa `filasPorPaginaCards = 20` para las cards. Anteriormente era 10.
- **Primera detección vs. Última detección (Issue #19):**
  * Si la oferta tiene reaparición (`tieneReaparicion(oferta)`: `fecha_ultima_extraccion` existe y difiere de `fecha_extraccion`), la columna extraída muestra `Det: dd/MM/yy (Reaparición: dd/MM/yy)` y en cards mobile `dd/MM/yy (Reap: dd/MM/yy)`.
  * Tooltip accesible completo: `Primera detección: dd/MM/yyyy HH:mm | Última detección: dd/MM/yyyy HH:mm`.
  * Si no hay reaparición, muestra el formato de detección simple `Det: dd/MM/yy`.

**Accesibilidad y responsive:**
- Contenedores con `role="region"` y `aria-label` para la tabla y las cards.
- Input de búsqueda con `<label>` oculto (`.sr-only`) y `aria-labelledby` para lectores de pantalla.
- Checkboxes de selección con `aria-label` descriptivo por fila (ej: "Seleccionar Frontend Developer").
- Barra bulk con `role="toolbar"` y `aria-label`; botones con `aria-label`.
- Botones de paginación cards con `aria-label` y `aria-current="page"` en la página activa.
- Cards con `role="list"` / `role="listitem"`, `tabindex="0"` para foco, y `aria-label` con el título de la oferta.
- Iconos decorativos con `aria-hidden="true"` (Material Symbols en badges, botones, etc.).
- Info de resultados con `aria-live="polite"` para anunciar cambios de paginación.
- Focus-visible con `outline: 2px solid var(--primary)` en inputs, botones, checkboxes y tabs.
- Touch targets ≥ 44×44px en: `.btn-ver` (mínimo 44×44px), `.checkbox-tabla` (18×18px visual + 13px margin = 44px hit area), botones bulk (min-height 44px), botones paginador cards (44×44px).
- Input de búsqueda con min-height 44px para touch.
- Overflow horizontal con scroll controlado en tablet (`overflow-x: auto`) sin romper layout.
- Vista cards (mobile): encabezado compacto, cards con padding reducido, footer con flex-wrap, paginador compacto.

### DetalleOferta (presentational)

Archivo: `frontend/src/app/componentes/detalle-oferta/`

| Característica | Detalle |
|---------------|---------|
| Selector | `app-detalle-oferta` |
| Imports PrimeNG | DialogModule, TagModule, ButtonModule |
| Inputs | `oferta: Oferta | null` |
| Model | `visible: boolean` (bidireccional con `model()`) |

**Comportamiento:**
- Muestra un diálogo PrimeNG con todos los datos de la oferta.
- `model()` permite que el padre controle la visibilidad del diálogo con binding bidireccional.
- `abrirEnPagina()`: abre la URL de la oferta en una nueva pestaña con `noopener,noreferrer` (seguridad).
- **Trazabilidad temporal de detección (Issue #19):**
  * Presenta de forma diferenciada la **Primera detección** (`fecha_extraccion`) y la **Última detección** (`fecha_ultima_extraccion`) cuando la oferta ha reaparecido en extracciones posteriores (`tieneReaparicion(oferta)`).
  * Preserva además la fecha original de publicación (`fecha_publicacion`) distinguiendo fechas aproximadas de fechas exactas.
- **Matching explicable (#17):**
  * Presenta el score como **Compatibilidad estimada** (nunca como probabilidad de contratación).
  * Si hay desglose (`explicacion_evaluacion`), organiza las evidencias en:
    - **A favor del match:** requisitos cumplidos con evidencias del aviso y del perfil.
    - **En contra del match:** requisitos no cumplidos y exclusiones obligatorias activadas.
    - **Por confirmar:** requisitos inciertos o no verificables en extractos.
  * Si no hay desglose, muestra «No hay un desglose de requisitos disponible para esta oferta.», sin atribuirle una evaluación histórica. Cuando corresponde rotular una razón guardada sin resultado laboral, usa «Información registrada:».
  * Muestra la solicitud de reevaluación, el aviso insuficiente o el fallo a partir del último intento informado. Esos avisos no reemplazan una decisión válida ni activan la reevaluación por sí solos.
- **Edición manual de descripción (#17):**
  * Informa procedencia y completitud (`Extracto parcial de tarjeta`, `Descripción manual`, `Descripción completa`).
  * Botón **Completar descripción** para pegar el texto completo.
  * Valida longitud (20 a 50.000 caracteres), previene pérdidas conservando el borrador ante error de red y permite cancelar sin mutar los datos guardados.

**Accesibilidad y responsive:**
- `p-dialog` con `aria-labelledby="detalle-titulo"` apuntando al título visible de la oferta (`id="detalle-titulo"`).
- Ancho responsivo: `min(680px, calc(100vw - 32px))` en desktop, `100vw` fullscreen en mobile (≤768px) via `[breakpoints]`.
- Botones de footer con `aria-label` descriptivo, `aria-hidden="true"` en iconos decorativos.
- Touch targets ≥ 44×44px en botones (`min-height`).
- Focus-visible con outline de 2px y `--focus-ring-color`.
- Mobile (≤768px): tipografía reducida, botones full-width, padding compacto, `max-height` reducido en descripción.
- Tablet (769–1024px): ajustes menores de tipografía en salario.

### Preferencias: perfil confirmado para IA (issue #8)

En `paginas/preferencias/` muestro **Qué perfil usa la IA**, una vista de solo lectura
recibida como `datos.perfil_efectivo` por GET/PUT `/api/preferencias`. Presento candidato,
tecnologías/evidencia, idiomas, preferencias de búsqueda y políticas obligatorias
por separado, con etiquetas legibles, sin reconstruir el prompt ni interpretar otros
hechos. Los roles objetivo son preferencias, no experiencia acreditada. Conservo
íntegras las políticas del backend: editar exclusiones adicionales o texto personalizado
no las desactiva. Si falta la representación, informo su ausencia sin inventarla.

Comparo el formulario con su última carga confirmada para anunciar **Cambios sin guardar**;
la vista continúa mostrando el perfil persistido. Después de guardar reemplazo tanto
los valores del formulario como la vista con la respuesta del servidor. Consultar o
guardar esta vista no llama a DeepSeek. El contrato tipado está en
`modelos/preferencia.model.ts`; excluyo `perfil_efectivo` del tipo actualizable.

Conservo listas vacías, cero años y nivel tecnológico `ninguno`. No repueblo tecnologías
ni roles al cargar o guardar: las sugerencias requieren un botón explícito. El stack
se deriva del detalle editado incluso si queda vacío. Comparo los controles con su
última carga para enviar solamente campos modificados: un detalle ausente/null no se
convierte en `[]`/`{}` al editar otro campo, ni borro los datos legacy compatibles.
Registro las acciones explícitas de tecnologías/roles aunque terminen nuevamente en
`[]`; «Vaciar tecnologías y stack» confirma esa eliminación incluso sin detalle inicial.
Borrar el resumen de idiomas envía `idioma_candidato: null`; los niveles detallados
editados se envían aunque queden vacíos. No completo inglés, seniority o años
ausentes con datos personales de ejemplo. Conservo el texto personalizado exactamente,
incluidos espacios y saltos de línea, como criterio adicional que no reemplaza hechos.
Al analizar otro CV descarto la extracción y preguntas anteriores antes de validar la
carga o consultar el backend. Si falla, muestro su mensaje `error` (o un mensaje breve
si no existe), sin permitir aplicar una sugerencia obsoleta. La vista previa tolera
listas ausentes en una extracción parcial sin materializarlas en el resultado.
Al cambiar archivo limpio la vista previa, preguntas de importación y avisos; invalido
respuestas de solicitudes anteriores, tanto éxito como error, sin detener el indicador
de un análisis posterior. Al aplicar una extracción sin ambos campos `preguntas` y
`preguntas_perfil_pendientes`, conservo las preguntas pendientes existentes. Un `[]`
explícito permite limpiarlas; si vienen ambos campos, priorizo `preguntas_perfil_pendientes`.
La revisión de borrador, notas e identidad de preguntas se amplía en #11, según el apartado siguiente.

Al aplicar un CV conservo roles objetivo, modalidad, zonas, disponibilidad, salario, términos,
exclusiones, palabras clave y plataformas existentes; continúo con el mapeo acotado de hechos, sin
agregar otro importador ni editor.

Las pruebas de componente cubren edición, aviso, respuesta persistida de guardado y
recarga, eliminaciones, cero/ninguno, información ausente, texto exacto y conservación
de criterios laborales al importar. Las pruebas HTTP verifican el transporte intacto
de la representación autoritativa en GET/PUT.

### Revisión aislada de importación CV (issue #11)

Edito lectura, escritura, conversación, comprensión oral y regla de idiomas por separado;
no infiero niveles del resumen libre. Parto de los valores confirmados y puedo rechazar
el detalle propuesto para conservar el actual. Rechazo tecnologías por fila únicamente
en el borrador: una propuesta rechazada no borra hechos confirmados, y los nombres
vacíos no se aplican. Para borrar un hecho confirmado uso la edición manual del formulario.
La acción de soporte agrega su palabra clave al reemplazo ya aceptado, sin recuperar
palabras descartadas ni modificar experiencia.

Copio la extracción validada a un único borrador revisable; no edito la respuesta de
DeepSeek ni el formulario mientras respondo preguntas. Edito textos, niveles,
importancia, aliases y evidencia desde esa revisión. Conservo los niveles tecnológicos
ya confirmados como punto de partida; la propuesta no los sobrescribe por sí sola.
Aplico los valores revisados, incluso textos vaciados, sin reiniciar preguntas desde
la extracción. **Aplicar al formulario no guarda**: sigo usando Guardar preferencias.

Asigno un UUID local nuevo por pregunta y revisión. El template y los eventos usan esa
identidad, no `campo` ni índices de listas filtradas. Distingo `pendiente`, `respondida`
(respuesta sin aplicar hechos), `aplicada` (acción explícita sobre el borrador),
`ignorada` (sin respuesta ni nota) y `nota` (nota conservada e ignorada como acción).
Guardo respuesta, nota, identidad y estado en `preguntas_perfil_pendientes`, incluyendo
preguntas resueltas; después de guardar y recargar muestro sus textos. No hay migración.

Las acciones muestran su alcance antes de ejecutarse: Docker cambia solo su nivel a
básico; salario quita solo el filtro salarial; soporte agrega solo una palabra clave
positiva. React Native y las respuestas libres no inventan experiencia: requieren
edición explícita de los hechos del borrador. Salario y palabras clave positivas también
admiten confirmación explícita de reemplazo desde controles etiquetados. El salario
normalizado a null por ausencia conserva el manual, salvo esa decisión explícita.
Roles, búsqueda, modalidad, zonas, disponibilidad, exclusiones, plataformas y años reales
siguen protegidos; el resumen **Se agregará / Se modificará / Se conservará** lo comunica.

Cancelar descarta todo el estado temporal e invalida respuestas HTTP tardías, sin
restaurar ni pisar ediciones manuales previas. Preservo el contrato #10: preguntas
omitidas conservan las existentes, `[]` explícito las limpia y
`preguntas_perfil_pendientes` tiene precedencia. Rechazo null en cualquiera de los arrays.
La vista del perfil IA continúa siendo exclusivamente la respuesta persistida del
backend; un guardado fallido no confirma el borrador. Las pruebas focalizadas recorren
clics DOM con preguntas mezcladas/duplicadas, edición de Docker, notas, cancelación,
salario/experiencia, omisión/null/vacío y solicitudes obsoletas. El roundtrip HTTP con
servicio real y las suites completas corresponden a T2.

### Reevaluación seleccionada (issue #9)

Muestro el aviso de perfil cambiado únicamente cuando PUT `/api/preferencias` confirma
`cambio_criterios: true`. Los cambios sin guardar y los guardados irrelevantes no crean
invalidaciones ni ejecutan IA. Conservo el aviso de cambios sin guardar y la vista del
perfil persistido de #8. El enlace abre `/?reevaluar=1`, la ruta del dashboard, sin iniciar
ninguna evaluación ni seleccionar ofertas automáticamente.

En esa vista incluyo todos los estados de evaluación, también rechazadas y ofertas
históricas que cumplen la ventana de **30 días**. El dashboard y la tabla aplican la
misma regla (#122): usan `fecha_ultima_extraccion ?? fecha_extraccion` y admiten el
límite exacto de 30 días. Si la última detección es `null` o está ausente, se usa la
primera; una fecha presente pero inválida no habilita la reevaluación. Así, una oferta
puede volver a entrar en la ventana al reaparecer, sin cambiar las fechas de primera
detección ni de publicación que se muestran.

Sincronizo desde el servidor antes de habilitar selección; no calculo vigencia desde el
formulario ni confío en un caché local anterior. Tabla y cards muestran texto:
**Evaluación actual**, **Evaluación anterior** o **Vigencia desconocida**; las pendientes
indican **Sin evaluación**. El filtro de plataforma continúa disponible.

Reutilizo los checkboxes de tabla y cards y pido confirmación explícita con cantidad,
alcance (últimos 30 días por defecto o historial completo explícito), ventana de detección,
perfil guardado, desglose de postuladas/descartadas incluidas y aviso de posibles llamadas pagas.
La selección de reevaluación se conserva **por ID en todo el conjunto filtrado** al cambiar
de página, ordenar o redimensionar entre tabla y cards:
- El checkbox de encabezado de página selecciona/desmarca únicamente esa página sin perder
  selecciones de otras páginas.
- La barra superior de selección filtrada ofrece **«Seleccionar todas las ofertas filtradas (N)»**,
  contador total, un único control de limpieza global (**«Limpiar selección»** / **«Deseleccionar todas»**)
  y aviso accesible de cuántas ofertas se excluyeron tras concluir la lectura completa del alcance.
  Mientras la sincronización está en curso (`revalidacionPausada`), no se excluyen IDs por ausencia
  en un bloque intermedio.
- Las acciones masivas de estado de postulación quedan aisladas a los IDs seleccionados visibles
  en la página actual (`idsAccionMasivaPagina`), sin afectar selecciones de otras páginas: tanto el
  cierre exitoso, la conciliación parcial como el botón `X` (**«Quitar selección de esta página»**)
  sólo operan sobre los IDs enviados o visibles de esa página.

El filtro **«Incluir historial completo (más de 30 días)»** es explícito y opt-in; por defecto
se mantiene la ventana reciente de 30 días. Al leer historial completo no se sobrescribe el caché
local de 30 días.

Envío solamente `{ ids: [...] }` (y `alcance: 'completo'` únicamente cuando se activó), sin
preferencias ni scraping. El backend conserva su límite interno de **1–200 IDs por petición**:
si la selección supera 200 ofertas, `PanelControl` encadena grupos secuenciales de hasta 200 IDs
bajo una sola operación y confirmación, con progreso global acumulado (`Grupo k/M`), sin duplicados,
sin paralelismo y sin reejecutar ofertas ya procesadas. Un fallo aislado permite continuar al
siguiente grupo conservando resultados previos; un `corte_global`, error HTTP entre grupos o
cancelación detiene la cadena e informa cuántas ofertas de grupos restantes quedaron sin iniciar.

Reutilizo progreso y cancelación de `PanelControl`. Inicio polling solamente después
de una aceptación real; para una selección rechazada con 400/409 muestro el error,
sin polling ni éxito ficticio. Bloqueo inicio en demo y ante evaluación, ciclo o scraping
local en curso. Al finalizar vuelvo a sincronizar resultados y firmas, también ante
error o cancelación; no anuncio esos cierres como éxito. El panel muestra un aviso
accesible y cantidades de resultados actualizados/pendientes. Consumo `estado`,
`mensaje_error`, `procesadas` y `pendientes` como campos opcionales del progreso,
con fallback para backends anteriores; detengo polling y libero el estado ocupado.
Tabla y cards muestran el error técnico separado del último resultado válido conservado,
no presentan el marcador interno de reset como error. Las acciones manuales de
postulación conservan su flujo habitual.

El test `paginas/dashboard/reevaluacion-flujo.spec.ts` recorre componentes y router reales
con servicios HTTP reales y respuestas sintéticas (`HttpTestingController`): guardar,
aviso, navegación, selección de una oferta reaparecida, cancelación sin POST, confirmación
con un único envío de IDs y refresco de resultados sin modificar el seguimiento manual.
También cubro cards, legado, límites, demo y errores. `utils/recencia-reevaluacion.spec.ts`
comprueba la prioridad de la última detección, el respaldo a la primera y el límite exacto.

## Flujo de datos

```
Dashboard (container)
├── cargarDatos() → OfertasService → API → signals
│
├── PanelControl → (accionCompletada) → Dashboard.cargarDatos()
│   ├── ScrapingService → API scraping
│   ├── EvaluacionService → API evaluación
│   └── AutomatizacionService → API cron
│
├── TablaOfertas ← [ofertas], [cargando]
│   └── (ofertaSeleccionada) → Dashboard.mostrarDetalle()
│
└── DetalleOferta ← [oferta], [(visible)]
```

## Convenciones Angular

- **Signals** en vez de decoradores `@Input()`/`@Output()`: usa `input()`, `output()`, `model()`, `signal()`.
- **`inject()` en vez de constructor injection**: patrón moderno de Angular.
- **Standalone components**: todos los componentes importan sus dependencias directamente (sin NgModules).
- **Lazy loading**: el Dashboard se carga bajo demanda con `loadComponent()`.

## Documentos relacionados

- [Arquitectura](arquitectura.md) — Patrón container-presentational, estructura de carpetas.
- [API REST](api-rest.md) — Endpoints que consumen los servicios Angular.
- [Evaluación IA](evaluacion-ia.md) — Contexto de lo que muestra el tag de estado.
- [Automatización](automatizacion.md) — Cómo el Panel de Control controla el cron.

## Accesibilidad y Responsive

### Patrones globales de accesibilidad

- **`:focus-visible`**: Todos los elementos interactivos (botones, links, inputs, selects, toggle switches, componentes PrimeNG) muestran un outline visible de 2px al recibir foco por teclado. Implementado en `styles.css` con tokens `--focus-ring-color`, `--focus-ring-width`, `--focus-ring-offset`.
- **`prefers-reduced-motion`**: Cuando el usuario tiene preferencia de movimiento reducido en su sistema operativo, se desactivan todas las animaciones y transiciones. Spinner y botones de carga también se desactivan.
- **Touch targets**: Los botones del topbar y formularios principales cumplen con un mínimo de 44×44px (`--touch-target` token en `:root`). El botón de tema del acceso cumple 44×44px, Google tiene `min-height: 66px` (61px hasta 960px, 56px hasta 680px) y demostración tiene `min-height: 54px` (49px hasta 680px).

### ARIA landmarks implementados

| Elemento | Rol ARIA | Ubicación |
|----------|----------|-----------|
| Sidebar (nav) | Navegación principal en escritorio; diálogo modal «Menú de navegación» al abrirlo en ancho compacto | `app.html` |
| Topbar (header) | `role="banner"` | `app.html` |
| Contenido principal (main) | `role="main"` | `app.html` |
| Banner modo demo | `role="status"` + `aria-live="polite"` | `app.html` |
| Login main | `role="main"` | `login.html` |
| Secciones preferencias | `aria-labelledby` apuntando al label de sección | `preferencias.html` |
| Toast (p-toast) | `aria-live="polite"` | `preferencias.html` |

### Iconos decorativos

Todos los iconos `material-symbols-outlined` puramente decorativos tienen `aria-hidden="true"` para que los lectores de pantalla no los anuncien. Los iconos funcionales (como los del sidebar) ya tienen texto visible junto a ellos.

### Responsive breakpoints

| Rango | Lateral compartido | Margen y relleno horizontal del contenido | Barra superior |
|-------|--------------------|------------------------------------------|----------------|
| ≥1221 px | Fijo (256 px) | 256 px, 2 rem | Desplazada 256 px |
| 1025–1220 px | Diálogo a demanda | 0, 2 rem | Marca y botón Menú |
| 769–1024 px | Diálogo a demanda | 0, 1,5 rem | Marca y botón Menú |
| ≤768 px | Diálogo a demanda | 0, 1 rem | Marca y botón Menú |

### Tokens CSS utilizados en este dominio

```css
:root {
    --bp-mobile: 768px;
    --bp-tablet: 1024px;
    --touch-target: 44px;
    --focus-ring-color: var(--acento);
    --focus-ring-width: 2px;
    --focus-ring-offset: 2px;
}
```

### Bug fix: variable CSS rota

Se eliminaron todas las referencias a `--color-primario` y `--color-texto-secundario` (tokens inexistentes en el design system) y se reemplazaron por `--primary` y `--on-surface-variant` respectivamente. Esto afectó:
- `login.css`: Botón de invitado y su `:hover`.
- `preferencias.css`: Aviso de modo demo (fondo, borde, texto).
