'use strict';

jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/config/base-datos', () => ({ query: jest.fn() }));
jest.mock('../../src/config/deepseek', () => ({ ...jest.requireActual('../../src/config/deepseek'), consultarDeepSeek: jest.fn() }));
jest.mock('../../src/modelos/oferta', () => ({ obtenerOfertasPendientes: jest.fn(), actualizarEvaluacion: jest.fn() }));
jest.mock('../../src/modelos/preferencia', () => ({ obtenerPreferencias: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-cache', () => ({ buscarCache: jest.fn(), guardarCache: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-lote', () => ({ crearLote: jest.fn(), actualizarProgreso: jest.fn(), finalizarLote: jest.fn(), obtenerUltimoLote: jest.fn() }));

const servicio = require('../../src/servicios/servicio-evaluacion');
const proveedor = require('../../src/config/deepseek');
const ofertas = require('../../src/modelos/oferta');
const preferencias = require('../../src/modelos/preferencia');
const cache = require('../../src/modelos/evaluacion-cache');
const lotes = require('../../src/modelos/evaluacion-lote');

const REQUISITO_PROPIO = 'TypeScript es obligatorio';
const PERFIL = 'Uso TypeScript para desarrollo web.';
const RAZON = 'Afinidad técnica con TypeScript.';
const CUMPLIDO = { requisito: 'TypeScript', tipo: 'obligatorio', evidencia_oferta: REQUISITO_PROPIO, evidencia_perfil: PERFIL, explicacion: RAZON };

beforeEach(() => {
    jest.resetAllMocks();
    servicio._resetearEstadoInterno();
    preferencias.obtenerPreferencias.mockResolvedValue({ stack_tecnologico: ['TypeScript'], perfil_profesional: PERFIL, zonas_preferidas: [] });
    ofertas.actualizarEvaluacion.mockResolvedValue({ id: 13101 });
    cache.buscarCache.mockResolvedValue(null);
    lotes.crearLote.mockResolvedValue({ id: 131 });
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({
        match: true, porcentaje: 60, razon: RAZON,
        explicacion: { cumplidos: [CUMPLIDO], no_cumplidos: [], por_confirmar: [], exclusiones: [] },
    }));
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

test.each([
    ['Java obligatorio sólo en cita Markdown', '> Java es obligatorio.', {}, null],
    ['encabezado obligatorio sólo en cita Markdown', '> Requisitos obligatorios:\nJava.', {}, null],
    ['obligación propia tras una cita Markdown', '> Java es deseable.\nJava es obligatorio.', {}, 'java es obligatorio'],
    ['Java obligatorio sólo entre comillas', '«Java es obligatorio».', {}, null],
    ['Java obligatorio entre comillas codificadas en HTML', '<p>&quot;Java es obligatorio.&quot;</p>', {}, null],
    ['marcador obligatorio entre comillas', 'Java "es obligatorio".', {}, null],
    ['tecnología ajena en un inciso', '<p>El manejo de <q>Java</q> es obligatorio.</p>', {}, null],
    ['marcador obligatorio en un inciso', '<p>Java <q>es obligatorio</q>.</p>', {}, null],
    ['tecnología y obligación a ambos lados de un inciso', '<p>Java <q>Enterprise Edition es deseable</q> es obligatorio.</p>', {}, 'java es obligatorio'],
    ['ejemplo de continuidad literal del aviso', '<p>Java <q>Enterprise Edition</q> es obligatorio.</p>', {}, 'java es obligatorio'],
    ['un inciso no une dos párrafos propios', '<p>Java</p><q>Enterprise Edition</q><p>es obligatorio.</p>', {}, null],
    ['un inciso no une dos secciones propias', '<section>Java</section><q>Enterprise Edition</q><section>es obligatorio.</section>', {}, null],
    ['una cita en bloque no une los extremos', 'Java <blockquote>Enterprise Edition</blockquote> es obligatorio.', {}, null],
    ['Java obligatorio en la misma línea de otra vacante', 'Para otra vacante: Java es obligatorio.', {}, null],
    ['mención ajena con coma no oculta el párrafo propio siguiente', 'Para otra vacante, Java es deseable.\nJava es obligatorio.', {}, 'java es obligatorio'],
    ['Java obligatorio en el bloque de otra vacante', '<h2>Para otra vacante</h2><ul><li>Java es obligatorio.</li></ul>', {}, null],
    ['encabezado ajeno no se hereda al volver al aviso', 'Para otra vacante:\nRequisitos obligatorios:\n- Java es obligatorio.\nPara esta vacante:\nJava.', {}, null],
    ['obligación propia al volver al aviso', 'Para otra vacante:\nJava es deseable.\nPara esta vacante: Java es obligatorio.', {}, 'para esta vacante: java es obligatorio'],
    ['cita en un campo crudo', '', { requirements: '> Java es obligatorio.' }, null],
    ['obligación propia sin formato', 'Java es obligatorio.', {}, 'java es obligatorio'],
])('%s', async (_caso, texto, datos_crudos, evidencia) => {
    const oferta = {
        id: 13101, titulo: 'Desarrollo web', modalidad: 'remoto', descripcion_completitud: 'parcial',
        descripcion: `${REQUISITO_PROPIO}.\n${texto}`, datos_crudos,
    };
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);

    const resumen = await servicio.evaluarOfertasPendientes();
    const veto = Boolean(evidencia);
    const estado = veto ? 'rechazada' : 'aprobada';
    const razon = veto ? `La oferta requiere Java como tecnología principal o excluyente. Evidencia: «${evidencia}».` : RAZON;
    const esperados = { aprobadas: veto ? 0 : 1, rechazadas: veto ? 1 : 0, errores: 0, evaluadas: 1, procesadas: 1, pendientes: 0, por_confirmar: 0, porcentaje: 100 };
    expect(resumen).toMatchObject({ ...esperados, total: 1, estado: 'completado', mensaje_error: null });
    expect(resumen.detalle).toEqual([{ id: oferta.id, titulo: oferta.titulo, estado, razon, error: false }]);
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
    expect(guardada.slice(0, 5)).toEqual([oferta.id, estado, razon, veto ? 10 : 60, null]);
    expect(guardada[7].por_confirmar).toEqual([]);
    expect(guardada[7].exclusiones).toEqual(veto ? [expect.objectContaining({
        requisito: 'Tecnología no permitida: Java', tipo: 'obligatorio', evidencia_oferta: evidencia,
    })] : []);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(veto ? 0 : 1);
    expect(lotes.actualizarProgreso).toHaveBeenLastCalledWith(131, expect.objectContaining(esperados));
    expect(lotes.finalizarLote).toHaveBeenLastCalledWith(131, 'completado');
    expect(console.error).not.toHaveBeenCalled();
});
