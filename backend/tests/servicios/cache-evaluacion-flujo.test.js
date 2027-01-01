// Flujo real de caché, identidad, errores técnicos, seguridad y persistencia de firma.
// (Las matrices del antiguo motor de citas #127/#131/#134 fueron retiradas en issue #177 Entrega 2.)

'use strict';

jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/config/base-datos', () => ({ query: jest.fn() }));
jest.mock('../../src/config/deepseek', () => ({
    ...jest.requireActual('../../src/config/deepseek'),
    consultarDeepSeek: jest.fn(),
}));
jest.mock('../../src/modelos/preferencia', () => ({ obtenerPreferencias: jest.fn() }));
jest.mock('../../src/modelos/oferta', () => ({ obtenerOfertasPendientes: jest.fn(), actualizarEvaluacion: jest.fn(), registrarErrorEvaluacion: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-lote', () => ({
    crearLote: jest.fn().mockResolvedValue({ id: 1 }),
    actualizarProgreso: jest.fn().mockResolvedValue(),
    finalizarLote: jest.fn().mockResolvedValue(),
}));

const pool = require('../../src/config/base-datos');
const proveedor = require('../../src/config/deepseek');
const preferencias = require('../../src/modelos/preferencia');
const ofertas = require('../../src/modelos/oferta');
const cache = require('../../src/modelos/evaluacion-cache');
const servicio = require('../../src/servicios/servicio-evaluacion');
const { construirIdentidadEvaluacion, crearHash } = require('../../src/servicios/evaluacion/identidad-evaluacion');
const { AVISO_INSUFICIENTE } = require('../../src/servicios/evaluacion/situacion-evaluacion');

let fila;
let registros;
const aprobacion = p => JSON.stringify({ m: true, p, r: 'TypeScript', o: 'TypeScript',
    c: ['perfil_profesional', 'Trabajo con TypeScript.'] });
const oferta = { id: 9, titulo: 'Desarrollo junior', descripcion: 'Aplicaciones con TypeScript', modalidad: 'remoto', nivel_requerido: 'junior', plataforma: 'linkedin' };

async function procesar(entrada = oferta) {
    ofertas.obtenerOfertasPendientes.mockResolvedValueOnce([entrada]);
    return servicio.evaluarOfertasPendientes();
}

beforeEach(() => {
    jest.clearAllMocks();
    registros = new Map();
    fila = { nombre: 'Perfil sintético', nivel_experiencia: 'junior', stack_tecnologico: ['TypeScript'], perfil_profesional: 'Trabajo con TypeScript.', zonas_preferidas: ['CABA'], modelo_ia: 'deepseek-v4-flash', usar_prompt_personalizado: false };
    preferencias.obtenerPreferencias.mockImplementation(async () => ({ ...fila }));
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
    proveedor.consultarDeepSeek.mockResolvedValue(aprobacion(80));
    ofertas.actualizarEvaluacion.mockResolvedValue({ id: 9 });
    pool.query.mockImplementation(async (sql, valores) => {
        const clave = JSON.stringify(valores.slice(0, 3));
        if (sql.includes('SELECT resultado')) return { rows: registros.has(clave) ? [{ resultado: registros.get(clave) }] : [] };
        if (sql.includes('INSERT INTO evaluaciones_cache')) {
            if (!registros.has(clave) || sql.includes('DO UPDATE')) registros.set(clave, JSON.parse(valores[3]));
            return { rows: [] };
        }
        throw new Error(`Consulta inesperada: ${sql}`);
    });
});

test('alias y Flash canónico reutilizan la misma entrada del proveedor y caché', async () => {
    expect(await procesar()).toMatchObject({ aprobadas: 1 });
    const [primera] = registros.values();
    fila.modelo_ia = 'deepseek-flash';
    expect(await servicio.evaluarOferta(oferta)).toEqual(primera);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(proveedor.consultarDeepSeek.mock.calls[0][2]).toBe('deepseek-flash');
    expect(registros.size).toBe(1);
});

test.each(['SALIDA_TRUNCADA', 'SALIDA_INCOMPLETA', 'JSON_INVALIDO'])('error técnico %s no rechaza, no cachea y permite reintentar', async codigo => {
    proveedor.consultarDeepSeek.mockRejectedValueOnce(Object.assign(new Error('Error técnico recuperable'), { codigo }));
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen.errores).toBe(1);
    expect(resumen.rechazadas).toBe(0);
    expect(resumen.aprobadas).toBe(0);
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(9, 'pendiente', expect.stringContaining('Error al evaluar con DeepSeek:'), null,
        expect.stringContaining('Error al evaluar con DeepSeek:'), null, null, null, oferta.descripcion);
    expect(registros.size).toBe(0);
    expect(await procesar()).toMatchObject({ aprobadas: 1, errores: 0 });
    expect(registros.size).toBe(1);
});

test('no reutilizo la caché de 4096 y conservo la decisión previa si la reevaluación se trunca', async () => {
    const { criterios, hash_oferta: hashOferta, firma_criterios_evaluacion: firmaActual } = construirIdentidadEvaluacion(oferta, fila);
    const firmaAnterior = crearHash({ ...criterios, proveedor: { ...criterios.proveedor, max_tokens: 4096 } });
    const anterior = { ...oferta, estado_evaluacion: 'aprobada', fecha_evaluacion: '2026-01-01', razon_evaluacion: 'Confirmada',
        porcentaje_match: 80, firma_criterios_evaluacion: firmaAnterior };
    const almacenada = { match: true, porcentaje: 80, razon: 'Confirmada', firma_criterios_evaluacion: firmaAnterior };
    await cache.guardarCache(hashOferta, firmaAnterior, criterios.modelo, almacenada);
    const truncada = Object.assign(new Error('Salida truncada'), { codigo: 'SALIDA_TRUNCADA' });
    proveedor.consultarDeepSeek.mockRejectedValueOnce(truncada).mockRejectedValueOnce(truncada);
    await expect(servicio.evaluarOferta(oferta)).resolves.toMatchObject({ error: true, codigo_error: 'SALIDA_TRUNCADA' });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);

    const resumen = await servicio.evaluarOfertasPendientes([anterior]);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);
    expect(resumen.errores).toBe(1);
    expect(resumen.rechazadas).toBe(0);
    expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
    expect(ofertas.registrarErrorEvaluacion).toHaveBeenCalledWith(
        9, 'Error al evaluar con DeepSeek: DeepSeek terminó la respuesta antes de completarla. No se obtuvo una evaluación nueva válida.',
        anterior.descripcion
    );
    expect(await cache.buscarCache(hashOferta, firmaAnterior, criterios.modelo)).toEqual(almacenada);
    expect(await cache.buscarCache(hashOferta, firmaActual, criterios.modelo)).toBeNull();
    expect(anterior).toMatchObject({
        estado_evaluacion: 'aprobada', fecha_evaluacion: '2026-01-01', razon_evaluacion: 'Confirmada',
        porcentaje_match: 80, firma_criterios_evaluacion: firmaAnterior,
    });
});

test('rechazo v34 sin desglose seguido por cita inventada no reemplaza un pendiente histórico v32 ni la caché', async () => {
    const anterior = construirIdentidadEvaluacion({ ...oferta, descripcion: 'Versión anterior del aviso.' }, fila, { version: 'evaluacion-v32' });
    const actual = construirIdentidadEvaluacion(oferta, fila);
    const previa = { ...oferta, estado_evaluacion: 'pendiente', fecha_evaluacion: '2026-01-01', razon_evaluacion: 'Por confirmar',
        porcentaje_match: 25, explicacion_evaluacion: { hash_oferta: anterior.hash_oferta, por_confirmar: [{ requisito: 'Horario de trabajo' }] },
        firma_criterios_evaluacion: anterior.firma_criterios_evaluacion };
    const invalida = { match: false, porcentaje: 90, razon: 'Sin desglose', firma_criterios_evaluacion: actual.firma_criterios_evaluacion };
    await cache.guardarCache(actual.hash_oferta, actual.firma_criterios_evaluacion, actual.criterios.modelo, invalida);
    pool.query.mockClear();
    proveedor.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({ m: true, p: 25, r: 'TypeScript',
        o: 'TypeScript obligatorio.', c: ['stack_tecnologico', 'TypeScript'] }));
    ofertas.obtenerOfertasPendientes.mockResolvedValueOnce([previa]);
    const resumen = await servicio.evaluarOfertasPendientes();
    const razon = 'DeepSeek devolvió una evaluación sin estructura o respaldo válido.';
    expect(resumen).toMatchObject({ evaluadas: 0, errores: 1, aprobadas: 0, rechazadas: 0,
        metricas_lote: { cache_hits: 0, decisiones_validas: 0, fallos_finales_por_causa: { RESPUESTA_INVALIDA: 1 } } });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
    expect(ofertas.registrarErrorEvaluacion).toHaveBeenCalledWith(oferta.id, razon, oferta.descripcion);
    expect(pool.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO evaluaciones_cache'))).toBe(false);
    expect(await cache.buscarCache(actual.hash_oferta, actual.firma_criterios_evaluacion, actual.criterios.modelo)).toEqual(invalida);
});

test('aviso insuficiente no se cachea y conserva un veredicto previo', async () => {
    const anterior = { ...oferta, estado_evaluacion: 'aprobada', fecha_evaluacion: '2026-01-01', razon_evaluacion: 'Confirmada',
        porcentaje_match: 25, firma_criterios_evaluacion: 'a'.repeat(64), explicacion_evaluacion: { decision_binaria: true } };
    proveedor.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({ m: null, r: 'aviso' }));
    const resumen = await servicio.evaluarOfertasPendientes([anterior]);
    expect(resumen).toMatchObject({ total: 1, procesadas: 1, evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 0 });
    expect(ofertas.registrarErrorEvaluacion).toHaveBeenCalledWith(9, AVISO_INSUFICIENTE, anterior.descripcion);
    expect(registros.size).toBe(0);
});

test.each([new SyntaxError('CV_PRIVADO'), Object.assign(new Error('CV_PRIVADO'), { codigo: 'CV_PRIVADO' })])('no publico errores inesperados ni códigos arbitrarios y recupero después', async error => {
    const registro = jest.spyOn(console, 'error').mockImplementation(() => {});
    proveedor.consultarDeepSeek.mockRejectedValueOnce(error);
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen.errores).toBe(1);
    expect(registro).toHaveBeenCalledWith('[Evaluación] Fallo técnico de IA', { oferta_id: 9, codigo: 'ERROR_EVALUACION' });
    expect(JSON.stringify([resumen, registro.mock.calls, ofertas.actualizarEvaluacion.mock.calls])).not.toContain('CV_PRIVADO');
    expect(registros.size).toBe(0);
    expect(await procesar()).toMatchObject({ aprobadas: 1, errores: 0 });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);
    expect(registros.size).toBe(1);
    expect(JSON.stringify([...registros.values()])).not.toMatch(/duracion_ms|finish_reason|max_tokens|tokens_entrada/);
    registro.mockRestore();
});

test('mismas entradas reales reutilizan caché: una sola llamada al proveedor', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const info = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
        expect(await procesar()).toMatchObject({ aprobadas: 1 });
        const [primera] = registros.values();
        info.mockClear();
        const segunda = await servicio.evaluarOferta({ ...oferta, id: 10 });
        expect(segunda).toEqual(primera);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect(registros.size).toBe(1);
        expect(error).not.toHaveBeenCalled();
        expect(info).not.toHaveBeenCalled();
        expect(JSON.stringify([primera, segunda, ...registros.values()])).not.toContain('bytes_mensaje_');
    } finally {
        error.mockRestore();
        info.mockRestore();
    }
});

test.each([
    { perfil_profesional: 'Trabajo con TypeScript. Nueva evidencia confirmada' },
    { nombre: 'Otro perfil confirmado' },
    { anios_experiencia_reales: 0 },
    { tecnologias_detalle: [] },
    { usar_prompt_personalizado: true, prompt_personalizado: 'Priorizar aplicaciones web' },
    { modelo_ia_evaluacion: 'deepseek-v4-pro' },
])('un cambio relevante provoca miss y envía la entrada nueva: %j', async cambios => {
    await procesar();
    fila = { ...fila, ...cambios };
    await procesar();
    await servicio.evaluarOferta(oferta);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);
    expect(proveedor.consultarDeepSeek.mock.calls[1][0]).toBe(construirIdentidadEvaluacion(oferta, fila).criterios.mensaje_sistema);
    expect(proveedor.consultarDeepSeek.mock.calls[1][2]).toBe(proveedor.normalizarModeloDeepSeek(fila.modelo_ia_evaluacion || fila.modelo_ia));
});

test('contenido activo y toggle cambian entradas; contenido inactivo no las cambia', async () => {
    await procesar();
    fila.prompt_personalizado = 'Primer criterio';
    await servicio.evaluarOferta(oferta);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    fila.usar_prompt_personalizado = true;
    await procesar();
    fila.prompt_personalizado = 'Segundo criterio';
    await procesar();
    fila.usar_prompt_personalizado = false;
    await servicio.evaluarOferta(oferta);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(3);
});

test.each([{ nivel_requerido: 'semi-senior' }, { plataforma: 'indeed' }, { datos_crudos: { requirements: 'TypeScript obligatorio' } }])('cada entrada efectiva de oferta provoca miss: %j', async cambios => {
    await procesar();
    await procesar({ ...oferta, ...cambios });
    await servicio.evaluarOferta({ ...oferta, ...cambios });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);
});

test('preferencias visuales, contenido inactivo y metadatos crudos irrelevantes reutilizan caché', async () => {
    await procesar();
    fila = { ...fila, tema: 'oscuro', terminos_busqueda: ['nuevo'], prompt_personalizado: 'No activo', modelo_ia_importacion: 'deepseek-v4-pro', temperatura_evaluacion: 0.8 };
    await servicio.evaluarOferta({ ...oferta, datos_crudos: { logo: 'imagen', tracking: { enorme: 'irrelevante' } } });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test('forzar omite lectura, reemplaza caché y la próxima evaluación reutiliza el resultado NUEVO', async () => {
    await procesar();
    pool.query.mockClear();
    proveedor.consultarDeepSeek.mockResolvedValueOnce(aprobacion(30));
    expect(await servicio.evaluarOfertasPendientes([oferta])).toMatchObject({ aprobadas: 1 });
    expect(pool.query.mock.calls.some(([sql]) => sql.includes('SELECT resultado'))).toBe(false);
    expect(await servicio.evaluarOferta(oferta)).toMatchObject({ match: true, porcentaje: 30, razon: 'Compatibilidad: «TypeScript».' });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);
});

test('una aprobación sin firma actual es un miss aunque exista una señal de Java', async () => {
    const prohibida = { ...oferta, datos_crudos: { requirements: 'Java obligatorio' } };
    const identidad = construirIdentidadEvaluacion(prohibida, fila);
    await cache.guardarCache(identidad.hash_oferta, identidad.firma_criterios_evaluacion, fila.modelo_ia, { match: true, porcentaje: 99, razon: 'Aprobación incompatible' });
    proveedor.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({ m: false, p: 90, r: 'Java', o: 'Java obligatorio', c: null }));
    const resultado = await servicio.evaluarOferta(prohibida);
    expect(resultado).toMatchObject({ match: false, porcentaje: 90, razon: 'Política obligatoria: «Java».' });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test('forzar reemplaza una aprobación incompatible por decisión respaldada del proveedor', async () => {
    const prohibida = { ...oferta, descripcion: 'Java obligatorio' };
    const { hash_oferta: hash, firma_criterios_evaluacion: firma } = construirIdentidadEvaluacion(prohibida, fila);
    proveedor.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({ m: false, p: 90, r: 'Java', o: 'Java obligatorio', c: null }));
    await cache.guardarCache(hash, firma, fila.modelo_ia, { match: true, porcentaje: 99, razon: 'Cache insegura' });
    pool.query.mockClear();
    const resultado = await servicio.evaluarOfertasPendientes([prohibida]);
    expect(resultado.rechazadas).toBe(1);
    expect(registros.get(JSON.stringify([hash, firma, 'deepseek-flash'])).match).toBe(false);
    expect(pool.query.mock.calls.some(([sql]) => sql.includes('SELECT resultado'))).toBe(false);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each(['evaluacion-anterior', 'evaluacion-v31', 'evaluacion-v32', 'evaluacion-v33', 'evaluacion-v34'])('el contrato %s no se reutiliza en el servicio real vigente', async version => {
    const anterior = construirIdentidadEvaluacion(oferta, fila, { version });
    await cache.guardarCache(anterior.hash_oferta, anterior.firma_criterios_evaluacion, anterior.criterios.modelo,
        { match: false, porcentaje: 10, razon: 'Contrato anterior' });
    expect(await procesar()).toMatchObject({ aprobadas: 1 });
    const actual = [...registros.values()].at(-1);
    expect(actual.razon).toBe('Compatibilidad: «TypeScript».');
    expect(await servicio.evaluarOferta(oferta)).toEqual(actual);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each(['description', 'descriptionHtml', 'jobDescription', 'job_description', 'requirements', 'requisitos'])('incluyo fuente cruda efectiva %s sin incluir metadatos visuales', async campo => {
    await procesar();
    const modificada = { ...oferta, datos_crudos: { [campo]: 'TypeScript para aplicaciones', logo: 'Primero' } };
    await procesar(modificada);
    await servicio.evaluarOferta({ ...modificada, datos_crudos: { ...modificada.datos_crudos, logo: 'Segundo' } });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);
});

test('cambiar zonas de la defensa no reutiliza rechazo forzado con instrucciones explícitas', async () => {
    const presencial = { ...oferta, modalidad: 'presencial', ubicacion: 'Córdoba' };
    proveedor.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({ m: false, p: 90, r: 'Córdoba', o: 'Córdoba', c: null }));
    const rechazada = await servicio.evaluarOferta(presencial, 'Sistema explícito', undefined, fila, { forzar: true });
    expect(rechazada.match).toBe(false);
    fila.zonas_preferidas = ['Córdoba'];
    const aprobada = await servicio.evaluarOferta(presencial, 'Sistema explícito', undefined, fila);
    expect(aprobada.match).toBe(true);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);
});

test('mensajes de sistema explícitos distintos no comparten caché', async () => {
    const a = construirIdentidadEvaluacion(oferta, fila, { instrucciones: 'Instrucción efectiva A' });
    const resultado = await servicio.evaluarOferta(oferta, 'Instrucción efectiva A', undefined, fila);
    // Si una ejecución previa persistió A, el servicio no puede devolverla para B.
    await cache.guardarCache(a.hash_oferta, a.firma_criterios_evaluacion, a.criterios.modelo, resultado);
    const b = await servicio.evaluarOferta(oferta, 'Instrucción efectiva B', undefined, fila);
    expect(b.firma_criterios_evaluacion).not.toBe(a.firma_criterios_evaluacion);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);
    expect(proveedor.consultarDeepSeek.mock.calls[1][0]).toMatch(/^Instrucción efectiva B\n\nContrato compacto de evaluación/);
});

test('errores no se cachean ni reciben firma vigente', async () => {
    proveedor.consultarDeepSeek.mockResolvedValueOnce('{"match":"true"}');
    const fallida = await servicio.evaluarOferta(oferta);
    expect(fallida.error).toBe(true);
    expect(fallida.firma_criterios_evaluacion ?? null).toBeNull();
    expect(registros.size).toBe(0);
    await servicio.evaluarOferta(oferta);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);
});

test('lote con falla del proveedor persiste firma null, no criterios actuales', async () => {
    proveedor.consultarDeepSeek.mockRejectedValueOnce(new Error('Timeout sintético'));
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen.errores).toBe(1);
    expect(ofertas.actualizarEvaluacion.mock.calls[0][6]).toBeNull();
    expect(registros.size).toBe(0);
});

test('lote persiste la firma exitosa y conserva prioridad y fecha mediante el modelo', async () => {
    await servicio.evaluarOfertasPendientes();
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(9, 'aprobada', 'Compatibilidad: «TypeScript».', 80, null, expect.anything(),
        expect.stringMatching(/^[a-f0-9]{64}$/), expect.objectContaining({ decision_binaria: true }), expect.anything());
    await servicio.evaluarOfertasPendientes();
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});
