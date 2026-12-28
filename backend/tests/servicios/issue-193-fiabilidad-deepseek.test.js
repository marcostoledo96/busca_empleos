'use strict';

// Pruebas focales de la issue #193 (Primera entrega P0):
// Fiabilidad de DeepSeek, clasificación por fase real, no reintento de causas no transitorias,
// único intento correctivo acotado para stop + JSON_INVALIDO/SALIDA_VACIA,
// preservación de decisiones válidas, fin del reencolamiento indefinido y reporte metricas_lote sanitizado.

jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/modelos/oferta', () => ({
    obtenerOfertasPendientes: jest.fn(),
    obtenerOfertasConErrores: jest.fn(),
    actualizarEvaluacion: jest.fn(),
    registrarErrorEvaluacion: jest.fn(),
}));
jest.mock('../../src/modelos/preferencia', () => ({ obtenerPreferencias: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-cache', () => ({
    buscarCache: jest.fn(),
    guardarCache: jest.fn(),
}));
jest.mock('../../src/modelos/evaluacion-lote', () => ({
    crearLote: jest.fn(),
    actualizarProgreso: jest.fn(),
    finalizarLote: jest.fn(),
}));

const RESPUESTA_VALIDA = JSON.stringify({ match: true, porcentaje: 82, razon: 'Compatible con stack.' });
const RESPUESTA_RECHAZO = JSON.stringify({ match: false, porcentaje: 25, razon: 'No cumple requisitos.' });
const RESPUESTA_INSUFICIENTE = JSON.stringify({
    match: false,
    porcentaje: 40,
    razon: 'Información insuficiente.',
    explicacion: {
        cumplidos: [],
        no_cumplidos: [],
        exclusiones: [],
        por_confirmar: [{
            requisito: 'Información suficiente de la oferta',
            tipo: 'obligatorio',
            evidencia_oferta: '',
            evidencia_perfil: '',
            explicacion: 'Faltan requisitos concretos.',
        }],
    },
});

function crearOferta(id, extras = {}) {
    return {
        id,
        titulo: `Desarrollador Junior ${id}`,
        descripcion: `Oferta sintética ${id} con TypeScript y Node.js.`,
        modalidad: 'remoto',
        ubicacion: 'Argentina',
        plataforma: 'computrabajo',
        estado_evaluacion: 'pendiente',
        porcentaje_match: null,
        razon_evaluacion: null,
        firma_criterios_evaluacion: null,
        fecha_evaluacion: null,
        evaluacion_error_mensaje: null,
        estado_postulacion: 'no_postulado',
        fecha_postulacion: null,
        nota_postulacion: null,
        prioridad_ia: false,
        puntaje_prioridad_ia: 0,
        evidencias_prioridad_ia: [],
        version_prioridad_ia: null,
        ...extras,
    };
}

function crearSobreHttp(content, finishReason = 'stop', usage = { prompt_tokens: 100, completion_tokens: 40, completion_tokens_details: { reasoning_tokens: 15 } }, extras = {}) {
    return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
            model: 'deepseek-flash',
            choices: [{ finish_reason: finishReason, message: { content, reasoning_content: 'RAZONAMIENTO_PRIVADO' } }],
            ...(usage !== undefined ? { usage } : {}),
            ...extras,
        }),
    };
}

function crearErrorHttp(status, body = null, retryAfter = null) {
    return {
        ok: false,
        status,
        headers: { get: (h) => (String(h).toLowerCase() === 'retry-after' ? retryAfter : null) },
        json: async () => {
            if (body === null) throw new Error('sin json');
            return body;
        },
        text: async () => (typeof body === 'string' ? body : JSON.stringify(body || {})),
    };
}

describe('Issue #193 Entrega 1 — Fiabilidad de DeepSeek y preservación de decisiones', () => {
    let deepseek;
    let servicio;
    let ofertas;
    let cache;
    let lotes;
    let prefs;
    let fetchSimulado;
    let consoleErrorSpy;
    let consoleWarnSpy;
    let consoleLogSpy;

    beforeEach(() => {
        jest.resetModules();
        jest.clearAllMocks();
        jest.replaceProperty(process, 'env', {
            ...process.env,
            DEEPSEEK_API_KEY: 'clave-sintetica-193',
            DOTENV_CONFIG_QUIET: 'true',
        });
        fetchSimulado = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('Fetch no preparado'));
        consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        consoleLogSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

        deepseek = require('../../src/config/deepseek');
        ofertas = require('../../src/modelos/oferta');
        cache = require('../../src/modelos/evaluacion-cache');
        lotes = require('../../src/modelos/evaluacion-lote');
        prefs = require('../../src/modelos/preferencia');

        prefs.obtenerPreferencias.mockResolvedValue({
            modelo_ia_evaluacion: 'deepseek-flash',
            nombre: 'PERFIL_PRIVADO_193',
            stack_tecnologico: ['TypeScript', 'Node.js'],
            conocimientos_ausentes: ['Active Directory'],
            zonas_preferidas: [],
        });
        ofertas.obtenerOfertasPendientes.mockResolvedValue([]);
        ofertas.obtenerOfertasConErrores.mockResolvedValue([]);
        ofertas.actualizarEvaluacion.mockImplementation(async (id, estado, razon, porcentaje, err, prio, firma, expl) => ({
            id,
            estado_evaluacion: estado,
            razon_evaluacion: razon,
            porcentaje_match: porcentaje,
            evaluacion_error_mensaje: err,
            prioridad_ia: Boolean(prio?.detectada),
            puntaje_prioridad_ia: prio?.puntaje || 0,
            evidencias_prioridad_ia: prio?.evidencias || [],
            firma_criterios_evaluacion: err ? null : firma,
            explicacion_evaluacion: expl,
            fecha_evaluacion: '2026-12-28T20:00:00.000Z',
        }));
        ofertas.registrarErrorEvaluacion.mockImplementation(async (id, mensaje) => ({
            id,
            evaluacion_error_mensaje: mensaje,
        }));
        cache.buscarCache.mockResolvedValue(null);
        cache.guardarCache.mockResolvedValue();
        lotes.crearLote.mockResolvedValue({ id: 193 });
        lotes.actualizarProgreso.mockResolvedValue();
        lotes.finalizarLote.mockResolvedValue({ id: 193, estado: 'completado' });

        servicio = require('../../src/servicios/servicio-evaluacion');
        servicio._resetearEstadoInterno();
    });

    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    describe('1. Matriz de las 12 causas y fases reales', () => {
        test.each([
            ['JSON truncado con stop', '{'],
            ['fences markdown con stop', '```json\n{}\n```'],
            ['array JSON con stop', '[]'],
            ['null JSON con stop', 'null'],
        ])('stop + %s se recupera con 1 único intento correctivo y acumula uso real', async (_caso, invalido) => {
            ofertas.obtenerOfertasPendientes.mockResolvedValue([crearOferta(1)]);
            fetchSimulado
                .mockResolvedValueOnce(crearSobreHttp(invalido, 'stop', { prompt_tokens: 100, completion_tokens: 30, completion_tokens_details: { reasoning_tokens: 10 } }))
                .mockResolvedValueOnce(crearSobreHttp(RESPUESTA_VALIDA, 'stop', { prompt_tokens: 105, completion_tokens: 45, completion_tokens_details: { reasoning_tokens: 15 } }));

            const resumen = await servicio.evaluarOfertasPendientes();

            expect(fetchSimulado).toHaveBeenCalledTimes(2);
            expect(resumen).toMatchObject({ total: 1, aprobadas: 1, rechazadas: 0, errores: 0, estado: 'completado' });
            expect(resumen.metricas_lote).toMatchObject({
                ofertas_procesadas: 1,
                ofertas_consultadas: 1,
                consultas_iniciales: 1,
                intentos_http: 2,
                fallos_iniciales_por_causa: { JSON_INVALIDO: 1 },
                fallos_por_intento_por_causa: { JSON_INVALIDO: 1 },
                fallos_finales_por_causa: {},
                recuperados: 1,
                recuperados_correctivo: 1,
                decisiones_validas: 1,
                aprobadas: 1,
                rechazadas: 0,
                avisos_insuficientes: 0,
                cache_hits: 0,
                excluidas_locales: 0,
                supersedidas: 0,
                no_procesadas: 0,
                uso_disponible: {
                    tokens_entrada: 205,
                    tokens_salida: 75,
                    tokens_razonamiento: 25,
                    intentos_con_uso: 2,
                    intentos_sin_uso: 0,
                },
            });
            expect(cache.guardarCache).toHaveBeenCalledTimes(1);
        });

        test.each([
            ['JSON inválido persistente', '{', 'JSON_INVALIDO'],
            ['salida vacía persistente', '', 'SALIDA_VACIA'],
            ['solo espacios persistente', '   ', 'SALIDA_VACIA'],
        ])('stop + %s falla tras exactamente 2 HTTP (nunca 3 ni 4) sin cachear ni rechazar', async (_caso, invalido, codigo) => {
            ofertas.obtenerOfertasPendientes.mockResolvedValue([crearOferta(2)]);
            fetchSimulado
                .mockResolvedValueOnce(crearSobreHttp(invalido, 'stop', { prompt_tokens: 90, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 5 } }))
                .mockResolvedValueOnce(crearSobreHttp(invalido, 'stop', { prompt_tokens: 90, completion_tokens: 25, completion_tokens_details: { reasoning_tokens: 8 } }));

            const resumen = await servicio.evaluarOfertasPendientes();

            expect(fetchSimulado).toHaveBeenCalledTimes(2);
            expect(resumen).toMatchObject({ total: 1, aprobadas: 0, rechazadas: 0, errores: 1, estado: 'error' });
            expect(resumen.detalle[0]).toMatchObject({ estado: 'pendiente', error: true });
            expect(cache.guardarCache).not.toHaveBeenCalled();
            expect(resumen.metricas_lote).toMatchObject({
                ofertas_consultadas: 1,
                intentos_http: 2,
                fallos_iniciales_por_causa: { [codigo]: 1 },
                fallos_por_intento_por_causa: { [codigo]: 2 },
                fallos_finales_por_causa: { [codigo]: 1 },
                recuperados: 0,
                recuperados_correctivo: 0,
                decisiones_validas: 0,
                uso_disponible: {
                    tokens_entrada: 180,
                    tokens_salida: 45,
                    tokens_razonamiento: 13,
                    intentos_con_uso: 2,
                    intentos_sin_uso: 0,
                },
            });
        });

        test.each([[''], ['   ']])('stop + salida vacía (%j) se recupera en 1 único intento correctivo', async vacio => {
            ofertas.obtenerOfertasPendientes.mockResolvedValue([crearOferta(3)]);
            fetchSimulado
                .mockResolvedValueOnce(crearSobreHttp(vacio, 'stop'))
                .mockResolvedValueOnce(crearSobreHttp(RESPUESTA_VALIDA, 'stop'));

            const resumen = await servicio.evaluarOfertasPendientes();

            expect(fetchSimulado).toHaveBeenCalledTimes(2);
            expect(resumen).toMatchObject({ aprobadas: 1, errores: 0 });
            expect(resumen.metricas_lote.fallos_iniciales_por_causa).toEqual({ SALIDA_VACIA: 1 });
            expect(resumen.metricas_lote.recuperados_correctivo).toBe(1);
        });

        test('sobre HTTP 200 malformado (SyntaxError en json()) no ejecuta intento correctivo (1 HTTP)', async () => {
            ofertas.obtenerOfertasPendientes.mockResolvedValue([crearOferta(4)]);
            fetchSimulado.mockResolvedValueOnce({
                ok: true,
                status: 200,
                headers: { get: () => null },
                json: async () => { throw new SyntaxError('CUERPO_PRIVADO'); },
            });

            const resumen = await servicio.evaluarOfertasPendientes();

            expect(fetchSimulado).toHaveBeenCalledTimes(1);
            expect(resumen).toMatchObject({ errores: 1, rechazadas: 0 });
            expect(resumen.metricas_lote).toMatchObject({
                intentos_http: 1,
                fallos_iniciales_por_causa: { JSON_INVALIDO: 1 },
                fallos_por_intento_por_causa: { JSON_INVALIDO: 1 },
                fallos_finales_por_causa: { JSON_INVALIDO: 1 },
                uso_disponible: { intentos_con_uso: 0, intentos_sin_uso: 1 },
            });
            expect(cache.guardarCache).not.toHaveBeenCalled();
        });

        test.each([
            ['match string', JSON.stringify({ match: 'true', porcentaje: 80, razon: 'Mal tipo' })],
            ['porcentaje > 100', JSON.stringify({ match: true, porcentaje: 101, razon: 'Fuera de rango' })],
            ['inconsistencia semántica (match true con exclusión obligatoria)', JSON.stringify({
                match: true,
                porcentaje: 80,
                razon: 'Contradicción',
                explicacion: {
                    cumplidos: [],
                    no_cumplidos: [],
                    por_confirmar: [],
                    exclusiones: [{ requisito: 'Docker', tipo: 'obligatorio', evidencia_oferta: 'Docker obligatorio', evidencia_perfil: 'Sin Docker' }],
                },
            })],
        ])('estructura inválida o incoherente (%s) → RESPUESTA_INVALIDA en 1 HTTP sin reintentos', async (_caso, payload) => {
            ofertas.obtenerOfertasPendientes.mockResolvedValue([crearOferta(5)]);
            fetchSimulado.mockResolvedValueOnce(crearSobreHttp(payload, 'stop'));

            const resumen = await servicio.evaluarOfertasPendientes();

            expect(fetchSimulado).toHaveBeenCalledTimes(1);
            expect(resumen).toMatchObject({ errores: 1, rechazadas: 0, aprobadas: 0 });
            expect(resumen.metricas_lote).toMatchObject({
                intentos_http: 1,
                fallos_iniciales_por_causa: { RESPUESTA_INVALIDA: 1 },
                fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                recuperados: 0,
            });
            expect(cache.guardarCache).not.toHaveBeenCalled();
        });

        test('truncamiento (length) con JSON completo → SALIDA_TRUNCADA en 1 HTTP, mismo max_tokens 8192', async () => {
            ofertas.obtenerOfertasPendientes.mockResolvedValue([crearOferta(6)]);
            fetchSimulado.mockResolvedValueOnce(crearSobreHttp(RESPUESTA_VALIDA, 'length', { prompt_tokens: 500, completion_tokens: 8192 }));

            const resumen = await servicio.evaluarOfertasPendientes();

            expect(fetchSimulado).toHaveBeenCalledTimes(1);
            expect(JSON.parse(fetchSimulado.mock.calls[0][1].body).max_tokens).toBe(8192);
            expect(resumen.metricas_lote).toMatchObject({
                intentos_http: 1,
                fallos_iniciales_por_causa: { SALIDA_TRUNCADA: 1 },
                fallos_por_intento_por_causa: { SALIDA_TRUNCADA: 1 },
                fallos_finales_por_causa: { SALIDA_TRUNCADA: 1 },
                uso_disponible: { tokens_entrada: 500, tokens_salida: 8192, intentos_con_uso: 1, intentos_sin_uso: 0 },
            });
        });

        test.each([
            ['content_filter', 'SALIDA_INCOMPLETA'],
            ['aborted', 'SALIDA_INCOMPLETA'],
            ['tool_calls', 'SALIDA_INCOMPLETA'],
            ['insufficient_system_resource', 'SALIDA_INCOMPLETA'],
        ])('cierre incompleto %s → 1 HTTP sin reintentos', async (finishReason, codigo) => {
            ofertas.obtenerOfertasPendientes.mockResolvedValue([crearOferta(7)]);
            fetchSimulado.mockResolvedValueOnce(crearSobreHttp(RESPUESTA_VALIDA, finishReason));

            const resumen = await servicio.evaluarOfertasPendientes();

            expect(fetchSimulado).toHaveBeenCalledTimes(1);
            expect(resumen.metricas_lote.fallos_finales_por_causa).toEqual({ [codigo]: 1 });
        });

        test('choices vacío → CHOICES_AUSENTES en 1 HTTP sin reintentos', async () => {
            ofertas.obtenerOfertasPendientes.mockResolvedValue([crearOferta(8)]);
            fetchSimulado.mockResolvedValueOnce({
                ok: true,
                status: 200,
                headers: { get: () => null },
                json: async () => ({ choices: [] }),
            });

            const resumen = await servicio.evaluarOfertasPendientes();

            expect(fetchSimulado).toHaveBeenCalledTimes(1);
            expect(resumen.metricas_lote.fallos_finales_por_causa).toEqual({ CHOICES_AUSENTES: 1 });
        });

        test.each([
            [401, null, 'HTTP_401'],
            [402, { error: { code: 'insufficient_balance', message: 'SALDO_PRIVADO' } }, 'HTTP_402'],
            [403, { error: { message: 'CLAVE_PRIVADA' } }, 'HTTP_403'],
            [429, { error: { code: 'insufficient_quota', message: 'CUOTA_PRIVADA' } }, 'CUOTA_AGOTADA'],
            [429, { error: { type: 'insufficient_balance', message: 'CUOTA_PRIVADA' } }, 'CUOTA_AGOTADA'],
            [429, { error: { code: 'quota_exceeded', message: 'CUOTA_PRIVADA' } }, 'CUOTA_AGOTADA'],
        ])('HTTP %s / cuota agotada (%s) → 1 HTTP, 0 reintentos, detiene lote y no filtra cuerpo', async (status, body, codigoEsperado) => {
            ofertas.obtenerOfertasPendientes.mockResolvedValue([crearOferta(9), crearOferta(10)]);
            fetchSimulado.mockResolvedValueOnce(crearErrorHttp(status, body, '0'));

            const resumen = await servicio.evaluarOfertasPendientes();

            expect(fetchSimulado).toHaveBeenCalledTimes(1);
            expect(resumen).toMatchObject({ total: 2, procesadas: 1, errores: 1, aprobadas: 0, rechazadas: 0, estado: 'error' });
            expect(resumen.metricas_lote).toMatchObject({
                ofertas_procesadas: 1,
                ofertas_consultadas: 1,
                intentos_http: 1,
                fallos_iniciales_por_causa: { [codigoEsperado]: 1 },
                fallos_por_intento_por_causa: { [codigoEsperado]: 1 },
                fallos_finales_por_causa: { [codigoEsperado]: 1 },
                no_procesadas: 1,
            });
            expect(JSON.stringify([resumen, consoleErrorSpy.mock.calls, consoleWarnSpy.mock.calls])).not.toMatch(/PRIVAD[OA]/);
        });

        test('transitorio 503 recuperado, tope duro de 4 HTTP totales y no encadenamiento tras correctivo fallido', async () => {
            jest.useFakeTimers();
            // Caso A: 503 + 200 válido → 2 HTTP, recuperado=1, recuperado_correctivo=0.
            ofertas.obtenerOfertasPendientes.mockResolvedValueOnce([crearOferta(11)]);
            fetchSimulado
                .mockResolvedValueOnce(crearErrorHttp(503, null, '0'))
                .mockResolvedValueOnce(crearSobreHttp(RESPUESTA_VALIDA, 'stop'));
            const pA = servicio.evaluarOfertasPendientes();
            await jest.runAllTimersAsync();
            const rA = await pA;
            expect(fetchSimulado).toHaveBeenCalledTimes(2);
            expect(rA.metricas_lote).toMatchObject({
                intentos_http: 2,
                fallos_iniciales_por_causa: { HTTP_503: 1 },
                fallos_por_intento_por_causa: { HTTP_503: 1 },
                fallos_finales_por_causa: {},
                recuperados: 1,
                recuperados_correctivo: 0,
            });

            // Caso B: 3 fallos 503 + intento 4 con stop+JSON_INVALIDO → 0 correctivos adicionales (tope duro 4 HTTP).
            fetchSimulado.mockReset();
            servicio._resetearEstadoInterno();
            ofertas.obtenerOfertasPendientes.mockResolvedValueOnce([crearOferta(12)]);
            fetchSimulado
                .mockResolvedValueOnce(crearErrorHttp(503, null, '0'))
                .mockResolvedValueOnce(crearErrorHttp(503, null, '0'))
                .mockResolvedValueOnce(crearErrorHttp(503, null, '0'))
                .mockResolvedValueOnce(crearSobreHttp('{', 'stop'));
            const pB = servicio.evaluarOfertasPendientes();
            await jest.runAllTimersAsync();
            const rB = await pB;
            expect(fetchSimulado).toHaveBeenCalledTimes(4);
            expect(rB.metricas_lote).toMatchObject({
                intentos_http: 4,
                fallos_iniciales_por_causa: { HTTP_503: 1 },
                fallos_por_intento_por_causa: { HTTP_503: 3, JSON_INVALIDO: 1 },
                fallos_finales_por_causa: { JSON_INVALIDO: 1 },
                recuperados: 0,
                recuperados_correctivo: 0,
            });

            // Caso C: stop+JSON_INVALIDO seguido de 503 en intento correctivo → termina en 2 HTTP (no encadena reintentos).
            fetchSimulado.mockReset();
            servicio._resetearEstadoInterno();
            ofertas.obtenerOfertasPendientes.mockResolvedValueOnce([crearOferta(13)]);
            fetchSimulado
                .mockResolvedValueOnce(crearSobreHttp('{', 'stop'))
                .mockResolvedValueOnce(crearErrorHttp(503, null, '0'));
            const pC = servicio.evaluarOfertasPendientes();
            await jest.runAllTimersAsync();
            const rC = await pC;
            expect(fetchSimulado).toHaveBeenCalledTimes(2);
            expect(rC.metricas_lote).toMatchObject({
                intentos_http: 2,
                fallos_iniciales_por_causa: { JSON_INVALIDO: 1 },
                fallos_por_intento_por_causa: { JSON_INVALIDO: 1, HTTP_503: 1 },
                fallos_finales_por_causa: { HTTP_503: 1 },
            });
        });

        test('AbortError en transporte → CANCELADA en 1 HTTP, sin reintentos', async () => {
            fetchSimulado.mockRejectedValueOnce(Object.assign(new Error('ABORT_PRIVADO'), { name: 'AbortError' }));
            await expect(deepseek.consultarDeepSeek('JSON', 'Texto')).rejects.toMatchObject({ codigo: 'CANCELADA' });
            expect(fetchSimulado).toHaveBeenCalledTimes(1);
        });

        test('cancelación de lote durante backoff de 503 frena el reintento sin nuevo envío HTTP', async () => {
            jest.useFakeTimers();
            ofertas.obtenerOfertasPendientes.mockResolvedValue([crearOferta(14), crearOferta(15)]);
            fetchSimulado.mockResolvedValueOnce(crearErrorHttp(503, null, '5'));

            const promesa = servicio.evaluarOfertasPendientes();
            await Promise.resolve();
            await jest.advanceTimersByTimeAsync(100);
            await servicio.cancelarEvaluacionPendiente();
            await jest.runAllTimersAsync();
            const resumen = await promesa;

            expect(fetchSimulado).toHaveBeenCalledTimes(1);
            expect(resumen.estado).toBe('error');
            expect(resumen.metricas_lote.intentos_http).toBe(1);
            expect(resumen.metricas_lote.fallos_finales_por_causa).toEqual({ CANCELADA: 1 });
            expect(resumen.metricas_lote.no_procesadas).toBe(1);
        });

        test('edición concurrente (CAS retorna null) → supersedida_concurrencia y cero caché', async () => {
            ofertas.obtenerOfertasPendientes.mockResolvedValue([crearOferta(16)]);
            ofertas.actualizarEvaluacion.mockResolvedValueOnce(null);
            fetchSimulado.mockResolvedValueOnce(crearSobreHttp(RESPUESTA_VALIDA, 'stop'));

            const resumen = await servicio.evaluarOfertasPendientes();

            expect(cache.guardarCache).not.toHaveBeenCalled();
            expect(resumen.supersedidas).toBe(1);
            expect(resumen.metricas_lote).toMatchObject({
                ofertas_procesadas: 1,
                ofertas_consultadas: 1,
                intentos_http: 1,
                supersedidas: 1,
                decisiones_validas: 0,
            });
        });

        test('CAS null en registrarErrorEvaluacion → supersedida_concurrencia y preserva estado', async () => {
            const previa = crearOferta(17, {
                estado_evaluacion: 'aprobada',
                porcentaje_match: 88,
                razon_evaluacion: 'Válida previa',
                fecha_evaluacion: '2026-12-01T00:00:00.000Z',
                firma_criterios_evaluacion: 'f'.repeat(64),
            });
            ofertas.registrarErrorEvaluacion.mockResolvedValueOnce(null);
            fetchSimulado.mockResolvedValueOnce(crearSobreHttp(RESPUESTA_VALIDA, 'length'));

            const resumen = await servicio.evaluarOfertasPendientes([previa]);

            expect(cache.guardarCache).not.toHaveBeenCalled();
            expect(resumen.supersedidas).toBe(1);
            expect(resumen.errores).toBe(0);
            expect(resumen.detalle[0].estado).toBe('supersedida_concurrencia');
        });

        test('fallo de persistencia en UPDATE → acumula telemetría, cero caché y lote error; fallo opcional de caché no revierte decisión', async () => {
            ofertas.obtenerOfertasPendientes.mockResolvedValueOnce([crearOferta(18)]);
            ofertas.actualizarEvaluacion.mockRejectedValueOnce(new Error('DB_CAIDA'));
            fetchSimulado.mockResolvedValueOnce(crearSobreHttp(RESPUESTA_VALIDA, 'stop', { prompt_tokens: 111, completion_tokens: 33, completion_tokens_details: { reasoning_tokens: 9 } }));

            await expect(servicio.evaluarOfertasPendientes()).rejects.toThrow('DB_CAIDA');
            expect(cache.guardarCache).not.toHaveBeenCalled();
            expect(lotes.finalizarLote).toHaveBeenLastCalledWith(193, 'error');
            expect(servicio.obtenerProgresoEvaluacion().metricas_lote).toMatchObject({
                ofertas_procesadas: 0,
                ofertas_consultadas: 1,
                consultas_iniciales: 1,
                intentos_http: 1,
                decisiones_validas: 0,
                no_procesadas: 1,
                uso_disponible: {
                    tokens_entrada: 111,
                    tokens_salida: 33,
                    tokens_razonamiento: 9,
                    intentos_con_uso: 1,
                    intentos_sin_uso: 0,
                },
            });

            servicio._resetearEstadoInterno();
            ofertas.obtenerOfertasPendientes.mockResolvedValueOnce([crearOferta(19)]);
            cache.guardarCache.mockRejectedValueOnce(new Error('CACHE_CAIDA'));
            fetchSimulado.mockResolvedValueOnce(crearSobreHttp(RESPUESTA_VALIDA, 'stop'));

            const ok = await servicio.evaluarOfertasPendientes();
            expect(ok).toMatchObject({ aprobadas: 1, errores: 0, estado: 'completado' });
        });
    });

    describe('2. Preservación completa y fin del reencolamiento indefinido', () => {
        test('preserva score, motivo, firma, prioridad, fecha y postulación ante fallo y aviso insuficiente', async () => {
            const previa = crearOferta(20, {
                estado_evaluacion: 'aprobada',
                porcentaje_match: 77,
                razon_evaluacion: 'Decisión válida previa',
                firma_criterios_evaluacion: 'a'.repeat(64),
                prioridad_ia: true,
                puntaje_prioridad_ia: 2,
                evidencias_prioridad_ia: ['Next.js'],
                version_prioridad_ia: 'v1',
                fecha_evaluacion: '2026-12-10T10:00:00.000Z',
                estado_postulacion: 'cv_enviado',
                fecha_postulacion: '2026-12-11',
                nota_postulacion: 'Nota personal intacta',
                explicacion_evaluacion: { decision_binaria: true },
            });
            const snapshot = structuredClone(previa);

            fetchSimulado.mockResolvedValueOnce(crearErrorHttp(401, null, null));
            const fallo = await servicio.evaluarOfertasPendientes([previa]);
            expect(fallo.errores).toBe(1);
            expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
            expect(ofertas.registrarErrorEvaluacion).toHaveBeenCalledTimes(1);
            expect(cache.guardarCache).not.toHaveBeenCalled();
            expect(previa).toEqual(snapshot);

            ofertas.registrarErrorEvaluacion.mockClear();
            fetchSimulado.mockResolvedValueOnce(crearSobreHttp(RESPUESTA_INSUFICIENTE, 'stop'));
            const aviso = await servicio.evaluarOfertasPendientes([previa]);
            expect(aviso.errores).toBe(0);
            expect(aviso.metricas_lote.avisos_insuficientes).toBe(1);
            expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
            expect(ofertas.registrarErrorEvaluacion).toHaveBeenCalledWith(20, 'AVISO_INSUFICIENTE', previa.descripcion);
            expect(cache.guardarCache).not.toHaveBeenCalled();
            expect(previa).toEqual(snapshot);

            // Una reevaluación válida sí puede sustituir la decisión anterior.
            ofertas.registrarErrorEvaluacion.mockClear();
            fetchSimulado.mockResolvedValueOnce(crearSobreHttp(RESPUESTA_RECHAZO, 'stop'));
            const nueva = await servicio.evaluarOfertasPendientes([previa]);
            expect(nueva).toMatchObject({ rechazadas: 1, errores: 0 });
            expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(
                20, 'rechazada', 'No cumple requisitos.', 25, null, null, expect.any(String),
                { decision_binaria: true }, previa.descripcion
            );
            expect(cache.guardarCache).toHaveBeenCalledTimes(1);
        });

        test('pasada ordinaria excluye fallos técnicos previos sin reencolar indefinidamente; selección explícita sí recupera', async () => {
            const conFalloPrevio = crearOferta(21, {
                evaluacion_error_mensaje: 'Error al evaluar con DeepSeek: DeepSeek no devolvió un objeto JSON válido. Volvé a intentar.',
                razon_evaluacion: 'Error al evaluar con DeepSeek: DeepSeek no devolvió un objeto JSON válido. Volvé a intentar.',
            });
            ofertas.obtenerOfertasPendientes.mockResolvedValue([conFalloPrevio]);

            const ordinaria = await servicio.evaluarOfertasPendientes();
            expect(ordinaria).toMatchObject({ total: 0, procesadas: 0, errores: 0 });
            expect(fetchSimulado).not.toHaveBeenCalled();

            fetchSimulado.mockResolvedValueOnce(crearSobreHttp(RESPUESTA_VALIDA, 'stop'));
            const explicita = await servicio.evaluarOfertasPendientes([conFalloPrevio]);
            expect(explicita).toMatchObject({ total: 1, aprobadas: 1, errores: 0 });
            expect(fetchSimulado).toHaveBeenCalledTimes(1);
        });
    });

    describe('3. Reporte agregado sanitizado por lote mixto', () => {
        test('contabiliza ofertas consultadas, intentos HTTP, caché, exclusión local, avisos y recuperados sin datos privados', async () => {
            const oExcluida = crearOferta(30, { titulo: 'Senior Java Dev', descripcion: 'Java obligatorio.' });
            const oSinDesc = crearOferta(31, { descripcion: '   ' });
            const oCache = crearOferta(32, { descripcion: 'Oferta en caché TypeScript.' });
            const oStopRecup = crearOferta(33, { descripcion: 'PRIVADO_CV_OFERTA_33 TypeScript.' });
            const oStopFail = crearOferta(34, { descripcion: 'PRIVADO_CV_OFERTA_34 Node.js.' });
            const oLength = crearOferta(35, { descripcion: 'PRIVADO_CV_OFERTA_35 React.' });
            ofertas.obtenerOfertasPendientes.mockResolvedValue([oExcluida, oSinDesc, oCache, oStopRecup, oStopFail, oLength]);

            const { crearHash, construirIdentidadEvaluacion } = require('../../src/servicios/evaluacion/identidad-evaluacion');
            const idCache = construirIdentidadEvaluacion(oCache, {
                modelo_ia_evaluacion: 'deepseek-flash',
                nombre: 'PERFIL_PRIVADO_193',
                stack_tecnologico: ['TypeScript', 'Node.js'],
                conocimientos_ausentes: ['Active Directory'],
                zonas_preferidas: [],
            });
            cache.buscarCache.mockImplementation(async (hash) => {
                if (hash === idCache.hash_oferta) {
                    return {
                        match: true,
                        porcentaje: 90,
                        razon: 'Desde caché',
                        firma_criterios_evaluacion: idCache.firma_criterios_evaluacion,
                        explicacion: { cumplidos: [], no_cumplidos: [], por_confirmar: [], exclusiones: [] },
                    };
                }
                return null;
            });

            fetchSimulado
                // oStopRecup: JSON inválido -> éxito en correctivo
                .mockResolvedValueOnce(crearSobreHttp('{', 'stop', { prompt_tokens: 100, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 5 } }))
                .mockResolvedValueOnce(crearSobreHttp(RESPUESTA_VALIDA, 'stop', { prompt_tokens: 100, completion_tokens: 30, completion_tokens_details: { reasoning_tokens: 10 } }))
                // oStopFail: vacío -> vacío persistente
                .mockResolvedValueOnce(crearSobreHttp('', 'stop', { prompt_tokens: 80, completion_tokens: 5 }))
                .mockResolvedValueOnce(crearSobreHttp('  ', 'stop', { prompt_tokens: 80, completion_tokens: 5 }))
                // oLength: truncamiento
                .mockResolvedValueOnce(crearSobreHttp(RESPUESTA_VALIDA, 'length', { prompt_tokens: 120, completion_tokens: 8192 }));

            const resumen = await servicio.evaluarOfertasPendientes();

            expect(crearHash).toBeDefined();
            expect(fetchSimulado).toHaveBeenCalledTimes(5);
            expect(resumen.metricas_lote).toEqual({
                ofertas_procesadas: 6,
                ofertas_consultadas: 3,
                consultas_iniciales: 3,
                intentos_http: 5,
                fallos_iniciales_por_causa: {
                    JSON_INVALIDO: 1,
                    SALIDA_VACIA: 1,
                    SALIDA_TRUNCADA: 1,
                },
                fallos_por_intento_por_causa: {
                    JSON_INVALIDO: 1,
                    SALIDA_VACIA: 2,
                    SALIDA_TRUNCADA: 1,
                },
                fallos_finales_por_causa: {
                    SALIDA_VACIA: 1,
                    SALIDA_TRUNCADA: 1,
                },
                recuperados: 1,
                recuperados_correctivo: 1,
                decisiones_validas: 3,
                aprobadas: 2,
                rechazadas: 1,
                avisos_insuficientes: 1,
                cache_hits: 1,
                excluidas_locales: 1,
                supersedidas: 0,
                no_procesadas: 0,
                latencia_total_ms: expect.any(Number),
                uso_disponible: {
                    tokens_entrada: 480,
                    tokens_salida: 8252,
                    tokens_razonamiento: 15,
                    intentos_con_uso: 5,
                    intentos_sin_uso: 0,
                },
            });
            const serializado = JSON.stringify(resumen.metricas_lote);
            expect(serializado).not.toMatch(/PRIVAD[OA]|RAZONAMIENTO|clave-sintetica/);
        });
    });
});
