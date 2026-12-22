// Contrato binario (issue #177 Entrega 2):
// DeepSeek decide `match` por evidencia y el puntaje sólo ordena.
// La caché guarda y reutiliza el resultado firmado sin reescribir la decisión.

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

beforeEach(() => jest.resetAllMocks());

async function probar({ requisito, descripcion, cita = descripcion, porcentaje = 80, match = false }) {
    const oferta = { titulo: 'Soporte junior', descripcion };
    const perfil = { conocimientos_ausentes: [requisito] };
    const item = { requisito, tipo: 'obligatorio', evidencia_oferta: cita, evidencia_perfil: match ? '' : requisito };
    const respuesta = {
        match,
        porcentaje,
        razon: 'Estimación sintética.',
        explicacion: { [match ? 'por_confirmar' : 'exclusiones']: [item] },
    };
    const evaluar = opciones => evaluarOferta(oferta, null, null, perfil, opciones);

    consultarDeepSeek.mockResolvedValueOnce(JSON.stringify(respuesta));
    const resultado = await evaluar();
    expect(resultado).toMatchObject({
        match,
        porcentaje,
        razon: 'Estimación sintética.',
        firma_criterios_evaluacion: expect.any(String),
    });
    expect(resultado.error).toBeUndefined();
    expect(resultado.pendiente).toBeFalsy();

    const [hash, firma, modelo, valor] = guardarCache.mock.calls[0];
    expect(valor).toEqual(resultado);

    buscarCache.mockResolvedValueOnce(structuredClone(valor));
    await expect(evaluar()).resolves.toEqual(resultado);
    expect(buscarCache).toHaveBeenLastCalledWith(hash, firma, modelo);
    expect(consultarDeepSeek).toHaveBeenCalledTimes(1);

    consultarDeepSeek.mockResolvedValueOnce(JSON.stringify(respuesta));
    await expect(evaluar({ forzar: true })).resolves.toEqual(resultado);
    expect(consultarDeepSeek).toHaveBeenCalledTimes(2);
    expect(buscarCache).toHaveBeenCalledTimes(2);
    expect(guardarCache).toHaveBeenCalledTimes(2);
}

test.each([
    ['Active Directory', 80, 'Active Directory es obligatorio. Active Directory es deseable.'],
    ['Autorización laboral', 60, 'Autorización laboral es opcional. Autorización laboral es obligatoria.'],
    ['Kubernetes', 59, 'Kubernetes es obligatorio. Kubernetes es opcional.'],
    ['Kubernetes', 60, 'Kubernetes es obligatorio. Kubernetes es opcional.'],
])('conserva la decisión binaria y caché para %s con puntaje %i', (requisito, porcentaje, descripcion) =>
    probar({ requisito, descripcion, porcentaje }));

test('permite rechazar al 90% sin exclusiones y reutiliza la caché', () =>
    probar({ requisito: 'Active Directory', porcentaje: 90, descripcion: 'Soporte de aplicaciones.', match: false }));

test('permite aprobar al 25% y reutiliza la caché', () =>
    probar({ requisito: 'Active Directory', porcentaje: 25, descripcion: 'Soporte de aplicaciones.', match: true }));

test('un marcador de insuficiencia explícita no se cachea ni sustituye por rechazo', async () => {
    const oferta = { titulo: 'Soporte junior', descripcion: 'Sumate a nuestro equipo.' };
    consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
        match: false,
        porcentaje: 80,
        razon: 'Falta detalle.',
        explicacion: {
            por_confirmar: [{ requisito: 'Información suficiente de la oferta', tipo: 'obligatorio', evidencia_oferta: '', evidencia_perfil: '' }],
        },
    }));
    const resultado = await evaluarOferta(oferta, null, null, {});
    expect(resultado).toMatchObject({ aviso_insuficiente: true, pendiente: true, porcentaje: null, firma_criterios_evaluacion: null });
    expect(guardarCache).not.toHaveBeenCalled();
});
