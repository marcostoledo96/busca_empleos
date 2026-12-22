'use strict';

jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/config/base-datos', () => ({ query: jest.fn() }));
jest.mock('../../src/config/deepseek', () => ({ ...jest.requireActual('../../src/config/deepseek'), consultarDeepSeek: jest.fn() }));
jest.mock('../../src/modelos/oferta', () => ({ obtenerOfertasPendientes: jest.fn(), actualizarEvaluacion: jest.fn(), registrarErrorEvaluacion: jest.fn() }));
jest.mock('../../src/modelos/preferencia', () => ({ obtenerPreferencias: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-cache', () => ({ buscarCache: jest.fn(), guardarCache: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-lote', () => ({ crearLote: jest.fn(), actualizarProgreso: jest.fn(), finalizarLote: jest.fn(), obtenerUltimoLote: jest.fn() }));

const servicio = require('../../src/servicios/servicio-evaluacion');
const proveedor = require('../../src/config/deepseek');
const ofertas = require('../../src/modelos/oferta');
const preferencias = require('../../src/modelos/preferencia');
const cache = require('../../src/modelos/evaluacion-cache');
const lotes = require('../../src/modelos/evaluacion-lote');
const pool = require('../../src/config/base-datos');
const { construirIdentidadEvaluacion } = require('../../src/servicios/evaluacion/identidad-evaluacion');
const { construirInstruccionesDesdePreferencias } = require('../../src/servicios/evaluacion/entradas-evaluacion');
const prefs = { stack_tecnologico: ['TypeScript'], perfil_profesional: 'Desarrollo web con TypeScript. Formación técnica en programación.', zonas_preferidas: [] };
const ofertaBase = { id: 8001, titulo: 'Desarrollo TypeScript Junior', descripcion: 'Desarrollo web con TypeScript. Residencia en la provincia del puesto obligatoria.', modalidad: 'remoto' };
const item = (requisito, tipo = 'obligatorio') => ({ requisito, tipo, evidencia_oferta: requisito, evidencia_perfil: '', explicacion: 'No hay confirmación en el perfil sintético.' });
const respuesta = (categoria = 'por_confirmar', requisito = item('Residencia en la provincia del puesto')) => ({
    match: true, porcentaje: 91, razon: 'Afinidad técnica con TypeScript.',
    explicacion: { cumplidos: [], no_cumplidos: [], por_confirmar: [], exclusiones: [], [categoria]: [requisito] },
});

const CASOS_V2_INCIERTOS = [
    ['V2 cursada', 'Licenciatura en Sistemas', 'Licenciatura en Sistemas obligatoria', 'Actualmente curso la Licenciatura en Sistemas.'],
    ['V2 estudiante', 'Licenciatura en Sistemas', 'Licenciatura en Sistemas obligatoria', 'Soy estudiante de Licenciatura en Sistemas.'],
    ['V2 formación', 'Licenciatura en Sistemas', 'Licenciatura en Sistemas obligatoria', 'Me estoy formando en Licenciatura en Sistemas.'],
    ['V2 residencia futura', 'Residir en provincia Delta', 'Residir en provincia Delta es obligatorio', 'Planeo residir en provincia Delta.'],
    ['V2 contexto futuro multilínea', 'Licenciatura en Sistemas', 'Licenciatura en Sistemas es obligatorio.', 'Cuando me gradúe podré decir:\n«Obtuve la Licenciatura en Sistemas».', 'Obtuve la Licenciatura en Sistemas'],
    ['V2 contexto negativo multilínea', 'Licenciatura en Sistemas', 'Licenciatura en Sistemas es obligatorio.', 'Todavía no puedo afirmar lo siguiente:\n«Obtuve la Licenciatura en Sistemas».', 'Obtuve la Licenciatura en Sistemas'],
];

const CASOS_V3_INSUFICIENTES = [
    ['V3 extracto parcial', { ...ofertaBase, descripcion: 'Consultar detalles de la búsqueda en el aviso completo', descripcion_completitud: 'parcial' }, 25],
    ['V3 información externa', { ...ofertaBase, descripcion: 'La información de los requisitos se encuentra en el sitio externo de la empresa.' }, 24],
];
const respuestaInsuficiente = porcentaje => ({ ...respuesta('por_confirmar', { requisito: 'Información suficiente de la oferta', tipo: 'obligatorio' }), match: false, porcentaje });

beforeEach(() => {
    jest.resetAllMocks();
    servicio._resetearEstadoInterno();
    preferencias.obtenerPreferencias.mockResolvedValue(prefs);
    ofertas.obtenerOfertasPendientes.mockResolvedValue([ofertaBase]);
    ofertas.actualizarEvaluacion.mockResolvedValue({ id: ofertaBase.id });
    cache.buscarCache.mockResolvedValue(null);
    cache.guardarCache.mockResolvedValue();
    lotes.crearLote.mockResolvedValue({ id: 80 });
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta()));
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

function explicacionSinHuella({ hash_oferta, ...explicacion }) {
    return explicacion;
}

const AVISO = 'AVISO_INSUFICIENTE';
const RAZON_AVISO = 'Aviso insuficiente para confirmar los requisitos de la oferta.';

async function comprobarPendiente(oferta, porcentaje, requisito, { aviso = false } = {}) {
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toEqual(expect.objectContaining({ aprobadas: 0, rechazadas: 0, errores: 0, evaluadas: aviso ? 0 : 1,
        procesadas: 1, pendientes: aviso ? 1 : 0, porcentaje: 100, estado: 'completado', mensaje_error: null }));
    expect(resumen.detalle).toEqual([{ id: oferta.id, titulo: oferta.titulo, estado: 'pendiente',
        razon: aviso ? RAZON_AVISO : expect.stringContaining('Pendiente de confirmación'), error: false }]);
    const guardada = ofertas.actualizarEvaluacion.mock.calls.at(-1);
    expect(guardada).toEqual([oferta.id, 'pendiente', resumen.detalle[0].razon, aviso ? null : porcentaje, aviso ? AVISO : null, null,
        aviso ? null : expect.any(String), expect.any(Object), oferta.descripcion]);
    if (aviso) expect(guardada[7]).not.toHaveProperty('hash_oferta');
    expect(guardada[7].por_confirmar).toEqual(expect.arrayContaining([expect.objectContaining({ requisito })]));
    expect(guardada[7].exclusiones).toEqual([]);
    expect(lotes.actualizarProgreso).toHaveBeenLastCalledWith(80, expect.objectContaining({ procesadas: 1,
        evaluadas: aviso ? 0 : 1, pendientes: aviso ? 1 : 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 100 }));
    expect(lotes.finalizarLote).toHaveBeenLastCalledWith(80, 'completado');
    expect(console.error).not.toHaveBeenCalled();
    return resumen;
}

test.each([
    ['residencia', 'Residencia en la provincia del puesto'],
    ['título específico sin equivalencia', 'Licenciatura específica obligatoria'],
    ['otro dato personal desconocido', 'Matrícula profesional obligatoria'],
])('%s no acreditado: pendiente con afinidad intacta', async (nombre, requisito) => {
    const oferta = { ...ofertaBase, descripcion: `TypeScript para desarrollo web. ${requisito}.` };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta('por_confirmar', item(requisito))));
    await comprobarPendiente(oferta, 91, requisito);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache.mock.calls[0][3]).toEqual(expect.objectContaining({ pendiente: true, porcentaje: 91 }));
});

test('un extracto con afinidad alta e insuficiencia explícita queda como aviso no decisivo, sin error técnico', async () => {
    const oferta = { ...ofertaBase, descripcion: 'Consultar detalles de la búsqueda en el aviso completo', descripcion_completitud: 'parcial' };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(respuestaInsuficiente(91)));

    await comprobarPendiente(oferta, 91, 'Información suficiente de la oferta', { aviso: true });
    expect(cache.guardarCache).not.toHaveBeenCalled();
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ...[
        ['Docker', 'literal', 'Docker deseable', 91, 85],
        ['Redis', 'ausente', '', 25, 78],
        ['Redis', 'no verificable', 'Redis deseable para administrar clústeres', 25, 78],
        ['Redis', 'ausente', '', 25, 78, 'deseable', 'No consta en el perfil.'],
        ['Redis', 'no verificable', 'Redis deseable para administrar clústeres', 25, 78, 'deseable', 'No consta en el perfil.'],
        ['Docker', 'literal', 'Docker deseable', 91, 85, 'deseable', 'No consta en el perfil.'],
        ['Docker', 'literal', 'Docker deseable', 91, 85, 'obligatorio'],
        ['Docker', 'literal', 'Docker deseable', 91, 85, 'obligatorio', 'No consta en el perfil.'],
    ].flatMap(([tecnologia, cita, evidenciaOferta, aprobacion, porcentaje, tipo = 'deseable', evidenciaPerfil = '']) =>
        ['por_confirmar', 'no_cumplidos', 'exclusiones'].flatMap(categoria => [
            ['aprobada', aprobacion], ['rechazada', 90], ['pendiente', null],
        ].map(([estado, anterior]) => ({ tecnologia, cita, evidenciaOferta, evidenciaPerfil, porcentaje, tipo, categoria, estado, anterior })))),
    { tecnologia: 'Docker', cita: 'literal', evidenciaOferta: 'Docker obligatorio', evidenciaPerfil: '', porcentaje: 85,
        tipo: 'obligatorio', obligatorio: true, categoria: 'por_confirmar', estado: 'aprobada', anterior: 91 },
    ...[
        ['Se requiere Docker, Redis deseable', 'Se requiere Docker', true],
        ['Se requiere Docker, Redis deseable', 'Docker', true],
        ['Se requiere Docker, Redis deseable', 'Se requiere Docker, Redis deseable', true],
        ['Se requiere Docker y se valora Redis', 'Se requiere Docker', true],
        ['Se requiere Docker y se valora Redis', 'Docker', true],
        ['Se requiere Docker y se valora Redis', 'Se requiere Docker y se valora Redis', true],
        ['Se requiere Docker y se valora Redis', 'Docker y se valora Redis', true],
        ['Se requiere Docker y es deseable Redis', 'Se requiere Docker y es deseable Redis', true],
        ['Se requiere Docker y es deseable Redis', 'Se requiere Docker', true],
        ['Se requiere Docker y es deseable Redis', 'Docker y es deseable Redis', true],
        ['Se requiere Docker y son opcionales Redis y Kafka', 'Docker y son opcionales Redis y Kafka', true],
        ['Se requiere Docker y resulta deseable Redis', 'Docker y resulta deseable Redis', true],
        ['Se requiere Docker y valoramos Redis', 'Se requiere Docker', true],
        ['Se requiere Docker y valoramos Redis', 'Docker', true],
        ['Se requiere Docker y valoramos Redis', 'Docker y valoramos Redis', true],
        ['Se requiere Docker y valoramos Redis', 'Se requiere Docker y valoramos Redis', true],
        ['Se requiere Docker y valoramos Redis y Kafka', 'Docker', true],
        ['Se requiere Docker y valoramos Redis y Kafka', 'Se requiere Docker', true],
        ['Se requiere Docker y valoramos Redis y Kafka', 'Docker y valoramos Redis y Kafka', true],
        ['Se requiere Docker (Redis deseable)', 'Se requiere Docker', true],
        ['Se requiere Docker (Redis deseable)', 'Docker', true],
        ['Se requiere Docker (Redis deseable)', 'Docker (Redis deseable)', true],
        ['Se requiere Docker (Redis deseable)', 'Se requiere Docker (Redis deseable)', true],
        ['Se requiere Docker y valoramos Redis o Kafka', 'Se requiere Docker', true],
        ['Se requiere Docker y valoramos Redis o Kafka', 'Docker y valoramos Redis o Kafka', true],
        ['Se requiere Docker (Redis o Kafka deseables)', 'Se requiere Docker', true],
        ['Se requiere Docker (Redis o Kafka deseables)', 'Docker (Redis o Kafka deseables)', true],
        ['Se requiere Docker (Redis, Kafka o RabbitMQ deseables)', 'Docker', true],
        ['Se requiere Docker (Redis o Kafka son opcionales)', 'Docker', true],
        ['Se requiere Docker y valoramos Redis, Docker o Kafka', 'Se requiere Docker', false],
        ['Se requiere Docker y valoramos Redis, Kafka o Docker', 'Docker', false],
        ['Se requiere Docker y se valora Redis o Docker', 'Se requiere Docker', false],
        ['Se requiere Docker (Redis o Docker deseables)', 'Se requiere Docker', false],
        ['Se requiere Docker o Podman y valoramos Redis o Kafka', 'Se requiere Docker', false],
        ['Valoramos Docker o Redis', 'Valoramos Docker o Redis', false],
        ['Se requiere Redis y valoramos Docker', 'valoramos Docker', false],
        ['Se requiere Redis (Docker deseable)', 'Docker deseable', false],
        ['Se requiere Docker (deseable)', 'Se requiere Docker', false],
        ['Se requiere Docker (opcional)', 'Docker', false],
        ['Se requiere Docker (es opcional)', 'Se requiere Docker', false],
        ['Se requiere Docker (es deseable)', 'Docker', false],
        ['Se requiere Docker (no obligatorio, solo deseable)', 'Se requiere Docker', false],
        ['Se requiere Docker (no obligatorio, pero deseable)', 'Se requiere Docker', false],
        ['Se requiere Docker (no obligatorio, pero deseable)', 'Docker', false],
        ['Se requiere Docker (no obligatorio, pero deseable)', 'Se requiere Docker (no obligatorio, pero deseable)', false],
        ['Se requiere Docker (es muy deseable)', 'Se requiere Docker', false],
        ['Se requiere Docker (es muy deseable)', 'Docker', false],
        ['Se requiere Docker (es muy deseable)', 'Se requiere Docker (es muy deseable)', false],
        ['Se requiere Docker (muy deseable)', 'Se requiere Docker', false],
        ['Se requiere Docker (es altamente deseable)', 'Docker', false],
        ['Se requiere Docker (no obligatorio, aunque deseable)', 'Se requiere Docker', false],
        ['Se requiere Docker (por ahora, deseable)', 'Se requiere Docker', false],
        ['Se requiere Docker (esto es muy deseable)', 'Se requiere Docker', false],
        ['Se requiere Docker, pero es deseable', 'Se requiere Docker', false],
        ['Se requiere Docker y es muy deseable', 'Se requiere Docker', false],
        ['Se requiere Docker (Redis es muy deseable)', 'Se requiere Docker', true],
        ['Se requiere Docker (Redis es muy deseable)', 'Docker', true],
        ['Se requiere Docker (Redis es muy deseable)', 'Docker (Redis es muy deseable)', true],
        ['Se requiere Docker (Redis o Kafka son muy deseables)', 'Se requiere Docker', true],
        ['Se requiere Docker (Redis no obligatorio, pero deseable)', 'Se requiere Docker', true],
        ['Se requiere Docker y es muy deseable Redis', 'Se requiere Docker', true],
        ['Se requiere Docker (recomendado, no obligatorio)', 'Se requiere Docker', false],
        ['Se requiere Docker (recomendado, no obligatorio)', 'Docker', false],
        ['Se requiere Docker (recomendado, no obligatorio)', 'Se requiere Docker (recomendado, no obligatorio)', false],
        ['Se requiere Docker (recomendado, no excluyente)', 'Se requiere Docker', false],
        ['Se requiere Docker (recomendado, no excluyente)', 'Docker', false],
        ['Se requiere Docker (recomendado, no excluyente)', 'Se requiere Docker (recomendado, no excluyente)', false],
        ['Se requiere Docker (recomendado, pero no obligatorio)', 'Se requiere Docker', false],
        ['Se requiere Docker (sugerido, no obligatorio)', 'Se requiere Docker', false],
        ['Se requiere Docker (valorado, no excluyente)', 'Se requiere Docker', false],
        ['Se requiere Docker (recomendado no obligatorio)', 'Se requiere Docker', false],
        ['Se requiere Docker (también es muy deseable)', 'Se requiere Docker', false],
        ['Se requiere Docker (Redis también es muy deseable)', 'Se requiere Docker', true],
        ['Se requiere Docker (también Redis es muy deseable)', 'Se requiere Docker', true],
        ['Se requiere Docker (también Redis es muy deseable)', 'Docker', true],
        ['Se requiere Docker (también Redis es muy deseable)', 'Docker (también Redis es muy deseable)', true],
        ['Se requiere Docker (además, Redis es muy deseable)', 'Se requiere Docker', true],
        ['Se requiere Docker (Redis y también Kafka son muy deseables)', 'Se requiere Docker', true],
        ['Se requiere Docker (Ansible es muy deseable)', 'Se requiere Docker', true],
        ['Se requiere Docker (Ansible opcional)', 'Se requiere Docker', true],
        ['Se requiere Docker (Ansible, opcional)', 'Se requiere Docker', true],
        ['Se requiere Docker (Ansible, opcional)', 'Docker', true],
        ['Se requiere Docker (Ansible, opcional)', 'Docker (Ansible, opcional)', true],
        ['Se requiere Docker (Redis no obligatorio)', 'Se requiere Docker', true],
        ['Se requiere Docker (Redis, no obligatorio)', 'Se requiere Docker', true],
        ['Se requiere Docker (Redis, no obligatorio)', 'Docker', true],
        ['Se requiere Docker (Redis, no obligatorio)', 'Docker (Redis, no obligatorio)', true],
        ['Se requiere Docker (aconsejable pero opcional)', 'Se requiere Docker', false],
        ['Se requiere Docker (aconsejable pero opcional)', 'Docker', false],
        ['Se requiere Docker (aconsejable pero opcional)', 'Se requiere Docker (aconsejable pero opcional)', false],
        ['Se requiere Docker (aconsejable, pero opcional)', 'Se requiere Docker', false],
        ['Se requiere Docker (aconsejable, pero opcional)', 'Docker', false],
        ['Se requiere Docker (aconsejable, pero opcional)', 'Se requiere Docker (aconsejable, pero opcional)', false],
        ['Se requiere Docker (razonable pero opcional)', 'Se requiere Docker', false],
        ['Se requiere Docker (viable, no obligatorio)', 'Se requiere Docker', false],
        ['Se requiere Docker (Aconsejable pero opcional)', 'Se requiere Docker', false],
        ['Se requiere Docker (Recomendado, no obligatorio)', 'Se requiere Docker', false],
        ['Se requiere Docker (experiencia en redis es muy deseable)', 'Se requiere Docker', true],
        ['Se requiere Docker (Node.js, no obligatorio)', 'Se requiere Docker', true],
        ['Se requiere Docker (C#, opcional)', 'Se requiere Docker', true],
        ['Se requiere Docker (básico, no obligatorio)', 'Se requiere Docker', false],
        ['Se requiere Docker (Básico, no obligatorio)', 'Se requiere Docker', false],
        ['Se requiere Docker (Básico, no obligatorio)', 'Docker', false],
        ['Se requiere Docker (Básico, no obligatorio)', 'Se requiere Docker (Básico, no obligatorio)', false],
        ['Se requiere Docker (intermedio, opcional)', 'Se requiere Docker', false],
        ['Se requiere Docker (Intermedio, opcional)', 'Se requiere Docker', false],
        ['Se requiere Docker (Intermedio, opcional)', 'Docker', false],
        ['Se requiere Docker (Intermedio, opcional)', 'Se requiere Docker (Intermedio, opcional)', false],
        ['Se requiere Docker (Avanzado opcional)', 'Se requiere Docker', false],
        ['Se requiere Docker (Avanzado, opcional)', 'Se requiere Docker', false],
        ['Se requiere Docker (Nivel básico, no obligatorio)', 'Se requiere Docker', false],
        ['Se requiere Docker (Básico o intermedio, opcional)', 'Se requiere Docker', false],
        ['Se requiere Docker (Node.js y básico son muy deseables)', 'Se requiere Docker', false],
        ['Se requiere Docker (intermedio-avanzado, no obligatorio)', 'Se requiere Docker', false],
        ['Se requiere Docker (Intermedio-avanzado, no obligatorio)', 'Se requiere Docker', false],
        ['Se requiere Docker (Intermedio-avanzado, no obligatorio)', 'Docker', false],
        ['Se requiere Docker (Intermedio-avanzado, no obligatorio)', 'Se requiere Docker (Intermedio-avanzado, no obligatorio)', false],
        ['Se requiere Docker (Intermedio avanzado, no obligatorio)', 'Se requiere Docker', false],
        ['Se requiere Docker (De básico a intermedio, no obligatorio)', 'Se requiere Docker', false],
        ['Se requiere Docker (SSR+, no obligatorio)', 'Se requiere Docker', false],
        ['Se requiere Docker (Node.js y básico-intermedio son muy deseables)', 'Se requiere Docker', false],
        ['Se requiere Docker (Node.js y básico-intermedio son muy deseables)', 'Docker', false],
        ['Se requiere Docker (Node.js y básico-intermedio son muy deseables)', 'Se requiere Docker (Node.js y básico-intermedio son muy deseables)', false],
        ['Se requiere Docker (Redis básico, opcional)', 'Se requiere Docker', true],
        ['Se requiere Docker (Redis intermedio-avanzado, no obligatorio)', 'Se requiere Docker', true],
        ['Se requiere Docker (Redis de básico a intermedio, opcional)', 'Se requiere Docker', true],
        ['Se requiere Docker (Visual Basic, opcional)', 'Se requiere Docker', true],
        ['Se requiere Docker (Redis de nivel básico a intermedio, opcional)', 'Se requiere Docker', true],
        ['Se requiere Docker (Redis de nivel básico o intermedio, opcional)', 'Se requiere Docker', true],
        ['Se requiere Docker (Redis de nivel básico o intermedio, opcional)', 'Docker', true],
        ['Se requiere Docker (Redis de nivel básico o intermedio, opcional)', 'Se requiere Docker (Redis de nivel básico o intermedio, opcional)', true],
        ['Se requiere Docker (Redis básico-intermedio, opcional)', 'Se requiere Docker', true],
        ['Se requiere Docker (Redis básico/intermedio, opcional)', 'Se requiere Docker', true],
        ['Se requiere Docker (Redis básico/intermedio, opcional)', 'Docker', true],
        ['Se requiere Docker (Redis básico/intermedio, opcional)', 'Se requiere Docker (Redis básico/intermedio, opcional)', true],
        ['Se requiere Docker (Redis básico y/o intermedio, opcional)', 'Se requiere Docker', true],
        ['Se requiere Docker (Redis básico, intermedio o avanzado, opcional)', 'Se requiere Docker', true],
        ['Se requiere Docker (Redis básico o intermedio y Kafka intermedio/avanzado son muy deseables)', 'Se requiere Docker', true],
        ['Se requiere Docker (Visual Basic/C#, opcional)', 'Se requiere Docker', true],
        ['Se requiere Docker (Básico/intermedio, opcional)', 'Se requiere Docker', false],
        ['Se requiere Docker (Básico y/o intermedio, opcional)', 'Se requiere Docker', false],
        ['Se requiere Docker (Node.js y básico o intermedio son muy deseables)', 'Se requiere Docker', false],
        ['Se requiere Docker (Node.js y básico/intermedio son muy deseables)', 'Se requiere Docker', false],
        ['Se requiere Docker (Visual Basic o intermedio, opcional)', 'Se requiere Docker', false],
        ['Se requiere Docker (Docker o Redis básico/intermedio, opcional)', 'Se requiere Docker', false],
        ['Se requiere Docker (Node.js y NPM son muy deseables)', 'Se requiere Docker', true],
        ['Se requiere Docker (Node.js y npm son muy deseables)', 'Se requiere Docker', true],
        ['Se requiere Docker (Node.js y npm son muy deseables)', 'Docker', true],
        ['Se requiere Docker (Node.js y npm son muy deseables)', 'Docker (Node.js y npm son muy deseables)', true],
        ['Se requiere Docker (npm y Node.js son muy deseables)', 'Se requiere Docker', true],
        ['Se requiere Docker (es opcional)', 'Docker (es opcional)', false],
        ['Se requiere Docker y valoramos Docker y Redis', 'Se requiere Docker', false],
        ['Se requiere Docker (Docker deseable)', 'Docker', false],
        ['Se requiere Docker y Redis deseables', 'Se requiere Docker', false],
        ['Se requiere Docker. Redis deseable', 'Se requiere Docker', true],
        ['Se requiere Redis, Docker deseable', 'Docker deseable', false],
        ['Se requiere Redis y se valora Docker', 'se valora Docker', false],
        ['Se requiere Redis y es deseable Docker', 'es deseable Docker', false],
        ['Docker deseable. Se requiere Docker, Redis deseable', 'Docker deseable', false],
        ['Se requiere Docker y se valora Docker', 'se valora Docker', false],
        ['Se requiere Docker, Redis deseable', 'Docker, Redis deseable para Kubernetes', true, ''],
    ].flatMap(([clausula, evidenciaOferta, obligatorio, citaGuardada]) => ['por_confirmar', 'no_cumplidos', 'exclusiones'].flatMap(categoria => [
        ['aprobada', 91], ['rechazada', 90], ['pendiente', null],
    ].flatMap(([estado, anterior]) => ['', 'No consta en el perfil.'].map(evidenciaPerfil => ({
        tecnologia: 'Docker', cita: 'literal', clausula, evidenciaOferta, citaGuardada, evidenciaPerfil, porcentaje: 85,
        tipo: 'obligatorio', obligatorio, categoria, estado, anterior,
    }))))),
])('T6/S3: $tecnologia ($tipo), cita $cita ($evidenciaOferta), cláusula $clausula, perfil "$evidenciaPerfil", en $categoria sobre $estado ($anterior)', async ({
    tecnologia, cita, clausula, evidenciaOferta, evidenciaPerfil, porcentaje, tipo, categoria, estado: estadoAnterior, anterior: porcentajeAnterior,
    obligatorio = false, citaGuardada = evidenciaOferta,
}) => {
    const descripcion = tecnologia === 'Redis' ? 'Desarrollo de sistemas. Redis deseable. Más detalles en el aviso completo.'
        : `Desarrollo web con TypeScript. ${clausula ?? `Docker ${obligatorio ? 'obligatorio' : 'deseable'}`}. Consulte el aviso completo.`;
    const oferta = { ...ofertaBase, descripcion, descripcion_completitud: 'parcial', estado_evaluacion: estadoAnterior,
        razon_evaluacion: porcentajeAnterior === null ? null : 'Veredicto sintético previo.', porcentaje_match: porcentajeAnterior,
        fecha_evaluacion: porcentajeAnterior === null ? null : '2026-01-01T00:00:00Z', explicacion_evaluacion: null,
        evaluacion_error_mensaje: null };
    oferta.firma_criterios_evaluacion = porcentajeAnterior === null ? null : construirIdentidadEvaluacion(oferta, prefs).firma_criterios_evaluacion;
    let guardada = { ...oferta };
    ofertas.registrarErrorEvaluacion.mockImplementation(async (_id, aviso) => {
        guardada = { ...guardada, evaluacion_error_mensaje: aviso };
        return guardada;
    });
    ofertas.actualizarEvaluacion.mockImplementation(async (_id, estado, razon, porcentaje, error, _prioridad, firma, explicacion) => {
        guardada = { ...guardada, estado_evaluacion: estado, razon_evaluacion: razon, porcentaje_match: porcentaje,
            evaluacion_error_mensaje: error, firma_criterios_evaluacion: firma, explicacion_evaluacion: explicacion,
            fecha_evaluacion: '2026-01-02T00:00:00Z' };
        return guardada;
    });
    const requisito = { ...item(tecnologia, tipo), evidencia_oferta: evidenciaOferta, evidencia_perfil: evidenciaPerfil };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ ...respuesta(categoria, requisito), porcentaje }));

    const resumen = await servicio.evaluarOfertasPendientes([oferta], undefined, { idsPermitidos: new Set([oferta.id]) });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect({ resumen, estadoPersistido: guardada.estado_evaluacion, porcentajePersistido: guardada.porcentaje_match,
        escriturasCache: cache.guardarCache.mock.calls.length }).toMatchObject({
        estadoPersistido: obligatorio ? 'pendiente' : estadoAnterior, porcentajePersistido: obligatorio ? 85 : porcentajeAnterior,
        escriturasCache: Number(obligatorio), resumen: { procesadas: 1, evaluadas: Number(obligatorio), por_confirmar: Number(obligatorio),
        aprobadas: 0, rechazadas: 0, errores: 0, detalle: [{ id: oferta.id, estado: 'pendiente', error: false, codigo_error: null,
            situacion: obligatorio ? 'por_confirmar' : 'sin_evaluar', porcentaje_match: obligatorio ? 85 : null,
            razon: obligatorio ? 'Pendiente de confirmación: Docker; Información suficiente de la oferta. Afinidad técnica estimada: 85%.' : RAZON_AVISO }] } });
    if (obligatorio) {
        expect(ofertas.registrarErrorEvaluacion).not.toHaveBeenCalled();
        expect(guardada).toMatchObject({ estado_evaluacion: 'pendiente', porcentaje_match: 85, evaluacion_error_mensaje: null,
            firma_criterios_evaluacion: expect.any(String), explicacion_evaluacion: { por_confirmar: expect.arrayContaining([
                expect.objectContaining({ requisito: 'Docker', tipo: 'obligatorio', evidencia_oferta: citaGuardada, evidencia_perfil: '' }),
                expect.objectContaining({ requisito: 'Información suficiente de la oferta' }),
            ]), no_cumplidos: [], exclusiones: [] } });
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
        expect(cache.guardarCache).toHaveBeenCalledTimes(1);
        expect(cache.guardarCache.mock.calls[0][3]).toMatchObject({ pendiente: true, porcentaje: 85,
            firma_criterios_evaluacion: guardada.firma_criterios_evaluacion });
    } else if (porcentajeAnterior !== null) {
        expect(ofertas.registrarErrorEvaluacion.mock.calls).toEqual([[oferta.id, AVISO, descripcion]]);
        expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
        expect(guardada).toEqual({ ...oferta, evaluacion_error_mensaje: AVISO });
    } else {
        expect(ofertas.registrarErrorEvaluacion).not.toHaveBeenCalled();
        expect(guardada).toMatchObject({ estado_evaluacion: 'pendiente', razon_evaluacion: RAZON_AVISO,
            porcentaje_match: null, firma_criterios_evaluacion: null, evaluacion_error_mensaje: AVISO,
            explicacion_evaluacion: { exclusiones: [], por_confirmar: expect.arrayContaining([
                expect.objectContaining({ requisito: 'Información suficiente de la oferta' }),
            ]) } });
        const { no_cumplidos: noCumplidos, por_confirmar: dudas } = guardada.explicacion_evaluacion;
        if (cita === 'literal') {
            expect(noCumplidos).toEqual([]);
            expect(dudas).toEqual(expect.arrayContaining([
                expect.objectContaining({ requisito: tecnologia, tipo: 'deseable', evidencia_oferta: evidenciaOferta }),
            ]));
        } else if (cita === 'ausente') {
            for (const mencion of [...noCumplidos, ...dudas].filter(dato => dato.requisito === tecnologia)) {
                expect(mencion).toMatchObject({ tipo: 'deseable', evidencia_oferta: '', evidencia_perfil: evidenciaPerfil });
            }
        }
        expect(guardada.explicacion_evaluacion).not.toHaveProperty('hash_oferta');
    }
});

test.each([
    ['PostgreSQL', 'Se requiere PostgreSQL (no obligatorio, pero deseable)', 'Se requiere PostgreSQL', false],
    ['PostgreSQL', 'Se requiere PostgreSQL (es muy deseable)', 'Se requiere PostgreSQL', false],
    ['PostgreSQL', 'Se requiere PostgreSQL (Redis es muy deseable)', 'Se requiere PostgreSQL', true],
    ['Kubernetes', 'Se requiere Kubernetes (no obligatorio, pero deseable)', 'Se requiere Kubernetes', false],
    ['Kubernetes', 'Se requiere Kubernetes (es muy deseable)', 'Se requiere Kubernetes', false],
    ['Kubernetes', 'Se requiere Kubernetes (Terraform es muy deseable)', 'Se requiere Kubernetes', true],
    ['PostgreSQL', 'Se requiere PostgreSQL (recomendado, no obligatorio)', 'Se requiere PostgreSQL', false],
    ['PostgreSQL', 'Se requiere PostgreSQL (también Redis es muy deseable)', 'Se requiere PostgreSQL', true],
    ['Kubernetes', 'Se requiere Kubernetes (recomendado, no excluyente)', 'Se requiere Kubernetes', false],
    ['Kubernetes', 'Se requiere Kubernetes (también Terraform es muy deseable)', 'Se requiere Kubernetes', true],
    ['PostgreSQL', 'Se requiere PostgreSQL (Redis, no obligatorio)', 'Se requiere PostgreSQL', true],
    ['PostgreSQL', 'Se requiere PostgreSQL (aconsejable pero opcional)', 'Se requiere PostgreSQL', false],
    ['Kubernetes', 'Se requiere Kubernetes (Ansible, opcional)', 'Se requiere Kubernetes', true],
    ['Kubernetes', 'Se requiere Kubernetes (aconsejable, pero opcional)', 'Se requiere Kubernetes', false],
])('T6/S3: %s en inciso opcional o con sujeto ajeno (%s)', async (tecnologia, clausula, evidenciaOferta, obligatorio) => {
    const descripcion = `Desarrollo web con TypeScript. ${clausula}. Consulte el aviso completo.`;
    const oferta = { ...ofertaBase, descripcion, descripcion_completitud: 'parcial', estado_evaluacion: 'aprobada',
        razon_evaluacion: 'Veredicto sintético previo.', porcentaje_match: 91,
        fecha_evaluacion: '2026-01-01T00:00:00Z', explicacion_evaluacion: null, evaluacion_error_mensaje: null };
    oferta.firma_criterios_evaluacion = construirIdentidadEvaluacion(oferta, prefs).firma_criterios_evaluacion;
    let guardada = { ...oferta };
    ofertas.registrarErrorEvaluacion.mockImplementation(async (_id, aviso) => {
        guardada = { ...guardada, evaluacion_error_mensaje: aviso };
        return guardada;
    });
    ofertas.actualizarEvaluacion.mockImplementation(async (_id, estado, razon, porcentaje, error, _prioridad, firma, explicacion) => {
        guardada = { ...guardada, estado_evaluacion: estado, razon_evaluacion: razon, porcentaje_match: porcentaje,
            evaluacion_error_mensaje: error, firma_criterios_evaluacion: firma, explicacion_evaluacion: explicacion,
            fecha_evaluacion: '2026-01-02T00:00:00Z' };
        return guardada;
    });
    const requisito = { ...item(tecnologia, 'obligatorio'), evidencia_oferta: evidenciaOferta, evidencia_perfil: '' };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ ...respuesta('por_confirmar', requisito), porcentaje: 85 }));

    const resumen = await servicio.evaluarOfertasPendientes([oferta], undefined, { idsPermitidos: new Set([oferta.id]) });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(guardada.estado_evaluacion).toBe(obligatorio ? 'pendiente' : 'aprobada');
    expect(guardada.porcentaje_match).toBe(obligatorio ? 85 : 91);
    expect(cache.guardarCache).toHaveBeenCalledTimes(Number(obligatorio));
    expect(resumen).toMatchObject({ procesadas: 1, evaluadas: Number(obligatorio), por_confirmar: Number(obligatorio),
        aprobadas: 0, rechazadas: 0, errores: 0, detalle: [{ id: oferta.id, estado: 'pendiente', error: false,
            situacion: obligatorio ? 'por_confirmar' : 'sin_evaluar',
            porcentaje_match: obligatorio ? 85 : null,
            razon: obligatorio ? `Pendiente de confirmación: ${tecnologia}; Información suficiente de la oferta. Afinidad técnica estimada: 85%.` : RAZON_AVISO }] });
    if (obligatorio) {
        expect(ofertas.registrarErrorEvaluacion).not.toHaveBeenCalled();
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    } else {
        expect(ofertas.registrarErrorEvaluacion.mock.calls).toEqual([[oferta.id, AVISO, descripcion]]);
        expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
    }
});

test('T6/S3: no veto por Docker si la obligación admite Podman como alternativa', async () => {
    const oferta = { ...ofertaBase, descripcion: 'Desarrollo web con TypeScript. Se requiere Docker o Podman.', descripcion_completitud: 'parcial' };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, conocimientos_ausentes: ['Docker'] });
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ ...respuesta('exclusiones', {
        ...item('Docker'), evidencia_oferta: 'Se requiere Docker', evidencia_perfil: 'Docker',
    }), porcentaje: 85 }));

    await comprobarPendiente(oferta, 85, 'Docker');
    expect(cache.guardarCache).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache.mock.calls[0][3]).toMatchObject({ match: true, pendiente: true, porcentaje: 85,
        explicacion: { no_cumplidos: [], exclusiones: [], por_confirmar: [
            expect.objectContaining({ requisito: 'Docker', evidencia_oferta: '', evidencia_perfil: '' }),
            expect.objectContaining({ requisito: 'Información suficiente de la oferta' }),
        ] } });
});

test('T6/S3: una ausencia declarada conserva el deseable acreditado en el desglose ordinario', async () => {
    const oferta = { ...ofertaBase, descripcion: 'Desarrollo de aplicaciones con TypeScript. Docker deseable.', descripcion_completitud: 'parcial' };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, conocimientos_ausentes: ['Docker'] });
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ ...respuesta('no_cumplidos', {
        ...item('Docker', 'deseable'), evidencia_oferta: 'Docker deseable', evidencia_perfil: 'Docker',
    }), porcentaje: 85 }));

    await comprobarPendiente(oferta, 85, 'Información suficiente de la oferta');
    expect(cache.guardarCache).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache.mock.calls[0][3]).toMatchObject({ pendiente: true, porcentaje: 85, explicacion: {
        no_cumplidos: [expect.objectContaining({ requisito: 'Docker', tipo: 'deseable', evidencia_perfil: 'Docker' })], exclusiones: [],
    } });
});

test.each([
    ['Uso Docker', { perfil_profesional: 'Uso Docker.' }],
    ['Docker', { conocimientos_ausentes: ['Docker'] }],
])('T6/S3: una cita de perfil acreditada en por_confirmar conserva el desglose ordinario: %s', async (evidenciaPerfil, perfil) => {
    const oferta = { ...ofertaBase, descripcion: 'Desarrollo web con TypeScript. Docker deseable.', descripcion_completitud: 'parcial' };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, ...perfil });
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ ...respuesta('por_confirmar', {
        ...item('Docker', 'deseable'), evidencia_oferta: 'Docker deseable', evidencia_perfil: evidenciaPerfil,
    }), porcentaje: 85 }));

    await comprobarPendiente(oferta, 85, 'Información suficiente de la oferta');
    expect(cache.guardarCache).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache.mock.calls[0][3]).toMatchObject({ pendiente: true, porcentaje: 85, explicacion: {
        por_confirmar: expect.arrayContaining([expect.objectContaining({ requisito: 'Docker', tipo: 'deseable', evidencia_perfil: evidenciaPerfil })]),
        exclusiones: [],
    } });
});

test('la duda explícita canónica sobrevive al deduplicar una variante en minúsculas', async () => {
    const oferta = { ...ofertaBase, descripcion: 'Consultar el aviso para los requisitos de desarrollo web.' };
    const requisito = 'Información suficiente de la oferta';
    const datos = respuestaInsuficiente(91);
    datos.explicacion.por_confirmar = [
        { requisito: requisito.toLowerCase(), tipo: 'desconocido' },
        { requisito, tipo: 'desconocido' },
    ];
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    ofertas.actualizarEvaluacion.mockImplementation(async (id, estado, razon, score, error, _prioridad, firma, explicacion) => ({
        id, estado_evaluacion: estado, razon_evaluacion: razon, porcentaje_match: score, evaluacion_error_mensaje: error,
        firma_criterios_evaluacion: firma, explicacion_evaluacion: explicacion, fecha_evaluacion: '2026-01-01T00:00:00Z',
    }));

    const resumen = await comprobarPendiente(oferta, 91, requisito, { aviso: true });
    expect(resumen.por_confirmar).toBe(0);
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0][7];
    expect(guardada.por_confirmar).toEqual([expect.objectContaining({ requisito, tipo: 'desconocido' })]);
    expect(cache.guardarCache).not.toHaveBeenCalled();
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['sin cita, canónico primero', false, true],
    ['sin cita, canónico último', false, false],
    ['con cita opcional, canónico primero', true, true],
    ['con cita opcional, canónico último', true, false],
])('#158: preservo la duda canónica entre duplicados obligatorios (%s)', async (caso, citaOpcional, canonicoPrimero) => {
    const requisito = 'Información suficiente de la oferta';
    const cita = `${requisito} es opcional`;
    const oferta = { ...ofertaBase, descripcion: `${cita}. Desarrollo web con TypeScript.`, descripcion_completitud: 'completa' };
    const canonico = { requisito, tipo: 'obligatorio' };
    const duplicado = { requisito: requisito.toLowerCase(), tipo: 'obligatorio', evidencia_oferta: citaOpcional ? cita : '' };
    const datos = respuestaInsuficiente(91);
    datos.explicacion.por_confirmar = canonicoPrimero ? [canonico, duplicado] : [duplicado, canonico];
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    ofertas.actualizarEvaluacion.mockImplementation(async (id, estado, razon, score, error, _prioridad, firma, explicacion) => ({
        id, estado_evaluacion: estado, razon_evaluacion: razon, porcentaje_match: score, evaluacion_error_mensaje: error,
        firma_criterios_evaluacion: firma, explicacion_evaluacion: explicacion, fecha_evaluacion: '2026-01-01T00:00:00Z',
    }));

    const resumen = await comprobarPendiente(oferta, 91, requisito, { aviso: true });
    expect(resumen).toMatchObject({ por_confirmar: 0, aprobadas: 0, rechazadas: 0, errores: 0, bajo_umbral: 0 });
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0][7];
    expect(guardada.por_confirmar).toEqual([expect.objectContaining(canonico)]);
    expect(cache.guardarCache).not.toHaveBeenCalled();
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['cita opcional, canónico primero', true, true],
    ['cita opcional, canónico último', true, false],
    ['sin cita, canónico primero', false, true],
    ['sin cita, canónico último', false, false],
    ['cita opcional y un homónimo reatribuido', true, true, true],
])('#158: un ítem sin procedencia no reemplaza la duda explícita (%s)', async (caso, citaOpcional, canonicoPrimero, reatribuido = false) => {
    const requisito = 'Información suficiente de la oferta';
    const cita = `${requisito} es opcional`;
    const oferta = { ...ofertaBase, descripcion: `${cita}. Desarrollo web con TypeScript.`, descripcion_completitud: 'completa' };
    const canonico = { requisito, tipo: 'obligatorio', evidencia_oferta: citaOpcional ? cita : '' };
    const invalido = { requisito, tipo: { valor: 'deseable' } };
    const datos = respuestaInsuficiente(91);
    datos.explicacion.por_confirmar = reatribuido ? [canonico] : canonicoPrimero ? [canonico, invalido] : [invalido, canonico];
    if (reatribuido) datos.explicacion.no_cumplidos = [{ requisito, tipo: 'obligatorio' }];
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));

    if (citaOpcional) {
        ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
        const resumen = await servicio.evaluarOfertasPendientes();
        expect(resumen).toMatchObject({ procesadas: 1, evaluadas: 0, errores: 1, aprobadas: 0, rechazadas: 0, por_confirmar: 0 });
        expect(resumen.detalle).toEqual([{ id: oferta.id, titulo: oferta.titulo, estado: 'pendiente', razon: expect.stringContaining('No se pudo validar la respuesta de DeepSeek'), error: true }]);
        expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 7)).toEqual(['pendiente', resumen.detalle[0].razon, null, resumen.detalle[0].razon, null, null]);
        expect(cache.guardarCache).not.toHaveBeenCalled();
    } else {
        await comprobarPendiente(oferta, 91, requisito, { aviso: true });
        const guardada = ofertas.actualizarEvaluacion.mock.calls[0][7];
        expect(guardada.por_confirmar).toEqual([expect.objectContaining(canonico)]);
        expect(Object.getOwnPropertySymbols(guardada)).toEqual([]);
        expect(Object.getOwnPropertySymbols(guardada.por_confirmar[0])).toEqual([]);
        // Una entrada previa sin procedencia conserva el tratamiento histórico.
        cache.buscarCache.mockResolvedValue({ ...datos, pendiente: true, explicacion: JSON.parse(JSON.stringify(guardada)) });
        await comprobarPendiente(oferta, 91, requisito);
        expect(explicacionSinHuella(ofertas.actualizarEvaluacion.mock.calls.at(-1)[7])).toEqual(guardada);
        expect(cache.guardarCache).not.toHaveBeenCalled();
    }
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['obligatorio', 'una cláusula', ''],
    ['desconocido', 'una cláusula', ''],
    ['obligatorio', 'varias cláusulas', '. Desarrollo web con TypeScript.'],
    ['desconocido', 'varias cláusulas', '. Desarrollo web con TypeScript.'],
    ['desconocido', 'varias cláusulas con bordes parciales', '. Desarrollo web', 'En este aviso, '],
    ['obligatorio', 'una cláusula bajo encabezado deseable', '', '', true],
    ['desconocido', 'una cláusula bajo encabezado deseable', '', '', true],
    ['desconocido', 'varias cláusulas bajo encabezado deseable', '\n\nResponsabilidades:\n- Desarrollo web', '', true],
    ['obligatorio', 'sólo el rótulo', '', '', false, true],
    ['desconocido', 'sólo el rótulo', '', '', false, true],
])('#158: un marcador %s con cita opcional de %s no sostiene la excepción', async (tipo, _alcance, restoCita, prefijo = '', encabezado = false, soloRotulo = false) => {
    const requisito = 'Información suficiente de la oferta';
    const cita = `${requisito}${encabezado || soloRotulo ? '' : ' es opcional'}${restoCita}`;
    const descripcion = encabezado ? `Deseables:\n- ${requisito}\n\nResponsabilidades:\n- Desarrollo web con TypeScript.`
        : `${prefijo}${requisito} es opcional. Desarrollo web con TypeScript.`;
    const oferta = { ...ofertaBase, descripcion, descripcion_completitud: 'completa' };
    const datos = respuestaInsuficiente(91);
    datos.explicacion.por_confirmar = [{ requisito, tipo, evidencia_oferta: cita }];
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);

    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toMatchObject({ procesadas: 1, evaluadas: 0, errores: 1, aprobadas: 0, rechazadas: 0, por_confirmar: 0 });
    expect(resumen.detalle).toEqual([{ id: oferta.id, titulo: oferta.titulo, estado: 'pendiente', razon: expect.stringContaining('No se pudo validar la respuesta de DeepSeek'), error: true }]);
    const razon = resumen.detalle[0].razon;
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 7)).toEqual(['pendiente', razon, null, razon, null, null]);
    expect(cache.guardarCache).not.toHaveBeenCalled();
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['una cláusula', 'es obligatoria', '', '. Desarrollo web con TypeScript.'],
    ['varias cláusulas', 'es obligatoria. TypeScript es opcional.', '', ''],
    ['varias cláusulas con opcionalidad ajena fuera de la cita', 'se verifica en entrevista. Desarrollo web', 'TypeScript es opcional, ', ' con TypeScript.'],
    ['varias cláusulas con opcionalidad ajena dentro de la cita', 'se verifica en entrevista, TypeScript es opcional. Desarrollo web', '', ' con TypeScript.'],
])('#158: el marcador desconocido conserva una cita literal no opcional de %s', async (_alcance, predicado, antes, despues) => {
    const requisito = 'Información suficiente de la oferta';
    const cita = `${requisito} ${predicado}`;
    const oferta = { ...ofertaBase, descripcion: `${antes}${cita}${despues}`, descripcion_completitud: 'completa' };
    const canonico = { requisito, tipo: 'desconocido', evidencia_oferta: cita };
    const datos = respuestaInsuficiente(86);
    datos.explicacion.por_confirmar = [canonico];
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));

    await comprobarPendiente(oferta, 86, requisito, { aviso: true });
    const guardada = ofertas.actualizarEvaluacion.mock.calls.at(-1)[7];
    expect(guardada.por_confirmar).toEqual([expect.objectContaining(canonico)]);
    cache.buscarCache.mockResolvedValue({ ...datos, pendiente: true, explicacion: JSON.parse(JSON.stringify(guardada)) });
    await comprobarPendiente(oferta, 86, requisito);
    expect(explicacionSinHuella(ofertas.actualizarEvaluacion.mock.calls.at(-1)[7])).toEqual(guardada);
    expect(cache.guardarCache).not.toHaveBeenCalled();
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test('la insuficiencia explícita con afinidad alta no anula un requisito obligatorio incompatible', async () => {
    const requisito = { ...item('Matrícula profesional'), evidencia_perfil: 'No cuento con matrícula profesional.' };
    const datos = respuestaInsuficiente(91);
    datos.explicacion.no_cumplidos = [requisito];
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, limitaciones_explicitas: requisito.evidencia_perfil });
    ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...ofertaBase, descripcion: 'Matrícula profesional obligatoria.' }]);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));

    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toEqual(expect.objectContaining({ evaluadas: 1, procesadas: 1, rechazadas: 1, aprobadas: 0, errores: 0, por_confirmar: 0 }));
    expect(resumen.detalle).toEqual([{ id: ofertaBase.id, titulo: ofertaBase.titulo, estado: 'rechazada', razon: expect.stringContaining('Incompatibilidad confirmada'), error: false }]);
    expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 7)).toEqual(['rechazada', resumen.detalle[0].razon, 91, null, null, expect.any(String)]);
    expect(ofertas.actualizarEvaluacion.mock.calls[0][7].exclusiones).toEqual([expect.objectContaining({ requisito: requisito.requisito })]);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['sin marcador', [], 91],
    ['con marcador deseable', [item('Información suficiente de la oferta', 'deseable')], 91],
    ['con tipo de marcador malformado', [item('Información suficiente de la oferta', { valor: 'deseable' })], 91],
    ['con score inválido', [item('Información suficiente de la oferta')], 101],
])('una respuesta incoherente %s sigue siendo error técnico', async (caso, dudas, porcentaje) => {
    const datos = respuestaInsuficiente(porcentaje);
    datos.explicacion.por_confirmar = dudas;
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));

    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toEqual(expect.objectContaining({ evaluadas: 0, procesadas: 1, rechazadas: 0, aprobadas: 0, errores: 1, por_confirmar: 0 }));
    expect(resumen.detalle).toEqual([{ id: ofertaBase.id, titulo: ofertaBase.titulo, estado: 'pendiente', razon: expect.stringContaining('Inconsistencia detectada'), error: true }]);
    expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 7)).toEqual(['pendiente', resumen.detalle[0].razon, null, resumen.detalle[0].razon, null, null]);
    expect(cache.guardarCache).not.toHaveBeenCalled();
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each(CASOS_V3_INSUFICIENTES)('%s: API individual conserva afinidad falsa y score, pero difiere elegibilidad', async (caso, oferta, porcentaje) => {
    const datos = respuestaInsuficiente(porcentaje);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    const comprobar = async opciones => {
        const resultado = await servicio.evaluarOferta(oferta, undefined, undefined, prefs, opciones);
        expect(resultado).toEqual(expect.objectContaining({ match: false, pendiente: true, porcentaje, prioridad_ia: null, desglose_disponible: true,
            razon: `Pendiente de confirmación: Información suficiente de la oferta. Afinidad técnica estimada: ${porcentaje}%.` }));
        expect(resultado.error || resultado.inconsistente || resultado.invalido).toBeFalsy();
        expect(resultado.explicacion).toEqual({ cumplidos: [], no_cumplidos: [], exclusiones: [], por_confirmar: [expect.objectContaining({ requisito: 'Información suficiente de la oferta', tipo: 'obligatorio' })] });
        return resultado;
    };
    const resultado = await comprobar();
    expect(resultado).toMatchObject({ aviso_insuficiente: true, firma_criterios_evaluacion: null });
    expect(cache.guardarCache).not.toHaveBeenCalled();
    for (const flag of [undefined, true]) {
        const almacenada = { ...datos, ...(flag ? { pendiente: true } : {}) };
        const original = structuredClone(almacenada);
        cache.buscarCache.mockResolvedValue(almacenada);
        await comprobar();
        expect(almacenada).toEqual(original);
    }
    expect(await comprobar({ forzar: true })).toMatchObject({ aviso_insuficiente: true, firma_criterios_evaluacion: null });
    expect(cache.buscarCache).toHaveBeenCalledTimes(3);
    expect(cache.guardarCache).not.toHaveBeenCalled();
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);
    expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
});

test.each(CASOS_V3_INSUFICIENTES)('%s: worker, caché, forzado, selección y reintento no cuentan rechazo', async (caso, oferta, porcentaje) => {
    const datos = respuestaInsuficiente(porcentaje);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    await comprobarPendiente(oferta, porcentaje, 'Información suficiente de la oferta', { aviso: true });
    expect(cache.guardarCache).not.toHaveBeenCalled();
    for (const flag of [undefined, true]) {
        const almacenada = { ...datos, ...(flag ? { pendiente: true } : {}) };
        const original = structuredClone(almacenada);
        cache.buscarCache.mockResolvedValue(almacenada);
        await comprobarPendiente(oferta, porcentaje, 'Información suficiente de la oferta');
        expect(almacenada).toEqual(original);
    }
    for (const errorPrevio of [null, 'TIMEOUT previo']) {
        await servicio.evaluarOfertasPendientes([{ ...oferta, estado_evaluacion: errorPrevio ? 'pendiente' : 'aprobada', evaluacion_error_mensaje: errorPrevio }]);
        expect(ofertas.actualizarEvaluacion.mock.calls.at(-1).slice(1, 7)).toEqual(['pendiente', RAZON_AVISO, null, AVISO, null, null]);
        expect(servicio.obtenerProgresoEvaluacion()).toEqual(expect.objectContaining({ evaluadas: 0, procesadas: 1, aprobadas: 0, rechazadas: 0, errores: 0, pendientes: 1, estado: 'completado', mensaje_error: null }));
    }
    await comprobarPendiente({ ...oferta, evaluacion_error_mensaje: 'REEVALUACION_SOLICITADA' }, porcentaje, 'Información suficiente de la oferta', { aviso: true });
    const escriturasAviso = ofertas.actualizarEvaluacion.mock.calls.filter(llamada => llamada[4] === AVISO);
    expect(escriturasAviso).toHaveLength(4);
    for (const llamada of escriturasAviso) {
        expect(llamada.slice(1, 7)).toEqual(['pendiente', RAZON_AVISO, null, AVISO, null, null]);
        expect(llamada[7]).toEqual({ cumplidos: [], no_cumplidos: [], exclusiones: [], por_confirmar: [expect.objectContaining({ requisito: 'Información suficiente de la oferta', tipo: 'obligatorio' })] });
    }
    expect(cache.buscarCache).toHaveBeenCalledTimes(3);
    expect(cache.guardarCache).not.toHaveBeenCalled();
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(4);
});

test.each([
    ['técnico ausente confirmado', 'Rust obligatorio.', { conocimientos_ausentes: ['Rust'] }, 'no_cumplidos', { ...item('Rust'), evidencia_perfil: 'Rust' }, 'rechazada'],
    ['matrícula incompatible', 'Matrícula profesional obligatoria.', { limitaciones_explicitas: 'No cuento con matrícula profesional.' }, 'exclusiones', { ...item('Matrícula profesional'), evidencia_perfil: 'No cuento con matrícula profesional.' }, 'rechazada'],
    ['no cumplido sin prueba', 'Rust obligatorio.', {}, 'no_cumplidos', item('Rust'), 'pendiente'],
    ['exclusión sin prueba', 'Rust obligatorio.', {}, 'exclusiones', item('Rust'), 'pendiente'],
    ['cita ajena al aviso', 'Consultar aviso completo.', { conocimientos_ausentes: ['Rust'] }, 'exclusiones', { ...item('Rust'), evidencia_perfil: 'Rust' }, 'pendiente'],
    ['ausencia sólo deseable', 'Rust deseable.', { conocimientos_ausentes: ['Rust'] }, 'exclusiones', { ...item('Rust', 'deseable'), evidencia_perfil: 'Rust' }, 'pendiente'],
    ['inglés deseable mal rotulado', 'Inglés deseable.', { conocimientos_ausentes: ['Inglés'] }, 'exclusiones', { ...item('Inglés'), evidencia_perfil: 'Inglés' }, 'pendiente'],
])('V3 información pendiente con %s mantiene evidencia honesta', async (caso, descripcion, perfil, categoria, requisito, estado) => {
    const datos = respuestaInsuficiente(25);
    datos.explicacion[categoria] = [requisito];
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, ...perfil });
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...ofertaBase, descripcion }]);
    const resumen = await servicio.evaluarOfertasPendientes();
    const rechazo = estado === 'rechazada';
    expect(resumen).toEqual(expect.objectContaining({ evaluadas: Number(rechazo), procesadas: 1, aprobadas: 0,
        rechazadas: Number(rechazo), errores: 0, pendientes: Number(!rechazo), estado: 'completado', mensaje_error: null }));
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
    expect(guardada.slice(1, 7)).toEqual(rechazo
        ? [estado, expect.stringContaining('Incompatibilidad confirmada'), 25, null, null, expect.any(String)]
        : [estado, RAZON_AVISO, null, AVISO, null, null]);
    expect(guardada[7].exclusiones).toEqual(estado === 'rechazada' ? [expect.objectContaining({ requisito: requisito.requisito })] : []);
    expect(guardada[7].por_confirmar).toEqual(expect.arrayContaining([expect.objectContaining({ requisito: 'Información suficiente de la oferta' })]));
    if (rechazo) expect(cache.guardarCache.mock.calls[0][3]).toEqual(expect.objectContaining({ match: false, pendiente: false,
        porcentaje: 25, explicacion: explicacionSinHuella(guardada[7]) }));
    else expect(cache.guardarCache).not.toHaveBeenCalled();
    for (const flag of [undefined, true]) {
        const almacenada = { ...datos, ...(flag ? { pendiente: true } : {}) };
        const original = structuredClone(almacenada);
        cache.buscarCache.mockResolvedValue(almacenada);
        const repetido = await servicio.evaluarOfertasPendientes();
        expect(repetido.rechazadas).toBe(estado === 'rechazada' ? 1 : 0);
        expect(repetido.errores).toBe(0);
        const persistida = ofertas.actualizarEvaluacion.mock.calls.at(-1);
        if (rechazo) expect(persistida).toEqual(guardada);
        else {
            expect(persistida.slice(1, 7)).toEqual(['pendiente', expect.stringContaining('Pendiente de confirmación'), 25, null, null, expect.any(String)]);
            expect(explicacionSinHuella(persistida[7])).toEqual(guardada[7]);
        }
        expect(almacenada).toEqual(original);
    }
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache).toHaveBeenCalledTimes(Number(rechazo));
    expect(console.error).not.toHaveBeenCalled();
});

test('V3 no generalizo pendientes a match falso sin marcador explícito', async () => {
    ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...ofertaBase, descripcion: 'TypeScript.', descripcion_completitud: 'parcial' }]);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: false, porcentaje: 25, razon: 'Afinidad técnica insuficiente.' }));
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toEqual(expect.objectContaining({ rechazadas: 1, aprobadas: 0, errores: 0 }));
    expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 5)).toEqual(['rechazada', 'Afinidad técnica insuficiente.', 25, null]);
});

test.each(['cumplidos', 'no_cumplidos', 'exclusiones'])('auditoría B1: obligación no acreditada en %s nunca aprueba', async categoria => {
    const requisito = item('Licenciatura obligatoria');
    const oferta = { ...ofertaBase, descripcion: 'TypeScript. Licenciatura obligatoria.' };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta(categoria, requisito)));
    await comprobarPendiente(oferta, 91, requisito.requisito);
    const explicacion = ofertas.actualizarEvaluacion.mock.calls[0][7];
    expect(explicacion.cumplidos).toEqual([]);
    expect(explicacion.no_cumplidos).toEqual([]);
    expect(ofertas.actualizarEvaluacion.mock.calls[0][2]).toBe('Pendiente de confirmación: Licenciatura obligatoria. Afinidad técnica estimada: 91%.');
    expect(explicacion.por_confirmar).toEqual([expect.objectContaining({ requisito: requisito.requisito, evidencia_perfil: '', explicacion: expect.stringContaining('Necesito confirmar') })]);
    expect(cache.guardarCache.mock.calls[0][3]).toEqual(expect.objectContaining({ pendiente: true, porcentaje: 91, explicacion: explicacionSinHuella(explicacion) }));
    const anteriorSinFlag = respuesta(categoria, requisito);
    const original = structuredClone(anteriorSinFlag);
    cache.buscarCache.mockResolvedValue(anteriorSinFlag);
    await comprobarPendiente(oferta, 91, requisito.requisito);
    expect(anteriorSinFlag).toEqual(original);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(cache.buscarCache).toHaveBeenCalledTimes(2);
    expect(cache.guardarCache).toHaveBeenCalledTimes(1);
});

test.each(['cumplidos', 'no_cumplidos', 'exclusiones'].flatMap(categoria => [
    ['perfil inventado', 'Licenciatura en Sistemas confirmada.', 'Licenciatura en Sistemas'],
    ['perfil ajeno', 'Desarrollo web con TypeScript.', 'Licenciatura en Sistemas'],
    ['equivalencia no confirmada', 'Formación técnica en programación.', 'Licenciatura en Sistemas'],
    ['oferta ajena', 'Desarrollo web con TypeScript.', 'Docker obligatorio'],
].map(([caso, evidencia_perfil, requisito]) => [categoria, caso, evidencia_perfil, requisito])))('%s con %s queda por confirmar, no acredita ni inventa rechazo', async (categoria, caso, evidencia_perfil, requisito) => {
    const oferta = { ...ofertaBase, descripcion: 'Licenciatura en Sistemas obligatoria. TypeScript deseable.' };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta(categoria, { ...item(requisito), evidencia_perfil })));
    await comprobarPendiente(oferta, 91, requisito);
    const explicacion = ofertas.actualizarEvaluacion.mock.calls[0][7];
    expect(explicacion.cumplidos).toEqual([]);
    expect(explicacion.no_cumplidos).toEqual([]);
    expect(cache.guardarCache.mock.calls[0][3].explicacion).toEqual(explicacionSinHuella(explicacion));
});

test.each(['cumplidos', 'no_cumplidos', 'exclusiones'])('corrijo obligación mal rotulada en %s si el aviso sólo la declara deseable', async categoria => {
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta(categoria, { ...item('Docker'), evidencia_perfil: 'Docker inventado.' })));
    ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...ofertaBase, descripcion: 'TypeScript.\nDeseables:\n- Docker' }]);
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toEqual(expect.objectContaining({ aprobadas: 1, rechazadas: 0, errores: 0, evaluadas: 1, procesadas: 1, pendientes: 0 }));
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
    expect(guardada.slice(1, 5)).toEqual(['aprobada', 'Afinidad técnica con TypeScript.', 91, null]);
    expect(guardada[7].cumplidos).toEqual([]);
    expect(guardada[7].no_cumplidos).toEqual([]);
    expect(guardada[7].exclusiones).toEqual([]);
    expect(guardada[7].por_confirmar).toEqual([expect.objectContaining({ requisito: 'Docker', tipo: 'deseable', evidencia_perfil: '' })]);
    expect(cache.guardarCache.mock.calls[0][3].explicacion).toEqual(guardada[7]);
});

test.each(['cumplidos', 'no_cumplidos', 'exclusiones'])('%s con incompatibilidad acreditada rechaza sin alterar afinidad', async categoria => {
    const requisito = { ...item('Matrícula profesional'), evidencia_perfil: 'No cuento con matrícula profesional.', explicacion: 'El proveedor informa una categoría contradictoria.' };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, limitaciones_explicitas: requisito.evidencia_perfil });
    ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...ofertaBase, descripcion: 'TypeScript. Matrícula profesional obligatoria.' }]);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta(categoria, requisito)));
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toEqual(expect.objectContaining({ aprobadas: 0, rechazadas: 1, errores: 0, evaluadas: 1, procesadas: 1, pendientes: 0, porcentaje: 100, estado: 'completado', mensaje_error: null }));
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
    expect(guardada.slice(1, 7)).toEqual(['rechazada', 'Incompatibilidad confirmada: Matrícula profesional. Afinidad técnica estimada: 91%.', 91, null, null, expect.any(String)]);
    expect(guardada[7].cumplidos).toEqual([]);
    expect(guardada[7].por_confirmar).toEqual([]);
    expect(guardada[7].exclusiones).toEqual([expect.objectContaining({ requisito: requisito.requisito, evidencia_perfil: requisito.evidencia_perfil })]);
    expect(guardada[7].no_cumplidos).toEqual(guardada[7].exclusiones);
    expect(cache.guardarCache.mock.calls[0][3]).toEqual(expect.objectContaining({ match: false, pendiente: false, porcentaje: 91, explicacion: guardada[7] }));
    expect(lotes.actualizarProgreso).toHaveBeenLastCalledWith(80, expect.objectContaining({ evaluadas: 1, rechazadas: 1, aprobadas: 0, errores: 0 }));
    expect(console.error).not.toHaveBeenCalled();
    const anteriorSinFlag = respuesta(categoria, requisito);
    const original = structuredClone(anteriorSinFlag);
    cache.buscarCache.mockResolvedValue(anteriorSinFlag);
    await servicio.evaluarOfertasPendientes();
    expect(anteriorSinFlag).toEqual(original);
    expect(ofertas.actualizarEvaluacion.mock.calls[1].slice(1, 5)).toEqual(guardada.slice(1, 5));
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache).toHaveBeenCalledTimes(1);
});

test.each([
    ['no_cumplidos', { limitaciones_explicitas: 'No cuento con matrícula profesional.' }, 'No cuento con matrícula profesional.'],
    ['exclusiones', { usar_prompt_personalizado: true, prompt_personalizado: 'Licenciatura en Sistemas: confirmado.' }, 'Licenciatura en Sistemas: confirmado.'],
])('%s no convierte negación ambigua, ausencia ajena ni prompt en prueba', async (categoria, datos, evidencia_perfil) => {
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, ...datos });
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta(categoria, { ...item('Licenciatura en Sistemas'), evidencia_perfil })));
    await comprobarPendiente({ ...ofertaBase, descripcion: 'TypeScript. Licenciatura en Sistemas obligatoria.' }, 91, 'Licenciatura en Sistemas');
    const explicacion = ofertas.actualizarEvaluacion.mock.calls[0][7];
    expect(explicacion.cumplidos).toEqual([]);
    expect(explicacion.no_cumplidos).toEqual([]);
});

test('no conservo un falso cumplido duplicado junto a la obligación pendiente', async () => {
    const datos = respuesta('cumplidos', { ...item('TypeScript'), evidencia_perfil: 'Desarrollo web con TypeScript.' });
    datos.explicacion.por_confirmar = [item('TypeScript')];
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    await comprobarPendiente({ ...ofertaBase, descripcion: 'TypeScript obligatorio.' }, 91, 'TypeScript');
    expect(ofertas.actualizarEvaluacion.mock.calls[0][7].cumplidos).toEqual([]);
    expect(ofertas.actualizarEvaluacion.mock.calls[0][7].por_confirmar).toHaveLength(1);
});

test.each([
    ['B2 aspiración', 'Aspiro a obtener Licenciatura en Sistemas.', null, null, 'pendiente'],
    ['B2 formación incompleta', 'Licenciatura en Sistemas pendiente de finalizar.', null, null, 'pendiente'],
    ['B2 ausencia literal', 'Carezco de Licenciatura en Sistemas.', null, null, 'rechazada'],
    ['B2 prefijo contextual inventado', 'Deseables:\n- Licenciatura en Sistemas', 'deseable Licenciatura en Sistemas', null, 'pendiente'],
    ['B3 deseable ajeno', '', '', 'Licenciatura en Sistemas obligatoria y Docker deseable.', 'pendiente'],
    ['B4 años canónicos', '', '1 año de experiencia', 'TypeScript. Requisito obligatorio: 1 año de experiencia.', 'aprobada'],
    ['B4 ausencia en perfil', 'No cuento con Licenciatura en Sistemas.', null, null, 'rechazada'],
    ...CASOS_V2_INCIERTOS.map(([caso, requisito, descripcion, perfil, evidencia]) => [caso, perfil, evidencia ?? null, descripcion, 'pendiente']),
    ['V2 contexto futuro misma línea', 'Cuando me gradúe podré decir: «Obtuve la Licenciatura en Sistemas».', 'Obtuve la Licenciatura en Sistemas', 'Licenciatura en Sistemas es obligatorio.', 'pendiente'],
    ['V2 contexto negativo misma línea', 'Todavía no puedo afirmar lo siguiente: «Obtuve la Licenciatura en Sistemas».', 'Obtuve la Licenciatura en Sistemas', 'Licenciatura en Sistemas es obligatorio.', 'pendiente'],
    ['V2 título obtenido', 'Obtuve la Licenciatura en Sistemas.', null, 'Licenciatura en Sistemas obligatoria', 'aprobada'],
    ['V2 título completado', 'Completé la Licenciatura en Sistemas.', null, 'Licenciatura en Sistemas obligatoria', 'aprobada'],
    ['V2 residencia actual', 'Resido actualmente en provincia Delta.', null, 'Residir en provincia Delta es obligatorio', 'aprobada'],
    ['V2 título sólo mencionado', 'Licenciatura en Sistemas.', null, 'Licenciatura en Sistemas obligatoria', 'pendiente'],
    ['V2 título no obtenido todavía', 'Todavía no me gradué de la Licenciatura en Sistemas.', null, 'Licenciatura en Sistemas obligatoria', 'pendiente'],
])('%s: proveedor, caché sin flag y selección mantienen evidencia honesta', async (caso, perfil, evidencia, descripcion, estado) => {
    const requisito = caso === 'B4 años canónicos' ? '1 año de experiencia' : caso.startsWith('V2 residencia') ? 'Residir en provincia Delta' : 'Licenciatura en Sistemas';
    const oferta = { ...ofertaBase, descripcion: descripcion || 'TypeScript. Licenciatura en Sistemas obligatoria.' };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, perfil_profesional: perfil, ...(caso === 'B4 años canónicos' ? { anios_experiencia_reales: 1 } : {}) });
    const datos = respuesta('cumplidos', { ...item(requisito), evidencia_perfil: evidencia ?? perfil });
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    const comprobar = async seleccion => {
        ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
        const resumen = await servicio.evaluarOfertasPendientes(seleccion);
        expect(resumen).toEqual(expect.objectContaining({ total: 1, evaluadas: 1, procesadas: 1, pendientes: 0, errores: 0, aprobadas: estado === 'aprobada' ? 1 : 0, rechazadas: estado === 'rechazada' ? 1 : 0, porcentaje: 100, estado: 'completado', mensaje_error: null }));
        const guardada = ofertas.actualizarEvaluacion.mock.calls.at(-1);
        const razon = estado === 'aprobada' ? datos.razon : `${estado === 'pendiente' ? 'Pendiente de confirmación' : 'Incompatibilidad confirmada'}: ${requisito}. Afinidad técnica estimada: 91%.`;
        const prioridad = estado === 'aprobada' ? { detectada: false, puntaje: 0, categorias: [], evidencias: [], version: 'prioridad-ia-v1' } : null;
        expect(guardada).toEqual([oferta.id, estado, razon, 91, null, prioridad, expect.any(String), expect.any(Object), oferta.descripcion]);
        expect(guardada[7][estado === 'aprobada' ? 'cumplidos' : estado === 'pendiente' ? 'por_confirmar' : 'exclusiones']).toEqual([expect.objectContaining({ requisito })]);
        if (estado !== 'aprobada') expect(guardada[7].cumplidos).toEqual([]);
        if (estado !== 'rechazada') expect(guardada[7].exclusiones).toEqual([]);
        expect(lotes.actualizarProgreso).toHaveBeenLastCalledWith(80, expect.objectContaining({ evaluadas: 1, procesadas: 1, errores: 0, aprobadas: resumen.aprobadas, rechazadas: resumen.rechazadas }));
        expect(lotes.finalizarLote).toHaveBeenLastCalledWith(80, 'completado');
        return guardada[7];
    };
    const explicacion = await comprobar();
    const { hash_oferta, ...explicacionPublica } = explicacion;
    if (estado === 'pendiente') expect(hash_oferta).toEqual(expect.any(String));
    expect(cache.guardarCache.mock.calls[0][3]).toEqual(expect.objectContaining({ porcentaje: 91, explicacion: explicacionPublica }));
    datos.prioridad_ia = cache.guardarCache.mock.calls[0][3].prioridad_ia;
    const original = structuredClone(datos);
    cache.buscarCache.mockResolvedValue(datos);
    await comprobar();
    expect(datos).toEqual(original);
    const contexto = caso.startsWith('V2 contexto');
    if (contexto) await comprobar([{ ...oferta, estado_evaluacion: 'aprobada' }]);
    await comprobar([{ ...oferta, estado_evaluacion: 'pendiente', evaluacion_error_mensaje: 'TIMEOUT anterior' }]);
    expect(cache.buscarCache).toHaveBeenCalledTimes(2);
    expect(cache.guardarCache).toHaveBeenCalledTimes(contexto ? 3 : 2);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(contexto ? 3 : 2);
    expect(console.error).not.toHaveBeenCalled();
});

test.each([undefined, null, 0])('años ausentes o insuficientes (%s) no se inventan desde proyectos', async anios => {
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, anios_experiencia_reales: anios, perfil_profesional: 'Proyecto práctico de TypeScript.' });
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta('cumplidos', { ...item('1 año de experiencia'), evidencia_perfil: '1 año de experiencia' })));
    await comprobarPendiente({ ...ofertaBase, descripcion: 'TypeScript. Requisito obligatorio: 1 año de experiencia.' }, 91, '1 año de experiencia');
});

test('un hit conserva la decisión pendiente sin mutar ni repetir proveedor', async () => {
    const almacenada = respuesta();
    const original = structuredClone(almacenada);
    cache.buscarCache.mockResolvedValue(almacenada);
    await comprobarPendiente(ofertaBase, 91, 'Residencia en la provincia del puesto');
    expect(almacenada).toEqual(original);
    expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test.each([undefined, null, '', '   \n'])('sin descripción (%j): no invento score ni consumo proveedor en ejecuciones repetidas', async descripcion => {
    const oferta = { ...ofertaBase, descripcion };
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
    for (let pasada = 0; pasada < 2; pasada++) {
        const resumen = await servicio.evaluarOfertasPendientes();
        expect(resumen).toMatchObject({ total: 1, procesadas: 1, pendientes: 1, evaluadas: 0, por_confirmar: 0,
            porcentaje: 100, estado: 'completado', errores: 0, mensaje_error: null,
            detalle: [{ id: oferta.id, titulo: oferta.titulo, estado: 'pendiente', razon: 'Sin evaluar: falta la descripción de la oferta.', error: false }] });
    }
    expect(ofertas.actualizarEvaluacion).toHaveBeenLastCalledWith(oferta.id, 'pendiente', 'Sin evaluar: falta la descripción de la oferta.',
        null, AVISO, null, null, null, descripcion);
    expect(lotes.finalizarLote).toHaveBeenLastCalledWith(80, 'completado');
    expect(console.error).not.toHaveBeenCalled();
    expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
    expect(cache.buscarCache).not.toHaveBeenCalled();
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test('extracto fragmentario sin evidencia de cumplimiento no aprueba por título', async () => {
    const oferta = { ...ofertaBase, descripcion: 'Más información en el aviso completo.', descripcion_completitud: 'parcial', origen_descripcion: 'tarjeta' };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 95, razon: 'El título menciona TypeScript.' }));
    await comprobarPendiente(oferta, 95, 'Información suficiente de la oferta', { aviso: true });
    expect(cache.guardarCache).not.toHaveBeenCalled();
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each(['por_confirmar', 'no_cumplidos', 'exclusiones'])('un deseable en %s no bloquea ni rechaza', async categoria => {
    ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...ofertaBase, descripcion: 'Desarrollo con TypeScript. Docker deseable.' }]);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta(categoria, item('Docker deseable', 'deseable'))));
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toEqual(expect.objectContaining({ aprobadas: 1, rechazadas: 0, errores: 0, pendientes: 0 }));
    expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 5)).toEqual(['aprobada', 'Afinidad técnica con TypeScript.', 91, null]);
});

test.each([
    'Puesto junior',
    'Nivel Junior deseable',
    'Para otra vacante, el nivel Junior es obligatorio',
    'Nivel Junior o Semi Senior, según el proyecto',
])('#131: un parcial con sólo evidencia de nivel no acredita suficiencia: %s', async cita => {
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, nivel_real_seniority: 'Junior' });
    const oferta = { ...ofertaBase, descripcion: `${cita}.`, descripcion_completitud: 'parcial' };
    const nivel = { ...item('Junior'), evidencia_oferta: cita, evidencia_perfil: 'Junior' };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta('cumplidos', nivel)));
    await comprobarPendiente(oferta, 91, 'Información suficiente de la oferta');
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['Se valora un perfil Junior/Trainee', 'Junior/Trainee', 'deseable', 'Junior/Trainee'],
    ['Buscamos Desarrollador Junior', 'Desarrollador Junior', 'desconocido', 'Desarrollador Junior'],
])('#131: un rótulo compuesto o de puesto sin técnica no hace suficiente el parcial: %s', async (descripcion, requisito, tipo, evidencia_oferta) => {
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, nivel_real_seniority: 'Junior' });
    const oferta = { ...ofertaBase, descripcion: `${descripcion}.`, descripcion_completitud: 'parcial' };
    const nivel = { ...item(requisito, tipo), evidencia_oferta, evidencia_perfil: 'Junior' };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta('cumplidos', nivel)));
    await comprobarPendiente(oferta, 91, 'Información suficiente de la oferta');
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['Puesto: Desarrollador web Junior', 'Desarrollador web Junior', 'obligatorio'],
    ['Búsqueda de Desarrollador backend Junior', 'Desarrollador backend Junior', 'desconocido'],
    ['Puesto: Desarrollador web Junior', 'Desarrollador web', 'desconocido', 'Desarrollador web Junior'],
])('#131: un rótulo de rol compuesto no acredita suficiencia: %s / %s', async (descripcion, requisito, tipo, evidencia_oferta = requisito) => {
    const evidencia_perfil = `Soy ${evidencia_oferta}.`;
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, perfil_profesional: evidencia_perfil });
    const oferta = { ...ofertaBase, titulo: 'Búsqueda tecnológica', descripcion: `${descripcion}.`, descripcion_completitud: 'parcial' };
    const rol = { ...item(requisito, tipo), evidencia_oferta, evidencia_perfil };
    const datos = { ...respuesta('cumplidos', rol), porcentaje: 60 };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    await comprobarPendiente(oferta, 60, 'Información suficiente de la oferta');
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['cita completa', 'Para otra vacante, el nivel Junior es obligatorio.', 'Para otra vacante, el nivel Junior es obligatorio'],
    ['cita recortada', 'Para otra vacante, el nivel Junior es obligatorio.', 'el nivel Junior es obligatorio'],
    ['alcance en un encabezado', 'Para otra vacante:\n- el nivel Junior es obligatorio.', 'el nivel Junior es obligatorio'],
    ['encabezado formal de requisitos', 'Requisitos de otra vacante:\n- el nivel Junior es obligatorio.', 'el nivel Junior es obligatorio'],
    ['encabezado formal en un aviso completo', 'Requisitos de otra vacante:\n- el nivel Junior es obligatorio.', 'el nivel Junior es obligatorio', 'completa'],
    ['atribución en un aviso completo', 'Para otra vacante, el nivel Junior es obligatorio.', 'el nivel Junior es obligatorio', 'completa'],
    ['F2: otro equipo en la cláusula completa', 'La vacante corresponde al equipo Delta. El nivel Junior es obligatorio sólo para el equipo Gamma.', 'El nivel Junior es obligatorio', 'completa'],
    ['F2: otro equipo en un parcial', 'La vacante corresponde al equipo Delta. El nivel Junior es obligatorio sólo para el equipo Gamma.', 'El nivel Junior es obligatorio'],
    ['F2: otro equipo al inicio de la cláusula', 'La vacante corresponde al equipo Delta. Para el equipo Gamma, el nivel Junior es obligatorio.', 'el nivel Junior es obligatorio', 'completa'],
    ['F2: equipo de la vacante no identificado', 'El nivel Junior es obligatorio para el equipo Gamma.', 'El nivel Junior es obligatorio'],
    ['F2: alternativa ambigua en aviso completo', 'Nivel Junior o Semi Senior, según el proyecto.', 'Nivel Junior o Semi Senior, según el proyecto', 'completa'],
    ['F2: encabezado de otro equipo y regreso al alcance actual', 'La vacante corresponde al equipo Delta.\nPara el equipo Gamma:\n- El nivel Junior es obligatorio.\nPara esta vacante:', 'El nivel Junior es obligatorio', 'completa'],
    ['F2: encabezados de requisitos con cambio de alcance', 'La vacante corresponde al equipo Delta.\nRequisitos para el equipo Gamma:\n- El nivel Junior es obligatorio.\nRequisitos para esta vacante:', 'El nivel Junior es obligatorio', 'completa'],
    ['F2: rótulo sin obligación en aviso completo', 'Puesto junior.', 'Puesto junior', 'completa'],
])('#131: no conserva una obligación ajena o ambigua en cumplidos aunque haya evidencia técnica: %s', async (_, ajena, evidencia_oferta, descripcion_completitud = 'parcial') => {
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, nivel_real_seniority: 'Junior' });
    const oferta = { ...ofertaBase, descripcion: `${ajena}\nDesarrollo web con TypeScript.`, descripcion_completitud };
    const nivel = { ...item('Junior'), evidencia_oferta, evidencia_perfil: 'Junior' };
    const tecnica = { ...item('TypeScript'), evidencia_oferta: 'TypeScript', evidencia_perfil: 'Desarrollo web con TypeScript.' };
    const datos = { ...respuesta('cumplidos', nivel), porcentaje: 60 };
    datos.explicacion.cumplidos.push(tecnica);
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ aprobadas: 1, rechazadas: 0, errores: 0 });
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
    expect(guardada.slice(1, 5)).toEqual(['aprobada', datos.razon, 60, null]);
    expect(guardada[7]).toMatchObject({ cumplidos: [tecnica], por_confirmar: [], exclusiones: [] });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['', 'Para esta vacante, el nivel Junior es obligatorio'],
    ['Para otra vacante:\n- el nivel Junior es obligatorio.\n', 'Para esta vacante, el nivel Junior es obligatorio'],
    ['', 'Para esta vacante se requiere ser desarrollador Junior'],
    ['', 'Para esta vacante, el nivel Junior es un requisito indispensable'],
    ['La vacante corresponde al equipo Delta. ', 'El nivel Junior es obligatorio sólo para el equipo Delta'],
    ['La vacante corresponde al equipo Delta. ', 'Para el equipo Delta, el nivel Junior es obligatorio'],
    ['La vacante corresponde al equipo Delta.\nPara el equipo Delta:\n', 'El nivel Junior es obligatorio'],
    ['La vacante corresponde al equipo Delta.\nPara el equipo Gamma:\nDatos de otra búsqueda.\nPara esta vacante:\n', 'El nivel Junior es obligatorio'],
])('#131: conserva el nivel junto a evidencia técnica de la vacante vigente (contexto %j, cita %s)', async (contexto, cita) => {
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, nivel_real_seniority: 'Junior' });
    const oferta = { ...ofertaBase, descripcion: `${contexto}${cita}. Desarrollo web con TypeScript.`, descripcion_completitud: 'parcial' };
    const nivel = { ...item('Junior'), evidencia_oferta: cita, evidencia_perfil: 'Junior' };
    const tecnica = { ...item('TypeScript'), evidencia_oferta: 'TypeScript', evidencia_perfil: 'Desarrollo web con TypeScript.' };
    const datos = respuesta('cumplidos', nivel);
    datos.explicacion.cumplidos.push(tecnica);
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toMatchObject({ aprobadas: 1, rechazadas: 0, errores: 0 });
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
    expect(guardada[3]).toBe(91);
    expect(guardada[7]).toMatchObject({ cumplidos: [nivel, tecnica], por_confirmar: [], exclusiones: [] });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test('#131 F2: un requisito indispensable vigente sin evidencia de perfil queda Por confirmar', async () => {
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, nivel_experiencia: null, nivel_real_seniority: null });
    const cita = 'Para esta vacante, el nivel Junior es un requisito indispensable';
    const oferta = { ...ofertaBase, descripcion: `${cita}. Desarrollo web con TypeScript.`, descripcion_completitud: 'parcial' };
    const nivel = { ...item('Junior'), evidencia_oferta: cita, evidencia_perfil: 'Junior' };
    const tecnica = { ...item('TypeScript'), evidencia_oferta: 'TypeScript', evidencia_perfil: 'Desarrollo web con TypeScript.' };
    const datos = { ...respuesta('cumplidos', nivel), porcentaje: 60 };
    datos.explicacion.cumplidos.push(tecnica);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    await comprobarPendiente(oferta, 60, 'Junior');
    expect(ofertas.actualizarEvaluacion.mock.calls[0][7]).toMatchObject({ cumplidos: [tecnica],
        por_confirmar: [expect.objectContaining({ requisito: 'Junior', tipo: 'obligatorio', evidencia_perfil: '' })], exclusiones: [] });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['sin stack, cita completa', 'Python', 'Junior', 'es obligatorio', false, false, false],
    ['con stack, cita corta', 'Python', 'Junior', 'es obligatorio', true, true, false],
    ['nivel en el perfil sin stack', 'Python', 'Junior', 'es obligatorio', false, true, true],
    ['nivel en el perfil con stack', 'Python', 'Junior', 'es obligatorio', true, false, true],
    ['indispensable, cita completa', 'TypeScript', 'a nivel Junior', 'es un requisito indispensable', true, false, false],
    ['indispensable, cita corta', 'TypeScript', 'a nivel Junior', 'es un requisito indispensable', true, true, false],
    ['indispensable con nivel acreditado', 'TypeScript', 'a nivel Junior', 'es un requisito indispensable', true, true, true],
    ['deseable sin nivel acreditado', 'Python', 'Junior', 'es deseable', false, false, false, 'deseable'],
    ['SQL Server sin nivel y sin stack', 'SQL Server', 'Junior', 'es obligatorio', false, false, false, 'obligatorio', 'PostgreSQL'],
    ['SQL Server sin nivel y con stack', 'SQL Server', 'Junior', 'es obligatorio', true, true, false, 'obligatorio', 'PostgreSQL'],
    ['SQL Server acreditado sin stack', 'SQL Server', 'Junior', 'es obligatorio', false, true, true, 'obligatorio', 'PostgreSQL'],
    ['SQL Server acreditado con stack', 'SQL Server', 'Junior', 'es obligatorio', true, false, true, 'obligatorio', 'PostgreSQL'],
    ['Google BigQuery sin nivel ni stack', 'Google BigQuery', 'Junior', 'es obligatorio', false, false, false],
])('#131 reauditoría F3: clasifico el nivel técnico a partir del aviso (%s)', async (_, tecnologia, nivel, condicion,
    enStack, citaCorta, nivelAcreditado, tipo = 'obligatorio', otroRequisito = 'SQL') => {
    const capacidad = `${tecnologia} ${nivel}`;
    const clausula = `${capacidad} ${condicion}`;
    const tecnica = { ...item(tecnologia, tipo), evidencia_oferta: citaCorta ? tecnologia : clausula,
        evidencia_perfil: nivelAcreditado ? capacidad : tecnologia };
    const otro = { ...item(otroRequisito), evidencia_oferta: `${otroRequisito} es obligatorio`, evidencia_perfil: otroRequisito };
    const oferta = { ...ofertaBase, descripcion_completitud: 'parcial', descripcion: `${clausula}. ${otro.evidencia_oferta}.` };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, nivel_real_seniority: 'Junior',
        stack_tecnologico: enStack ? [otroRequisito, tecnologia] : [], perfil_profesional: `${tecnica.evidencia_perfil}. ${otroRequisito}.` });
    const datos = { ...respuesta('cumplidos', tecnica), porcentaje: 60 };
    datos.explicacion.cumplidos.push(otro);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    const quedaPendiente = tipo === 'obligatorio' && !nivelAcreditado;
    if (quedaPendiente) {
        const resumen = await comprobarPendiente(oferta, 60, tecnica.requisito);
        expect(resumen.detalle[0].razon).toBe(`Pendiente de confirmación: ${tecnica.requisito}. Afinidad técnica estimada: 60%.`);
    } else {
        ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
        expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ evaluadas: 1, aprobadas: 1, rechazadas: 0, errores: 0 });
        expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 5)).toEqual(['aprobada', datos.razon, 60, null]);
    }
    expect(ofertas.actualizarEvaluacion.mock.calls[0][7]).toMatchObject({ cumplidos: quedaPendiente ? [otro] : [tecnica, otro],
        por_confirmar: quedaPendiente ? [{ ...tecnica, evidencia_perfil: '', explicacion: 'El perfil no confirma el nivel técnico exigido en el aviso.' }] : [],
        exclusiones: [], no_cumplidos: [] });
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['Quiero alcanzar TypeScript a nivel Junior', false],
    ['Trabajo con TypeScript a nivel Junior y quiero alcanzar el nivel Senior', true],
])('#131 F3: una aspiración no acredita el nivel técnico (%s)', async (evidencia_perfil, acredita) => {
    const requisito = 'TypeScript';
    const evidencia_oferta = 'TypeScript a nivel Junior es obligatorio';
    const oferta = { ...ofertaBase, descripcion: `${evidencia_oferta}.`, descripcion_completitud: 'parcial' };
    const tecnica = { ...item(requisito), evidencia_oferta, evidencia_perfil };
    const datos = { ...respuesta('cumplidos', tecnica), porcentaje: 60 };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, perfil_profesional: evidencia_perfil });
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    if (acredita) {
        ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
        expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ evaluadas: 1, aprobadas: 1, rechazadas: 0, errores: 0 });
        expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 5)).toEqual(['aprobada', datos.razon, 60, null]);
    } else {
        const resumen = await comprobarPendiente(oferta, 60, requisito);
        expect(resumen.detalle[0].razon).toBe('Pendiente de confirmación: TypeScript; Información suficiente de la oferta. Afinidad técnica estimada: 60%.');
    }
    expect(ofertas.actualizarEvaluacion.mock.calls[0][7]).toMatchObject({ cumplidos: acredita ? [tecnica] : [],
        por_confirmar: acredita ? [] : [{ ...tecnica, evidencia_perfil: '', explicacion: 'El perfil no confirma el nivel técnico exigido en el aviso.' },
            expect.objectContaining({ requisito: 'Información suficiente de la oferta', tipo: 'desconocido', evidencia_perfil: '' })],
        exclusiones: [], no_cumplidos: [] });
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test('#131 F3: una capacidad técnica acreditada a nivel Junior sí da evidencia suficiente al 60%', async () => {
    const requisito = 'TypeScript a nivel Junior';
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs,
        tecnologias_detalle: [{ nombre: 'TypeScript', nivel: 'junior', evidencia: requisito }] });
    const oferta = { ...ofertaBase, descripcion: `${requisito} es obligatorio.`, descripcion_completitud: 'parcial' };
    const tecnica = { ...item(requisito), evidencia_oferta: `${requisito} es obligatorio`, evidencia_perfil: requisito };
    const datos = { ...respuesta('cumplidos', tecnica), porcentaje: 60 };
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ aprobadas: 1, rechazadas: 0, errores: 0 });
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
    expect(guardada.slice(1, 5)).toEqual(['aprobada', datos.razon, 60, null]);
    expect(guardada[7]).toMatchObject({ cumplidos: [tecnica], por_confirmar: [], exclusiones: [] });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['Puesto: ', 'TypeScript a nivel Junior', null], ['', 'TypeScript a nivel Junior', null],
    ['Puesto: ', 'TypeScript', null], ['', 'TypeScript', null],
    ['Puesto: ', 'TypeScript', 'TypeScript'], ['', 'TypeScript', 'TypeScript', 'Desarrollador Junior de TypeScript'],
])('#131 F3: un rótulo técnico no da suficiencia (prefijo %j, requisito %s, cita %s)', async (prefijo, requisito, recorte, textoRotulo = null) => {
    const evidencia = 'TypeScript a nivel Junior';
    const evidencia_perfil = `Soy desarrollador con ${evidencia}.`;
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, perfil_profesional: evidencia_perfil,
        tecnologias_detalle: [{ nombre: 'TypeScript', nivel: 'junior', evidencia }] });
    const rotulo = textoRotulo ?? `Desarrollador ${evidencia}`;
    const evidencia_oferta = recorte ?? rotulo;
    const oferta = { ...ofertaBase, descripcion: `${prefijo}${rotulo}.`, descripcion_completitud: 'parcial' };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ ...respuesta('cumplidos',
        { ...item(requisito, 'desconocido'), evidencia_oferta, evidencia_perfil }), porcentaje: 60 }));
    await comprobarPendiente(oferta, 60, 'Información suficiente de la oferta');
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['otro equipo, cita completa', 'La vacante corresponde al equipo Delta. TypeScript a nivel Junior es obligatorio sólo para el equipo Gamma.', 'TypeScript a nivel Junior es obligatorio sólo para el equipo Gamma'],
    ['otro equipo, cita recortada', 'La vacante corresponde al equipo Delta. TypeScript a nivel Junior es obligatorio sólo para el equipo Gamma.', 'TypeScript a nivel Junior es obligatorio'],
    ['encabezado de otra vacante', 'Requisitos de otra vacante:\n- TypeScript a nivel Junior es obligatorio.', 'TypeScript a nivel Junior es obligatorio'],
    ['encabezado de otro equipo y nombre breve', 'La vacante corresponde al equipo Delta.\nPara el equipo Gamma:\n- TypeScript a nivel Junior es obligatorio.', 'TypeScript a nivel Junior es obligatorio', 'TypeScript'],
    ['encabezado de otro equipo y cita mínima', 'La vacante corresponde al equipo Delta.\nPara el equipo Gamma:\n- TypeScript a nivel Junior es obligatorio.', 'TypeScript', 'TypeScript'],
    ['encabezado de requisitos de otro equipo y cita mínima', 'La vacante corresponde al equipo Delta.\nRequisitos para el equipo Gamma:\n- TypeScript a nivel Junior es obligatorio.', 'TypeScript', 'TypeScript'],
    ['encabezado largo de otra vacante y cita mínima', 'Requisitos obligatorios de otra vacante:\n- TypeScript a nivel Junior es obligatorio.', 'TypeScript', 'TypeScript'],
])('#131 F3: no cuenta una capacidad técnica fuera de alcance: %s', async (_, descripcion, evidencia_oferta, requisito = 'TypeScript a nivel Junior') => {
    const evidencia_perfil = 'TypeScript a nivel Junior';
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs,
        tecnologias_detalle: [{ nombre: 'TypeScript', nivel: 'junior', evidencia: evidencia_perfil }] });
    const oferta = { ...ofertaBase, descripcion, descripcion_completitud: 'parcial' };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ ...respuesta('cumplidos',
        { ...item(requisito), evidencia_oferta, evidencia_perfil }), porcentaje: 60 }));
    await comprobarPendiente(oferta, 60, 'Información suficiente de la oferta');
    expect(ofertas.actualizarEvaluacion.mock.calls[0][7]).toMatchObject({ cumplidos: [], exclusiones: [] });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['alcance en una cláusula', 'La vacante corresponde al equipo Delta. TypeScript a nivel Junior es obligatorio sólo para el equipo Delta.', 'TypeScript a nivel Junior es obligatorio'],
    ['alcance en un encabezado', 'La vacante corresponde al equipo Delta.\nPara el equipo Delta:\n- TypeScript a nivel Junior es obligatorio.', 'TypeScript a nivel Junior es obligatorio'],
    ['equipo propio y cita mínima', 'La vacante corresponde al equipo Delta.\nPara el equipo Delta:\n- TypeScript a nivel Junior es obligatorio.', 'TypeScript', 'TypeScript'],
    ['equipo propio al inicio de la cláusula', 'La vacante corresponde al equipo Delta. Para el equipo Delta, se requiere TypeScript a nivel Junior.', 'TypeScript', 'TypeScript'],
])('#131 F3: la capacidad del equipo propio sí aprueba al 60%: %s', async (_, descripcion, evidencia_oferta, requisito = 'TypeScript a nivel Junior') => {
    const evidencia_perfil = 'TypeScript a nivel Junior';
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs,
        tecnologias_detalle: [{ nombre: 'TypeScript', nivel: 'junior', evidencia: evidencia_perfil }] });
    const tecnica = { ...item(requisito), evidencia_oferta, evidencia_perfil };
    const datos = { ...respuesta('cumplidos', tecnica), porcentaje: 60 };
    ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...ofertaBase, descripcion, descripcion_completitud: 'parcial' }]);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ aprobadas: 1, rechazadas: 0, errores: 0 });
    expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 5)).toEqual(['aprobada', datos.razon, 60, null]);
    expect(ofertas.actualizarEvaluacion.mock.calls[0][7]).toMatchObject({ cumplidos: [tecnica], por_confirmar: [], exclusiones: [] });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['propio', true, false, true], ['ajeno', false, true, true],
    ['repetido', true, true, true], ['propio con declaración bajo Gamma', true, false, false],
    ['repetido bajo Gamma sin otra vacante explícita', true, true, false],
    ['solo bajo Gamma sin otra vacante explícita', false, true, false],
])('#131 auditoría F2: la declaración de equipo ajena no cambia Delta (%s)', async (_, propio, ajeno, otraVacante) => {
    const evidencia_perfil = 'TypeScript a nivel Junior';
    const evidencia_oferta = `${evidencia_perfil} es obligatorio`;
    const tecnica = { ...item('TypeScript'), evidencia_oferta, evidencia_perfil };
    const oferta = { ...ofertaBase, descripcion_completitud: 'parcial', descripcion: [
        'La vacante corresponde al equipo Delta.', 'Para el equipo Delta:',
        ...(propio ? [`- ${evidencia_oferta}.`] : []),
        ...(otraVacante ? ['Requisitos de otra vacante:'] : []),
        'Para el equipo Gamma:', 'La vacante corresponde al equipo Gamma.',
        ...(ajeno ? [`- ${evidencia_oferta}.`] : []),
    ].join('\n') };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs,
        tecnologias_detalle: [{ nombre: 'TypeScript', nivel: 'junior', evidencia: evidencia_perfil }] });
    const datos = { ...respuesta('cumplidos', tecnica), porcentaje: 60 };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    if (propio) {
        ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
        expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ aprobadas: 1, rechazadas: 0, errores: 0 });
        expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 5)).toEqual(['aprobada', datos.razon, 60, null]);
    } else {
        const resumen = await comprobarPendiente(oferta, 60, 'Información suficiente de la oferta');
        expect(resumen.detalle[0].razon).toBe('Pendiente de confirmación: Información suficiente de la oferta. Afinidad técnica estimada: 60%.');
    }
    expect(ofertas.actualizarEvaluacion.mock.calls[0][7]).toMatchObject({ cumplidos: propio ? [tecnica] : [],
        por_confirmar: propio ? [] : [expect.objectContaining({ requisito: 'Información suficiente de la oferta', tipo: 'desconocido' })],
        exclusiones: [], no_cumplidos: [] });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['TypeScript', false], ['TypeScript a nivel Junior es obligatorio', false],
    ['TypeScript', true], ['TypeScript a nivel Junior es obligatorio', true],
    ['TypeScript', false, 'antes'], ['TypeScript', false, 'después'],
    ['TypeScript', true, 'antes'], ['TypeScript', true, 'después'],
    ['TypeScript', false, 'dominio'],
    ['TypeScript', false, 'nivel directo'], ['TypeScript', true, 'nivel directo'],
    ['TypeScript Junior es obligatorio', false, 'nivel directo', 'TypeScript Junior'],
])('#131 auditoría F3: verifico la calificación desde %j (nivel acreditado: %s, variante: %s)', async (evidencia_oferta, acreditado, variante = 'sin repetición', requisito = 'TypeScript') => {
    const capacidad = variante === 'nivel directo' ? 'TypeScript Junior' : 'TypeScript a nivel Junior';
    const tecnica = { ...item(requisito), evidencia_oferta, evidencia_perfil: acreditado ? capacidad : 'TypeScript' };
    const sql = { ...item('SQL'), evidencia_oferta: 'SQL es obligatorio', evidencia_perfil: 'SQL' };
    const oferta = { ...ofertaBase, descripcion: [
        ...(variante === 'antes' ? ['Se requiere TypeScript.'] : []),
        `${variante === 'dominio' ? 'El dominio de ' : ''}${capacidad} es obligatorio.`,
        ...(variante === 'después' ? ['Se requiere TypeScript.'] : []), `${sql.evidencia_oferta}.`,
    ].join(' '), descripcion_completitud: 'parcial' };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, tecnologias_detalle: [
        { nombre: 'TypeScript', nivel: 'junior', evidencia: tecnica.evidencia_perfil },
        { nombre: 'SQL', nivel: 'junior', evidencia: 'SQL' },
    ] });
    const datos = { ...respuesta('cumplidos', tecnica), porcentaje: 60 };
    datos.explicacion.cumplidos.push(sql);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    if (acreditado) {
        ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
        expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ aprobadas: 1, rechazadas: 0, errores: 0 });
        expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 5)).toEqual(['aprobada', datos.razon, 60, null]);
    } else {
        const resumen = await comprobarPendiente(oferta, 60, requisito);
        expect(resumen.detalle[0].razon).toBe(`Pendiente de confirmación: ${requisito}. Afinidad técnica estimada: 60%.`);
    }
    expect(ofertas.actualizarEvaluacion.mock.calls[0][7]).toMatchObject({ cumplidos: acreditado ? [tecnica, sql] : [sql],
        por_confirmar: acreditado ? [] : [expect.objectContaining({ requisito, tipo: 'obligatorio', evidencia_oferta, evidencia_perfil: '' })],
        exclusiones: [], no_cumplidos: [] });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['TypeScript ajeno', 'Gamma', 'TypeScript', false, null],
    ['TypeScript vigente', 'Delta', 'TypeScript', true, 'TypeScript'],
    ['Junior técnico', 'Delta', 'Junior', true, 'TypeScript'],
    ['Junior de rol', 'Delta', 'Junior', true, 'Junior'],
    ['nivel directo técnico', null, 'Junior', true, 'TypeScript', 'TypeScript Junior es obligatorio'],
    ['nivel técnico sin stack de Python', null, 'Junior', true, 'Python', 'Python Junior es obligatorio'],
    ['nivel técnico sin stack de SQL Server', null, 'Junior', true, 'SQL Server', 'SQL Server Junior es obligatorio'],
    ['nivel directo de rol', null, 'Junior', true, 'Junior', 'Desarrollador TypeScript Junior es obligatorio'],
    ['rol Data Analyst', null, 'Junior', true, 'Junior', 'Data Analyst Junior es obligatorio'],
    ['rol DevOps Engineer', null, 'Junior', true, 'Junior', 'DevOps Engineer Junior es obligatorio'],
    ['rol Soporte técnico', null, 'Junior', true, 'Junior', 'Soporte técnico Junior es obligatorio'],
])('#131 auditoría F2/F3: el nivel en por_confirmar sólo bloquea con cita vigente y pertinente (%s)', async (_, equipo, requisito, bloquea,
    esperado = requisito, clausula = requisito === 'Junior' && esperado === 'Junior' ? 'Nivel Junior es obligatorio' : 'TypeScript a nivel Junior es obligatorio') => {
    const tecnica = { ...item(requisito), evidencia_oferta: requisito === 'Junior' ? 'Junior' : clausula };
    const sql = { ...item('SQL'), evidencia_oferta: 'SQL es obligatorio', evidencia_perfil: 'SQL' };
    const oferta = { ...ofertaBase, descripcion_completitud: 'parcial', descripcion: [
        'La vacante corresponde al equipo Delta.', `${sql.evidencia_oferta}.`,
        ...(equipo ? [`Para el equipo ${equipo}:`, `- ${clausula}.`] : [`${clausula}.`]),
    ].join('\n') };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, stack_tecnologico: ['TypeScript', 'SQL'] });
    const datos = { ...respuesta('por_confirmar', tecnica), porcentaje: 60 };
    datos.explicacion.cumplidos.push(sql);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    if (bloquea) {
        const resumen = await comprobarPendiente(oferta, 60, esperado);
        expect(resumen.detalle[0].razon).toBe(`Pendiente de confirmación: ${esperado}. Afinidad técnica estimada: 60%.`);
    } else {
        ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
        expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ aprobadas: 1, rechazadas: 0, errores: 0 });
        expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 5)).toEqual(['aprobada', datos.razon, 60, null]);
    }
    expect(ofertas.actualizarEvaluacion.mock.calls[0][7]).toMatchObject({ cumplidos: [sql], por_confirmar: bloquea
        ? [expect.objectContaining({ requisito: esperado, tipo: 'obligatorio', evidencia_perfil: '' })] : [], exclusiones: [], no_cumplidos: [] });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([false, true])('#131 auditoría F2: una ausencia confirmada al 50%% sólo genera veto con cita vigente (propia: %s)', async propia => {
    const evidencia_oferta = 'Rust es obligatorio sólo para el equipo Delta';
    const oferta = { ...ofertaBase, descripcion_completitud: 'parcial', descripcion: [
        'La vacante corresponde al equipo Delta.',
        ...(!propia ? ['Requisitos de otra vacante:', 'La vacante corresponde al equipo Gamma.'] : []),
        `- ${evidencia_oferta}.`,
    ].join('\n') };
    const perfil = { ...prefs, conocimientos_ausentes: ['Rust'] };
    const rust = { ...item('Rust'), evidencia_oferta };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ ...respuesta('no_cumplidos', rust), match: false, porcentaje: 50 }));
    const resultado = await servicio.evaluarOferta(oferta, undefined, undefined, perfil);
    const veto = { ...rust, evidencia_perfil: 'Rust', explicacion: 'Incompatibilidad respaldada por una ausencia declarada del candidato.' };
    expect(resultado).toMatchObject({ match: false, porcentaje: 50, razon: propia
        ? 'Incompatibilidad confirmada: Rust. Afinidad técnica estimada: 50%.'
        : 'Afinidad técnica estimada: 50% (por debajo del umbral del 60%).', explicacion: { cumplidos: [],
        no_cumplidos: propia ? [veto] : [], exclusiones: propia ? [veto] : [], por_confirmar: propia ? []
            : [expect.objectContaining({ requisito: 'Rust', tipo: 'obligatorio', evidencia_oferta: '', evidencia_perfil: '' })] } });
    expect(resultado.error || resultado.pendiente).toBeFalsy();
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['TypeScript a nivel Junior es obligatorio.', 'TypeScript'],
    ['TypeScript a nivel Junior es obligatorio. Nivel Junior es obligatorio.', true],
    ['TypeScript Junior es obligatorio.', 'TypeScript'],
    ['Python Junior es obligatorio.', 'Python'],
    ['SQL Server Junior es obligatorio.', 'SQL Server'],
    ['Desarrollador Python Junior es obligatorio.', true],
    ['DevOps Engineer Junior es obligatorio.', true],
    ['Desarrollador TypeScript Junior es obligatorio.', true],
])('#131 auditoría F3: separo capacidad técnica de seniority (%s, resultado: %s)', async (clausula, esperado) => {
    const nivelDelRol = esperado === true;
    const nivel = { ...item('Junior'), evidencia_oferta: 'Junior', evidencia_perfil: 'Junior' };
    const sql = { ...item('SQL'), evidencia_oferta: 'SQL es obligatorio', evidencia_perfil: 'SQL' };
    const oferta = { ...ofertaBase, descripcion: `${clausula} ${sql.evidencia_oferta}.`, descripcion_completitud: 'parcial' };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, nivel_real_seniority: 'Junior',
        stack_tecnologico: nivelDelRol ? ['TypeScript', 'SQL'] : ['SQL'], perfil_profesional: 'Trabajo con SQL.' });
    const datos = { ...respuesta('cumplidos', nivel), porcentaje: 60 };
    datos.explicacion.cumplidos.push(sql);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    if (nivelDelRol) {
        ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
        expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ aprobadas: 1, rechazadas: 0, errores: 0 });
        expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 5)).toEqual(['aprobada', datos.razon, 60, null]);
        expect(ofertas.actualizarEvaluacion.mock.calls[0][7]).toMatchObject({ cumplidos: [nivel, sql], por_confirmar: [], exclusiones: [], no_cumplidos: [] });
    } else {
        const resumen = await comprobarPendiente(oferta, 60, esperado);
        expect(resumen.detalle[0].razon).toBe(`Pendiente de confirmación: ${esperado}. Afinidad técnica estimada: 60%.`);
        expect(ofertas.actualizarEvaluacion.mock.calls[0][7]).toMatchObject({
            cumplidos: [sql],
            por_confirmar: [expect.objectContaining({ requisito: esperado, tipo: 'obligatorio', evidencia_perfil: '' })],
            exclusiones: [],
            no_cumplidos: [],
        });
    }
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['Google BigQuery en cumplidos', 'cumplidos', 'Google BigQuery', 'Google BigQuery Junior es obligatorio', 'Google BigQuery'],
    ['Google BigQuery en por_confirmar', 'por_confirmar', 'Google BigQuery', 'Google BigQuery Junior es obligatorio', ''],
    ['Junior en cumplidos', 'cumplidos', 'Junior', 'Junior', 'Junior'],
    ['Junior en por_confirmar', 'por_confirmar', 'Junior', 'Junior', ''],
])('#131 reauditoría F3: Google BigQuery Junior conserva la capacidad técnica por confirmar (%s)', async (_caso, categoria, requisito, evidencia_oferta, evidencia_perfil) => {
    const bigQuery = { ...item(requisito), evidencia_oferta, evidencia_perfil };
    const sql = { ...item('SQL'), evidencia_oferta: 'SQL es obligatorio', evidencia_perfil: 'SQL' };
    const oferta = { ...ofertaBase, descripcion_completitud: 'parcial', descripcion: 'Google BigQuery Junior es obligatorio. SQL es obligatorio.' };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, nivel_real_seniority: 'Junior',
        stack_tecnologico: ['SQL'], perfil_profesional: 'Trabajo con SQL.' });
    const datos = { ...respuesta(categoria, bigQuery), porcentaje: 60 };
    datos.explicacion.cumplidos.push(sql);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    const resumen = await comprobarPendiente(oferta, 60, 'Google BigQuery');
    expect(resumen.detalle[0].razon).toBe('Pendiente de confirmación: Google BigQuery. Afinidad técnica estimada: 60%.');
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
    expect(guardada[1]).toBe('pendiente');
    expect(guardada[3]).toBe(60);
    expect(guardada[7]).toEqual({
        hash_oferta: expect.any(String),
        cumplidos: [sql],
        no_cumplidos: [],
        por_confirmar: [expect.objectContaining({ requisito: 'Google BigQuery', tipo: 'obligatorio', evidencia_perfil: '' })],
        exclusiones: [],
    });
    expect(guardada[7].por_confirmar[0]).not.toHaveProperty('_reatribuido');
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['cumplidos', 'Junior'],
    ['por_confirmar', ''],
])('#131 reauditoría F3: sujeto ambiguo mantiene incertidumbre sin inventar obligación de rol (%s)', async (categoria, evidencia_perfil) => {
    const nivel = { ...item('Junior'), evidencia_oferta: 'Junior', evidencia_perfil };
    const sql = { ...item('SQL'), evidencia_oferta: 'SQL es obligatorio', evidencia_perfil: 'SQL' };
    const oferta = { ...ofertaBase, descripcion_completitud: 'parcial',
        descripcion: 'Manejo de herramientas internas de la empresa Junior es obligatorio. SQL es obligatorio.' };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, nivel_real_seniority: 'Junior',
        stack_tecnologico: ['SQL'], perfil_profesional: 'Trabajo con SQL.' });
    const datos = { ...respuesta(categoria, nivel), porcentaje: 60 };
    datos.explicacion.cumplidos.push(sql);
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toMatchObject({ aprobadas: 0, rechazadas: 0, errores: 0, evaluadas: 1 });
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
    expect(guardada[1]).toBe('pendiente');
    expect(guardada[3]).toBe(60);
    expect(guardada[7].cumplidos).toEqual([sql]);
    expect(guardada[7].no_cumplidos).toEqual([]);
    expect(guardada[7].exclusiones).toEqual([]);
    expect(guardada[7].por_confirmar).toHaveLength(1);
    expect(guardada[7].por_confirmar[0]).toEqual(expect.objectContaining({ tipo: 'obligatorio', evidencia_perfil: '' }));
    expect(guardada[7].por_confirmar[0].requisito).not.toBe('Junior');
    expect(guardada[7].por_confirmar[0].evidencia_oferta).toContain('herramientas internas');
    expect(guardada[7].por_confirmar[0]).not.toHaveProperty('_reatribuido');
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['cumplidos', 'Junior', true],
    ['por_confirmar', '', false],
])('#131 reauditoría F3: Data Analyst Junior se conserva como rol genuino (%s)', async (categoria, evidencia_perfil, aprueba) => {
    const nivel = { ...item('Junior'), evidencia_oferta: 'Junior', evidencia_perfil };
    const sql = { ...item('SQL'), evidencia_oferta: 'SQL es obligatorio', evidencia_perfil: 'SQL' };
    const oferta = { ...ofertaBase, descripcion_completitud: 'parcial',
        descripcion: 'Data Analyst Junior es obligatorio. SQL es obligatorio.' };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, nivel_real_seniority: 'Junior',
        stack_tecnologico: ['SQL'], perfil_profesional: 'Trabajo con SQL.' });
    const datos = { ...respuesta(categoria, nivel), porcentaje: 60 };
    datos.explicacion.cumplidos.push(sql);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    if (aprueba) {
        ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
        expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ aprobadas: 1, rechazadas: 0, errores: 0 });
        const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
        expect(guardada.slice(1, 5)).toEqual(['aprobada', datos.razon, 60, null]);
        expect(guardada[7]).toMatchObject({ cumplidos: [nivel, sql], por_confirmar: [], exclusiones: [], no_cumplidos: [] });
    } else {
        const resumen = await comprobarPendiente(oferta, 60, 'Junior');
        expect(resumen.detalle[0].razon).toBe('Pendiente de confirmación: Junior. Afinidad técnica estimada: 60%.');
        expect(ofertas.actualizarEvaluacion.mock.calls[0][7]).toMatchObject({
            cumplidos: [sql],
            por_confirmar: [expect.objectContaining({ requisito: 'Junior', tipo: 'obligatorio', evidencia_perfil: '' })],
            exclusiones: [],
            no_cumplidos: [],
        });
    }
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['meta explícita', 'Mi objetivo es dominar TypeScript a nivel Junior', false],
    ['curso con comillas dobles tipográficas', 'El curso se llama “TypeScript a nivel Junior”', false],
    ['curso con comillas simples tipográficas', 'El curso se llama ‘TypeScript a nivel Junior’', false],
    ['curso sin comillas', 'El curso se llama TypeScript a nivel Junior', false],
    ['lista de cursos para próximo semestre', 'Tengo TypeScript a nivel Junior en mi lista de cursos para el próximo semestre', false],
    ['ejemplo de CV ajeno', 'Domino TypeScript a nivel Junior, según un ejemplo de CV', false],
    ['proyecto por empezar', 'Tengo TypeScript a nivel Junior en proyectos por empezar', false],
    ['proyecto que empezaré mañana', 'Tengo TypeScript a nivel Junior en proyectos que empezaré mañana', false],
    ['relativa que todavía no empezó', 'Tengo TypeScript a nivel Junior en proyectos que todavía no empecé', false],
    ['relativa con intención futura', 'Tengo TypeScript a nivel Junior en proyectos donde planeo mantener APIs', false],
    ['relativa de tercero sin uso propio', 'Tengo TypeScript a nivel Junior en proyectos donde otro equipo mantiene APIs', false],
    ['proyecto pendiente', 'Tengo TypeScript a nivel Junior en proyectos pendientes', false],
    ['proyecto a futuro', 'Tengo TypeScript a nivel Junior en proyectos a futuro', false],
    ['capacidad actual afirmativa', 'Domino TypeScript a nivel Junior', true],
    ['capacidad actual con contexto de proyectos reales', 'Domino TypeScript a nivel Junior en proyectos reales', true],
    ['trabajo actual en aplicaciones web', 'Trabajo con TypeScript a nivel Junior en aplicaciones web', true],
    ['duración en letras desde hace seis meses', 'Domino TypeScript a nivel Junior desde hace seis meses', true],
    ['duración en números desde hace 6 meses', 'Domino TypeScript a nivel Junior desde hace 6 meses', true],
    ['contexto real en proyectos de salud', 'Uso TypeScript a nivel Junior en proyectos de salud', true],
    ['contexto real en proyectos de software financiero', 'Uso TypeScript a nivel Junior en proyectos de software financiero', true],
    ['relativa presente con donde', 'Uso TypeScript a nivel Junior en proyectos donde mantengo APIs', true],
    ['relativa presente con que y frecuencia diaria', 'Uso TypeScript a nivel Junior en proyectos que mantengo a diario', true],
    ['relativa presente con que y fecha', 'Uso TypeScript a nivel Junior en proyectos que mantengo desde 2024', true],
    ['contexto real más fecha desde 2024', 'Uso TypeScript a nivel Junior en producción desde 2024', true],
])('#131 reauditoría F4: exige afirmación de capacidad actual (%s)', async (_caso, frasePerfil, aprueba) => {
    const tecnica = { ...item('TypeScript'), evidencia_oferta: 'TypeScript a nivel Junior es un requisito indispensable', evidencia_perfil: frasePerfil };
    const sql = { ...item('SQL'), evidencia_oferta: 'SQL es obligatorio', evidencia_perfil: 'SQL' };
    const oferta = { ...ofertaBase, descripcion_completitud: 'parcial',
        descripcion: 'TypeScript a nivel Junior es un requisito indispensable. SQL es obligatorio.' };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, stack_tecnologico: ['SQL'], perfil_profesional: `${frasePerfil}. SQL.` });
    const datos = { ...respuesta('cumplidos', tecnica), porcentaje: 60 };
    datos.explicacion.cumplidos.push(sql);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    if (aprueba) {
        ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
        expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ aprobadas: 1, rechazadas: 0, errores: 0 });
        const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
        expect(guardada.slice(1, 5)).toEqual(['aprobada', datos.razon, 60, null]);
        expect(guardada[7]).toMatchObject({ cumplidos: [tecnica, sql], por_confirmar: [], exclusiones: [], no_cumplidos: [] });
    } else {
        const resumen = await comprobarPendiente(oferta, 60, 'TypeScript');
        expect(resumen.detalle[0].razon).toBe('Pendiente de confirmación: TypeScript. Afinidad técnica estimada: 60%.');
        expect(ofertas.actualizarEvaluacion.mock.calls[0][7]).toMatchObject({
            cumplidos: [sql],
            por_confirmar: [{ ...tecnica, evidencia_perfil: '', explicacion: expect.stringMatching(/El perfil no confirma el nivel técnico exigido en el aviso\.|Necesito confirmar el requisito/) }],
            exclusiones: [],
            no_cumplidos: [],
        });
    }
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

const NIVEL_DELTA = 'TypeScript a nivel Junior es obligatorio sólo para el equipo Delta';
const DECLARACION_DELTA = '<p>La vacante corresponde al equipo Delta.</p>';
const NIVEL_PROPIO = 'TypeScript a nivel Junior es obligatorio';
const SQL_PROPIO = 'SQL es obligatorio';
const PERFIL_NIVEL = 'Domino TypeScript a nivel Junior';
const INSUFICIENTE = 'Información suficiente de la oferta';

const cumplimientoNivel = evidencia_oferta => ({ ...item('TypeScript'), evidencia_oferta, evidencia_perfil: PERFIL_NIVEL });
const cumplimientoSql = (tipo = 'obligatorio', evidencia_oferta = SQL_PROPIO, evidencia_perfil = 'SQL') =>
    ({ ...item('SQL', tipo), evidencia_oferta, evidencia_perfil });

test.each([
    ['equipo sólo citado', `<blockquote>${DECLARACION_DELTA}</blockquote><p>${NIVEL_DELTA}.</p>`, cumplimientoNivel(NIVEL_DELTA), PERFIL_NIVEL, INSUFICIENTE],
    ['equipo propio', `${DECLARACION_DELTA}<p>${NIVEL_DELTA}.</p>`, cumplimientoNivel(NIVEL_DELTA), PERFIL_NIVEL],
    ['nivel sólo citado', `<blockquote><p>${NIVEL_PROPIO}.</p></blockquote>`, cumplimientoNivel(NIVEL_PROPIO), PERFIL_NIVEL, INSUFICIENTE],
    ['nivel propio', `<p>${NIVEL_PROPIO}.</p>`, cumplimientoNivel(NIVEL_PROPIO), PERFIL_NIVEL],
    ['nivel propio repetido en una cita', `<blockquote><p>${NIVEL_PROPIO}.</p></blockquote><p>${NIVEL_PROPIO}.</p>`, cumplimientoNivel(NIVEL_PROPIO), PERFIL_NIVEL],
    ['SQL sólo citado', `<blockquote><p>${SQL_PROPIO}.</p></blockquote>`, cumplimientoSql(), 'SQL', INSUFICIENTE],
    ['SQL de otra vacante', `Para otra vacante: ${SQL_PROPIO}.`, cumplimientoSql(), 'SQL', INSUFICIENTE],
    ['SQL propio', `<p>${SQL_PROPIO}.</p>`, cumplimientoSql(), 'SQL'],
    ['obligatorio sin respaldo', `${SQL_PROPIO}.`, cumplimientoSql(), 'Git', 'SQL'],
    ['rótulo deseable de obligación sin respaldo', `${SQL_PROPIO}.`, cumplimientoSql('deseable'), 'Git', 'SQL'],
    ['rótulo desconocido de obligación sin respaldo', `${SQL_PROPIO}.`, cumplimientoSql('desconocido'), 'Git', 'SQL'],
    ['deseable inventado en ambas fuentes', 'Consultar detalles del aviso.', cumplimientoSql('deseable', 'Se valora SQL'), 'Git', INSUFICIENTE],
    ['deseable con cita del perfil inventada', 'Se valora SQL.', cumplimientoSql('deseable', 'Se valora SQL', 'Domino SQL'), 'SQL', INSUFICIENTE],
    ['deseable con cita del aviso inventada', 'SQL es deseable.', cumplimientoSql('deseable', 'Se valora SQL'), 'SQL', INSUFICIENTE],
    ['deseable que el perfil sólo espera aprender', 'Se valora SQL.', cumplimientoSql('deseable', 'Se valora SQL', 'Espero aprender SQL'), 'Espero aprender SQL', INSUFICIENTE],
    ['deseable vigente acreditado', 'Se valora SQL.', cumplimientoSql('deseable', 'Se valora SQL'), 'SQL'],
    ['otra suficiencia no cubre una obligación real rotulada deseable', `${SQL_PROPIO}. Git es obligatorio.`, cumplimientoSql('deseable'), 'Git', 'SQL', true],
    ['otra suficiencia no cubre una obligación real rotulada desconocida', `${SQL_PROPIO}. Git es obligatorio.`, cumplimientoSql('desconocido'), 'Git', 'SQL', true],
    ['un predicado deseable no oculta otro obligatorio para la misma capacidad', `Se valora SQL. ${SQL_PROPIO}. Git es obligatorio.`,
        cumplimientoSql('deseable', 'Se valora SQL'), 'Git', 'SQL', true],
    ['el uso interno no oculta la obligación de la vacante', `El equipo usa SQL en tareas internas. ${SQL_PROPIO}. Git es obligatorio.`,
        cumplimientoSql('deseable', 'El equipo usa SQL en tareas internas'), 'Git', 'SQL', true],
    ['un deseable con nivel no oculta la obligación sin nivel', `SQL a nivel Junior es deseable. ${SQL_PROPIO}. Git es obligatorio.`,
        cumplimientoSql('deseable', 'SQL a nivel Junior es deseable'), 'Git', 'SQL', true],
].map(([caso, descripcion, cumplido, perfil, duda, conGit = false]) => [caso, descripcion, cumplido, perfil, duda, conGit]))('#131 suficiencia: %s al 60 %', async (_caso, descripcion, cumplido, perfil, duda, conGit) => {
    const oferta = { ...ofertaBase, descripcion, descripcion_completitud: 'parcial' };
    const git = { ...item('Git'), evidencia_oferta: 'Git es obligatorio', evidencia_perfil: 'Git' };
    const datos = { ...respuesta('cumplidos', cumplido), porcentaje: 60 };
    if (conGit) datos.explicacion.cumplidos.push(git);
    ofertas.actualizarEvaluacion.mockImplementation(async (id, estado, razon, porcentaje, _prioridad, _error, firma, explicacion) => ({
        id, estado_evaluacion: estado, razon_evaluacion: razon, porcentaje_match: porcentaje,
        firma_criterios_evaluacion: firma, explicacion_evaluacion: explicacion, fecha_evaluacion: '2026-01-01T00:00:00Z',
    }));
    const stack_tecnologico = perfil === PERFIL_NIVEL ? ['TypeScript'] : ['SQL', 'Git'].filter(nombre => nombre === perfil);
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, stack_tecnologico, perfil_profesional: `${perfil}.` });
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    if (duda) {
        const comprobar = async () => {
            const resumen = await comprobarPendiente(oferta, 60, duda);
            expect(resumen.por_confirmar).toBe(1);
            const guardada = ofertas.actualizarEvaluacion.mock.calls.at(-1)[7];
            expect(guardada.cumplidos).toEqual(conGit ? [git] : []);
            expect(guardada.no_cumplidos).toEqual([]);
            expect(guardada.por_confirmar).toEqual(expect.arrayContaining([expect.objectContaining({
                requisito: duda, tipo: duda === INSUFICIENTE ? 'desconocido' : 'obligatorio',
                evidencia_oferta: duda === INSUFICIENTE ? '' : SQL_PROPIO, evidencia_perfil: '',
            })]));
        };
        await comprobar();
        cache.buscarCache.mockResolvedValue(datos);
        await comprobar();
    } else {
        ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
        const resumen = await servicio.evaluarOfertasPendientes();
        expect(resumen).toMatchObject({ aprobadas: 1, rechazadas: 0, errores: 0, evaluadas: 1, procesadas: 1, pendientes: 0, estado: 'completado', mensaje_error: null });
        expect(resumen.detalle).toEqual([{ id: oferta.id, titulo: oferta.titulo, estado: 'aprobada', razon: datos.razon, error: false }]);
        const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
        expect(guardada.slice(1, 5)).toEqual(['aprobada', datos.razon, 60, null]);
        expect(explicacionSinHuella(guardada[7])).toEqual({ cumplidos: [cumplido], por_confirmar: [], exclusiones: [], no_cumplidos: [] });
        expect(lotes.finalizarLote).toHaveBeenLastCalledWith(80, 'completado');
    }
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

const TITULO_PROPIO = 'Licenciatura en Sistemas';
const RESIDENCIA_PROPIA = 'Residir en provincia Delta';
const GIT_CUMPLIDO = { ...item('Git'), evidencia_oferta: 'Git es obligatorio', evidencia_perfil: 'Git' };
const fuentesPersonales = [
    ['residencia', RESIDENCIA_PROPIA, `${RESIDENCIA_PROPIA} es obligatorio`, 'Resido actualmente en provincia Delta'],
    ['formación', TITULO_PROPIO, `${TITULO_PROPIO} es obligatoria`, `Obtuve la ${TITULO_PROPIO}`],
];

test.each([
    ...[
        ['Uso Angular 20.', 'aprobada'],
        ['Uso Angular v20.1 en proyectos web.', 'aprobada'],
        ['Planeo usar Angular 20.', 'pendiente'],
        ['Uso Angular 20 según un ejemplo.', 'pendiente'],
        ['Uso Angular 20%.', 'pendiente'],
        ['Uso Angular 20 %.', 'pendiente'],
        ['Uso Angular 20 %.', 'pendiente', 'Uso Angular 20.'],
        ['<q>Uso Angular 20.</q>', 'pendiente', 'Uso Angular 20.'],
    ].map(([perfil, estado, evidencia]) => ({ caso: `versión literal en perfil (${perfil}${evidencia ? ` / cita: ${evidencia}` : ''})`,
        descripcion: 'Angular es obligatorio.', perfil, stack_tecnologico: ['Angular'],
        dato: { ...item('Angular'), evidencia_oferta: 'Angular es obligatorio', evidencia_perfil: evidencia ?? perfil },
        estado, duda: estado === 'pendiente' ? 'Angular' : undefined })),
    ...['', '.'].flatMap(punto => [
        { caso: `aviso HTML en el mismo párrafo (${punto || 'sin punto'})`, descripcion: `<p><q>Rust es obligatorio${punto}</q> ${SQL_PROPIO}.</p>` },
        { caso: `perfil HTML en el mismo párrafo (${punto || 'sin punto'})`, perfil: `<p><q>Uso Rust${punto}</q> Domino SQL.</p>` },
        { caso: `perfil HTML en párrafos separados (${punto || 'sin punto'})`, perfil: `<p><q>Domino SQL${punto}</q></p><p>Domino SQL.</p>` },
        { caso: `predicado propio que empieza por el verbo (${punto || 'sin punto'})`,
            descripcion: `<p><q>Rust es obligatorio${punto}</q> Es obligatorio usar SQL.</p>`,
            dato: cumplimientoSql('obligatorio', 'Es obligatorio usar SQL', 'Domino SQL') },
    ]),
    { caso: 'el perfil retoma su voz después de introducir un ejemplo en q', perfil: '<p>Ejemplo: <q>Domino Rust.</q> Domino SQL.</p>' },
    { caso: 'inciso HTML conserva la negación continuada', perfil: 'No <q>como en el ejemplo.</q> Domino SQL.', estado: 'pendiente', duda: 'SQL' },
    { caso: 'SQL sólo citado en Markdown del perfil', perfil: '> Domino SQL.', estado: 'pendiente', duda: 'SQL' },
    { caso: 'SQL propio e idéntico después de cita Markdown en el perfil', perfil: '> Domino SQL.\n\nDomino SQL.' },
    { caso: 'cumplimiento sólo de otra vacante y sin respaldo', descripcion: `Para otra vacante: ${SQL_PROPIO}.`, estado: 'pendiente', duda: INSUFICIENTE },
    { caso: 'cumplimiento sólo citado y oferta completa', descripcion: `<q>${SQL_PROPIO}.</q>`, estado: 'pendiente', duda: INSUFICIENTE },
    { caso: 'cita SQL ajena con Git propio suficiente', descripcion: `<q>${SQL_PROPIO}</q> Git es obligatorio.`, conGit: true, esperados: [GIT_CUMPLIDO] },
    { caso: 'el cierre de blockquote sin espacio preserva Git propio',
        descripcion: `<blockquote>${TITULO_PROPIO} es obligatoria.</blockquote>Git es obligatorio.`,
        perfil: 'Uso Git.', dato: { ...GIT_CUMPLIDO, evidencia_perfil: 'Uso Git.' } },
    { caso: 'exclusión técnica sólo citada no bloquea Git propio', descripcion: '<q>Rust es obligatorio.</q> Git es obligatorio.',
        dato: { ...item('Rust'), evidencia_oferta: 'Rust es obligatorio', evidencia_perfil: 'No cuento con Rust' }, perfil: 'No cuento con Rust',
        categoria: 'exclusiones', conGit: true, esperados: [GIT_CUMPLIDO] },
    { caso: 'deseable y rótulo Junior no bloquean Git propio', descripcion: 'Desarrollador Junior: Git. Git es obligatorio. Se valora SQL.',
        conGit: true, categoria: 'por_confirmar', dato: { ...item('SQL', 'deseable'), evidencia_oferta: 'Se valora SQL' }, esperados: [GIT_CUMPLIDO], dudaDeseable: true },
    { caso: '59 % no se transforma en veto', porcentaje: 59, descripcion: `<q>Rust es obligatorio.</q> ${SQL_PROPIO}.`,
        categoria: 'por_confirmar', dato: item('Rust'), estado: 'rechazada', esperados: [] },
    { caso: 'respuesta legada sin explicación no se vuelve estructurada', sinDesglose: true, esperados: [] },
    ...fuentesPersonales.flatMap(([nombre, requisito, evidencia_oferta, evidencia_perfil]) => {
        const dato = { ...item(requisito), evidencia_oferta, evidencia_perfil };
        const ausencia = `No cuento con ${requisito}`;
        const datoAusente = { ...dato, evidencia_perfil: ausencia };
        return [
            { caso: `${nombre}: aviso y perfil propios tras q sin punto`, dato, descripcion: `<p><q>Ejemplo anterior</q> ${evidencia_oferta}.</p>`,
                perfil: `<p><q>${evidencia_perfil}</q> ${evidencia_perfil}.</p>` },
            { caso: `${nombre}: aviso y perfil propios tras cita idéntica en otro párrafo`, dato,
                descripcion: `> ${evidencia_oferta}.\n\n${evidencia_oferta}.`, perfil: `<blockquote>${evidencia_perfil}.</blockquote><p>${evidencia_perfil}.</p>` },
            { caso: `${nombre}: sólo citado en aviso no acredita cumplimiento`, dato, descripcion: `<blockquote>${evidencia_oferta}.</blockquote>`,
                perfil: evidencia_perfil, estado: 'pendiente', duda: INSUFICIENTE },
            { caso: `${nombre}: sólo citado en perfil no acredita cumplimiento`, dato, descripcion: `${evidencia_oferta}.`,
                perfil: `<q>${evidencia_perfil}</q>`, estado: 'pendiente', duda: requisito },
            { caso: `${nombre}: deseable citado no queda en cumplidos`, dato: { ...dato, tipo: 'deseable', evidencia_oferta: `Se valora: ${requisito}` },
                descripcion: `<q>Se valora: ${requisito}.</q> Git es obligatorio.`, perfil: evidencia_perfil, conGit: true, esperados: [GIT_CUMPLIDO] },
            { caso: `${nombre}: requisito propio sin dato en el perfil`, dato: { ...dato, evidencia_perfil: '' }, categoria: 'por_confirmar',
                descripcion: `${evidencia_oferta}.`, estado: 'pendiente', duda: requisito },
            { caso: `${nombre}: duda de otra vacante no bloquea evidencia propia`, dato, categoria: 'por_confirmar', conGit: true,
                descripcion: `Git es obligatorio.\nPara otra vacante: ${evidencia_oferta}.`, esperados: [GIT_CUMPLIDO] },
            { caso: `${nombre}: ausencia propia y obligación vigente vetan`, dato: datoAusente, categoria: 'exclusiones',
                descripcion: `<q>${evidencia_oferta}.</q> ${evidencia_oferta}.`, perfil: `<q>${ausencia}.</q> ${ausencia}.`, estado: 'rechazada', veto: requisito },
            { caso: `${nombre}: la ausencia no veta un requisito de equipo no acreditado`, dato: datoAusente, categoria: 'exclusiones',
                descripcion: `Para el equipo Gamma:\n- ${evidencia_oferta}.\nPara esta vacante:\nGit es obligatorio.`,
                perfil: `${ausencia}.\nUso Git.`, conGit: true, esperados: [GIT_CUMPLIDO], estado: 'pendiente', duda: requisito },
            { caso: `${nombre}: ausencia propia no veta requisito sólo citado`, dato: datoAusente, categoria: 'exclusiones',
                descripcion: `> ${evidencia_oferta}.\n\nGit es obligatorio.`, perfil: ausencia, conGit: true, esperados: [GIT_CUMPLIDO] },
            { caso: `${nombre}: ausencia citada no veta requisito propio`, dato: datoAusente, categoria: 'exclusiones',
                descripcion: `${evidencia_oferta}.`, perfil: `> ${ausencia}.`, estado: 'pendiente', duda: requisito },
        ];
    }),
    { caso: 'una exclusión académica sólo citada a alto puntaje no dispara error técnico', match: false,
        descripcion: `<q>${TITULO_PROPIO} es obligatoria.</q>`, perfil: `No cuento con ${TITULO_PROPIO}`,
        dato: { ...item(TITULO_PROPIO), evidencia_oferta: `${TITULO_PROPIO} es obligatoria`, evidencia_perfil: `No cuento con ${TITULO_PROPIO}` },
        categoria: 'exclusiones', estado: 'pendiente', duda: INSUFICIENTE },
    { caso: 'tecnicatura propia no equivale a licenciatura', descripcion: `${TITULO_PROPIO} es obligatoria.`, perfil: 'Obtuve la Tecnicatura en Sistemas.',
        dato: { ...item(TITULO_PROPIO), evidencia_oferta: `${TITULO_PROPIO} es obligatoria`, evidencia_perfil: 'Obtuve la Tecnicatura en Sistemas.' },
        estado: 'pendiente', duda: TITULO_PROPIO },
    { caso: 'un título citado no se infiere de cursada propia', descripcion: `Ser estudiante de ${TITULO_PROPIO} es obligatorio.\n> Se requiere ${TITULO_PROPIO}.`,
        perfil: `Soy estudiante de ${TITULO_PROPIO}.`, dato: { ...item(`Estudiante de ${TITULO_PROPIO}`),
            evidencia_oferta: `Ser estudiante de ${TITULO_PROPIO} es obligatorio`, evidencia_perfil: `Soy estudiante de ${TITULO_PROPIO}.` } },
    { caso: 'un título obligatorio propio sí se infiere junto a una cursada', descripcion: `<q>Texto de otro aviso</q> Ser estudiante de ${TITULO_PROPIO} es obligatorio.\nSe requiere ${TITULO_PROPIO}.`,
        perfil: `Soy estudiante de ${TITULO_PROPIO}.`, dato: { ...item(`Estudiante de ${TITULO_PROPIO}`),
            evidencia_oferta: `Ser estudiante de ${TITULO_PROPIO} es obligatorio`, evidencia_perfil: `Soy estudiante de ${TITULO_PROPIO}.` },
        estado: 'pendiente', duda: TITULO_PROPIO.toLowerCase(), conservarCumplido: true },
])('#131 procedencia: $caso', async ({ descripcion = `${SQL_PROPIO}.`, perfil = 'Domino SQL.', dato = cumplimientoSql('obligatorio', SQL_PROPIO, 'Domino SQL'),
    categoria = 'cumplidos', estado = 'aprobada', porcentaje = 60, match = porcentaje >= 60, duda, dudaDeseable, veto, conGit, esperados, sinDesglose,
    conservarCumplido, stack_tecnologico = conGit ? ['Git'] : [] }) => {
    const oferta = { ...ofertaBase, descripcion };
    const datos = { ...respuesta(categoria, dato), match, porcentaje };
    if (conGit) datos.explicacion.cumplidos.push(GIT_CUMPLIDO);
    if (sinDesglose) delete datos.explicacion;
    if (veto) datos.razon = `Incompatibilidad confirmada: ${veto}. Afinidad técnica estimada: ${porcentaje}%.`;
    const razon = duda ? `Pendiente de confirmación: ${duda}. Afinidad técnica estimada: ${porcentaje}%.`
        : porcentaje < 60 ? 'Bajo el umbral' : datos.razon;
    if (porcentaje < 60) datos.razon = razon;
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, stack_tecnologico, perfil_profesional: perfil });
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    ofertas.actualizarEvaluacion.mockImplementation(async (id, estado_evaluacion, razon_evaluacion, porcentaje_match, _error, _prioridad,
        firma_criterios_evaluacion, explicacion_evaluacion) => ({ id, estado_evaluacion, razon_evaluacion, porcentaje_match,
        firma_criterios_evaluacion, explicacion_evaluacion, fecha_evaluacion: '2026-01-01T00:00:00Z' }));

    for (const ruta of ['nueva', 'cache', 'reevaluación']) {
        const candidata = ruta === 'reevaluación' ? { ...oferta, evaluacion_error_mensaje: 'REEVALUACION_SOLICITADA' } : oferta;
        ofertas.obtenerOfertasPendientes.mockResolvedValue([candidata]);
        const resumen = await servicio.evaluarOfertasPendientes();
        const contadores = { evaluadas: 1, procesadas: 1, aprobadas: Number(estado === 'aprobada'), rechazadas: Number(estado === 'rechazada'),
            por_confirmar: Number(estado === 'pendiente'), bajo_umbral: Number(porcentaje < 60), errores: 0, pendientes: 0, porcentaje: 100 };
        expect(resumen).toMatchObject({ ...contadores, estado: 'completado', mensaje_error: null });
        expect(resumen.detalle).toEqual([{ id: oferta.id, titulo: oferta.titulo, estado, razon, error: false }]);
        const guardada = ofertas.actualizarEvaluacion.mock.calls.at(-1);
        expect(guardada.slice(0, 5)).toEqual([oferta.id, estado, razon, porcentaje, null]);
        expect(guardada[6]).toEqual(expect.any(String));
        expect(guardada[8]).toBe(descripcion);
        // Una respuesta sin desglose sólo guarda procedencia del veredicto; no inventa evidencia.
        if (sinDesglose) expect(guardada[7]).toEqual({ decision_binaria: true });
        const detalle = sinDesglose ? { cumplidos: [], por_confirmar: [], exclusiones: [], no_cumplidos: [] }
            : explicacionSinHuella(guardada[7]);
        expect(detalle.cumplidos).toEqual(esperados ?? (estado === 'aprobada' || conservarCumplido ? [dato] : []));
        expect(detalle.por_confirmar).toEqual(duda ? [expect.objectContaining({ requisito: duda, evidencia_perfil: '' })]
            : dudaDeseable ? [dato] : []);
        if (estado === 'pendiente') expect(guardada[7].hash_oferta).toEqual(expect.any(String));
        expect(detalle.exclusiones).toEqual(veto ? [expect.objectContaining({ requisito: veto, evidencia_oferta: dato.evidencia_oferta, evidencia_perfil: dato.evidencia_perfil })] : []);
        expect(detalle.no_cumplidos).toEqual(detalle.exclusiones);
        expect(lotes.actualizarProgreso).toHaveBeenLastCalledWith(80, expect.objectContaining(contadores));
        expect(lotes.finalizarLote).toHaveBeenLastCalledWith(80, 'completado');
        if (ruta === 'nueva') cache.buscarCache.mockResolvedValue(cache.guardarCache.mock.calls[0][3]);
    }
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(3);
    expect(cache.buscarCache).toHaveBeenCalledTimes(2);
    expect(cache.guardarCache).toHaveBeenCalledTimes(2);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);
    expect(pool.query).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
});

test('#131 reauditoría F4: preserva evidencia estructurada válida de TypeScript a nivel Junior', async () => {
    const evidencia = 'Experiencia en TypeScript a nivel Junior';
    const tecnica = { ...item('TypeScript'), evidencia_oferta: 'TypeScript a nivel Junior es un requisito indispensable', evidencia_perfil: evidencia };
    const sql = { ...item('SQL'), evidencia_oferta: 'SQL es obligatorio', evidencia_perfil: 'SQL' };
    const oferta = { ...ofertaBase, descripcion_completitud: 'parcial',
        descripcion: 'TypeScript a nivel Junior es un requisito indispensable. SQL es obligatorio.' };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, stack_tecnologico: ['SQL'],
        tecnologias_detalle: [
            { nombre: 'TypeScript', nivel: 'junior', evidencia },
            { nombre: 'SQL', nivel: 'junior', evidencia: 'SQL' },
        ] });
    const datos = { ...respuesta('cumplidos', tecnica), porcentaje: 60 };
    datos.explicacion.cumplidos.push(sql);
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ aprobadas: 1, rechazadas: 0, errores: 0 });
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
    expect(guardada.slice(1, 5)).toEqual(['aprobada', datos.razon, 60, null]);
    expect(guardada[7]).toMatchObject({ cumplidos: [tecnica, sql], por_confirmar: [], exclusiones: [], no_cumplidos: [] });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['deseable primero, dos cláusulas', false, ['deseable', 'obligatorio']],
    ['obligatorio primero, dos cláusulas', false, ['obligatorio', 'deseable']],
    ['deseable primero, misma obligación', true, ['deseable', 'obligatorio']],
    ['obligatorio primero, misma obligación', true, ['obligatorio', 'deseable']],
])('#131 reauditoría F3a: preserva obligación vigente sobre deseable (%s)', async (_caso, mismaCita, orden) => {
    const sql = { ...item('SQL'), evidencia_oferta: 'SQL es obligatorio', evidencia_perfil: 'SQL' };
    const oferta = { ...ofertaBase, descripcion_completitud: 'parcial',
        descripcion: `${mismaCita ? '' : 'Se valora TypeScript. '}TypeScript a nivel Junior es obligatorio. SQL es obligatorio.` };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, stack_tecnologico: ['SQL'], perfil_profesional: 'Trabajo con SQL.' });
    const entradas = {
        deseable: { ...item('TypeScript', 'deseable'), evidencia_oferta: mismaCita ? 'TypeScript a nivel Junior es obligatorio' : 'Se valora TypeScript' },
        obligatorio: { ...item('TypeScript', 'obligatorio'), evidencia_oferta: 'TypeScript a nivel Junior es obligatorio' },
    };
    const datos = { match: true, porcentaje: 60, razon: 'Afinidad técnica.', explicacion: {
        cumplidos: [sql], no_cumplidos: [], exclusiones: [], por_confirmar: orden.map(tipo => entradas[tipo]),
    } };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    const resumen = await comprobarPendiente(oferta, 60, 'TypeScript');
    expect(resumen.detalle[0].razon).toBe('Pendiente de confirmación: TypeScript. Afinidad técnica estimada: 60%.');
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
    expect(guardada[7].cumplidos).toEqual([sql]);
    expect(guardada[7].por_confirmar).toEqual(expect.arrayContaining([
        expect.objectContaining({ requisito: 'TypeScript', tipo: 'obligatorio', evidencia_oferta: 'TypeScript a nivel Junior es obligatorio', evidencia_perfil: '' }),
    ]));
    expect(guardada[7].por_confirmar).toHaveLength(mismaCita ? 1 : 2);
    expect(guardada[7].exclusiones).toEqual([]);
    expect(guardada[7].no_cumplidos).toEqual([]);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test('#131 reauditoría F3a: sólo el deseable aprueba al 60% sin bloqueo', async () => {
    const sql = { ...item('SQL'), evidencia_oferta: 'SQL es obligatorio', evidencia_perfil: 'SQL' };
    const deseable = { ...item('TypeScript', 'deseable'), evidencia_oferta: 'Se valora TypeScript' };
    const oferta = { ...ofertaBase, descripcion_completitud: 'parcial', descripcion: 'Se valora TypeScript. SQL es obligatorio.' };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, stack_tecnologico: ['SQL'], perfil_profesional: 'Trabajo con SQL.' });
    const datos = { match: true, porcentaje: 60, razon: 'Afinidad técnica.', explicacion: {
        cumplidos: [sql], no_cumplidos: [], exclusiones: [], por_confirmar: [deseable],
    } };
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ aprobadas: 1, rechazadas: 0, errores: 0 });
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
    expect(guardada.slice(1, 5)).toEqual(['aprobada', datos.razon, 60, null]);
    expect(guardada[7]).toMatchObject({ cumplidos: [sql], por_confirmar: [deseable], exclusiones: [], no_cumplidos: [] });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['C# en cumplidos', 'C#', 'C# a nivel Junior es obligatorio', 'cumplidos', 'Junior'],
    ['C# en por_confirmar', 'C#', 'C# a nivel Junior es obligatorio', 'por_confirmar', ''],
    ['C++ en cumplidos', 'C++', 'C++ a nivel Junior es obligatorio', 'cumplidos', 'Junior'],
    ['C++ en por_confirmar', 'C++', 'C++ a nivel Junior es obligatorio', 'por_confirmar', ''],
])('#131 reauditoría F3b: preserva puntuación significativa de %s', async (_caso, esperado, clausula, categoria, evidencia_perfil) => {
    const nivel = { ...item('Junior'), evidencia_oferta: 'Junior', evidencia_perfil };
    const sql = { ...item('SQL'), evidencia_oferta: 'SQL es obligatorio', evidencia_perfil: 'SQL' };
    const oferta = { ...ofertaBase, descripcion_completitud: 'parcial', descripcion: `${clausula}. SQL es obligatorio.` };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, nivel_real_seniority: 'Junior',
        stack_tecnologico: ['SQL'], perfil_profesional: 'Trabajo con SQL.' });
    const datos = { ...respuesta(categoria, nivel), porcentaje: 60 };
    datos.explicacion.cumplidos.push(sql);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    const resumen = await comprobarPendiente(oferta, 60, esperado);
    expect(resumen.detalle[0].razon).toBe(`Pendiente de confirmación: ${esperado}. Afinidad técnica estimada: 60%.`);
    expect(ofertas.actualizarEvaluacion.mock.calls[0][7]).toMatchObject({
        cumplidos: [sql],
        por_confirmar: [expect.objectContaining({ requisito: esperado, tipo: 'obligatorio', evidencia_oferta: clausula, evidencia_perfil: '' })],
        exclusiones: [],
        no_cumplidos: [],
    });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['equipo ajeno y propio en cumplidos', 'La vacante corresponde al equipo Delta.\nPara el equipo Gamma:\n- TYPESCRIPT Junior es obligatorio.\nPara el equipo Delta:\n- TypeScript Junior es obligatorio.\nSQL es obligatorio.', 'cumplidos', 'Junior'],
    ['equipo ajeno y propio en por_confirmar', 'La vacante corresponde al equipo Delta.\nPara el equipo Gamma:\n- TYPESCRIPT Junior es obligatorio.\nPara el equipo Delta:\n- TypeScript Junior es obligatorio.\nSQL es obligatorio.', 'por_confirmar', ''],
    ['otra vacante y actual en cumplidos', 'Para otra vacante:\n- TYPESCRIPT Junior es obligatorio.\nPara esta vacante:\n- TypeScript Junior es obligatorio.\nSQL es obligatorio.', 'cumplidos', 'Junior'],
    ['otra vacante y actual en por_confirmar', 'Para otra vacante:\n- TYPESCRIPT Junior es obligatorio.\nPara esta vacante:\n- TypeScript Junior es obligatorio.\nSQL es obligatorio.', 'por_confirmar', ''],
])('#131 reauditoría F3b: recupera literal del bloque vigente (%s)', async (_caso, descripcion, categoria, evidencia_perfil) => {
    const nivel = { ...item('Junior'), evidencia_oferta: 'Junior', evidencia_perfil };
    const sql = { ...item('SQL'), evidencia_oferta: 'SQL es obligatorio', evidencia_perfil: 'SQL' };
    const oferta = { ...ofertaBase, descripcion_completitud: 'parcial', descripcion };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, nivel_real_seniority: 'Junior',
        stack_tecnologico: ['SQL'], perfil_profesional: 'Trabajo con SQL.' });
    const datos = { ...respuesta(categoria, nivel), porcentaje: 60 };
    datos.explicacion.cumplidos.push(sql);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    const resumen = await comprobarPendiente(oferta, 60, 'TypeScript');
    expect(resumen.detalle[0].razon).toBe('Pendiente de confirmación: TypeScript. Afinidad técnica estimada: 60%.');
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0][7];
    expect(guardada.cumplidos).toEqual([sql]);
    expect(guardada.por_confirmar).toHaveLength(1);
    expect(guardada.por_confirmar[0]).toEqual(expect.objectContaining({
        requisito: 'TypeScript',
        tipo: 'obligatorio',
        evidencia_oferta: 'TypeScript Junior es obligatorio',
        evidencia_perfil: '',
    }));
    expect(guardada.por_confirmar[0].requisito).not.toBe('TYPESCRIPT');
    expect(guardada.por_confirmar[0].evidencia_oferta).not.toContain('TYPESCRIPT');
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['obligatorio básico sin nivel', 'TypeScript es obligatorio. TypeScript a nivel Junior es obligatorio. SQL es obligatorio.',
        { ...item('TypeScript', 'obligatorio'), evidencia_oferta: 'TypeScript es obligatorio', evidencia_perfil: 'TypeScript' },
        'Trabajo con TypeScript. SQL.', false],
    ['deseable básico sin nivel', 'Se valora TypeScript. TypeScript a nivel Junior es obligatorio. SQL es obligatorio.',
        { ...item('TypeScript', 'deseable'), evidencia_oferta: 'Se valora TypeScript', evidencia_perfil: 'TypeScript' },
        'Trabajo con TypeScript. SQL.', false],
    ['duplicado realmente acreditado con nivel', 'TypeScript a nivel Junior es obligatorio. SQL es obligatorio.',
        { ...item('TypeScript', 'obligatorio'), evidencia_oferta: 'TypeScript a nivel Junior es obligatorio', evidencia_perfil: 'Domino TypeScript a nivel Junior' },
        'Domino TypeScript a nivel Junior. SQL.', true],
])('#131 reauditoría F3a: sólo descarta duda reatribuida cuando el nivel obligatorio está acreditado (%s)', async (_caso, descripcion, cumplidoTs, perfilProfesional, aprueba) => {
    const sql = { ...item('SQL'), evidencia_oferta: 'SQL es obligatorio', evidencia_perfil: 'SQL' };
    const nivel = { ...item('Junior'), evidencia_oferta: 'Junior', evidencia_perfil: '' };
    const oferta = { ...ofertaBase, descripcion_completitud: 'parcial', descripcion };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, stack_tecnologico: ['TypeScript', 'SQL'], perfil_profesional: perfilProfesional });
    const datos = { match: true, porcentaje: 60, razon: 'Afinidad técnica.', explicacion: {
        cumplidos: [cumplidoTs, sql], no_cumplidos: [], exclusiones: [], por_confirmar: [nivel],
    } };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    if (aprueba) {
        ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
        expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ aprobadas: 1, rechazadas: 0, errores: 0 });
        const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
        expect(guardada.slice(1, 5)).toEqual(['aprobada', datos.razon, 60, null]);
        expect(guardada[7]).toMatchObject({ cumplidos: [cumplidoTs, sql], por_confirmar: [], exclusiones: [], no_cumplidos: [] });
    } else {
        const resumen = await comprobarPendiente(oferta, 60, 'TypeScript');
        expect(resumen.detalle[0].razon).toBe('Pendiente de confirmación: TypeScript. Afinidad técnica estimada: 60%.');
        expect(ofertas.actualizarEvaluacion.mock.calls[0][7]).toMatchObject({
            cumplidos: [cumplidoTs, sql],
            por_confirmar: [expect.objectContaining({ requisito: 'TypeScript', tipo: 'obligatorio', evidencia_oferta: 'TypeScript a nivel Junior es obligatorio', evidencia_perfil: '' })],
            exclusiones: [],
            no_cumplidos: [],
        });
    }
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['C# con C++', 'C#', 'C++', false],
    ['C++ con C#', 'C++', 'C#', false],
    ['C# con C', 'C#', 'C', false],
    ['C con C#', 'C', 'C#', false],
    ['C++ con C', 'C++', 'C', false],
    ['C con C++', 'C', 'C++', false],
    ['C# con cita falsa frente a perfil C++', 'C#', 'C++', false, 'Domino C# a nivel Junior'],
    ['C# exacto', 'C#', 'C#', true],
    ['C++ exacto', 'C++', 'C++', true],
    ['C exacto', 'C', 'C', true],
])('#131 reauditoría F3b: conserva identidad simbólica al acreditar (%s)', async (_caso, tecOferta, tecPerfil, aprueba, citaFalsa = null) => {
    const evidencia_oferta = `${tecOferta} a nivel Junior es obligatorio`;
    const evidencia_perfil = citaFalsa ?? `Domino ${tecPerfil} a nivel Junior`;
    const tecnica = { ...item(tecOferta), evidencia_oferta, evidencia_perfil };
    const sql = { ...item('SQL'), evidencia_oferta: 'SQL es obligatorio', evidencia_perfil: 'SQL' };
    const oferta = { ...ofertaBase, descripcion_completitud: 'parcial', descripcion: `${evidencia_oferta}. SQL es obligatorio.` };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, stack_tecnologico: ['SQL', tecPerfil],
        perfil_profesional: `Domino ${tecPerfil} a nivel Junior. SQL.` });
    const datos = { ...respuesta('cumplidos', tecnica), porcentaje: 60 };
    datos.explicacion.cumplidos.push(sql);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    if (aprueba) {
        ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
        expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ aprobadas: 1, rechazadas: 0, errores: 0 });
        const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
        expect(guardada.slice(1, 5)).toEqual(['aprobada', datos.razon, 60, null]);
        expect(guardada[7]).toMatchObject({ cumplidos: [tecnica, sql], por_confirmar: [], exclusiones: [], no_cumplidos: [] });
    } else {
        const resumen = await comprobarPendiente(oferta, 60, tecOferta);
        expect(resumen.detalle[0].razon).toBe(`Pendiente de confirmación: ${tecOferta}. Afinidad técnica estimada: 60%.`);
        expect(ofertas.actualizarEvaluacion.mock.calls[0][7]).toMatchObject({
            cumplidos: [sql],
            por_confirmar: [expect.objectContaining({ requisito: tecOferta, tipo: 'obligatorio', evidencia_oferta, evidencia_perfil: '' })],
            exclusiones: [],
            no_cumplidos: [],
        });
    }
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['80% cruce con nivel C# vs ausencia C++ a nivel Junior', 80, 'C# a nivel Junior es obligatorio. SQL es obligatorio.', 'C# a nivel Junior', 'C# a nivel Junior es obligatorio', { conocimientos_ausentes: ['C++ a nivel Junior'] }, false, null],
    ['50% cruce con nivel C# vs ausencia C++ a nivel Junior', 50, 'C# a nivel Junior es obligatorio. SQL es obligatorio.', 'C# a nivel Junior', 'C# a nivel Junior es obligatorio', { conocimientos_ausentes: ['C++ a nivel Junior'] }, false, null],
    ['80% cruce req C# con nivel vs ausencia C++ a nivel Junior', 80, 'C# a nivel Junior es obligatorio. SQL es obligatorio.', 'C#', 'C# a nivel Junior es obligatorio', { conocimientos_ausentes: ['C++ a nivel Junior'] }, false, null],
    ['50% cruce req C# con nivel vs ausencia C++ a nivel Junior', 50, 'C# a nivel Junior es obligatorio. SQL es obligatorio.', 'C#', 'C# a nivel Junior es obligatorio', { conocimientos_ausentes: ['C++ a nivel Junior'] }, false, null],
    ['80% cruce sin nivel C# vs ausencia C++', 80, 'C# es obligatorio. SQL es obligatorio.', 'C#', 'C# es obligatorio', { conocimientos_ausentes: ['C++'] }, false, null],
    ['50% cruce sin nivel C# vs ausencia C++', 50, 'C# es obligatorio. SQL es obligatorio.', 'C#', 'C# es obligatorio', { conocimientos_ausentes: ['C++'] }, false, null],
    ['80% cruce sin nivel C# vs ausencia C', 80, 'C# es obligatorio. SQL es obligatorio.', 'C#', 'C# es obligatorio', { conocimientos_ausentes: ['C'] }, false, null],
    ['50% cruce sin nivel C# vs limitación literal C++', 50, 'C# es obligatorio. SQL es obligatorio.', 'C#', 'C# es obligatorio', { limitaciones_explicitas: 'No tengo C++.' }, false, null],
    ['80% ausencia exacta C++ con nivel', 80, 'C++ a nivel Junior es obligatorio. SQL es obligatorio.', 'C++', 'C++ a nivel Junior es obligatorio', { conocimientos_ausentes: ['C++ a nivel Junior'] }, true, 'C++ a nivel Junior'],
    ['50% ausencia exacta C++ con nivel', 50, 'C++ a nivel Junior es obligatorio. SQL es obligatorio.', 'C++', 'C++ a nivel Junior es obligatorio', { conocimientos_ausentes: ['C++ a nivel Junior'] }, true, 'C++ a nivel Junior'],
    ['80% ausencia exacta C++ sin nivel aunque C# esté en stack', 80, 'C++ es obligatorio. SQL es obligatorio.', 'C++', 'C++ es obligatorio', { stack_tecnologico: ['SQL', 'C#'], conocimientos_ausentes: ['C++'] }, true, 'C++'],
    ['50% ausencia exacta C++ sin nivel aunque C# esté en stack', 50, 'C++ es obligatorio. SQL es obligatorio.', 'C++', 'C++ es obligatorio', { stack_tecnologico: ['SQL', 'C#'], conocimientos_ausentes: ['C++'] }, true, 'C++'],
    ['80% ausencia exacta C# sin nivel', 80, 'C# es obligatorio. SQL es obligatorio.', 'C#', 'C# es obligatorio', { conocimientos_ausentes: ['C#'] }, true, 'C#'],
    ['50% ausencia exacta C# sin nivel', 50, 'C# es obligatorio. SQL es obligatorio.', 'C#', 'C# es obligatorio', { conocimientos_ausentes: ['C#'] }, true, 'C#'],
])('#131 reauditoría F3b: identidad simbólica en ruta de incompatibilidad (%s)', async (_caso, porcentaje, descripcion, requisito, evidencia_oferta, perfilExtra, esVeto, evidenciaEsperada) => {
    const sql = { ...item('SQL'), evidencia_oferta: 'SQL es obligatorio', evidencia_perfil: 'SQL' };
    const exclusion = { ...item(requisito), evidencia_oferta, evidencia_perfil: esVeto ? '' : 'C++ a nivel Junior' };
    const oferta = { ...ofertaBase, descripcion_completitud: 'parcial', descripcion };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, stack_tecnologico: ['SQL'], perfil_profesional: 'Trabajo con SQL.', ...perfilExtra });
    const datos = { match: false, porcentaje, razon: 'Incompatibilidad técnica.', explicacion: {
        cumplidos: [sql], no_cumplidos: [], exclusiones: [exclusion], por_confirmar: [],
    } };
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    const resumen = await servicio.evaluarOfertasPendientes();
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
    if (esVeto) {
        expect(resumen).toMatchObject({ aprobadas: 0, rechazadas: 1, pendientes: 0, errores: 0 });
        expect(guardada.slice(1, 5)).toEqual([
            'rechazada', `Incompatibilidad confirmada: ${requisito}. Afinidad técnica estimada: ${porcentaje}%.`, porcentaje, null,
        ]);
        const veto = { ...exclusion, evidencia_perfil: evidenciaEsperada, explicacion: 'Incompatibilidad respaldada por una ausencia declarada del candidato.' };
        expect(guardada[7]).toMatchObject({ cumplidos: [sql], no_cumplidos: [veto], exclusiones: [veto], por_confirmar: [] });
    } else if (porcentaje >= 60) {
        expect(resumen).toMatchObject({ aprobadas: 0, rechazadas: 0, pendientes: 0, errores: 0 });
        expect(guardada.slice(1, 5)).toEqual([
            'pendiente', `Pendiente de confirmación: ${requisito}. Afinidad técnica estimada: ${porcentaje}%.`, porcentaje, null,
        ]);
        expect(guardada[7]).toMatchObject({
            cumplidos: [sql],
            no_cumplidos: [],
            exclusiones: [],
            por_confirmar: [expect.objectContaining({ requisito, tipo: 'obligatorio', evidencia_oferta, evidencia_perfil: '' })],
        });
    } else {
        expect(resumen).toMatchObject({ aprobadas: 0, rechazadas: 1, pendientes: 0, errores: 0 });
        expect(guardada.slice(1, 5)).toEqual([
            'rechazada', `Afinidad técnica estimada: ${porcentaje}% (por debajo del umbral del 60%).`, porcentaje, null,
        ]);
        expect(guardada[7]).toMatchObject({
            cumplidos: [sql],
            no_cumplidos: [],
            exclusiones: [],
            por_confirmar: [expect.objectContaining({ requisito, tipo: 'obligatorio', evidencia_oferta, evidencia_perfil: '' })],
        });
    }
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test('#131 reauditoría F3b: ausencia de C++ no bloquea cumplimiento de C#', async () => {
    const cs = { ...item('C#'), evidencia_oferta: 'C# es obligatorio', evidencia_perfil: 'C#' };
    const sql = { ...item('SQL'), evidencia_oferta: 'SQL es obligatorio', evidencia_perfil: 'SQL' };
    const oferta = { ...ofertaBase, descripcion_completitud: 'parcial', descripcion: 'C# es obligatorio. SQL es obligatorio.' };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, stack_tecnologico: ['SQL', 'C#'],
        conocimientos_ausentes: ['C++'], perfil_profesional: 'Trabajo con C#. SQL.' });
    const datos = { match: true, porcentaje: 80, razon: 'Cumple C# y SQL.', explicacion: {
        cumplidos: [cs, sql], no_cumplidos: [], exclusiones: [], por_confirmar: [],
    } };
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ aprobadas: 1, rechazadas: 0, errores: 0 });
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
    expect(guardada.slice(1, 5)).toEqual(['aprobada', datos.razon, 80, null]);
    expect(guardada[7]).toMatchObject({ cumplidos: [cs, sql], no_cumplidos: [], exclusiones: [], por_confirmar: [] });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([
    ['80% obligación cruzada C#/C++ con cita inexistente', 80, 'C# es obligatorio. El equipo utiliza C++ en tareas internas. SQL es obligatorio.', 'C++ es obligatorio', 'C++', false],
    ['50% obligación cruzada C#/C++ con cita inexistente', 50, 'C# es obligatorio. El equipo utiliza C++ en tareas internas. SQL es obligatorio.', 'C++ es obligatorio', 'C++', false],
    ['80% obligación cruzada C#/C++ con cita corta C++', 80, 'C# es obligatorio. El equipo utiliza C++ en tareas internas. SQL es obligatorio.', 'C++', 'C++', false],
    ['50% obligación cruzada C#/C++ con cita corta C++', 50, 'C# es obligatorio. El equipo utiliza C++ en tareas internas. SQL es obligatorio.', 'C++', 'C++', false],
    ['80% obligación en bloque Para otra vacante', 80, 'Para otra vacante:\n- C++ es obligatorio.\nPara esta vacante:\n- SQL es obligatorio.', 'C++ es obligatorio', 'C++', false],
    ['50% obligación en bloque Para otra vacante', 50, 'Para otra vacante:\n- C++ es obligatorio.\nPara esta vacante:\n- SQL es obligatorio.', 'C++ es obligatorio', 'C++', false],
    ['80% obligación explícita de C++ en vacante vigente', 80, 'C# es obligatorio. C++ es obligatorio. SQL es obligatorio.', 'C++ es obligatorio', '', true],
    ['50% obligación explícita de C++ en vacante vigente', 50, 'C# es obligatorio. C++ es obligatorio. SQL es obligatorio.', 'C++ es obligatorio', '', true],
])('#131 reauditoría F3b: ocurrencia vigente única en vetos (%s)', async (_caso, porcentaje, descripcion, evidencia_oferta, evidenciaPerfilModelo, esVeto) => {
    const sql = { ...item('SQL'), evidencia_oferta: 'SQL es obligatorio', evidencia_perfil: 'SQL' };
    const exclusion = { ...item('C++'), evidencia_oferta, evidencia_perfil: evidenciaPerfilModelo };
    const oferta = { ...ofertaBase, descripcion_completitud: 'parcial', descripcion };
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, stack_tecnologico: ['SQL'],
        conocimientos_ausentes: ['C++'], perfil_profesional: 'Trabajo con SQL.' });
    const datos = { match: false, porcentaje, razon: 'Incompatibilidad técnica.', explicacion: {
        cumplidos: [sql], no_cumplidos: [], exclusiones: [exclusion], por_confirmar: [],
    } };
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    const resumen = await servicio.evaluarOfertasPendientes();
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
    if (esVeto) {
        expect(resumen).toMatchObject({ aprobadas: 0, rechazadas: 1, pendientes: 0, errores: 0 });
        expect(guardada.slice(1, 5)).toEqual([
            'rechazada', `Incompatibilidad confirmada: C++. Afinidad técnica estimada: ${porcentaje}%.`, porcentaje, null,
        ]);
        const veto = { ...exclusion, evidencia_perfil: 'C++', explicacion: 'Incompatibilidad respaldada por una ausencia declarada del candidato.' };
        expect(guardada[7]).toMatchObject({ cumplidos: [sql], no_cumplidos: [veto], exclusiones: [veto], por_confirmar: [] });
    } else if (porcentaje >= 60) {
        expect(resumen).toMatchObject({ aprobadas: 0, rechazadas: 0, pendientes: 0, errores: 0 });
        expect(guardada.slice(1, 5)).toEqual([
            'pendiente', `Pendiente de confirmación: C++. Afinidad técnica estimada: ${porcentaje}%.`, porcentaje, null,
        ]);
        expect(guardada[7]).toMatchObject({
            cumplidos: [sql],
            no_cumplidos: [],
            exclusiones: [],
            por_confirmar: [expect.objectContaining({ requisito: 'C++', tipo: 'obligatorio', evidencia_oferta: '', evidencia_perfil: '' })],
        });
    } else {
        expect(resumen).toMatchObject({ aprobadas: 0, rechazadas: 1, pendientes: 0, errores: 0 });
        expect(guardada.slice(1, 5)).toEqual([
            'rechazada', `Afinidad técnica estimada: ${porcentaje}% (por debajo del umbral del 60%).`, porcentaje, null,
        ]);
        expect(guardada[7]).toMatchObject({
            cumplidos: [sql],
            no_cumplidos: [],
            exclusiones: [],
            por_confirmar: [expect.objectContaining({ requisito: 'C++', tipo: 'obligatorio', evidencia_oferta: '', evidencia_perfil: '' })],
        });
    }
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

const USO_INTERNO_Y_OBLIGACION = 'El equipo usa C++ en tareas internas y C# es obligatorio';
const OBLIGACION_Y_USO_INTERNO = 'Es obligatorio utilizar C# aunque el equipo use C++';
const OBLIGATORIO_SOLO_PARA_SOPORTE = 'C++ es requisito excluyente sólo si el puesto es de soporte';
const OBLIGATORIO_SALVO_DESARROLLO = 'C++ es requisito excluyente salvo para desarrollo web';
const CONDICION_CONTIGUA = 'El requisito de C++ aplica sólo si el puesto es de soporte';
const REQUISITO_CXX = 'C++ es requisito excluyente';
const VACANTE_DESARROLLO = 'Esta vacante es para desarrollo web';
const EQUIPO_DELTA_HTML = '<p>La vacante corresponde al equipo Delta.</p>';
const REQUISITO_EQUIPO_DELTA_HTML = '<p>Para el equipo Delta, C++ es obligatorio.</p>';
const DOS_PARRAFOS_DEL_ITEM = `<ul><li><p>${REQUISITO_CXX}.</p><p>${CONDICION_CONTIGUA}.</p></li></ul>`;

test.each([
    ['uso interno antes del obligatorio', 80, USO_INTERNO_Y_OBLIGACION, 'C++', false],
    ['uso interno después del obligatorio', 80, OBLIGACION_Y_USO_INTERNO, 'C++', false],
    ['uso interno bajo umbral', 50, USO_INTERNO_Y_OBLIGACION, 'C++', false],
    ['obligación individual', 80, 'C++ es obligatorio', 'C++', true],
    ['obligación individual bajo umbral', 50, 'C++ es obligatorio', 'C++', true],
    ['lista obligatoria', 80, 'C# y C++ son obligatorios', 'C++', true],
    ['lista obligatoria bajo umbral', 50, 'C# y C++ son obligatorios', 'C++', true],
    ['obligatoriedad plural antepuesta', 80, 'Son obligatorios C# y C++', 'C++', true],
    ['lista de requisitos obligatorios', 80, 'C# y C++ son requisitos obligatorios', 'C++', true],
    ['requisito excluyente nominal', 80, 'C++ es requisito excluyente', 'C++', true],
    ['manejo obligatorio antepuesto', 80, 'Es obligatorio el manejo de C++', 'C++', true],
    ['obligatoriedad plural antepuesta bajo umbral', 50, 'Son obligatorios C# y C++', 'C++', true],
    ['lista de requisitos obligatorios bajo umbral', 50, 'C# y C++ son requisitos obligatorios', 'C++', true],
    ['requisito nominal de otro predicado no se presta', 80,
        'El equipo usa C++ en tareas internas y C# es requisito excluyente', 'C++', false],
    ['manejo obligatorio de otro predicado no se presta', 80,
        'Es obligatorio el manejo de C# aunque el equipo use C++', 'C++', false],
    ['condición de soporte no aplica a desarrollo', 80,
        `${OBLIGATORIO_SOLO_PARA_SOPORTE}. Esta vacante es para desarrollo web`, 'C++', false],
    ['condición de soporte no aplica a desarrollo bajo umbral', 50,
        `${OBLIGATORIO_SOLO_PARA_SOPORTE}. Esta vacante es para desarrollo web`, 'C++', false],
    ['condición de soporte acreditada', 80,
        `${OBLIGATORIO_SOLO_PARA_SOPORTE}. Esta vacante es para soporte`, 'C++', true],
    ['condición de soporte acreditada bajo umbral', 50,
        `${OBLIGATORIO_SOLO_PARA_SOPORTE}. Esta vacante es para soporte`, 'C++', true],
    ['condición de soporte sin rol acreditado', 80, OBLIGATORIO_SOLO_PARA_SOPORTE, 'C++', false],
    ['condición de soporte con roles contradictorios', 80,
        `${OBLIGATORIO_SOLO_PARA_SOPORTE}. Esta vacante es para soporte. Esta vacante es para desarrollo web`, 'C++', false],
    ['condición de soporte tras pero no se pierde', 80,
        'C++ es requisito excluyente, pero sólo si el puesto es de soporte. Esta vacante es para desarrollo web', 'C++', false],
    ['excepción salvo aplica al rol vigente', 80,
        `${OBLIGATORIO_SALVO_DESARROLLO}. Esta vacante es para desarrollo web`, 'C++', false],
    ['excepción salvo no se descarta sólo por un rótulo distinto', 80,
        `${OBLIGATORIO_SALVO_DESARROLLO}. Esta vacante es para programación web`, 'C++', false],
    ['excepción salvo descartada explícitamente', 80,
        `${OBLIGATORIO_SALVO_DESARROLLO}. Esta vacante es para soporte, no para desarrollo web`, 'C++', true],
    ['excepción no acreditada a menos que', 80,
        'C++ es requisito excluyente a menos que cambie el proyecto. Esta vacante es para soporte', 'C++', false],
    ['atribución de rol no sale de otra vacante', 80,
        `${OBLIGATORIO_SOLO_PARA_SOPORTE}\nPara otra vacante:\nEsta vacante es para soporte`, 'C++', false],
    ['atribución de rol no sale de una cita de ejemplo', 80,
        `${OBLIGATORIO_SOLO_PARA_SOPORTE}\nEjemplo de anuncio anterior:\n«Esta vacante es para soporte»`, 'C++', false],
    ['atribución de rol no usa el descarte de una cita de ejemplo', 80,
        `${OBLIGATORIO_SALVO_DESARROLLO}\nEjemplo de anuncio anterior:\n«Esta vacante es para soporte, no para desarrollo web»`, 'C++', false],
    ['atribución de rol no usa un ejemplo sin comillas', 80,
        `${OBLIGATORIO_SOLO_PARA_SOPORTE}\nEjemplo de anuncio anterior:\nEsta vacante es para soporte`, 'C++', false],
    ['atribución de formato excluye un rol dentro de blockquote HTML', 80,
        `${OBLIGATORIO_SOLO_PARA_SOPORTE}.\n<blockquote>\nEsta vacante es para soporte\n</blockquote>`, 'C++', false],
    ['atribución de formato recupera el rol propio tras un blockquote HTML', 80,
        `<p>${OBLIGATORIO_SOLO_PARA_SOPORTE}</p><blockquote><p>${VACANTE_DESARROLLO}</p></blockquote><p>Esta vacante es para soporte</p>`, 'C++', true],
    ['atribución de formato admite el rol propio en un párrafo HTML', 80,
        `<p>${OBLIGATORIO_SOLO_PARA_SOPORTE}</p><p>Esta vacante es para soporte</p>`, 'C++', true],
    ['atribución de formato cierra el origen citado al cerrar el blockquote', 80,
        `<p>${OBLIGATORIO_SOLO_PARA_SOPORTE}</p><blockquote><p>«${VACANTE_DESARROLLO}</p></blockquote><p>Esta vacante es para soporte</p>`, 'C++', true],
    ['atribución de rol no usa una cita Markdown', 80,
        `${OBLIGATORIO_SOLO_PARA_SOPORTE}.\n> Esta vacante es para soporte`, 'C++', false],
    ['atribución de rol conserva el alcance explícito del predicado vigente', 80,
        'Para otra vacante:\nRust es obligatorio.\nPara esta vacante, C++ es obligatorio.', 'C++', true],
    ['atribución de rol no invalida una tecnología entre comillas en una obligación propia', 80,
        '«C++» es requisito excluyente', 'C++', true],
    ['atribución de rol retoma con un encabezado vigente inequívoco', 80,
        `${OBLIGATORIO_SOLO_PARA_SOPORTE}\nPara otra vacante:\nEsta vacante es para desarrollo web\nPara esta vacante:\nEsta vacante es para soporte`, 'C++', true],
    ['condición contigua del mismo requisito rige la oferta', 80,
        `C++ es requisito excluyente. ${CONDICION_CONTIGUA}. Esta vacante es para desarrollo web`, 'C++', false],
    ['condición contigua del mismo requisito bajo umbral', 50,
        `C++ es requisito excluyente. ${CONDICION_CONTIGUA}. Esta vacante es para desarrollo web`, 'C++', false],
    ['condición contigua del mismo requisito tras espacio no separable', 80,
        `C++ es requisito excluyente.\u00a0${CONDICION_CONTIGUA}. Esta vacante es para desarrollo web`, 'C++', false],
    ['condición contigua del mismo requisito se acredita', 80,
        `C++ es requisito excluyente. ${CONDICION_CONTIGUA}. Esta vacante es para soporte`, 'C++', true],
    ['condición contigua de C# no limita el requisito de C++', 80,
        'C++ es requisito excluyente. El requisito de C# aplica sólo si el puesto es de soporte. Esta vacante es para desarrollo web', 'C++', true],
    ['condición contigua se vincula mediante una sigla declarada en la obligación', 80,
        'Active Directory (AD) es requisito excluyente. El requisito de Active Directory aplica sólo si el puesto es de soporte. Esta vacante es para desarrollo web', 'AD', false],
    ['condición contigua no infiere una sigla que no está declarada', 80,
        'AD es requisito excluyente. El requisito de Active Directory aplica sólo si el puesto es de soporte. Esta vacante es para desarrollo web', 'AD', true],
    ['condición contigua de otra vacante no limita el requisito vigente', 80,
        `C++ es requisito excluyente.\nPara otra vacante:\n${CONDICION_CONTIGUA}`, 'C++', true],
    ['condición contigua conserva el encabezado vigente de su propia línea', 80,
        `Para otra vacante:\nRust es obligatorio.\nPara esta vacante: C++ es requisito excluyente. ${CONDICION_CONTIGUA}.\nPara esta vacante:\nEsta vacante es para desarrollo web`, 'C++', false],
    ['condición contigua citada no limita el requisito vigente', 80,
        `C++ es requisito excluyente. «${CONDICION_CONTIGUA}». Esta vacante es para desarrollo web`, 'C++', true],
    ['condición contigua no se une atravesando otra oración', 80,
        `C++ es requisito excluyente. Desarrollamos un portal público. ${CONDICION_CONTIGUA}. Esta vacante es para desarrollo web`, 'C++', true],
    ['formato de viñetas conserva la condición', 80,
        `- ${REQUISITO_CXX}\n- ${CONDICION_CONTIGUA}\n\n${VACANTE_DESARROLLO}`, 'C++', false],
    ['formato de viñetas conserva la condición bajo umbral', 50,
        `- ${REQUISITO_CXX}\n- ${CONDICION_CONTIGUA}\n\n${VACANTE_DESARROLLO}`, 'C++', false],
    ['formato de énfasis Markdown no corta la condición en prosa', 80,
        `${REQUISITO_CXX}. **${CONDICION_CONTIGUA}**. ${VACANTE_DESARROLLO}`, 'C++', false],
    ['formato de viñetas con énfasis Markdown conserva la condición', 80,
        `- **${REQUISITO_CXX}**\n- **${CONDICION_CONTIGUA}**\n\n${VACANTE_DESARROLLO}`, 'C++', false],
    ['formato de lista HTML conserva la condición', 80,
        `<ul><li>${REQUISITO_CXX}</li><li>${CONDICION_CONTIGUA}</li></ul><p>${VACANTE_DESARROLLO}</p>`, 'C++', false],
    ['formato de lista HTML indentada con párrafos conserva la condición bajo umbral', 50,
        `<ol>\n  <li><p>${REQUISITO_CXX}</p>\n  </li>\n  <li><p><strong>${CONDICION_CONTIGUA}</strong></p>\n  </li>\n</ol><p>${VACANTE_DESARROLLO}</p>`, 'C++', false],
    ['formato de lista HTML mantiene el veto con el rol acreditado', 80,
        `<ul><li>${REQUISITO_CXX}</li><li>${CONDICION_CONTIGUA}</li></ul><p>Esta vacante es para soporte</p>`, 'C++', true],
    ['formato de lista HTML no une contenedores distintos', 80,
        `<ul><li>${REQUISITO_CXX}</li></ul><ul><li>${CONDICION_CONTIGUA}</li></ul><p>${VACANTE_DESARROLLO}</p>`, 'C++', true],
    ['formato de lista HTML no une una lista anidada con su ítem padre', 80,
        `<ul><li>${REQUISITO_CXX}<ul><li>${CONDICION_CONTIGUA}</li></ul></li></ul><p>${VACANTE_DESARROLLO}</p>`, 'C++', true],
    ['formato de viñetas no une un nivel anidado con su ítem padre', 80,
        `- ${REQUISITO_CXX}\n  - ${CONDICION_CONTIGUA}\n\n${VACANTE_DESARROLLO}`, 'C++', true],
    ['formato de lista Markdown no mezcla viñetas con numeración', 80,
        `- ${REQUISITO_CXX}\n1. ${CONDICION_CONTIGUA}\n\n${VACANTE_DESARROLLO}`, 'C++', true],
    ['formato de lista Markdown numerada conserva la condición', 80,
        `1. ${REQUISITO_CXX}\n2. ${CONDICION_CONTIGUA}\n\n${VACANTE_DESARROLLO}`, 'C++', false],
    ['formato de lista Markdown permite una línea en blanco entre ítems hermanos', 80,
        `- ${REQUISITO_CXX}\n\n- ${CONDICION_CONTIGUA}\n\n${VACANTE_DESARROLLO}`, 'C++', false],
    ['formato de lista Markdown no mezcla delimitadores de numeración', 80,
        `1. ${REQUISITO_CXX}\n1) ${CONDICION_CONTIGUA}\n\n${VACANTE_DESARROLLO}`, 'C++', true],
    ['formato de lista HTML conserva la condición en ítems envueltos en div', 80,
        `<ul><li><div>${REQUISITO_CXX}</div></li><li><div>${CONDICION_CONTIGUA}</div></li></ul><p>${VACANTE_DESARROLLO}</p>`, 'C++', false],
    ['formato de lista HTML no transfiere la condición de C# a C++', 80,
        `<ul><li>${REQUISITO_CXX}</li><li>${CONDICION_CONTIGUA.replace('C++', 'C#')}</li></ul><p>${VACANTE_DESARROLLO}</p>`, 'C++', true],
    ['equipo atribuido en blockquote no acredita el equipo vigente', 80,
        `<blockquote>${EQUIPO_DELTA_HTML}</blockquote>${REQUISITO_EQUIPO_DELTA_HTML}`, 'C++', false],
    ['equipo atribuido en blockquote no acredita el equipo bajo el umbral', 50,
        `<blockquote>${EQUIPO_DELTA_HTML}</blockquote>${REQUISITO_EQUIPO_DELTA_HTML}`, 'C++', false],
    ['equipo atribuido por una declaración propia acredita el equipo vigente', 80,
        `${EQUIPO_DELTA_HTML}${REQUISITO_EQUIPO_DELTA_HTML}`, 'C++', true],
    ['equipo atribuido por una declaración propia acredita el equipo bajo el umbral', 50,
        `${EQUIPO_DELTA_HTML}${REQUISITO_EQUIPO_DELTA_HTML}`, 'C++', true],
    ['equipo atribuido en una cita no contradice al equipo propio', 80,
        `<blockquote>${EQUIPO_DELTA_HTML.replace('Delta', 'Gamma')}</blockquote>${EQUIPO_DELTA_HTML}${REQUISITO_EQUIPO_DELTA_HTML}`, 'C++', true],
    ['párrafos internos del mismo ítem conservan la condición', 80,
        `${DOS_PARRAFOS_DEL_ITEM}<p>${VACANTE_DESARROLLO}.</p>`, 'C++', false],
    ['párrafos internos del mismo ítem conservan la condición bajo el umbral', 50,
        `${DOS_PARRAFOS_DEL_ITEM}<p>${VACANTE_DESARROLLO}.</p>`, 'C++', false],
    ['párrafos internos del mismo ítem permiten el veto con soporte acreditado', 80,
        `${DOS_PARRAFOS_DEL_ITEM}<p>Esta vacante es para soporte.</p>`, 'C++', true],
    ['párrafos internos del mismo ítem no transfieren una condición de C#', 80,
        `${DOS_PARRAFOS_DEL_ITEM.replace(CONDICION_CONTIGUA, CONDICION_CONTIGUA.replace('C++', 'C#'))}<p>${VACANTE_DESARROLLO}.</p>`, 'C++', true],
    ['párrafos internos no cruzan contenedores', 80,
        `<ul><li><p>${REQUISITO_CXX}.</p></li></ul><ul><li><p>${CONDICION_CONTIGUA}.</p></li></ul><p>${VACANTE_DESARROLLO}.</p>`, 'C++', true],
    ['párrafos internos no se extienden fuera de una lista con cierre de ítem implícito', 80,
        `<ul><li>Información de la búsqueda.</ul><p>${REQUISITO_CXX}.</p><p>${CONDICION_CONTIGUA}.</p><p>${VACANTE_DESARROLLO}.</p>`, 'C++', true],
    ['párrafos internos no se extienden fuera de una lista con cierre implícito bajo el umbral', 50,
        `<ul><li>Información de la búsqueda.</ul><p>${REQUISITO_CXX}.</p><p>${CONDICION_CONTIGUA}.</p><p>${VACANTE_DESARROLLO}.</p>`, 'C++', true],
    ['párrafos internos conservan su condición con el cierre de ítem implícito', 80,
        `${DOS_PARRAFOS_DEL_ITEM.replace('</li>', '')}<p>${VACANTE_DESARROLLO}.</p>`, 'C++', false],
    ['párrafos internos conservan la contigüidad que también permite br', 80,
        `<ul><li>${REQUISITO_CXX}.<br>${CONDICION_CONTIGUA}.</li></ul><p>${VACANTE_DESARROLLO}.</p>`, 'C++', false],
    ['el alcance de otra vacante rige ambos predicados', 80,
        'Para otra vacante, Rust es obligatorio y C++ es obligatorio', 'C++', false],
    ['el alcance de otra vacante rige ambos predicados bajo umbral', 50,
        'Para otra vacante, Rust es obligatorio y C++ es obligatorio', 'C++', false],
    ['el manejo obligatorio de una tecnología', 80, 'El manejo de C++ es obligatorio', 'C++', true],
    ['el manejo obligatorio de una lista', 80, 'El manejo de C++ y C# es obligatorio', 'C++', true],
    ['conserva la obligación de una sigla declarada', 80, 'Active Directory (AD) es obligatorio', 'AD', true],
    ['C# obligatorio después del uso interno', 80, USO_INTERNO_Y_OBLIGACION, 'C#', true],
    ['C# obligatorio antes del uso interno', 80, OBLIGACION_Y_USO_INTERNO, 'C#', true],
    ['cita amplia no vuelve obligatorio C++', 80, OBLIGACION_Y_USO_INTERNO, 'C++', false, OBLIGACION_Y_USO_INTERNO],
    ['cita amplia conserva la obligación de C#', 80, OBLIGACION_Y_USO_INTERNO, 'C#', true, OBLIGACION_Y_USO_INTERNO],
    ['la cita que cruza dos predicados conserva el C# exigido', 80, OBLIGACION_Y_USO_INTERNO, 'C#', true, 'C# aunque el equipo'],
    ['C no toma prestada la obligación de C#', 80, 'El equipo usa C en tareas internas y C# es obligatorio', 'C', false],
    ['C no toma prestada la obligación de C++', 50, 'Es obligatorio utilizar C++ aunque el equipo use C', 'C', false],
    ['la cita amplia no toma prestada otra ocurrencia normalizada', 80,
        `${OBLIGACION_Y_USO_INTERNO}. Es obligatorio utilizar C++ aunque el equipo use C#`, 'C#', false,
        'Es obligatorio utilizar C++ aunque el equipo use C#'],
    ['C++ deseable no borra C# obligatorio en otra cláusula', 80, 'C++ es deseable. C# es obligatorio', 'C#', true],
    ['C++ deseable no borra C# obligatorio en la misma oración', 80, 'C# es obligatorio y C++ es deseable', 'C#', true],
    ['C++ deseable antes de C# obligatorio', 80, 'C++ es deseable y C# es obligatorio', 'C#', true],
    ['C++ no hereda el nivel de C# para acreditar la ausencia', 80,
        'C# a nivel Junior es obligatorio y C++ es obligatorio', 'C++', false,
        'C# a nivel Junior es obligatorio y C++ es obligatorio', 'C++ a nivel Junior'],
    ['obligación del equipo vigente con alcance al inicio', 80,
        'La vacante corresponde al equipo Delta. Para el equipo Delta, C++ es obligatorio', 'C++', true],
    ['el alcance de otro equipo se conserva al coordinar', 80,
        'La vacante corresponde al equipo Delta. Para el equipo Gamma, Rust es obligatorio y C++ es obligatorio', 'C++', false],
    ['el alcance del equipo vigente se conserva al coordinar', 80,
        'La vacante corresponde al equipo Delta. Para el equipo Delta, Rust es obligatorio y C++ es obligatorio', 'C++', true],
    ['la capacidad vigilada tampoco hereda la obligación de otro predicado', 80,
        'El equipo usa Active Directory en tareas internas y C# es obligatorio', 'Active Directory', false],
])('#131 F3b predicado: %s', async (_caso, porcentaje, descripcion, requisito, veto, cita = requisito, ausencia = requisito) => {
    const oferta = { ...ofertaBase, descripcion_completitud: 'parcial', descripcion };
    const exclusion = { ...item(requisito), evidencia_oferta: cita, evidencia_perfil: veto ? '' : requisito };
    const afinidad = `Afinidad técnica estimada: ${porcentaje}%`;
    const razonVeto = `Incompatibilidad confirmada: ${requisito}. ${afinidad}.`;
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, conocimientos_ausentes: [ausencia] });
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
    ofertas.actualizarEvaluacion.mockImplementation(async (id, estado, razon, score, error, prioridad, firma, explicacion) => ({
        id, estado_evaluacion: estado, razon_evaluacion: razon, porcentaje_match: score, evaluacion_error_mensaje: error,
        prioridad_ia: prioridad, firma_criterios_evaluacion: firma, explicacion_evaluacion: explicacion,
        fecha_evaluacion: '2026-01-01T00:00:00Z',
    }));
    const avances = [];
    lotes.actualizarProgreso.mockImplementation(async (id, progreso) => avances.push([id, { ...progreso }]));
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ ...respuesta('exclusiones', exclusion),
        match: false, porcentaje, razon: razonVeto,
    }));

    const resumen = await servicio.evaluarOfertasPendientes();
    const bajoUmbral = !veto && porcentaje < 60;
    const pendiente = !veto && !bajoUmbral;
    const estado = pendiente ? 'pendiente' : 'rechazada';
    const vigilado = requisito === 'Active Directory';
    const motivoVigilado = 'Confirmar si Active Directory es obligatorio y si contás con esa experiencia';
    const razon = veto ? razonVeto : bajoUmbral ? `${afinidad} (por debajo del umbral del 60%).`
        : `Pendiente de confirmación: ${requisito}; Información suficiente de la oferta. ${afinidad}.`;
    const confirmado = { ...exclusion, evidencia_perfil: requisito,
        explicacion: 'Incompatibilidad respaldada por una ausencia declarada del candidato.' };
    const duda = { ...exclusion, tipo: vigilado ? 'desconocido' : 'obligatorio',
        evidencia_oferta: ausencia !== requisito || vigilado ? cita : '', evidencia_perfil: '',
        explicacion: vigilado ? motivoVigilado : 'Necesito confirmar el requisito y su cumplimiento con evidencia relacionada del aviso y del perfil; no acredito equivalencias ni incompatibilidad por omisión.' };
    const faltaInformacion = { requisito: 'Información suficiente de la oferta', tipo: 'desconocido', evidencia_oferta: '', evidencia_perfil: '',
        explicacion: 'El extracto no aporta evidencia de cumplimiento suficiente; el título no acredita elegibilidad.' };
    expect(ofertas.actualizarEvaluacion.mock.calls).toEqual([[
        oferta.id, estado, razon, porcentaje, null, null, expect.any(String), {
            cumplidos: [], no_cumplidos: veto ? [confirmado] : [], exclusiones: veto ? [confirmado] : [],
            por_confirmar: veto ? [] : pendiente ? [duda, faltaInformacion] : [duda],
            ...(pendiente ? { hash_oferta: expect.any(String) } : {}),
        }, descripcion,
    ]]);
    const progreso = {
        total: 1, procesadas: 1, evaluadas: 1, pendientes: 0, aprobadas: 0, rechazadas: pendiente ? 0 : 1,
        por_confirmar: pendiente ? 1 : 0, bajo_umbral: bajoUmbral ? 1 : 0, errores: 0, supersedidas: 0,
        porcentaje: 100, estado: 'completado', mensaje_error: null,
    };
    expect(resumen).toEqual({ ...progreso, activo: false, detalle: [{ id: oferta.id, titulo: oferta.titulo, estado, razon, error: false }] });
    expect(avances).toHaveLength(2);
    expect(avances.at(-1)).toEqual([80, { ...progreso, activo: true }]);
    expect(lotes.finalizarLote.mock.calls).toEqual([[80, 'completado']]);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(console.error).not.toHaveBeenCalled();
});

test('#131 F3b no cambia las citas de la ruta sin exclusión ni ausencia', async () => {
    const oferta = { ...ofertaBase, titulo: 'Desarrollo de software Junior', descripcion_completitud: 'parcial',
        descripcion: 'Kubernetes es deseable y Docker es obligatorio. SQL es obligatorio.' };
    preferencias.obtenerPreferencias.mockResolvedValue({ stack_tecnologico: ['SQL'], perfil_profesional: 'Trabajo con SQL.',
        zonas_preferidas: [], conocimientos_ausentes: [] });
    const duda = { ...item('Docker'), explicacion: 'Evidencia sintética.' };
    const cumplido = { ...item('SQL'), evidencia_oferta: 'SQL es obligatorio', evidencia_perfil: 'SQL', explicacion: 'Evidencia sintética.' };
    const salida = respuesta('por_confirmar', duda);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ ...salida, porcentaje: 60,
        razon: 'Incompatibilidad confirmada: Docker. Afinidad técnica estimada: 60%.',
        explicacion: { ...salida.explicacion, cumplidos: [cumplido] },
    }));
    ofertas.actualizarEvaluacion.mockImplementation(async (id, estado, razon, score, error, prioridad, firma, explicacion) => ({
        id, estado_evaluacion: estado, razon_evaluacion: razon, porcentaje_match: score, evaluacion_error_mensaje: error,
        prioridad_ia: prioridad, firma_criterios_evaluacion: firma, explicacion_evaluacion: explicacion,
        fecha_evaluacion: '2026-01-01T00:00:00Z',
    }));

    const resumen = await comprobarPendiente(oferta, 60, 'Docker');
    expect(resumen.detalle[0].razon).toBe('Pendiente de confirmación: Docker. Afinidad técnica estimada: 60%.');
    expect(resumen).toMatchObject({ por_confirmar: 1, bajo_umbral: 0 });
    expect(explicacionSinHuella(ofertas.actualizarEvaluacion.mock.calls[0][7])).toEqual({
        cumplidos: [cumplido], exclusiones: [], no_cumplidos: [],
        por_confirmar: [{ ...duda, evidencia_oferta: '', explicacion: 'Necesito confirmar el requisito y su cumplimiento con evidencia relacionada del aviso y del perfil; no acredito equivalencias ni incompatibilidad por omisión.' }],
    });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

async function comprobarRespaldoWorker({ oferta, perfil, datos, hit, reevalua = false, cumplidos, dudas }) {
    const identidad = construirIdentidadEvaluacion(oferta, perfil);
    const almacenada = { ...datos, desglose_disponible: true, firma_criterios_evaluacion: identidad.firma_criterios_evaluacion };
    const antes = structuredClone(almacenada);
    cache.buscarCache.mockResolvedValue(hit || reevalua ? almacenada : null);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    preferencias.obtenerPreferencias.mockResolvedValue(perfil);
    ofertas.obtenerOfertasPendientes.mockResolvedValue([reevalua
        ? { ...oferta, evaluacion_error_mensaje: 'REEVALUACION_SOLICITADA' } : oferta]);
    ofertas.actualizarEvaluacion.mockImplementation(async (id, estado, razon, porcentaje, error, _prioridad, firma, explicacion) => ({
        id, estado_evaluacion: estado, razon_evaluacion: razon, porcentaje_match: porcentaje, evaluacion_error_mensaje: error,
        firma_criterios_evaluacion: firma, explicacion_evaluacion: explicacion, fecha_evaluacion: '2026-01-01T00:00:00Z',
    }));
    const estado = dudas.length ? 'pendiente' : 'aprobada';
    const porConfirmar = dudas.length ? 1 : 0;
    const razon = dudas.length
        ? `Pendiente de confirmación: ${dudas.map(({ requisito }) => requisito).join('; ')}. Afinidad técnica estimada: 60%.`
        : datos.razon;
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toMatchObject({ evaluadas: 1, procesadas: 1, aprobadas: dudas.length ? 0 : 1, rechazadas: 0,
        errores: 0, pendientes: 0, por_confirmar: porConfirmar, bajo_umbral: 0, estado: 'completado', mensaje_error: null });
    expect(resumen.detalle).toEqual([{ id: oferta.id, titulo: oferta.titulo, estado, razon, error: false }]);
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
    expect(guardada.slice(0, 5)).toEqual([oferta.id, estado, razon, 60, null]);
    expect(guardada[6]).toBe(identidad.firma_criterios_evaluacion);
    expect(explicacionSinHuella(guardada[7])).toEqual({ cumplidos, por_confirmar: dudas, no_cumplidos: [], exclusiones: [] });
    expect(lotes.actualizarProgreso).toHaveBeenLastCalledWith(80, expect.objectContaining({ aprobadas: resumen.aprobadas,
        rechazadas: 0, errores: 0, evaluadas: 1, pendientes: 0, por_confirmar: porConfirmar, bajo_umbral: 0 }));
    expect(lotes.finalizarLote).toHaveBeenLastCalledWith(80, 'completado');
    if (reevalua) expect(cache.buscarCache).not.toHaveBeenCalled();
    else expect(cache.buscarCache).toHaveBeenCalledWith(identidad.hash_oferta, identidad.firma_criterios_evaluacion, identidad.criterios.modelo);
    if (!hit) expect(cache.guardarCache).toHaveBeenCalledWith(identidad.hash_oferta, identidad.firma_criterios_evaluacion,
        identidad.criterios.modelo, expect.objectContaining({ porcentaje: 60, razon, explicacion: explicacionSinHuella(guardada[7]) }));
    expect(cache.guardarCache).toHaveBeenCalledTimes(hit ? 0 : 1);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(hit ? 0 : 1);
    expect(almacenada).toEqual(antes);
    expect(pool.query).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
}

const DUDA_SIN_RESPALDO = 'Necesito confirmar el requisito y su cumplimiento con evidencia relacionada del aviso y del perfil';
const DUDA_INSUFICIENTE = { requisito: INSUFICIENTE, tipo: 'desconocido', evidencia_oferta: '', evidencia_perfil: '',
    explicacion: 'El extracto no aporta evidencia de cumplimiento suficiente; el título no acredita elegibilidad.' };

describe.each([['respuesta nueva', false], ['hit vigente', true]])('#131 S21/S22 %s', (_origen, hit) => {
    test.each(['completa', 'parcial'].flatMap(completitud => [
        ['uso propio', completitud, 'Uso SQL', true],
        ['intención', completitud, 'Espero aprender SQL', false],
        ['uso de un tercero', completitud, 'Mi colega usa SQL', false],
    ]))('S21: %s en oferta %s', async (_caso, descripcion_completitud, evidencia_perfil, acredita) => {
        const oferta = { ...ofertaBase, descripcion: `${SQL_PROPIO}.`, descripcion_completitud };
        const perfil = { ...prefs, stack_tecnologico: [], perfil_profesional: `${evidencia_perfil}.` };
        const sql = { ...item('SQL'), evidencia_oferta: SQL_PROPIO, evidencia_perfil };
        const datos = { ...respuesta('cumplidos', sql), porcentaje: 60 };
        const dudas = acredita ? [] : [{ ...sql, evidencia_perfil: '', explicacion: `${DUDA_SIN_RESPALDO}.` }];
        if (!acredita && descripcion_completitud === 'parcial') dudas.push(DUDA_INSUFICIENTE);
        await comprobarRespaldoWorker({ oferta, perfil, datos, hit, cumplidos: acredita ? [sql] : [], dudas });
    });

    test.each(['completa', 'parcial'].flatMap(completitud => [
        ['obligación sin respaldo en el desglose', completitud, true],
        ['nota genuinamente legada', completitud, false],
    ]))('S21: %s sin citas en oferta %s', async (_caso, descripcion_completitud, exige) => {
        const oferta = { ...ofertaBase, descripcion: exige ? `${SQL_PROPIO}.` : 'El equipo usa SQL para reportes internos.', descripcion_completitud };
        const perfil = { ...prefs, stack_tecnologico: [], perfil_profesional: 'Espero aprender SQL.' };
        const sql = { ...item('SQL', 'desconocido'), evidencia_oferta: '' };
        const datos = { ...respuesta('cumplidos', sql), porcentaje: 60 };
        const dudas = exige ? [{ ...sql, tipo: 'obligatorio', evidencia_oferta: SQL_PROPIO, explicacion: `${DUDA_SIN_RESPALDO}.` }] : [];
        if (descripcion_completitud === 'parcial') dudas.push(DUDA_INSUFICIENTE);
        await comprobarRespaldoWorker({ oferta, perfil, datos, hit, dudas,
            cumplidos: !exige && descripcion_completitud === 'completa' ? [sql] : [] });
    });

    const predicado = 'TypeScript a nivel Junior es obligatorio';
    test.each([
        ['sólo en bloque HTML', `<blockquote><p>${predicado}.</p></blockquote>`, false],
        ['sólo en cita Markdown', `> ${predicado}.`, false],
        ['sólo en otro aviso', `Para otra vacante: ${predicado}.`, false],
        ['sólo propio', `${predicado}.`, true],
        ['en cita y en propio', `<blockquote><p>${predicado}.</p></blockquote>\n${predicado}.`, true],
    ].flatMap(([caso, texto, propia]) => [
        { caso, texto, propia, requisito: 'Junior', tipo: 'obligatorio', evidencia_oferta: 'Junior' },
        { caso, texto, propia, requisito: 'TypeScript a nivel Junior', tipo: 'obligatorio', evidencia_oferta: predicado },
        { caso, texto, propia, requisito: 'TypeScript a nivel Junior', tipo: 'desconocido', evidencia_oferta: predicado },
    ]).concat([
        { caso: 'cita breve en uso interno propio, exigencia sólo citada', texto: `> ${predicado}.\nEl equipo usa TypeScript internamente.`,
            propia: false, requisito: 'TypeScript', tipo: 'obligatorio', evidencia_oferta: 'TypeScript' },
        { caso: 'cita breve en requisito propio', texto: `> ${predicado}.\nTypeScript es obligatorio.`,
            propia: true, requisito: 'TypeScript', tipo: 'obligatorio', evidencia_oferta: 'TypeScript' },
    ]))('S22: $caso ($requisito, $tipo)', async ({ texto, propia, requisito, tipo, evidencia_oferta }) => {
        const oferta = { ...ofertaBase, descripcion_completitud: 'parcial', descripcion: `Git es obligatorio.\n${texto}` };
        const perfil = { ...prefs, stack_tecnologico: ['Git'], perfil_profesional: 'Uso Git.' };
        const git = { ...item('Git'), evidencia_oferta: 'Git es obligatorio', evidencia_perfil: 'Uso Git' };
        const duda = { ...item(requisito, tipo), evidencia_oferta };
        const datos = { ...respuesta('por_confirmar', duda), porcentaje: 60 };
        datos.explicacion.cumplidos.push(git);
        const esperada = requisito === 'Junior' ? { ...duda, requisito: 'TypeScript', evidencia_oferta: predicado,
            explicacion: 'El perfil no confirma el nivel técnico exigido en el aviso.' } : {
            ...duda, explicacion: tipo === 'obligatorio' ? `${DUDA_SIN_RESPALDO}; no acredito equivalencias ni incompatibilidad por omisión.` : duda.explicacion,
        };
        await comprobarRespaldoWorker({ oferta, perfil, datos, hit, cumplidos: [git], dudas: propia ? [esperada] : [] });
    });
});

describe.each([['respuesta nueva', {}], ['hit vigente', { hit: true }], ['reevaluación explícita', { reevalua: true }]])('#131 S24/S25 %s', (_origen, ruta) => {
    const formatos = [
        ['HTML', frase => `<blockquote>\n<p>\n${frase}.\n</p>\n</blockquote>`, frase => `<p>${frase}.</p>`],
        ['Markdown', frase => `> ${frase}.`, frase => `${frase}.`],
        ['comillas', frase => `«\n${frase}.\n»`, frase => `${frase}.`],
    ];
    test.each(formatos.flatMap(([formato, citar, afirmar]) => ['completa', 'parcial'].flatMap(descripcion_completitud =>
        [false, true].flatMap(nivel => [false, true].map(propia => ({ formato, descripcion_completitud, nivel, propia, citar, afirmar }))))))(
        'S24: perfil $formato, oferta $descripcion_completitud, nivel $nivel, afirmación propia $propia',
        async ({ descripcion_completitud, nivel, propia, citar, afirmar }) => {
            const evidencia_perfil = nivel ? 'Uso SQL a nivel Junior' : 'Uso SQL';
            const evidencia_oferta = nivel ? 'SQL a nivel Junior es obligatorio' : SQL_PROPIO;
            const oferta = { ...ofertaBase, descripcion: `${evidencia_oferta}.`, descripcion_completitud };
            const perfil = { ...prefs, stack_tecnologico: [], perfil_profesional:
                [citar(evidencia_perfil), propia ? afirmar(evidencia_perfil) : 'Uso Git.'].join('\n') };
            const sql = { ...item('SQL'), evidencia_oferta, evidencia_perfil };
            const datos = { ...respuesta('cumplidos', sql), porcentaje: 60 };
            const dudas = propia ? [] : [{ ...sql, evidencia_perfil: '', explicacion: nivel
                ? 'El perfil no confirma el nivel técnico exigido en el aviso.' : `${DUDA_SIN_RESPALDO}.` }];
            if (!propia && descripcion_completitud === 'parcial') dudas.push(DUDA_INSUFICIENTE);
            await comprobarRespaldoWorker({ ...ruta, oferta, perfil, datos, cumplidos: propia ? [sql] : [], dudas });
        });

    const ejemplo = '«Java es obligatorio.»';
    test.each([
        ['requisito propio en la misma línea', `${ejemplo} ${SQL_PROPIO}.`, SQL_PROPIO, true, false],
        ['requisito propio tras un guion en la misma línea', `${ejemplo} — ${SQL_PROPIO}.`, SQL_PROPIO, true, false],
        ['requisito propio tras cita sin punto interior', `«Java es obligatorio» ${SQL_PROPIO}.`, SQL_PROPIO, true, false],
        ['requisito propio tras salto de línea', `${ejemplo}\n${SQL_PROPIO}.`, SQL_PROPIO, true, false],
        ['requisito sólo citado', `«${SQL_PROPIO}.»`, SQL_PROPIO, false, false],
        ['la evidencia cruza el cierre de cita', `${ejemplo} ${SQL_PROPIO}.`, `Java es obligatorio. ${SQL_PROPIO}`, false, true],
    ])('S25: %s', async (_caso, descripcion, evidencia_oferta, acredita, exige) => {
        const oferta = { ...ofertaBase, descripcion, descripcion_completitud: 'parcial' };
        const perfil = { ...prefs, stack_tecnologico: [], perfil_profesional: 'Uso SQL.' };
        const sql = { ...item('SQL'), evidencia_oferta, evidencia_perfil: 'Uso SQL' };
        const datos = { ...respuesta('cumplidos', sql), porcentaje: 60 };
        const dudas = exige ? [{ ...sql, evidencia_oferta: SQL_PROPIO, evidencia_perfil: '', explicacion: `${DUDA_SIN_RESPALDO}.` }] : [];
        if (!acredita) dudas.push(DUDA_INSUFICIENTE);
        await comprobarRespaldoWorker({ ...ruta, oferta, perfil, datos, cumplidos: acredita ? [sql] : [], dudas });
    });
});

test('#131 conserva una tarea técnica después de un rótulo separado por dos puntos', async () => {
    const evidencia_perfil = 'Desarrollo junior TypeScript';
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, perfil_profesional: evidencia_perfil,
        tecnologias_detalle: [], stack_tecnologico: [] });
    const evidencia_oferta = 'desarrollar aplicaciones TypeScript';
    const oferta = { ...ofertaBase, descripcion: `Buscamos desarrollador Junior: ${evidencia_oferta}.`, descripcion_completitud: 'parcial' };
    const tecnica = { ...item('TypeScript'), evidencia_oferta, evidencia_perfil };
    const datos = { ...respuesta('cumplidos', tecnica), porcentaje: 60 };
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    expect(await servicio.evaluarOfertasPendientes()).toMatchObject({ aprobadas: 1, rechazadas: 0, errores: 0 });
    expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 5)).toEqual(['aprobada', datos.razon, 60, null]);
    expect(ofertas.actualizarEvaluacion.mock.calls[0][7]).toMatchObject({ cumplidos: [tecnica], por_confirmar: [], exclusiones: [] });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test('cumplimiento acreditado y extracto suficiente pueden aprobar', async () => {
    const requisito = { ...item('TypeScript'), evidencia_oferta: 'TypeScript', evidencia_perfil: 'Desarrollo web con TypeScript.', explicacion: 'Evidencia confirmada.' };
    ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...ofertaBase, descripcion: 'Desarrollo web con TypeScript.', descripcion_completitud: 'parcial' }]);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta('cumplidos', requisito)));
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toEqual(expect.objectContaining({ aprobadas: 1, rechazadas: 0, errores: 0 }));
    expect(ofertas.actualizarEvaluacion.mock.calls[0][3]).toBe(91);
});

test.each(['Java obligatorio.', 'English required.', 'US residents only.'])('conservo exclusión vigente: %s', async descripcion => {
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(respuestaInsuficiente(25)));
    ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...ofertaBase, descripcion }]);
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toEqual(expect.objectContaining({ aprobadas: 0, rechazadas: 1, errores: 0 }));
    expect(ofertas.actualizarEvaluacion.mock.calls[0][1]).toBe('rechazada');
    expect(ofertas.actualizarEvaluacion.mock.calls[0][7].exclusiones).not.toEqual([]);
    expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
});

test.each([
    ['sólo citado en la descripción', '<blockquote><p>Java obligatorio.</p></blockquote>', {}, false],
    ['sólo citado en HTML crudo', '', { descriptionHtml: '<blockquote cite="https://example.test"><p>Java obligatorio.</p></blockquote>' }, false],
    ['marcador obligatorio atribuido a una cita', '<p>Java <q>es obligatorio</q>.</p>', {}, false],
    ['encabezado obligatorio citado', '<blockquote><p>Requisitos obligatorios:</p></blockquote><p>Java.</p>', {}, false],
    ['obligatorio en aviso propio', '<p>Java obligatorio.</p>', {}, true],
    ['cita distinta seguida de obligación propia', '<blockquote><p>Java es deseable.</p></blockquote><p>Java obligatorio.</p>', {}, true],
])('#131 veto Java: %s', async (_caso, html, datos_crudos, veto) => {
    const oferta = { ...ofertaBase, descripcion: `<p>Desarrollo web con TypeScript.</p>${html}`, datos_crudos };
    const tecnico = { ...item('TypeScript'), evidencia_oferta: 'TypeScript', evidencia_perfil: 'Desarrollo web con TypeScript.' };
    const datos = { ...respuesta('cumplidos', tecnico), porcentaje: 60 };
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
    const resumen = await servicio.evaluarOfertasPendientes();
    const estado = veto ? 'rechazada' : 'aprobada';
    expect(resumen).toMatchObject({ aprobadas: veto ? 0 : 1, rechazadas: veto ? 1 : 0, errores: 0,
        evaluadas: 1, procesadas: 1, pendientes: 0, por_confirmar: 0, estado: 'completado', mensaje_error: null });
    const razon = veto ? expect.stringContaining('La oferta requiere Java') : datos.razon;
    expect(resumen.detalle).toEqual([{ id: oferta.id, titulo: oferta.titulo, estado, razon, error: false }]);
    const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
    expect(guardada.slice(1, 5)).toEqual([estado, razon, veto ? 10 : 60, null]);
    expect(guardada[7].por_confirmar).toEqual([]);
    expect(guardada[7].exclusiones).toEqual(veto ? [expect.objectContaining({ tipo: 'obligatorio', evidencia_oferta: 'java obligatorio' })] : []);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(veto ? 0 : 1);
    expect(lotes.finalizarLote).toHaveBeenLastCalledWith(80, 'completado');
});

test('incompatibilidad real con baja afinidad no se vuelve incertidumbre', async () => {
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, limitaciones_explicitas: 'No cuento con matrícula profesional.' });
    ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...ofertaBase, descripcion: 'Desarrollo con TypeScript. Matrícula profesional obligatoria.' }]);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ ...respuesta('no_cumplidos', {
        ...item('Matrícula profesional'), evidencia_perfil: 'No cuento con matrícula profesional.', explicacion: 'Incompatibilidad confirmada.',
    }), match: false, porcentaje: 25, razon: 'No cumple el requisito confirmado.' }));
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toEqual(expect.objectContaining({ aprobadas: 0, rechazadas: 1, errores: 0 }));
    expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 5)).toEqual(['rechazada', 'No cumple el requisito confirmado.', 25, null]);
});

test('fallo técnico sigue pendiente con error y sin score ni caché', async () => {
    proveedor.consultarDeepSeek.mockRejectedValue(Object.assign(new Error('simulado'), { codigo: 'TIMEOUT' }));
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toEqual(expect.objectContaining({ aprobadas: 0, rechazadas: 0, errores: 1, estado: 'error' }));
    expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 7)).toEqual(['pendiente', expect.stringContaining('TIMEOUT'), null, expect.stringContaining('TIMEOUT'), null, null]);
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test.each([false, true])('recupero pendiente de explicación aunque falte el flag interno (parcial: %s)', async parcial => {
    const oferta = parcial ? { ...ofertaBase, descripcion: 'Consultar aviso completo.', descripcion_completitud: 'parcial' } : ofertaBase;
    const respuestaSinDesglose = { match: true, porcentaje: 91, razon: 'Título afín.' };
    if (parcial) proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(respuestaSinDesglose));
    await comprobarPendiente(oferta, 91, parcial ? 'Información suficiente de la oferta' : 'Residencia en la provincia del puesto', { aviso: parcial });
    if (parcial) expect(cache.guardarCache).not.toHaveBeenCalled();
    const almacenada = parcial ? { ...respuestaSinDesglose, explicacion: explicacionSinHuella(ofertas.actualizarEvaluacion.mock.calls[0][7]) }
        : JSON.parse(JSON.stringify(cache.guardarCache.mock.calls[0][3]));
    delete almacenada.pendiente;
    const original = structuredClone(almacenada);
    cache.buscarCache.mockResolvedValue(almacenada);
    await comprobarPendiente(oferta, 91, parcial ? 'Información suficiente de la oferta' : 'Residencia en la provincia del puesto');
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(almacenada).toEqual(original);
});

test('información insuficiente explícita no desaparece ante cumplimiento parcial o caché sin flag', async () => {
    const oferta = { ...ofertaBase, descripcion_completitud: 'parcial' };
    const datos = respuesta('por_confirmar', item('Información suficiente de la oferta', 'desconocido'));
    datos.explicacion.cumplidos = [{ ...item('TypeScript'), evidencia_perfil: 'TypeScript confirmado' }];
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    await comprobarPendiente(oferta, 91, 'Información suficiente de la oferta', { aviso: true });
    expect(cache.guardarCache).not.toHaveBeenCalled();
    cache.buscarCache.mockResolvedValue(datos);
    await comprobarPendiente(oferta, 91, 'Información suficiente de la oferta');
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test('el modelo real de caché conserva pendiente y explicación en JSON', async () => {
    await comprobarPendiente(ofertaBase, 91, 'Residencia en la provincia del puesto');
    const firmado = cache.guardarCache.mock.calls[0][3];
    const cacheReal = jest.requireActual('../../src/modelos/evaluacion-cache');
    pool.query.mockImplementation(async (sql, valores) => ({ rows: sql.includes('SELECT resultado') ? [{ resultado: JSON.parse(pool.query.mock.calls[0][1][3]) }] : [] }));
    await cacheReal.guardarCache('oferta', 'criterios', 'deepseek-flash', firmado);
    expect(await cacheReal.buscarCache('oferta', 'criterios', 'deepseek-flash')).toEqual(firmado);
    expect(JSON.parse(pool.query.mock.calls[0][1][3]).pendiente).toBe(true);
});

test('sin descripción no omito exclusiones confirmadas en fuentes crudas', async () => {
    ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...ofertaBase, descripcion: null, datos_crudos: { requirements: 'Java obligatorio.' } }]);
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toEqual(expect.objectContaining({ aprobadas: 0, rechazadas: 1, errores: 0 }));
    expect(ofertas.actualizarEvaluacion.mock.calls[0][3]).toBe(10);
    expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
});

test.each([null, 'TIMEOUT previo'])('selección/reintento (%s) revalida cumplimiento inventado sin falso error ni aprobación', async errorPrevio => {
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta('cumplidos', item('Licenciatura obligatoria'))));
    const resumen = await servicio.evaluarOfertasPendientes([{ ...ofertaBase, estado_evaluacion: 'aprobada', evaluacion_error_mensaje: errorPrevio, fecha_evaluacion: '2026-01-01', razon_evaluacion: 'Anterior' }]);
    expect(resumen).toEqual(expect.objectContaining({ aprobadas: 0, rechazadas: 0, errores: 0, pendientes: 0 }));
    expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 5)).toEqual(['pendiente', expect.stringContaining('Pendiente de confirmación'), 91, null]);
    expect(cache.buscarCache).not.toHaveBeenCalled();
});

test('con instrucciones explícitas envío restricciones de incertidumbre y no reutilizo v6', async () => {
    await servicio.evaluarOferta(ofertaBase, 'Sistema sintético explícito', undefined, prefs);
    expect(proveedor.consultarDeepSeek.mock.calls[0][1]).toContain('no acredita cumplimiento del candidato');
    const actual = construirIdentidadEvaluacion(ofertaBase, prefs, { instrucciones: 'Sistema sintético explícito' });
    const anterior = construirIdentidadEvaluacion(ofertaBase, prefs, { instrucciones: 'Sistema sintético explícito', version: 'evaluacion-v6' });
    expect(actual.firma_criterios_evaluacion).not.toBe(anterior.firma_criterios_evaluacion);
});

test.each(['Residencia en provincia Delta', 'Licenciatura en Sistemas'])('confirmación autónoma permite aprobar, el párrafo compuesto requiere confirmar: %s', async requisito => {
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, perfil_profesional: `${prefs.perfil_profesional} ${requisito}: confirmado.` });
    ofertas.obtenerOfertasPendientes.mockResolvedValue([{ ...ofertaBase, descripcion: `Desarrollo con TypeScript. Requisito obligatorio: ${requisito}.` }]);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta('cumplidos', { ...item(requisito), evidencia_perfil: `${requisito}: confirmado.`, explicacion: 'Cumplimiento respaldado por el perfil.' })));
    const compuesto = await servicio.evaluarOfertasPendientes();
    expect(compuesto).toEqual(expect.objectContaining({ aprobadas: 0, rechazadas: 0, errores: 0, evaluadas: 1 }));
    expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 5)).toEqual(['pendiente', expect.stringContaining('Pendiente de confirmación'), 91, null]);
    preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, perfil_profesional: `${requisito}: confirmado.` });
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toEqual(expect.objectContaining({ aprobadas: 1, rechazadas: 0, errores: 0, pendientes: 0 }));
    expect(ofertas.actualizarEvaluacion.mock.calls[1].slice(1, 5)).toEqual(['aprobada', 'Afinidad técnica con TypeScript.', 91, null]);
});

test('lote mixto cuenta decisiones y mantiene incertidumbre pendiente sin error', async () => {
    ofertas.obtenerOfertasPendientes.mockResolvedValue([ofertaBase,
        { ...ofertaBase, id: 8002, descripcion: 'Desarrollo con TypeScript.' },
        { ...ofertaBase, id: 8003, descripcion: 'Java obligatorio.' },
        { ...ofertaBase, id: 8004, descripcion: null },
    ]);
    proveedor.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify(respuesta()))
        .mockResolvedValueOnce(JSON.stringify({ match: true, porcentaje: 80, razon: 'TypeScript compatible.' }));
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen).toEqual(expect.objectContaining({ total: 4, aprobadas: 1, rechazadas: 1, errores: 0, procesadas: 4, evaluadas: 3, pendientes: 1, porcentaje: 100, estado: 'completado', mensaje_error: null }));
    expect(ofertas.actualizarEvaluacion.mock.calls.map(llamada => [llamada[0], llamada[1], llamada[3], llamada[4]])).toEqual([
        [8001, 'pendiente', 91, null], [8002, 'aprobada', 80, null], [8003, 'rechazada', 10, null], [8004, 'pendiente', null, AVISO],
    ]);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);
    expect(cache.guardarCache).toHaveBeenCalledTimes(2);
    expect(lotes.actualizarProgreso).toHaveBeenLastCalledWith(80, expect.objectContaining({ procesadas: 4, evaluadas: 3, pendientes: 1, errores: 0, porcentaje: 100 }));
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

    test.each([['obligación por confirmar', ofertaBase, 91, null, null], ['descripción ausente', { ...ofertaBase, descripcion: null }, null, null, null],
        ...['cumplidos', 'no_cumplidos', 'exclusiones'].map(categoria => [categoria, ofertaBase, 91, null, null]),
        ...CASOS_V2_INCIERTOS.map(([caso, requisito, descripcion, perfil, evidencia]) => [caso, { ...ofertaBase, descripcion }, 91, perfil, { requisito, evidencia: evidencia ?? perfil }]),
        ...CASOS_V3_INSUFICIENTES.map(([caso, oferta, porcentaje]) => [caso, oferta, porcentaje, null, { respuesta: respuestaInsuficiente(porcentaje) }])])(
        '%s conserva progreso persistido después de reiniciar', async (nombre, oferta, porcentaje, perfil, prueba) => {
            if (perfil) {
                preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, perfil_profesional: perfil });
                proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta('cumplidos', { ...item(prueba.requisito), evidencia_perfil: prueba.evidencia })));
            }
            if (prueba?.respuesta) proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(prueba.respuesta));
            if (['cumplidos', 'no_cumplidos', 'exclusiones'].includes(nombre)) proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta(nombre, item('Licenciatura obligatoria'))));
            ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
            await servicio.evaluarOfertasPendientes();
            servicio._resetearEstadoInterno();
            await servicio.rehidratarProgreso();
            const aviso = porcentaje === null || Boolean(prueba?.respuesta);
            expect(servicio.obtenerProgresoEvaluacion()).toEqual(expect.objectContaining({
                activo: false, total: 1, procesadas: 1, evaluadas: aviso ? 0 : 1, pendientes: aviso ? 1 : 0,
                aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 100, estado: 'completado', mensaje_error: null,
            }));
            expect(ofertas.actualizarEvaluacion.mock.calls[0].slice(1, 5)).toEqual(['pendiente',
                expect.stringContaining(porcentaje === null ? 'Sin evaluar' : (aviso ? RAZON_AVISO : 'Pendiente de confirmación')),
                aviso ? null : porcentaje, aviso ? AVISO : null]);
            expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(porcentaje === null ? 0 : 1);
        }
    );

    test.each(['completado', 'cancelado', 'error', 'activo'])('lote mixto %s conserva contadores al rehidratar', async estado => {
        const seleccion = [ofertaBase, { ...ofertaBase, id: 8002, descripcion: null },
            { ...ofertaBase, id: 8003, descripcion: 'Desarrollo TypeScript.' }, { ...ofertaBase, id: 8004, descripcion: 'Java obligatorio.' }];
        if (estado === 'error') seleccion.push({ ...ofertaBase, id: 8005 });
        ofertas.obtenerOfertasPendientes.mockResolvedValue(seleccion);
        proveedor.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify(respuesta()))
            .mockResolvedValueOnce(JSON.stringify({ match: true, porcentaje: 80, razon: 'TypeScript compatible.' }))
            .mockRejectedValueOnce(Object.assign(new Error('Fallo sintético'), { codigo: 'TIMEOUT' }));
        ofertas.actualizarEvaluacion.mockImplementation(async id => {
            if (estado === 'cancelado' && id === 8002) await servicio.cancelarEvaluacionPendiente();
            return { id };
        });
        const resumen = await servicio.evaluarOfertasPendientes();
        const contadores = { total: seleccion.length, procesadas: estado === 'cancelado' ? 2 : seleccion.length,
            evaluadas: estado === 'cancelado' ? 1 : 3, pendientes: estado === 'cancelado' ? 3 : estado === 'error' ? 2 : 1,
            aprobadas: estado === 'cancelado' ? 0 : 1, rechazadas: estado === 'cancelado' ? 0 : 1,
            errores: estado === 'error' ? 1 : 0, porcentaje: estado === 'cancelado' ? 50 : 100 };
        expect(resumen).toEqual(expect.objectContaining(contadores));
        expect(resumen.detalle.slice(0, 2).map(item => [item.estado, item.error])).toEqual([['pendiente', false], ['pendiente', false]]);
        if (estado === 'activo') {
            // Simulo un reinicio tras el checkpoint y antes de finalizar, usando el contrato real del modelo.
            await lotes.crearLote(seleccion.length, 'deepseek-flash');
            await lotes.actualizarProgreso(80, resumen);
        }
        servicio._resetearEstadoInterno();
        await servicio.rehidratarProgreso();
        // Sin un contador persistido, sólo el estado completado acredita el total procesado.
        const procesadasRehidratadas = estado === 'completado' ? contadores.total : contadores.evaluadas + contadores.errores;
        expect(servicio.obtenerProgresoEvaluacion()).toEqual(expect.objectContaining({ ...contadores, procesadas: procesadasRehidratadas, activo: false, estado: estado === 'activo' ? 'error' : estado }));
        const escrituras = ofertas.actualizarEvaluacion.mock.calls.length;
        await servicio.rehidratarProgreso();
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(escrituras);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(estado === 'cancelado' ? 1 : estado === 'error' ? 3 : 2);
    });
});

const tecnicoSuperior = 'Técnico Superior en Desarrollo de Software';
const tecnicaSuperior = 'Técnica Superior en Desarrollo de Software';
const tituloTecnico = `Título de ${tecnicoSuperior}`;
const tecnicaturaSuperior = 'Tecnicatura Superior en Desarrollo de Software';

// Reproduzco sólo declaraciones sintéticas; no traslado perfiles personales a fixtures.
test.each([
    ['01 masculino', tecnicoSuperior, `Soy ${tecnicoSuperior}.`, null, true],
    ['02 femenino', tecnicaSuperior, `Soy ${tecnicaSuperior}.`, null, true],
    ['03 obtuve el título', tituloTecnico, `Obtuve el ${tituloTecnico}.`, null, true],
    ['04 título obtenido', tituloTecnico, `${tituloTecnico} obtenido.`, null, true],
    ['05 tecnicatura completada', tecnicaturaSuperior, `Completé la ${tecnicaturaSuperior}.`, null, true],
    ['06 estudiante de tecnicatura', tecnicaturaSuperior, `Soy estudiante de ${tecnicaturaSuperior}.`, null, false],
    ['07 estudiante de técnico', tecnicoSuperior, `Soy estudiante de ${tecnicoSuperior}.`, null, false],
    ['08 carrera en curso', tecnicoSuperior, `Actualmente curso la carrera de ${tecnicoSuperior}.`, null, false],
    ['09 pendiente de finalizar', tecnicoSuperior, `${tecnicoSuperior} pendiente de finalizar.`, null, false],
    ['10 hipótesis', tecnicoSuperior, `Cuando termine podré afirmar que soy ${tecnicoSuperior}.`, null, false],
    ['11 cita hipotética', tecnicoSuperior, `Cuando termine podré decir: «Soy ${tecnicoSuperior}».`, `Soy ${tecnicoSuperior}`, false],
    ['12 sin equivalencia licenciatura', 'Licenciatura en Sistemas', `Soy ${tecnicoSuperior}.`, null, false],
    ['13 sin equivalencia ingeniería', 'Título de Ingeniería en Sistemas', `Soy ${tecnicoSuperior}.`, null, false],
    ['14 tecnicatura compuesta', tecnicaturaSuperior, `Completé la ${tecnicaturaSuperior}. Desarrollo aplicaciones con TypeScript.`, `Completé la ${tecnicaturaSuperior}.`, false],
    ['15 técnico compuesto', tecnicoSuperior, `Soy ${tecnicoSuperior}. Desarrollo aplicaciones con TypeScript.`, `Soy ${tecnicoSuperior}.`, false],
    ['16 evidencia inventada', tecnicoSuperior, 'Desarrollo aplicaciones con TypeScript.', `Soy ${tecnicoSuperior}.`, false],
    ['17 capacidad no educativa', 'Técnico de soporte', 'Trabajo como Técnico de soporte.', null, true],
])('titulación terciaria %s: contrato público exacto sin mutaciones', async (caso, requisito, perfil, evidencia, aprobado) => {
    const perfilSintetico = { ...prefs, perfil_profesional: perfil };
    const oferta = { ...ofertaBase, descripcion: `Desarrollo con TypeScript. Requisito obligatorio: ${requisito}.` };
    const cumplimiento = { ...item(requisito), evidencia_perfil: evidencia ?? perfil };
    const datos = { ...respuesta('cumplidos', cumplimiento), porcentaje: 80, razon: 'Afinidad técnica sintética.' };
    const antes = structuredClone({ perfilSintetico, oferta, datos });
    const progreso = servicio.obtenerProgresoEvaluacion();
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    const resultado = await servicio.evaluarOferta(oferta, undefined, undefined, perfilSintetico, { forzar: true, diferirCache: true });
    const esperado = aprobado ? cumplimiento : {
        ...cumplimiento, evidencia_perfil: '',
        explicacion: 'Necesito confirmar el requisito y su cumplimiento con evidencia relacionada del aviso y del perfil; no acredito equivalencias ni incompatibilidad por omisión.',
    };
    expect(resultado).toEqual({
        match: true, porcentaje: 80,
        razon: aprobado ? datos.razon : `Pendiente de confirmación: ${requisito}. Afinidad técnica estimada: 80%.`,
        prioridad_ia: aprobado ? { detectada: false, puntaje: 0, categorias: [], evidencias: [], version: 'prioridad-ia-v1' } : null,
        explicacion: { cumplidos: aprobado ? [esperado] : [], no_cumplidos: [], por_confirmar: aprobado ? [] : [esperado], exclusiones: [] },
        desglose_disponible: true,
        firma_criterios_evaluacion: construirIdentidadEvaluacion(oferta, perfilSintetico).firma_criterios_evaluacion,
        ...(!aprobado ? { pendiente: true } : {}),
    });
    expect({ perfilSintetico, oferta, datos }).toEqual(antes);
    expect(servicio.obtenerProgresoEvaluacion()).toEqual(progreso);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    for (const modelo of [ofertas, preferencias, cache, lotes, pool]) {
        for (const metodo of Object.values(modelo)) expect(metodo).not.toHaveBeenCalled();
    }
    expect(console.error).not.toHaveBeenCalled();
});

const relatoFormacion = 'Desarrollo una aplicación con TypeScript.\nDocumento sus pruebas y proyectos.  ';
const enmarcarFormacion = (afirmacion, relato = relatoFormacion) => `Formación confirmada:\n${afirmacion}\n\nExperiencia y proyectos:\n${relato}`;
const afirmacionTecnica = `Soy ${tecnicoSuperior}.`;
const casosCrudosB3 = [
    ['prefijo cirílico Ж', `Ж ${afirmacionTecnica}`],
    ['prefijo ideográfico 界', `界 ${afirmacionTecnica}`],
    ['marca final ❌', `${afirmacionTecnica} ❌`],
];

test.each([
    ['denominación exacta', tecnicoSuperior, afirmacionTecnica, [enmarcarFormacion(afirmacionTecnica)], true],
    ['preservación punto del requisito sin punto en afirmación', `${tecnicoSuperior}.`, `Soy ${tecnicoSuperior}`, [enmarcarFormacion(`Soy ${tecnicoSuperior}`), enmarcarFormacion(`Soy ${tecnicoSuperior}`).replace(/\n/g, '\r\n')], true],
    ['preservación İ latina con acento canónico', 'Técnico Superior en Informática', 'Soy Técnico Superior en İNFORMÁTICA.', [enmarcarFormacion('Soy Técnico Superior en İNFORMÁTICA.')], true],
    ...casosCrudosB3.map(([nombre, texto]) => [`B3 fuente ${nombre}`, tecnicoSuperior, afirmacionTecnica, [enmarcarFormacion(texto), enmarcarFormacion(texto).replace(/\n/g, '\r\n')], false]),
    ...casosCrudosB3.map(([nombre, texto]) => [`B3 cita ${nombre}`, tecnicoSuperior, texto, [enmarcarFormacion(afirmacionTecnica), enmarcarFormacion(afirmacionTecnica).replace(/\n/g, '\r\n')], false]),
    ['NFD con encabezados NFC y tipografía benigna', tecnicoSuperior, afirmacionTecnica.normalize('NFD'), [
        enmarcarFormacion(afirmacionTecnica.normalize('NFD')),
        enmarcarFormacion(`  SOY\t${tecnicoSuperior.toUpperCase()}  `),
    ], true],
    ['puntuación literal C#', 'Técnico Superior en C#', 'Soy Técnico Superior en C#.', [enmarcarFormacion('Soy Técnico Superior en C#.')], true],
    ['marcas no tipográficas', tecnicoSuperior, afirmacionTecnica, ['\u0338', '\u200b', '\u2028'].map(marca => enmarcarFormacion(`Soy${marca} ${tecnicoSuperior}.`)), false],
    ['título adquirido masculino', tituloTecnico, `Obtuve el ${tituloTecnico}.`, [enmarcarFormacion(`Obtuve el ${tituloTecnico}.`)], true],
    ['denominación femenina exacta', tecnicaSuperior, `Soy ${tecnicaSuperior}.`, [enmarcarFormacion(`Soy ${tecnicaSuperior}.`)], true],
    ['CRLF sin alterar fuente', tecnicoSuperior, afirmacionTecnica, [enmarcarFormacion(afirmacionTecnica).replace(/\n/g, '\r\n')], true],
    ['cita Markdown no acredita egreso', tecnicoSuperior, afirmacionTecnica, [enmarcarFormacion(`> ${afirmacionTecnica}`)], false],
    ['cita Markdown con espacios no acredita egreso', tecnicoSuperior, afirmacionTecnica, [enmarcarFormacion(`  >   ${afirmacionTecnica}`)], false],
    ['código en línea no acredita egreso', tecnicoSuperior, afirmacionTecnica, [enmarcarFormacion(`\`${afirmacionTecnica}\``)], false],
    ['afirmación tachada no acredita egreso', tecnicoSuperior, afirmacionTecnica, [enmarcarFormacion(`~~${afirmacionTecnica}~~`)].flatMap(perfil => [perfil, perfil.replace(/\n/g, '\r\n')]), false],
    ['comentario HTML no acredita egreso', tecnicoSuperior, afirmacionTecnica, [enmarcarFormacion(`<!--${afirmacionTecnica}-->`)].flatMap(perfil => [perfil, perfil.replace(/\n/g, '\r\n')]), false],
    ...['-', '*', '+', '#'].map(prefijo => [
        `prefijo ${prefijo} en la línea no acredita egreso`, tecnicoSuperior, afirmacionTecnica,
        [enmarcarFormacion(`${prefijo} ${afirmacionTecnica}`)].flatMap(perfil => [perfil, perfil.replace(/\n/g, '\r\n')]), false,
    ]),
    ['sin equivalencia licenciatura', 'Licenciatura en Sistemas', afirmacionTecnica, [enmarcarFormacion(afirmacionTecnica)], false],
    ['sin equivalencia ingeniería', 'Título de Ingeniería en Sistemas', afirmacionTecnica, [enmarcarFormacion(afirmacionTecnica)], false],
    ['sin equivalencia inversa', tecnicoSuperior, 'Obtuve la Licenciatura en Sistemas.', [enmarcarFormacion('Obtuve la Licenciatura en Sistemas.')], false],
    ['no acredita cursada ni hipótesis', tecnicoSuperior, afirmacionTecnica, [
        `Soy estudiante de ${tecnicoSuperior}.`, `Actualmente curso la carrera de ${tecnicoSuperior}.`,
        `${tecnicoSuperior} pendiente de finalizar.`, `Todavía no obtuve el título de ${tecnicoSuperior}.`,
        `Cuando termine podré decir: ${afirmacionTecnica}`, `«${afirmacionTecnica}»`, `${tecnicoSuperior}.`,
    ].map(texto => enmarcarFormacion(texto)), false],
    ['sin prefijos ni envolturas', tecnicoSuperior, afirmacionTecnica, ['Contexto previo\n', '\u200b', '\ufeff', '«', '```\n', ' '].map(prefijo => `${prefijo}${enmarcarFormacion(afirmacionTecnica)}`), false],
    ['encabezados únicos', tecnicoSuperior, afirmacionTecnica, [enmarcarFormacion(afirmacionTecnica, `${relatoFormacion}\nFormación confirmada:\n${afirmacionTecnica}`), enmarcarFormacion(afirmacionTecnica, `${relatoFormacion}\nExperiencia y proyectos:\nOtro relato.`)], false],
    ['encabezados completos y ordenados', tecnicoSuperior, afirmacionTecnica, [`Formación confirmada:\n${afirmacionTecnica}\n\n${relatoFormacion}`, `Experiencia y proyectos:\n${relatoFormacion}\n\nFormación confirmada:\n${afirmacionTecnica}`, enmarcarFormacion(afirmacionTecnica).replace('Formación', 'Formacion')], false],
    ['sin bloques vacíos', tecnicoSuperior, afirmacionTecnica, [enmarcarFormacion(''), enmarcarFormacion(afirmacionTecnica, ''), enmarcarFormacion(afirmacionTecnica, '  \n ')], false],
    ['sin extracción de otra línea o párrafo', tecnicoSuperior, afirmacionTecnica, [enmarcarFormacion(`Declaración:\n${afirmacionTecnica}`), enmarcarFormacion(`${afirmacionTecnica} Desarrollo software.`), enmarcarFormacion(afirmacionTecnica).replace('\n\nExperiencia', '\nExperiencia')], false],
    ['título sólo en narrativa', tecnicoSuperior, afirmacionTecnica, [enmarcarFormacion('Formación en progreso.', afirmacionTecnica)], false],
    ['residencia no acreditada por sección', 'Residir en provincia Delta', 'Resido actualmente en provincia Delta.', [enmarcarFormacion('Resido actualmente en provincia Delta.')], false],
    ['capacidad genérica conserva contrato previo', 'Técnico de soporte', 'Trabajo como Técnico de soporte.', [enmarcarFormacion('Trabajo como Técnico de soporte.')], true],
])('formación canónica %s: API pública e invariantes', async (caso, requisito, evidencia, perfiles, aprobado) => {
    for (const perfil of perfiles) {
        proveedor.consultarDeepSeek.mockClear();
        const perfilSintetico = { ...prefs, perfil_profesional: perfil, nivel_real_seniority: 'Junior', idioma_candidato: 'Básico', anios_experiencia_reales: 0 };
        const oferta = { ...ofertaBase, descripcion: `TypeScript. Requisito obligatorio: ${requisito}.` };
        const cita = caso === 'no acredita cursada ni hipótesis' ? perfil.split('\n')[1] : evidencia;
        const cumplimiento = { ...item(requisito), evidencia_perfil: cita };
        const datos = respuesta('cumplidos', cumplimiento);
        const antes = structuredClone({ perfilSintetico, oferta, datos });
        const progreso = servicio.obtenerProgresoEvaluacion();
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
        const resultado = await servicio.evaluarOferta(oferta, undefined, undefined, perfilSintetico, { forzar: true, diferirCache: true });
        const esperado = aprobado ? cumplimiento : { ...cumplimiento, evidencia_perfil: '', explicacion: 'Necesito confirmar el requisito y su cumplimiento con evidencia relacionada del aviso y del perfil; no acredito equivalencias ni incompatibilidad por omisión.' };
        expect(resultado).toEqual({
            match: true, porcentaje: 91, razon: aprobado ? datos.razon : `Pendiente de confirmación: ${requisito}. Afinidad técnica estimada: 91%.`,
            prioridad_ia: aprobado ? { detectada: false, puntaje: 0, categorias: [], evidencias: [], version: 'prioridad-ia-v1' } : null,
            explicacion: { cumplidos: aprobado ? [esperado] : [], no_cumplidos: [], por_confirmar: aprobado ? [] : [esperado], exclusiones: [] },
            desglose_disponible: true, firma_criterios_evaluacion: construirIdentidadEvaluacion(oferta, perfilSintetico).firma_criterios_evaluacion,
            ...(!aprobado ? { pendiente: true } : {}),
        });
        expect({ perfilSintetico, oferta, datos }).toEqual(antes);
        expect(servicio.obtenerProgresoEvaluacion()).toEqual(progreso);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
        for (const modelo of [ofertas, preferencias, cache, lotes, pool]) {
            for (const metodo of Object.values(modelo)) expect(metodo).not.toHaveBeenCalled();
        }
        expect(console.error).not.toHaveBeenCalled();
    }
});

test('formación canónica: worker conserva B1/B2, rechaza fuentes/citas B3 Ж/界/❌ y admite NFD', async () => {
    const oferta = { ...ofertaBase, descripcion: `TypeScript. ${tecnicoSuperior} obligatorio.` };
    const datos = respuesta('cumplidos', { ...item(tecnicoSuperior), evidencia_perfil: afirmacionTecnica });
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
    for (const [perfil, estado, evidencia = afirmacionTecnica] of [
        [`${afirmacionTecnica} ${relatoFormacion}`, 'pendiente'],
        [enmarcarFormacion(`~~${afirmacionTecnica}~~`), 'pendiente'],
        [enmarcarFormacion(`<!--${afirmacionTecnica}-->`).replace(/\n/g, '\r\n'), 'pendiente'],
        ...['-', '*', '+', '#'].map(prefijo => [enmarcarFormacion(`${prefijo} ${afirmacionTecnica}`), 'pendiente']),
        ...casosCrudosB3.map(([, texto]) => [enmarcarFormacion(texto), 'pendiente']),
        ...casosCrudosB3.map(([, texto]) => [enmarcarFormacion(afirmacionTecnica), 'pendiente', texto]),
        [enmarcarFormacion(afirmacionTecnica.normalize('NFD')), 'aprobada', afirmacionTecnica.normalize('NFD')],
        [enmarcarFormacion(afirmacionTecnica), 'aprobada'],
    ]) {
        datos.explicacion.cumplidos[0].evidencia_perfil = evidencia;
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
        const perfilSintetico = { ...prefs, perfil_profesional: perfil };
        const antes = structuredClone({ perfilSintetico, oferta, datos });
        preferencias.obtenerPreferencias.mockResolvedValue(perfilSintetico);
        const resumen = await servicio.evaluarOfertasPendientes();
        expect(resumen).toEqual(expect.objectContaining({ aprobadas: estado === 'aprobada' ? 1 : 0, rechazadas: 0, errores: 0, evaluadas: 1, procesadas: 1, pendientes: 0, porcentaje: 100, estado: 'completado' }));
        const guardada = ofertas.actualizarEvaluacion.mock.calls.at(-1);
        expect(guardada).toEqual([oferta.id, estado, estado === 'aprobada' ? datos.razon : `Pendiente de confirmación: ${tecnicoSuperior}. Afinidad técnica estimada: 91%.`, 91, null, estado === 'aprobada' ? expect.any(Object) : null, expect.any(String), expect.any(Object), oferta.descripcion]);
        expect(guardada[7][estado === 'aprobada' ? 'cumplidos' : 'por_confirmar']).toEqual([
            estado === 'aprobada' ? datos.explicacion.cumplidos[0] : {
                ...datos.explicacion.cumplidos[0], evidencia_perfil: '',
                explicacion: 'Necesito confirmar el requisito y su cumplimiento con evidencia relacionada del aviso y del perfil; no acredito equivalencias ni incompatibilidad por omisión.',
            },
        ]);
        expect(guardada[7].exclusiones).toEqual([]);
        expect(guardada[7].no_cumplidos).toEqual([]);
        expect(guardada[7][estado === 'aprobada' ? 'por_confirmar' : 'cumplidos']).toEqual([]);
        expect({ perfilSintetico, oferta, datos }).toEqual(antes);
        expect(lotes.actualizarProgreso).toHaveBeenLastCalledWith(80, expect.objectContaining({ aprobadas: resumen.aprobadas, rechazadas: 0, errores: 0, procesadas: 1, evaluadas: 1 }));
        expect(lotes.finalizarLote).toHaveBeenLastCalledWith(80, 'completado');
    }
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(15);
    expect(pool.query).not.toHaveBeenCalled();
});

test('instruyo separar evidencia del aviso de cumplimiento y suficiencia, sin equivalencias inventadas', () => {
    const instrucciones = construirInstruccionesDesdePreferencias(prefs);
    expect(instrucciones).toContain('Una cita de la oferta prueba el requisito, no el cumplimiento del candidato');
    expect(instrucciones).toContain('equivalencia académica');
    expect(instrucciones).toContain('Información suficiente de la oferta');
});
