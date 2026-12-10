# #140 · Consultar el aviso sin abrir primero el detalle

**Ver original** abre el aviso en otra pestaña. **Ver detalle** sigue abriendo el modal. La oferta sintética de estas capturas tiene un título y un nombre de empresa deliberadamente largos.

| Ventana de Chrome | Tema claro | Tema oscuro |
| --- | --- | --- |
| Escritorio, 1440 × 900 px | [Antes y después](escritorio-claro.png) | [Antes y después](escritorio-oscuro.png) |
| Móvil, 320 × 844 px | [Antes y después](movil-claro.png) | [Antes y después](movil-oscuro.png) |

Base: `28e94e8fa6e58fc2cba5bac3aefdbfa2f054678e`. Las comparativas muestran recortes del listado real en el harness `/?tabla=1`, no maquetas ni capturas de producción. Los enlaces de prueba se resuelven con una respuesta simulada de Playwright y el harness registra las escrituras simuladas. No se consultaron portales reales ni se verificaron credenciales, servicios externos o hardware móvil.
