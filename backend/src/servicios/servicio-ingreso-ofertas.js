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
function ejecutarConLimiteTiempo(promesa, { timeoutMs, limitePorGuardia = false, signal } = {}) {
    if ((!Number.isFinite(timeoutMs) || timeoutMs <= 0) && !signal) return promesa;
    let temporizador = null;
    let alAbortar = null;
    const carrera = new Promise((_resolve, reject) => {
        const rechazar = (esGlobal) => {
            const err = new Error(
                esGlobal
                    ? 'Se agotó el plazo global de 10 minutos durante la escritura de la oferta; estado incierto, requiere conciliación.'
                    : 'Se agotó el tiempo máximo individual de escritura en BD; estado incierto, requiere conciliación.'
            );
            err.codigo = esGlobal ? 'TIEMPO_TANDA_AGOTADO' : 'TIMEOUT_ESCRITURA_INDIVIDUAL';
            err.esLimiteGlobal = esGlobal;
            reject(err);
        };
        if (signal?.aborted) {
            rechazar(true);
            return;
        }
        if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
            temporizador = setTimeout(() => rechazar(Boolean(limitePorGuardia)), timeoutMs);
            if (typeof temporizador.unref === 'function') temporizador.unref();
        }
        if (signal) {
            alAbortar = () => rechazar(true);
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
    let detenidoPorTimeoutEscritura = false;
    let motivoDetencion = null;
    let escrituraPendiente = null;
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
        let promesaAltaEnCurso = null;
        let escrituraResuelta = true;
        let limitePorGuardiaEnCurso = false;
        let obtenerTiempoRestanteIndividualMs = null;
        try {
            let resultado;
            if (soloNuevas) {
                const restanteGuardiaMs = guardia ? guardia.tiempoRestanteMs() : Infinity;
                limitePorGuardiaEnCurso = Boolean(guardia && restanteGuardiaMs <= timeoutEscrituraMs);
                const timeoutEfectivoMs = guardia
                    ? Math.max(1, Math.min(timeoutEscrituraMs, restanteGuardiaMs))
                    : timeoutEscrituraMs;
                const inicioEscrituraMs = Date.now();
                const obtenerTiempoRestanteGlobalMs = guardia
                    ? () => guardia.tiempoRestanteMs()
                    : null;
                obtenerTiempoRestanteIndividualMs = guardia
                    ? () => {
                        const restanteGlobal = guardia.tiempoRestanteMs();
                        const transcurridoRelojGuardia = Math.max(0, restanteGuardiaMs - restanteGlobal);
                        const transcurridoWall = Math.max(0, Date.now() - inicioEscrituraMs);
                        return timeoutEscrituraMs - Math.max(transcurridoRelojGuardia, transcurridoWall);
                    }
                    : () => timeoutEscrituraMs - Math.max(0, Date.now() - inicioEscrituraMs);
                promesaAltaEnCurso = guardia || opciones?.timeoutEscrituraMs !== undefined
                    ? Promise.resolve(modelo.crearOfertaSoloNueva(oferta, {
                        timeoutMs: timeoutEfectivoMs,
                        ...(obtenerTiempoRestanteGlobalMs ? { obtenerTiempoRestanteGlobalMs } : {}),
                        obtenerTiempoRestanteIndividualMs,
                        signal: guardia?.signal,
                    }))
                    : Promise.resolve(modelo.crearOfertaSoloNueva(oferta));
                escrituraResuelta = false;
                promesaAltaEnCurso.then(
                    () => { escrituraResuelta = true; },
                    () => { escrituraResuelta = true; }
                );
                resultado = guardia || opciones?.timeoutEscrituraMs !== undefined
                    ? await ejecutarConLimiteTiempo(promesaAltaEnCurso, {
                        timeoutMs: timeoutEfectivoMs,
                        limitePorGuardia: limitePorGuardiaEnCurso,
                        signal: guardia?.signal,
                    })
                    : await promesaAltaEnCurso;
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
                const vencidoGlobalTrasEscritura = Boolean(guardia && (guardia.estaDetenida() || guardia.tiempoAgotado()));
                const vencidoIndividualTrasEscritura = !vencidoGlobalTrasEscritura
                    && Boolean((guardia || opciones?.timeoutEscrituraMs !== undefined)
                        && obtenerTiempoRestanteIndividualMs
                        && obtenerTiempoRestanteIndividualMs() <= 0);
                if (vencidoGlobalTrasEscritura || vencidoIndividualTrasEscritura) {
                    if (vencidoGlobalTrasEscritura && guardia && !guardia.motivoCorte) guardia.cerrar('tiempo_agotado');
                    detenidoPorTiempo = Boolean(vencidoGlobalTrasEscritura && (guardia.tiempoAgotado() || guardia.motivoCorte === 'tiempo_agotado'));
                    detenidoPorTimeoutEscritura = vencidoIndividualTrasEscritura;
                    detenidoPorError = vencidoIndividualTrasEscritura;
                    motivoDetencion = vencidoGlobalTrasEscritura
                        ? (guardia.motivoCorte || (guardia.cancelada ? 'cancelada' : 'tiempo_agotado'))
                        : 'timeout_escritura';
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
                const esLimiteGlobal = Boolean(
                    error.codigo === 'TIEMPO_TANDA_AGOTADO'
                    || error.esLimiteGlobal
                    || (guardia && (guardia.tiempoAgotado() || guardia.motivoCorte === 'tiempo_agotado'))
                );
                const esTimeoutIndividual = !esLimiteGlobal && Boolean(
                    error.codigo === 'TIMEOUT_ESCRITURA_INDIVIDUAL'
                    || error.code === '57014'
                );
                if (esLimiteGlobal && guardia && !guardia.motivoCorte) guardia.cerrar('tiempo_agotado');
                const confirmacionPendiente = Boolean(!escrituraResuelta && promesaAltaEnCurso);
                if (error.antesDeInsert === true && !confirmacionPendiente) {
                    // Confirmado antes de emitir el INSERT: cero filas escritas, queda como detenida sin intentar.
                    errores = Math.max(0, errores - 1);
                    detallesErrores.pop();
                    detenidoPorError = !esLimiteGlobal;
                    detenidoPorTiempo = esLimiteGlobal;
                    detenidoPorTimeoutEscritura = esTimeoutIndividual;
                    motivoDetencion = esLimiteGlobal
                        ? 'tiempo_agotado'
                        : esTimeoutIndividual
                            ? 'timeout_escritura'
                            : 'error_guardado';
                    omitidasPorDetencion = ofertas.length - indice;
                    break;
                }
                const registroPendiente = {
                    indice,
                    titulo: oferta?.titulo || null,
                    url: oferta?.url || null,
                    motivo: esLimiteGlobal
                        ? 'escritura_incierta_tiempo_agotado'
                        : esTimeoutIndividual
                            ? 'escritura_incierta_timeout_escritura'
                            : 'escritura_incierta_o_error',
                    error: error.message,
                    ...(confirmacionPendiente ? { confirmacionPendiente: true } : {}),
                };
                pendientesConciliar.push(registroPendiente);
                if (confirmacionPendiente) {
                    escrituraPendiente = {
                        promesa: promesaAltaEnCurso,
                        registro: registroPendiente,
                        oferta,
                    };
                }
                detenidoPorError = true;
                detenidoPorTiempo = esLimiteGlobal;
                detenidoPorTimeoutEscritura = esTimeoutIndividual;
                motivoDetencion = esLimiteGlobal
                    ? 'tiempo_agotado'
                    : esTimeoutIndividual
                        ? 'timeout_escritura'
                        : 'error_guardado';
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
            detenidoPorTimeoutEscritura,
            motivoDetencion,
            idsInsertados,
            ofertasInsertadas,
            ...(escrituraPendiente ? { escrituraPendiente } : {}),
        };
    }

    return { guardadas, actualizadas, reapariciones, duplicadas, errores, detallesErrores };
}

module.exports = {
    filtrarOfertasPorIdioma,
    guardarLoteOfertasAislado,
};
