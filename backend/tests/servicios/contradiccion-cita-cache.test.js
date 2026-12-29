// Contrato binario (issue #177 Entrega 2):
// DeepSeek decide `match` por evidencia y el puntaje sólo ordena.
// La caché guarda y reutiliza el resultado firmado sin reescribir la decisión.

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

beforeEach(() => {
    jest.resetAllMocks();
    lotes.crearLote.mockResolvedValue({ id: 1 });
    ofertas.actualizarEvaluacion.mockResolvedValue({ id: 1 });
});

async function probar({ requisito, descripcion, cita = descripcion, porcentaje = 80, match = false, alcance = false }) {
    const oferta = { id: 1, titulo: alcance ? `${requisito} junior` : 'Soporte junior', descripcion };
    const textoPerfil = `Trabajo en ${requisito}.`;
    const perfil = match ? { perfil_profesional: textoPerfil } : { conocimientos_ausentes: alcance ? [] : [requisito] };
    const respuesta = { m: match, p: porcentaje, r: requisito, o: cita,
        c: alcance ? null : match ? ['perfil_profesional', textoPerfil] : ['conocimientos_ausentes', requisito] };
    const razon = `${match ? 'Compatibilidad' : alcance ? 'Alcance del rol' : 'Incompatibilidad'}: «${requisito}».`;
    const estado = match ? 'aprobada' : 'rechazada';
    preferencias.obtenerPreferencias.mockResolvedValue(perfil);
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);

    consultarDeepSeek.mockResolvedValueOnce(JSON.stringify(respuesta));
    const lote = await evaluarOfertasPendientes();
    expect(lote.detalle).toEqual([{ id: oferta.id, titulo: oferta.titulo, estado, razon, error: false }]);
    expect(ofertas.actualizarEvaluacion.mock.lastCall.slice(1, 5)).toEqual([estado, razon, porcentaje, null]);
    expect(guardarCache).toHaveBeenCalledTimes(1);
    const [hash, firma, modelo, valor] = guardarCache.mock.lastCall;
    expect(valor).toMatchObject({ match, porcentaje, razon, firma_criterios_evaluacion: firma });

    buscarCache.mockResolvedValueOnce(structuredClone(valor));
    await expect(evaluarOferta(oferta, null, null, perfil)).resolves.toEqual(valor);
    expect(buscarCache).toHaveBeenLastCalledWith(hash, firma, modelo);
    expect(consultarDeepSeek).toHaveBeenCalledTimes(1);

    consultarDeepSeek.mockResolvedValueOnce(JSON.stringify(respuesta));
    expect((await evaluarOfertasPendientes([oferta])).detalle).toEqual(lote.detalle);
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
    probar({ requisito, descripcion, porcentaje, cita: descripcion.split('. ').find(frase => frase.includes('obligatori')).replace(/\.?$/, '.') }));

test('permite rechazar al 90% sin exclusiones y reutiliza la caché', () =>
    probar({ requisito: 'Soporte de hardware', porcentaje: 90, descripcion: 'Soporte de hardware sin tareas de software.', alcance: true }));

test('permite aprobar al 25% y reutiliza la caché', () =>
    probar({ requisito: 'Soporte de aplicaciones', porcentaje: 25, descripcion: 'Soporte de aplicaciones.', match: true }));

test('un marcador de insuficiencia explícita no se cachea ni sustituye por rechazo', async () => {
    const oferta = { titulo: 'Soporte junior', descripcion: 'Sumate a nuestro equipo.' };
    consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({ m: null, r: 'aviso' }));
    const resultado = await evaluarOferta(oferta, null, null, {});
    expect(resultado).toMatchObject({ aviso_insuficiente: true, pendiente: true, porcentaje: null, firma_criterios_evaluacion: null });
    expect(guardarCache).not.toHaveBeenCalled();
});
