# PLANIFICACION.md — Hoja de ruta del proyecto Busca Empleos

## Estado vigente

Actualizado el 01/01/2027 (ART).

Referencia de la revisión: [master@b983b8a](https://github.com/marcostoledo96/busca_empleos/commit/b983b8a2bfef6f5a3286254c75fbdfa9c9447894).

Busca Empleos cuenta con una [API REST](docs/api-rest.md) en Node.js/Express y un
[dashboard Angular](docs/frontend.md) para extraer y filtrar ofertas, consultar
el historial, seguir postulaciones, importar el CV y generar una plantilla
imprimible. La persistencia utiliza [PostgreSQL en Railway](AGENTS.md#8-base-de-datos).
La [evaluación](docs/evaluacion-ia.md) usa DeepSeek para decidir sobre cada oferta
válida sin vetos laborales del programa. Las señales determinísticas son
consultivas; los fallos técnicos se distinguen del rechazo y no invalidan una
decisión válida previa. El catálogo, los presupuestos y los contratos vigentes
se describen en la documentación de evaluación, no en este resumen.

### Entregas integradas y evidencia

- [#150](https://github.com/marcostoledo96/busca_empleos/issues/150):
  revisar fallos y seleccionar ofertas antes de reevaluar; integrado en
  [0dd7006](https://github.com/marcostoledo96/busca_empleos/commit/0dd70068274b40bd199a7714fd60aef130bc6a7e).
  La PR #151 se cerró administrativamente tras confirmar los 18 archivos del
  candidato idénticos al commit integrado; no hubo otro merge.
- [#172](https://github.com/marcostoledo96/busca_empleos/issues/172):
  recuperación de cobertura y cierre del ciclo de scraping.
- [#193](https://github.com/marcostoledo96/busca_empleos/issues/193):
  fiabilidad técnica de DeepSeek y conservación de decisiones válidas.
- [#194](https://github.com/marcostoledo96/busca_empleos/issues/194):
  evaluación de vacantes válidas sin vetos laborales automáticos.
- [#182](https://github.com/marcostoledo96/busca_empleos/issues/182) /
  [PR #200](https://github.com/marcostoledo96/busca_empleos/pull/200):
  unificación visual.
- [#201](https://github.com/marcostoledo96/busca_empleos/issues/201) /
  [PR #202](https://github.com/marcostoledo96/busca_empleos/pull/202):
  Preferencias 01 Línea y reflujo móvil, integrada en master.
- #91 y #94 están cerradas. La PR #167 se cerró como redundante porque su
  bloque del despertador ya estaba íntegro en AGENTS.md de master.

La integración y las pruebas registradas no demuestran disponibilidad actual
de proveedores, costos, resultados reales ni despliegue vigente. Esta
conciliación administrativa no ejecutó builds, evaluaciones ni scraping.

### Backlog abierto y prioridad

| Estado | Issue | Decisión |
| --- | --- | --- |
| Prioridad P0 | [#204](https://github.com/marcostoledo96/busca_empleos/issues/204) | Identificar y corregir divergencias demostradas de la validación de la evaluación v34. |
| Prioridad P1, depende de #204 | [#205](https://github.com/marcostoledo96/busca_empleos/issues/205) | Guardia de evaluación por IDs existentes y piloto acotado posterior autorizado. |
| En pausa | [#98](https://github.com/marcostoledo96/busca_empleos/issues/98) | Núcleo MCP de solo lectura; conservar [Draft #101](https://github.com/marcostoledo96/busca_empleos/pull/101). |
| En pausa | [#99](https://github.com/marcostoledo96/busca_empleos/issues/99) | Consulta autenticada local para Codex/Pi; depende de #98. |
| En pausa | [#100](https://github.com/marcostoledo96/busca_empleos/issues/100) | Búsqueda GetOnBrd simulada; depende de #98 y #99. |
| Postergada | [#88](https://github.com/marcostoledo96/busca_empleos/issues/88) | Google Jobs; no reactivar sin decisión de costos y utilidad. La PR #89 se cerró sin integrar. |

Priorizar #204 y luego #205, sin ampliar el alcance de la reparación. No
reactivar, retargetear ni integrar el MCP sin autorización expresa; no
reemplazar DeepSeek ni reabrir Google Jobs.

### Próxima revisión operativa

1. La extracción normal de la tanda del 31/12/2026 ya se completó por las
   fuentes habilitadas. Conservar su evidencia privada por fuente; no repetir
   la extracción. La evaluación se ejecutó una vez el 01/01/2027: 208
   ofertas procesadas, 6 rechazadas válidas, 191 fallos técnicos y 11
   diagnósticos sin decisión, 202 pendientes. El informe privado y la
   investigación independiente motivaron #204 y #205.
   No repetir evaluación hasta reparar, verificar y autorizar un piloto.
2. Revisar una muestra representativa de aprobadas y rechazadas, además de
   todos los fallos técnicos de esa tanda. Contrastar las decisiones con el
   texto de las ofertas y preferencias confirmadas, no solo con el porcentaje.
3. Registrar falsos positivos/negativos, razones sin respaldo, errores de
   transporte/parseo y decisiones válidas conservadas. Separar observaciones,
   evidencia y casos no verificables.
4. Elaborar un informe privado; priorizar únicamente problemas materiales
   reproducibles. No reintentar IA, ampliar la tanda, cambiar modelos,
   configurar proveedores ni disparar ejecuciones adicionales para la revisión.
   Toda ejecución real adicional requiere confirmación de alcance y presupuesto.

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
