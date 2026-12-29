// Contrato binario y aislamiento de claves históricas (issue #105/#120 adaptado a issue #177 Entrega 2).

'use strict';

jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/modelos/oferta', () => ({ obtenerOfertasPendientes: jest.fn(), actualizarEvaluacion: jest.fn() }));
jest.mock('../../src/modelos/preferencia', () => ({ obtenerPreferencias: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-lote', () => ({ crearLote: jest.fn(), actualizarProgreso: jest.fn(), finalizarLote: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-cache', () => ({ buscarCache: jest.fn(), guardarCache: jest.fn() }));
jest.mock('../../src/config/deepseek', () => ({ ...jest.requireActual('../../src/config/deepseek'), consultarDeepSeek: jest.fn() }));

const { evaluarOferta, evaluarOfertasPendientes } = require('../../src/servicios/servicio-evaluacion');
const ofertas = require('../../src/modelos/oferta');
const preferencias = require('../../src/modelos/preferencia');
const lotes = require('../../src/modelos/evaluacion-lote');
const { buscarCache, guardarCache } = require('../../src/modelos/evaluacion-cache');
const { consultarDeepSeek } = require('../../src/config/deepseek');
const { obtenerSituacionEvaluacion } = require('../../src/servicios/evaluacion/situacion-evaluacion');
const { construirIdentidadEvaluacion } = require('../../src/servicios/evaluacion/identidad-evaluacion');

beforeEach(() => jest.resetAllMocks());

const oferta120 = { id: 120, titulo: 'Desarrollo web junior', descripcion: 'PHP es obligatorio. Laravel es obligatorio.' };
const perfilSinPhp = { conocimientos_ausentes: ['PHP'] };
const perfilConPhp = { stack_tecnologico: ['PHP', 'Laravel'] };
const respuesta = (m, p) => JSON.stringify({ m, p, r: 'PHP', o: 'PHP es obligatorio.', c: [m ? 'stack_tecnologico' : 'conocimientos_ausentes', 'PHP'] });
const claveHistorica120 = [
    '4589b928906d7d5a8d453ab66ebf00ea406da6d4fc4cb4a02a6f3c4644b70a5a',
    'bf92dd38f667a94e6a858d0eebe9aba2ba6a1954893784566918a63096ea112d',
    'deepseek-flash',
];

function situacionBinaria(resultado) {
    return obtenerSituacionEvaluacion({
        estado_evaluacion: resultado.pendiente ? 'pendiente' : resultado.match ? 'aprobada' : 'rechazada',
        porcentaje_match: resultado.porcentaje,
        razon_evaluacion: resultado.razon,
        explicacion_evaluacion: { ...(resultado.explicacion || {}), decision_binaria: true },
        firma_criterios_evaluacion: resultado.firma_criterios_evaluacion,
        fecha_evaluacion: '2026-01-01',
    });
}

test('ignora la clave histórica v31/anterior y persiste la decisión binaria vigente', async () => {
    const identidadV31 = construirIdentidadEvaluacion(oferta120, perfilSinPhp, { version: 'evaluacion-v31' });
    const claveV31 = [identidadV31.hash_oferta, identidadV31.firma_criterios_evaluacion, 'deepseek-flash'];
    const filas = new Map([
        [JSON.stringify(claveHistorica120), { match: true, porcentaje: 99, razon: 'Histórico antiguo.' }],
        [JSON.stringify(claveV31), { match: true, porcentaje: 99, razon: 'Histórico v31.' }],
    ]);
    buscarCache.mockImplementation(async (...clave) => filas.get(JSON.stringify(clave)) ?? null);
    guardarCache.mockImplementation(async (hash, firma, modelo, resultado) => {
        filas.set(JSON.stringify([hash, firma, modelo]), resultado);
    });

    preferencias.obtenerPreferencias.mockResolvedValue(perfilSinPhp);
    lotes.crearLote.mockResolvedValue({ id: 120 });
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta120]);
    ofertas.actualizarEvaluacion.mockResolvedValue({ id: 120 });
    consultarDeepSeek.mockResolvedValueOnce(respuesta(false, 15));
    expect(await evaluarOfertasPendientes()).toMatchObject({ rechazadas: 1, errores: 0 });
    expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(guardarCache).toHaveBeenCalledTimes(1);
    const nuevo = guardarCache.mock.lastCall[3];
    expect(nuevo).toMatchObject({ match: false, porcentaje: 15, razon: 'Incompatibilidad: «PHP».', firma_criterios_evaluacion: expect.any(String) });
    expect(situacionBinaria(nuevo)).toBe('rechazada');

    // Segunda lectura reutiliza la caché vigente sin mutar ni llamar de nuevo al proveedor.
    const copiaAntes = structuredClone(nuevo);
    const hit = await evaluarOferta(oferta120, null, null, perfilSinPhp);
    expect(hit).toEqual(copiaAntes);
    expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    [true, 25, 'aprobada'],
    [false, 90, 'rechazada'],
])('conserva la decisión binaria extrema match=%s porcentaje=%i como %s', async (match, porcentaje, situacionEsperada) => {
    buscarCache.mockResolvedValueOnce(null);
    consultarDeepSeek.mockResolvedValueOnce(respuesta(match, porcentaje));
    const resultado = await evaluarOferta(oferta120, null, null, match ? perfilConPhp : perfilSinPhp);
    expect(resultado).toMatchObject({ match, porcentaje, razon: match ? 'Compatibilidad: «PHP».' : 'Incompatibilidad: «PHP».', firma_criterios_evaluacion: expect.any(String) });
    expect(resultado.pendiente).toBeFalsy();
    expect(resultado.error).toBeFalsy();
    expect(situacionBinaria(resultado)).toBe(situacionEsperada);
    expect(guardarCache).not.toHaveBeenCalled();
});
