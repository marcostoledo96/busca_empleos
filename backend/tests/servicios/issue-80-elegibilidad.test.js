// Pruebas de separación entre decisiones binarias, avisos insuficientes, fallos técnicos
// y rehidratación de lotes (issue #80 adaptado al contrato binario de issue #177 Entrega 2).

'use strict';

jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/config/base-datos', () => ({ query: jest.fn() }));
jest.mock('../../src/config/deepseek', () => ({ ...jest.requireActual('../../src/config/deepseek'), consultarDeepSeek: jest.fn() }));
jest.mock('../../src/modelos/oferta', () => ({ obtenerOfertasPendientes: jest.fn(), actualizarEvaluacion: jest.fn(), registrarErrorEvaluacion: jest.fn() }));
jest.mock('../../src/modelos/preferencia', () => ({ obtenerPreferencias: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-cache', () => ({ buscarCache: jest.fn(), guardarCache: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-lote', () => ({ crearLote: jest.fn(), actualizarProgreso: jest.fn(), finalizarLote: jest.fn(), obtenerUltimoLote: jest.fn() }));

const pool = require('../../src/config/base-datos');
const proveedor = require('../../src/config/deepseek');
const ofertas = require('../../src/modelos/oferta');
const preferencias = require('../../src/modelos/preferencia');
const cache = require('../../src/modelos/evaluacion-cache');
const lotes = require('../../src/modelos/evaluacion-lote');
const servicio = require('../../src/servicios/servicio-evaluacion');
const { AVISO_INSUFICIENTE } = require('../../src/servicios/evaluacion/situacion-evaluacion');
const { construirIdentidadEvaluacion } = require('../../src/servicios/evaluacion/identidad-evaluacion');

const prefs = { stack_tecnologico: ['TypeScript'], conocimientos_ausentes: ['PHP'], zonas_preferidas: ['CABA'], perfil_profesional: 'Desarrollo web con TypeScript.' };
const ofertaBase = { id: 8001, titulo: 'Desarrollo TypeScript Junior', descripcion: 'Desarrollo web con TypeScript.', modalidad: 'remoto' };
const INSUFICIENTE = { m: null, r: 'aviso' };
const APROBACION = { m: true, p: 25, r: 'TypeScript', o: 'TypeScript.', c: ['stack_tecnologico', 'TypeScript'] };
const RECHAZO = { m: false, p: 90, r: 'PHP', o: 'PHP obligatorio.', c: ['conocimientos_ausentes', 'PHP'] };

beforeEach(() => {
    jest.resetAllMocks();
    servicio._resetearEstadoInterno();
    preferencias.obtenerPreferencias.mockResolvedValue(prefs);
    ofertas.obtenerOfertasPendientes.mockResolvedValue([ofertaBase]);
    ofertas.actualizarEvaluacion.mockImplementation(async (id, estado, razon, porcentaje, error, _p, firma, explicacion) => ({
        id, estado_evaluacion: estado, razon_evaluacion: razon, porcentaje_match: porcentaje,
        evaluacion_error_mensaje: error, firma_criterios_evaluacion: firma, explicacion_evaluacion: explicacion,
        fecha_evaluacion: '2026-01-01',
    }));
    cache.buscarCache.mockResolvedValue(null);
    cache.guardarCache.mockResolvedValue();
    lotes.crearLote.mockResolvedValue({ id: 80 });
    lotes.actualizarProgreso.mockResolvedValue();
    lotes.finalizarLote.mockResolvedValue();
});

test('fallo técnico sigue pendiente con error y sin score ni caché', async () => {
    proveedor.consultarDeepSeek.mockRejectedValue(Object.assign(new Error('simulado'), { codigo: 'TIMEOUT' }));
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toEqual(expect.objectContaining({ aprobadas: 0, rechazadas: 0, errores: 1, estado: 'error' }));
    expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 7)).toEqual([
        'pendiente', expect.stringContaining('TIMEOUT'), null, expect.stringContaining('TIMEOUT'), null, null,
    ]);
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test('aviso insuficiente explícito no se cachea ni se cuenta como evaluación o error', async () => {
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(INSUFICIENTE));
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toEqual(expect.objectContaining({ total: 1, procesadas: 1, evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 0, estado: 'completado' }));
    expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 5)).toEqual([
        'pendiente', 'Aviso insuficiente para confirmar los requisitos de la oferta.', null, AVISO_INSUFICIENTE,
    ]);
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

const RECHAZO_JAVA = JSON.stringify({ m: false, p: 90, r: 'Java', o: 'Java obligatorio.', c: null });

test('sin descripción consulto con los requisitos de la fuente', async () => {
    ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...ofertaBase, descripcion: null, datos_crudos: { requirements: 'Java obligatorio.' } }]);
    proveedor.consultarDeepSeek.mockResolvedValueOnce(RECHAZO_JAVA);
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toEqual(expect.objectContaining({ aprobadas: 0, rechazadas: 1, errores: 0 }));
    expect(ofertas.actualizarEvaluacion.mock.calls[0][3]).toBe(90);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test('sin descripción y sin veto queda aviso_insuficiente sin llamar a DeepSeek', async () => {
    ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...ofertaBase, descripcion: '   ' }]);
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toEqual(expect.objectContaining({ total: 1, procesadas: 1, evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 0 }));
    expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 5)).toEqual([
        'pendiente', 'Sin evaluar: falta la descripción de la oferta.', null, AVISO_INSUFICIENTE,
    ]);
    expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test('con instrucciones explícitas la firma actual difiere de v6', async () => {
    await servicio.evaluarOferta(ofertaBase, 'Sistema sintético explícito', undefined, prefs);
    const actual = construirIdentidadEvaluacion(ofertaBase, prefs, { instrucciones: 'Sistema sintético explícito' });
    const anterior = construirIdentidadEvaluacion(ofertaBase, prefs, { instrucciones: 'Sistema sintético explícito', version: 'evaluacion-v6' });
    expect(actual.firma_criterios_evaluacion).not.toBe(anterior.firma_criterios_evaluacion);
});

test('lote mixto cuenta decisiones binarias, exclusiones y aviso insuficiente sin error', async () => {
    ofertas.obtenerOfertasPendientes.mockResolvedValue([
        ofertaBase,
        { ...ofertaBase, id: 8002, descripcion: 'Desarrollo con TypeScript.' },
        { ...ofertaBase, id: 8003, descripcion: 'Java obligatorio.' },
        { ...ofertaBase, id: 8004, descripcion: null },
    ]);
    proveedor.consultarDeepSeek
        .mockResolvedValueOnce(JSON.stringify(INSUFICIENTE))
        .mockResolvedValueOnce(JSON.stringify(APROBACION))
        .mockResolvedValueOnce(RECHAZO_JAVA);

    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toEqual(expect.objectContaining({
        total: 4, aprobadas: 1, rechazadas: 1, errores: 0, procesadas: 4, evaluadas: 2, pendientes: 2,
        porcentaje: 100, estado: 'completado', mensaje_error: null,
    }));
    expect(ofertas.actualizarEvaluacion.mock.calls.map(llamada => [llamada[0], llamada[1], llamada[3], llamada[4]])).toEqual([
        [8001, 'pendiente', null, AVISO_INSUFICIENTE],
        [8002, 'aprobada', 25, null],
        [8003, 'rechazada', 90, null],
        [8004, 'pendiente', null, AVISO_INSUFICIENTE],
    ]);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(3);
    expect(cache.guardarCache).toHaveBeenCalledTimes(2);
});

describe('rehidratación con modelo real de lotes y pool simulado', () => {
    beforeEach(() => {
        const modeloReal = jest.requireActual('../../src/modelos/evaluacion-lote');
        for (const metodo of Object.keys(modeloReal)) lotes[metodo].mockImplementation(modeloReal[metodo]);
        let fila = null;
        pool.query.mockImplementation(async (sql, valores = []) => {
            if (sql.includes('INSERT INTO evaluacion_lotes')) {
                fila = { id: 80, estado: 'activo', total: valores[0], evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 };
            } else if (sql.includes('SET evaluadas')) {
                const [evaluadas, aprobadas, rechazadas, errores, porcentaje] = valores;
                Object.assign(fila, { evaluadas, aprobadas, rechazadas, errores, porcentaje });
            } else if (sql.includes('SET estado')) {
                fila.estado = valores[0];
            } else if (!sql.includes('SELECT * FROM evaluacion_lotes')) {
                throw new Error('Consulta no prevista en el pool sintético de lotes.');
            }
            return { rows: fila ? [structuredClone(fila)] : [] };
        });
    });

    test.each([
        ['aprobada 25%', ofertaBase, APROBACION, 'aprobada', 25, null],
        ['rechazada 90%', { ...ofertaBase, descripcion: RECHAZO.o }, RECHAZO, 'rechazada', 90, null],
        ['aviso insuficiente', { ...ofertaBase, descripcion: 'Sumate al equipo.' }, INSUFICIENTE, 'pendiente', null, AVISO_INSUFICIENTE],
        ['descripción ausente', { ...ofertaBase, descripcion: null }, null, 'pendiente', null, AVISO_INSUFICIENTE],
    ])('%s conserva progreso persistido después de reiniciar', async (_nombre, oferta, ia, estadoEsperado, porcentajeEsperado, errorEsperado) => {
        if (ia) proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(ia));
        ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
        await servicio.evaluarOfertasPendientes();
        servicio._resetearEstadoInterno();
        await servicio.rehidratarProgreso();
        const esEvaluada = estadoEsperado !== 'pendiente';
        expect(servicio.obtenerProgresoEvaluacion()).toEqual(expect.objectContaining({
            activo: false,
            total: 1,
            procesadas: 1,
            evaluadas: esEvaluada ? 1 : 0,
            pendientes: esEvaluada ? 0 : 1,
            aprobadas: estadoEsperado === 'aprobada' ? 1 : 0,
            rechazadas: estadoEsperado === 'rechazada' ? 1 : 0,
            errores: 0,
            porcentaje: 100,
            estado: 'completado',
            mensaje_error: null,
        }));
        expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 5)).toEqual([
            estadoEsperado,
            expect.any(String),
            porcentajeEsperado,
            errorEsperado,
        ]);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(ia ? 1 : 0);
    });
});
