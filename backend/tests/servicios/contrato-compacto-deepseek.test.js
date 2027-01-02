'use strict';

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

const {
    CATEGORIAS_RECHAZO_CONTRATO,
    FASES_RECHAZO_CONTRATO,
    REGLAS_RECHAZO_CONTRATO,
    SUBCAUSAS_MOTIVO_INVALIDO,
    MAX_MOTIVO,
    normalizarMotivoCompacto,
    diagnosticarContratoCompacto,
} = require('../../src/servicios/evaluacion/contrato-compacto');
const {
    VERSION_CONTRATO_EVALUACION,
    VERSION_COMPACTA_V35_HISTORICA,
    VERSION_EVIDENCIA_HISTORICA,
    construirIdentidadEvaluacion,
    construirCriteriosEvaluacion,
    obtenerVigenciaEvaluacion,
} = require('../../src/servicios/evaluacion/identidad-evaluacion');
const {
    INSTRUCCIONES_CONTRATO_COMPACTO,
    INSTRUCCIONES_DECISION_EVIDENCIA,
    construirInstruccionesDesdePreferencias,
    construirPromptEvaluacion,
    construirInstruccionCorrectiva,
} = require('../../src/servicios/evaluacion/entradas-evaluacion');

const PERFIL_BASE = {
    nombre: 'PERFIL_CANARIO_PRIVADO',
    nivel_experiencia: 'junior',
    nivel_real_seniority: 'junior',
    anios_experiencia_reales: 1,
    stack_tecnologico: ['TypeScript', 'Node.js', 'Angular', 'PostgreSQL'],
    conocimientos_ausentes: ['PHP', 'Active Directory'],
    perfil_profesional: 'PERFIL_LIBRE_CANARIO: Desarrollé una API en TypeScript y Node.js.',
    zonas_preferidas: ['CABA', 'GBA Oeste'],
    modelo_ia_evaluacion: 'deepseek-flash',
};

const OFERTA_BASE = {
    id: 20401,
    titulo: 'Desarrollador TypeScript Junior',
    descripcion: 'OFERTA_CANARIO_PRIVADO: Buscamos dev Jr con TypeScript y Node.js. Remoto Argentina.',
    modalidad: 'remoto',
    ubicacion: 'Argentina',
    plataforma: 'linkedin',
    nivel_requerido: 'junior',
    estado_evaluacion: 'pendiente',
    porcentaje_match: null,
    firma_criterios_evaluacion: null,
};

function crearSobre(contenido, finishReason = 'stop', usage = { prompt_tokens: 100, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 5 } }) {
    return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
            choices: [{ finish_reason: finishReason, message: { content: contenido, reasoning_content: 'RAZONAMIENTO_CANARIO' } }],
            usage,
        }),
    };
}

function crearErrorHttp(status, body = null) {
    return {
        ok: false,
        status,
        headers: { get: () => '0' },
        json: async () => body || { error: { message: 'ERROR_HTTP_CANARIO' } },
    };
}

describe('Issue #204 (simplificado) — Contrato compacto estructural evaluacion-v36', () => {
    let servicio;
    let ofertas;
    let cache;
    let lotes;
    let fetchSimulado;
    let consoleErrorSpy;
    let consoleWarnSpy;
    let consoleLogSpy;

    beforeEach(() => {
        jest.resetModules();
        jest.clearAllMocks();
        jest.replaceProperty(process, 'env', {
            ...process.env,
            NODE_ENV: 'test',
            DEEPSEEK_API_KEY: 'clave-sintetica-canario',
            DOTENV_CONFIG_QUIET: 'true',
        });
        fetchSimulado = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('HTTP inesperado'));
        consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        consoleLogSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

        ofertas = require('../../src/modelos/oferta');
        cache = require('../../src/modelos/evaluacion-cache');
        lotes = require('../../src/modelos/evaluacion-lote');
        require('../../src/modelos/preferencia').obtenerPreferencias.mockResolvedValue(structuredClone(PERFIL_BASE));
        ofertas.actualizarEvaluacion.mockImplementation(async (id, estado, razon, porcentaje, err, _prio, firma, expl) => ({
            id, estado_evaluacion: estado, razon_evaluacion: razon, porcentaje_match: porcentaje,
            evaluacion_error_mensaje: err, firma_criterios_evaluacion: err ? null : firma, explicacion_evaluacion: expl,
        }));
        ofertas.registrarErrorEvaluacion.mockImplementation(async (id, err) => ({ id, evaluacion_error_mensaje: err }));
        cache.buscarCache.mockResolvedValue(null);
        cache.guardarCache.mockResolvedValue();
        lotes.crearLote.mockResolvedValue({ id: 204 });
        lotes.actualizarProgreso.mockResolvedValue();
        lotes.finalizarLote.mockResolvedValue({ id: 204, estado: 'completado' });
        servicio = require('../../src/servicios/servicio-evaluacion');
        servicio._resetearEstadoInterno();
    });

    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    describe('1. Respuestas válidas equivalentes en ES/EN, citas no literales y paráfrasis', () => {
        test.each([
            [
                'respuesta sintética exacta Camarero (Necesitamos)',
                'Necesitamos un Camarero para servir mesas.',
                { m: false, p: 0, r: 'Camarero', o: 'Necesitamos un Camarero para servir mesas.', c: null },
            ],
            [
                'variante equivalente con Buscamos',
                'Buscamos un Camarero para servir mesas.',
                { m: false, p: 0, r: 'Rol no tecnológico: camarero para atención en salón.', o: 'Buscamos personal para servir mesas.', c: null },
            ],
            [
                'equivalente en inglés (We are looking for)',
                'We are looking for a waiter to serve tables.',
                { m: false, p: 0, r: 'Rol no tecnológico: atención de mesas.', o: 'We are looking for a waiter to serve tables.', c: null },
            ],
            [
                'contracontrol: desarrollador que crea software para camareros',
                'Buscamos desarrollador junior TypeScript para crear software para camareros.',
                { m: true, p: 82, r: 'Coincide: desarrollo de software con TypeScript para gastronomía.', o: 'Software para gestión de mesas.', c: 'Stack confirmado: TypeScript' },
            ],
            [
                'años con professional sin veto regex',
                'We require 3+ years of professional experience in TypeScript.',
                { m: true, p: 65, r: 'Tiene base práctica en TypeScript equivalente para rol junior.', o: '3+ years of professional experience', c: ['perfil_profesional', 'API en TypeScript'] },
            ],
            [
                'años sin professional ni literal exacto',
                'Ideally 2 years of experience with Node.js (preferred, not mandatory).',
                { m: true, p: 78, r: 'Los años son preferidos y el candidato domina Node.js.', o: 'Experiencia deseable en Node.js', c: 'Domina Node.js en proyectos propios' },
            ],
            [
                'evidencias o y c omitidas o null',
                'Buscamos QA Tester Jr para pruebas web.',
                { m: true, p: 70, r: 'Compatible con el perfil QA Junior.' },
            ],
            [
                'evidencias o y c vacías',
                'Buscamos dev Jr React.',
                { m: true, p: 55, r: 'Compatible con el stack del candidato.', o: '', c: '' },
            ],
            [
                'evidencia opcional o demasiado larga (se descarta sin invalidar decisión)',
                'Buscamos dev Jr Angular.',
                { m: true, p: 75, r: 'Experiencia acreditada con Angular.', o: 'Angular y TypeScript. '.repeat(20) },
            ],
            [
                'evidencia opcional c multilínea (se descarta sin invalidar decisión)',
                'Buscamos dev Jr Angular y Playwright.',
                { m: true, p: 75, r: 'Experiencia acreditada con Angular.', c: 'Angular\nPlaywright' },
            ],
            [
                'evidencia opcional o/c de tipo inválido o tupla incompleta (se descarta)',
                'Buscamos dev Jr TypeScript.',
                { m: true, p: 75, r: 'Compatible con TypeScript.', o: 123, c: ['stack_tecnologico'] },
            ],
            [
                'c como tupla [campo, texto] con texto libre',
                'Requiere PostgreSQL para backend.',
                { m: true, p: 88, r: 'Coincide con experiencia confirmada en PostgreSQL.', o: 'PostgreSQL requerido', c: ['stack_tecnologico', 'PostgreSQL confirmado'] },
            ],
        ])('acepta %s', async (_caso, descripcion, payload) => {
            const oferta = { ...OFERTA_BASE, descripcion };
            fetchSimulado.mockResolvedValueOnce(crearSobre(JSON.stringify(payload)));

            const res = await servicio.evaluarOferta(oferta, undefined, undefined, PERFIL_BASE);
            expect(res.error).toBeFalsy();
            expect(res.invalido).toBeFalsy();
            expect(res.match).toBe(payload.m);
            expect(res.porcentaje).toBe(payload.p);
            expect(res.razon).toBe(payload.r);
            expect(res.firma_criterios_evaluacion).toMatch(/^[a-f0-9]{64}$/);
            const grupo = payload.m ? 'cumplidos' : 'no_cumplidos';
            expect(res.explicacion[grupo]).toHaveLength(1);
            expect(res.explicacion.exclusiones).toEqual([]);
        });

        test('v36 no concatena INSTRUCCIONES_DECISION_EVIDENCIA, mientras v34 la conserva para hash histórico', () => {
            const v36 = construirCriteriosEvaluacion(PERFIL_BASE, { version: VERSION_CONTRATO_EVALUACION });
            const v34 = construirCriteriosEvaluacion(PERFIL_BASE, { version: VERSION_EVIDENCIA_HISTORICA });
            expect(v36.mensaje_sistema).not.toContain(INSTRUCCIONES_DECISION_EVIDENCIA);
            expect(v34.mensaje_sistema).toContain(INSTRUCCIONES_DECISION_EVIDENCIA);
            expect(v36.version).toBe('evaluacion-v36');
        });
    });

    describe('2. Rechazos estructurales cerrados y no falsos positivos en claves anidadas', () => {
        test.each([
            ['no texto', 42, FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.JSON_NO_TEXTO, null],
            ['JSON inválido', '{invalido', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.JSON_INVALIDO, null],
            ['JSON array', '[]', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.JSON_NO_OBJETO, null],
            ['JSON primitivo', '"ok"', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.JSON_NO_OBJETO, null],
            ['claves duplicadas en raíz', '{"m":true,"m":false,"p":50,"r":"ok"}', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.CLAVES_DUPLICADAS, null],
            ['objeto vacío', '{}', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.CLAVES_AUSENTES, null],
            ['falta p en decisión', '{"m":true,"r":"Compatible"}', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.CLAVES_AUSENTES, null],
            ['clave extra', '{"m":true,"p":50,"r":"ok","extra":1}', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.CLAVES_EXTRA, null],
            ['m string', '{"m":"true","p":50,"r":"ok"}', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.TIPO_O_RANGO_INVALIDO, null],
            ['p > 100', '{"m":true,"p":101,"r":"ok"}', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.TIPO_O_RANGO_INVALIDO, null],
            ['p decimal', '{"m":true,"p":50.5,"r":"ok"}', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.TIPO_O_RANGO_INVALIDO, null],
            ['diagnóstico con motivo inválido', '{"m":null,"r":"otro"}', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.DIAGNOSTICO_INVALIDO, null],
            ['diagnóstico con puntaje no null', '{"m":null,"p":10,"r":"aviso"}', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.DIAGNOSTICO_INVALIDO, null],
            ['motivo vacío', '{"m":true,"p":50,"r":"   "}', FASES_RECHAZO_CONTRATO.VALIDACION_ESTRUCTURA, CATEGORIAS_RECHAZO_CONTRATO.MOTIVO, REGLAS_RECHAZO_CONTRATO.MOTIVO_INVALIDO, 'motivo_vacio'],
            ['motivo > 500 chars', JSON.stringify({ m: true, p: 50, r: 'a'.repeat(501) }), FASES_RECHAZO_CONTRATO.VALIDACION_ESTRUCTURA, CATEGORIAS_RECHAZO_CONTRATO.MOTIVO, REGLAS_RECHAZO_CONTRATO.MOTIVO_INVALIDO, 'motivo_demasiado_largo'],
            ['motivo con control char', '{"m":true,"p":50,"r":"ok\\u0007"}', FASES_RECHAZO_CONTRATO.VALIDACION_ESTRUCTURA, CATEGORIAS_RECHAZO_CONTRATO.MOTIVO, REGLAS_RECHAZO_CONTRATO.MOTIVO_INVALIDO, 'motivo_caracteres_control'],
        ])('rechaza %s con diagnóstico cerrado', (_nombre, entrada, fase, categoria, regla, subcausa) => {
            expect(diagnosticarContratoCompacto(entrada)).toEqual({
                ok: false,
                diagnostico: { fase, categoria, regla, ...(subcausa ? { subcausa } : {}) },
            });
        });

        test('evidencia opcional inutilizable se descarta a cadena vacía sin fabricar contenido ni rechazar', () => {
            expect(diagnosticarContratoCompacto(JSON.stringify({
                m: true, p: 75, r: 'Experiencia acreditada con Angular.',
                o: 'Angular y TypeScript. '.repeat(20), c: 'Angular\nPlaywright',
            }))).toEqual({
                ok: true,
                valor: {
                    match: true, porcentaje: 75,
                    motivo: 'Experiencia acreditada con Angular.',
                    evidenciaOferta: '', evidenciaPerfil: '',
                },
            });
            expect(diagnosticarContratoCompacto(JSON.stringify({
                m: true, p: 75, r: 'Compatible.', c: ['stack\u0007', 'Angular'], o: 123,
            }))).toEqual({
                ok: true,
                valor: { match: true, porcentaje: 75, motivo: 'Compatible.', evidenciaOferta: '', evidenciaPerfil: '' },
            });
            expect(diagnosticarContratoCompacto(JSON.stringify({
                m: true, p: 75, r: 'Compatible.', c: ['stack_tecnologico', 'Angular\nPlaywright'], o: 'a'.repeat(401),
            }))).toEqual({
                ok: true,
                valor: { match: true, porcentaje: 75, motivo: 'Compatible.', evidenciaOferta: '', evidenciaPerfil: '' },
            });
        });

        test('dos puntos dentro de string o clave anidada no generan falso positivo de duplicado', () => {
            const salida = '{"m":true,"p":70,"r":"Nota: compatible con TypeScript: Junior","o":"Requisitos: TypeScript","c":["stack_tecnologico","TypeScript"]}';
            expect(diagnosticarContratoCompacto(salida).ok).toBe(true);
        });
    });

    describe('3. Diagnósticos auténticos sin cachear ni convertir en errores o rechazos', () => {
        test.each([
            ['aviso mínimo', { m: null, r: 'aviso' }, 'aviso_insuficiente'],
            ['perfil mínimo', { m: null, r: 'perfil' }, 'perfil_por_confirmar'],
            ['aviso con nulos opcionales', { m: null, p: null, r: 'aviso', o: null, c: null }, 'aviso_insuficiente'],
            ['perfil con nulos opcionales', { m: null, p: null, r: 'perfil', o: null, c: null }, 'perfil_por_confirmar'],
            ['perfil con o opcional demasiado largo (se descarta)', { m: null, r: 'perfil', o: 'Angular y TypeScript. '.repeat(20) }, 'perfil_por_confirmar'],
            ['aviso con c opcional multilínea (se descarta)', { m: null, r: 'aviso', c: 'Angular\nPlaywright' }, 'aviso_insuficiente'],
        ])('conserva diagnóstico %s', async (_caso, payload, flag) => {
            fetchSimulado.mockResolvedValueOnce(crearSobre(JSON.stringify(payload)));
            const res = await servicio.evaluarOferta(OFERTA_BASE, undefined, undefined, PERFIL_BASE);
            expect(res).toMatchObject({
                match: null,
                pendiente: true,
                [flag]: true,
                porcentaje: null,
                error: false,
                firma_criterios_evaluacion: null,
            });
            expect(cache.guardarCache).not.toHaveBeenCalled();
        });
    });

    describe('4. Fiabilidad de lote, caché, CAS, errores globales y logs opacos', () => {
        test('fallo estructural aislado queda pendiente, preserva historial, no cachea y no frena ofertas válidas', async () => {
            const o1 = { ...OFERTA_BASE, id: 1 };
            const o2 = {
                ...OFERTA_BASE, id: 2,
                estado_evaluacion: 'aprobada', porcentaje_match: 80, razon_evaluacion: 'Previa válida',
                fecha_evaluacion: '2026-12-01T00:00:00.000Z', firma_criterios_evaluacion: 'a'.repeat(64),
            };
            const o3 = { ...OFERTA_BASE, id: 3 };
            ofertas.obtenerOfertasPendientes.mockResolvedValue([o1, o2, o3]);

            const ordenEscrituras = [];
            ofertas.actualizarEvaluacion.mockImplementation(async (id, estado, razon, porcentaje, err, _prio, firma, expl) => {
                ordenEscrituras.push(`oferta:${id}:${estado}`);
                return { id, estado_evaluacion: estado, razon_evaluacion: razon, porcentaje_match: porcentaje, evaluacion_error_mensaje: err, firma_criterios_evaluacion: err ? null : firma, explicacion_evaluacion: expl };
            });
            cache.guardarCache.mockImplementation(async () => {
                ordenEscrituras.push('cache');
            });

            fetchSimulado
                .mockResolvedValueOnce(crearSobre(JSON.stringify({ m: true, p: 80, r: 'Compatible con TypeScript.', o: 'TS', c: 'TypeScript' })))
                .mockResolvedValueOnce(crearSobre('{"m":true,"p":101,"r":"FUERA_RANGO_CANARIO"}'))
                .mockResolvedValueOnce(crearSobre(JSON.stringify({ m: false, p: 20, r: 'Requiere Java obligatorio.', o: 'Java obligatorio', c: null })));

            const resumen = await servicio.evaluarOfertasPendientes([o1, o2, o3]);

            expect(fetchSimulado).toHaveBeenCalledTimes(3);
            expect(resumen).toMatchObject({ total: 3, procesadas: 3, aprobadas: 1, rechazadas: 1, errores: 1, estado: 'error' });
            expect(resumen.metricas_lote).toMatchObject({
                version_contrato: 'evaluacion-v36',
                ofertas_procesadas: 3,
                no_procesadas: 0,
                intentos_http: 3,
                reintentos_http: 0,
                intentos_correctivos: 0,
                decisiones_validas: 2,
                aprobadas: 1,
                rechazadas: 1,
                fallos_iniciales_por_causa: { RESPUESTA_INVALIDA: 1 },
                fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                rechazos_contrato_por_categoria: { forma: 1 },
                rechazos_contrato_por_regla: { tipo_o_rango_invalido: 1 },
            });
            // o2 conservó su decisión previa mediante registrarErrorEvaluacion.
            expect(ofertas.registrarErrorEvaluacion).toHaveBeenCalledWith(2, expect.any(String), o2.descripcion);
            // La caché se escribió sólo para las 2 ofertas válidas y estrictamente después de persistir cada oferta.
            expect(ordenEscrituras).toEqual(['oferta:1:aprobada', 'cache', 'oferta:3:rechazada', 'cache']);

            // Logs opacos: sin oferta_id en RESPUESTA_INVALIDA ni canarios privados.
            expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
            const [etiqueta, carga] = consoleErrorSpy.mock.calls[0];
            expect(etiqueta).toBe('[Evaluación] Fallo técnico de IA');
            expect(carga).not.toHaveProperty('oferta_id');
            expect(carga).toMatchObject({
                codigo: 'RESPUESTA_INVALIDA',
                version_contrato: 'evaluacion-v36',
                fase_rechazo: 'lectura_contrato',
                categoria_rechazo: 'forma',
                regla_rechazo: 'tipo_o_rango_invalido',
            });
            const serializadoLogs = JSON.stringify([consoleErrorSpy.mock.calls, consoleWarnSpy.mock.calls, consoleLogSpy.mock.calls, resumen.metricas_lote]);
            expect(serializadoLogs).not.toMatch(/CANARIO|clave-sintetica-canario|Bearer/);
        });

        test.each([
            ['CUOTA_AGOTADA', crearErrorHttp(429, { error: { code: 'insufficient_quota', message: 'CUOTA_CANARIO' } })],
            ['HTTP_401', crearErrorHttp(401, { error: { message: 'AUTH_CANARIO' } })],
        ])('error global %s detiene el lote sin convertir errores en decisiones', async (codigo, respuestaHttp) => {
            ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...OFERTA_BASE, id: 10 }, { ...OFERTA_BASE, id: 11 }]);
            fetchSimulado.mockResolvedValueOnce(respuestaHttp);

            const resumen = await servicio.evaluarOfertasPendientes();
            expect(fetchSimulado).toHaveBeenCalledTimes(1);
            expect(resumen).toMatchObject({ total: 2, procesadas: 1, errores: 1, aprobadas: 0, rechazadas: 0, estado: 'error' });
            expect(resumen.metricas_lote.fallos_finales_por_causa).toEqual({ [codigo]: 1 });
            expect(resumen.metricas_lote.no_procesadas).toBe(1);
            expect(cache.guardarCache).not.toHaveBeenCalled();
            expect(JSON.stringify(consoleErrorSpy.mock.calls)).not.toContain('CANARIO');
        });

        test.each([503, 429])('HTTP %i con Retry-After: 120 corta el lote tras 1 solo HTTP sin multiplicarse por oferta', async status => {
            ofertas.obtenerOfertasPendientes.mockResolvedValue([
                { ...OFERTA_BASE, id: 101 },
                { ...OFERTA_BASE, id: 102 },
                { ...OFERTA_BASE, id: 103 },
            ]);
            fetchSimulado.mockResolvedValue({
                ok: false,
                status,
                headers: { get: h => (String(h).toLowerCase() === 'retry-after' ? '120' : null) },
                json: async () => ({ error: { message: 'RATE_OR_UNAVAILABLE_CANARIO' } }),
            });

            const resumen = await servicio.evaluarOfertasPendientes();
            expect(fetchSimulado).toHaveBeenCalledTimes(1);
            expect(resumen).toMatchObject({ total: 3, procesadas: 1, errores: 1, aprobadas: 0, rechazadas: 0, estado: 'error' });
            expect(resumen.metricas_lote).toMatchObject({
                ofertas_procesadas: 1,
                no_procesadas: 2,
                intentos_http: 1,
                reintentos_http: 0,
                fallos_finales_por_causa: { [`HTTP_${status}`]: 1 },
            });
            expect(cache.guardarCache).not.toHaveBeenCalled();
            expect(JSON.stringify(consoleErrorSpy.mock.calls)).not.toContain('CANARIO');
        });

        test('reutiliza caché vigente v35, separa de v34 y descarta entrada sin ítems decisivos o con veto local', async () => {
            const identidadV35 = construirIdentidadEvaluacion(OFERTA_BASE, PERFIL_BASE);
            const identidadV34 = construirIdentidadEvaluacion(OFERTA_BASE, PERFIL_BASE, { version: VERSION_EVIDENCIA_HISTORICA });
            expect(identidadV35.firma_criterios_evaluacion).not.toBe(identidadV34.firma_criterios_evaluacion);

            // Caché sin ítems decisivos -> miss.
            cache.buscarCache.mockResolvedValueOnce({
                match: true, porcentaje: 80, razon: 'Sin desglose',
                firma_criterios_evaluacion: identidadV35.firma_criterios_evaluacion,
                explicacion: { cumplidos: [], no_cumplidos: [], por_confirmar: [], exclusiones: [] },
            });
            fetchSimulado.mockResolvedValueOnce(crearSobre(JSON.stringify({ m: true, p: 80, r: 'Compatible.', o: 'TS', c: 'TypeScript' })));
            const fresca = await servicio.evaluarOferta(OFERTA_BASE, undefined, undefined, PERFIL_BASE);
            expect(fresca.match).toBe(true);
            expect(fetchSimulado).toHaveBeenCalledTimes(1);

            // Caché válida v35 -> hit sin llamar a DeepSeek.
            cache.buscarCache.mockResolvedValueOnce(structuredClone(fresca));
            const hit = await servicio.evaluarOferta(OFERTA_BASE, undefined, undefined, PERFIL_BASE);
            expect(hit).toEqual(fresca);
            expect(fetchSimulado).toHaveBeenCalledTimes(1);
        });

        test('CAS null descarta resultado concurrente sin escribir caché', async () => {
            ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...OFERTA_BASE, id: 20 }]);
            ofertas.actualizarEvaluacion.mockResolvedValueOnce(null);
            fetchSimulado.mockResolvedValueOnce(crearSobre(JSON.stringify({ m: true, p: 80, r: 'Compatible.', o: 'TS', c: 'TypeScript' })));

            const resumen = await servicio.evaluarOfertasPendientes();
            expect(resumen).toMatchObject({ supersedidas: 1, aprobadas: 0, errores: 0 });
            expect(cache.guardarCache).not.toHaveBeenCalled();
        });
    });

    describe('5. Issue #208 — Normalización de motivos, subcausas, correctivo acotado y afinidad laboral (evaluacion-v36)', () => {
        test.each([
            ['salto de línea \\n', 'Coincide con el perfil.\nUsa TypeScript y Node.js.', 'Coincide con el perfil. Usa TypeScript y Node.js.'],
            ['salto CRLF \\r\\n', 'Rol Junior.\r\nModalidad remota.', 'Rol Junior. Modalidad remota.'],
            ['retorno de carro \\r', 'Requiere Java.\rExclusión obligatoria.', 'Requiere Java. Exclusión obligatoria.'],
            ['separador de línea Unicode \\u2028', 'Compatible\u2028con Angular.', 'Compatible con Angular.'],
            ['separador de párrafo Unicode \\u2029', 'Compatible\u2029con SQL.', 'Compatible con SQL.'],
            ['tabs, espacios múltiples y NBSP', '  Rol\t\tJunior   con\u00A0TypeScript.\u00A0\u00A0', 'Rol Junior con TypeScript.'],
            ['invisibles inocuos ZWSP, BOM y soft hyphen', '\uFEFFCom\u00ADpatible\u200B con Node.js.', 'Compatible con Node.js.'],
            ['motivo legible de 241 caracteres sin truncar', 'A'.repeat(241), 'A'.repeat(241)],
            ['motivo legible de 350 caracteres sin truncar', `Coincide con el stack: ${'TypeScript y Angular '.repeat(15)}fin`.slice(0, 350), `Coincide con el stack: ${'TypeScript y Angular '.repeat(15)}fin`.slice(0, 350).trim()],
            ['motivo legible exacto de 500 caracteres sin truncar', 'M'.repeat(500), 'M'.repeat(500)],
        ])('normaliza variante legible de motivo (%s) preservando decisión y puntaje', async (_caso, motivoEntrada, motivoEsperado) => {
            expect(MAX_MOTIVO).toBe(500);
            expect(normalizarMotivoCompacto(motivoEntrada)).toEqual({ ok: true, motivo: motivoEsperado });
            const diag = diagnosticarContratoCompacto(JSON.stringify({ m: true, p: 72, r: motivoEntrada, o: 'TS', c: 'TypeScript' }));
            expect(diag).toEqual({
                ok: true,
                valor: {
                    match: true,
                    porcentaje: 72,
                    motivo: motivoEsperado,
                    evidenciaOferta: 'TS',
                    evidenciaPerfil: 'TypeScript',
                },
            });
            fetchSimulado.mockResolvedValueOnce(crearSobre(JSON.stringify({ m: false, p: 15, r: motivoEntrada })));
            const res = await servicio.evaluarOferta(OFERTA_BASE, undefined, undefined, PERFIL_BASE);
            expect(res.error).toBeFalsy();
            expect(res.match).toBe(false);
            expect(res.porcentaje).toBe(15);
            expect(res.razon).toBe(motivoEsperado);
            expect(fetchSimulado).toHaveBeenCalledTimes(1);
        });

        test.each([
            ['null', null, () => SUBCAUSAS_MOTIVO_INVALIDO.NO_TEXTUAL],
            ['número', 123, () => SUBCAUSAS_MOTIVO_INVALIDO.NO_TEXTUAL],
            ['objeto', {}, () => SUBCAUSAS_MOTIVO_INVALIDO.NO_TEXTUAL],
            ['array', [], () => SUBCAUSAS_MOTIVO_INVALIDO.NO_TEXTUAL],
            ['booleano', true, () => SUBCAUSAS_MOTIVO_INVALIDO.NO_TEXTUAL],
            ['vacío', '', () => SUBCAUSAS_MOTIVO_INVALIDO.VACIO],
            ['solo espacios, saltos, tabs e invisibles', '   \n\t\r\u200B\uFEFF\u00A0 ', () => SUBCAUSAS_MOTIVO_INVALIDO.VACIO],
            ['control BEL \\u0007', 'ok\u0007', () => SUBCAUSAS_MOTIVO_INVALIDO.CARACTERES_CONTROL],
            ['control NUL \\u0000', 'ok\u0000', () => SUBCAUSAS_MOTIVO_INVALIDO.CARACTERES_CONTROL],
            ['control ESC \\u001B', 'ok\u001B', () => SUBCAUSAS_MOTIVO_INVALIDO.CARACTERES_CONTROL],
            ['bidi override \\u202E', 'ok\u202E', () => SUBCAUSAS_MOTIVO_INVALIDO.CARACTERES_CONTROL],
            ['vertical tab \\u000B', 'ok\u000B', () => SUBCAUSAS_MOTIVO_INVALIDO.CARACTERES_CONTROL],
            ['solo puntos', '...', () => SUBCAUSAS_MOTIVO_INVALIDO.SIN_CONTENIDO_LEGIBLE],
            ['solo guiones', '---', () => SUBCAUSAS_MOTIVO_INVALIDO.SIN_CONTENIDO_LEGIBLE],
            ['solo signos', '???', () => SUBCAUSAS_MOTIVO_INVALIDO.SIN_CONTENIDO_LEGIBLE],
            ['solo emoji', '🚫', () => SUBCAUSAS_MOTIVO_INVALIDO.SIN_CONTENIDO_LEGIBLE],
            ['501 caracteres tras normalizar', `  ${'Z'.repeat(501)}  `, () => SUBCAUSAS_MOTIVO_INVALIDO.DEMASIADO_LARGO],
        ])('clasifica motivo genuinamente inválido (%s) con subcausa cerrada', (_caso, motivoInvalido, obtenerSubcausa) => {
            const subcausa = obtenerSubcausa();
            expect(diagnosticarContratoCompacto(JSON.stringify({ m: true, p: 50, r: motivoInvalido }))).toEqual({
                ok: false,
                diagnostico: {
                    fase: FASES_RECHAZO_CONTRATO.VALIDACION_ESTRUCTURA,
                    categoria: CATEGORIAS_RECHAZO_CONTRATO.MOTIVO,
                    regla: REGLAS_RECHAZO_CONTRATO.MOTIVO_INVALIDO,
                    subcausa,
                },
            });
        });

        test('recupera motivo_invalido con 1 único intento correctivo acotado e instrucción concreta de semántica de p', async () => {
            ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...OFERTA_BASE, id: 20801 }]);
            fetchSimulado
                .mockResolvedValueOnce(crearSobre(JSON.stringify({ m: true, p: 78, r: '   ' }), 'stop', { prompt_tokens: 100, completion_tokens: 20 }))
                .mockResolvedValueOnce(crearSobre(JSON.stringify({ m: true, p: 78, r: 'Coincide con el perfil: rol Junior en TypeScript.' }), 'stop', { prompt_tokens: 130, completion_tokens: 25 }));

            const resumen = await servicio.evaluarOfertasPendientes();
            expect(fetchSimulado).toHaveBeenCalledTimes(2);
            const bodyCorrectivo = JSON.parse(fetchSimulado.mock.calls[1][1].body);
            const userCorrectivo = bodyCorrectivo.messages[1].content;
            expect(userCorrectivo).toContain('CORRECCIÓN DE FORMATO:');
            expect(userCorrectivo).toMatch(/motivo|una sola línea/i);
            expect(userCorrectivo).toMatch(/afinidad/i);
            expect(userCorrectivo).toMatch(/\b0\b.*25.*50.*75.*100/s);
            expect(userCorrectivo).not.toContain('RAZONAMIENTO_CANARIO');
            expect(resumen).toMatchObject({ total: 1, procesadas: 1, aprobadas: 1, rechazadas: 0, errores: 0, estado: 'completado' });
            expect(resumen.metricas_lote).toMatchObject({
                version_contrato: 'evaluacion-v36',
                intentos_http: 2,
                intentos_correctivos: 1,
                recuperados: 1,
                recuperados_correctivo: 1,
                fallos_iniciales_por_causa: { RESPUESTA_INVALIDA: 1 },
                fallos_por_intento_por_causa: { RESPUESTA_INVALIDA: 1 },
                fallos_finales_por_causa: {},
                rechazos_contrato_por_categoria: {},
                rechazos_contrato_por_regla: {},
                rechazos_contrato_por_subcausa: {},
            });
            expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
            expect(cache.guardarCache).toHaveBeenCalledTimes(1);
        });

        test('motivo_invalido persistente tras correctivo falla cerrado en 2 HTTP con subcausa opaca', async () => {
            ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...OFERTA_BASE, id: 20802 }]);
            fetchSimulado
                .mockResolvedValueOnce(crearSobre(JSON.stringify({ m: false, p: 10, r: 'X'.repeat(501) }), 'stop', { prompt_tokens: 100, completion_tokens: 80 }))
                .mockResolvedValueOnce(crearSobre(JSON.stringify({ m: false, p: 10, r: 'Y'.repeat(501) }), 'stop', { prompt_tokens: 130, completion_tokens: 80 }));

            const resumen = await servicio.evaluarOfertasPendientes();
            expect(fetchSimulado).toHaveBeenCalledTimes(2);
            expect(resumen).toMatchObject({ total: 1, procesadas: 1, aprobadas: 0, rechazadas: 0, errores: 1, estado: 'error' });
            expect(resumen.metricas_lote).toMatchObject({
                intentos_http: 2,
                intentos_correctivos: 1,
                recuperados: 0,
                recuperados_correctivo: 0,
                fallos_iniciales_por_causa: { RESPUESTA_INVALIDA: 1 },
                fallos_por_intento_por_causa: { RESPUESTA_INVALIDA: 2 },
                fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                rechazos_contrato_por_categoria: { motivo: 1 },
                rechazos_contrato_por_regla: { motivo_invalido: 1 },
                rechazos_contrato_por_subcausa: { motivo_demasiado_largo: 1 },
            });
            expect(cache.guardarCache).not.toHaveBeenCalled();
            expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
            const [, carga] = consoleErrorSpy.mock.calls[0];
            expect(carga).not.toHaveProperty('oferta_id');
            expect(carga).toMatchObject({
                codigo: 'RESPUESTA_INVALIDA',
                version_contrato: 'evaluacion-v36',
                categoria_rechazo: 'motivo',
                regla_rechazo: 'motivo_invalido',
                subcausa_rechazo: 'motivo_demasiado_largo',
            });
            expect(JSON.stringify(consoleErrorSpy.mock.calls)).not.toMatch(/XXX|YYY|CANARIO/);
        });

        test('motivo_invalido sin usage verificable o sin margen de guardia NO envía correctivo (1 HTTP)', async () => {
            ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...OFERTA_BASE, id: 20803 }]);
            fetchSimulado.mockResolvedValueOnce(crearSobre(JSON.stringify({ m: true, p: 50, r: '...' }), 'stop', null));
            const rSinUsage = await servicio.evaluarOfertasPendientes();
            expect(fetchSimulado).toHaveBeenCalledTimes(1);
            expect(rSinUsage.metricas_lote).toMatchObject({
                intentos_http: 1,
                intentos_correctivos: 0,
                fallos_por_intento_por_causa: { RESPUESTA_INVALIDA: 1 },
                fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                rechazos_contrato_por_subcausa: { motivo_sin_contenido_legible: 1 },
            });

            fetchSimulado.mockClear();
            const { crearGuardiaTandaAcotada, registrarGuardiaActiva, liberarGuardiaActiva } = require('../../src/utils/guardia-tanda-acotada');
            const guardia = crearGuardiaTandaAcotada({
                modelo: 'deepseek-flash',
                limites: {
                    maxTerminosComputrabajo: 1, maxPaginasComputrabajo: 1,
                    maxPeticionesComputrabajo: 11, maxDetallesComputrabajo: 10,
                    maxOfertasNuevas: 5, maxSolicitudesHttpIa: 1,
                    maxDuracionMs: 600000, maxPresupuestoNanoUsd: 250_000_000,
                },
            });
            registrarGuardiaActiva(guardia);
            try {
                fetchSimulado.mockResolvedValueOnce(crearSobre(JSON.stringify({ m: true, p: 50, r: '...' }), 'stop', { prompt_tokens: 100, completion_tokens: 15 }));
                const rSinMargen = await servicio.evaluarOfertasPendientes([{ ...OFERTA_BASE, id: 20804 }], undefined, { guardiaIa: guardia });
                expect(fetchSimulado).toHaveBeenCalledTimes(1);
                expect(rSinMargen.metricas_lote).toMatchObject({
                    intentos_http: 1,
                    intentos_correctivos: 0,
                    fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                });
            } finally {
                liberarGuardiaActiva(guardia);
                guardia.cerrar('fin_test');
            }
        });

        test('motivo_invalido tras 3 reintentos 503 NO supera el tope duro de 4 HTTP', async () => {
            jest.useFakeTimers();
            try {
                ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...OFERTA_BASE, id: 20805 }]);
                fetchSimulado
                    .mockResolvedValueOnce(crearErrorHttp(503))
                    .mockResolvedValueOnce(crearErrorHttp(503))
                    .mockResolvedValueOnce(crearErrorHttp(503))
                    .mockResolvedValueOnce(crearSobre(JSON.stringify({ m: true, p: 50, r: '   ' }), 'stop', { prompt_tokens: 100, completion_tokens: 10 }));
                const promesa = servicio.evaluarOfertasPendientes();
                await jest.runAllTimersAsync();
                const resumen = await promesa;
                expect(fetchSimulado).toHaveBeenCalledTimes(4);
                expect(resumen.metricas_lote).toMatchObject({
                    intentos_http: 4,
                    intentos_correctivos: 0,
                    fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                    rechazos_contrato_por_subcausa: { motivo_vacio: 1 },
                });
            } finally {
                jest.useRealTimers();
            }
        });

        test.each([
            ['claves_ausentes', '{"m":true,"r":"ok"}'],
            ['tipo_o_rango_invalido', '{"m":true,"p":101,"r":"ok"}'],
            ['claves_extra', '{"m":true,"p":50,"r":"ok","extra":1}'],
            ['claves_duplicadas', '{"m":true,"m":false,"p":50,"r":"ok"}'],
            ['diagnostico_invalido', '{"m":null,"p":10,"r":"aviso"}'],
        ])('error estructural no-motivo (%s) NO dispara intento correctivo (1 HTTP)', async (_caso, payload) => {
            ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...OFERTA_BASE, id: 20806 }]);
            fetchSimulado.mockResolvedValueOnce(crearSobre(payload, 'stop', { prompt_tokens: 100, completion_tokens: 15 }));
            const resumen = await servicio.evaluarOfertasPendientes();
            expect(fetchSimulado).toHaveBeenCalledTimes(1);
            expect(resumen.metricas_lote.intentos_correctivos).toBe(0);
            expect(resumen.metricas_lote.fallos_finales_por_causa).toEqual({ RESPUESTA_INVALIDA: 1 });
        });

        test('prompts iniciales y correctivos definen p como afinidad laboral 0-100 con anclas y ejemplos contrastantes sin p:90 de rechazo', () => {
            const compacto = construirInstruccionesDesdePreferencias(PERFIL_BASE, { compacto: true });
            const noCompacto = construirInstruccionesDesdePreferencias(PERFIL_BASE, { compacto: false });
            const promptUsuarioCompacto = construirPromptEvaluacion(OFERTA_BASE, { compacto: true, porEvidencia: true });
            const correctivoMotivo = construirInstruccionCorrectiva({ codigo: 'RESPUESTA_INVALIDA', subcausa: 'motivo_demasiado_largo' });
            const correctivoJson = construirInstruccionCorrectiva({ codigo: 'JSON_INVALIDO' });

            for (const texto of [INSTRUCCIONES_CONTRATO_COMPACTO, compacto, noCompacto, correctivoMotivo, correctivoJson]) {
                expect(texto).toMatch(/afinidad/i);
                expect(texto).toMatch(/nunca.*confianza/i);
                expect(texto).toMatch(/\b0\b.*25.*50.*75.*100/s);
                expect(texto).not.toMatch(/"m":false,"p":90/);
                expect(texto).not.toMatch(/rechazo con 90%/i);
            }
            expect(INSTRUCCIONES_CONTRATO_COMPACTO).toMatch(/"m":false,"p":[0-9]\b/);
            expect(INSTRUCCIONES_CONTRATO_COMPACTO).toMatch(/"m":false,"p":(5\d|6\d|7\d)\b/);
            expect(INSTRUCCIONES_CONTRATO_COMPACTO).toMatch(/"m":true,"p":(4\d|5\d)\b/);
            expect(INSTRUCCIONES_CONTRATO_COMPACTO).toMatch(/"m":true,"p":(7\d|8\d)\b/);
            expect(promptUsuarioCompacto).toMatch(/afinidad/i);
            expect(promptUsuarioCompacto).toMatch(/nunca confianza/i);
            expect(correctivoMotivo).toMatch(/500/);
        });

        test.each([
            [false, 0], [false, 5], [false, 65], [false, 95],
            [true, 20], [true, 45], [true, 78], [true, 100],
        ])('preserva intacto el score original de IA (m=%s, p=%i) en persistencia y caché', async (match, porcentaje) => {
            fetchSimulado.mockResolvedValueOnce(crearSobre(JSON.stringify({ m: match, p: porcentaje, r: 'Evaluación sintética válida.' })));
            ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...OFERTA_BASE, id: 20810 + porcentaje }]);

            const resumen = await servicio.evaluarOfertasPendientes();
            expect(resumen.errores).toBe(0);
            expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(
                20810 + porcentaje,
                match ? 'aprobada' : 'rechazada',
                'Evaluación sintética válida.',
                porcentaje,
                null,
                match ? expect.anything() : null,
                expect.stringMatching(/^[a-f0-9]{64}$/),
                expect.objectContaining({ decision_binaria: true }),
                OFERTA_BASE.descripcion,
            );
            expect(cache.guardarCache).toHaveBeenCalledWith(
                expect.stringMatching(/^[a-f0-9]{64}$/),
                expect.stringMatching(/^[a-f0-9]{64}$/),
                'deepseek-flash',
                expect.objectContaining({ match, porcentaje }),
            );
        });

        test('versiona evaluacion-v36 separada de evaluacion-v35 y deja v35 como vigencia anterior', () => {
            expect(VERSION_CONTRATO_EVALUACION).toBe('evaluacion-v36');
            expect(VERSION_COMPACTA_V35_HISTORICA).toBe('evaluacion-v35');
            const v36 = construirIdentidadEvaluacion(OFERTA_BASE, PERFIL_BASE);
            const v35 = construirIdentidadEvaluacion(OFERTA_BASE, PERFIL_BASE, { version: VERSION_COMPACTA_V35_HISTORICA });
            expect(v36.firma_criterios_evaluacion).not.toBe(v35.firma_criterios_evaluacion);
            expect(v36.hash_oferta).not.toBe(v35.hash_oferta);
            expect(obtenerVigenciaEvaluacion(
                { estado_evaluacion: 'rechazada', firma_criterios_evaluacion: v35.firma_criterios_evaluacion },
                v36.firma_criterios_evaluacion,
            )).toBe('anterior');
        });
    });

    describe('6. Issue #208 (Work R1) — Invarianza en correctivo, separación U+200B/U+FEFF y alineación de guardia #170', () => {
        test.each([
            ['cambia sólo m', { m: true, p: 65, r: 'Compatible con el stack.' }],
            ['cambia sólo p', { m: false, p: 45, r: 'Requiere Java obligatorio.' }],
            ['cambia m y p', { m: true, p: 45, r: 'Compatible con el stack.' }],
            ['cambia a diagnóstico perfil', { m: null, r: 'perfil' }],
            ['cambia a diagnóstico aviso', { m: null, r: 'aviso' }],
        ])('H1 (P1): descarta corrección de motivo que %s sin persistir decisión ni cachear (2 HTTP)', async (_caso, segundaRespuesta) => {
            ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...OFERTA_BASE, id: 20850 }]);
            fetchSimulado
                .mockResolvedValueOnce(crearSobre(JSON.stringify({ m: false, p: 65, r: '   ' }), 'stop', { prompt_tokens: 100, completion_tokens: 20 }))
                .mockResolvedValueOnce(crearSobre(JSON.stringify(segundaRespuesta), 'stop', { prompt_tokens: 130, completion_tokens: 25 }));

            const resumen = await servicio.evaluarOfertasPendientes();
            expect(fetchSimulado).toHaveBeenCalledTimes(2);
            expect(resumen).toMatchObject({ total: 1, procesadas: 1, aprobadas: 0, rechazadas: 0, errores: 1, estado: 'error' });
            expect(resumen.metricas_lote).toMatchObject({
                intentos_http: 2,
                intentos_correctivos: 1,
                recuperados: 0,
                recuperados_correctivo: 0,
                avisos_insuficientes: 0,
                perfiles_por_confirmar: 0,
                fallos_iniciales_por_causa: { RESPUESTA_INVALIDA: 1 },
                fallos_por_intento_por_causa: { RESPUESTA_INVALIDA: 2 },
                fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                rechazos_contrato_por_categoria: { normalizacion_coherencia: 1 },
                rechazos_contrato_por_regla: { veredicto_divergente: 1 },
            });
            expect(cache.guardarCache).not.toHaveBeenCalled();
            expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(
                20850,
                'pendiente',
                expect.any(String),
                null,
                expect.any(String),
                null,
                null,
                null,
                OFERTA_BASE.descripcion,
            );
            expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
            const [, carga] = consoleErrorSpy.mock.calls[0];
            expect(carga).not.toHaveProperty('oferta_id');
            expect(carga).toMatchObject({
                codigo: 'RESPUESTA_INVALIDA',
                fase_rechazo: 'normalizacion_final',
                categoria_rechazo: 'normalizacion_coherencia',
                regla_rechazo: 'veredicto_divergente',
            });
        });

        test('H1 (P1 control positivo): instrucción correctiva fija m y p y recupera si coinciden', async () => {
            ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...OFERTA_BASE, id: 20851 }]);
            fetchSimulado
                .mockResolvedValueOnce(crearSobre(JSON.stringify({ m: false, p: 65, r: '   ' }), 'stop', { prompt_tokens: 100, completion_tokens: 20 }))
                .mockResolvedValueOnce(crearSobre(JSON.stringify({ m: false, p: 65, r: 'Requiere Java obligatorio.' }), 'stop', { prompt_tokens: 130, completion_tokens: 25 }));

            const resumen = await servicio.evaluarOfertasPendientes();
            const userCorrectivo = JSON.parse(fetchSimulado.mock.calls[1][1].body).messages[1].content;
            expect(userCorrectivo).toContain('m=false');
            expect(userCorrectivo).toContain('p=65');
            expect(fetchSimulado).toHaveBeenCalledTimes(2);
            expect(resumen).toMatchObject({ total: 1, procesadas: 1, aprobadas: 0, rechazadas: 1, errores: 0, estado: 'completado' });
            expect(resumen.metricas_lote).toMatchObject({
                intentos_http: 2,
                intentos_correctivos: 1,
                recuperados: 1,
                recuperados_correctivo: 1,
                fallos_finales_por_causa: {},
            });
            expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(
                20851,
                'rechazada',
                'Requiere Java obligatorio.',
                65,
                null,
                null,
                expect.stringMatching(/^[a-f0-9]{64}$/),
                expect.objectContaining({ decision_binaria: true }),
                OFERTA_BASE.descripcion,
            );
            expect(cache.guardarCache).toHaveBeenCalledTimes(1);
        });

        test.each([
            ['ZWSP entre palabras con negación', 'No\u200Bcumple Java.', 'No cumple Java.'],
            ['ZWSP repetido entre palabras', 'No\u200B\u200Bcumple\u200BJava.', 'No cumple Java.'],
            ['ZWSP en bordes y adyacente a espacio', '\u200BCompatible\u200B con Node.js.\u200B', 'Compatible con Node.js.'],
            ['BOM en borde y soft hyphen interno con ZWSP antes de espacio', '\uFEFFCom\u00ADpatible\u200B con Node.js.', 'Compatible con Node.js.'],
            ['límite de 500 sin truncar', 'M'.repeat(500), 'M'.repeat(500)],
        ])('H2 (P2): preserva separación al normalizar (%s)', (_caso, entrada, esperado) => {
            expect(normalizarMotivoCompacto(entrada)).toEqual({ ok: true, motivo: esperado });
        });

        test.each([
            ['1 U+FEFF embebido', 'No\uFEFFcumple Java.'],
            ['2 U+FEFF consecutivos embebidos', 'No\uFEFF\uFEFFcumple Java.'],
            ['3 U+FEFF consecutivos embebidos', 'No\uFEFF\uFEFF\uFEFFcumple Java.'],
            ['4 U+FEFF consecutivos embebidos', 'No\uFEFF\uFEFF\uFEFF\uFEFFcumple Java.'],
        ])('H2 (P2): rechaza %s entre palabras como motivo_caracteres_control sin unirlas ni cachear', async (_caso, motivoConBom) => {
            expect(normalizarMotivoCompacto(motivoConBom)).toEqual({
                ok: false,
                subcausa: SUBCAUSAS_MOTIVO_INVALIDO.CARACTERES_CONTROL,
            });
            expect(diagnosticarContratoCompacto(JSON.stringify({ m: false, p: 20, r: motivoConBom }))).toEqual({
                ok: false,
                diagnostico: {
                    fase: FASES_RECHAZO_CONTRATO.VALIDACION_ESTRUCTURA,
                    categoria: CATEGORIAS_RECHAZO_CONTRATO.MOTIVO,
                    regla: REGLAS_RECHAZO_CONTRATO.MOTIVO_INVALIDO,
                    subcausa: SUBCAUSAS_MOTIVO_INVALIDO.CARACTERES_CONTROL,
                },
            });

            ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...OFERTA_BASE, id: 20855 }]);
            fetchSimulado
                .mockResolvedValueOnce(crearSobre(JSON.stringify({ m: false, p: 20, r: motivoConBom }), 'stop', { prompt_tokens: 100, completion_tokens: 15 }))
                .mockResolvedValueOnce(crearSobre(JSON.stringify({ m: false, p: 20, r: motivoConBom }), 'stop', { prompt_tokens: 130, completion_tokens: 15 }));

            const resumen = await servicio.evaluarOfertasPendientes();
            expect(fetchSimulado).toHaveBeenCalledTimes(2);
            expect(resumen).toMatchObject({ total: 1, procesadas: 1, aprobadas: 0, rechazadas: 0, errores: 1, estado: 'error' });
            expect(resumen.metricas_lote).toMatchObject({
                fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                rechazos_contrato_por_regla: { motivo_invalido: 1 },
                rechazos_contrato_por_subcausa: { motivo_caracteres_control: 1 },
            });
            expect(cache.guardarCache).not.toHaveBeenCalled();
            expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(
                20855,
                'pendiente',
                expect.any(String),
                null,
                expect.any(String),
                null,
                null,
                null,
                OFERTA_BASE.descripcion,
            );
        });

        test.each([
            ['BOM doble en ambos bordes', '\uFEFF\uFEFFCompatible con Node.js.\uFEFF\uFEFF', 'Compatible con Node.js.'],
            ['BOM doble tras espacio real', 'No \uFEFF\uFEFFcumple Java.', 'No cumple Java.'],
            ['BOM doble antes de espacio real', 'No\uFEFF\uFEFF cumple Java.', 'No cumple Java.'],
        ])('H2 (P2 control positivo): retira %s cuando hay borde o espacio real', (_caso, entrada, esperado) => {
            expect(normalizarMotivoCompacto(entrada)).toEqual({ ok: true, motivo: esperado });
        });

        test('H3 (P2): guardia #170 alinea ambos intentos como error RESPUESTA_INVALIDA ante correctivo con p:101', async () => {
            const { crearGuardiaTandaAcotada, registrarGuardiaActiva, liberarGuardiaActiva } = require('../../src/utils/guardia-tanda-acotada');
            const guardia = crearGuardiaTandaAcotada({ modelo: 'deepseek-flash' });
            registrarGuardiaActiva(guardia);
            try {
                fetchSimulado
                    .mockResolvedValueOnce(crearSobre(JSON.stringify({ m: false, p: 65, r: '   ' }), 'stop', { prompt_tokens: 100, completion_tokens: 15 }))
                    .mockResolvedValueOnce(crearSobre(JSON.stringify({ m: false, p: 101, r: 'Motivo inválido por p.' }), 'stop', { prompt_tokens: 130, completion_tokens: 20 }));

                const resumen = await servicio.evaluarOfertasPendientes([{ ...OFERTA_BASE, id: 20860 }], undefined, { guardiaIa: guardia });
                expect(fetchSimulado).toHaveBeenCalledTimes(2);
                expect(resumen.metricas_lote).toMatchObject({
                    intentos_http: 2,
                    intentos_correctivos: 1,
                    recuperados: 0,
                    fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                    rechazos_contrato_por_regla: { tipo_o_rango_invalido: 1 },
                });
                expect(guardia.resumen().intentosHttp.map(({ estado, codigo }) => ({ estado, codigo }))).toEqual([
                    { estado: 'error', codigo: 'RESPUESTA_INVALIDA' },
                    { estado: 'error', codigo: 'RESPUESTA_INVALIDA' },
                ]);
                expect(consoleErrorSpy.mock.calls[0][1]).not.toHaveProperty('oferta_id');
            } finally {
                liberarGuardiaActiva(guardia);
                guardia.cerrar('fin_test');
            }
        });

        test('H3 (P2): guardia #170 registra el único intento como error RESPUESTA_INVALIDA cuando niega margen para correctivo', async () => {
            const { crearGuardiaTandaAcotada, registrarGuardiaActiva, liberarGuardiaActiva } = require('../../src/utils/guardia-tanda-acotada');
            const guardia = crearGuardiaTandaAcotada({
                modelo: 'deepseek-flash',
                limites: {
                    maxTerminosComputrabajo: 1, maxPaginasComputrabajo: 1,
                    maxPeticionesComputrabajo: 11, maxDetallesComputrabajo: 10,
                    maxOfertasNuevas: 5, maxSolicitudesHttpIa: 1,
                    maxDuracionMs: 600000, maxPresupuestoNanoUsd: 250_000_000,
                },
            });
            registrarGuardiaActiva(guardia);
            try {
                fetchSimulado.mockResolvedValueOnce(crearSobre(JSON.stringify({ m: false, p: 65, r: '   ' }), 'stop', { prompt_tokens: 100, completion_tokens: 15 }));

                const resumen = await servicio.evaluarOfertasPendientes([{ ...OFERTA_BASE, id: 20861 }], undefined, { guardiaIa: guardia });
                expect(fetchSimulado).toHaveBeenCalledTimes(1);
                expect(resumen.metricas_lote).toMatchObject({
                    intentos_http: 1,
                    intentos_correctivos: 0,
                    fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                    rechazos_contrato_por_regla: { motivo_invalido: 1 },
                    rechazos_contrato_por_subcausa: { motivo_vacio: 1 },
                });
                expect(guardia.resumen().intentosHttp.map(({ estado, codigo }) => ({ estado, codigo }))).toEqual([
                    { estado: 'error', codigo: 'RESPUESTA_INVALIDA' },
                ]);
                expect(consoleErrorSpy.mock.calls[0][1]).not.toHaveProperty('oferta_id');
            } finally {
                liberarGuardiaActiva(guardia);
                guardia.cerrar('fin_test');
            }
        });

        test('H3 (P2): guardia #170 alinea ambos intentos como error RESPUESTA_INVALIDA cuando el correctivo diverge en m/p', async () => {
            const { crearGuardiaTandaAcotada, registrarGuardiaActiva, liberarGuardiaActiva } = require('../../src/utils/guardia-tanda-acotada');
            const guardia = crearGuardiaTandaAcotada({ modelo: 'deepseek-flash' });
            registrarGuardiaActiva(guardia);
            try {
                fetchSimulado
                    .mockResolvedValueOnce(crearSobre(JSON.stringify({ m: false, p: 65, r: '   ' }), 'stop', { prompt_tokens: 100, completion_tokens: 15 }))
                    .mockResolvedValueOnce(crearSobre(JSON.stringify({ m: true, p: 45, r: 'Compatible con el stack.' }), 'stop', { prompt_tokens: 130, completion_tokens: 20 }));

                const resumen = await servicio.evaluarOfertasPendientes([{ ...OFERTA_BASE, id: 20862 }], undefined, { guardiaIa: guardia });
                expect(fetchSimulado).toHaveBeenCalledTimes(2);
                expect(resumen.metricas_lote).toMatchObject({
                    intentos_http: 2,
                    intentos_correctivos: 1,
                    recuperados: 0,
                    fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 },
                    rechazos_contrato_por_regla: { veredicto_divergente: 1 },
                });
                expect(guardia.resumen().intentosHttp.map(({ estado, codigo }) => ({ estado, codigo }))).toEqual([
                    { estado: 'error', codigo: 'RESPUESTA_INVALIDA' },
                    { estado: 'error', codigo: 'RESPUESTA_INVALIDA' },
                ]);
                expect(consoleErrorSpy.mock.calls[0][1]).not.toHaveProperty('oferta_id');
            } finally {
                liberarGuardiaActiva(guardia);
                guardia.cerrar('fin_test');
            }
        });
    });
});
