# PLANIFICACION.md — Hoja de ruta del proyecto Busca Empleos

## Estado vigente

Actualizado el 02/01/2027 (ART).

Referencia de la revisión: [master@723e24e](https://github.com/marcostoledo96/busca_empleos/commit/723e24e2630daf216f5019e835987d9056f2c7a8).

Busca Empleos cuenta con una [API REST](docs/api-rest.md) en Node.js/Express y un
[dashboard Angular](docs/frontend.md) para extraer y filtrar ofertas, consultar
el historial, seguir postulaciones, importar el CV y generar una plantilla
imprimible. La persistencia utiliza [PostgreSQL en Railway](AGENTS.md#8-base-de-datos).
La [evaluación](docs/evaluacion-ia.md) mantiene a DeepSeek como único evaluador
laboral sobre cada oferta válida, sin vetos automáticos del programa
(`evaluacion-v36`: controles estructurales mínimos, normalización determinista
de motivos, semántica de afinidad `p` de 0 a 100 sin manipulación por código,
caché versionada e historial preservado). Las señales determinísticas son
consultivas; los fallos técnicos se distinguen del rechazo y no invalidan una
decisión válida previa. El catálogo, los presupuestos y los contratos vigentes
se describen en la documentación de evaluación, no en este resumen.

La prioridad vigente del producto es mantener el **uso personal fiable** con
**DeepSeek**, sin proyectar infraestructura multiusuario.

### Entregas integradas y evidencia

- [#150](https://github.com/marcostoledo96/busca_empleos/issues/150):
  revisar fallos y seleccionar ofertas antes de reevaluar; integrado en
  [`0dd7006`](https://github.com/marcostoledo96/busca_empleos/commit/0dd70068274b40bd199a7714fd60aef130bc6a7e).
  La PR #151 se cerró administrativamente tras confirmar los 18 archivos del
  candidato idénticos al commit integrado; no hubo otro merge.
- [#193](https://github.com/marcostoledo96/busca_empleos/issues/193) /
  [PR #195](https://github.com/marcostoledo96/busca_empleos/pull/195)
  ([`fedb7c9`](https://github.com/marcostoledo96/busca_empleos/commit/fedb7c96a56596488ec73775c40b68c76334e086)):
  fiabilidad técnica de DeepSeek y conservación de decisiones válidas.
- [#196](https://github.com/marcostoledo96/busca_empleos/issues/196) /
  [PR #197](https://github.com/marcostoledo96/busca_empleos/pull/197)
  ([`97b356f`](https://github.com/marcostoledo96/busca_empleos/commit/97b356fc39e5f672f660fa07cb811851814c8d3b)):
  contrato compacto de evaluación.
- [#194](https://github.com/marcostoledo96/busca_empleos/issues/194) /
  [PR #198](https://github.com/marcostoledo96/busca_empleos/pull/198)
  ([`0b8a876`](https://github.com/marcostoledo96/busca_empleos/commit/0b8a8767b24212ad8d88500a5e2e848699e2c5e5)):
  evaluación de vacantes válidas sin vetos laborales del programa.
- [#172](https://github.com/marcostoledo96/busca_empleos/issues/172) /
  [PR #199](https://github.com/marcostoledo96/busca_empleos/pull/199)
  ([`14cc901`](https://github.com/marcostoledo96/busca_empleos/commit/14cc9010cda6c741debc7f8be643938e6353153b)):
  recuperación de cobertura y cierre durable del ciclo de scraping.
- [#182](https://github.com/marcostoledo96/busca_empleos/issues/182) /
  [PR #200](https://github.com/marcostoledo96/busca_empleos/pull/200)
  ([`9033746`](https://github.com/marcostoledo96/busca_empleos/commit/903374670c724ade89c06f1dc5d755dd0f11f4d8)):
  unificación visual (Mesa de revisión A).
- [#201](https://github.com/marcostoledo96/busca_empleos/issues/201) /
  [PR #202](https://github.com/marcostoledo96/busca_empleos/pull/202)
  ([`b983b8a`](https://github.com/marcostoledo96/busca_empleos/commit/b983b8a2bfef6f5a3286254c75fbdfa9c9447894)):
  Preferencias 01 Línea y reflujo móvil.
- [#204](https://github.com/marcostoledo96/busca_empleos/issues/204) /
  [PR #206](https://github.com/marcostoledo96/busca_empleos/pull/206) integrada en
  [`9e8b306`](https://github.com/marcostoledo96/busca_empleos/commit/9e8b30649cd273a7e792f7eaad64012255e60845)
  (HEAD [`50b2293`](https://github.com/marcostoledo96/busca_empleos/commit/50b22932a0ef203b764ad5189874bf15cacddfb1)):
  simplificación del contrato compacto (`evaluacion-v35`), retiro de la guardia
  semántica duplicada, corte de lote ante `Retry-After` excedido y
  observabilidad opaca.
- [#207](https://github.com/marcostoledo96/busca_empleos/issues/207) /
  [PR #209](https://github.com/marcostoledo96/busca_empleos/pull/209) integrada en
  [`077a66d`](https://github.com/marcostoledo96/busca_empleos/commit/077a66d23732fda13af79854b1dfa52416505b25)
  (HEAD [`c5066cd`](https://github.com/marcostoledo96/busca_empleos/commit/c5066cdc718ee5909c8095c7908dfc070317891b)):
  selección persistente multipágina, alcance reciente/completo y reevaluación
  filtrada encadenada por grupos de hasta 200 ofertas con `ejecucion_id`.
- [#208](https://github.com/marcostoledo96/busca_empleos/issues/208) /
  [PR #210](https://github.com/marcostoledo96/busca_empleos/pull/210) integrada en
  [`a513a70`](https://github.com/marcostoledo96/busca_empleos/commit/a513a7048f6b5b2ee01f0f202f501918f5f900c9)
  (HEAD [`5a6208a`](https://github.com/marcostoledo96/busca_empleos/commit/5a6208a143166dc3c49c1cb5e2b58979e7cdaaa8)):
  normalización determinista de motivos legibles (`evaluacion-v36`, hasta 500
  caracteres, subcausas cerradas y correctivo con invarianza de `m`/`p`) y
  semántica de afinidad laboral 0 a 100 sin manipulación por código.
- [#211](https://github.com/marcostoledo96/busca_empleos/issues/211) /
  [PR #212](https://github.com/marcostoledo96/busca_empleos/pull/212) integrada en
  [`723e24e`](https://github.com/marcostoledo96/busca_empleos/commit/723e24e2630daf216f5019e835987d9056f2c7a8)
  (HEAD [`ccfb658`](https://github.com/marcostoledo96/busca_empleos/commit/ccfb658c00a8d81009200b93f333a3d9151073f2)):
  rediseño del acceso `/login`; **el diseño realmente aprobado e integrado es
  Pliegue R4 + Cubierta R3** (no Prensa R2, que quedó sólo en el título
  histórico de la issue y de la PR).
- #91 y #94 están cerradas. La PR #167 se cerró como redundante porque su
  bloque del despertador ya estaba íntegro en `AGENTS.md` de `master`.

La integración y las pruebas sintéticas registradas no demuestran
disponibilidad actual de proveedores, costos, despliegue verificado en Railway
de `evaluacion-v36` ni resultados reales de producción. Esta actualización
documental no ejecutó builds, suites, evaluaciones ni scraping.

### Backlog abierto y prioridad

| Estado | Referencia | Decisión |
| --- | --- | --- |
| Prioridad P1 (conciliación en curso) | [#205](https://github.com/marcostoledo96/busca_empleos/issues/205) | A cargo de Rocky y del Work que auditó las 183 decisiones. Recuperación 183/191 acreditada en GitHub tras #206 ([validación](https://github.com/marcostoledo96/busca_empleos/issues/205#issuecomment-8281623018), [conciliación](https://github.com/marcostoledo96/busca_empleos/issues/205#issuecomment-8306403769)); comprobación previa reportada por Rocky en la aplicación (02/01, 00:56 ART) de que los 8 fallos residuales dejaron de figurar como fallos o pendientes, aún sin documentación formal en GitHub. Pendiente reconciliar esa comprobación con el despliegue de #210 y revisar los 11 diagnósticos y casos laborales dudosos; permanece abierta sin cierre administrativo hasta completar esa evidencia o autorización expresa. |
| Docs en curso | [PR Draft #203](https://github.com/marcostoledo96/busca_empleos/pull/203) | Actualización documental vigente de `PLANIFICACION.md` en Draft hacia `master`. |
| En pausa | [#98](https://github.com/marcostoledo96/busca_empleos/issues/98) | Núcleo MCP de solo lectura; conservar [Draft #101](https://github.com/marcostoledo96/busca_empleos/pull/101). |
| En pausa | [#99](https://github.com/marcostoledo96/busca_empleos/issues/99) | Consulta autenticada local para Codex/Pi; depende de #98. |
| En pausa | [#100](https://github.com/marcostoledo96/busca_empleos/issues/100) | Búsqueda GetOnBrd simulada; depende de #98 y #99. |
| Postergada | [#88](https://github.com/marcostoledo96/busca_empleos/issues/88) | Google Jobs; no reactivar sin decisión explícita de costos y utilidad. La PR #89 se cerró sin integrar. |

Mantener DeepSeek y el foco en uso personal fiable sin proyectar
infraestructura multiusuario. No reactivar, retargetear ni integrar el MCP ni
reabrir Google Jobs sin autorización expresa.

### Conciliación operativa pendiente (#205)

- **Lote del 01/01/2027 (208 ofertas):** la extracción normal del 31/12/2026 ya
  se completó y la evaluación inicial (`evaluacion-v34`) produjo 6 rechazos
  válidos (conservados sin reevaluar), 191 fallos técnicos
  (`RESPUESTA_INVALIDA`) y 11 diagnósticos sin decisión (6 perfil por confirmar,
  5 aviso insuficiente).
- **Recuperación acreditada tras #204 / PR #206 (`evaluacion-v35`):** el
  01/01/2027 a las 10:03 ART se reevaluaron únicamente los 191 fallos técnicos
  sin scraping ni otros lotes ([comentario de validación](https://github.com/marcostoledo96/busca_empleos/issues/205#issuecomment-8281623018)):
  183/191 resueltas (95,8 %: 2 aprobaciones y 181 rechazos) y 8 errores
  residuales `motivo_invalido`. En total quedaron **189/208 decisiones válidas
  acreditadas**.
- **Calidad independiente registrada en #208:** de 181 rechazadas, 180 tuvieron
  puntaje superior a ambas aprobadas (151 >= 90 %, 101 >= 95 %, mediana 95 %);
  esa señal motivó el ajuste de semántica `p` en #208 / PR #210. Además se
  identificaron 3 rechazos con coincidencias parciales para revisión laboral.
- **Comprobación previa reportada en la aplicación (aún no documentada en GitHub):**
  Rocky informó haber comprobado en la aplicación el 02/01/2027 a las 00:56 ART
  que los 8 fallos residuales habían dejado de figurar como fallos o pendientes.
  Esta observación operativa previa se distingue expresamente de la evidencia
  formal en GitHub, donde todavía no consta el registro conciliado del despliegue
  de `evaluacion-v36` ni el desenlace verificado de esos 8 casos.
- **Conciliación pendiente (a cargo de Rocky y su Work, sin cierre de #205):**
  el Work que ya auditó las 183 decisiones reconciliará esa comprobación previa
  con el despliegue efectivo de #210 (`a513a70`, `evaluacion-v36`) y la escala
  real de `p`, y revisará los 11 diagnósticos sin decisión y los casos laborales
  dudosos (3 rechazos con coincidencia parcial). #205 permanece abierta sin
  repetir evaluaciones, scraping ni consultas productivas desde esta PR
  documental; toda ejecución real adicional requiere autorización expresa.

### Siguiente etapa recomendada (sujeta a decisión del propietario)

Una vez resuelta la conciliación de #205, se recomienda evaluar por separado
**ampliar las fuentes de búsqueda de ofertas, incluidas páginas de carreras de
empresas objetivo**, priorizando cobertura útil para uso personal fiable con
DeepSeek como evaluador y sin proyectar infraestructura multiusuario. Esta es
sólo una recomendación de etapa futura: **no se implementa ni se crean issues
nuevas** ni se modifican las fuentes activas sin decisión expresa del
propietario.

---

## Fases de desarrollo

> **Plan histórico:** desde la [fase 0](#fase-0--setup-del-proyecto) hasta la
> [fase 7](#fase-7--polish-y-cierre), con su orden original, se conserva el plan
> inicial. Sus tareas y entregables no constituyen un checklist de avance ni una
> validación de producción. Para el estado actual, ver [Estado vigente](#estado-vigente).

### Fase 0 — Setup del proyecto

**Objetivo:** Tener el proyecto inicializado con todas las herramientas listas.

**Tareas:**

1. Crear estructura de carpetas del backend.
2. Inicializar el proyecto con `npm init`.
3. Instalar dependencias de producción (express, pg, apify-client, dotenv, cors).
4. Instalar dependencias de desarrollo (jest, nodemon).
5. Configurar `.gitignore` y `.env.example`.
6. Configurar scripts en `package.json` (start, dev, test).
7. Instalar y configurar PostgreSQL localmente.
8. Inicializar Git y hacer primer commit.

**Entregable:** Proyecto con estructura lista, `npm run dev` funcionando
(servidor Express básico) y PostgreSQL accesible.

---

### Fase 1 — Base de datos

**Objetivo:** Tener la tabla de ofertas creada y un módulo de conexión funcionando.

**Dependencia:** Fase 0.

**Tareas:**

1. Crear el módulo de conexión a PostgreSQL (`src/config/base-datos.js`).
2. Diseñar el esquema de la tabla `ofertas`:
   - id, titulo, empresa, ubicacion, modalidad, descripcion, url, plataforma,
     estado_evaluacion, razon_evaluacion, fecha_extraccion.
3. Crear el script SQL para la tabla.
4. Crear el modelo `src/modelos/oferta.js` con funciones de inserción y consulta.
5. Escribir tests para el módulo de conexión y las queries.

**Entregable:** Tabla creada en PostgreSQL, módulo de conexión funcionando, tests pasando.

---

### Fase 2 — Scraping con Apify

**Objetivo:** Poder extraer ofertas de LinkedIn y Computrabajo y guardarlas en la BD.

**Dependencia:** Fases 0 + 1.

**Tareas:**

1. Crear `src/config/apify.js` con la configuración del cliente Apify.
2. Crear `src/servicios/servicio-scraping.js` con funciones para ejecutar Actors.
3. Implementar extracción de LinkedIn (buscar el Actor adecuado en Apify Store).
4. Implementar extracción de Computrabajo.
5. Normalizar los datos de ambas plataformas a un formato unificado.
6. Guardar las ofertas normalizadas en la base de datos.
7. Escribir tests para los servicios de scraping.

**Entregable:** Ejecutar scraping manualmente desde un script, ver ofertas en la BD.

---

### Fase 3 — Evaluación con IA (DeepSeek)

**Objetivo:** Evaluar cada oferta contra mi perfil y marcar si es match o no.

**Dependencia:** Fases 1 + 2.

**Tareas:**

1. Crear `src/config/deepseek.js` con la configuración del cliente HTTP.
2. Crear `src/servicios/servicio-evaluacion.js`.
3. Diseñar el prompt que recibe la oferta y el perfil, devuelve match/no-match con razón.
4. Implementar la lógica: tomar ofertas sin evaluar, enviarlas a DeepSeek, guardar resultado.
5. Manejar rate limits y errores de la API.
6. Escribir tests.

**Entregable:** Ofertas evaluadas automáticamente con resultado y razón en la BD.

---

### Fase 4 — API REST

**Objetivo:** Exponer endpoints para que el frontend consuma los datos.

**Dependencia:** Fases 1, 2 y 3.

**Tareas:**

1. Configurar Express en `src/index.js` con middleware (cors, json, manejo de errores).
2. Crear rutas:
   - `GET /api/ofertas` — Listar ofertas (con filtros: estado, plataforma).
   - `GET /api/ofertas/:id` — Detalle de una oferta.
   - `POST /api/scraping/ejecutar` — Disparar un scraping manualmente.
   - `POST /api/evaluacion/ejecutar` — Disparar evaluación manualmente.
   - `GET /api/estadisticas` — Resumen (total, aprobadas, rechazadas).
3. Crear controladores para cada grupo de rutas.
4. Implementar middleware de manejo de errores centralizado.
5. Escribir tests para los endpoints.

**Entregable:** API REST funcional, probada con curl o Postman.

---

### Fase 5 — Frontend (Angular)

**Objetivo:** Dashboard web para ver las ofertas aprobadas y gestionar el scraping.

**Dependencia:** Fase 4.

**Tareas:**

1. Crear el proyecto Angular con `ng new frontend`.
2. Configurar servicio HTTP para consumir la API del backend.
3. Crear página principal: lista de ofertas aprobadas con detalles.
4. Crear panel de control: botones para ejecutar scraping y evaluación.
5. Crear vista de estadísticas.
6. Estilizar con CSS.
7. Escribir tests de componentes.

**Entregable:** Dashboard funcional conectado al backend.

---

### Fase 6 — Automatización

**Objetivo:** Que el scraping y la evaluación corran solos periódicamente.

**Dependencia:** Fases 2, 3 y 4.

**Tareas:**

1. Implementar un cron/scheduler (node-cron o similar) en el backend.
2. Configurar frecuencia (ej: cada 12 horas).
3. Ejecutar scraping → evaluación → log de resultados.
4. Manejo de errores: si falla el cron, logear y reintentar.
5. Escribir tests.

**Entregable:** El sistema extrae y evalúa ofertas automáticamente.

---

### Fase 7 — Polish y cierre

**Objetivo:** Pulir, documentar y dejar el proyecto presentable.

**Dependencia:** Todas las fases anteriores.

**Tareas:**

1. Crear `README.md` con descripción, setup, uso y screenshots.
2. Revisar seguridad: variables de entorno, queries parametrizadas, validación de inputs.
3. Dockerizar (opcional): `docker-compose.yml` para levantar backend + PostgreSQL.
4. Revisión general de código y limpieza.

**Entregable:** Proyecto completo, documentado y funcional.

---

## Orden de implementación visual

```
Fase 0 (Setup) → Fase 1 (BD) → Fase 2 (Scraping) → Fase 3 (IA)
                                                          ↓
                                                     Fase 4 (API)
                                                          ↓
                                              Fase 5 (Frontend) + Fase 6 (Cron)
                                                          ↓
                                                     Fase 7 (Polish)
```
