'use strict';
jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/config/base-datos', () => ({ query: jest.fn() }));
jest.mock('../../src/config/deepseek', () => ({ ...jest.requireActual('../../src/config/deepseek'), consultarDeepSeek: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-cache', () => ({ buscarCache: jest.fn(), guardarCache: jest.fn() }));
const { parsearRespuestaEvaluacionIa: parsear } = require('../../src/servicios/evaluacion/parser-respuesta-ia');
const { evaluarOferta } = require('../../src/servicios/servicio-evaluacion');
const proveedor = require('../../src/config/deepseek');
const cache = require('../../src/modelos/evaluacion-cache');
const requisito = 'Matrícula profesional';
const descripcion = 'Matrícula profesional obligatoria. Debe estar vigente.';
const item = evidencia => ({ requisito, tipo: 'obligatorio', evidencia_oferta: evidencia,
    evidencia_perfil: requisito, explicacion: 'Caso sintético independiente.' });
const explicacion = () => ({ cumplidos: [], no_cumplidos: [], por_confirmar: [], exclusiones: [] });
beforeEach(() => { jest.resetAllMocks(); cache.buscarCache.mockResolvedValue(null); });

// S2, S3, S5: en contrato binario el puntaje no invalida decisiones válidas ni exige revalidar citas localmente.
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

// S3-S5: verifico que la decisión de DeepSeek se conserva y se reutiliza en caché sin mutarla.
test.each(['desconocido', 'ausente', 'confirmado'])('decisión binaria %s y caché', async tipo => {
    const perfil = { stack_tecnologico: ['TypeScript'],
        ...(tipo === 'ausente' ? { conocimientos_ausentes: [requisito] }
            : tipo === 'confirmado' ? { perfil_profesional: requisito } : {}) };
    const desglose = explicacion();
    desglose[tipo === 'confirmado' ? 'cumplidos' : 'por_confirmar'] = [item(descripcion)];
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 91,
        razon: 'Razón sintética.', explicacion: desglose }));
    const oferta = { id: 8181, titulo: 'Desarrollo TypeScript Junior', descripcion, modalidad: 'remoto' };
    const resultado = await evaluarOferta(oferta, undefined, undefined, perfil);
    if (tipo === 'ausente') {
        // Ronda 1 H2: una ausencia declarada de requisito obligatorio en el aviso no se firma como aprobación.
        expect(resultado.error).toBeUndefined();
        expect(resultado.porcentaje).toBe(91);
        expect(resultado.match).toBe(false);
        expect(resultado.explicacion.exclusiones).toContainEqual(expect.objectContaining({
            requisito,
            tipo: 'obligatorio',
        }));
    } else {
        expect(resultado.error).toBeUndefined();
        expect(resultado.porcentaje).toBe(91);
        expect(resultado.match).toBe(true);
        expect(resultado.pendiente).toBeFalsy();
        expect(resultado.razon).toBe('Razón sintética.');
        const categoria = tipo === 'confirmado' ? 'cumplidos' : 'por_confirmar';
        expect(resultado.explicacion[categoria][0].evidencia_oferta).toBe(descripcion);
    }
    const cacheado = structuredClone(resultado);
    const antes = JSON.stringify(cacheado);
    cache.buscarCache.mockResolvedValue(cacheado);
    const hit = await evaluarOferta(oferta, undefined, undefined, perfil);
    expect(hit.match).toBe(resultado.match);
    expect(hit.razon).toBe(resultado.razon);
    expect(hit.explicacion).toEqual(resultado.explicacion);
    expect(JSON.stringify(cacheado)).toBe(antes);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache).toHaveBeenCalledTimes(1);
});
