jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/modelos/oferta', () => ({
    obtenerOfertasPendientes: jest.fn(),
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

const APROBACION = { m: true, p: 81, r: 'JavaScript', o: 'JavaScript', c: ['stack_tecnologico', 'JavaScript'] };
const RESPUESTA_VALIDA = JSON.stringify(APROBACION);
const RAZON = 'Compatibilidad: «JavaScript».';
const OFERTA = {
    id: 26,
    titulo: 'Desarrollador junior',
    descripcion: 'OFERTA_PRIVADA: Desarrollo de aplicaciones con JavaScript y React.',
    modalidad: 'remoto',
    ubicacion: 'Argentina',
    estado_evaluacion: 'pendiente',
    porcentaje_match: null,
    firma_criterios_evaluacion: null,
};

function crearSobre(contenido = RESPUESTA_VALIDA, finalizacion = 'stop') {
    return { choices: [{ finish_reason: finalizacion, message: { content: contenido, reasoning_content: 'RAZONAMIENTO_PRIVADO' } }] };
}

describe('Issue #26: conecto el cliente DeepSeek real con el worker real', () => {
    let servicio;
    let ofertas;
    let cache;
    let lotes;
    let fetchSimulado;

    beforeEach(() => {
        jest.resetModules();
        jest.clearAllMocks();
        jest.replaceProperty(process, 'env', {
            ...process.env,
            DEEPSEEK_API_KEY: 'clave-sintetica-sin-acceso',
            DOTENV_CONFIG_QUIET: 'true',
        });
        fetchSimulado = jest.spyOn(global, 'fetch')
            .mockRejectedValue(new Error('No permito solicitudes no preparadas'));

        ofertas = require('../../src/modelos/oferta');
        cache = require('../../src/modelos/evaluacion-cache');
        lotes = require('../../src/modelos/evaluacion-lote');
        require('../../src/modelos/preferencia').obtenerPreferencias.mockResolvedValue({
            modelo_ia_evaluacion: 'deepseek-flash',
            nombre: 'PERFIL_PRIVADO',
            stack_tecnologico: ['JavaScript'],
            usar_prompt_personalizado: true,
            prompt_personalizado: 'PROMPT_PRIVADO: Evaluación sintética.',
        });
        ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...OFERTA }]);
        ofertas.actualizarEvaluacion.mockResolvedValue({ id: OFERTA.id });
        ofertas.registrarErrorEvaluacion.mockResolvedValue({ id: OFERTA.id });
        cache.buscarCache.mockResolvedValue(null);
        lotes.crearLote.mockResolvedValue({ id: 26 });
        servicio = require('../../src/servicios/servicio-evaluacion');
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    function responder(sobre) {
        fetchSimulado.mockResolvedValueOnce({ ok: true, json: async () => sobre });
    }

    function tamanosEnviados() {
        const [sistema, usuario] = JSON.parse(fetchSimulado.mock.calls[0][1].body).messages;
        expect(sistema.content).toContain('PERFIL_PRIVADO');
        expect(sistema.content).toContain('PROMPT_PRIVADO');
        expect(usuario.content).toContain('OFERTA_PRIVADA');
        return {
            bytes_mensaje_sistema: Buffer.from(sistema.content, 'utf8').length,
            bytes_mensaje_usuario: Buffer.from(usuario.content, 'utf8').length,
        };
    }

    function comprobarError(resumen, estado = 'pendiente') {
        expect(resumen).toMatchObject({
            total: 1, errores: 1, aprobadas: 0, rechazadas: 0,
            evaluadas: 0, procesadas: 1, pendientes: 1,
            activo: false, estado: 'error',
        });
        expect(resumen.detalle).toEqual([{
            id: OFERTA.id, titulo: OFERTA.titulo, estado,
            razon: expect.any(String), error: true,
        }]);
        expect(resumen.mensaje_error).toBe(resumen.detalle[0].razon);
        expect(resumen.mensaje_error.length).toBeGreaterThan(0);
        expect(servicio.obtenerProgresoEvaluacion()).toMatchObject({
            errores: 1, aprobadas: 0, rechazadas: 0, evaluadas: 0,
            estado: 'error', mensaje_error: resumen.mensaje_error,
        });
        expect(lotes.finalizarLote).toHaveBeenLastCalledWith(26, 'error');
    }

    test.each([
        ['salida truncada aunque el JSON esté completo', crearSobre(RESPUESTA_VALIDA, 'length'), 1],
        ['choices ausente', {}, 1],
        ['choices vacío', { choices: [] }, 1],
        ['texto vacío', crearSobre('   '), 1],
        ['JSON mal formado', crearSobre('{"match":'), 1],
        ['match con tipo inválido', crearSobre(JSON.stringify({ ...APROBACION, m: 'true' })), 1],
        ['match positivo con puntaje fuera de rango', crearSobre(JSON.stringify({ ...APROBACION, p: 101 })), 1],
    ])('mantengo pendiente sin decisión ni caché ante %s', async (_caso, sobre, intentosEsperados) => {
        for (let i = 0; i < intentosEsperados; i++) responder(sobre);

        const resumen = await servicio.evaluarOfertasPendientes();

        comprobarError(resumen);
        expect(fetchSimulado).toHaveBeenCalledTimes(intentosEsperados);
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(
            OFERTA.id, 'pendiente', resumen.mensaje_error,
            null, resumen.mensaje_error, null, null, null, OFERTA.descripcion
        );
        expect(ofertas.registrarErrorEvaluacion).not.toHaveBeenCalled();
        expect(cache.guardarCache).not.toHaveBeenCalled();
    });

    test.each([
        ['length', '{', 'SALIDA_TRUNCADA', 1],
        ['length', RESPUESTA_VALIDA, 'SALIDA_TRUNCADA', 1],
        ['content_filter', '{}', 'SALIDA_INCOMPLETA', 1],
        ['aborted', '{}', 'SALIDA_INCOMPLETA', 1],
        ['insufficient_system_resource', '{}', 'SALIDA_INCOMPLETA', 1],
        ['tool_calls', '{}', 'SALIDA_INCOMPLETA', 1],
        ['CV_PRIVADO', '{}', 'SALIDA_INCOMPLETA', 1],
        ['stop', 'CV_PRIVADO', 'JSON_INVALIDO', 2],
        ['stop', '', 'SALIDA_VACIA', 2],
        ['stop', '{"match":"CV_PRIVADO"}', 'RESPUESTA_INVALIDA', 1],
    ])('diagnostico %s sin filtrar contenido ni cachear', async (finishReason, contenido, codigo, intentosEsperados) => {
        for (let i = 0; i < intentosEsperados; i++) {
            responder({ ...crearSobre(contenido, finishReason), model: 'CV_PRIVADO', usage: {
                prompt_tokens: 12, completion_tokens: 8, completion_tokens_details: { reasoning_tokens: 3 },
            } });
        }
        const resumen = await servicio.evaluarOfertasPendientes();
        comprobarError(resumen);
        const mensajesEsperados = {
            SALIDA_TRUNCADA: 'Error al evaluar con DeepSeek: DeepSeek terminó la respuesta antes de completarla. No se obtuvo una evaluación nueva válida.',
            SALIDA_INCOMPLETA: 'Error al evaluar con DeepSeek: DeepSeek devolvió una respuesta incompleta. Volvé a intentar.',
        };
        if (mensajesEsperados[codigo]) expect(resumen.mensaje_error).toBe(mensajesEsperados[codigo]);
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(
            OFERTA.id, 'pendiente', resumen.mensaje_error,
            null, resumen.mensaje_error, null, null, null, OFERTA.descripcion
        );
        expect(ofertas.registrarErrorEvaluacion).not.toHaveBeenCalled();
        expect(console.error).toHaveBeenCalledTimes(1);
        expect(console.error).toHaveBeenCalledWith('[Evaluación] Fallo técnico de IA', {
            ...(codigo === 'RESPUESTA_INVALIDA' ? {} : { oferta_id: OFERTA.id }),
            codigo, modelo_solicitado: 'deepseek-flash', max_tokens: 8192,
            duracion_ms: expect.any(Number),
            tokens_entrada: 12 * intentosEsperados,
            tokens_salida: 8 * intentosEsperados,
            tokens_razonamiento: 3 * intentosEsperados,
            ...(finishReason === 'CV_PRIVADO' ? {} : { finish_reason: finishReason }),
            ...(codigo === 'RESPUESTA_INVALIDA' ? {
                version_contrato: 'evaluacion-v35',
                correlacion_id: expect.stringMatching(/^[a-f0-9]{16}$/),
                correlacion_lote: expect.stringMatching(/^[a-f0-9]{16}$/),
                fase_rechazo: 'lectura_contrato',
                categoria_rechazo: 'forma',
                regla_rechazo: 'claves_ausentes',
            } : {}),
            ...tamanosEnviados(),
        });
        expect(JSON.stringify(console.error.mock.calls)).not.toMatch(/PRIVAD[OA]|clave-sintetica-sin-acceso|Bearer/);
        expect(JSON.stringify([resumen, ofertas.actualizarEvaluacion.mock.calls])).not.toContain('CV_PRIVADO');
        expect(cache.guardarCache).not.toHaveBeenCalled();
        expect(fetchSimulado).toHaveBeenCalledTimes(intentosEsperados);
    });

    test('diagnostico choices ausente sin inventar finalización ni consumo', async () => {
        responder({});
        const resumen = await servicio.evaluarOfertasPendientes();
        comprobarError(resumen);
        expect(console.error).toHaveBeenCalledWith('[Evaluación] Fallo técnico de IA', {
            oferta_id: OFERTA.id, codigo: 'CHOICES_AUSENTES', modelo_solicitado: 'deepseek-flash',
            max_tokens: 8192, duracion_ms: expect.any(Number), ...tamanosEnviados(),
        });
        expect(fetchSimulado).toHaveBeenCalledTimes(1);
        expect(cache.guardarCache).not.toHaveBeenCalled();
    });

    test.each([
        [429, 4],
        [503, 4],
        ['timeout', 4],
        ['cancelacion', 1],
    ])('el worker registra transporte %s y recupera en una ejecución posterior', async (caso, intentosFallo) => {
        jest.useFakeTimers();
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        if (typeof caso === 'number') fetchSimulado.mockResolvedValue({ ok: false, status: caso, headers: { get: () => '0' } });
        else if (caso === 'timeout') fetchSimulado.mockImplementation((url, { signal }) => new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('CV_PRIVADO')));
        }));
        else fetchSimulado.mockRejectedValue(Object.assign(new Error('CV_PRIVADO'), { name: 'AbortError' }));
        try {
            const pendiente = servicio.evaluarOfertasPendientes();
            await jest.runAllTimersAsync();
            const resumen = await pendiente;
            comprobarError(resumen);
            expect(console.error).toHaveBeenCalledWith('[Evaluación] Fallo técnico de IA', {
                oferta_id: OFERTA.id, codigo: typeof caso === 'number' ? `HTTP_${caso}` : caso === 'timeout' ? 'TIMEOUT' : 'CANCELADA',
                modelo_solicitado: 'deepseek-flash', max_tokens: 8192, duracion_ms: expect.any(Number), ...tamanosEnviados(),
            });
            expect(JSON.stringify([resumen, console.error.mock.calls, ofertas.actualizarEvaluacion.mock.calls])).not.toContain('CV_PRIVADO');
            expect(cache.guardarCache).not.toHaveBeenCalled();
            expect(fetchSimulado).toHaveBeenCalledTimes(intentosFallo);
            responder(crearSobre());
            expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ errores: 0, aprobadas: 1 });
            expect(fetchSimulado).toHaveBeenCalledTimes(intentosFallo + 1);
            expect(cache.guardarCache).toHaveBeenCalledTimes(1);
        } finally {
            jest.useRealTimers();
        }
    });

    test('la cancelación descarta la respuesta tardía y no solicita la oferta siguiente', async () => {
        ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...OFERTA }, { ...OFERTA, id: 27 }]);
        fetchSimulado.mockImplementationOnce(async () => {
            await servicio.cancelarEvaluacionPendiente();
            return { ok: true, json: async () => crearSobre() };
        });
        expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ estado: 'cancelado', aprobadas: 0, procesadas: 0 });
        expect(fetchSimulado).toHaveBeenCalledTimes(1);
        expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
        expect(cache.guardarCache).not.toHaveBeenCalled();
        expect(console.error).not.toHaveBeenCalled();
    });

    test.each(['CV_PRIVADO', '"CV_PRIVADO"', '{"match":"CV_PRIVADO"}'])('el parser no publica valores rechazados: %s', texto => {
        const parser = require('../../src/servicios/evaluacion/parser-respuesta-ia');
        expect(JSON.stringify(parser.parsearRespuestaEvaluacionIa(texto))).not.toContain('CV_PRIVADO');
    });

    test('valido el JSON compacto y confirmo la caché después de persistir', async () => {
        responder(crearSobre());

        const resumen = await servicio.evaluarOfertasPendientes();

        expect(resumen).toMatchObject({
            total: 1, aprobadas: 1, rechazadas: 0, errores: 0,
            evaluadas: 1, pendientes: 0, estado: 'completado', mensaje_error: null,
        });
        expect(resumen.detalle).toEqual([{
            id: OFERTA.id, titulo: OFERTA.titulo,
            estado: 'aprobada', razon: RAZON, error: false,
        }]);
        expect(fetchSimulado).toHaveBeenCalledTimes(1);
        expect(JSON.parse(fetchSimulado.mock.calls[0][1].body).model).toBe('deepseek-flash');
        expect(fetchSimulado.mock.calls[0][1].headers.Authorization).toBe('Bearer clave-sintetica-sin-acceso');
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(
            OFERTA.id, 'aprobada', RAZON, 81, null,
            expect.objectContaining({ detectada: false, puntaje: 0 }),
            expect.any(String), expect.objectContaining({ decision_binaria: true }), OFERTA.descripcion
        );
        expect(cache.guardarCache).toHaveBeenCalledTimes(1);
        expect(cache.guardarCache).toHaveBeenCalledWith(
            expect.any(String), ofertas.actualizarEvaluacion.mock.calls[0][6],
            'deepseek-flash', expect.objectContaining({ match: true, porcentaje: 81, razon: RAZON })
        );
        expect(ofertas.registrarErrorEvaluacion).not.toHaveBeenCalled();
        expect(lotes.finalizarLote).toHaveBeenLastCalledWith(26, 'completado');
        expect(console.error).not.toHaveBeenCalled();
        expect(JSON.stringify([ofertas.actualizarEvaluacion.mock.calls, cache.guardarCache.mock.calls])).not.toContain('bytes_mensaje_');
    });

    test('conservo la aprobación y caché previas ante reevaluación explícita truncada y aplico el reintento válido', async () => {
        const anterior = {
            ...OFERTA,
            estado_evaluacion: 'aprobada',
            razon_evaluacion: 'Evaluación anterior válida',
            porcentaje_match: 90,
            fecha_evaluacion: '2026-01-01T00:00:00.000Z',
            firma_criterios_evaluacion: 'firma-anterior',
            evaluacion_error_mensaje: null,
        };
        const cacheAnterior = {
            match: true, porcentaje: 90, razon: anterior.razon_evaluacion,
            firma_criterios_evaluacion: anterior.firma_criterios_evaluacion,
        };
        const snapshotAnterior = structuredClone(anterior);
        const snapshotCache = structuredClone(cacheAnterior);
        cache.buscarCache.mockResolvedValue(cacheAnterior);
        responder(crearSobre(RESPUESTA_VALIDA, 'length'));

        const fallido = await servicio.evaluarOfertasPendientes([anterior]);

        comprobarError(fallido, 'aprobada');
        expect(fetchSimulado).toHaveBeenCalledTimes(1);
        expect(ofertas.obtenerOfertasPendientes).not.toHaveBeenCalled();
        expect(cache.buscarCache).not.toHaveBeenCalled();
        expect(ofertas.registrarErrorEvaluacion).toHaveBeenCalledTimes(1);
        expect(ofertas.registrarErrorEvaluacion).toHaveBeenCalledWith(
            anterior.id, fallido.mensaje_error, anterior.descripcion
        );
        expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
        expect(cache.guardarCache).not.toHaveBeenCalled();
        expect(anterior).toEqual(snapshotAnterior);
        expect(cacheAnterior).toEqual(snapshotCache);

        responder(crearSobre());
        const reintento = await servicio.evaluarOfertasPendientes([anterior]);

        expect(reintento).toMatchObject({
            errores: 0, aprobadas: 1, rechazadas: 0,
            evaluadas: 1, pendientes: 0, estado: 'completado', mensaje_error: null,
        });
        expect(reintento.detalle).toEqual([{
            id: anterior.id, titulo: anterior.titulo,
            estado: 'aprobada', razon: RAZON, error: false,
        }]);
        expect(fetchSimulado).toHaveBeenCalledTimes(2);
        expect(cache.buscarCache).not.toHaveBeenCalled();
        expect(ofertas.registrarErrorEvaluacion).toHaveBeenCalledTimes(1);
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(
            anterior.id, 'aprobada', RAZON, 81, null,
            expect.objectContaining({ detectada: false, puntaje: 0 }),
            expect.any(String), expect.objectContaining({ decision_binaria: true }), anterior.descripcion
        );
        expect(cache.guardarCache).toHaveBeenCalledTimes(1);
        expect(cache.guardarCache).toHaveBeenCalledWith(
            expect.any(String), ofertas.actualizarEvaluacion.mock.calls[0][6],
            'deepseek-flash', expect.objectContaining({ match: true, porcentaje: 81, razon: RAZON })
        );
        expect(lotes.finalizarLote).toHaveBeenLastCalledWith(26, 'completado');
    });
});
