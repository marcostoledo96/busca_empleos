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
function ejecutarConLimiteTiempo(promesa, timeoutMs, signal) {
    if ((!Number.isFinite(timeoutMs) || timeoutMs <= 0) && !signal) return promesa;
    let temporizador = null;
    let alAbortar = null;
    const carrera = new Promise((_resolve, reject) => {
        const rechazarTiempo = () => {
            const err = new Error('Tiempo agotado durante la escritura de la oferta; estado incierto, requiere conciliación.');
            err.codigo = 'TIEMPO_ESCRITURA_AGOTADO';
            reject(err);
        };
        if (signal?.aborted) {
            rechazarTiempo();
            return;
        }
        if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
            temporizador = setTimeout(rechazarTiempo, timeoutMs);
            if (typeof temporizador.unref === 'function') temporizador.unref();
        }
        if (signal) {
            alAbortar = rechazarTiempo;
            signal.addEventListener('abort', alAbortar, { once: true });
        }
    });
    return Promise.race([promesa, carrera]).finally(() => {
        if (temporizador) clearTimeout(temporizador);
        if (signal && alAbortar) signal.removeEventListener('abort', alAbortar);
    });
}

async function guardarLoteOfertasAislado(ofertas, modelo, opciones = {}) {
    const soloNuevas = Boolean(opciones?.soloNuevas);
    const maxNuevas = opciones?.maxNuevas;
    const guardia = opciones?.guardia || null;
    const timeoutEscrituraMs = opciones?.timeoutEscrituraMs ?? 15_000;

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
    let omitidasPorDetencion = 0;
    let errores = 0;
    let detenidoPorError = false;
    let detenidoPorTiempo = false;
    let motivoDetencion = null;
    const detallesErrores = [];
    const pendientesConciliar = [];
    const idsInsertados = [];
    const idsVistos = new Set();
    const ofertasInsertadas = [];

    for (let indice = 0; indice < ofertas.length; indice++) {
        const oferta = ofertas[indice];
        if (soloNuevas && guardia && guardia.estaDetenida()) {
            if (guardia.tiempoAgotado() && !guardia.motivoCorte) guardia.cerrar('tiempo_agotado');
            detenidoPorTiempo = Boolean(guardia.tiempoAgotado() || guardia.motivoCorte === 'tiempo_agotado');
            motivoDetencion = guardia.motivoCorte || (guardia.cancelada ? 'cancelada' : 'tiempo_agotado');
            omitidasPorDetencion = ofertas.length - indice;
            break;
        }
        if (soloNuevas && maxNuevas !== undefined && guardadas >= maxNuevas) {
            omitidasPorTope++;
            continue;
        }
        try {
            let resultado;
            if (soloNuevas) {
                const promesaAlta = modelo.crearOfertaSoloNueva(oferta);
                resultado = guardia
                    ? await ejecutarConLimiteTiempo(
                        promesaAlta,
                        Math.min(timeoutEscrituraMs, Math.max(1, guardia.tiempoRestanteMs())),
                        guardia.signal
                    )
                    : await promesaAlta;
            } else {
                resultado = await modelo.crearOferta(oferta);
            }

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
                if (guardia && guardia.estaDetenida() && indice + 1 < ofertas.length) {
                    if (guardia.tiempoAgotado() && !guardia.motivoCorte) guardia.cerrar('tiempo_agotado');
                    detenidoPorTiempo = Boolean(guardia.tiempoAgotado() || guardia.motivoCorte === 'tiempo_agotado');
                    motivoDetencion = guardia.motivoCorte || (guardia.cancelada ? 'cancelada' : 'tiempo_agotado');
                    omitidasPorDetencion = ofertas.length - (indice + 1);
                    break;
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
            if (soloNuevas) {
                const esTiempo = Boolean(error.codigo === 'TIEMPO_ESCRITURA_AGOTADO' || (guardia && guardia.tiempoAgotado()));
                if (esTiempo && guardia && !guardia.motivoCorte) guardia.cerrar('tiempo_agotado');
                pendientesConciliar.push({
                    indice,
                    titulo: oferta?.titulo || null,
                    url: oferta?.url || null,
                    motivo: esTiempo ? 'escritura_incierta_tiempo_agotado' : 'escritura_incierta_o_error',
                    error: error.message,
                });
                detenidoPorError = true;
                detenidoPorTiempo = esTiempo;
                motivoDetencion = esTiempo ? 'tiempo_agotado' : 'error_guardado';
                omitidasPorDetencion = ofertas.length - (indice + 1);
                // En modo sólo-nuevas corto al primer error/incertidumbre para no superar jamás el tope de 5 altas.
                break;
            }
        }
    }

    if (soloNuevas) {
        return {
            guardadas,
            actualizadas: 0,
            reapariciones: 0,
            duplicadas,
            omitidasPorTope,
            omitidasPorDetencion,
            errores,
            detallesErrores,
            pendientesConciliar,
            detenidoPorError,
            detenidoPorTiempo,
            motivoDetencion,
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
