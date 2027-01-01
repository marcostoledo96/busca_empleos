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
    diagnosticarContratoCompacto,
} = require('../../src/servicios/evaluacion/contrato-compacto');
const {
    VERSION_CONTRATO_EVALUACION,
    VERSION_EVIDENCIA_HISTORICA,
    construirIdentidadEvaluacion,
    construirCriteriosEvaluacion,
} = require('../../src/servicios/evaluacion/identidad-evaluacion');
const { INSTRUCCIONES_DECISION_EVIDENCIA } = require('../../src/servicios/evaluacion/entradas-evaluacion');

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

describe('Issue #204 (simplificado) — Contrato compacto estructural evaluacion-v35', () => {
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

        test('v35 no concatena INSTRUCCIONES_DECISION_EVIDENCIA, mientras v34 la conserva para hash histórico', () => {
            const v35 = construirCriteriosEvaluacion(PERFIL_BASE, { version: VERSION_CONTRATO_EVALUACION });
            const v34 = construirCriteriosEvaluacion(PERFIL_BASE, { version: VERSION_EVIDENCIA_HISTORICA });
            expect(v35.mensaje_sistema).not.toContain(INSTRUCCIONES_DECISION_EVIDENCIA);
            expect(v34.mensaje_sistema).toContain(INSTRUCCIONES_DECISION_EVIDENCIA);
            expect(v35.version).toBe('evaluacion-v35');
        });
    });

    describe('2. Rechazos estructurales cerrados y no falsos positivos en claves anidadas', () => {
        test.each([
            ['no texto', 42, FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.JSON_NO_TEXTO],
            ['JSON inválido', '{invalido', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.JSON_INVALIDO],
            ['JSON array', '[]', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.JSON_NO_OBJETO],
            ['JSON primitivo', '"ok"', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.JSON_NO_OBJETO],
            ['claves duplicadas en raíz', '{"m":true,"m":false,"p":50,"r":"ok"}', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.CLAVES_DUPLICADAS],
            ['objeto vacío', '{}', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.CLAVES_AUSENTES],
            ['falta p en decisión', '{"m":true,"r":"Compatible"}', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.CLAVES_AUSENTES],
            ['clave extra', '{"m":true,"p":50,"r":"ok","extra":1}', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.CLAVES_EXTRA],
            ['m string', '{"m":"true","p":50,"r":"ok"}', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.TIPO_O_RANGO_INVALIDO],
            ['p > 100', '{"m":true,"p":101,"r":"ok"}', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.TIPO_O_RANGO_INVALIDO],
            ['p decimal', '{"m":true,"p":50.5,"r":"ok"}', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.TIPO_O_RANGO_INVALIDO],
            ['diagnóstico con motivo inválido', '{"m":null,"r":"otro"}', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.DIAGNOSTICO_INVALIDO],
            ['diagnóstico con puntaje no null', '{"m":null,"p":10,"r":"aviso"}', FASES_RECHAZO_CONTRATO.LECTURA_CONTRATO, CATEGORIAS_RECHAZO_CONTRATO.FORMA, REGLAS_RECHAZO_CONTRATO.DIAGNOSTICO_INVALIDO],
            ['motivo vacío', '{"m":true,"p":50,"r":"   "}', FASES_RECHAZO_CONTRATO.VALIDACION_ESTRUCTURA, CATEGORIAS_RECHAZO_CONTRATO.MOTIVO, REGLAS_RECHAZO_CONTRATO.MOTIVO_INVALIDO],
            ['motivo > 240 chars', JSON.stringify({ m: true, p: 50, r: 'a'.repeat(241) }), FASES_RECHAZO_CONTRATO.VALIDACION_ESTRUCTURA, CATEGORIAS_RECHAZO_CONTRATO.MOTIVO, REGLAS_RECHAZO_CONTRATO.MOTIVO_INVALIDO],
            ['motivo con control char', '{"m":true,"p":50,"r":"ok\\u0007"}', FASES_RECHAZO_CONTRATO.VALIDACION_ESTRUCTURA, CATEGORIAS_RECHAZO_CONTRATO.MOTIVO, REGLAS_RECHAZO_CONTRATO.MOTIVO_INVALIDO],
        ])('rechaza %s con diagnóstico cerrado', (_nombre, entrada, fase, categoria, regla) => {
            expect(diagnosticarContratoCompacto(entrada)).toEqual({
                ok: false,
                diagnostico: { fase, categoria, regla },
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
                version_contrato: 'evaluacion-v35',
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
                version_contrato: 'evaluacion-v35',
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
});
