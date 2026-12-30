'use strict';

jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/config/base-datos', () => ({ query: jest.fn() }));
jest.mock('../../src/config/deepseek', () => ({ ...jest.requireActual('../../src/config/deepseek'), consultarDeepSeek: jest.fn() }));
jest.mock('../../src/modelos/preferencia', () => ({ obtenerPreferencias: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-cache', () => ({ buscarCache: jest.fn(), guardarCache: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-lote', () => ({ crearLote: jest.fn(), actualizarProgreso: jest.fn(), finalizarLote: jest.fn() }));

const { parsearRespuestaEvaluacionIa } = require('../../src/servicios/evaluacion/parser-respuesta-ia');
const servicio = require('../../src/servicios/servicio-evaluacion');
const proveedor = require('../../src/config/deepseek');
const pool = require('../../src/config/base-datos');
const ofertas = require('../../src/modelos/oferta');
const preferencias = require('../../src/modelos/preferencia');
const cache = require('../../src/modelos/evaluacion-cache');
const lotes = require('../../src/modelos/evaluacion-lote');
const perfil = { stack_tecnologico: ['TypeScript'], conocimientos_ausentes: ['Matrícula profesional'], zonas_preferidas: ['Capital Federal'] };
const requisito = 'Matrícula profesional';
const item = evidencia => ({ requisito, tipo: 'obligatorio', evidencia_oferta: evidencia,
    evidencia_perfil: requisito, explicacion: 'Ausencia declarada en el perfil sintético.' });
const respuesta = evidencia => ({ match: false, porcentaje: 91, razon: 'Matrícula obligatoria no acreditada.',
    explicacion: { cumplidos: [], no_cumplidos: [], por_confirmar: [], exclusiones: [item(evidencia)] } });

const casos = [
    ['obligación en una oración', 'Matrícula profesional obligatoria.', 'Matrícula profesional obligatoria.', true],
    ['cita completa entre oraciones', 'Matrícula profesional obligatoria. Debe estar vigente.', 'Matrícula profesional obligatoria. Debe estar vigente.', true],
    ['cita con encabezado de lista', 'Requisitos obligatorios:\n- Matrícula profesional', 'Requisitos obligatorios:\n- Matrícula profesional', true],
    ['cita con encabezado inline', 'Requisitos: Matrícula profesional', 'Requisitos: Matrícula profesional', true],
    ['cita breve bajo encabezado inline', 'Requisitos: Matrícula profesional', 'Matrícula profesional', true],
    ['deseable en lista', 'Deseables:\n- Matrícula profesional', 'Matrícula profesional', false],
    ['deseable inline', 'Deseables: Matrícula profesional', 'Matrícula profesional', false],
    ['obligación negada', 'No se requiere Matrícula profesional.', 'Matrícula profesional', false],
    ['cita vacía', 'Matrícula profesional obligatoria.', '', false],
    ['requisito ausente', 'Desarrollo web con TypeScript.', 'Matrícula profesional', false],
    ['cita inventada', 'Matrícula profesional obligatoria.', 'Matrícula profesional vigente de categoría Zeta', false],
    ['cita de otro aviso', 'Desarrollo web con TypeScript.', 'Rust obligatorio para sistemas embebidos.', false],
    ['cita atravesando sección opcional', 'Requisitos:\n- Matrícula profesional\nDeseables:\n- Docker', 'Matrícula profesional\nDeseables:\n- Docker', false],
    ['opcional en oración anterior incluida', 'Matrícula profesional opcional. Debe estar vigente.', 'Matrícula profesional opcional. Debe estar vigente.', false],
    ['cita parcial omite negación de primera cláusula', 'No se requiere Matrícula profesional. Debe estar vigente.', 'Matrícula profesional. Debe estar vigente.', false],
    ['cita parcial omite deseable de primera cláusula', 'Es opcional Matrícula profesional. Debe estar vigente.', 'Matrícula profesional. Debe estar vigente.', false],
    ['cita parcial omite negación al final', 'Matrícula profesional. No se requiere vigencia obligatoria.', 'Matrícula profesional. No se requiere', false],
    ['cita parcial bajo encabezado opcional', 'Deseables:\n- Matrícula profesional. Vigencia obligatoria.', 'Matrícula profesional. Vigencia obligatoria.', false],
    ['fragmentos repetidos no ocultan contexto', 'Matrícula profesional obligatoria. Vigencia obligatoria.\nDeseables:\n- Matrícula profesional. Vigencia obligatoria.', 'Matrícula profesional. Vigencia obligatoria.', false],
];

beforeEach(() => {
    jest.resetAllMocks();
    servicio._resetearEstadoInterno();
    preferencias.obtenerPreferencias.mockResolvedValue(perfil);
    cache.buscarCache.mockResolvedValue(null);
    lotes.crearLote.mockResolvedValue({ id: 81 });
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

test.each(casos)('parser real (contrato binario): %s', (nombre, descripcion, evidencia) => {
    const datos = respuesta(evidencia);
    const resultado = parsearRespuestaEvaluacionIa(JSON.stringify(datos), descripcion);
    expect(resultado).toEqual(expect.objectContaining({ match: false, porcentaje: 91, explicacion: {
        ...datos.explicacion, desglose_disponible: true,
    } }));
    expect(resultado.error).toBeUndefined();
    expect(resultado.invalido).toBeUndefined();
    expect(resultado.inconsistente).toBeUndefined();
    expect(resultado.razon).toBe(datos.razon);
});

// Reutilizo los modelos reales de ofertas sobre un pool cerrado a consultas inesperadas.
async function ejecutarWorker(descripcion, datos, cambios = {}, preferenciasCaso = perfil) {
    const oferta = { id: 8101, titulo: 'Desarrollo TypeScript Junior', descripcion, modalidad: 'remoto',
        estado_evaluacion: 'pendiente', porcentaje_match: null, razon_evaluacion: null,
        evaluacion_error_mensaje: null, nota_postulacion: 'Nota sintética conservada', ...cambios };
    let almacenada = structuredClone(oferta);
    pool.query.mockImplementation(async (sql, parametros) => {
        if (sql.includes('SELECT') && sql.includes("estado_evaluacion = 'pendiente'")) return { rows: [structuredClone(almacenada)] };
        if (sql.startsWith('SELECT') && sql.includes('WHERE id = $1')) return { rows: [structuredClone(almacenada)] };
        if (sql.startsWith('UPDATE ofertas') && sql.includes('SET estado_evaluacion = $1')) {
            const [estado, razon, porcentaje, id, error, prioridad, puntaje, evidencias, version, firma, explicacion] = parametros;
            expect(id).toBe(oferta.id);
            expect(parametros[11]).toBe(oferta.descripcion);
            almacenada = { ...almacenada, estado_evaluacion: estado, razon_evaluacion: razon,
                porcentaje_match: porcentaje, evaluacion_error_mensaje: error, prioridad_ia: prioridad,
                puntaje_prioridad_ia: puntaje, evidencias_prioridad_ia: JSON.parse(evidencias),
                version_prioridad_ia: version, firma_criterios_evaluacion: firma,
                explicacion_evaluacion: explicacion ? JSON.parse(explicacion) : null };
            return { rows: [structuredClone(almacenada)] };
        }
        throw new Error('Consulta inesperada en el pool sintético.');
    });
    preferencias.obtenerPreferencias.mockResolvedValue(preferenciasCaso);
    if (datos instanceof Error) proveedor.consultarDeepSeek.mockRejectedValue(datos);
    else proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(datos));
    const resumen = await servicio.evaluarOfertasPendientes();
    const guardada = await ofertas.obtenerOfertaPorId(oferta.id);
    expect(guardada.nota_postulacion).toBe(oferta.nota_postulacion);
    expect(guardada.prioridad_ia).toBe(false);
    expect(lotes.actualizarProgreso).toHaveBeenLastCalledWith(81, expect.objectContaining({
        evaluadas: resumen.evaluadas, procesadas: 1, pendientes: resumen.pendientes,
        aprobadas: resumen.aprobadas, rechazadas: resumen.rechazadas, errores: resumen.errores,
    }));
    expect(lotes.finalizarLote).toHaveBeenLastCalledWith(81, resumen.estado);
    return { resumen, guardada };
}

const rechazo = (req, o) => ({ m: false, p: 91, r: req, o, c: ['conocimientos_ausentes', req] });
const razonRechazo = req => `Incompatibilidad: «${req}».`;
const explicacionRechazo = (req, o) => ({
    cumplidos: [], no_cumplidos: [], por_confirmar: [], exclusiones: [{
        requisito: req, tipo: 'obligatorio', evidencia_oferta: o, evidencia_perfil: req, explicacion: razonRechazo(req),
    }],
    desglose_disponible: true, decision_binaria: true,
});

test.each(casos)('proveedor → contrato compacto → worker → modelo/pool: %s', async (_nombre, descripcion, evidencia, tieneRespaldo) => {
    const { resumen, guardada } = await ejecutarWorker(descripcion, rechazo(requisito, evidencia));
    if (!tieneRespaldo) {
        expect(guardada).toMatchObject({ estado_evaluacion: 'pendiente', porcentaje_match: null, firma_criterios_evaluacion: null,
            evaluacion_error_mensaje: 'DeepSeek devolvió una evaluación sin estructura o respaldo válido.', explicacion_evaluacion: null });
        expect(resumen).toMatchObject({ total: 1, procesadas: 1, evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1 });
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect(cache.guardarCache).not.toHaveBeenCalled();
        return;
    }
    expect(guardada).toMatchObject({ estado_evaluacion: 'rechazada',
        porcentaje_match: 91, explicacion_evaluacion: explicacionRechazo(requisito, evidencia),
        evaluacion_error_mensaje: null, firma_criterios_evaluacion: expect.any(String),
        razon_evaluacion: razonRechazo(requisito),
    });
    expect(resumen).toMatchObject({ total: 1, procesadas: 1, evaluadas: 1, aprobadas: 0, rechazadas: 1,
        errores: 0, pendientes: 0, porcentaje: 100, estado: 'completado' });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache).toHaveBeenCalledTimes(1);
    expect(console.error).not.toHaveBeenCalled();
});

test.each([
    ['presencial explícito', 'Desarrollo web con TypeScript.', 'presencial', 'Córdoba, Argentina'],
    ['modalidad desconocida', 'Desarrollo web con TypeScript.', null, null],
    ['presencial textual', 'Trabajo presencial. Desarrollo web con TypeScript.', null, 'Córdoba, Argentina'],
    ['remoto textual', 'Trabajo remoto. Desarrollo web con TypeScript.', null, null],
    ['remoto restringido', 'Trabajo remoto. US residents only.', 'remoto', 'US residents only.'],
])('#83 aporta información al proveedor: %s', async (nombre, descripcion, modalidad, exclusion) => {
    const datos = exclusion
        ? { m: false, p: 90, r: exclusion.replace(/\.$/, ''), o: exclusion, c: null }
        : { m: true, p: 25, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'] };
    const { resumen, guardada } = await ejecutarWorker(descripcion, datos, { modalidad, ubicacion: 'Córdoba, Argentina' },
        { ...perfil, perfil_profesional: 'Vivo en Argentina.' });
    expect(guardada.estado_evaluacion).toBe(exclusion ? 'rechazada' : 'aprobada');
    expect(guardada.porcentaje_match).toBe(datos.p);
    expect(guardada.evaluacion_error_mensaje).toBeNull();
    if (exclusion) expect(guardada.explicacion_evaluacion.exclusiones).toEqual([expect.objectContaining({ evidencia_oferta: exclusion })]);
    else expect(guardada.explicacion_evaluacion.cumplidos).toEqual([expect.objectContaining({ requisito: 'TypeScript' })]);
    expect(resumen).toMatchObject({ evaluadas: 1, rechazadas: Number(Boolean(exclusion)), aprobadas: Number(!exclusion), errores: 0, pendientes: 0 });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each([null, 'remoto'])('geografía con cita entre oraciones llega al parser, modalidad %s', async modalidad => {
    const descripcion = 'Residencia en provincia Delta obligatoria. Debe mantenerse durante el contrato.';
    const requisitoResidencia = 'Residencia en provincia Delta';
    const { resumen, guardada } = await ejecutarWorker(descripcion, rechazo(requisitoResidencia, descripcion), { modalidad },
        { ...perfil, conocimientos_ausentes: [requisitoResidencia] });
    expect(guardada).toMatchObject({ estado_evaluacion: 'rechazada', porcentaje_match: 91,
        razon_evaluacion: razonRechazo(requisitoResidencia), evaluacion_error_mensaje: null,
        explicacion_evaluacion: explicacionRechazo(requisitoResidencia, descripcion) });
    expect(resumen).toEqual(expect.objectContaining({ evaluadas: 1, rechazadas: 1, aprobadas: 0, errores: 0, pendientes: 0 }));
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each(['SALIDA_TRUNCADA', 'ERROR_TRANSPORTE'])('fallo %s conserva pendiente técnico sin decisión laboral', async codigo => {
    const fallo = Object.assign(new Error('Fallo sintético'), { codigo });
    const { resumen, guardada } = await ejecutarWorker('Desarrollo web con TypeScript.', fallo);
    expect(guardada).toEqual(expect.objectContaining({ estado_evaluacion: 'pendiente', porcentaje_match: null,
        firma_criterios_evaluacion: null, explicacion_evaluacion: null,
        evaluacion_error_mensaje: guardada.razon_evaluacion }));
    expect(guardada.razon_evaluacion).toBe(codigo === 'SALIDA_TRUNCADA'
        ? 'Error al evaluar con DeepSeek: DeepSeek terminó la respuesta antes de completarla. No se obtuvo una evaluación nueva válida.'
        : 'Error al evaluar con DeepSeek: Error técnico (ERROR_TRANSPORTE). Volvé a intentar.');
    expect(resumen).toEqual(expect.objectContaining({ evaluadas: 0, procesadas: 1, rechazadas: 0, aprobadas: 0, errores: 1, pendientes: 1, estado: 'error' }));
    expect(cache.guardarCache).not.toHaveBeenCalled();
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test('una matrícula sin datos confirmados queda sin veredicto ni puntaje', async () => {
    const { resumen, guardada } = await ejecutarWorker('Matrícula profesional obligatoria.', { m: null, r: 'perfil' }, {},
        { stack_tecnologico: ['TypeScript'] });
    expect(guardada).toMatchObject({ estado_evaluacion: 'pendiente', porcentaje_match: null,
        razon_evaluacion: 'Faltan datos del perfil para confirmar los requisitos de la oferta.',
        evaluacion_error_mensaje: 'PERFIL_POR_CONFIRMAR', firma_criterios_evaluacion: null });
    expect(guardada.explicacion_evaluacion.exclusiones).toEqual([]);
    expect(guardada.explicacion_evaluacion.por_confirmar).toEqual([expect.objectContaining({ requisito: 'Información suficiente del perfil' })]);
    expect(resumen).toMatchObject({ evaluadas: 0, procesadas: 1, aprobadas: 0, rechazadas: 0, errores: 0, pendientes: 1 });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache).not.toHaveBeenCalled();
});
