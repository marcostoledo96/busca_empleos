// Contrato binario y aislamiento de claves históricas (issue #105/#120 adaptado a issue #177 Entrega 2).

'use strict';

jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/modelos/oferta', () => ({}));
jest.mock('../../src/modelos/preferencia', () => ({}));
jest.mock('../../src/modelos/evaluacion-lote', () => ({}));
jest.mock('../../src/modelos/evaluacion-cache', () => ({ buscarCache: jest.fn(), guardarCache: jest.fn() }));
jest.mock('../../src/config/deepseek', () => ({ ...jest.requireActual('../../src/config/deepseek'), consultarDeepSeek: jest.fn() }));

const { evaluarOferta } = require('../../src/servicios/servicio-evaluacion');
const { buscarCache, guardarCache } = require('../../src/modelos/evaluacion-cache');
const { consultarDeepSeek } = require('../../src/config/deepseek');
const { obtenerSituacionEvaluacion } = require('../../src/servicios/evaluacion/situacion-evaluacion');
const { construirIdentidadEvaluacion } = require('../../src/servicios/evaluacion/identidad-evaluacion');

beforeEach(() => jest.resetAllMocks());

const oferta120 = { titulo: 'Desarrollo web junior', descripcion: 'PHP es obligatorio. Laravel es obligatorio.' };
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

test('ignora la clave histórica v31/anterior y persiste la decisión binaria vigente v32', async () => {
    const identidadV31 = construirIdentidadEvaluacion(oferta120, {}, { version: 'evaluacion-v31' });
    const claveV31 = [identidadV31.hash_oferta, identidadV31.firma_criterios_evaluacion, 'deepseek-flash'];
    const filas = new Map([
        [JSON.stringify(claveHistorica120), { match: true, porcentaje: 99, razon: 'Histórico antiguo.' }],
        [JSON.stringify(claveV31), { match: true, porcentaje: 99, razon: 'Histórico v31.' }],
    ]);
    buscarCache.mockImplementation(async (...clave) => filas.get(JSON.stringify(clave)) ?? null);
    guardarCache.mockImplementation(async (hash, firma, modelo, resultado) => {
        filas.set(JSON.stringify([hash, firma, modelo]), resultado);
    });

    consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({ match: false, porcentaje: 15, razon: 'Incompatibilidad con PHP y Laravel.' }));
    const nuevo = await evaluarOferta(oferta120, null, null, {});
    expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(guardarCache).toHaveBeenCalledTimes(1);
    expect(nuevo).toMatchObject({ match: false, porcentaje: 15, razon: 'Incompatibilidad con PHP y Laravel.', firma_criterios_evaluacion: expect.any(String) });
    expect(situacionBinaria(nuevo)).toBe('rechazada');

    // Segunda lectura reutiliza la caché v32 sin mutar ni llamar de nuevo al proveedor.
    const copiaAntes = structuredClone(nuevo);
    const hit = await evaluarOferta(oferta120, null, null, {});
    expect(hit).toEqual(copiaAntes);
    expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    [true, 25, 'aprobada'],
    [false, 90, 'rechazada'],
])('conserva la decisión binaria extrema match=%s porcentaje=%i como %s', async (match, porcentaje, situacionEsperada) => {
    buscarCache.mockResolvedValueOnce(null);
    consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({ match, porcentaje, razon: 'Decisión por evidencia.' }));
    const resultado = await evaluarOferta(oferta120, null, null, {});
    expect(resultado).toMatchObject({ match, porcentaje, razon: 'Decisión por evidencia.', firma_criterios_evaluacion: expect.any(String) });
    expect(resultado.pendiente).toBeFalsy();
    expect(resultado.error).toBeFalsy();
    expect(situacionBinaria(resultado)).toBe(situacionEsperada);
    expect(guardarCache).toHaveBeenCalledTimes(1);
});
