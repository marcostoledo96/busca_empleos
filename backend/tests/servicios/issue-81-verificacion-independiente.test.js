'use strict';
jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/config/base-datos', () => ({ query: jest.fn() }));
jest.mock('../../src/config/deepseek', () => ({ ...jest.requireActual('../../src/config/deepseek'), consultarDeepSeek: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-cache', () => ({ buscarCache: jest.fn(), guardarCache: jest.fn() }));
const { parsearRespuestaEvaluacionIa: parsear } = require('../../src/servicios/evaluacion/parser-respuesta-ia');
jest.mock('../../src/modelos/oferta', () => ({ actualizarEvaluacion: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-lote', () => ({ crearLote: jest.fn(), actualizarProgreso: jest.fn(), finalizarLote: jest.fn() }));
const ofertas = require('../../src/modelos/oferta');
const lotes = require('../../src/modelos/evaluacion-lote');
const { evaluarOferta, evaluarOfertasPendientes } = require('../../src/servicios/servicio-evaluacion');
const proveedor = require('../../src/config/deepseek');
const cache = require('../../src/modelos/evaluacion-cache');
const requisito = 'Matrícula profesional';
const descripcion = 'Matrícula profesional obligatoria. Debe estar vigente.';
const item = evidencia => ({ requisito, tipo: 'obligatorio', evidencia_oferta: evidencia,
    evidencia_perfil: requisito, explicacion: 'Caso sintético independiente.' });
const explicacion = () => ({ cumplidos: [], no_cumplidos: [], por_confirmar: [], exclusiones: [] });
beforeEach(() => { jest.resetAllMocks(); cache.buscarCache.mockResolvedValue(null); });

// El lector histórico admite su representación; estos resultados no provienen del wire nuevo.
test.each([
    ['repetida válida', 'Deseables:\n- Matrícula profesional. Debe estar vigente.\nRequisitos:\n- Matrícula profesional. Debe estar vigente.', 'Matrícula profesional. Debe estar vigente.'],
    ['HTML local', `<p>${descripcion}</p>`, descripcion],
    ['fragmentos separados', 'Matrícula profesional. Otro requisito. Debe estar vigente.', 'Matrícula profesional. Debe estar vigente.'],
])('%s', (nombre, texto, evidencia) => {
    const resultado = parsear(JSON.stringify({ match: false, porcentaje: 91, razon: 'Razón sintética.',
        explicacion: { ...explicacion(), exclusiones: [item(evidencia)] } }), texto);
    expect(resultado.error).toBeUndefined();
    expect(resultado.match).toBe(false);
    expect(resultado.porcentaje).toBe(91);
});

test.each([
    ['ausente', false, { conocimientos_ausentes: [requisito] }, ['conocimientos_ausentes', requisito], 'no_cumplidos'],
    ['confirmado', true, { perfil_profesional: `Tengo ${requisito}.` }, ['perfil_profesional', `Tengo ${requisito}.`], 'cumplidos'],
])('decisión binaria %s y caché tras persistir', async (_tipo, match, perfil, cita, grupo) => {
    const oferta = { id: 8181, titulo: 'Desarrollo TypeScript Junior', descripcion, modalidad: 'remoto' };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ m: match, p: 91, r: requisito, o: descripcion, c: cita }));
    loteSintetico();
    expect(await evaluarOfertasPendientes([oferta], undefined, { preferenciasFijadas: perfil })).toMatchObject({
        errores: 0, aprobadas: Number(match), rechazadas: Number(!match),
    });
    expect(cache.guardarCache).toHaveBeenCalledTimes(1);
    const valor = cache.guardarCache.mock.lastCall[3];
    expect(valor).toMatchObject({ match, porcentaje: 91, explicacion: {
        [grupo]: [expect.objectContaining({ requisito, tipo: 'obligatorio', evidencia_oferta: descripcion })],
    } });
    const cacheado = structuredClone(valor);
    cache.buscarCache.mockResolvedValue(cacheado);
    await expect(evaluarOferta(oferta, undefined, undefined, perfil)).resolves.toEqual(valor);
    expect(cacheado).toEqual(valor);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

function loteSintetico() {
    lotes.crearLote.mockResolvedValue({ id: 81 });
    ofertas.actualizarEvaluacion.mockResolvedValue({ id: 8181 });
}

test('perfil sin dato confirmado no genera un resultado cacheable', async () => {
    const oferta = { id: 8181, titulo: 'Desarrollo TypeScript Junior', descripcion, modalidad: 'remoto' };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ m: null, r: 'perfil' }));
    loteSintetico();
    expect(await evaluarOfertasPendientes([oferta], undefined, { preferenciasFijadas: {} })).toMatchObject({
        errores: 0, aprobadas: 0, rechazadas: 0,
        metricas_lote: { avisos_insuficientes: 0, decisiones_validas: 0 },
    });
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    expect(ofertas.actualizarEvaluacion.mock.lastCall.slice(0, 7)).toEqual([
        8181, 'pendiente', 'Faltan datos del perfil para confirmar los requisitos de la oferta.',
        null, 'PERFIL_POR_CONFIRMAR', null, null,
    ]);
    expect(cache.guardarCache).not.toHaveBeenCalled();
});
