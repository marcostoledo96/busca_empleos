# #172 · Cobertura sin veto por redacción y cierre verificable

Conservo vacantes válidas en español, inglés o mixtas para que DeepSeek evalúe los requisitos reales. El progreso, el correo y el estado en memoria no sustituyen la confirmación del historial. No cambié perfil, decisión de IA, actores, términos, ventanas ni cupos.

## Matriz de comprobación local

Estos recuentos usan **fixtures diferentes de los historiales**. Las altas en esta tabla corresponden al recorrido de ingreso indicado; los fixtures de extracción no acreditan persistencia de sus propias filas. No extrapolo estos casos a producción.

| Fuente / superficie | Muestra sintética y cambio | Límite por verificar por fuente |
| --- | --- | --- |
| **RemoteOK**, con o sin cabecera | 8 crudas válidas → 6 únicas (2 duplicadas). Entre únicas: 1 fecha dentro, 1 fuera, 4 desconocidas; 4 en inglés y 2 mixtas. Quedan 5 tras la ventana → 3 elegibles (antes: 1), 2 sin cupo. Dos consultas en ambos recorridos y cabecera no contabilizada. Un aviso con sus propios términos legales sigue siendo una oferta. | Formato histórico sin cabecera, identidades, fechas y motivos reales de descarte del 28/12. En el caso mixto de esquema, 2 crudas → 1 válida y 1 inválida: resultado parcial, no «vacío». |
| **Remotive**, sobre con o sin metadatos | 5 crudas válidas → 3 únicas (2 duplicadas), 2 fechas dentro y 1 fuera; 1 en inglés y 2 en español. Llegan 2 elegibles (antes: 1), sin pérdida adicional por cupo. El esquema inválido, la lista vacía y la recuperación parcial tienen resultados distintos. | Desglose de coincidencias y fechas del 26/12 y crudos del 28/12. |
| **Indeed** | Preservo el orden de #192: deduplicación → fecha conocida dentro de 30 días (borde inclusivo), o desconocida → cupo. Normalizo cadena y `description.text`. En el caso sólo HTML con fixture, `descripcion` queda vacía y el original permanece en `datos_crudos`. | Sólo corregir el mapeo HTML si aparece el par autorizado que acredite la pérdida de requisitos; no atribuir una falla histórica a ese formato. |
| **Adzuna** | 2 crudas → 2 elegibles, sin otra consulta: 1 extracto de origen intacto, marcado parcial, y 1 descripción ausente. El indicador parcial también llega a la entrada de IA. | Sin un par de textos del mismo aviso y momento no se puede medir recorte de origen frente a pérdida local histórica. |
| **Bumeran** | Mantengo el Actor, la identidad y protección de descripción más rica/edición manual de #190; separo 403 antes/después de ID y los avisos que sobreviven en un dataset parcial. | Vía autorizada y cobertura real, portal de origen indeterminado para lo observado y falta de cargos efectivos. |
| **LinkedIn e ingreso común** | El fixture con un aviso ES y uno EN pasa de 1 a 2 altas sin veto. El resultado mantiene el fallo técnico del Actor cuando lo hay y no inventa el reparto por consulta. | Conciliar con altas/actualizaciones reales antes de estimar cobertura; no atribuir decisiones del lote global a LinkedIn. |
| **Computrabajo y tanda acotada** | La tanda sintética pasa de 7 a 8 elegibles y conserva el tope de 5 altas. Los cortes por proveedor, fecha y cupo siguen separados del ingreso. | Distribución de altas y faltantes reales, sin ejecutar otra tanda. |
| **GetOnBrd y Jooble** | GetOnBrd mantiene 1 entregada con cupo 1 y no salta una primera fila válida por estar en inglés. Jooble mantiene su orden y límite sin descartar por redacción; sigue sujeto a habilitación y guardias vigentes. | No se reactivó ni verificó actividad real de ninguna fuente. |
| **Otras fuentes** | No cambié los adaptadores de Glassdoor ni fuentes inactivas. Se conserva la información de las fuentes anterior y posterior si falla una intermedia. | No extrapolar un fallo de una consulta, fuente o proveedor a todo el ciclo. |

El cupo se aplica en el orden y con el reparto previos. Al entrar ahora un aviso antes descartado, puede ocupar uno de los lugares existentes; no hay llamado o cupo adicional ni desplazamiento ocultado en la muestra.

Las 3 elegibles de RemoteOK y las 2 de Remotive conservan el texto del fixture; la completitud del aviso original no está certificada. Si un duplicado incluye empresa o ubicación de tipo inesperado, conservo el dato crudo, no lo uso como texto normalizado y marco la consulta `parcial` con `respuesta_invalida` si aún hay ofertas útiles. Si no las hay, registro error en vez de «sin resultados». La sonda con 3 registros conserva las 2 identidades válidas (también la posterior al duplicado), sin reintentar. El manejo preexistente de URLs de sólo espacios queda fuera de este delta.

## Evidencia histórica: qué se puede conciliar

Los números siguientes se transcriben de comentarios públicos sanitizados de #172. No son mediciones del nuevo código ni de un ciclo repetido. No tengo las filas, los payloads ni los comprobantes que permitirían cruzar identidad, fecha, texto o factura. **ND** significa no demostrable con ese registro, no cero.

### 26/12 · historial 5

[El registro](https://github.com/marcostoledo96/busca_empleos/issues/172#issuecomment-8116490219) presenta **294 extraídas → 184 elegibles → 118 altas**. Quedan 110 entre extraídas y elegibles y 66 entre elegibles y altas; la diferencia no clasifica duplicados, actualizaciones ni errores de guardado.

| Fuente | Crudos → extraídas → elegibles → altas | Diferencia observada y dato faltante |
| --- | --- | --- |
| Bumeran | 0 → 0 → 0 → 0 | 403 al iniciar el Actor anterior, sin ID: fallo de acceso, no dataset vacío confirmado, cancelación ni prueba de bloqueo del portal. Causa y cobro ND. |
| Remotive | 33 → 0 → 0 → 0 | 33 registros atribuidos al filtro de idioma en ese historial. Identidades únicas, ventana y redacción/requisito de cada aviso ND. |
| RemoteOK | 98 → 0 → 0 → 0 | 98 registros atribuidos al filtro de idioma; cabecera, duplicación entre tags y formato enviado ese día ND. No se pueden sumar ambas fuentes como 131 vacantes únicas perdidas. |
| Indeed | 100 → 100 → 75 → 38 | Diferencias 25 y 37, sin desglose por causa. Los 75 elegibles tenían descripción registrada, no necesariamente completa. La forma sólo HTML no se acreditó en ese historial. |
| Adzuna | 206 → 45 → 19 → 18 | Diferencias 161, 26 y 1 sin asignación exhaustiva por etapa. Los 18 evaluados mostraron texto posiblemente incompleto; la API documenta extractos y no hay pares para atribuir recorte local. |

### 28/12 · ciclo manual en `4966d81`

[El cotejo](https://github.com/marcostoledo96/busca_empleos/issues/172#issuecomment-8147539220) observó inicio a las 07:25:50 ART y **ningún cierre durable acreditado** a las 08:03 ni a las 09:00. El estado visible sugiere interrupción; no acredita salida del proceso, cancelación ni liberación de locks. No se debe inferir el cierre del ciclo desde la fase de IA.

- **Persistencia visible:** 66 primeras detecciones (33 Glassdoor, 22 Bumeran, 9 Computrabajo, 2 Indeed) y 158 reapariciones informadas. Entre las primeras detecciones: 2 aprobadas, 14 rechazadas y 50 sin evaluar al cotejo posterior. Remotive y RemoteOK sin altas **visibles**, sin crudos que permitan atribuir causa. En Bumeran, los enlaces guardados no identifican ZonaJobs como portal de origen.
- **Lote de IA separado:** el tablero mostraba evaluación terminada con errores, 120 resultados actualizados y 11 pendientes de su lote; no se pueden cruzar esos totales con las 66 altas, asignar decisiones por fuente ni estimar tokens o cargos.
- **Indeed:** dos publicaciones con 32 y 46 días pese a ventana de 30. [#192](https://github.com/marcostoledo96/busca_empleos/pull/192) corrige el orden identidad → ventana → cupo y conserva fecha desconocida. No se reinterpreta fecha de detección como publicación.

### Denominadores para un cotejo reproducible

Por fuente y ventana, separar **metadatos** de crudos; registrar **válidos / crudos**, **únicos canónicos / válidos**, y **duplicados = válidos − únicos**. En cada etapa anotar su orden real: fecha conocida dentro (borde inclusivo), conocida fuera y desconocida deben sumar las filas de entrada a esa etapa; el idioma de redacción sólo describe la muestra y no es una salida. Contar limitadas por cupo y elegibles que llegan a ingreso; contrastar altas, actualizaciones y errores con identidades, no sólo totales. Registrar completas, parciales, ausentes y no clasificables por fuente en la misma cohorte, comparando original ya disponible → normalizado → guardado → entrada de IA. Anotar por separado descargas sin resultados, acceso fallido, esquema inválido, límite local y persistencia fallida o no conciliada. Mantener los lotes de IA en otro denominador (enviadas, decididas, no evaluadas, error técnico). Si una etapa no informa sus filas, no usar una resta como diagnóstico.

## Correcciones tras la primera auditoría de Work

El [primer dictamen](https://github.com/marcostoledo96/busca_empleos/pull/199#issuecomment-8210701716) identificó dos pérdidas de información y dos causas de cierre impreciso. Los siguientes resultados son verificaciones locales de las correcciones, no un nuevo dictamen:

| Hallazgo | Qué se comprueba antes de reenviar |
| --- | --- |
| Arranque concurrente | Un segundo arranque no modifica la fila de una ejecución que conserva su bloqueo. Cuando no hay otro titular, la misma conexión que adquiere el lock marca la fila huérfana y lo devuelve. La sonda falló en el HEAD auditado y pasó sobre la corrección en PostgreSQL descartable. |
| Requisitos y residencia de duplicados | Un valor vacío o de otro tipo no borra los literales ya recibidos en `requirements` o `requisitos` ni reemplaza la residencia textual. Si hay dos residencias válidas que discrepan, el mensaje de evaluación presenta ambas observaciones sin conciliarlas. En una sonda de Remotive, dos filas del mismo aviso llegaron a una alta en PostgreSQL y al mensaje con ambos requisitos y residencia intactos, sin enviar el mensaje a DeepSeek. |
| Ventana de RemoteOK | Evalúo la fecha consolidada antes de repartir el cupo. Una fecha conocida antigua no pasa como desconocida; si se observa una fecha vigente para la misma identidad, la atribuyo a la consulta que la acreditó. Conservo el borde y las fechas desconocidas sin otra evidencia. Si una fecha vigente recupera la identidad, mantengo el texto útil de las observaciones sin fecha sin incorporar contenido de las vencidas. El resultado puede quedar debajo del cupo si el corte de peticiones ya dejó tags sin consultar; no abro llamadas adicionales. |
| Causa y conteos del historial | El cierre de contingencia mantiene `interrupcion`. Un fallo antes de confirmar la respuesta conserva los conteos upstream desconocidos en `null`; un vacío confirmado y un ingreso que no llegó a comenzar no se presentan como escrituras inciertas. |

## Correcciones tras la segunda auditoría de Work

El [dictamen R2](https://github.com/marcostoledo96/busca_empleos/pull/199#issuecomment-8217922397) corresponde al candidato anterior. Estas comprobaciones son locales, no un dictamen de Work sobre la corrección.

| Hallazgo R2 | Comprobación sintética |
| --- | --- |
| Remotive admite texto de un duplicado vencido con el cupo lleno | Remotive y RemoteOK resuelven la ventana por identidad antes de elegir la evidencia. El día límite es inclusivo. Una fecha desconocida no rehabilita una identidad vencida; una fecha vigente sí puede confirmarla sin incorporar el contenido vencido. Se prueban ambos órdenes y el cupo lleno sin consultas adicionales. |
| RemoteOK pierde requisitos al fusionar dos avisos vigentes | El mensaje compacto conserva los literales válidos de `requirements` y `requisitos`, incluidas contradicciones. Un valor vacío o malformado no desplaza un requisito válido. No se envía el mensaje a DeepSeek. |
| Remotive confunde espacios distintos con residencias distintas | Los espacios equivalentes conservan un escalar y la validación compacta puede comprobar la cita. Las discrepancias reales se conservan como observaciones sin conciliar; no se usan como prueba de una residencia confirmada. |
| La rehidratación ocupada no retoma la conciliación | En PostgreSQL descartable, la sonda pasa de una huérfana aún `ejecutando` a una fila `interrumpida` antes del siguiente scraping sintético, con el titular anterior intacto. Si falla la actualización o la poda, el ciclo no empieza ni envía correo, libera su reserva y conserva la conciliación pendiente. |

## Verificación local

- **Cobertura:** RED inicial 20 fallos esperados; regresión del duplicado malformado, RED 6 y GREEN 19/19 en el fixture focal. Los dobles distinguen instrucciones laborales del idioma del aviso, errores de formato, de acceso y de persistencia. No simulan compras ni uso real.
- **Cierre:** RED 7 fallos esperados; verificador independiente con 26 focales y 4 sondas adicionales. No se manda correo ni se declara 100 % antes de recibir la confirmación. Un `UPDATE` sin acuse no demuestra que la fila haya quedado abierta: puede haberse aplicado. Un fallo de poda posterior no invalida el acuse. Si fallan ambas señales de cierre, no se reejecuta para comprobarlo.
- **PostgreSQL 15.20 descartable:** migraciones de la base sintética, 256 pruebas de modelos/SQL y 11 contratos HTTP/fuentes con proveedores simulados. Otra conexión recuperó el mismo lock tras descartar la sesión cuyo `unlock` se simuló como rechazado. Sin puerto publicado ni base del host.
- **Chrome/Angular → Express → IndexedDB:** las 3 escenas opt-in admiten ambas altas, conservan el seguimiento previo y diferencian una extracción individual de un ciclo con 2 decisiones sintéticas. La ejecución en la base detectó fixtures obsoletos; se actualizaron los dobles (run de Actor, contrato compacto de IA y proyección persistida), no la UI ni las reglas de decisión.
- **Fuera de alcance:** APIs reales, producción, verificación de credenciales y cargos. No se modificaron los módulos de decisión de #193/#196/#194; su regresión y el estado observado de GitHub se registran en la PR por candidato.

## Validación real posterior · fuera de esta entrega

1. **Primero, sin repetir la corrida:** con aprobación aparte, cotejar exportaciones sanitizadas existentes del titular (marca del ciclo, resultado por fuente/consulta, altas y reapariciones por identidad, cierre del lote IA, cargos/uso de Apify y DeepSeek). Sin abrir credenciales ni obtener fichas nuevas. Si hay pares suficientes, detenerse aquí.
2. **Sólo si falta evidencia y el canal está permitido:** proponer un único ciclo sobre una base aislada y desechable, sin producción, con las fuentes, consultas y cupos vigentes acordados explícitamente y sin reintentos ni llamadas de detalle. Antes de autorizarlo: identificar los Actors y sus cargos mínimos/máximos por ejecución, los máximos de llamadas y tokens de IA y el tope duro verificable del proveedor. Como límite de aprobación a discutir: **USD 5 acumulados**, incluidos mínimos y fallos facturados; no es una estimación ni un permiso. No iniciar si el costo máximo no puede acotarse al límite o no está acreditado el permiso de cada fuente. No sortear un 403 ni reactivar fuentes.
3. **Criterio de éxito y de corte:** cerrar el historial con fecha, estado y métricas por fuente, verificar avisos ya guardados tras una falla parcial e identificar explícitamente los pendientes del lote. Comparar los embudos anteriores por identidad y medir costo por única útil sólo con cargo efectivo comprobado; sin cargo o sin útiles, informar «no estimable». Cortar ante acceso denegado, límite, costo no acotable o fallos que impidan atribución; conservar el cierre/interrupción y no relanzar. Riesgos: cobro mínimo sin ofertas, desfase de datos, evidencias parciales y tratamiento no autorizado de avisos.
