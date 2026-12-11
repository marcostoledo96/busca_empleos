# #142 · Filtro de reevaluaciones (datos sintéticos)

Las capturas muestran la misma oferta de prueba, **Caso reevaluacion-fallida**, en Chrome headless. Conserva su aprobación anterior y muestra el fallo del último intento por separado. Antes era necesario localizar la oferta en el conjunto de recientes; después, el filtro activado permite buscarla sólo entre las que tuvieron un fallo técnico.

| Vista | Antes (`3505d062`, sin filtro) | Después (filtro activado) |
| --- | --- | --- |
| Escritorio, claro (1440 × 900) | [PNG](antes-escritorio-claro.png) | [PNG](despues-escritorio-claro.png) |
| Escritorio, oscuro (1440 × 900) | [PNG](antes-escritorio-oscuro.png) | [PNG](despues-escritorio-oscuro.png) |
| Móvil emulado, claro (360 × 800) | [PNG](antes-movil-claro.png) | [PNG](despues-movil-claro.png) |
| Móvil emulado, oscuro (360 × 800) | [PNG](antes-movil-oscuro.png) | [PNG](despues-movil-oscuro.png) |

Usé el [harness de tabla](../../../frontend/e2e/tabla-ui.spec.ts) con fecha fija y búsqueda `Caso reevaluacion-fallida`. Las acciones HTTP se simularon; el contexto del navegador bloqueó la red externa y sirvió el aviso de `example.invalid` desde el fixture. No hubo recuperación de ofertas, evaluación ni scraping reales.
