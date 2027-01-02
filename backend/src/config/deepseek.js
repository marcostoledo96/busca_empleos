// Configuración del cliente de IA para evaluación de ofertas.
//
// Uso la API de DeepSeek directamente (formato compatible con OpenAI).
// Es el mismo endpoint que usa ChatGPT: chat/completions con roles system/user.
//
// ¿Por qué no uso el SDK de OpenAI? Porque Node.js 22 ya tiene fetch() nativo.
// Con una sola función que hace un POST puedo hablar con la API sin agregar
// dependencias extra. Menos dependencias = menos cosas que pueden fallar.
//
// Si algún día quisiera cambiar a OpenAI o a otro proveedor compatible,
// solo cambiaría la URL y la API key. El formato de request/response es el mismo.

const path = require('path');
const { MAX_TOKENS_SALIDA_EVALUACION } = require('./presupuesto-evaluacion');
const { obtenerGuardiaActiva } = require('../utils/guardia-tanda-acotada');

// Cargo las variables de entorno.
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

// URL de la API de DeepSeek (compatible con formato OpenAI).
const DEEPSEEK_URL = 'https://api.deepseek.com/v1/chat/completions';

// Mantengo un catálogo estático; estos identificadores no fijan versiones inmutables.
const MODELOS_DEEPSEEK = Object.freeze(['deepseek-flash', 'deepseek-v4-pro']);
const DEEPSEEK_MODELO = 'deepseek-flash';

function normalizarModeloDeepSeek(modelo) {
    return modelo === 'deepseek-v4-flash' ? DEEPSEEK_MODELO : modelo;
}

// Comparto solo parámetros que afectan la decisión. El timeout queda fuera de la firma.
// Mantengo razonamiento bajo hasta comparar calidad con la alternativa deshabilitada.
const CONFIGURACION_DECISION = Object.freeze({
    thinking: Object.freeze({ type: 'enabled' }),
    reasoning_effort: 'low',
    response_format: Object.freeze({ type: 'json_object' }),
    max_tokens: MAX_TOKENS_SALIDA_EVALUACION,
});
const CONFIGURACION_IMPORTACION = Object.freeze({ ...CONFIGURACION_DECISION, max_tokens: 16384 });
const TIMEOUT_EVALUACION_MS = 60000;
const TIMEOUT_IMPORTACION_MS = 120000;
const MAX_REINTENTOS_TRANSPORTE = 3;
const MAX_INTENTOS_HTTP_EVALUACION = 1 + MAX_REINTENTOS_TRANSPORTE;
const CODIGOS_CUOTA_AGOTADA = new Set(['insufficient_quota', 'insufficient_balance', 'quota_exceeded']);

function esErrorCuotaAgotada(cuerpo) {
    if (!cuerpo || typeof cuerpo !== 'object') return false;
    const errorObj = cuerpo.error && typeof cuerpo.error === 'object' ? cuerpo.error : cuerpo;
    const code = typeof errorObj.code === 'string' ? errorObj.code.toLowerCase().trim() : '';
    const type = typeof errorObj.type === 'string' ? errorObj.type.toLowerCase().trim() : '';
    return CODIGOS_CUOTA_AGOTADA.has(code) || CODIGOS_CUOTA_AGOTADA.has(type);
}

function combinarSignals(...signals) {
    const validas = signals.filter(Boolean);
    if (validas.length === 0) return undefined;
    if (validas.length === 1) return validas[0];
    return AbortSignal.any(validas);
}

function tieneUsoVerificable(datos) {
    const entrada = datos?.usage?.prompt_tokens;
    const salida = datos?.usage?.completion_tokens;
    return Number.isSafeInteger(entrada) && entrada >= 0
        && Number.isSafeInteger(salida) && salida >= 0;
}

function crearTelemetriaConsulta() {
    return {
        intentosHttp: 0,
        intentoCorrectivoUsado: false,
        recuperado: false,
        recuperadoCorrectivo: false,
        falloInicial: null,
        fallosPorIntento: [],
        corteReintento: null,
        tokensEntrada: 0,
        tokensSalida: 0,
        tokensRazonamiento: 0,
        tieneTokensEntrada: false,
        tieneTokensSalida: false,
        tieneTokensRazonamiento: false,
        intentosConUso: 0,
        intentosSinUso: 0,
    };
}

function registrarUsoTelemetria(telemetria, usage) {
    if (!telemetria) return;
    const entrada = usage?.prompt_tokens;
    const salida = usage?.completion_tokens;
    const razonamiento = usage?.completion_tokens_details?.reasoning_tokens;
    const entradaValida = Number.isSafeInteger(entrada) && entrada >= 0;
    const salidaValida = Number.isSafeInteger(salida) && salida >= 0;
    const razonamientoValido = Number.isSafeInteger(razonamiento) && razonamiento >= 0;
    if (entradaValida) {
        telemetria.tokensEntrada += entrada;
        telemetria.tieneTokensEntrada = true;
    }
    if (salidaValida) {
        telemetria.tokensSalida += salida;
        telemetria.tieneTokensSalida = true;
    }
    if (razonamientoValido) {
        telemetria.tokensRazonamiento += razonamiento;
        telemetria.tieneTokensRazonamiento = true;
    }
    if (entradaValida && salidaValida) {
        telemetria.intentosConUso += 1;
    } else {
        telemetria.intentosSinUso += 1;
    }
}

function registrarFalloIntento(telemetria, codigo) {
    if (!telemetria || !codigo) return;
    if (!telemetria.falloInicial) telemetria.falloInicial = codigo;
    telemetria.fallosPorIntento.push(codigo);
}

function construirSnapshotTelemetria(telemetria) {
    return {
        intentos_http: telemetria.intentosHttp,
        intento_correctivo_usado: telemetria.intentoCorrectivoUsado,
        recuperado: telemetria.recuperado,
        recuperado_correctivo: telemetria.recuperadoCorrectivo,
        fallo_inicial: telemetria.falloInicial,
        fallos_por_intento: [...telemetria.fallosPorIntento],
        ...(telemetria.corteReintento ? { corte_reintento: telemetria.corteReintento } : {}),
        uso: {
            tokens_entrada: telemetria.tokensEntrada,
            tokens_salida: telemetria.tokensSalida,
            tokens_razonamiento: telemetria.tokensRazonamiento,
            intentos_con_uso: telemetria.intentosConUso,
            intentos_sin_uso: telemetria.intentosSinUso,
        },
    };
}

function validarRespuestaDeepSeek(datos) {
    const eleccion = Array.isArray(datos?.choices) ? datos.choices[0] : null;
    if (!eleccion) {
        return {
            ok: false,
            codigoMetadatos: 'CHOICES_AUSENTES',
            finishReason: null,
            error: crearErrorRespuesta('SALIDA_INCOMPLETA', 'DeepSeek devolvió una respuesta incompleta. Volvé a intentar.'),
        };
    }
    const finishReason = eleccion?.finish_reason ?? null;
    if (finishReason !== 'stop') {
        const codigo = finishReason === 'length' ? 'SALIDA_TRUNCADA' : 'SALIDA_INCOMPLETA';
        return {
            ok: false,
            codigoMetadatos: codigo,
            finishReason,
            error: crearErrorRespuesta(codigo, 'DeepSeek devolvió una respuesta incompleta. Volvé a intentar.'),
        };
    }
    const contenido = eleccion.message?.content;
    if (typeof contenido !== 'string' || !contenido.trim()) {
        return {
            ok: false,
            codigoMetadatos: 'SALIDA_VACIA',
            finishReason,
            error: crearErrorRespuesta('SALIDA_INCOMPLETA', 'DeepSeek devolvió una respuesta vacía. Volvé a intentar.'),
        };
    }
    try {
        const objeto = JSON.parse(contenido);
        if (!objeto || typeof objeto !== 'object' || Array.isArray(objeto)) throw new Error();
    } catch {
        return {
            ok: false,
            codigoMetadatos: 'JSON_INVALIDO',
            finishReason,
            error: crearErrorRespuesta('JSON_INVALIDO', 'DeepSeek no devolvió un objeto JSON válido. Volvé a intentar.'),
        };
    }
    return { ok: true, contenido, finishReason };
}

// La API key de DeepSeek viene del .env. NUNCA se hardcodea.
// Se obtiene de: https://platform.deepseek.com → API Keys.
const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY;

function claveDeepSeekConfigurada() {
    return Boolean(DEEPSEEK_API_KEY && DEEPSEEK_API_KEY !== 'tu_api_key_de_deepseek');
}

/**
 * Retorna una promesa que se resuelve después de `ms` milisegundos.
 * @param {number} ms - Milisegundos a esperar.
 */
function esperar(ms, signal) {
    if (!signal) return new Promise(resolve => setTimeout(resolve, ms));
    if (signal.aborted) return Promise.resolve();
    return new Promise(resolve => {
        const finalizar = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', finalizar);
            resolve();
        };
        const timer = setTimeout(finalizar, ms);
        signal.addEventListener('abort', finalizar, { once: true });
    });
}

const MESES_HTTP = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

function interpretarFechaHttp(cabecera, ahora) {
    const imf = cabecera.match(/^([A-Za-z]{3}), (\d{2}) ([A-Za-z]{3}) (\d{4}) (\d{2}:\d{2}:\d{2}) GMT$/);
    const rfc850 = !imf && cabecera.match(/^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday), (\d{2})-([A-Za-z]{3})-(\d{2}) (\d{2}:\d{2}:\d{2}) GMT$/);
    const asctime = !imf && !rfc850 && cabecera.match(/^([A-Za-z]{3}) ([A-Za-z]{3}) (\d{2}| \d) (\d{2}:\d{2}:\d{2}) (\d{4})$/);
    if (!imf && !rfc850 && !asctime) return NaN;
    const [, semana, dia, mes, anio, hora] = imf || rfc850 || [null, asctime[1], asctime[3].trim().padStart(2, '0'), asctime[2], asctime[5], asctime[4]];
    const mesUtc = MESES_HTTP.indexOf(mes);
    const [horas, minutos, segundos] = hora.split(':').map(Number);
    const intercalar = horas === 23 && minutos === 59 && segundos === 60;
    const fecha = new Date(0);
    fecha.setUTCHours(horas, minutos, intercalar ? 59 : segundos, 0);
    let anioUtc = Number(anio);
    if (rfc850) {
        // El año de dos dígitos no debe quedar más de 50 años en el futuro.
        const limite = new Date(ahora);
        limite.setUTCFullYear(limite.getUTCFullYear() + 50);
        anioUtc += 100 * Math.floor(limite.getUTCFullYear() / 100);
        fecha.setUTCFullYear(anioUtc, mesUtc, Number(dia));
        if (fecha.getTime() + (intercalar ? 1000 : 0) > limite.getTime()) anioUtc -= 100;
    }
    fecha.setUTCFullYear(anioUtc, mesUtc, Number(dia));
    const horaNormalizada = intercalar ? '23:59:59' : hora;
    const esperado = `${semana.slice(0, 3)}, ${dia} ${mes} ${String(anioUtc).padStart(4, '0')} ${horaNormalizada} GMT`;
    // Rechazo horas, días y calendarios que Date normaliza en vez de rechazar.
    return fecha.toUTCString() === esperado ? fecha.getTime() + (intercalar ? 1000 : 0) : NaN;
}

/**
 * Calcula el tiempo de backoff entre reintentos.
 * Usa backoff exponencial con jitter para evitar tormentas de reintentos.
 *
 * Si DeepSeek devuelve el header `retry-after`, se respeta ese valor.
 * Si no, se usa: 2^intento * 1000ms + jitter aleatorio (0-500ms).
 *
 * @param {number} intento - Número de reintento (0-based).
 * @param {string|null} retryAfterHeader - Valor del header Retry-After.
 * @param {boolean} acotarRetryAfter - Admite fechas HTTP y conserva decimales válidos aunque desborden.
 * @returns {number} Milisegundos a esperar antes del próximo intento.
 */
function calcularBackoff(intento, retryAfterHeader, acotarRetryAfter = false) {
    if (retryAfterHeader) {
        const segundos = Number(retryAfterHeader);
        if (Number.isFinite(segundos) || (acotarRetryAfter && /^\d+$/.test(retryAfterHeader))) {
            return segundos * 1000;
        }
        if (acotarRetryAfter) {
            const ahora = Date.now();
            const fecha = interpretarFechaHttp(retryAfterHeader, ahora);
            if (Number.isFinite(fecha)) return Math.max(0, fecha - ahora);
        }
    }

    const base = Math.pow(2, intento) * 1000;
    const jitter = Math.floor(Math.random() * 500);

    return base + jitter;
}

/**
 * Hace un fetch con timeout y reintentos automáticos.
 *
 * ¿Por qué es necesario?
 * - Sin timeout: si DeepSeek no responde, la promesa se cuelga para siempre
 *   y el loop de evaluación se congela en esa oferta.
 * - Sin retries: si hay un error transitorio (red, rate limit, 5xx),
 *   la oferta se marca como error y se pierde la oportunidad de evaluarla.
 *
 * Estrategia de reintentos:
 * - Hasta `maxReintentos` reintentos para errores transitorios (429 y determinados 5xx).
 * - Usa backoff exponencial con jitter entre intentos.
 * - Respeta el header `Retry-After`; si la espera supera el límite de la tarea, conserva el error HTTP sin reintentar.
 *
 * @param {string} url - URL a consultar.
 * @param {Object} opciones - Opciones de fetch (method, headers, body, etc.).
 * @param {Object} [config] - Configuración opcional.
 * @param {number} [config.timeoutMs] - Timeout en ms (default: 30000).
 * @param {number} [config.maxReintentos] - Máximo de reintentos (default: 3).
 * @param {boolean} [config.acotarRetryAfter] - Interpreta fechas HTTP y limita la espera al timeout del intento.
 * @returns {Promise<Object>} El sobre JSON completo del proveedor.
 */
async function fetchConTimeoutYRetry(url, opciones, config = {}) {
    const {
        timeoutMs = 30000,
        maxReintentos = MAX_REINTENTOS_TRANSPORTE,
        acotarRetryAfter = false,
        guardiaIa = null,
        modeloEfectivo = null,
        maxTokens = null,
        ofertaId = null,
        estaCancelada = null,
        signalEspera = null,
        telemetria = null,
        retornarReserva = false,
        esCorrectivo = false,
    } = config;

    const guardiaActiva = obtenerGuardiaActiva();
    if (guardiaActiva && guardiaIa !== guardiaActiva) {
        const errorConcurrencia = crearErrorRespuesta(
            'LIMITE_TANDA_CONCURRENTE',
            'Hay una tanda acotada en curso; no se permiten solicitudes simultáneas a DeepSeek.'
        );
        errorConcurrencia.noReintentar = true;
        errorConcurrencia.detenerLote = true;
        throw errorConcurrencia;
    }

    const signalBackoff = combinarSignals(guardiaIa?.signal, signalEspera);
    let ultimoError;

    for (let intento = 0; intento <= maxReintentos; intento++) {
        if (intento > 0 && estaCancelada?.()) {
            if (telemetria) telemetria.corteReintento = 'CANCELADA';
            ultimoError = crearErrorRespuesta(
                'CANCELADA',
                'La evaluación fue cancelada antes de reintentar.'
            );
            ultimoError.noReintentar = true;
            ultimoError.detenerLote = true;
            break;
        }

        const controlador = new AbortController();
        let reserva = null;
        let timeout;
        let intentoRegistrado = false;

        try {
            let signalEfectiva = controlador.signal;
            let timeoutEfectivo = timeoutMs;
            if (guardiaIa) {
                reserva = guardiaIa.reservarSolicitudHttp({
                    url,
                    method: opciones.method || 'POST',
                    modelo: modeloEfectivo,
                    payloadJson: opciones.body,
                    maxTokens,
                    signalExterno: controlador.signal,
                    ofertaId,
                });
                signalEfectiva = reserva.signal;
                timeoutEfectivo = Math.min(timeoutMs, reserva.restanteMs);
            }
            timeout = setTimeout(() => controlador.abort(), timeoutEfectivo);

            if (telemetria) {
                telemetria.intentosHttp += 1;
                if (esCorrectivo) telemetria.intentoCorrectivoUsado = true;
            }

            const respuesta = await fetch(url, {
                ...opciones,
                redirect: 'manual',
                signal: signalEfectiva,
            });

            if (respuesta.ok) {
                try {
                    // Mantengo el aborto activo hasta terminar de leer el cuerpo, no solo los headers.
                    const json = await respuesta.json();
                    reserva?.finalizarIntento({
                        statusHttp: respuesta.status,
                        estado: 'ok',
                        tokensEntrada: json?.usage?.prompt_tokens,
                        tokensSalida: json?.usage?.completion_tokens,
                        modeloReportado: json?.model || null,
                    });
                    registrarUsoTelemetria(telemetria, json?.usage);
                    intentoRegistrado = true;
                    if (guardiaIa && (guardiaIa.cancelada || (guardiaIa.signal?.aborted && guardiaIa.motivoCorte === 'tiempo_agotado'))) {
                        const esCancel = Boolean(guardiaIa.cancelada);
                        const errTardio = crearErrorRespuesta(
                            esCancel ? 'CANCELADA' : 'LIMITE_TIEMPO',
                            esCancel
                                ? 'La respuesta de DeepSeek llegó después de cancelar y fue descartada.'
                                : 'La respuesta de DeepSeek llegó después del límite de 10 minutos y fue descartada.'
                        );
                        errTardio.noReintentar = true;
                        errTardio.detenerLote = true;
                        registrarFalloIntento(telemetria, errTardio.codigo);
                        throw errTardio;
                    }
                    if (guardiaIa && reserva?.registro?.modeloDivergente) {
                        const errModelo = crearErrorRespuesta(
                            'MODELO_DIVERGENTE',
                            `DeepSeek respondió con un modelo distinto al validado (${reserva.registro.modeloReportado}); resultado descartado sin firmar.`
                        );
                        errModelo.noReintentar = true;
                        errModelo.detenerLote = true;
                        registrarFalloIntento(telemetria, errModelo.codigo);
                        throw errModelo;
                    }
                    return retornarReserva ? { json, reserva } : json;
                } catch (error) {
                    if (error instanceof SyntaxError && !signalEfectiva.aborted) {
                        const invalido = crearErrorRespuesta('JSON_INVALIDO', 'DeepSeek no devolvió JSON válido.');
                        invalido.noReintentar = true;
                        reserva?.finalizarIntento({ statusHttp: respuesta.status, codigo: 'JSON_INVALIDO', estado: 'error' });
                        registrarUsoTelemetria(telemetria, null);
                        registrarFalloIntento(telemetria, 'JSON_INVALIDO');
                        intentoRegistrado = true;
                        throw invalido;
                    }
                    throw error;
                } finally {
                    clearTimeout(timeout);
                }
            }

            let esCuotaAgotada = false;
            if (respuesta.status === 429 && typeof respuesta.json === 'function') {
                try {
                    const cuerpoError = await respuesta.json();
                    esCuotaAgotada = esErrorCuotaAgotada(cuerpoError);
                } catch (errCuerpo) {
                    const abortadoEnLectura = Boolean(
                        guardiaIa?.cancelada
                        || guardiaIa?.tiempoAgotado()
                        || guardiaIa?.motivoCorte === 'tiempo_agotado'
                        || estaCancelada?.()
                        || signalEfectiva.aborted
                        || errCuerpo?.name === 'AbortError'
                    );
                    if (abortadoEnLectura) {
                        const errAborto = new Error('Aborto durante la lectura de respuesta HTTP.');
                        errAborto.name = 'AbortError';
                        throw errAborto;
                    }
                    esCuotaAgotada = false;
                }
                if (guardiaIa?.cancelada || guardiaIa?.tiempoAgotado() || guardiaIa?.motivoCorte === 'tiempo_agotado' || estaCancelada?.()) {
                    const errAborto = new Error('Aborto durante la lectura de respuesta HTTP.');
                    errAborto.name = 'AbortError';
                    throw errAborto;
                }
            }
            clearTimeout(timeout);

            const esRedireccion = respuesta.type === 'opaqueredirect'
                || (Number.isInteger(respuesta.status) && respuesta.status >= 300 && respuesta.status < 400);
            const codigoHttpIntento = esRedireccion
                ? 'REDIRECCION_HTTP'
                : esCuotaAgotada
                    ? 'CUOTA_AGOTADA'
                    : `HTTP_${respuesta.status}`;
            reserva?.finalizarIntento({
                statusHttp: respuesta.status,
                esRedireccion,
                esCuotaAgotada,
                codigo: codigoHttpIntento,
                estado: 'http_error',
            });
            registrarUsoTelemetria(telemetria, null);
            intentoRegistrado = true;

            // Solo reintentamos errores transitorios (nunca cuota agotada ni 401/402/403).
            const esErrorNoReintentableAuthOCuota = esCuotaAgotada || [401, 402, 403].includes(respuesta.status);
            const reintentable = !esErrorNoReintentableAuthOCuota && [
                429, // Rate limit transitorio
                500, // Internal server error
                502, // Bad gateway
                503, // Service unavailable
                504, // Gateway timeout
            ].includes(respuesta.status);

            const headerRetryAfter = respuesta.headers.get('retry-after');
            const esperaRetryAfter = reintentable && acotarRetryAfter && headerRetryAfter
                ? calcularBackoff(intento, headerRetryAfter, true)
                : null;
            const esperaExcedeLimite = esperaRetryAfter !== null && esperaRetryAfter > timeoutMs;
            const espera = reintentable && intento < maxReintentos
                ? (esperaRetryAfter ?? calcularBackoff(intento, headerRetryAfter, acotarRetryAfter))
                : null;
            const decisionGuardia = guardiaIa && (espera !== null || esCuotaAgotada || respuesta.status === 402)
                ? guardiaIa.puedeReintentarDespuesDe({
                    esperaMs: espera ?? 0,
                    statusHttp: respuesta.status,
                    esCuotaAgotada,
                    payloadJson: opciones.body,
                    modelo: modeloEfectivo,
                    maxTokens,
                })
                : { permitir: true };

            // No adelanto un reintento que el proveedor pidió demorar ni supero el tope de la tanda acotada.
            if (espera === null || esperaExcedeLimite || !decisionGuardia.permitir) {
                const estado = Number.isInteger(respuesta.status) && respuesta.status >= 400 && respuesta.status <= 599
                    ? respuesta.status : null;
                const codigoError = esCuotaAgotada
                    ? 'CUOTA_AGOTADA'
                    : guardiaIa?.motivoCorte !== 'presupuesto_no_verificable'
                        && !decisionGuardia.permitir && decisionGuardia.codigo
                        && (decisionGuardia.codigo.startsWith('LIMITE_') || decisionGuardia.codigo === 'CANCELADA')
                        ? decisionGuardia.codigo
                        : (estado ? `HTTP_${estado}` : 'ERROR_TRANSPORTE');
                const mensajeError = esCuotaAgotada
                    ? 'Se agotó la cuota o el saldo de DeepSeek.'
                    : !decisionGuardia.permitir && codigoError === 'CANCELADA'
                        ? 'La evaluación de la tanda acotada fue cancelada antes de reintentar.'
                        : !decisionGuardia.permitir && codigoError.startsWith('LIMITE_')
                            ? 'Se alcanzó el tope operativo de la tanda acotada antes de reintentar.'
                            : esRedireccion
                                ? 'DeepSeek respondió con una redirección HTTP no permitida.'
                                : (estado ? `DeepSeek respondió con error ${estado}.` : 'DeepSeek respondió con un error HTTP.');
                const error = crearErrorRespuesta(codigoError, mensajeError);
                error.noReintentar = true;
                if (esErrorNoReintentableAuthOCuota || esperaExcedeLimite || guardiaIa?.cerrada || !decisionGuardia.permitir) {
                    error.detenerLote = true;
                }
                // El fallo pertenece al intento HTTP efectivamente enviado; el corte posterior se registra aparte.
                registrarFalloIntento(telemetria, codigoHttpIntento);
                const codigoCorteHttp = codigoError !== codigoHttpIntento
                    ? codigoError
                    : (!decisionGuardia.permitir && decisionGuardia.codigo && decisionGuardia.codigo !== codigoHttpIntento
                        ? decisionGuardia.codigo
                        : null);
                if (telemetria && codigoCorteHttp) {
                    telemetria.corteReintento = codigoCorteHttp;
                }
                throw error;
            }

            registrarFalloIntento(telemetria, codigoHttpIntento);
            if (estaCancelada?.()) {
                if (telemetria) telemetria.corteReintento = 'CANCELADA';
                const errCancel = crearErrorRespuesta('CANCELADA', 'La evaluación fue cancelada antes de esperar reintento.');
                errCancel.noReintentar = true;
                errCancel.detenerLote = true;
                throw errCancel;
            }

            console.warn(
                `[DeepSeek] Reintento ${intento + 1}/${maxReintentos} en ${espera}ms (HTTP ${respuesta.status})`
            );

            await esperar(espera, signalBackoff);
            if (guardiaIa?.cerrada || guardiaIa?.signal?.aborted || estaCancelada?.()) {
                const esCancel = Boolean(guardiaIa?.cancelada || estaCancelada?.());
                const codigoCorte = esCancel
                    ? 'CANCELADA'
                    : guardiaIa?.tiempoAgotado() || guardiaIa?.motivoCorte === 'tiempo_agotado'
                        ? 'LIMITE_TIEMPO'
                        : 'LIMITE_TANDA_CERRADA';
                if (telemetria) telemetria.corteReintento = codigoCorte;
                ultimoError = crearErrorRespuesta(
                    codigoCorte,
                    esCancel
                        ? 'La evaluación fue cancelada durante la espera de reintento.'
                        : 'La tanda acotada se detuvo durante la espera de reintento.'
                );
                ultimoError.noReintentar = true;
                ultimoError.detenerLote = true;
                break;
            }
        } catch (error) {
            clearTimeout(timeout);
            const abortoPorTiempoGuardia = Boolean(guardiaIa && (guardiaIa.tiempoAgotado() || guardiaIa.motivoCorte === 'tiempo_agotado'));
            if (abortoPorTiempoGuardia && !guardiaIa.cerrada) guardiaIa.cerrar('tiempo_agotado');
            const abortoPorCancelacionGuardia = Boolean(guardiaIa && guardiaIa.cancelada);
            const codigoCatch = error.noReintentar
                ? error.codigo
                : (abortoPorCancelacionGuardia
                    ? 'CANCELADA'
                    : abortoPorTiempoGuardia
                        ? 'LIMITE_TIEMPO'
                        : controlador.signal.aborted
                            ? 'TIMEOUT'
                            : error.name === 'AbortError'
                                ? 'CANCELADA'
                                : 'ERROR_TRANSPORTE');
            reserva?.finalizarIntento({ codigo: codigoCatch, estado: 'error' });
            if (!intentoRegistrado && reserva !== null) {
                registrarUsoTelemetria(telemetria, null);
                registrarFalloIntento(telemetria, codigoCatch);
                intentoRegistrado = true;
            } else if (!intentoRegistrado && !error.noReintentar) {
                registrarUsoTelemetria(telemetria, null);
                registrarFalloIntento(telemetria, codigoCatch);
                intentoRegistrado = true;
            }

            if (esCorrectivo && !intentoRegistrado && reserva === null && error.noReintentar && codigoCatch && telemetria && !telemetria.corteReintento) {
                telemetria.corteReintento = codigoCatch;
            }
            ultimoError = error.noReintentar ? error : crearErrorRespuesta(
                codigoCatch,
                abortoPorCancelacionGuardia
                    ? 'La evaluación de la tanda acotada fue cancelada.'
                    : abortoPorTiempoGuardia
                        ? 'Se agotó el límite de 10 minutos de la tanda acotada.'
                        : codigoCatch === 'CANCELADA'
                            ? 'La solicitud a DeepSeek fue cancelada.'
                            : 'Se agotaron los reintentos de DeepSeek por un error de red o timeout.'
            );
            if (codigoCatch === 'CANCELADA') {
                ultimoError.noReintentar = true;
            }
            if (abortoPorTiempoGuardia || abortoPorCancelacionGuardia || guardiaIa?.motivoCorte === 'presupuesto_no_verificable') {
                if (!abortoPorTiempoGuardia && !abortoPorCancelacionGuardia && guardiaIa?.motivoCorte === 'presupuesto_no_verificable' && codigoCatch !== 'PRESUPUESTO_NO_VERIFICABLE') {
                    if (telemetria) telemetria.corteReintento = 'PRESUPUESTO_NO_VERIFICABLE';
                }
                ultimoError.noReintentar = true;
                ultimoError.detenerLote = true;
            }

            if (ultimoError.noReintentar || intento === maxReintentos) {
                break;
            }

            if (estaCancelada?.()) {
                if (telemetria) telemetria.corteReintento = 'CANCELADA';
                ultimoError = crearErrorRespuesta('CANCELADA', 'La evaluación fue cancelada antes de reintentar.');
                ultimoError.noReintentar = true;
                ultimoError.detenerLote = true;
                break;
            }

            // Si fue abortado por timeout, damos un poco más de tiempo.
            const espera = calcularBackoff(intento);
            if (guardiaIa) {
                const decisionGuardia = guardiaIa.puedeReintentarDespuesDe({
                    esperaMs: espera,
                    payloadJson: opciones.body,
                    modelo: modeloEfectivo,
                    maxTokens,
                });
                if (!decisionGuardia.permitir) {
                    const codigoCorteCatch = decisionGuardia.codigo
                        || (guardiaIa.cancelada
                            ? 'CANCELADA'
                            : guardiaIa.tiempoAgotado()
                                ? 'LIMITE_TIEMPO'
                                : 'LIMITE_TANDA_CERRADA');
                    if (telemetria && codigoCorteCatch !== codigoCatch) {
                        telemetria.corteReintento = codigoCorteCatch;
                    }
                    if (decisionGuardia.codigo && (decisionGuardia.codigo.startsWith('LIMITE_') || decisionGuardia.codigo === 'CANCELADA')) {
                        ultimoError = crearErrorRespuesta(
                            decisionGuardia.codigo,
                            decisionGuardia.codigo === 'CANCELADA'
                                ? 'La evaluación de la tanda acotada fue cancelada antes de reintentar.'
                                : 'Se alcanzó el tope operativo de la tanda acotada antes de reintentar.'
                        );
                    }
                    ultimoError.noReintentar = true;
                    ultimoError.detenerLote = true;
                    break;
                }
            }

            // No registro mensajes originales de red ni respuestas potencialmente privadas.
            console.warn(`[DeepSeek] Error técnico en intento ${intento + 1}, reintentando en ${espera}ms.`);

            await esperar(espera, signalBackoff);
            if (guardiaIa?.cerrada || guardiaIa?.signal?.aborted || estaCancelada?.()) {
                const esCancel = Boolean(guardiaIa?.cancelada || estaCancelada?.());
                const codigoCorte = esCancel
                    ? 'CANCELADA'
                    : guardiaIa?.tiempoAgotado() || guardiaIa?.motivoCorte === 'tiempo_agotado'
                        ? 'LIMITE_TIEMPO'
                        : 'LIMITE_TANDA_CERRADA';
                if (telemetria) telemetria.corteReintento = codigoCorte;
                ultimoError = crearErrorRespuesta(
                    codigoCorte,
                    esCancel
                        ? 'La evaluación fue cancelada durante la espera de reintento.'
                        : 'La tanda acotada se detuvo durante la espera de reintento.'
                );
                ultimoError.noReintentar = true;
                ultimoError.detenerLote = true;
                break;
            }
        }
    }

    throw ultimoError;
}

/**
 * Envío un mensaje a DeepSeek y obtengo la respuesta.
 *
 * Uso el formato de chat completions de OpenAI:
 * - messages: array de objetos con { role, content }
 *   - role "system": le digo a la IA QUIÉN ES y CÓMO debe responder
 *   - role "user": el mensaje concreto que quiero que procese
 * - JSON explícito, razonamiento y presupuesto de salida según la tarea.
 * - No envío temperatura porque el proveedor la ignora con razonamiento.
 * - Timeout por tarea y hasta 3 reintentos transitorios con backoff.
 * - Metadatos seguros opcionales mediante opciones.alRecibirMetadatos.
 *
 * @param {string} mensajeSistema - Instrucciones para la IA (quién es, cómo responder).
 * @param {string} mensajeUsuario - El contenido a evaluar.
 * @param {string} [modelo] - Modelo a usar (default: DEEPSEEK_MODELO).
 * @returns {string} La respuesta de la IA en texto plano.
 */
async function consultarDeepSeek(mensajeSistema, mensajeUsuario, modelo, opciones = {}) {
    if (!DEEPSEEK_API_KEY || DEEPSEEK_API_KEY === 'tu_api_key_de_deepseek') {
        throw new Error(
            'DEEPSEEK_API_KEY no está configurada. Revisá el archivo .env.'
        );
    }

    const modeloEfectivo = normalizarModeloDeepSeek(modelo || DEEPSEEK_MODELO);
    if (!MODELOS_DEEPSEEK.includes(modeloEfectivo)) {
        throw new Error('El modelo DeepSeek configurado no es compatible.');
    }
    const configuracion = opciones.importacionCv ? CONFIGURACION_IMPORTACION : CONFIGURACION_DECISION;
    const inicio = Date.now();
    const metadatos = { modelo_solicitado: modeloEfectivo, max_tokens: configuracion.max_tokens };
    const telemetria = crearTelemetriaConsulta();
    if (typeof mensajeSistema === 'string') {
        metadatos.bytes_mensaje_sistema = Buffer.byteLength(mensajeSistema, 'utf8');
    }
    if (typeof mensajeUsuario === 'string') {
        metadatos.bytes_mensaje_usuario = Buffer.byteLength(mensajeUsuario, 'utf8');
    }
    const cuerpoJson = JSON.stringify({
        model: modeloEfectivo,
        messages: [
            { role: 'system', content: mensajeSistema },
            { role: 'user', content: mensajeUsuario },
        ],
        ...configuracion,
    });
    const opcionesFetch = {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${DEEPSEEK_API_KEY}`,
        },
        body: cuerpoJson,
    };
    const configBase = {
        timeoutMs: opciones.importacionCv ? TIMEOUT_IMPORTACION_MS : TIMEOUT_EVALUACION_MS,
        acotarRetryAfter: !opciones.importacionCv,
        guardiaIa: opciones.guardiaIa || null,
        modeloEfectivo,
        maxTokens: configuracion.max_tokens,
        ofertaId: opciones.ofertaId ?? null,
        estaCancelada: opciones.estaCancelada || null,
        signalEspera: opciones.signalEspera || null,
        telemetria,
        retornarReserva: true,
    };

    function aplicarMetadatosSobre(datos) {
        const eleccion = Array.isArray(datos?.choices) ? datos.choices[0] : null;
        // No acepto texto arbitrario del proveedor en ningún campo diagnóstico.
        if ([...MODELOS_DEEPSEEK, 'deepseek-v4-flash'].includes(datos?.model)) metadatos.modelo_reportado = datos.model;
        if (['stop', 'length', 'content_filter', 'tool_calls', 'function_call', 'aborted', 'insufficient_system_resource'].includes(eleccion?.finish_reason)) {
            metadatos.finish_reason = eleccion.finish_reason;
        } else {
            delete metadatos.finish_reason;
        }
        if (telemetria.tieneTokensEntrada) metadatos.tokens_entrada = telemetria.tokensEntrada;
        if (telemetria.tieneTokensSalida) metadatos.tokens_salida = telemetria.tokensSalida;
        if (telemetria.tieneTokensRazonamiento) metadatos.tokens_razonamiento = telemetria.tokensRazonamiento;
    }

    try {
        const { json: datos, reserva } = await fetchConTimeoutYRetry(DEEPSEEK_URL, opcionesFetch, {
            ...configBase,
            maxReintentos: MAX_REINTENTOS_TRANSPORTE,
        });
        aplicarMetadatosSobre(datos);

        const construirCuerpoCorrectivo = instruccion => {
            if (typeof instruccion !== 'string' || !instruccion.trim()) return cuerpoJson;
            return JSON.stringify({
                model: modeloEfectivo,
                messages: [
                    { role: 'system', content: mensajeSistema },
                    { role: 'user', content: `${mensajeUsuario}\n\nCORRECCIÓN DE FORMATO:\n${instruccion.trim()}` },
                ],
                ...configuracion,
            });
        };

        const validacion = validarRespuestaDeepSeek(datos);
        if (validacion.ok) {
            const check1 = (!opciones.importacionCv && typeof opciones.validarContenido === 'function')
                ? opciones.validarContenido(validacion.contenido, { esCorrectivo: false })
                : { ok: true };
            if (!check1 || check1.ok !== false) {
                if (telemetria.intentosHttp > 1) telemetria.recuperado = true;
                return validacion.contenido;
            }
            const codigoExtra = check1.codigo || 'RESPUESTA_INVALIDA';
            // Anoto el rechazo de contrato en la guardia incluso si no hay margen para el correctivo.
            reserva?.anotarResultadoContenido({ codigo: codigoExtra, estado: 'error' });
            if (!check1.permitirCorrectivo) {
                return validacion.contenido;
            }
            const cuerpoCorrectivoExtra = construirCuerpoCorrectivo(check1.instruccionCorrectiva);
            const elegibleExtra = tieneUsoVerificable(datos)
                && telemetria.intentosSinUso === 0
                && telemetria.intentosHttp < MAX_INTENTOS_HTTP_EVALUACION
                && !opciones.estaCancelada?.()
                && !opciones.guardiaIa?.cancelada
                && (!opciones.guardiaIa || opciones.guardiaIa.tieneMargenParaIntento({
                    esperaMs: 0,
                    payloadJson: cuerpoCorrectivoExtra,
                    modelo: modeloEfectivo,
                    maxTokens: configuracion.max_tokens,
                }).permitir === true);
            if (!elegibleExtra) {
                // Devuelvo el contenido original para que el evaluador diagnostique y contabilice una sola vez.
                return validacion.contenido;
            }
            registrarFalloIntento(telemetria, codigoExtra);

            const { json: datosCorrectivoExtra, reserva: reservaCorrectivoExtra } = await fetchConTimeoutYRetry(
                DEEPSEEK_URL,
                { ...opcionesFetch, body: cuerpoCorrectivoExtra },
                {
                    ...configBase,
                    maxReintentos: 0,
                    esCorrectivo: true,
                }
            );
            aplicarMetadatosSobre(datosCorrectivoExtra);

            const validacionCorrectivoExtra = validarRespuestaDeepSeek(datosCorrectivoExtra);
            if (!validacionCorrectivoExtra.ok) {
                reservaCorrectivoExtra?.anotarResultadoContenido({ codigo: validacionCorrectivoExtra.codigoMetadatos, estado: 'error' });
                registrarFalloIntento(telemetria, validacionCorrectivoExtra.codigoMetadatos);
                if (['CHOICES_AUSENTES', 'SALIDA_VACIA'].includes(validacionCorrectivoExtra.codigoMetadatos)) {
                    metadatos.codigo = validacionCorrectivoExtra.codigoMetadatos;
                }
                throw validacionCorrectivoExtra.error;
            }
            const check2 = opciones.validarContenido(validacionCorrectivoExtra.contenido, {
                esCorrectivo: true,
                veredictoBase: check1.veredictoBase ?? null,
            });
            if (check2 && check2.ok === false) {
                reservaCorrectivoExtra?.anotarResultadoContenido({ codigo: check2.codigo || 'RESPUESTA_INVALIDA', estado: 'error' });
                return validacionCorrectivoExtra.contenido;
            }
            telemetria.recuperado = true;
            telemetria.recuperadoCorrectivo = true;
            delete metadatos.codigo;
            return validacionCorrectivoExtra.contenido;
        }

        reserva?.anotarResultadoContenido({ codigo: validacion.codigoMetadatos, estado: 'error' });
        registrarFalloIntento(telemetria, validacion.codigoMetadatos);

        // Único intento correctivo acotado para stop + JSON_INVALIDO/SALIDA_VACIA dentro de los topes
        // y solo si el consumo y el margen son verificables en cualquier modo (ordinario o #170).
        const instruccionCorrectivaBase = typeof opciones.construirInstruccionCorrectiva === 'function'
            ? opciones.construirInstruccionCorrectiva({ codigo: validacion.codigoMetadatos })
            : null;
        const cuerpoCorrectivoBase = construirCuerpoCorrectivo(instruccionCorrectivaBase);
        const elegibleCorrectivo = !opciones.importacionCv
            && validacion.finishReason === 'stop'
            && (validacion.codigoMetadatos === 'JSON_INVALIDO' || validacion.codigoMetadatos === 'SALIDA_VACIA')
            && tieneUsoVerificable(datos)
            && telemetria.intentosSinUso === 0
            && telemetria.intentosHttp < MAX_INTENTOS_HTTP_EVALUACION
            && !opciones.estaCancelada?.()
            && !opciones.guardiaIa?.cancelada
            && (!opciones.guardiaIa || opciones.guardiaIa.tieneMargenParaIntento({
                esperaMs: 0,
                payloadJson: cuerpoCorrectivoBase,
                modelo: modeloEfectivo,
                maxTokens: configuracion.max_tokens,
            }).permitir === true);

        if (!elegibleCorrectivo) {
            if (['CHOICES_AUSENTES', 'SALIDA_VACIA'].includes(validacion.codigoMetadatos)) {
                metadatos.codigo = validacion.codigoMetadatos;
            }
            throw validacion.error;
        }

        const { json: datosCorrectivo, reserva: reservaCorrectivo } = await fetchConTimeoutYRetry(
            DEEPSEEK_URL,
            { ...opcionesFetch, body: cuerpoCorrectivoBase },
            {
                ...configBase,
                maxReintentos: 0,
                esCorrectivo: true,
            }
        );
        aplicarMetadatosSobre(datosCorrectivo);

        const validacionCorrectivo = validarRespuestaDeepSeek(datosCorrectivo);
        if (validacionCorrectivo.ok) {
            const check2Base = (!opciones.importacionCv && typeof opciones.validarContenido === 'function')
                ? opciones.validarContenido(validacionCorrectivo.contenido, { esCorrectivo: true, veredictoBase: null })
                : { ok: true };
            if (check2Base && check2Base.ok === false) {
                reservaCorrectivo?.anotarResultadoContenido({ codigo: check2Base.codigo || 'RESPUESTA_INVALIDA', estado: 'error' });
                return validacionCorrectivo.contenido;
            }
            telemetria.recuperado = true;
            telemetria.recuperadoCorrectivo = true;
            delete metadatos.codigo;
            return validacionCorrectivo.contenido;
        }

        reservaCorrectivo?.anotarResultadoContenido({ codigo: validacionCorrectivo.codigoMetadatos, estado: 'error' });
        registrarFalloIntento(telemetria, validacionCorrectivo.codigoMetadatos);
        if (['CHOICES_AUSENTES', 'SALIDA_VACIA'].includes(validacionCorrectivo.codigoMetadatos)) {
            metadatos.codigo = validacionCorrectivo.codigoMetadatos;
        }
        throw validacionCorrectivo.error;
    } catch (error) {
        const codigo = /^(?:SALIDA_TRUNCADA|SALIDA_INCOMPLETA|JSON_INVALIDO|TIMEOUT|CANCELADA|ERROR_TRANSPORTE|CUOTA_AGOTADA|HTTP_[45]\d{2}|LIMITE_SOLICITUDES_IA|LIMITE_TIEMPO|LIMITE_PRESUPUESTO_IA|LIMITE_TANDA_CERRADA|LIMITE_TANDA_CONCURRENTE|PRESUPUESTO_NO_VERIFICABLE|MODELO_DIVERGENTE)$/.test(error?.codigo)
            ? error.codigo : 'ERROR_TRANSPORTE';
        metadatos.codigo = metadatos.codigo || codigo;
        throw error;
    } finally {
        metadatos.duracion_ms = Math.max(0, Date.now() - inicio);
        // Un observador no debe cambiar el resultado ni provocar nuevas solicitudes.
        try {
            await opciones.alRecibirMetadatos?.(metadatos);
        } catch {}
        try {
            await opciones.alRegistrarTelemetria?.(construirSnapshotTelemetria(telemetria));
        } catch {}
    }
}

function crearErrorRespuesta(codigo, mensaje) {
    const error = new Error(mensaje);
    error.codigo = codigo;
    return error;
}

module.exports = {
    consultarDeepSeek,
    claveDeepSeekConfigurada,
    MODELOS_DEEPSEEK,
    normalizarModeloDeepSeek,
    CONFIGURACION_IMPORTACION,
    DEEPSEEK_URL,
    DEEPSEEK_MODELO,
    CONFIGURACION_DECISION,
};
