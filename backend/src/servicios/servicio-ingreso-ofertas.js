// Comparto la política de idioma existente antes de persistir, sin cambiar matching ni deduplicación.
const { detectarIdioma } = require('./servicio-normalizacion');

function filtrarOfertasPorIdioma(ofertas) {
    return ofertas.filter(oferta => detectarIdioma(oferta.titulo, oferta.descripcion) !== 'en');
}

/**
 * Persisto un lote de ofertas aislando fallos por oferta individual con try/catch.
 * Si una oferta falla (ej: error de restricción, tipo de dato inválido o fallo puntual de BD),
 * no se interrumpe el procesamiento ni se descarta el resto del lote.
 *
 * @param {Array<Object>} ofertas - Lista de ofertas normalizadas a persistir.
 * @param {Object} modelo - Modelo de persistencia (por defecto el modelo de ofertas).
 * @returns {Promise<{guardadas: number, actualizadas: number, reapariciones: number, duplicadas: number, errores: number, detallesErrores: Array<Object>}>}
 */
async function guardarLoteOfertasAislado(ofertas, modelo, opciones = {}) {
    const soloNuevas = Boolean(opciones?.soloNuevas);
    const maxNuevas = opciones?.maxNuevas;

    if (soloNuevas) {
        if (typeof modelo?.crearOfertaSoloNueva !== 'function') {
            throw new Error('El modo soloNuevas requiere modelo.crearOfertaSoloNueva.');
        }
        if (maxNuevas !== undefined && (!Number.isSafeInteger(maxNuevas) || maxNuevas < 0)) {
            throw new Error('maxNuevas debe ser un entero no negativo seguro.');
        }
    }

    let guardadas = 0;
    let actualizadas = 0;
    let reapariciones = 0;
    let duplicadas = 0;
    let omitidasPorTope = 0;
    let errores = 0;
    const detallesErrores = [];
    const idsInsertados = [];
    const idsVistos = new Set();
    const ofertasInsertadas = [];

    for (const oferta of ofertas) {
        if (soloNuevas && maxNuevas !== undefined && guardadas >= maxNuevas) {
            omitidasPorTope++;
            continue;
        }
        try {
            const resultado = soloNuevas
                ? await modelo.crearOfertaSoloNueva(oferta)
                : await modelo.crearOferta(oferta);

            if (soloNuevas) {
                if (resultado && resultado.es_nueva === true && resultado.resultado_persistencia === 'insertada') {
                    const idInsertado = Number(resultado.id);
                    if (!Number.isSafeInteger(idInsertado) || idInsertado <= 0 || idsVistos.has(idInsertado)) {
                        throw new Error('ID insertado inválido o duplicado en modo soloNuevas.');
                    }
                    idsVistos.add(idInsertado);
                    idsInsertados.push(idInsertado);
                    ofertasInsertadas.push(resultado);
                    guardadas++;
                } else {
                    duplicadas++;
                }
                continue;
            }

            if (!resultado) {
                // Fallback de compatibilidad: si resultado === null (mock legacy)
                duplicadas++;
            } else if (resultado.es_nueva || resultado.esNueva || resultado.resultado_persistencia === 'insertada') {
                guardadas++;
            } else if (resultado.fue_actualizada || resultado.esActualizada || resultado.resultado_persistencia === 'actualizada') {
                actualizadas++;
                duplicadas++;
            } else if (resultado.es_reaparicion || resultado.esReaparicion || resultado.resultado_persistencia === 'reaparicion') {
                reapariciones++;
                duplicadas++;
            } else if (resultado.es_nueva === undefined && resultado.esNueva === undefined && resultado.resultado_persistencia === undefined) {
                // Fallback de compatibilidad: si resultado && resultado.es_nueva === undefined (ej: mock legacy { id: 1 })
                guardadas++;
            } else {
                duplicadas++;
            }
        } catch (error) {
            errores++;
            detallesErrores.push({
                titulo: oferta?.titulo || null,
                url: oferta?.url || null,
                error: error.message,
            });
            console.warn(`[Ingreso Ofertas] Error aislado al guardar oferta "${oferta?.titulo || oferta?.url}": ${error.message}`);
        }
    }

    if (soloNuevas) {
        return {
            guardadas,
            actualizadas: 0,
            reapariciones: 0,
            duplicadas,
            omitidasPorTope,
            errores,
            detallesErrores,
            idsInsertados,
            ofertasInsertadas,
        };
    }

    return { guardadas, actualizadas, reapariciones, duplicadas, errores, detallesErrores };
}

module.exports = {
    filtrarOfertasPorIdioma,
    guardarLoteOfertasAislado,
};
