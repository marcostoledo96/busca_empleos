// Guardia previa al envío para la tanda acotada (#170).
// Impone antes de cada solicitud HTTP a DeepSeek los topes duros de cantidad (5),
// tiempo monotónico (10 min) y presupuesto en NanoUSD (USD 0,25), sin liberar reservas
// ante entregas inciertas y bloqueando llamadas secundarias concurrentes.

const { createHash } = require('node:crypto');
const { MAX_TOKENS_SALIDA_EVALUACION } = require('../config/presupuesto-evaluacion');

function sha256Hex(texto) {
    return createHash('sha256').update(texto, 'utf8').digest('hex');
}

function extraerCapturaCiegaPayload(payloadJson, { intento, ofertaId, modeloReq, maxTokensReq, capturadoEn }) {
    const bytesPayload = Buffer.byteLength(payloadJson, 'utf8');
    const huellaPayload = sha256Hex(payloadJson);
    let textoExactoEnviado = null;
    let bytesTextoOferta = 0;
    let huellaTextoOferta = null;
    let huellaInstruccionesSistema = null;
    let bytesInstruccionesSistema = 0;
    let modeloSolicitado = modeloReq;
    let maxTokens = maxTokensReq;

    try {
        const cuerpo = JSON.parse(payloadJson);
        const mensajes = Array.isArray(cuerpo?.messages) ? cuerpo.messages : [];
        const msgSistema = mensajes.find(m => m?.role === 'system' && typeof m?.content === 'string');
        const msgUsuario = mensajes.find(m => m?.role === 'user' && typeof m?.content === 'string');
        if (msgSistema) {
            bytesInstruccionesSistema = Buffer.byteLength(msgSistema.content, 'utf8');
            huellaInstruccionesSistema = sha256Hex(msgSistema.content);
        }
        if (msgUsuario) {
            textoExactoEnviado = msgUsuario.content;
            bytesTextoOferta = Buffer.byteLength(msgUsuario.content, 'utf8');
            huellaTextoOferta = sha256Hex(msgUsuario.content);
        }
        if (typeof cuerpo?.model === 'string' && cuerpo.model.trim()) {
            modeloSolicitado = cuerpo.model.trim();
        }
        if (Number.isSafeInteger(cuerpo?.max_tokens) && cuerpo.max_tokens > 0) {
            maxTokens = cuerpo.max_tokens;
        }
    } catch {
        // Conservo únicamente la huella y longitud del payload sin interrumpir el envío.
    }

    return {
        intento,
        ofertaId,
        capturadoEn,
        textoExactoEnviado,
        bytesTextoOferta,
        huellaTextoOferta,
        huellaPayload,
        bytesPayload,
        huellaInstruccionesSistema,
        bytesInstruccionesSistema,
        modeloSolicitado,
        maxTokens,
    };
}

const LIMITES_TANDA_ACOTADA = Object.freeze({
    maxTerminosComputrabajo: 1,
    maxPaginasComputrabajo: 1,
    maxPeticionesComputrabajo: 11,
    maxDetallesComputrabajo: 10,
    maxOfertasNuevas: 5,
    maxSolicitudesHttpIa: 5,
    maxDuracionMs: 10 * 60 * 1000,
    maxPresupuestoNanoUsd: 250_000_000,
    maxPresupuestoUsd: 0.25,
});

// Tarifas pico sin caché en NanoUSD por token (1 USD = 1_000_000_000 NanoUSD).
const TARIFAS_NANO_USD_POR_TOKEN = Object.freeze({
    'deepseek-flash': Object.freeze({ entrada: 300, salida: 1200 }),
    'deepseek-v4-pro': Object.freeze({ entrada: 1320, salida: 3960 }),
});

// Margen fijo de tokens para plantilla, roles y delimitadores de protocolo.
const MARGEN_TOKENS_ENTRADA = 1024;
const NANO_USD_POR_USD = 1_000_000_000;
const MOTIVOS_CORTE_LIMITE = new Set([
    'tiempo_agotado',
    'limite_solicitudes_ia',
    'limite_presupuesto',
    'rate_limit_proveedor',
    'cuota_agotada',
    'acceso_o_redireccion',
    'destino_no_permitido',
    'presupuesto_no_verificable',
    'contabilidad_inconsistente',
    'modelo_divergente',
]);

let guardiaActivaProceso = null;

function relojMonotonicoMs() {
    return Number(process.hrtime.bigint() / 1_000_000n);
}

function nanoUsdAUsd(nanoUsd) {
    return Number((nanoUsd / NANO_USD_POR_USD).toFixed(6));
}

function crearErrorGuardia(codigo, mensaje, { statusCode = 503, detenerLote = true } = {}) {
    const error = new Error(mensaje);
    error.codigo = codigo;
    error.statusCode = statusCode;
    error.noReintentar = true;
    error.detenerLote = detenerLote;
    return error;
}

function obtenerTarifaVerificada(modelo) {
    if (typeof modelo !== 'string' || !Object.prototype.hasOwnProperty.call(TARIFAS_NANO_USD_POR_TOKEN, modelo)) {
        return null;
    }
    return TARIFAS_NANO_USD_POR_TOKEN[modelo];
}

/**
 * Verifico antes de habilitar una corrida que todos los topes, tarifas y credenciales
 * puedan aplicarse de forma efectiva. Si algo no se puede comprobar, fallo cerrado.
 */
function verificarLimitesEfectivos({
    modelo,
    maxTokens = MAX_TOKENS_SALIDA_EVALUACION,
    computrabajoActiva = false,
    deepseekConfigurada = false,
    limites = LIMITES_TANDA_ACOTADA,
} = {}) {
    const tarifa = obtenerTarifaVerificada(modelo);
    if (!tarifa) {
        throw crearErrorGuardia(
            'PRESUPUESTO_NO_VERIFICABLE',
            'No puedo verificar la tarifa del modelo DeepSeek configurado; la tanda acotada queda bloqueada.'
        );
    }
    if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > MAX_TOKENS_SALIDA_EVALUACION) {
        throw crearErrorGuardia(
            'PRESUPUESTO_NO_VERIFICABLE',
            'No puedo verificar el tope de tokens de salida para presupuestar la tanda acotada.'
        );
    }
    if (!computrabajoActiva) {
        throw crearErrorGuardia(
            'FUENTE_COMPUTRABAJO_INACTIVA',
            'Computrabajo no está habilitado; no puedo habilitar la consulta acotada.'
        );
    }
    if (!deepseekConfigurada) {
        throw crearErrorGuardia(
            'CREDENTIAL_DEEPSEEK_AUSENTE',
            'DEEPSEEK_API_KEY no está configurada; no puedo habilitar la evaluación acotada.'
        );
    }
    const maxTerminosComputrabajo = limites?.maxTerminosComputrabajo;
    const maxPaginasComputrabajo = limites?.maxPaginasComputrabajo;
    const maxPeticionesComputrabajo = limites?.maxPeticionesComputrabajo;
    const maxDetallesComputrabajo = limites?.maxDetallesComputrabajo;
    const maxOfertasNuevas = limites?.maxOfertasNuevas;
    const maxSolicitudesHttpIa = limites?.maxSolicitudesHttpIa;
    const maxDuracionMs = limites?.maxDuracionMs;
    const maxPresupuestoNanoUsd = limites?.maxPresupuestoNanoUsd;
    if (
        maxTerminosComputrabajo !== 1
        || maxPaginasComputrabajo !== 1
        || !Number.isSafeInteger(maxPeticionesComputrabajo) || maxPeticionesComputrabajo < 2 || maxPeticionesComputrabajo > LIMITES_TANDA_ACOTADA.maxPeticionesComputrabajo
        || !Number.isSafeInteger(maxDetallesComputrabajo) || maxDetallesComputrabajo < 1 || maxDetallesComputrabajo > LIMITES_TANDA_ACOTADA.maxDetallesComputrabajo
        || maxDetallesComputrabajo > maxPeticionesComputrabajo - 1
        || !Number.isSafeInteger(maxOfertasNuevas) || maxOfertasNuevas < 1 || maxOfertasNuevas > LIMITES_TANDA_ACOTADA.maxOfertasNuevas
        || !Number.isSafeInteger(maxSolicitudesHttpIa) || maxSolicitudesHttpIa < 1 || maxSolicitudesHttpIa > LIMITES_TANDA_ACOTADA.maxSolicitudesHttpIa
        || !Number.isSafeInteger(maxDuracionMs) || maxDuracionMs < 1000 || maxDuracionMs > LIMITES_TANDA_ACOTADA.maxDuracionMs
        || !Number.isSafeInteger(maxPresupuestoNanoUsd) || maxPresupuestoNanoUsd < 1 || maxPresupuestoNanoUsd > LIMITES_TANDA_ACOTADA.maxPresupuestoNanoUsd
    ) {
        throw crearErrorGuardia(
            'PRESUPUESTO_NO_VERIFICABLE',
            'Los límites efectivos de la tanda acotada son inválidos o superan el tope permitido.'
        );
    }
    return {
        ok: true,
        modelo,
        tarifa,
        limites: Object.freeze({
            maxTerminosComputrabajo,
            maxPaginasComputrabajo,
            maxPeticionesComputrabajo,
            maxDetallesComputrabajo,
            maxOfertasNuevas,
            maxSolicitudesHttpIa,
            maxDuracionMs,
            maxPresupuestoNanoUsd,
            maxPresupuestoUsd: nanoUsdAUsd(maxPresupuestoNanoUsd),
        }),
    };
}

function crearGuardiaTandaAcotada({
    modelo,
    maxTokens = MAX_TOKENS_SALIDA_EVALUACION,
    urlPermitida = 'https://api.deepseek.com/v1/chat/completions',
    limites = LIMITES_TANDA_ACOTADA,
    ahoraMs = relojMonotonicoMs,
} = {}) {
    const tarifaBase = obtenerTarifaVerificada(modelo);
    if (!tarifaBase) {
        throw crearErrorGuardia(
            'PRESUPUESTO_NO_VERIFICABLE',
            'No puedo iniciar la guardia sin una tarifa verificada para el modelo DeepSeek.'
        );
    }
    const maxPeticionesComputrabajo = Math.min(
        LIMITES_TANDA_ACOTADA.maxPeticionesComputrabajo,
        limites?.maxPeticionesComputrabajo ?? LIMITES_TANDA_ACOTADA.maxPeticionesComputrabajo
    );
    const maxDetallesComputrabajo = Math.min(
        LIMITES_TANDA_ACOTADA.maxDetallesComputrabajo,
        maxPeticionesComputrabajo - 1,
        limites?.maxDetallesComputrabajo ?? LIMITES_TANDA_ACOTADA.maxDetallesComputrabajo
    );
    const topes = Object.freeze({
        maxTerminosComputrabajo: 1,
        maxPaginasComputrabajo: 1,
        maxPeticionesComputrabajo,
        maxDetallesComputrabajo,
        maxOfertasNuevas: Math.min(LIMITES_TANDA_ACOTADA.maxOfertasNuevas, limites?.maxOfertasNuevas ?? LIMITES_TANDA_ACOTADA.maxOfertasNuevas),
        maxSolicitudesHttpIa: Math.min(LIMITES_TANDA_ACOTADA.maxSolicitudesHttpIa, limites?.maxSolicitudesHttpIa ?? LIMITES_TANDA_ACOTADA.maxSolicitudesHttpIa),
        maxDuracionMs: Math.min(LIMITES_TANDA_ACOTADA.maxDuracionMs, limites?.maxDuracionMs ?? LIMITES_TANDA_ACOTADA.maxDuracionMs),
        maxPresupuestoNanoUsd: Math.min(LIMITES_TANDA_ACOTADA.maxPresupuestoNanoUsd, limites?.maxPresupuestoNanoUsd ?? LIMITES_TANDA_ACOTADA.maxPresupuestoNanoUsd),
    });

    const inicioMs = ahoraMs();
    const abortadorGlobal = new AbortController();
    let cerrada = false;
    let cancelada = false;
    let motivoCorte = null;
    let enVuelo = false;
    let solicitudesHttp = 0;
    let costoReservadoNanoUsd = 0;
    let costoUsoEstimadoNanoUsd = 0;
    let intentosConUso = 0;
    let intentosSinUso = 0;
    let intentosModeloDivergente = 0;
    const intentosHttp = [];
    // Registro ciego privado en memoria, acotado a los intentos reales de esta tanda (nunca en resumen() ni logs).
    const capturasCiegas = [];

    const watchdog = setTimeout(() => {
        cerrar('tiempo_agotado');
    }, topes.maxDuracionMs);
    if (typeof watchdog.unref === 'function') watchdog.unref();

    function tiempoTranscurridoMs() {
        const transcurrido = ahoraMs() - inicioMs;
        return transcurrido >= 0 ? transcurrido : topes.maxDuracionMs;
    }

    function tiempoRestanteMs() {
        return Math.max(0, topes.maxDuracionMs - tiempoTranscurridoMs());
    }

    function tiempoAgotado() {
        return tiempoRestanteMs() <= 0;
    }

    function cerrar(motivo) {
        if (!motivoCorte && !cancelada && motivo && MOTIVOS_CORTE_LIMITE.has(motivo)) {
            motivoCorte = motivo;
        }
        if (motivo === 'cancelada' && !motivoCorte) {
            cancelada = true;
        }
        cerrada = true;
        clearTimeout(watchdog);
        if ([
            'tiempo_agotado',
            'cancelada',
            'acceso_o_redireccion',
            'rate_limit_proveedor',
            'contabilidad_inconsistente',
            'modelo_divergente',
        ].includes(motivo)) {
            if (!abortadorGlobal.signal.aborted) abortadorGlobal.abort();
        }
    }

    function calcularReserva(payloadJson, modeloReq, maxTokensReq) {
        const tarifa = obtenerTarifaVerificada(modeloReq);
        if (!tarifa || typeof payloadJson !== 'string' || !payloadJson.length
            || !Number.isSafeInteger(maxTokensReq) || maxTokensReq < 1
            || maxTokensReq > maxTokens || maxTokensReq > MAX_TOKENS_SALIDA_EVALUACION) {
            throw crearErrorGuardia(
                'PRESUPUESTO_NO_VERIFICABLE',
                'No puedo calcular una cota de costo verificable antes de enviar a DeepSeek.'
            );
        }
        // En tokenización ByteLevel/BPE, cada byte UTF-8 genera como máximo 1 token;
        // sumamos un margen fijo para el marco de mensajes del proveedor.
        const cotaEntradaTokens = Buffer.byteLength(payloadJson, 'utf8') + MARGEN_TOKENS_ENTRADA;
        const reservaNanoUsd = cotaEntradaTokens * tarifa.entrada + maxTokensReq * tarifa.salida;
        if (!Number.isSafeInteger(reservaNanoUsd) || reservaNanoUsd <= 0) {
            throw crearErrorGuardia(
                'PRESUPUESTO_NO_VERIFICABLE',
                'El cálculo de reserva de presupuesto excedió un entero seguro.'
            );
        }
        return { tarifa, cotaEntradaTokens, reservaNanoUsd };
    }

    function normalizarModeloReportado(nombre) {
        return nombre === 'deepseek-v4-flash' ? 'deepseek-flash' : nombre;
    }

    function reservarSolicitudHttp({ url, method = 'POST', modelo: modeloReq, payloadJson, maxTokens: maxTokensReq, signalExterno, ofertaId = null } = {}) {
        if (cerrada) {
            throw crearErrorGuardia(
                cancelada ? 'CANCELADA' : 'LIMITE_TANDA_CERRADA',
                cancelada
                    ? 'La evaluación de la tanda acotada fue cancelada; no se envían más solicitudes a DeepSeek.'
                    : 'La tanda acotada ya se cerró; no se envían más solicitudes a DeepSeek.'
            );
        }
        if (enVuelo) {
            throw crearErrorGuardia('LIMITE_TANDA_CONCURRENTE', 'Ya existe una solicitud a DeepSeek en vuelo dentro de esta tanda.');
        }
        if (url !== urlPermitida || method !== 'POST') {
            cerrar('destino_no_permitido');
            throw crearErrorGuardia('ERROR_TRANSPORTE', 'Destino HTTP no permitido para la tanda acotada.');
        }
        if (modeloReq !== modelo) {
            cerrar('modelo_divergente');
            throw crearErrorGuardia(
                'PRESUPUESTO_NO_VERIFICABLE',
                'El modelo DeepSeek solicitado divergió del modelo verificado al preparar la tanda.'
            );
        }
        const restanteMs = tiempoRestanteMs();
        if (restanteMs <= 0) {
            cerrar('tiempo_agotado');
            throw crearErrorGuardia('LIMITE_TIEMPO', 'Se agotó el límite de 10 minutos de la tanda acotada.');
        }
        if (solicitudesHttp >= topes.maxSolicitudesHttpIa) {
            cerrar('limite_solicitudes_ia');
            throw crearErrorGuardia('LIMITE_SOLICITUDES_IA', `Se alcanzó el tope de ${topes.maxSolicitudesHttpIa} solicitudes HTTP a DeepSeek.`);
        }

        const { tarifa, cotaEntradaTokens, reservaNanoUsd } = calcularReserva(payloadJson, modeloReq, maxTokensReq);
        const pisoCostoNanoUsd = Math.max(costoReservadoNanoUsd, costoUsoEstimadoNanoUsd);
        if (pisoCostoNanoUsd + reservaNanoUsd > topes.maxPresupuestoNanoUsd) {
            cerrar('limite_presupuesto');
            throw crearErrorGuardia('LIMITE_PRESUPUESTO_IA', 'Se alcanzó el tope de presupuesto de USD 0,25 antes de enviar la solicitud.');
        }

        // Imputación previa e irrevocable: se cuenta antes de abrir la conexión HTTP.
        solicitudesHttp += 1;
        costoReservadoNanoUsd += reservaNanoUsd;
        enVuelo = true;

        const ofertaIdValido = Number.isSafeInteger(Number(ofertaId)) && Number(ofertaId) > 0 ? Number(ofertaId) : null;
        const registro = {
            intento: solicitudesHttp,
            ofertaId: ofertaIdValido,
            modelo: modeloReq,
            modeloReportado: null,
            modeloDivergente: false,
            cotaEntradaTokens,
            maxSalidaTokens: maxTokensReq,
            reservaNanoUsd,
            statusHttp: null,
            codigo: null,
            tokensEntrada: null,
            tokensSalida: null,
            costoUsoEstimadoNanoUsd: null,
            estado: 'en_vuelo',
        };
        intentosHttp.push(registro);
        capturasCiegas.push(extraerCapturaCiegaPayload(payloadJson, {
            intento: solicitudesHttp,
            ofertaId: ofertaIdValido,
            modeloReq,
            maxTokensReq,
            capturadoEn: new Date().toISOString(),
        }));

        const signal = signalExterno
            ? AbortSignal.any([abortadorGlobal.signal, signalExterno])
            : abortadorGlobal.signal;

        let finalizado = false;
        function finalizarIntento({ statusHttp = null, esRedireccion = false, esCuotaAgotada = false, codigo = null, estado = 'error', tokensEntrada = null, tokensSalida = null, modeloReportado = null } = {}) {
            if (finalizado) return;
            finalizado = true;
            enVuelo = false;
            registro.statusHttp = statusHttp;
            registro.codigo = codigo;
            registro.estado = estado;
            let esModeloDivergente = false;
            if (typeof modeloReportado === 'string' && modeloReportado.trim()) {
                registro.modeloReportado = modeloReportado.trim();
                if (normalizarModeloReportado(registro.modeloReportado) !== modelo) {
                    esModeloDivergente = true;
                    registro.modeloDivergente = true;
                    registro.codigo = 'MODELO_DIVERGENTE';
                    registro.estado = 'error';
                    intentosModeloDivergente += 1;
                    cerrar('modelo_divergente');
                }
            }
            if (Number.isSafeInteger(tokensEntrada) && tokensEntrada >= 0
                && Number.isSafeInteger(tokensSalida) && tokensSalida >= 0) {
                registro.tokensEntrada = tokensEntrada;
                registro.tokensSalida = tokensSalida;
                if (esModeloDivergente) {
                    // Con modelo divergente no puedo valuar el consumo con la tarifa del modelo solicitado.
                    registro.costoUsoEstimadoNanoUsd = null;
                    intentosSinUso += 1;
                } else {
                    const costoReal = tokensEntrada * tarifa.entrada + tokensSalida * tarifa.salida;
                    registro.costoUsoEstimadoNanoUsd = costoReal;
                    costoUsoEstimadoNanoUsd += costoReal;
                    intentosConUso += 1;
                    if (!Number.isSafeInteger(costoReal) || costoReal > registro.reservaNanoUsd) {
                        cerrar('contabilidad_inconsistente');
                    } else if (costoUsoEstimadoNanoUsd >= topes.maxPresupuestoNanoUsd) {
                        cerrar('limite_presupuesto');
                    }
                }
            } else {
                intentosSinUso += 1;
                // El origen pudo procesar la solicitud aunque falle el transporte o el intermediario.
                const consumoIncierto = !Number.isInteger(statusHttp)
                    || (statusHttp >= 200 && statusHttp < 300)
                    || [500, 502, 504].includes(statusHttp);
                if (consumoIncierto && !cerrada && !esRedireccion) cerrar('presupuesto_no_verificable');
            }
            if (esCuotaAgotada || statusHttp === 402) {
                cerrar('cuota_agotada');
            } else if (esRedireccion || [401, 403, 429].includes(statusHttp) || (Number.isInteger(statusHttp) && statusHttp >= 300 && statusHttp < 400)) {
                cerrar(statusHttp === 429 ? 'rate_limit_proveedor' : 'acceso_o_redireccion');
            }
        }

        function anotarResultadoContenido({ codigo = null, estado = 'error' } = {}) {
            if (registro.modeloDivergente) return;
            registro.codigo = codigo;
            registro.estado = estado;
        }

        return { registro, signal, restanteMs, finalizarIntento, anotarResultadoContenido };
    }

    function tieneMargenParaIntento({ esperaMs = 0, payloadJson, modelo: modeloReq, maxTokens: maxTokensReq } = {}) {
        if (cerrada) {
            return { permitir: false, motivo: motivoCorte || (cancelada ? 'cancelada' : 'cerrada') };
        }
        if (enVuelo) {
            return { permitir: false, motivo: 'en_vuelo' };
        }
        if (modeloReq && modeloReq !== modelo) {
            return { permitir: false, motivo: 'modelo_divergente' };
        }
        if (solicitudesHttp >= topes.maxSolicitudesHttpIa) {
            return { permitir: false, motivo: 'limite_solicitudes_ia' };
        }
        if (tiempoRestanteMs() - Math.max(0, esperaMs) <= 0) {
            return { permitir: false, motivo: 'tiempo_agotado' };
        }
        try {
            const { reservaNanoUsd } = calcularReserva(payloadJson, modeloReq, maxTokensReq);
            const pisoCostoNanoUsd = Math.max(costoReservadoNanoUsd, costoUsoEstimadoNanoUsd);
            if (pisoCostoNanoUsd + reservaNanoUsd > topes.maxPresupuestoNanoUsd) {
                return { permitir: false, motivo: 'limite_presupuesto' };
            }
        } catch {
            return { permitir: false, motivo: 'presupuesto_no_verificable' };
        }
        return { permitir: true };
    }

    function puedeReintentarDespuesDe({ esperaMs = 0, statusHttp = null, esCuotaAgotada = false, payloadJson, modelo: modeloReq, maxTokens: maxTokensReq } = {}) {
        if (esCuotaAgotada || statusHttp === 402) {
            cerrar('cuota_agotada');
            return { permitir: false, motivo: 'cuota_agotada', codigo: esCuotaAgotada ? 'CUOTA_AGOTADA' : 'HTTP_402' };
        }
        if ([401, 403, 429].includes(statusHttp) || (Number.isInteger(statusHttp) && statusHttp >= 300 && statusHttp < 400)) {
            const motivo = statusHttp === 429 ? 'rate_limit_proveedor' : 'acceso_o_redireccion';
            cerrar(motivo);
            return { permitir: false, motivo, codigo: statusHttp ? `HTTP_${statusHttp}` : 'ERROR_TRANSPORTE' };
        }
        if (modeloReq && modeloReq !== modelo) {
            cerrar('modelo_divergente');
            return { permitir: false, motivo: 'modelo_divergente', codigo: 'PRESUPUESTO_NO_VERIFICABLE' };
        }
        if (cerrada) {
            return {
                permitir: false,
                motivo: motivoCorte || (cancelada ? 'cancelada' : 'cerrada'),
                codigo: cancelada ? 'CANCELADA' : 'LIMITE_TANDA_CERRADA',
            };
        }
        if (solicitudesHttp >= topes.maxSolicitudesHttpIa) {
            cerrar('limite_solicitudes_ia');
            return { permitir: false, motivo: 'limite_solicitudes_ia', codigo: 'LIMITE_SOLICITUDES_IA' };
        }
        if (tiempoRestanteMs() - Math.max(0, esperaMs) <= 0) {
            cerrar('tiempo_agotado');
            return { permitir: false, motivo: 'tiempo_agotado', codigo: 'LIMITE_TIEMPO' };
        }
        try {
            const { reservaNanoUsd } = calcularReserva(payloadJson, modeloReq, maxTokensReq);
            const pisoCostoNanoUsd = Math.max(costoReservadoNanoUsd, costoUsoEstimadoNanoUsd);
            if (pisoCostoNanoUsd + reservaNanoUsd > topes.maxPresupuestoNanoUsd) {
                cerrar('limite_presupuesto');
                return { permitir: false, motivo: 'limite_presupuesto', codigo: 'LIMITE_PRESUPUESTO_IA' };
            }
        } catch (error) {
            cerrar('presupuesto_no_verificable');
            return { permitir: false, motivo: 'presupuesto_no_verificable', codigo: error.codigo || 'PRESUPUESTO_NO_VERIFICABLE' };
        }
        return { permitir: true };
    }

    function resumen() {
        const totalSinUso = intentosSinUso + (enVuelo ? 1 : 0);
        const estadoCostoUso = solicitudesHttp === 0
            ? 'sin_consumo'
            : totalSinUso === 0
                ? 'completo'
                : intentosConUso > 0
                    ? 'parcial_desconocido'
                    : 'desconocido';
        return {
            maxTerminosComputrabajo: topes.maxTerminosComputrabajo,
            maxPaginasComputrabajo: topes.maxPaginasComputrabajo,
            maxPeticionesComputrabajo: topes.maxPeticionesComputrabajo,
            maxDetallesComputrabajo: topes.maxDetallesComputrabajo,
            maxOfertasNuevas: topes.maxOfertasNuevas,
            maxSolicitudesHttpIa: topes.maxSolicitudesHttpIa,
            maxDuracionMs: topes.maxDuracionMs,
            maxPresupuestoNanoUsd: topes.maxPresupuestoNanoUsd,
            maxPresupuestoUsd: nanoUsdAUsd(topes.maxPresupuestoNanoUsd),
            solicitudesHttpUsadas: solicitudesHttp,
            duracionMs: tiempoTranscurridoMs(),
            costoReservadoNanoUsd,
            costoReservadoUsd: nanoUsdAUsd(costoReservadoNanoUsd),
            costoUsoEstimadoNanoUsd: totalSinUso > 0 ? null : costoUsoEstimadoNanoUsd,
            costoUsoEstimadoUsd: totalSinUso > 0 ? null : nanoUsdAUsd(costoUsoEstimadoNanoUsd),
            costoUsoParcialConocidoNanoUsd: costoUsoEstimadoNanoUsd,
            costoUsoParcialConocidoUsd: nanoUsdAUsd(costoUsoEstimadoNanoUsd),
            intentosSinUso: totalSinUso,
            intentosModeloDivergente,
            estadoCostoUso,
            modeloEfectivo: modelo,
            motivoCorte,
            intentosHttp: intentosHttp.map(item => ({ ...item })),
        };
    }

    return {
        signal: abortadorGlobal.signal,
        get cerrada() { return cerrada; },
        get cancelada() { return cancelada; },
        get motivoCorte() { return motivoCorte; },
        get modelo() { return modelo; },
        tiempoTranscurridoMs,
        tiempoRestanteMs,
        tiempoAgotado,
        estaDetenida: () => cerrada || tiempoAgotado(),
        reservarSolicitudHttp,
        tieneMargenParaIntento,
        puedeReintentarDespuesDe,
        cerrar,
        resumen,
        obtenerCapturasCiegas: () => capturasCiegas.map(item => ({ ...item })),
    };
}

function registrarGuardiaActiva(guardia) {
    if (guardiaActivaProceso && guardiaActivaProceso !== guardia) {
        throw crearErrorGuardia('LIMITE_TANDA_CONCURRENTE', 'Ya hay una tanda acotada activa en este proceso.', { statusCode: 409 });
    }
    guardiaActivaProceso = guardia;
}

function liberarGuardiaActiva(guardia) {
    if (!guardia || guardiaActivaProceso === guardia) {
        guardiaActivaProceso = null;
    }
}

function obtenerGuardiaActiva() {
    return guardiaActivaProceso;
}

function hayGuardiaActiva() {
    return Boolean(guardiaActivaProceso);
}

module.exports = {
    LIMITES_TANDA_ACOTADA,
    TARIFAS_NANO_USD_POR_TOKEN,
    MARGEN_TOKENS_ENTRADA,
    relojMonotonicoMs,
    nanoUsdAUsd,
    obtenerTarifaVerificada,
    verificarLimitesEfectivos,
    crearGuardiaTandaAcotada,
    registrarGuardiaActiva,
    liberarGuardiaActiva,
    obtenerGuardiaActiva,
    hayGuardiaActiva,
};
